import mongoose from 'mongoose';
import Trip from '../models/trip.model.js';
import User from '../models/user.model.js';
import Vehicle from '../models/vehicle.model.js';
import generateRoomCode from '../utils/generateRoomCode.js';
import { getRedisClient } from '../utils/redisClient.js';
import { sanitizeUsername, sanitizeVehicleName, sanitizeLocation } from '../utils/validation.js';
import { logger } from '../utils/logger.js';

const redis = getRedisClient();

const cacheKeys = {
    locations: (tripId) => `trip:${tripId}:locations`,
    participants: (tripId) => `trip:${tripId}:participants`,
};

async function getAuthenticatedUser(req, tripId) {
    const googleId = req.authUser?.googleId;
    if (!googleId) return null;
    const query = tripId ? { authSub: googleId, tripId } : { authSub: googleId };
    return User.findOne(query);
}

async function broadcastParticipants(tripId, req) {
    const io = req.app?.get('io');
    if (!io) return;

    const users = await User.find({ tripId })
        .populate('vehicleId')
        .select('username isHost vehicleId lastLocationUpdate');

    const payload = {
        tripId,
        count: users.length,
        participants: users.map((user) => ({
            userId: user._id,
            username: user.username,
            isHost: user.isHost,
            vehicle: user.vehicleId
                ? {
                    id: user.vehicleId._id,
                    vehicleName: user.vehicleId.vehicleName,
                    type: user.vehicleId.type,
                }
                : null,
        })),
    };

    io.to(String(tripId)).emit('participants-updated', payload);
}

async function clearTripCaches(tripId) {
    if (!redis) return;
    try {
        await redis.del(cacheKeys.locations(tripId), cacheKeys.participants(tripId));
    } catch (err) {
        logger.warn('Redis clear failed', { error: err.message, tripId });
    }
}

export const createTrip = async (req, res) => {
    try {
        const { username, source, destination, tripMode, vehicleName, vehicleType } = req.body;
        
        // Sanitize inputs
        const sanitizedUsername = sanitizeUsername(username);
        const sanitizedSource = sanitizeLocation(source);
        const sanitizedDestination = sanitizeLocation(destination);
        const sanitizedVehicleName = sanitizeVehicleName(vehicleName);
        const normalizedTripMode = typeof tripMode === 'string' ? tripMode.toLowerCase() : tripMode;
        const normalizedVehicleType = typeof vehicleType === 'string' ? vehicleType.toLowerCase() : vehicleType;

        if (!sanitizedUsername || !sanitizedSource || !sanitizedDestination || !normalizedTripMode || !sanitizedVehicleName || !normalizedVehicleType) {
            logger.warn('Invalid trip creation input', { 
                username: !sanitizedUsername, 
                source: !sanitizedSource, 
                destination: !sanitizedDestination 
            });
            return res.status(400).json({
                message: 'Invalid input: username, source, destination, tripMode, vehicleName and vehicleType are required and must be valid',
            });
        }

        if (!['solo', 'group'].includes(normalizedTripMode)) {
            return res.status(400).json({ message: "tripMode must be either 'solo' or 'group'" });
        }

                // Generate trip code with retry on duplicate key errors.
                // Create the host once, then attempt to create the trip & vehicle
                // inside a transaction. On duplicate tripCode, retry without
                // recreating the host.
                const maxAttempts = 5;
                let newTrip = null;
                let vehicleData = null;
                let tripCode = null;

                const host = await User.create({
                    username: sanitizedUsername,
                    isHost: true,
                    authProvider: 'google',
                    authSub: req.authUser?.googleId || null,
                });

                let lastError = null;

                for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
                    tripCode = generateRoomCode();
                    const session = await mongoose.startSession();
                    session.startTransaction();

                    try {
                        newTrip = await Trip.create([
                            {
                                tripCode,
                                source: sanitizedSource,
                                destination: sanitizedDestination,
                                status: 'active',
                                hostId: host._id,
                                tripMode: normalizedTripMode,
                                hasStarted: normalizedTripMode === 'solo',
                                startedAt: normalizedTripMode === 'solo' ? new Date() : null,
                            },
                        ], { session });

                        // Trip.create with array returns an array
                        newTrip = newTrip[0];

                        const vehicleArr = await Vehicle.create([
                            {
                                tripId: newTrip._id,
                                vehicleName: sanitizedVehicleName,
                                type: normalizedVehicleType,
                            },
                        ], { session });

                        vehicleData = vehicleArr[0];

                        // Update the previously created host to link trip and vehicle
                        await User.updateOne({ _id: host._id }, { $set: { tripId: newTrip._id, vehicleId: vehicleData._id } }, { session });

                        await session.commitTransaction();
                        session.endSession();
                        break;
                    } catch (err) {
                        await session.abortTransaction();
                        session.endSession();

                        const isDuplicate = err?.code === 11000 || err?.message?.toLowerCase()?.includes('duplicate');
                        if (isDuplicate) {
                            lastError = err;
                            logger.warn('Trip code collision, retrying', { attempt, tripCode });
                            newTrip = null;
                            vehicleData = null;
                            continue;
                        }

                        throw err;
                    }
                }

                if (!newTrip || !host || !vehicleData) {
                    // Cleanup host if we failed to create a trip
                    try {
                        await User.findByIdAndDelete(host._id);
                    } catch (e) {
                        logger.warn('Failed to cleanup host after trip creation failure', { error: e.message, hostId: host._id });
                    }

                    logger.error('Failed to generate unique trip code', {
                        attempts: maxAttempts,
                        error: lastError?.message,
                    });
                    return res.status(500).json({ message: 'Failed to create trip code. Please try again.' });
                }

        await clearTripCaches(newTrip._id);
        broadcastParticipants(newTrip._id, req).catch((err) => {
            logger.warn('Failed to broadcast participants', { error: err.message });
        });

        logger.info('Trip created', { tripId: newTrip._id, tripMode: normalizedTripMode, hostId: host._id });

        const baseResponse = {
            tripId: newTrip._id,
            userId: host._id,
            message: 'Trip created successfully',
            tripMode: normalizedTripMode,
            vehicle: {
                id: vehicleData._id,
                vehicleName: vehicleData.vehicleName,
                type: vehicleData.type,
            },
        };

        if (normalizedTripMode === 'group') {
            return res.status(201).json({
                ...baseResponse,
                tripCode,
                hasStarted: false,
            });
        }

        return res.status(201).json({
            ...baseResponse,
            hasStarted: true,
        });
    } catch (error) {
        logger.error('Error creating trip', { error: error.message });
        return res.status(500).json({ message: 'Error creating trip', error: error.message });
    }
};

