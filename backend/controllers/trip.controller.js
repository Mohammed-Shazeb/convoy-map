import { randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import Trip from '../models/trip.model.js';
import User from '../models/user.model.js';
import Vehicle from '../models/vehicle.model.js';
import { assertCredentialActive, AuthError } from '../middleware/auth.middleware.js';
import { getRedisClient } from '../utils/redisClient.js';
import { sanitizeUsername, sanitizeVehicleName, sanitizeLocation } from '../utils/validation.js';
import { logger } from '../utils/logger.js';
import { broadcastRoom, leaveRoom, endTripRoom } from '../services/realtime.js';

const TRANSACTION_OPTIONS = {
    readConcern: { level: 'snapshot' },
    writeConcern: { w: 'majority' },
    readPreference: 'primary',
    maxCommitTimeMS: 5000,
    timeoutMS: 10000,
};
const VEHICLE_TYPES = ['car', 'bike', 'others'];

class LifecycleError extends Error {
    constructor(status, message, code = 'LIFECYCLE_ERROR') {
        super(message);
        this.name = 'LifecycleError';
        this.status = status;
        this.code = code;
    }
}

function fail(status, message, code) {
    throw new LifecycleError(status, message, code);
}

function requireIdentity(req) {
    const googleId = req.user?.googleId;
    if (typeof googleId !== 'string' || !googleId.trim()) {
        fail(401, 'Google auth required');
    }
    return googleId;
}

function objectId(value, name = 'tripId') {
    if (typeof value !== 'string' || !/^[a-fA-F0-9]{24}$/.test(value)) {
        fail(400, `${name} must be a valid ObjectId`);
    }
    return value;
}

function body(req) {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        fail(400, 'A JSON object body is required');
    }
    return req.body;
}

function code(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9]{6}$/.test(value.trim())) {
        fail(400, 'tripCode must be a valid six-character code');
    }
    return value.trim().toUpperCase();
}

function handleError(res, error, message) {
    if (error instanceof LifecycleError) {
        return res.status(error.status).json({ message: error.message, code: error.code });
    }
    if (error instanceof AuthError) {
        const status = error.status === 503 || error.statusCode === 503 ? 503 : 401;
        return res.status(status).json({
            message: status === 503 ? 'Authentication service unavailable' : 'Google auth required',
            code: status === 503 ? 'AUTH_UNAVAILABLE' : 'UNAUTHORIZED',
        });
    }
    // Never log database messages, key values, credentials or arbitrary error objects.
    logger.error(message, {
        name: ['ValidationError', 'CastError', 'MongoServerError'].includes(error?.name) ? error.name : 'Error',
        code: Number.isInteger(error?.code) ? error.code : undefined,
    });
    const status = error?.code === 11000 ? 409 : error?.name === 'ValidationError' ? 400 : 500;
    return res.status(status).json({ message, code: status === 409 ? 'CONFLICT' : 'REQUEST_FAILED' });
}

async function transaction(req, operation) {
    requireIdentity(req);
    const session = await mongoose.startSession();
    try {
        return await session.withTransaction(async () => {
            const googleId = requireIdentity(req);
            await assertCredentialActive(req.user);
            const result = await operation(session, googleId);
            await assertCredentialActive(req.user);
            return result;
        }, TRANSACTION_OPTIONS);
    } finally {
        await session.endSession();
    }
}

async function memberFor(req, tripId, googleId, session) {
    const member = await User.findOne({ tripId, authSub: googleId }).session(session);
    if (!member) fail(403, 'Trip membership required');
    // This ID is derived from authenticated membership, never from request body IDs.
    req.user._id = member._id;
    return member;
}

async function activeTrip(tripId, session) {
    const trip = await Trip.findOne({ _id: tripId, status: 'active' }).session(session);
    if (!trip) fail(404, 'Trip not found or inactive');
    return trip;
}

async function fenceTrip(tripId, session) {
    const trip = await Trip.findOneAndUpdate(
        { _id: tripId, status: 'active' },
        { $inc: { revision: 1 } },
        { session, new: true, runValidators: true },
    );
    if (!trip) fail(404, 'Trip not found or inactive');
    return trip;
}

