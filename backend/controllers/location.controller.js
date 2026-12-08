import mongoose from 'mongoose';
import Trip from '../models/trip.model.js';
import User from '../models/user.model.js';
import { getRedisClient } from '../utils/redisClient.js';
import { assertCredentialActive } from '../middleware/auth.middleware.js';
import { validateTelemetry, validateTripId } from '../utils/validation.js';
import { logger } from '../utils/logger.js';
import { beginTripOperation, broadcastRoom } from '../services/realtime.js';

const FLUSH_MS = 250;
const MAX_BATCH = 128;
const MAX_PENDING = 512;
const POSTCOMMIT_CONCURRENCY = 16;
const CONFIRMATION_TIMEOUT_MS = 15000;
const pending = new Map();
const inFlight = new Set();
let timer = null;
let flushing = null;
let stopping = false;

const reserveVersionScript = `
if redis.call('EXISTS', KEYS[1]) == 1 then return redis.error_reply('RATE_LIMITED') end
local version = math.max(tonumber(redis.call('GET', KEYS[2]) or '0'), tonumber(ARGV[1]))
if version >= 9007199254740990 then return redis.error_reply('VERSION_EXHAUSTED') end
redis.call('SET', KEYS[1], '1', 'PX', 1000)
redis.call('SET', KEYS[2], string.format('%.0f', version + 1), 'EX', 2592000)
return string.format('%.0f', version + 1)
`;

export class LocationError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'LocationError';
    this.code = code;
    this.status = status;
  }
}

function settle(entry, error, value) {
  if (entry.settled) return;
  entry.settled = true;
  clearTimeout(entry.timeout);
  if (pending.get(entry.userId) === entry) pending.delete(entry.userId);
  if (error) entry.reject(error);
  else entry.resolve(value);
}

function scheduleFlush(delay = FLUSH_MS) {
  if (timer || flushing || stopping || pending.size === 0) return;
  timer = setTimeout(() => {
    timer = null;
    void flushLocationQueue().catch(() => {
      logger.error('Location scheduler failed', { code: 'FLUSH_FAILED' });
    });
  }, delay);
  timer.unref?.();
}

function isCurrent(member, entry) {
  return member && String(member.tripId) === entry.tripId &&
    member.authSub === entry.identity.googleId && member.telemetryEnabled === true &&
    member.membershipEpoch === entry.membershipEpoch &&
    (member.locationVersion ?? 0) < entry.version &&
    (!member.observedAt || new Date(member.observedAt).getTime() < entry.observedAt);
}

function realtimeFailure(error) {
  if (error instanceof LocationError) return error;
  if (error?.code === 'MEMBERSHIP_CHANGED' && error?.status === 403) {
    return new LocationError('MEMBERSHIP_CHANGED', 403, 'Trip authorization changed');
  }
  return new LocationError('REALTIME_UNAVAILABLE', 503, 'Location broadcast was not confirmed');
}

