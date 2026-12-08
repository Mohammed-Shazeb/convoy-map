import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findOne: vi.fn(), find: vi.fn(), exists: vi.fn(), bulkWrite: vi.fn(), tripWrite: vi.fn(),
  startSession: vi.fn(), transaction: vi.fn(), endSession: vi.fn(), active: vi.fn(), eval: vi.fn(), del: vi.fn(),
  broadcastRoom: vi.fn(), beginTripOperation: vi.fn(),
}));
vi.mock('mongoose', () => ({ default: { startSession: mocks.startSession } }));
vi.mock('../models/user.model.js', () => ({ default: { findOne: mocks.findOne, find: mocks.find, exists: mocks.exists, bulkWrite: mocks.bulkWrite } }));
vi.mock('../models/trip.model.js', () => ({ default: { findOneAndUpdate: mocks.tripWrite } }));
vi.mock('../middleware/auth.middleware.js', () => ({ assertCredentialActive: mocks.active }));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => ({ eval: mocks.eval, del: mocks.del }) }));
vi.mock('../utils/logger.js', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('../services/realtime.js', () => ({ broadcastRoom: mocks.broadcastRoom, beginTripOperation: mocks.beginTripOperation }));

const tripId = '111111111111111111111111';
const userId = '222222222222222222222222';
const identity = { googleId: 'owner', expiresAt: 1900000000000 };
const now = 1800000000000;
let member;
let members;
let controller;
let io;
let emit;
let version;
let operations;
let guards;

function invalidateOperation(socket = io, room = tripId) {
  const operation = operations.get(socket)?.get(room);
  if (operation) operation.generation++;
}
function query(value) {
  const result = { then: (resolve, reject) => Promise.resolve(value).then(resolve, reject) };
  for (const name of ['lean', 'maxTimeMS', 'session', 'select', 'populate']) result[name] = vi.fn(() => result);
  return result;
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}
function sample(offset = 0) { return { lat: 28, lng: 77, speed: 36, heading: 90, observedAt: now + offset }; }
async function queue(data = sample(), credential = identity) {
  const promise = controller.ingestLocation(credential, tripId, data, io);
  promise.catch(() => {});
  await vi.advanceTimersByTimeAsync(0);
  return { promise };
}
async function queueBatch(count) {
  members = Array.from({ length: count }, (_, index) => ({
    ...member, _id: (index + 2).toString(16).padStart(24, '0'), authSub: `owner-${index}`,
  }));
  member = members[0];
  const entries = [];
  for (const participant of members) entries.push(await queue(sample(), { ...identity, googleId: participant.authSub }));
  return entries;
}

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  member = { _id: userId, tripId, authSub: 'owner', membershipEpoch: 1, telemetryEnabled: true, locationVersion: 0, observedAt: null };
  members = [member];
  version = 0;
  operations = new Map();
  guards = [];
  mocks.beginTripOperation.mockImplementation((socket, room) => {
    if (!operations.has(socket)) operations.set(socket, new Map());
    const trips = operations.get(socket);
    if (!trips.has(room)) trips.set(room, { generation: 0, references: 0 });
    const operation = trips.get(room);
    operation.references++;
    const generation = operation.generation;
    let closed = false;
    const guard = {
      assertCurrent: vi.fn(() => {
        if (closed || operation.generation !== generation) {
          throw Object.assign(new Error('Trip authorization changed'), { code: 'MEMBERSHIP_CHANGED', status: 403 });
        }
      }),
      close: vi.fn(() => {
        if (closed) return;
        closed = true;
        if (--operation.references === 0) trips.delete(room);
      }),
    };
    guards.push(guard);
    return guard;
  });
  mocks.active.mockResolvedValue(identity);
  mocks.findOne.mockImplementation(({ authSub }) => {
    const participant = members.find((candidate) => candidate.authSub === authSub);
    return query(participant ? { ...participant } : null);
  });
  mocks.find.mockImplementation(() => query(members.map((participant) => ({ ...participant }))));
  mocks.exists.mockImplementation((filter) => {
    const participant = members.find((candidate) => Object.entries(filter).every(([key, value]) => candidate[key] === value));
    return query(participant ? { _id: participant._id } : null);
  });
  mocks.tripWrite.mockImplementation(() => query({ _id: tripId, status: 'active' }));
  mocks.eval.mockImplementation(async () => String(++version));
  mocks.del.mockResolvedValue(1);
  mocks.transaction.mockImplementation(async (fn) => {
    const snapshot = members.map((participant) => ({ ...participant }));
    try { return await fn(); }
    catch (error) {
      members = snapshot;
      member = members[0];
      throw error;
    }
  });
  mocks.endSession.mockResolvedValue(undefined);
  mocks.startSession.mockResolvedValue({ withTransaction: mocks.transaction, endSession: mocks.endSession });
  mocks.bulkWrite.mockImplementation(async (operations) => {
    for (const { updateOne } of operations) {
      Object.assign(members.find((participant) => participant._id === updateOne.filter._id), updateOne.update.$set);
    }
    return { matchedCount: operations.length };
  });
  mocks.broadcastRoom.mockImplementation(async (socket, room, event, payload) => { socket?.to(room).emit(event, payload); });
  emit = vi.fn();
  io = { to: vi.fn(() => ({ emit })) };
  controller = await import('../controllers/location.controller.js');
});