async function completeTrip(trip, member, session) {
    if (String(trip.hostId) !== String(member._id)) fail(403, 'Only host can end trip');
    // This write is the shared serialization fence, before changing any memberships.
    const ended = await Trip.findOneAndUpdate(
        { _id: trip._id, hostId: member._id, status: 'active' },
        { $set: { status: 'completed', completedAt: new Date() }, $inc: { revision: 1 } },
        { session, new: true, runValidators: true },
    );
    if (!ended) fail(404, 'Trip not found or inactive');
    await User.updateMany({ tripId: trip._id }, {
        $set: { telemetryEnabled: false },
        $inc: { membershipEpoch: 1 },
    }, { session, runValidators: true });
    return ended;
}

async function clearTripCaches(tripId) {
    const redis = getRedisClient();
    if (redis) await redis.del(`trip:${tripId}:locations`, `trip:${tripId}:participants`);
}

async function broadcastParticipants(tripId, io) {
    if (!io) return;
    const users = await User.find({ tripId })
        .populate('vehicleId')
        .select('username isHost vehicleId lastLocationUpdate');
    await broadcastRoom(io, tripId, 'participants-updated', {
        tripId,
        count: users.length,
        participants: users.map((user) => ({
            userId: user._id,
            username: user.username,
            isHost: user.isHost,
            vehicle: vehicleResponse(user.vehicleId),
        })),
    });
}

function vehicleResponse(vehicle) {
    return vehicle ? { id: vehicle._id, vehicleName: vehicle.vehicleName, type: vehicle.type } : null;
}

async function publishChange(req, tripId, { ended = null, departed = null, started = null } = {}) {
    const io = req.app?.get('io');
    let failed = false;
    // Evict only this membership, never all sockets belonging to the Google identity.
    try {
        if (departed) await leaveRoom(io, `membership:${departed}`, tripId);
    } catch {
        failed = true;
    }
    try {
        await clearTripCaches(tripId);
    } catch {
        failed = true;
    }
    try {
        if (ended && io) {
            await endTripRoom(io, tripId, {
                tripId, status: ended.status, completedAt: ended.completedAt,
            });
        } else if (!failed && started && io) {
            await broadcastRoom(io, tripId, 'trip-started', {
                tripId, hasStarted: true, startedAt: started.startedAt,
            });
        } else if (!failed && !ended) {
            await broadcastParticipants(tripId, io);
        }
    } catch {
        failed = true;
    }
    if (failed) {
        logger.error('Trip realtime propagation failed', { code: 'PROPAGATION_FAILED' });
        fail(503, 'Trip updated, but realtime propagation failed', 'PROPAGATION_FAILED');
    }
}

function roomCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ123456789';
    return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

function duplicateIndex(error, fields) {
    return error?.code === 11000 && error.keyPattern &&
        Object.keys(error.keyPattern).length === fields.length &&
        fields.every((field) => error.keyPattern[field] === 1);
}

export const createTrip = async (req, res) => {
    try {
        requireIdentity(req);
        const input = body(req);
        const username = sanitizeUsername(input.username);
        const source = sanitizeLocation(input.source);
        const destination = sanitizeLocation(input.destination);
        const vehicleName = sanitizeVehicleName(input.vehicleName);
        const tripMode = typeof input.tripMode === 'string' ? input.tripMode.toLowerCase() : null;
        const vehicleType = typeof input.vehicleType === 'string' ? input.vehicleType.toLowerCase() : null;
        if (!username || !source || !destination || !vehicleName ||
            !['solo', 'group'].includes(tripMode) || !VEHICLE_TYPES.includes(vehicleType)) {
            fail(400, 'Invalid username, source, destination, tripMode, vehicleName or vehicleType');
        }

        let created;
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const tripCode = roomCode();
            try {
                created = await transaction(req, async (session, googleId) => {
                    const tripId = new mongoose.Types.ObjectId();
                    const vehicleId = new mongoose.Types.ObjectId();
                    const [host] = await User.create([{
                        username, tripId, vehicleId, isHost: true, authProvider: 'google', authSub: googleId,
                    }], { session });
                    const [trip] = await Trip.create([{
                        _id: tripId, tripCode, source, destination, status: 'active', hostId: host._id,
                        tripMode, hasStarted: tripMode === 'solo', startedAt: tripMode === 'solo' ? new Date() : null,
                    }], { session });
                    const [vehicle] = await Vehicle.create([{
                        _id: vehicleId, tripId, vehicleName, type: vehicleType,
                    }], { session });
                    return { host, trip, vehicle };
                });
                break;
            } catch (error) {
                // Retry only a proven tripCode index collision, outside the aborted transaction.
                if (!duplicateIndex(error, ['tripCode']) || attempt === 4) throw error;
            }
        }
        const { trip, host, vehicle } = created;
        await publishChange(req, trip._id);
        return res.status(201).json({
            tripId: trip._id,
            userId: host._id,
            message: 'Trip created successfully',
            tripMode: trip.tripMode,
            vehicle: vehicleResponse(vehicle),
            ...(trip.tripMode === 'group' ? { tripCode: trip.tripCode } : {}),
            hasStarted: Boolean(trip.hasStarted),
        });
    } catch (error) {
        return handleError(res, error, 'Error creating trip');
    }
};

