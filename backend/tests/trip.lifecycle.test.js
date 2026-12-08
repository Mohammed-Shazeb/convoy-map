import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: { findOne: vi.fn(), find: vi.fn(), create: vi.fn(), updateMany: vi.fn(), countDocuments: vi.fn() },
  trip: { findOne: vi.fn(), findById: vi.fn(), findOneAndUpdate: vi.fn(), create: vi.fn() },
  vehicle: { create: vi.fn(), findOne: vi.fn() },
  startSession: vi.fn(), active: vi.fn(), del: vi.fn(), log: vi.fn(), randomInt: vi.fn(),
}));
vi.mock('mongoose', async (original) => {
  const actual = await original();
  return { ...actual, default: { ...actual.default, startSession: mocks.startSession } };
});
vi.mock('node:crypto', async (original) => ({ ...await original(), randomInt: mocks.randomInt }));
vi.mock('../models/user.model.js', () => ({ default: mocks.user }));
vi.mock('../models/trip.model.js', () => ({ default: mocks.trip }));
vi.mock('../models/vehicle.model.js', () => ({ default: mocks.vehicle }));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => ({ del: mocks.del }) }));
vi.mock('../utils/logger.js', () => ({ logger: { error: mocks.log, warn: mocks.log, info: mocks.log } }));
vi.mock('../middleware/auth.middleware.js', () => ({
  assertCredentialActive: mocks.active, AuthError: class AuthError extends Error {},
}));

vi.mock('../services/realtime.js', () => ({
  broadcastRoom: async (io, room, event, payload) => io?.to(String(room)).emit(event, payload),
  leaveRoom: async (io, room, target) => io?.in(String(room)).socketsLeave(String(target)),
  endTripRoom: async (io, room, payload) => {
    try { io?.to(String(room)).emit('trip-ended', payload); }
    finally { io?.in(String(room)).socketsLeave(String(room)); }
  },
}));
import { createTrip, endTrip, getTripByCode, getTripStatus, joinTrip, startTrip } from '../controllers/trip.controller.js';

const TRIP = '111111111111111111111111';
const HOST = '222222222222222222222222';
const MEMBER = '333333333333333333333333';
const VEHICLE = '444444444444444444444444';
let session;
let events;
let io;
let trip;

function query(value) {
  return { session: vi.fn().mockReturnThis(), populate: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject) };
}
function request(body = {}) {
  return { body, params: { tripId: TRIP }, user: { id: 'subject', googleId: 'subject', credentialHash: 'digest' },
    app: { get: () => io } };
}
function response() {
  return { statusCode: 200, body: null,
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; } };
}
function creationBody(overrides = {}) {
  return { username: 'Rider', source: 'London', destination: 'Oxford', tripMode: 'group',
    vehicleName: 'My car', vehicleType: 'car', ...overrides };
}
function joinBody(overrides = {}) {
  return { username: 'Rider', tripCode: 'abc123', vehicleName: 'My car', vehicleType: 'car', ...overrides };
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
  trip = { _id: TRIP, hostId: HOST, status: 'active', tripCode: 'ABC123', source: 'London',
    destination: 'Oxford', tripMode: 'group', hasStarted: false, startedAt: null };
  session = { withTransaction: vi.fn(async (fn) => {
    events.push('begin');
    try { const result = await fn(); events.push('commit'); return result; }
    catch (error) { events.push('abort'); throw error; }
  }), endSession: vi.fn() };
  mocks.startSession.mockResolvedValue(session);
  mocks.active.mockResolvedValue(true);
  mocks.randomInt.mockReturnValue(0);
  mocks.trip.findOne.mockImplementation(() => query(trip));
  mocks.trip.findById.mockImplementation(() => query(trip));
  mocks.trip.findOneAndUpdate.mockImplementation(async (_filter, update) => {
    events.push('fence'); return { ...trip, ...update.$set };
  });
  mocks.user.findOne.mockImplementation(() => query({ _id: HOST, tripId: TRIP, vehicleId: VEHICLE }));
  mocks.user.find.mockImplementation(() => query([]));
  mocks.user.countDocuments.mockResolvedValue(2);
  mocks.user.updateMany.mockImplementation(async () => { events.push('epochs'); return { modifiedCount: 2 }; });
  mocks.user.create.mockImplementation(async ([value]) => { events.push('member'); return [{ _id: MEMBER, ...value }]; });
  mocks.trip.create.mockImplementation(async ([value]) => { events.push('trip'); return [value]; });
  mocks.vehicle.create.mockImplementation(async ([value]) => { events.push('vehicle'); return [{ _id: VEHICLE, ...value }]; });
  mocks.vehicle.findOne.mockImplementation(() => query({ _id: VEHICLE, vehicleName: 'Existing car', type: 'car' }));
  mocks.del.mockImplementation(async () => { events.push('cache'); return 2; });
  io = {
    in: vi.fn((room) => ({ socketsLeave: vi.fn((target) => events.push(`evict:${room}:${target}`)) })),
    to: vi.fn((room) => ({ emit: vi.fn((event) => events.push(`emit:${event}:${room}`)) })),
  };
});

