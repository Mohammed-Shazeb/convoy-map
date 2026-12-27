import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const dotenv = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('dotenv/config', () => { dotenv.load(); return {}; });
const security = vi.hoisted(() => ({ active: vi.fn(), eval: vi.fn(), del: vi.fn() }));
vi.mock('../middleware/auth.middleware.js', () => ({
  assertCredentialActive: security.active,
  revokeCredential: vi.fn(),
  AuthError: class AuthError extends Error {},
}));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => ({ status: 'ready', eval: security.eval, del: security.del }) }));
vi.mock('../utils/logger.js', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// Keep realtime transport isolated; MongoDB persistence and migration remain real.
vi.mock('../services/realtime.js', () => {
  const operations = new WeakMap();
  function invalidate(socket, room) {
    const operation = operations.get(socket)?.get(String(room));
    if (operation) operation.generation++;
  }
  return {
    beginTripOperation(socket, room) {
      if (!socket) return { assertCurrent() {}, close() {} };
      if (!operations.has(socket)) operations.set(socket, new Map());
      const trips = operations.get(socket);
      const key = String(room);
      if (!trips.has(key)) trips.set(key, { generation: 0, references: 0 });
      const operation = trips.get(key);
      operation.references++;
      const generation = operation.generation;
      let closed = false;
      return {
        assertCurrent() {
          if (closed || operation.generation !== generation) {
            throw Object.assign(new Error('Trip authorization changed'), { code: 'MEMBERSHIP_CHANGED', status: 403 });
          }
        },
        close() {
          if (closed) return;
          closed = true;
          if (--operation.references === 0) trips.delete(key);
        },
      };
    },
    broadcastRoom: async (socket, room, event, payload) => { socket?.to(String(room)).emit(event, payload); },
    leaveRoom: async (socket, room, target) => {
      invalidate(socket, target);
      socket?.in(String(room)).socketsLeave(String(target));
    },
    endTripRoom: async (socket, room, payload) => {
      invalidate(socket, room);
      socket?.to(String(room)).emit('trip-ended', payload);
      socket?.in(String(room)).socketsLeave(String(room));
    },
  };
});

import User from '../models/user.model.js';
import Trip from '../models/trip.model.js';
import Vehicle from '../models/vehicle.model.js';
import { ingestLocation, flushLocationQueue, shutdownLocationQueue } from '../controllers/location.controller.js';
import { joinTrip, startTrip, endTrip } from '../controllers/trip.controller.js';
import { migrateSecurity } from '../scripts/migrate-security.js';

let replica;
let trip;
let host;
let version;
let emit;
let io;
const user = { id: 'host-subject', googleId: 'host-subject', kind: 'session', expiresAt: Date.now() + 3600000 };
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() {} });

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replica.getUri(), { dbName: 'convoy-isolated-security', autoIndex: false });
  await Promise.all([User.createIndexes(), Trip.createIndexes(), Vehicle.createIndexes()]);
}, 180000);

afterAll(async () => {
  await shutdownLocationQueue();
  await mongoose.disconnect();
  await replica?.stop();
}, 30000);

async function seedTelemetry() {
  await Promise.all([User.deleteMany({}), Trip.deleteMany({}), Vehicle.deleteMany({})]);
  security.active.mockReset().mockResolvedValue(user);
  security.del.mockReset().mockResolvedValue(1);
  version = 0;
  security.eval.mockReset().mockImplementation(async () => String(++version));
  const tripId = new mongoose.Types.ObjectId();
  host = await User.create({ username: 'Host', authSub: user.googleId, tripId, isHost: true });
  trip = await Trip.create({ _id: tripId, hostId: host._id, tripCode: 'TEST23', source: 'Delhi', destination: 'Agra', tripMode: 'group' });
  emit = vi.fn();
  io = { to: () => ({ emit }), in: () => ({ socketsLeave: vi.fn(), disconnectSockets: vi.fn() }) };
}

async function queue(observedAt = Date.now()) {
  const calls = security.eval.mock.calls.length;
  const promise = ingestLocation(user, String(trip._id), { lat: 28.6, lng: 77.2, speed: 36, heading: 180, observedAt }, io);
  promise.catch(() => {});
  await vi.waitFor(() => expect(security.eval.mock.calls.length).toBeGreaterThan(calls), { interval: 2 });
  await Promise.resolve();
  return { promise };
}

function req(identity = user, body = {}) {
  return { user: { ...identity }, params: { tripId: String(trip._id) }, body, app: { get: () => io } };
}