afterEach(async () => {
  await controller.shutdownLocationQueue();
  vi.useRealTimers();
  for (const guard of guards) expect(guard.close).toHaveBeenCalledOnce();
  for (const trips of operations.values()) expect(trips.size).toBe(0);
});

describe('confirmed monotonic telemetry', () => {
  test('automatically commits a small batch after 250 ms instead of waiting seconds', async () => {
    const { promise } = await queue(sample());
    await vi.advanceTimersByTimeAsync(249);
    expect(mocks.bulkWrite).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toMatchObject({ userId });
    expect(mocks.broadcastRoom).toHaveBeenCalledOnce();
  });
  test('acknowledges and broadcasts only after a matched write commits', async () => {
    const commit = deferred();
    const transaction = mocks.transaction.getMockImplementation();
    mocks.transaction.mockImplementation(async (fn) => { await transaction(fn); await commit.promise; });
    const { promise } = await queue({ ...sample(), userId: 'victim', locationVersion: 999 });
    let confirmed = false;
    promise.then(() => { confirmed = true; });
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.bulkWrite).toHaveBeenCalledOnce();
    expect(confirmed).toBe(false);
    expect(emit).not.toHaveBeenCalled();
    commit.resolve();
    await flush;
    const result = await promise;
    expect(result.userId).toBe(userId);
    expect(result.locationVersion).toBe(1);
    expect(confirmed).toBe(true);
    expect(emit).toHaveBeenCalledOnce();
    expect(mocks.bulkWrite.mock.calls[0][0][0].updateOne).toMatchObject({ upsert: false });
    expect(mocks.bulkWrite.mock.calls[0][0][0].updateOne.filter).toEqual({
      _id: userId, tripId, authSub: identity.googleId, membershipEpoch: 1, telemetryEnabled: true,
      $and: [
        { $or: [{ locationVersion: { $exists: false } }, { locationVersion: { $lt: 1 } }] },
        { $or: [{ observedAt: null }, { observedAt: { $lt: new Date(now) } }] },
      ],
    });
  });

  test('awaits publication confirmation before acknowledging a persisted update', async () => {
    const publication = deferred();
    mocks.broadcastRoom.mockImplementation(async (socket, room, event, payload) => {
      socket.to(room).emit(event, payload);
      await publication.promise;
    });
    const { promise } = await queue();
    let confirmed = false;
    promise.then(() => { confirmed = true; });
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(member.locationVersion).toBe(1);
    expect(emit).toHaveBeenCalledOnce();
    expect(confirmed).toBe(false);
    publication.resolve();
    await flush;
    const result = await promise;
    expect(confirmed).toBe(true);
    expect(mocks.broadcastRoom).toHaveBeenCalledWith(io, tripId, 'receive-location', result);
  });

  test('rejects failed publication explicitly even if the write and local emit succeeded', async () => {
    const publication = deferred();
    mocks.broadcastRoom.mockImplementation(async (socket, room, event, payload) => {
      socket.to(room).emit(event, payload);
      await publication.promise;
    });
    const { promise } = await queue();
    const success = vi.fn();
    promise.then(success, () => {});
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(member.locationVersion).toBe(1);
    expect(emit).toHaveBeenCalledOnce();
    expect(success).not.toHaveBeenCalled();
    publication.reject(Object.assign(new Error('Redis publish failed'), { code: 'REALTIME_UNAVAILABLE', status: 503 }));
    await flush;
    await expect(promise).rejects.toMatchObject({ code: 'REALTIME_UNAVAILABLE', status: 503 });
    expect(success).not.toHaveBeenCalled();
  });

  test('allows persistence without an io instance in unit scenarios', async () => {
    io = undefined;
    const { promise } = await queue();
    await controller.flushLocationQueue();
    const result = await promise;
    expect(result.locationVersion).toBe(1);
    expect(mocks.broadcastRoom).toHaveBeenCalledWith(undefined, tripId, 'receive-location', result);
    expect(emit).not.toHaveBeenCalled();
  });

  test('rejects zero matched writes without a successful acknowledgement or broadcast', async () => {
    mocks.bulkWrite.mockResolvedValue({ matchedCount: 0 });
    const { promise } = await queue();
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'WRITE_CONFLICT' });
    expect(emit).not.toHaveBeenCalled();
  });

  test('rejects a failed write rather than claiming volatile data was accepted', async () => {
    mocks.bulkWrite.mockRejectedValue(new Error('database unavailable'));
    const { promise } = await queue();
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'PERSISTENCE_FAILED' });
    expect(emit).not.toHaveBeenCalled();
  });

  test('an older failed batch cannot replace a new pending sample', async () => {
    let rejectWrite;
    mocks.bulkWrite.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectWrite = reject; }));
    const first = await queue();
    const flushing = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    const second = await queue(sample(1000));
    rejectWrite(new Error('write failed'));
    await flushing;
    await expect(first.promise).rejects.toMatchObject({ code: 'PERSISTENCE_FAILED' });
    await controller.flushLocationQueue();
    expect((await second.promise).locationVersion).toBe(2);
    expect(member.observedAt.getTime()).toBe(now + 1000);
  });

  test('coalescing explicitly rejects the superseded caller', async () => {
    const first = await queue();
    const second = await queue(sample(1000));
    await expect(first.promise).rejects.toMatchObject({ code: 'SUPERSEDED' });
    await controller.flushLocationQueue();
    expect((await second.promise).locationVersion).toBe(2);
    expect(mocks.bulkWrite).toHaveBeenCalledOnce();
  });

  test('a newer database version fences an older worker', async () => {
    const { promise } = await queue();
    member.locationVersion = 10;
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'STALE_LOCATION' });
    expect(mocks.bulkWrite).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('a membership epoch change fences queued telemetry', async () => {
    const { promise } = await queue();
    member.membershipEpoch = 2;
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'STALE_LOCATION' });
    expect(emit).not.toHaveBeenCalled();
  });

  test('trip completion prevents queued writes', async () => {
    const { promise } = await queue();
    mocks.tripWrite.mockImplementation(() => query(null));
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'TRIP_INACTIVE' });
    expect(mocks.bulkWrite).not.toHaveBeenCalled();
  });

  test('revocation after queueing prevents persistence', async () => {
    const { promise } = await queue();
    mocks.active.mockRejectedValue(new Error('revoked'));
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
    expect(mocks.bulkWrite).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('reauthorizes before writes and before commit on every transaction attempt', async () => {
    const { promise } = await queue();
    const snapshot = { ...member };
    let attempt = 0;
    const checks = [];
    mocks.active.mockImplementation(async () => { checks.push(attempt); return identity; });
    mocks.transaction.mockImplementation(async (fn) => {
      for (attempt = 1; attempt <= 2; attempt++) {
        members = [{ ...snapshot }];
        member = members[0];
        await fn();
      }
      attempt = 0;
    });
    await controller.flushLocationQueue();
    expect((await promise).locationVersion).toBe(1);
    expect(checks).toEqual([1, 1, 2, 2, 0]);
    expect(mocks.tripWrite).toHaveBeenCalledTimes(2);
    expect(mocks.bulkWrite).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledOnce();
  });

  test('revocation between automatic retries prevents another write or stale accepted broadcast', async () => {
    const { promise } = await queue();
    const snapshot = { ...member };
    let attempt = 0;
    const checks = [];
    mocks.active.mockImplementation(async () => {
      checks.push(attempt);
      if (attempt === 2) throw new Error('revoked between attempts');
      return identity;
    });
    mocks.transaction.mockImplementation(async (fn) => {
      for (attempt = 1; attempt <= 2; attempt++) {
        members = [{ ...snapshot }];
        member = members[0];
        await fn();
      }
      attempt = 0;
    });
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
    expect(checks).toEqual([1, 1, 2]);
    expect(mocks.tripWrite).toHaveBeenCalledOnce();
    expect(mocks.bulkWrite).toHaveBeenCalledOnce();
    expect(member.locationVersion).toBe(0);
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('revoking one accepted credential after bulkWrite aborts the entire transaction', async () => {
    const entries = await queueBatch(2);
    const write = mocks.bulkWrite.getMockImplementation();
    mocks.bulkWrite.mockImplementation(async (operations) => {
      const result = await write(operations);
      mocks.active.mockImplementation(async (credential) => {
        if (credential.googleId === 'owner-1') throw new Error('revoked before commit');
        return credential;
      });
      return result;
    });
    await controller.flushLocationQueue();
    for (const { promise } of entries) {
      await expect(promise).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
    }
    await expect(mocks.transaction.mock.results[0].value).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
    expect(mocks.bulkWrite).toHaveBeenCalledOnce();
    expect(members.every((participant) => participant.locationVersion === 0 && participant.observedAt === null)).toBe(true);
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('revocation after commit prevents publication and acknowledgement', async () => {
    const { promise } = await queue();
    mocks.del.mockImplementation(async () => { mocks.active.mockRejectedValue(new Error('revoked after commit')); });
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
    expect(member.locationVersion).toBe(1);
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test.each([
    ['membership removal', () => { members = []; }],
    ['trip departure', () => { member.tripId = null; }],
    ['identity change', () => { member.authSub = 'another-owner'; }],
    ['membership epoch change', () => { member.membershipEpoch++; }],
    ['telemetry disablement', () => { member.telemetryEnabled = false; }],
    ['newer location version', () => { member.locationVersion++; }],
  ])('%s during cache invalidation rejects the committed location without emitting', async (_name, change) => {
    const cache = deferred();
    mocks.del.mockReturnValue(cache.promise);
    const { promise } = await queue();
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(member.locationVersion).toBe(1);
    expect(mocks.del).toHaveBeenCalledOnce();
    expect(mocks.exists).not.toHaveBeenCalled();
    change();
    cache.resolve(1);
    await flush;
    await expect(promise).rejects.toMatchObject({ code: 'STALE_LOCATION', status: 409 });
    expect(mocks.exists).toHaveBeenCalledExactlyOnceWith({
      _id: userId, tripId, authSub: identity.googleId, membershipEpoch: 1, telemetryEnabled: true, locationVersion: 1,
    });
    expect(mocks.exists.mock.results[0].value.maxTimeMS).toHaveBeenCalledExactlyOnceWith(2000);
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('completed revocation during cache invalidation rejects before the database check', async () => {
    const cache = deferred();
    mocks.del.mockReturnValue(cache.promise);
    const { promise } = await queue();
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(member.locationVersion).toBe(1);
    invalidateOperation();
    cache.resolve(1);
    await flush;
    await expect(promise).rejects.toMatchObject({ code: 'MEMBERSHIP_CHANGED', status: 403 });
    expect(mocks.exists).not.toHaveBeenCalled();
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('captures the generation before awaiting session acquisition', async () => {
    const session = deferred();
    mocks.startSession.mockReturnValue(session.promise);
    const { promise } = await queue();
    const flush = controller.flushLocationQueue();
    expect(mocks.beginTripOperation).toHaveBeenCalledExactlyOnceWith(io, tripId);
    invalidateOperation();
    session.resolve({ withTransaction: mocks.transaction, endSession: mocks.endSession });
    await flush;
    await expect(promise).rejects.toMatchObject({ code: 'MEMBERSHIP_CHANGED', status: 403 });
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('generation change during the final database query prevents a stale emit', async () => {
    const check = deferred();
    mocks.exists.mockReturnValue(query(check.promise));
    const { promise } = await queue();
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.exists).toHaveBeenCalledOnce();
    expect(guards[0].assertCurrent).toHaveBeenCalledOnce();
    invalidateOperation();
    check.resolve({ _id: userId });
    await flush;
    await expect(promise).rejects.toMatchObject({ code: 'MEMBERSHIP_CHANGED', status: 403 });
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('generation change during publication prevents successful acknowledgement', async () => {
    const publication = deferred();
    mocks.broadcastRoom.mockImplementation(async (socket, room, event, payload) => {
      socket.to(room).emit(event, payload);
      await publication.promise;
    });
    const { promise } = await queue();
    const success = vi.fn();
    promise.then(success, () => {});
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).toHaveBeenCalledOnce();
    expect(guards[0].assertCurrent).toHaveBeenCalledTimes(2);
    expect(guards[0].close).not.toHaveBeenCalled();
    invalidateOperation();
    publication.resolve();
    await flush;
    await expect(promise).rejects.toMatchObject({ code: 'MEMBERSHIP_CHANGED', status: 403 });
    expect(success).not.toHaveBeenCalled();
    expect(guards[0].assertCurrent).toHaveBeenCalledTimes(3);
  });

  test('final database errors fail closed without leaking their code, status or message', async () => {
    mocks.exists.mockImplementation(() => ({ maxTimeMS: vi.fn().mockRejectedValue(
      Object.assign(new Error('private database details'), { code: 'PRIVATE_DB_ERROR', status: 418 }),
    ) }));
    const { promise } = await queue();
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({
      code: 'PERSISTENCE_FAILED', status: 503, message: 'Location was not confirmed; retry with a fresh observation',
    });
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('entries that time out during the database check are never published', async () => {
    const check = deferred();
    mocks.exists.mockReturnValue(query(check.promise));
    const { promise } = await queue();
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.exists).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15000);
    await expect(promise).rejects.toMatchObject({ code: 'CONFIRMATION_TIMEOUT' });
    check.resolve({ _id: userId });
    await flush;
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('releases acquired guards when acquiring another io guard fails', async () => {
    const entries = await queueBatch(2);
    io = { to: vi.fn(() => ({ emit })) };
    members.push({ ...member, _id: '333333333333333333333333', authSub: 'third-owner' });
    entries.push(await queue(sample(), { ...identity, googleId: 'third-owner' }));
    const begin = mocks.beginTripOperation.getMockImplementation();
    mocks.beginTripOperation.mockImplementation((socket, room) => {
      if (socket === io) throw new Error('private realtime details');
      return begin(socket, room);
    });
    await controller.flushLocationQueue();
    expect(mocks.beginTripOperation).toHaveBeenCalledTimes(2);
    expect(guards).toHaveLength(1);
    expect(mocks.startSession).not.toHaveBeenCalled();
    for (const { promise } of entries) {
      await expect(promise).rejects.toMatchObject({
        code: 'REALTIME_UNAVAILABLE', status: 503, message: 'Location broadcast was not confirmed',
      });
    }
    expect(emit).not.toHaveBeenCalled();
  });

  test('releases guards even when session acquisition fails', async () => {
    mocks.startSession.mockRejectedValue(new Error('session unavailable'));
    const { promise } = await queue();
    await controller.flushLocationQueue();
    await expect(promise).rejects.toMatchObject({ code: 'PERSISTENCE_FAILED', status: 503 });
    expect(guards).toHaveLength(1);
    expect(emit).not.toHaveBeenCalled();
  });

  test('releases guards before session cleanup even if cleanup fails', async () => {
    mocks.endSession.mockRejectedValue(new Error('session cleanup failed'));
    const { promise } = await queue();
    await controller.flushLocationQueue();
    expect((await promise).locationVersion).toBe(1);
    expect(mocks.endSession).toHaveBeenCalledOnce();
    expect(guards[0].close.mock.invocationCallOrder[0]).toBeLessThan(mocks.endSession.mock.invocationCallOrder[0]);
    expect(guards[0].assertCurrent).toHaveBeenCalledTimes(3);
  });

  test('postcommit authorization, database checks and publication use at most sixteen concurrent workers', async () => {
    const entries = await queueBatch(32);
    const authorization = deferred();
    const database = deferred();
    const publication = deferred();
    const exists = mocks.exists.getMockImplementation();
    mocks.exists.mockImplementation((filter) => query(database.promise.then(() => exists(filter))));
    let running = 0;
    let peak = 0;
    const postcommitCheck = vi.fn(async () => {
      running++;
      peak = Math.max(peak, running);
      await authorization.promise;
      running--;
      return identity;
    });
    const broadcast = mocks.broadcastRoom.getMockImplementation();
    mocks.broadcastRoom.mockImplementation(async (...args) => { await broadcast(...args); await publication.promise; });
    mocks.del.mockImplementation(async () => { mocks.active.mockImplementation(postcommitCheck); });
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(postcommitCheck).toHaveBeenCalledTimes(16);
    expect(emit).not.toHaveBeenCalled();
    authorization.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(postcommitCheck).toHaveBeenCalledTimes(16);
    expect(mocks.exists).toHaveBeenCalledTimes(16);
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    database.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(postcommitCheck).toHaveBeenCalledTimes(16);
    expect(mocks.exists).toHaveBeenCalledTimes(16);
    expect(mocks.broadcastRoom).toHaveBeenCalledTimes(16);
    publication.resolve();
    await flush;
    await Promise.all(entries.map(({ promise }) => promise));
    expect(postcommitCheck).toHaveBeenCalledTimes(32);
    expect(peak).toBe(16);
    expect(mocks.exists).toHaveBeenCalledTimes(32);
    expect(mocks.broadcastRoom).toHaveBeenCalledTimes(32);
    expect(emit).toHaveBeenCalledTimes(32);
    expect(mocks.beginTripOperation).toHaveBeenCalledExactlyOnceWith(io, tripId);
  });

  test('skips timed-out entries both before and after awaiting postcommit authorization', async () => {
    const entries = await queueBatch(32);
    const authorization = deferred();
    const postcommitCheck = vi.fn(() => authorization.promise);
    mocks.del.mockImplementation(async () => { mocks.active.mockImplementation(postcommitCheck); });
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(postcommitCheck).toHaveBeenCalledTimes(16);
    await vi.advanceTimersByTimeAsync(15000);
    for (const { promise } of entries) {
      await expect(promise).rejects.toMatchObject({ code: 'CONFIRMATION_TIMEOUT', status: 503 });
    }
    authorization.resolve(identity);
    await flush;
    expect(postcommitCheck).toHaveBeenCalledTimes(16);
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('still revalidates timed-out accepted writes before commit, but never publishes them', async () => {
    const { promise } = await queue();
    const write = deferred();
    mocks.bulkWrite.mockReturnValue(write.promise);
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.active).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15000);
    await expect(promise).rejects.toMatchObject({ code: 'CONFIRMATION_TIMEOUT' });
    mocks.active.mockRejectedValue(new Error('revoked while write was pending'));
    write.resolve({ matchedCount: 1 });
    await flush;
    expect(mocks.active).toHaveBeenCalledTimes(3);
    await expect(mocks.transaction.mock.results[0].value).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
    expect(mocks.broadcastRoom).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  test('rejects duplicate observation time', async () => {
    member.observedAt = new Date(now);
    await expect(controller.ingestLocation(identity, tripId, sample(), io)).rejects.toMatchObject({ code: 'STALE_LOCATION' });
    expect(mocks.eval).not.toHaveBeenCalled();
  });

  test('rejects missing membership and malformed payload before queueing', async () => {
    await expect(controller.ingestLocation(identity, tripId, null, io)).rejects.toMatchObject({ status: 400 });
    mocks.findOne.mockImplementation(() => query(null));
    await expect(controller.ingestLocation(identity, tripId, sample(), io)).rejects.toMatchObject({ status: 403 });
    expect(mocks.bulkWrite).not.toHaveBeenCalled();
  });

  test('Redis failure fails closed, with no database write', async () => {
    mocks.eval.mockRejectedValue(new Error('connection failed'));
    await expect(controller.ingestLocation(identity, tripId, sample(), io)).rejects.toMatchObject({ status: 401 });
    expect(mocks.bulkWrite).not.toHaveBeenCalled();
  });

  test('returns a controlled rate-limit error', async () => {
    mocks.eval.mockRejectedValue(new Error('RATE_LIMITED'));
    await expect(controller.ingestLocation(identity, tripId, sample(), io)).rejects.toMatchObject({ status: 429 });
  });

  test('flushes are single-flight even if new data arrives during persistence', async () => {
    const write = deferred();
    const bulkWrite = mocks.bulkWrite.getMockImplementation();
    mocks.bulkWrite.mockImplementationOnce(async (...args) => { await write.promise; return bulkWrite(...args); });
    const first = await queue();
    const flush = controller.flushLocationQueue();
    await vi.advanceTimersByTimeAsync(0);
    const second = await queue(sample(1000));
    expect(controller.flushLocationQueue()).toBe(flush);
    expect(mocks.bulkWrite).toHaveBeenCalledOnce();
    write.resolve();
    await flush;
    await first.promise;
    await controller.flushLocationQueue();
    await second.promise;
    expect(mocks.bulkWrite).toHaveBeenCalledTimes(2);
  });
});