export const joinTrip = async (req, res) => {
    try {
        requireIdentity(req);
        const input = body(req);
        const username = sanitizeUsername(input.username);
        const tripCode = code(input.tripCode);
        const vehicleName = sanitizeVehicleName(input.vehicleName);
        const vehicleType = typeof input.vehicleType === 'string' ? input.vehicleType.toLowerCase() : null;
        if (!username || !vehicleName || !VEHICLE_TYPES.includes(vehicleType)) {
            fail(400, 'Invalid username, vehicleName or vehicleType');
        }
        const join = (existingOnly = false) => transaction(req, async (session, googleId) => {
            const found = await Trip.findOne({ tripCode, status: 'active' }).session(session);
            if (!found) fail(404, 'Invalid or inactive Trip Code');
            if (found.tripMode === 'solo') fail(400, 'This is a solo trip and cannot be joined');
            const trip = await fenceTrip(found._id, session);
            // Reread after acquiring the shared fence, including duplicate-join recovery.
            const existing = await User.findOne({ tripId: trip._id, authSub: googleId }).session(session);
            if (existing) {
                const vehicle = existing.vehicleId
                    ? await Vehicle.findOne({ _id: existing.vehicleId, tripId: trip._id }).session(session)
                    : null;
                return { trip, member: existing, vehicle, alreadyJoined: true };
            }
            if (existingOnly) fail(409, 'Membership changed; retry joining');
            const [vehicle] = await Vehicle.create([{
                tripId: trip._id, vehicleName, type: vehicleType,
            }], { session });
            const [member] = await User.create([{
                username, tripId: trip._id, vehicleId: vehicle._id,
                isHost: false, authProvider: 'google', authSub: googleId,
            }], { session });
            return { trip, member, vehicle, alreadyJoined: false };
        });
        let joined;
        try {
            joined = await join();
        } catch (error) {
            if (!duplicateIndex(error, ['tripId', 'authSub'])) throw error;
            joined = await join(true);
        }
        const { trip, member, vehicle, alreadyJoined } = joined;
        await publishChange(req, trip._id);
        return res.status(200).json({
            tripId: trip._id, userId: member._id, source: trip.source, destination: trip.destination,
            tripMode: trip.tripMode, tripCode: trip.tripCode, hasStarted: Boolean(trip.hasStarted),
            vehicle: vehicleResponse(vehicle), alreadyJoined,
        });
    } catch (error) {
        return handleError(res, error, 'Error joining trip');
    }
};

export const getTripByCode = async (req, res) => {
    try {
        requireIdentity(req);
        await assertCredentialActive(req.user);
        const tripCode = code(req.params?.tripCode);
        const trip = await Trip.findOne({ tripCode, status: 'active' });
        if (!trip) fail(404, 'No active trip found with that code');
        if (trip.tripMode === 'solo') fail(400, 'This is a solo trip and cannot be joined');
        const participantCount = await User.countDocuments({ tripId: trip._id });
        // Authenticated code holders receive route preview, not host/member identities.
        return res.status(200).json({
            tripId: trip._id, tripCode: trip.tripCode, source: trip.source,
            destination: trip.destination, participantCount, hasStarted: Boolean(trip.hasStarted),
        });
    } catch (error) {
        return handleError(res, error, 'Error looking up trip');
    }
};