export const joinTrip = async (req, res) => {
    try {
        const { username, tripCode, vehicleName, vehicleType } = req.body;
        
        // Sanitize inputs
        const sanitizedUsername = sanitizeUsername(username);
        const sanitizedVehicleName = sanitizeVehicleName(vehicleName);
        const normalizedVehicleType = typeof vehicleType === 'string' ? vehicleType.toLowerCase() : vehicleType;

        if (!sanitizedUsername || !tripCode || !sanitizedVehicleName || !normalizedVehicleType) {
            logger.warn('Invalid trip join input', { tripCode: !!tripCode });
            return res.status(400).json({ message: 'Invalid input: username, tripCode, vehicleName and vehicleType are required and must be valid' });
        }

        const trip = await Trip.findOne({ tripCode: tripCode.toUpperCase(), status: 'active' });
        if (!trip) {
            return res.status(404).json({ message: 'Invalid or inactive Trip Code' });
        }

        if (trip.tripMode === 'solo') {
            return res.status(400).json({ message: 'This is a solo trip and cannot be joined' });
        }

        // Prevent duplicate joins using authSub (Google ID) as unique identifier
        const existingUserByAuth = await User.findOne({
            tripId: trip._id,
            authSub: req.authUser?.googleId || null,
        }).populate('vehicleId');

        if (existingUserByAuth && req.authUser?.googleId) {
            logger.info('User already joined trip', { userId: existingUserByAuth._id, tripId: trip._id });
            await clearTripCaches(trip._id);
            return res.status(200).json({
                tripId: trip._id,
                userId: existingUserByAuth._id,
                source: trip.source,
                destination: trip.destination,
                tripMode: trip.tripMode,
                tripCode: trip.tripCode,
                hasStarted: Boolean(trip.hasStarted),
                vehicle: existingUserByAuth.vehicleId
                    ? {
                        id: existingUserByAuth.vehicleId._id,
                        vehicleName: existingUserByAuth.vehicleId.vehicleName,
                        type: existingUserByAuth.vehicleId.type,
                    }
                    : null,
                alreadyJoined: true,
            });
        }

        const session = await mongoose.startSession();
        session.startTransaction();

        let newUser;
        let vehicleData;

        try {
            [newUser] = await User.create([{
                username: sanitizedUsername,
                tripId: trip._id,
                isHost: false,
                authProvider: 'google',
                authSub: req.authUser?.googleId || null,
            }], { session });

            [vehicleData] = await Vehicle.create([{
                tripId: trip._id,
                vehicleName: sanitizedVehicleName,
                type: normalizedVehicleType,
            }], { session });

            newUser.vehicleId = vehicleData._id;
            await newUser.save({ session });

            await session.commitTransaction();
        } catch (err) {
            await session.abortTransaction();
            throw err;
        } finally {
            session.endSession();
        }

        await clearTripCaches(trip._id);
        broadcastParticipants(trip._id, req).catch((err) => {
            logger.warn('Failed to broadcast participants', { error: err.message });
        });

        logger.info('User joined trip', { userId: newUser._id, tripId: trip._id });

        return res.status(200).json({
            tripId: trip._id,
            userId: newUser._id,
            source: trip.source,
            destination: trip.destination,
            tripMode: trip.tripMode,
            tripCode: trip.tripCode,
            hasStarted: Boolean(trip.hasStarted),
            vehicle: {
                id: vehicleData._id,
                vehicleName: vehicleData.vehicleName,
                type: vehicleData.type,
            },
            alreadyJoined: false,
        });
    } catch (error) {
        logger.error('Error joining trip', { error: error.message });
        return res.status(500).json({ message: 'Error joining trip', error: error.message });
    }
};