async function persistTripBatch(tripId, entries) {
  let session;
  let candidates = [];
  let accepted = [];
  const guards = new Map();
  try {
    // Capture revocation generations before even session acquisition can yield.
    for (const entry of entries) {
      if (!guards.has(entry.io)) {
        try { guards.set(entry.io, beginTripOperation(entry.io, tripId)); }
        catch (error) { throw realtimeFailure(error); }
      }
    }
    session = await mongoose.startSession();
    await session.withTransaction(async () => {
      accepted = [];
      // MongoDB may retry this callback: never reuse an earlier authorization result.
      const authorized = await Promise.all(entries.map(async (entry) => {
        if (entry.settled) return false;
        try {
          await assertCredentialActive(entry.identity);
          return !entry.settled;
        } catch {
          settle(entry, new LocationError('UNAUTHORIZED', 401, 'Authentication is no longer valid'));
          return false;
        }
      }));
      candidates = entries.filter((entry, index) => authorized[index]);
      if (candidates.length === 0) return;

      const trip = await Trip.findOneAndUpdate(
        { _id: tripId, status: 'active' },
        { $inc: { revision: 1 } },
        { session, new: true, maxTimeMS: 3000 },
      ).lean();
      if (!trip) throw new LocationError('TRIP_INACTIVE', 409, 'Trip is no longer active');

      const members = await User.find({ _id: { $in: candidates.map((entry) => entry.userId) }, tripId })
        .session(session).maxTimeMS(3000).lean();
      const byId = new Map(members.map((member) => [String(member._id), member]));
      accepted = candidates.filter((entry) => !entry.settled && isCurrent(byId.get(entry.userId), entry));
      if (accepted.length === 0) return;

      const operations = accepted.map((entry) => ({
        updateOne: {
          filter: {
            _id: entry.userId,
            tripId,
            authSub: entry.identity.googleId,
            membershipEpoch: entry.membershipEpoch,
            telemetryEnabled: true,
            $and: [
              { $or: [{ locationVersion: { $exists: false } }, { locationVersion: { $lt: entry.version } }] },
              { $or: [{ observedAt: null }, { observedAt: { $lt: new Date(entry.observedAt) } }] },
            ],
          },
          update: { $set: {
            location: { lat: entry.lat, lng: entry.lng },
            speed: entry.speed,
            heading: entry.heading,
            observedAt: new Date(entry.observedAt),
            lastLocationUpdate: new Date(entry.receivedAt),
            locationVersion: entry.version,
          } },
          upsert: false,
        },
      }));
      const result = await User.bulkWrite(operations, { session, ordered: false });
      if (result.matchedCount !== operations.length) {
        throw new LocationError('WRITE_CONFLICT', 409, 'Membership or location changed during persistence');
      }
      try {
        // Every accepted write must still be authorized, even if its caller timed out.
        await Promise.all(accepted.map((entry) => assertCredentialActive(entry.identity)));
      } catch {
        throw new LocationError('UNAUTHORIZED', 401, 'Authentication is no longer valid');
      }
    }, {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority', j: true, wtimeoutMS: 5000 },
      maxCommitTimeMS: 5000,
      timeoutMS: 10000,
    });

    const acceptedIds = new Set(accepted.map((entry) => entry.userId));
    for (const entry of candidates) {
      if (!acceptedIds.has(entry.userId)) {
        settle(entry, new LocationError('STALE_LOCATION', 409, 'Location is stale or membership has changed'));
      }
    }
    if (accepted.length) {
      try {
        const redis = getRedisClient();
        if (redis) await redis.del(`trip:${tripId}:locations`, `trip:${tripId}:participants`);
      } catch {
        logger.warn('Location cache invalidation failed', { code: 'CACHE_UNAVAILABLE', tripId });
      }
    }
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(POSTCOMMIT_CONCURRENCY, accepted.length) }, async () => {
      while (next < accepted.length) {
        const entry = accepted[next++];
        if (entry.settled) continue;
        try {
          await assertCredentialActive(entry.identity);
        } catch {
          settle(entry, new LocationError('UNAUTHORIZED', 401, 'Authentication is no longer valid'));
          continue;
        }
        if (entry.settled) continue;
        const payload = {
          userId: entry.userId,
          latitude: entry.lat,
          longitude: entry.lng,
          speed: entry.speed,
          heading: entry.heading,
          observedAt: new Date(entry.observedAt).toISOString(),
          timestamp: new Date(entry.receivedAt).toISOString(),
          locationVersion: entry.version,
          membershipEpoch: entry.membershipEpoch,
        };
        try {
          const guard = guards.get(entry.io);
          guard.assertCurrent();
          let current;
          try {
            current = await User.exists({
              _id: entry.userId,
              tripId,
              authSub: entry.identity.googleId,
              membershipEpoch: entry.membershipEpoch,
              telemetryEnabled: true,
              locationVersion: entry.version,
            }).maxTimeMS(2000);
          } catch {
            throw new LocationError('PERSISTENCE_FAILED', 503, 'Location was not confirmed; retry with a fresh observation');
          }
          guard.assertCurrent();
          if (!current) throw new LocationError('STALE_LOCATION', 409, 'Location is stale or membership has changed');
          if (entry.settled) continue;
          // No await between the generation check and broadcastRoom's synchronous emit.
          await broadcastRoom(entry.io, tripId, 'receive-location', payload);
          guard.assertCurrent();
          settle(entry, null, payload);
        } catch (error) {
          const failure = realtimeFailure(error);
          logger.warn('Persisted location publication rejected', { code: failure.code, tripId });
          settle(entry, failure);
        }
      }
    }));
  } catch (error) {
    const failure = error instanceof LocationError
      ? error
      : new LocationError('PERSISTENCE_FAILED', 503, 'Location was not confirmed; retry with a fresh observation');
    logger.warn('Location batch rejected', { code: failure.code, tripId, count: entries.length });
    for (const entry of entries) settle(entry, failure);
  } finally {
    for (const guard of guards.values()) guard.close();
    if (session) {
      try { await session.endSession(); }
      catch { logger.warn('Location transaction cleanup failed', { code: 'SESSION_CLEANUP_FAILED' }); }
    }
  }
}

