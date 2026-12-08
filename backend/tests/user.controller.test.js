import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: { findOne: vi.fn(), find: vi.fn(), updateOne: vi.fn(), updateMany: vi.fn(), deleteOne: vi.fn() },
  trip: { findOne: vi.fn(), findOneAndUpdate: vi.fn() },
  vehicle: { deleteOne: vi.fn() },
  startSession: vi.fn(), active: vi.fn(), revoke: vi.fn(), del: vi.fn(), log: vi.fn(),
}));
vi.mock('mongoose', async (original) => {
  const actual = await original();
  return { ...actual, default: { ...actual.default, startSession: mocks.startSession } };
});
vi.mock('../models/user.model.js', () => ({ default: mocks.user }));
vi.mock('../models/trip.model.js', () => ({ default: mocks.trip }));
vi.mock('../models/vehicle.model.js', () => ({ default: mocks.vehicle }));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => ({ del: mocks.del }) }));
vi.mock('../utils/logger.js', () => ({ logger: { error: mocks.log, warn: mocks.log, info: mocks.log } }));
vi.mock('../middleware/auth.middleware.js', () => ({
  assertCredentialActive: mocks.active,
  revokeCredential: mocks.revoke,
  AuthError: class AuthError extends Error { constructor(status) { super('secret'); this.status = status; } },
}));

vi.mock('../services/realtime.js', () => ({
  broadcastRoom: async (io, room, event, payload) => io?.to(String(room)).emit(event, payload),
  leaveRoom: async (io, room, target) => io?.in(String(room)).socketsLeave(String(target)),
  disconnectRoom: async (io, room) => io?.in(String(room)).disconnectSockets(true),
  endTripRoom: async (io, room, payload) => {
    try { io?.to(String(room)).emit('trip-ended', payload); }
    finally { io?.in(String(room)).socketsLeave(String(room)); }
  },
}));
import { AuthError } from '../middleware/auth.middleware.js';
import { deleteUser, getUser, leaveTrip, logout } from '../controllers/user.controller.js';

const TRIP = '111111111111111111111111';
const OTHER_TRIP = '222222222222222222222222';
const MEMBER = '333333333333333333333333';
const HOST = '444444444444444444444444';
const VEHICLE = '555555555555555555555555';
const endedAt = new Date('2026-01-01T00:00:00Z');
let session;
let events;
let io;

function query(value) {
  return { session: vi.fn().mockReturnThis(), populate: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject) };
}
function request(body = {}, user = {}) {
  return {
    body, params: {}, app: { get: () => io },
    user: { id: 'subject', googleId: 'subject', kind: 'session', sessionId: 'public-session-id',
      credentialHash: 'digest', authEpoch: 1, ...user },
  };
}
function response() {
  return { statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }, clearCookie: vi.fn(),
  };
}
function expectTransaction() {
  expect(session.withTransaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({
    writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' },
    timeoutMS: 10000, maxCommitTimeMS: 5000,
  }));
  expect(session.endSession).toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  events = [];
  session = {
    withTransaction: vi.fn(async (fn) => {
      events.push('begin');
      try { const value = await fn(); events.push('commit'); return value; }
      catch (error) { events.push('abort'); throw error; }
    }),
    endSession: vi.fn(),
  };
  mocks.startSession.mockResolvedValue(session);
  mocks.active.mockResolvedValue(true);
  mocks.revoke.mockResolvedValue(undefined);
  mocks.user.findOne.mockImplementation(() => query({ _id: MEMBER, tripId: TRIP, vehicleId: VEHICLE }));
  mocks.user.find.mockImplementation(() => query([]));
  mocks.trip.findOne.mockImplementation(() => query({ _id: TRIP, hostId: HOST, status: 'active' }));
  mocks.trip.findOneAndUpdate.mockImplementation(async (_filter, update) => {
    events.push('fence');
    return { _id: TRIP, hostId: HOST, status: update.$set?.status || 'active', completedAt: endedAt };
  });
  mocks.user.updateOne.mockImplementation(async () => { events.push('detach'); return { modifiedCount: 1 }; });
  mocks.user.updateMany.mockImplementation(async () => { events.push('epochs'); return { modifiedCount: 2 }; });
  mocks.user.deleteOne.mockImplementation(async () => { events.push('delete'); return { deletedCount: 1 }; });
  mocks.vehicle.deleteOne.mockResolvedValue({ deletedCount: 1 });
  mocks.del.mockImplementation(async () => { events.push('cache'); return 2; });
  io = {
    in: vi.fn((room) => ({
      socketsLeave: vi.fn((trip) => events.push(`evict:${room}:${trip}`)),
      disconnectSockets: vi.fn((close) => events.push(`disconnect:${room}:${close}`)),
    })),
    to: vi.fn((room) => ({ emit: vi.fn((event) => events.push(`emit:${event}:${room}`)) })),
  };
});