describe('isolated MongoDB replica-set persistence', () => {
  beforeEach(seedTelemetry);

  test('commits a versioned location before acknowledging it', async () => {
    const { promise } = await queue();
    await flushLocationQueue();
    const result = await promise;
    const stored = await User.findById(host._id).lean();
    expect(stored.locationVersion).toBe(result.locationVersion);
    expect(stored.location).toEqual({ lat: 28.6, lng: 77.2 });
    expect(stored.observedAt).toBeInstanceOf(Date);
    expect(emit).toHaveBeenCalledWith('receive-location', expect.objectContaining({ locationVersion: 1 }));
  });

  test('rejects a queued version superseded by another writer', async () => {
    const { promise } = await queue();
    await User.updateOne({ _id: host._id }, { $set: { locationVersion: 20, location: { lat: 20, lng: 30 } } });
    await flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'STALE_LOCATION' });
    expect((await User.findById(host._id)).locationVersion).toBe(20);
    expect(emit).not.toHaveBeenCalled();
  });

  test('rejects telemetry after the host ends the trip', async () => {
    const { promise } = await queue();
    const res = response();
    await endTrip(req(), res);
    expect(res.statusCode).toBe(200);
    emit.mockClear();
    await flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'TRIP_INACTIVE' });
    expect((await User.findById(host._id)).telemetryEnabled).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  test('an outsider cannot start a trip using the real host ID', async () => {
    const res = response();
    await startTrip(req({ ...user, id: 'outsider', googleId: 'outsider' }, { userId: String(host._id) }), res);
    expect(res.statusCode).toBe(403);
    expect((await Trip.findById(trip._id)).hasStarted).toBe(false);
  });

  test('concurrent joins create one membership and one vehicle', async () => {
    const member = { ...user, id: 'member-subject', googleId: 'member-subject' };
    const body = { username: 'Member', tripCode: trip.tripCode, vehicleName: 'Car', vehicleType: 'car' };
    const a = response();
    const b = response();
    await Promise.all([joinTrip(req(member, body), a), joinTrip(req(member, body), b)]);
    expect([a.statusCode, b.statusCode].every((code) => code === 200 || code === 201)).toBe(true);
    expect(await User.countDocuments({ tripId: trip._id, authSub: member.googleId })).toBe(1);
    expect(await Vehicle.countDocuments({ tripId: trip._id })).toBe(1);
  });

  test('unique membership index rejects a direct duplicate insert', async () => {
    await expect(User.create({ username: 'Duplicate', authSub: user.googleId, tripId: trip._id })).rejects.toMatchObject({ code: 11000 });
  });
});