export const getTripStatus = async (req, res) => {
    try {
        const tripId = objectId(req.params?.tripId);
        const trip = await transaction(req, async (session, googleId) => {
            await memberFor(req, tripId, googleId, session);
            // Completed memberships retain access for ended-trip recovery in the frontend.
            const found = await Trip.findById(tripId).session(session);
            if (!found) fail(404, 'Trip not found');
            return found;
        });
        return res.status(200).json({
            tripId: trip._id, tripCode: trip.tripCode, source: trip.source,
            destination: trip.destination, tripMode: trip.tripMode, hasStarted: Boolean(trip.hasStarted),
            startedAt: trip.startedAt, hostId: trip.hostId, status: trip.status,
        });
    } catch (error) {
        return handleError(res, error, 'Error fetching trip status');
    }
};

export const startTrip = async (req, res) => {
    try {
        const tripId = objectId(req.params?.tripId);
        const trip = await transaction(req, async (session, googleId) => {
            const member = await memberFor(req, tripId, googleId, session);
            const found = await activeTrip(tripId, session);
            if (String(found.hostId) !== String(member._id)) fail(403, 'Only host can start trip');
            if (found.hasStarted) return fenceTrip(tripId, session);
            const started = await Trip.findOneAndUpdate(
                { _id: tripId, hostId: member._id, status: 'active', hasStarted: false },
                { $set: { hasStarted: true, startedAt: new Date() }, $inc: { revision: 1 } },
                { session, new: true, runValidators: true },
            );
            if (!started) fail(409, 'Trip changed; retry starting');
            return started;
        });
        await publishChange(req, trip._id, { started: trip });
        return res.status(200).json({
            message: 'Trip started', tripId: trip._id, hasStarted: true, startedAt: trip.startedAt,
        });
    } catch (error) {
        return handleError(res, error, 'Error starting trip');
    }
};

export const endTrip = async (req, res) => {
    try {
        const tripId = objectId(req.params?.tripId);
        const trip = await transaction(req, async (session, googleId) => {
            const member = await memberFor(req, tripId, googleId, session);
            const found = await activeTrip(tripId, session);
            return completeTrip(found, member, session);
        });
        await publishChange(req, trip._id, { ended: trip });
        return res.status(200).json({
            message: 'Trip ended successfully', tripId: trip._id,
            status: trip.status, completedAt: trip.completedAt,
        });
    } catch (error) {
        return handleError(res, error, 'Error ending trip');
    }
};

async function removeMembership(req, deleting) {
    const input = body(req);
    const scope = {};
    if (input.tripId !== undefined) scope.tripId = objectId(input.tripId);
    if (deleting && input.userId !== undefined) scope._id = objectId(input.userId, 'userId');
    if (!scope.tripId && (!deleting || !scope._id)) {
        fail(400, deleting ? 'tripId or userId is required' : 'tripId is required');
    }
    const result = await transaction(req, async (session, googleId) => {
        const member = await User.findOne({ ...scope, authSub: googleId }).session(session);
        if (!member) fail(403, 'Trip membership required');
        req.user._id = member._id;
        const tripId = member.tripId;
        let ended = null;
        if (tripId) {
            const trip = await activeTrip(tripId, session);
            if (String(trip.hostId) === String(member._id)) {
                ended = await completeTrip(trip, member, session);
            } else {
                await fenceTrip(tripId, session);
            }
        }
        const memberScope = { _id: member._id, authSub: googleId, tripId };
        if (deleting) {
            await User.deleteOne(memberScope, { session });
        } else if (!ended) {
            await User.updateOne(memberScope, {
                $set: {
                    tripId: null, vehicleId: null, isHost: false, telemetryEnabled: false,
                    'location.lat': null, 'location.lng': null, speed: 0, heading: 0,
                    observedAt: null, lastLocationUpdate: null,
                },
                $inc: { membershipEpoch: 1 },
            }, { session, runValidators: true });
        }
        // Host leave is an end operation: retain its membership for ended-trip recovery.
        if ((deleting || !ended) && member.vehicleId && tripId) {
            await Vehicle.deleteOne({ _id: member.vehicleId, tripId }, { session });
        }
        return { memberId: member._id, tripId, ended };
    });
    if (result.tripId) {
        await publishChange(req, result.tripId, {
            ended: result.ended, departed: result.ended ? null : result.memberId,
        });
    }
    return result.memberId;
}

// Shared by the user membership endpoints; no server/auth initialization side effects here.
export const tripLifecycle = { requireIdentity, objectId, handleError, removeMembership };