export function flushLocationQueue() {
  if (flushing) return flushing;
  if (timer) clearTimeout(timer);
  timer = null;
  if (pending.size === 0) return Promise.resolve();
  const entries = [...pending.values()].slice(0, MAX_BATCH);
  for (const entry of entries) {
    pending.delete(entry.userId);
    inFlight.add(entry);
  }
  const groups = new Map();
  for (const entry of entries) {
    if (!groups.has(entry.tripId)) groups.set(entry.tripId, []);
    groups.get(entry.tripId).push(entry);
  }
  flushing = (async () => {
    try {
      for (const [tripId, batch] of groups) await persistTripBatch(tripId, batch);
    } catch {
      for (const entry of entries) settle(entry, new LocationError('PERSISTENCE_FAILED', 503, 'Location was not confirmed'));
      logger.error('Location worker failed', { code: 'FLUSH_FAILED' });
    } finally {
      for (const entry of entries) inFlight.delete(entry);
      flushing = null;
      scheduleFlush(pending.size >= MAX_BATCH ? 0 : FLUSH_MS);
    }
  })();
  return flushing;
}

export async function ingestLocation(identity, requestedTripId, data, io) {
  const tripId = validateTripId(requestedTripId);
  const telemetry = validateTelemetry(data);
  if (stopping) throw new LocationError('SERVER_STOPPING', 503, 'Server is shutting down');
  if (pending.size + inFlight.size >= MAX_PENDING) throw new LocationError('QUEUE_FULL', 503, 'Location pipeline is at capacity');
  await assertCredentialActive(identity);
  const member = await User.findOne({ authSub: identity.googleId, tripId, telemetryEnabled: true }).maxTimeMS(2000).lean();
  if (!member) throw new LocationError('FORBIDDEN', 403, 'Not an active trip participant');
  if (!Number.isSafeInteger(member.membershipEpoch) || member.membershipEpoch < 1) {
    throw new LocationError('MEMBERSHIP_NOT_READY', 409, 'Trip membership requires migration');
  }
  if (member.observedAt && new Date(member.observedAt).getTime() >= telemetry.observedAt) {
    throw new LocationError('STALE_LOCATION', 409, 'Observation is not newer than the stored location');
  }
  const userId = String(member._id);
  const redis = getRedisClient();
  if (!redis) throw new LocationError('AUTH_UNAVAILABLE', 401, 'Authentication service unavailable');
  let version;
  try {
    version = Number(await redis.eval(reserveVersionScript, 2,
      `telemetry:{${userId}}:rate`, `telemetry:{${userId}}:version`, member.locationVersion ?? 0));
  } catch (error) {
    if (error.message === 'RATE_LIMITED') throw new LocationError('RATE_LIMITED', 429, 'Maximum one location update per second');
    throw new LocationError('AUTH_UNAVAILABLE', 401, 'Security service unavailable');
  }
  if (!Number.isSafeInteger(version) || version <= (member.locationVersion ?? 0)) {
    throw new LocationError('VERSION_INVALID', 503, 'Unable to reserve a location version');
  }
  if (stopping || pending.size + inFlight.size >= MAX_PENDING) {
    throw new LocationError('QUEUE_FULL', 503, 'Location pipeline is at capacity');
  }
  const previous = pending.get(userId);
  if (previous && (previous.version >= version || previous.observedAt >= telemetry.observedAt)) {
    throw new LocationError('STALE_LOCATION', 409, 'Observation was superseded');
  }
  if (previous) settle(previous, new LocationError('SUPERSEDED', 409, 'A newer observation superseded this update'));
  return new Promise((resolve, reject) => {
    const entry = { ...telemetry, userId, tripId, identity, io, version, membershipEpoch: member.membershipEpoch, resolve, reject, settled: false };
    entry.timeout = setTimeout(() => {
      settle(entry, new LocationError('CONFIRMATION_TIMEOUT', 503, 'Persistence was not confirmed in time'));
    }, CONFIRMATION_TIMEOUT_MS);
    entry.timeout.unref?.();
    pending.set(userId, entry);
    if (pending.size >= MAX_BATCH && timer) { clearTimeout(timer); timer = null; }
    scheduleFlush(pending.size >= MAX_BATCH ? 0 : FLUSH_MS);
  });
}