describe('isolated security migration', () => {
  let db;
  let users;
  let trips;

  beforeEach(async () => {
    // Reuse only the disposable replica-set client, never an environment-provided URI.
    db = mongoose.connection.getClient().db('convoy-isolated-migration');
    await db.dropDatabase();
    users = db.collection('users');
    trips = db.collection('trips');
  });

  async function seedLegacy() {
    const active = new mongoose.Types.ObjectId();
    const completed = new mongoose.Types.ObjectId();
    const cancelled = new mongoose.Types.ObjectId();
    await trips.insertMany([
      { _id: active, tripCode: 'LEG001', status: 'active' },
      { _id: completed, tripCode: 'LEG002', status: 'completed' },
      { _id: cancelled, tripCode: 'LEG003', status: 'cancelled', revision: 9 },
    ]);
    await users.insertMany([
      { _id: 'active', tripId: active, authSub: 'legacy' },
      { _id: 'completed', tripId: completed, authSub: 'legacy' },
      { _id: 'cancelled', tripId: cancelled, authSub: 'legacy' },
      { _id: 'detached', tripId: null, authSub: 'legacy' },
      { _id: 'detached-missing', authSub: 'legacy' },
      { _id: 'preserved', tripId: active, authSub: 'existing', membershipEpoch: 4, locationVersion: 12, telemetryEnabled: false },
    ]);
    return { active, completed, cancelled };
  }

  async function snapshot() {
    return {
      users: await users.find().sort({ _id: 1 }).toArray(),
      trips: await trips.find().sort({ _id: 1 }).toArray(),
      userIndexes: await users.listIndexes().toArray(),
      tripIndexes: await trips.listIndexes().toArray(),
    };
  }

  async function expectSecurityIndexes() {
    const userIndexes = await users.listIndexes().toArray();
    const tripIndexes = await trips.listIndexes().toArray();
    expect(userIndexes).toHaveLength(2);
    expect(tripIndexes).toHaveLength(2);
    const membershipIndex = userIndexes.find((index) => index.name !== '_id_');
    const codeIndex = tripIndexes.find((index) => index.name !== '_id_');
    expect(membershipIndex.key).toEqual({ tripId: 1, authSub: 1 });
    expect(membershipIndex.unique).toBe(true);
    expect(membershipIndex.partialFilterExpression).toEqual({ tripId: { $type: 'objectId' } });
    expect(codeIndex.key).toEqual({ tripCode: 1 });
    expect(codeIndex.unique).toBe(true);
    expect(codeIndex).not.toHaveProperty('partialFilterExpression');
    expect(codeIndex).not.toHaveProperty('sparse');
  }

  test('importing the migration does not load dotenv', () => {
    expect(dotenv.load).not.toHaveBeenCalled();
  });

  test('checks an empty database without creating collections, then applies both indexes', async () => {
    expect(await migrateSecurity(db)).toEqual({ readyForMigration: true, membershipsNeedingBackfill: 0 });
    expect(await db.listCollections().toArray()).toEqual([]);
    expect(await migrateSecurity(db, true)).toEqual({ applied: true, backfilledMemberships: 0 });
    await expectSecurityIndexes();
  });

  test('migration check leaves all legacy records and indexes unchanged', async () => {
    await seedLegacy();
    const before = await snapshot();
    expect(await migrateSecurity(db, false)).toEqual({ readyForMigration: true, membershipsNeedingBackfill: 5 });
    expect(await snapshot()).toEqual(before);
  });

  test('fresh migration creates both enforcing indexes and backfills only missing fields', async () => {
    const { active, completed, cancelled } = await seedLegacy();
    expect(await users.listIndexes().toArray()).toHaveLength(1);
    expect(await trips.listIndexes().toArray()).toHaveLength(1);
    const preserved = await users.findOne({ _id: 'preserved' });
    expect(await migrateSecurity(db, true)).toEqual({ applied: true, backfilledMemberships: 5 });
    await expectSecurityIndexes();
    for (const id of ['active', 'completed', 'cancelled', 'detached', 'detached-missing']) {
      expect(await users.findOne({ _id: id })).toMatchObject({
        membershipEpoch: 1, locationVersion: 0, telemetryEnabled: id === 'active',
      });
    }
    expect(await users.findOne({ _id: 'preserved' })).toEqual(preserved);
    expect((await trips.findOne({ _id: active })).revision).toBe(0);
    expect((await trips.findOne({ _id: completed })).revision).toBe(0);
    expect((await trips.findOne({ _id: cancelled })).revision).toBe(9);
    await expect(trips.insertOne({ tripCode: 'LEG001' })).rejects.toMatchObject({ code: 11000 });
    await expect(users.insertOne({ tripId: active, authSub: 'legacy' })).rejects.toMatchObject({ code: 11000 });
    await users.insertMany([{ tripId: null, authSub: 'legacy' }, { authSub: 'legacy' }]);
  });

  test('repeated migration leaves backfilled records and indexes unchanged', async () => {
    await seedLegacy();
    await migrateSecurity(db, true);
    const before = await snapshot();
    expect(await migrateSecurity(db, true)).toEqual({ applied: true, backfilledMemberships: 0 });
    expect(await snapshot()).toEqual(before);
  });

  test.each([
    ['tripCode_1', 'tripId_1_authSub_1'],
    ['legacy_trip_code', 'legacy_membership'],
  ])('reuses equivalent indexes named %s and %s', async (tripIndexName, membershipIndexName) => {
    await seedLegacy();
    await trips.createIndex({ tripCode: 1 }, { name: tripIndexName, unique: true });
    await users.createIndex({ tripId: 1, authSub: 1 }, {
      name: membershipIndexName, unique: true, partialFilterExpression: { tripId: { $type: 'objectId' } },
    });
    const before = await snapshot();
    expect(await migrateSecurity(db, true)).toEqual({ applied: true, backfilledMemberships: 5 });
    const after = await snapshot();
    expect(after.userIndexes).toEqual(before.userIndexes);
    expect(after.tripIndexes).toEqual(before.tripIndexes);
    expect(await migrateSecurity(db, true)).toEqual({ applied: true, backfilledMemberships: 0 });
    expect(await snapshot()).toEqual(after);
  });

  describe.each([false, true])('duplicate preflight with apply=%s', (apply) => {
    test('rejects duplicate trip codes without changing any records or indexes', async () => {
      await seedLegacy();
      await trips.insertOne({ tripCode: 'LEG001', status: 'completed' });
      const before = await snapshot();
      await expect(migrateSecurity(db, apply)).rejects.toThrow('Duplicate trip codes must be resolved before migration');
      expect(await snapshot()).toEqual(before);
    });

    test('rejects duplicate memberships before creating even the trip-code index', async () => {
      const { active } = await seedLegacy();
      await users.insertOne({ tripId: active, authSub: 'legacy' });
      const before = await snapshot();
      await expect(migrateSecurity(db, apply)).rejects.toThrow('Duplicate trip memberships must be resolved before migration');
      expect(await snapshot()).toEqual(before);
    });
  });
});