export const getTripByCode = async (req, res) => {
    try {
        const { tripCode } = req.params;
        const trip = await Trip.findOne({ tripCode: tripCode.toUpperCase(), status: 'active' });
        if (!trip) {
            return res.status(404).json({ message: 'No active trip found with that code' });
        }
        if (trip.tripMode === 'solo') {
            return res.status(400).json({ message: 'This is a solo trip and cannot be joined' });
        }
        const participantCount = await User.countDocuments({ tripId: trip._id });
        return res.status(200).json({
            tripId: trip._id,
            tripCode: trip.tripCode,
            source: trip.source,
            destination: trip.destination,
            participantCount,
            hasStarted: Boolean(trip.hasStarted),
        });
    } catch (error) {
        return res.status(500).json({ message: 'Error looking up trip', error: error.message });
    }
};

export const getTripStatus = async (req, res) => {
    try {
        const { tripId } = req.params;
        const trip = await Trip.findById(tripId).select('tripCode source destination tripMode hasStarted startedAt hostId status');

        if (!trip) {
            return res.status(404).json({ message: 'Trip not found' });
        }

        return res.status(200).json({
            tripId: trip._id,
            tripCode: trip.tripCode,
            source: trip.source,
            destination: trip.destination,
            tripMode: trip.tripMode,
            hasStarted: Boolean(trip.hasStarted),
            startedAt: trip.startedAt,
            hostId: trip.hostId,
            status: trip.status,
        });
    } catch (error) {
        return res.status(500).json({ message: 'Error fetching trip status', error: error.message });
    }
};

export const startTrip = async (req, res) => {
    try {
        const { tripId } = req.params;
        const { userId } = req.body;

        if (!userId) {
            return res.status(400).json({ message: 'userId is required' });
        }

        const trip = await Trip.findById(tripId);
        if (!trip || trip.status !== 'active') {
            return res.status(404).json({ message: 'Trip not found or inactive' });
        }

        if (String(trip.hostId) !== String(userId)) {
            return res.status(403).json({ message: 'Only host can start trip' });
        }

        if (!trip.hasStarted) {
            trip.hasStarted = true;
            trip.startedAt = new Date();
            await trip.save();
        }

        await clearTripCaches(trip._id);

        const io = req.app?.get('io');
        if (io) {
            io.to(String(trip._id)).emit('trip-started', {
                tripId: trip._id,
                hasStarted: true,
                startedAt: trip.startedAt,
            });
        }

        return res.status(200).json({
            message: 'Trip started',
            tripId: trip._id,
            hasStarted: true,
            startedAt: trip.startedAt,
        });
    } catch (error) {
        logger.error('Error starting trip', { error: error.message, tripId: req.params.tripId });
        return res.status(500).json({ message: 'Error starting trip', error: error.message });
    }
};

export const endTrip = async (req, res) => {
    try {
        const { tripId } = req.params;
        const authUser = await getAuthenticatedUser(req, tripId);

        if (!authUser) {
            return res.status(401).json({ message: 'Authenticated user not found' });
        }

        const trip = await Trip.findById(tripId);
        if (!trip) {
            return res.status(404).json({ message: 'Trip not found' });
        }

        if (trip.status !== 'active') {
            return res.status(400).json({ message: 'Trip is not active' });
        }

        if (String(trip.hostId) !== String(authUser._id)) {
            return res.status(403).json({ message: 'Only host can end trip' });
        }

        // Mark trip as completed
        trip.status = 'completed';
        trip.completedAt = new Date();
        await trip.save();

        await clearTripCaches(trip._id);

        const io = req.app?.get('io');
        if (io) {
            io.to(String(trip._id)).emit('trip-ended', {
                tripId: trip._id,
                status: 'completed',
                completedAt: trip.completedAt,
            });
        }

        logger.info('Trip ended', { tripId: trip._id, hostId: authUser._id, duration: trip.completedAt - trip.startedAt });

        return res.status(200).json({
            message: 'Trip ended successfully',
            tripId: trip._id,
            status: 'completed',
            completedAt: trip.completedAt,
        });
    } catch (error) {
        logger.error('Error ending trip', { error: error.message, tripId: req.params.tripId });
        return res.status(500).json({ message: 'Error ending trip', error: error.message });
    }
};