describe('host identity and trip status access', () => {
  test('outsider cannot start by supplying a known hostId as body userId', async () => {
    mocks.user.findOne.mockImplementation(() => query(null));
    const res = response();
    await startTrip(request({ userId: HOST }), res);
    expect(res.statusCode).toBe(403);
    expect(mocks.user.findOne).toHaveBeenCalledWith({ tripId: TRIP, authSub: 'subject' });
    expect(mocks.trip.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.del).not.toHaveBeenCalled();
    expectTransaction();
  });

  test('nonhost member cannot start even with isHost and known host ID', async () => {
    mocks.user.findOne.mockImplementation(() => query({ _id: MEMBER, tripId: TRIP, isHost: true }));
    const res = response();
    await startTrip(request({ userId: HOST, isHost: true }), res);
    expect(res.statusCode).toBe(403);
    expect(mocks.trip.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('host start derives trusted membership and performs the atomic shared fence', async () => {
    const req = request({ userId: MEMBER });
    const res = response();
    await startTrip(req, res);
    expect(res.statusCode).toBe(200);
    expect(req.user._id).toBe(HOST);
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledExactlyOnceWith(
      { _id: TRIP, hostId: HOST, status: 'active', hasStarted: false },
      { $set: { hasStarted: true, startedAt: expect.any(Date) }, $inc: { revision: 1 } },
      { session, new: true, runValidators: true },
    );
    expect(res.body).toEqual({ message: 'Trip started', tripId: TRIP, hasStarted: true, startedAt: expect.any(Date) });
    expect(events).toEqual(['begin', 'fence', 'commit', 'cache', `emit:trip-started:${TRIP}`]);
    expectTransaction();
  });

  test('already-started host retries preserve the original start date', async () => {
    trip.hasStarted = true;
    trip.startedAt = new Date('2026-01-01T00:00:00Z');
    const res = response();
    await startTrip(request(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.startedAt).toBe(trip.startedAt);
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: TRIP, status: 'active' }, { $inc: { revision: 1 } }, expect.objectContaining({ session }),
    );
  });

  test('outsider status read is denied before trip metadata is loaded', async () => {
    mocks.user.findOne.mockImplementation(() => query(null));
    const res = response();
    await getTripStatus(request(), res);
    expect(res.statusCode).toBe(403);
    expect(mocks.trip.findById).not.toHaveBeenCalled();
  });

  test('existing members can read completed status with frontend field shape intact', async () => {
    trip.status = 'completed';
    const res = response();
    await getTripStatus(request(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tripId: TRIP, tripCode: 'ABC123', source: 'London', destination: 'Oxford',
      tripMode: 'group', hasStarted: false, startedAt: null, hostId: HOST, status: 'completed' });
    expect(mocks.trip.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('authenticated invite preview does not expose host or participant identities', async () => {
    const req = request();
    req.params = { tripCode: 'abc123' };
    const res = response();
    await getTripByCode(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tripId: TRIP, tripCode: 'ABC123', source: 'London', destination: 'Oxford',
      participantCount: 2, hasStarted: false });
    expect(mocks.user.findOne).not.toHaveBeenCalled();
    expect(mocks.active).toHaveBeenCalledWith(req.user);
  });

  test.each([startTrip, endTrip, getTripStatus])('trip endpoint rejects ObjectId operator/array input before lookup', async (controller) => {
    const req = request();
    req.params.tripId = { $ne: null };
    const res = response();
    await controller(req, res);
    expect(res.statusCode).toBe(400);
    expect(mocks.startSession).not.toHaveBeenCalled();
  });
});

describe('atomic creation and joining', () => {
  test('creates host, trip and vehicle inside one majority transaction', async () => {
    const req = request(creationBody());
    const res = response();
    await createTrip(req, res);
    expect(res.statusCode).toBe(201);
    expect(mocks.randomInt).toHaveBeenCalledTimes(6);
    for (const create of [mocks.user.create, mocks.trip.create, mocks.vehicle.create]) {
      expect(create).toHaveBeenCalledWith(expect.any(Array), { session });
    }
    const host = mocks.user.create.mock.calls[0][0][0];
    const createdTrip = mocks.trip.create.mock.calls[0][0][0];
    const vehicle = mocks.vehicle.create.mock.calls[0][0][0];
    expect(host.tripId).toEqual(createdTrip._id);
    expect(host.vehicleId).toEqual(vehicle._id);
    expect(host.authSub).toBe('subject');
    expect(vehicle.tripId).toEqual(createdTrip._id);
    expect(createdTrip.hostId).toBe(MEMBER);
    expect(events.slice(0, 5)).toEqual(['begin', 'member', 'trip', 'vehicle', 'commit']);
    expect(res.body).toEqual({ tripId: createdTrip._id, userId: MEMBER, message: 'Trip created successfully',
      tripMode: 'group', vehicle: { id: vehicle._id, vehicleName: 'My car', type: 'car' },
      tripCode: 'AAAAAA', hasStarted: false });
    expectTransaction();
  });

  test('solo creation preserves started response and omits invitation code', async () => {
    const res = response();
    await createTrip(request(creationBody({ tripMode: 'solo' })), res);
    expect(res.statusCode).toBe(201);
    expect(res.body.hasStarted).toBe(true);
    expect(res.body).not.toHaveProperty('tripCode');
    expect(mocks.trip.create.mock.calls[0][0][0].startedAt).toBeInstanceOf(Date);
  });

  test('vehicle failure aborts the same transaction as host and trip with no publishing', async () => {
    mocks.vehicle.create.mockRejectedValue(new Error('secret database URI'));
    const res = response();
    await createTrip(request(creationBody()), res);
    expect(res.statusCode).toBe(500);
    expect(events).toEqual(['begin', 'member', 'trip', 'abort']);
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('secret');
    expectTransaction();
  });

  test('only an exact tripCode duplicate retries outside the aborted transaction', async () => {
    mocks.trip.create.mockRejectedValueOnce({ code: 11000, keyPattern: { tripCode: 1 } });
    const res = response();
    await createTrip(request(creationBody()), res);
    expect(res.statusCode).toBe(201);
    expect(mocks.startSession).toHaveBeenCalledTimes(2);
    expect(events.slice(0, 4)).toEqual(['begin', 'member', 'abort', 'begin']);
    expect(mocks.user.create).toHaveBeenCalledTimes(2);
    expect(mocks.randomInt).toHaveBeenCalledTimes(12);
  });

  test('tripCode collision retry is bounded to five aborted transactions', async () => {
    mocks.trip.create.mockRejectedValue({ code: 11000, keyPattern: { tripCode: 1 } });
    const res = response();
    await createTrip(request(creationBody()), res);
    expect(res.statusCode).toBe(409);
    expect(mocks.startSession).toHaveBeenCalledTimes(5);
    expect(session.endSession).toHaveBeenCalledTimes(5);
    expect(mocks.del).not.toHaveBeenCalled();
  });

  test.each([
    { code: 11000, keyPattern: { username: 1 } },
    { code: 11000, keyPattern: { tripId: 1, authSub: 1 } },
    { code: 11000, message: 'duplicate tripCode secret' },
    { message: 'duplicate tripCode secret' },
  ])('does not mistake non-tripCode errors for room collisions', async (error) => {
    mocks.trip.create.mockRejectedValue(error);
    const res = response();
    await createTrip(request(creationBody()), res);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });

  test.each([null, [], 'text', { vehicleType: 'truck' }])('creation safely rejects invalid bodies %j', async (input) => {
    const res = response();
    await createTrip(request(input), res);
    expect(res.statusCode).toBe(400);
    expect(mocks.startSession).not.toHaveBeenCalled();
  });

  test.each([{ tripCode: { $ne: null } }, { tripCode: ['ABC123'] }, { vehicleType: 'truck' }, { vehicleType: {} }])('join rejects malformed scalar inputs %j', async (input) => {
    const res = response();
    await joinTrip(request(joinBody(input)), res);
    expect(res.statusCode).toBe(400);
    expect(mocks.startSession).not.toHaveBeenCalled();
  });

  test('new join acquires the trip fence before rereading and inserting membership', async () => {
    mocks.user.findOne.mockImplementation(() => { events.push('membership-read'); return query(null); });
    const res = response();
    await joinTrip(request(joinBody()), res);
    expect(res.statusCode).toBe(200);
    expect(events.slice(0, 6)).toEqual(['begin', 'fence', 'membership-read', 'vehicle', 'member', 'commit']);
    expect(mocks.user.findOne).toHaveBeenCalledWith({ tripId: TRIP, authSub: 'subject' });
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: TRIP, status: 'active' }, { $inc: { revision: 1 } }, expect.objectContaining({ session }),
    );
    expect(res.body).toEqual({ tripId: TRIP, userId: MEMBER, source: 'London', destination: 'Oxford',
      tripMode: 'group', tripCode: 'ABC123', hasStarted: false,
      vehicle: { id: VEHICLE, vehicleName: 'My car', type: 'car' }, alreadyJoined: false });
    expectTransaction();
  });

  test('repeated join returns the existing own membership and vehicle unchanged', async () => {
    const res = response();
    await joinTrip(request(joinBody()), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.alreadyJoined).toBe(true);
    expect(res.body.userId).toBe(HOST);
    expect(res.body.vehicle.vehicleName).toBe('Existing car');
    expect(mocks.vehicle.create).not.toHaveBeenCalled();
    expect(mocks.user.create).not.toHaveBeenCalled();
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test('concurrent unique membership conflict recovers via another fenced transaction', async () => {
    mocks.user.findOne.mockReturnValueOnce(query(null));
    mocks.user.create.mockRejectedValueOnce({ code: 11000, keyPattern: { tripId: 1, authSub: 1 } });
    const res = response();
    await joinTrip(request(joinBody()), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.alreadyJoined).toBe(true);
    expect(res.body.userId).toBe(HOST);
    expect(mocks.startSession).toHaveBeenCalledTimes(2);
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.vehicle.create).toHaveBeenCalledTimes(1);
    expect(events).toContain('abort');
    expect(events.filter((value) => value === 'cache')).toHaveLength(1);
  });

  test('duplicate join recovery fails closed when trip ended before retry', async () => {
    mocks.user.findOne.mockReturnValueOnce(query(null));
    mocks.user.create.mockRejectedValueOnce({ code: 11000, keyPattern: { tripId: 1, authSub: 1 } });
    mocks.trip.findOne.mockReturnValueOnce(query(trip)).mockReturnValueOnce(query(null));
    const res = response();
    await joinTrip(request(joinBody()), res);
    expect(res.statusCode).toBe(404);
    expect(mocks.del).not.toHaveBeenCalled();
  });

  test('unrelated username conflict does not invoke duplicate membership recovery', async () => {
    mocks.user.findOne.mockReturnValueOnce(query(null));
    mocks.user.create.mockRejectedValue({ code: 11000, keyPattern: { username: 1 } });
    const res = response();
    await joinTrip(request(joinBody()), res);
    expect(res.statusCode).toBe(409);
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
  });
});

describe('end transaction and realtime propagation', () => {
  test('host end fences the trip then all membership epochs in one transaction', async () => {
    const res = response();
    await endTrip(request({ userId: MEMBER }), res);
    expect(res.statusCode).toBe(200);
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: TRIP, hostId: HOST, status: 'active' },
      { $set: { status: 'completed', completedAt: expect.any(Date) }, $inc: { revision: 1 } },
      { session, new: true, runValidators: true },
    );
    expect(mocks.user.updateMany).toHaveBeenCalledWith({ tripId: TRIP }, {
      $set: { telemetryEnabled: false }, $inc: { membershipEpoch: 1 },
    }, { session, runValidators: true });
    expect(events).toEqual(['begin', 'fence', 'epochs', 'commit', 'cache', `emit:trip-ended:${TRIP}`, `evict:${TRIP}:${TRIP}`]);
    expectTransaction();
  });

  test('driver transaction callback retry produces no precommit or duplicate lifecycle events', async () => {
    session.withTransaction.mockImplementation(async (fn) => {
      await fn(); // Simulate discarded snapshot after a transient commit conflict.
      events.push('retry');
      const result = await fn();
      events.push('commit');
      return result;
    });
    const res = response();
    await endTrip(request(), res);
    expect(res.statusCode).toBe(200);
    expect(mocks.user.findOne).toHaveBeenCalledTimes(2);
    expect(mocks.trip.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(events.filter((event) => event === `emit:trip-ended:${TRIP}`)).toHaveLength(1);
    expect(events.indexOf('commit')).toBeLessThan(events.indexOf('cache'));
  });

  test('end broadcast failure still attempts room eviction and reports propagation failure', async () => {
    io.to.mockImplementation(() => ({ emit: () => { throw new Error('private adapter URI'); } }));
    const res = response();
    await endTrip(request(), res);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('PROPAGATION_FAILED');
    expect(events.at(-1)).toBe(`evict:${TRIP}:${TRIP}`);
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('private');
  });

  test('failed final credential assertion aborts membership changes before publication', async () => {
    mocks.active.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('revocation store unavailable'));
    const res = response();
    await endTrip(request(), res);
    expect(res.statusCode).toBe(500);
    expect(mocks.user.updateMany).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['begin', 'fence', 'epochs', 'abort']);
    expect(mocks.del).not.toHaveBeenCalled();
    expect(io.in).not.toHaveBeenCalled();
    expectTransaction();
  });

  test('membership epoch update failure aborts before cache or room side effects', async () => {
    mocks.user.updateMany.mockRejectedValue(new Error('secret database details'));
    const res = response();
    await endTrip(request(), res);
    expect(res.statusCode).toBe(500);
    expect(mocks.del).not.toHaveBeenCalled();
    expect(io.in).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain('secret');
    expectTransaction();
  });
});