export async function shutdownLocationQueue() {
  stopping = true;
  if (timer) clearTimeout(timer);
  timer = null;
  for (const entry of pending.values()) settle(entry, new LocationError('SERVER_STOPPING', 503, 'Server is shutting down'));
  pending.clear();
  if (flushing) await flushing;
}

function sendError(res, error) {
  const known = Number.isInteger(error.status) && error.status >= 400 && error.status < 600;
  logger.warn('Location request rejected', { code: known ? error.code : 'LOCATION_FAILED' });
  return res.status(known ? error.status : 503).json({
    message: known ? error.message : 'Location service unavailable',
    error: known ? error.code : 'LOCATION_FAILED',
  });
}

export const updateLocation = async (req, res) => {
  try {
    const location = await ingestLocation(req.user, req.params.tripId, req.body, req.app.get('io'));
    return res.status(200).json({ message: 'Location persisted', location });
  } catch (error) { return sendError(res, error); }
};

async function readMembers(req) {
  const tripId = validateTripId(req.params.tripId);
  await assertCredentialActive(req.user);
  const member = await User.exists({ tripId, authSub: req.user.googleId }).maxTimeMS(2000);
  if (!member) throw new LocationError('FORBIDDEN', 403, 'Not a trip participant');
  const users = await User.find({ tripId }).populate('vehicleId')
    .select('username isHost location speed heading lastLocationUpdate observedAt locationVersion membershipEpoch vehicleId')
    .maxTimeMS(3000).lean();
  return { tripId, users };
}

function hydrate(user) {
  return {
    userId: String(user._id), username: user.username, isHost: user.isHost,
    vehicle: user.vehicleId ? { id: String(user.vehicleId._id), vehicleName: user.vehicleId.vehicleName, type: user.vehicleId.type } : null,
    online: Boolean(user.lastLocationUpdate && Date.now() - new Date(user.lastLocationUpdate).getTime() <= 25000),
  };
}

export const getTripLiveLocations = async (req, res) => {
  try {
    const { tripId, users } = await readMembers(req);
    return res.json({ tripId, locations: users.map((user) => ({
      ...hydrate(user), location: user.location, speed: user.speed, heading: user.heading,
      lastLocationUpdate: user.lastLocationUpdate, observedAt: user.observedAt,
      locationVersion: user.locationVersion, membershipEpoch: user.membershipEpoch,
    })) });
  } catch (error) { return sendError(res, error); }
};

export const getTripParticipants = async (req, res) => {
  try {
    const { tripId, users } = await readMembers(req);
    return res.json({ tripId, count: users.length, participants: users.map(hydrate) });
  } catch (error) { return sendError(res, error); }
};
