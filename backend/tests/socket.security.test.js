import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';

const mocks = vi.hoisted(() => ({ verify: vi.fn(), active: vi.fn(), member: vi.fn(), exists: vi.fn(), trip: vi.fn(), ingest: vi.fn() }));
vi.mock('../middleware/auth.middleware.js', () => ({
  verifyCredential: mocks.verify, assertCredentialActive: mocks.active,
  extractCredential: (_headers, token) => { if (!token) throw new Error('missing'); return token; },
}));
vi.mock('../models/user.model.js', () => ({ default: { findOne: mocks.member, exists: mocks.exists } }));
vi.mock('../models/trip.model.js', () => ({ default: { exists: mocks.trip } }));
vi.mock('../controllers/location.controller.js', () => ({ ingestLocation: mocks.ingest, shutdownLocationQueue: vi.fn() }));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => null }));
vi.mock('../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, requestLogger: vi.fn() }));
vi.mock('../routes/auth.routes.js', () => ({ default: vi.fn() }));
vi.mock('../routes/user.routes.js', () => ({ default: vi.fn() }));
vi.mock('../routes/trip.routes.js', () => ({ default: vi.fn() }));
vi.mock('../routes/session.routes.js', () => ({ default: vi.fn() }));
vi.mock('../routes/map.routes.js', () => ({ default: vi.fn() }));
import { registerSocketHandlers } from '../server.js';
import { initializeRealtime, leaveRoom, drainRealtime } from '../services/realtime.js';
import { RedisPubSubDouble } from './redis-pubsub.double.js';

const tripId = '111111111111111111111111';
const userId = '222222222222222222222222';
let server;
let http;
let url;
let subscriber;
const clients = [];
function query(result) {
  const q = { then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
  q.maxTimeMS = () => q;
  q.lean = () => q;
  return q;
}
async function client(token = 'valid') {
  const socket = connect(url, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false, timeout: 2000 });
  clients.push(socket);
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  return socket;
}

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.verify.mockImplementation(async (token) => {
    if (token !== 'valid') throw new Error('invalid');
    return { id: 'owner', googleId: 'owner', credentialHash: 'digest', sessionId: 'public-session', expiresAt: Date.now() + 60000 };
  });
  mocks.active.mockResolvedValue(undefined);
  mocks.member.mockImplementation(() => query({ _id: userId, tripId, membershipEpoch: 1 }));
  mocks.exists.mockImplementation(() => query({ _id: userId }));
  mocks.trip.mockImplementation(() => query({ _id: tripId }));
  mocks.ingest.mockResolvedValue({ userId, locationVersion: 1 });
  http = createServer();
  server = new Server(http);
  const bus = new Set();
  subscriber = new RedisPubSubDouble(bus);
  await initializeRealtime(server, new RedisPubSubDouble(bus), subscriber);
  registerSocketHandlers(server);
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${http.address().port}`;
});

afterEach(async () => {
  for (const socket of clients.splice(0)) socket.disconnect();
  await new Promise((resolve) => server.close(resolve));
  await drainRealtime(server).catch(() => {});
});

describe('real Socket.IO transport security', () => {
  test('motion requires joined membership and ignores caller-supplied identity', async () => {
    const sender = await client();
    const peer = await client();
    const fix = { tripId, lat: 28, lng: 77, speed: 0, heading: 0, observedAt: Date.now(), userId: 'spoof' };
    expect((await sender.timeout(2000).emitWithAck('motion-sample', fix)).ok).toBe(false);
    for (const s of [sender, peer]) expect((await s.timeout(2000).emitWithAck('join-trip-room', tripId)).ok).toBe(true);
    const received = new Promise(resolve => peer.once('motion-sample', resolve));
    expect((await sender.timeout(2000).emitWithAck('motion-sample', fix)).ok).toBe(true);
    expect(await received).toEqual({ userId, membershipEpoch: 1, lat: 28, lng: 77, observedAt: fix.observedAt });
  });
  test('rejects new connections when realtime subscriptions are unavailable', async () => {
    subscriber.status = 'end';
    await expect(client()).rejects.toMatchObject({ data: { code: 'REALTIME_UNAVAILABLE' } });
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(server.sockets.sockets.size).toBe(0);
  });
  test('rejects operations and disconnects when realtime health fails', async () => {
    const socket = await client();
    subscriber.status = 'end';
    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
    expect(await socket.timeout(2000).emitWithAck('join-trip-room', tripId)).toEqual({ ok: false, error: 'REALTIME_UNAVAILABLE' });
    await disconnected;
    expect(mocks.member).not.toHaveBeenCalled();
  });
  test('rejects a missing credential before connection', async () => {
    await expect(client('')).rejects.toThrow('Unauthorized');
    expect(server.sockets.sockets.size).toBe(0);
  });
  test('rejects invalid or revoked credentials before connection', async () => {
    await expect(client('revoked')).rejects.toThrow('Unauthorized');
    expect(server.sockets.sockets.size).toBe(0);
  });
  test('rejects another trip membership without joining its room', async () => {
    mocks.member.mockImplementation(() => query(null));
    const socket = await client();
    expect(await socket.timeout(2000).emitWithAck('join-trip-room', tripId)).toEqual({ ok: false, error: 'FORBIDDEN' });
    expect(server.sockets.adapter.rooms.has(tripId)).toBe(false);
  });
  test('joins only a verified active membership', async () => {
    const socket = await client();
    const result = await socket.timeout(2000).emitWithAck('join-trip-room', tripId);
    expect(result).toMatchObject({ ok: true, tripId, userId });
    expect(server.sockets.adapter.rooms.get(tripId).size).toBe(1);
  });
  test('completed eviction invalidates a join paused in its initial trip lookup', async () => {
    const socket = await client();
    let release;
    let entered;
    const lookupEntered = new Promise((resolve) => { entered = resolve; });
    const delayedTrip = new Promise((resolve) => { release = resolve; });
    mocks.trip.mockImplementationOnce(() => { entered(); return query(delayedTrip); });
    const joining = socket.timeout(2000).emitWithAck('join-trip-room', tripId);
    await lookupEntered;
    await leaveRoom(server, `membership:${userId}`, tripId);
    release({ _id: tripId });
    expect(await joining).toEqual({ ok: false, error: 'MEMBERSHIP_CHANGED' });
    expect(server.sockets.adapter.rooms.has(tripId)).toBe(false);
  });
  test('never joins the broadcast room while final membership verification is pending', async () => {
    const socket = await client();
    let release;
    let entered;
    const lookupEntered = new Promise((resolve) => { entered = resolve; });
    const delayedMember = new Promise((resolve) => { release = resolve; });
    mocks.exists.mockImplementationOnce(() => { entered(); return query(delayedMember); });
    const joining = socket.timeout(2000).emitWithAck('join-trip-room', tripId);
    await lookupEntered;
    expect(server.sockets.adapter.rooms.has(tripId)).toBe(false);
    release(null);
    expect(await joining).toEqual({ ok: false, error: 'FORBIDDEN' });
    expect(server.sockets.adapter.rooms.has(tripId)).toBe(false);
  });
  test('malformed telemetry receives a structured failure and does not crash', async () => {
    const socket = await client();
    await socket.timeout(2000).emitWithAck('join-trip-room', tripId);
    expect(await socket.timeout(2000).emitWithAck('send-location', null)).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    expect(socket.connected).toBe(true);
    expect(mocks.ingest).not.toHaveBeenCalled();
  });
  test('blocks publishing before authorized room join', async () => {
    const socket = await client();
    expect(await socket.timeout(2000).emitWithAck('send-location', { tripId })).toEqual({ ok: false, error: 'ROOM_NOT_JOINED' });
    expect(mocks.ingest).not.toHaveBeenCalled();
  });
  test('waits for persistence and derives identity from the socket', async () => {
    let confirm;
    let entered;
    const persistenceStarted = new Promise((resolve) => { entered = resolve; });
    mocks.ingest.mockImplementation(() => new Promise((resolve) => { confirm = resolve; entered(); }));
    const socket = await client();
    await socket.timeout(2000).emitWithAck('join-trip-room', tripId);
    const acknowledgement = socket.timeout(2000).emitWithAck('send-location', { tripId, userId: 'victim', lat: 28, lng: 77, speed: 0, heading: 0, observedAt: Date.now() });
    let acknowledged = false;
    acknowledgement.then(() => { acknowledged = true; });
    await persistenceStarted;
    expect(acknowledged).toBe(false);
    expect(mocks.ingest.mock.calls[0][0].googleId).toBe('owner');
    confirm({ userId, locationVersion: 2 });
    expect(await acknowledgement).toEqual({ ok: true, location: { userId, locationVersion: 2 } });
  });
  test('revocation on an established socket fails closed', async () => {
    const socket = await client();
    const failure = Object.assign(new Error('revoked'), { status: 401, code: 'CREDENTIAL_REVOKED' });
    mocks.active.mockRejectedValue(failure);
    const disconnected = new Promise((resolve) => socket.once('disconnect', resolve));
    const result = await socket.timeout(2000).emitWithAck('join-trip-room', tripId);
    expect(result).toEqual({ ok: false, error: 'CREDENTIAL_REVOKED' });
    await disconnected;
    expect(socket.connected).toBe(false);
  });
});