describe('credential-only logout', () => {
  test('cookie-only session logs out without looking up any membership', async () => {
    const req = request();
    req.headers = { cookie: 'session_token=never-log-me' };
    const res = response();
    await logout(req, res);
    expect(res.statusCode).toBe(200);
    expect(mocks.revoke).toHaveBeenCalledWith(req.user);
    expect(mocks.user.findOne).not.toHaveBeenCalled();
    expect(mocks.startSession).not.toHaveBeenCalled();
    expect(res.clearCookie).toHaveBeenCalledWith('session_token', {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/',
    });
    expect(events).toContain('disconnect:auth:session:public-session-id:true');
    expect(res.body).toEqual({ message: 'Logged out successfully', userId: 'subject' });
  });

  test('Google credential logout disconnects only its digest room', async () => {
    const req = request({}, { kind: 'google' });
    const res = response();
    await logout(req, res);
    expect(res.statusCode).toBe(200);
    expect(io.in).toHaveBeenCalledWith('auth:credential:digest');
    expect(mocks.user.findOne).not.toHaveBeenCalled();
  });

  test('revocation failure is not reported as successful logout', async () => {
    mocks.revoke.mockRejectedValue(new AuthError(503));
    const res = response();
    await logout(request(), res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ message: 'Authentication service unavailable', code: 'AUTH_UNAVAILABLE' });
    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(io.in).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  test('does not accept obsolete req.authUser identity', async () => {
    const res = response();
    await logout({ authUser: { googleId: 'subject' } }, res);
    expect(res.statusCode).toBe(401);
    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});

describe('scoped profile and membership deletion', () => {
  test('getUser scopes lookup by requested membership and Google subject together', async () => {
    const trip = { tripCode: 'ABC123', source: 'A', destination: 'B', status: 'completed' };
    mocks.user.findOne.mockImplementation(() => query({ _id: MEMBER, username: 'Rider', tripId: trip, isHost: false }));
    const req = request();
    req.params.userId = MEMBER;
    const res = response();
    await getUser(req, res);
    expect(mocks.user.findOne).toHaveBeenCalledExactlyOnceWith({ _id: MEMBER, authSub: 'subject' });
    expect(res.body).toEqual({ username: 'Rider', trip, isHost: false });
  });

  test('getUser does not return another subject membership', async () => {
    mocks.user.findOne.mockImplementation(() => query(null));
    const req = request();
    req.params.userId = HOST;
    const res = response();
    await getUser(req, res);
    expect(res.statusCode).toBe(404);
    expect(mocks.user.findOne).toHaveBeenCalledWith({ _id: HOST, authSub: 'subject' });
  });

  test('delete requires explicit membership scope rather than the first authSub match', async () => {
    const res = response();
    await deleteUser(request(), res);
    expect(res.statusCode).toBe(400);
    expect(mocks.user.findOne).not.toHaveBeenCalled();
  });

  test('delete scopes own membership by both supplied identifiers and fences first', async () => {
    const res = response();
    await deleteUser(request({ tripId: TRIP, userId: MEMBER }), res);
    expect(res.statusCode).toBe(200);
    expect(mocks.user.findOne).toHaveBeenCalledWith({ tripId: TRIP, _id: MEMBER, authSub: 'subject' });
    expect(mocks.user.deleteOne).toHaveBeenCalledWith({ _id: MEMBER, tripId: TRIP, authSub: 'subject' }, { session });
    expect(mocks.vehicle.deleteOne).toHaveBeenCalledWith({ _id: VEHICLE, tripId: TRIP }, { session });
    expect(events.indexOf('fence')).toBeLessThan(events.indexOf('delete'));
    expect(events.indexOf('commit')).toBeLessThan(events.indexOf(`evict:membership:${MEMBER}:${TRIP}`));
    expect(io.in).toHaveBeenCalledExactlyOnceWith(`membership:${MEMBER}`);
    expectTransaction();
  });

  test('delete supports userId-only scope without an arbitrary authSub lookup', async () => {
    const res = response();
    await deleteUser(request({ userId: MEMBER }), res);
    expect(res.statusCode).toBe(200);
    expect(mocks.user.findOne).toHaveBeenCalledExactlyOnceWith({ _id: MEMBER, authSub: 'subject' });
  });

  test('delete rejects an outsider requesting a known membership ID', async () => {
    mocks.user.findOne.mockImplementation(() => query(null));
    const res = response();
    await deleteUser(request({ userId: HOST }), res);
    expect(res.statusCode).toBe(403);
    expect(mocks.user.deleteOne).not.toHaveBeenCalled();
    expect(mocks.trip.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('membership lifecycle fencing', () => {
  test.each([undefined, null, [], {}, { $ne: null }, 123, 'short', '123456789012'])('leave rejects malformed trip scope %j', async (tripId) => {
    const res = response();
    await leaveTrip(request({ tripId }), res);
    expect(res.statusCode).toBe(400);
    expect(mocks.user.findOne).not.toHaveBeenCalled();
    expect(mocks.startSession).not.toHaveBeenCalled();
  });

  test('same subject in multiple trips is resolved only within the requested trip', async () => {
    mocks.user.findOne.mockImplementation((filter) => query(filter.tripId === TRIP
      ? { _id: MEMBER, tripId: TRIP, vehicleId: VEHICLE, isHost: true }
      : { _id: HOST, tripId: OTHER_TRIP, isHost: true }));
    const req = request({ tripId: TRIP, isHost: true, userId: HOST });
    const res = response();
    await leaveTrip(req, res);
    expect(res.statusCode).toBe(200);
    expect(mocks.user.findOne).toHaveBeenCalledExactlyOnceWith({ tripId: TRIP, authSub: 'subject' });
    expect(req.user._id).toBe(MEMBER);
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: TRIP, status: 'active' }, { $inc: { revision: 1 } },
      { session, new: true, runValidators: true },
    );
    expect(mocks.user.updateOne).toHaveBeenCalledWith(
      { _id: MEMBER, authSub: 'subject', tripId: TRIP },
      { $set: { tripId: null, vehicleId: null, isHost: false, telemetryEnabled: false,
        'location.lat': null, 'location.lng': null, speed: 0, heading: 0,
        observedAt: null, lastLocationUpdate: null }, $inc: { membershipEpoch: 1 } },
      { session, runValidators: true },
    );
    expect(mocks.user.updateMany).not.toHaveBeenCalled();
    expect(events).toEqual(['begin', 'fence', 'detach', 'commit', `evict:membership:${MEMBER}:${TRIP}`, 'cache', `emit:participants-updated:${TRIP}`]);
    expect(mocks.del).toHaveBeenCalledWith(`trip:${TRIP}:locations`, `trip:${TRIP}:participants`);
    expectTransaction();
  });

  test('host leave ends the whole trip, fences every member, then notifies before eviction', async () => {
    mocks.user.findOne.mockImplementation(() => query({ _id: HOST, tripId: TRIP, isHost: false }));
    const res = response();
    await leaveTrip(request({ tripId: TRIP }), res);
    expect(res.statusCode).toBe(200);
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: TRIP, hostId: HOST, status: 'active' },
      { $set: { status: 'completed', completedAt: expect.any(Date) }, $inc: { revision: 1 } },
      { session, new: true, runValidators: true },
    );
    expect(mocks.user.updateMany).toHaveBeenCalledWith({ tripId: TRIP }, {
      $set: { telemetryEnabled: false }, $inc: { membershipEpoch: 1 },
    }, { session, runValidators: true });
    expect(mocks.user.updateOne).not.toHaveBeenCalled();
    expect(events).toEqual(['begin', 'fence', 'epochs', 'commit', 'cache', `emit:trip-ended:${TRIP}`, `evict:${TRIP}:${TRIP}`]);
    expectTransaction();
  });

  test('host deletion ends the trip but deletes only its own membership and vehicle', async () => {
    mocks.user.findOne.mockImplementation(() => query({ _id: HOST, tripId: TRIP, vehicleId: VEHICLE }));
    const res = response();
    await deleteUser(request({ userId: HOST }), res);
    expect(res.statusCode).toBe(200);
    expect(mocks.user.deleteOne).toHaveBeenCalledExactlyOnceWith({ _id: HOST, authSub: 'subject', tripId: TRIP }, { session });
    expect(events.indexOf('epochs')).toBeLessThan(events.indexOf('delete'));
    expect(events.slice(-2)).toEqual([`emit:trip-ended:${TRIP}`, `evict:${TRIP}:${TRIP}`]);
    expect(mocks.vehicle.deleteOne).toHaveBeenCalledWith({ _id: VEHICLE, tripId: TRIP }, { session });
  });

  test('losing the active-trip fence cannot detach or delete membership', async () => {
    mocks.trip.findOneAndUpdate.mockResolvedValue(null);
    const res = response();
    await leaveTrip(request({ tripId: TRIP }), res);
    expect(res.statusCode).toBe(404);
    expect(mocks.user.updateOne).not.toHaveBeenCalled();
    expect(mocks.vehicle.deleteOne).not.toHaveBeenCalled();
    expect(mocks.del).not.toHaveBeenCalled();
    expect(events).toEqual(['begin', 'abort']);
    expectTransaction();
  });

  test('cache failure after host end still notifies and evicts, but returns propagation failure', async () => {
    mocks.user.findOne.mockImplementation(() => query({ _id: HOST, tripId: TRIP }));
    mocks.del.mockRejectedValue(new Error('redis://private-secret'));
    const res = response();
    await leaveTrip(request({ tripId: TRIP }), res);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('PROPAGATION_FAILED');
    expect(events.slice(-2)).toEqual([`emit:trip-ended:${TRIP}`, `evict:${TRIP}:${TRIP}`]);
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('private-secret');
    expect(JSON.stringify(res.body)).not.toContain('private-secret');
  });

  test('regular leave evicts its membership even if cache invalidation fails', async () => {
    mocks.del.mockRejectedValue(new Error('private Redis endpoint'));
    const res = response();
    await leaveTrip(request({ tripId: TRIP }), res);
    expect(res.statusCode).toBe(503);
    expect(io.in).toHaveBeenCalledExactlyOnceWith(`membership:${MEMBER}`);
    expect(mocks.user.find).not.toHaveBeenCalled();
    expect(io.to).not.toHaveBeenCalled();
    expect(events).toContain('commit');
  });

  test('aborted membership write never publishes success or evicts sockets', async () => {
    mocks.user.updateOne.mockRejectedValue(new Error('database password secret'));
    const res = response();
    await leaveTrip(request({ tripId: TRIP }), res);
    expect(res.statusCode).toBe(500);
    expect(io.in).not.toHaveBeenCalled();
    expect(mocks.del).not.toHaveBeenCalled();
    expect(events).toEqual(['begin', 'fence', 'abort']);
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('password');
    expectTransaction();
  });
});
