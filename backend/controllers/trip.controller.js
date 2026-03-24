import Trip from '../models/trip.model.js';
import User from '../models/user.model.js';
import Vehicle from '../models/vehicle.model.js';
import generateRoomCode from '../utils/generateRoomCode.js';

export const createTrip = async (req, res) => {
    try {
        const { username, source, destination, tripMode, vehicleName, vehicleType } = req.body;
        const normalizedTripMode = typeof tripMode === 'string' ? tripMode.toLowerCase() : tripMode;
        const normalizedVehicleType = typeof vehicleType === 'string' ? vehicleType.toLowerCase() : vehicleType;

        if (!username || !source || !destination || !normalizedTripMode || !vehicleName || !normalizedVehicleType) {
            return res.status(400).json({
                message: 'username, source, destination, tripMode, vehicleName and vehicleType are required',
            });
        }

        if (!['solo', 'group'].includes(normalizedTripMode)) {
            return res.status(400).json({ message: "tripMode must be either 'solo' or 'group'" });
        }

        let tripCode;
        let isUnique = false;
        while (!isUnique) {
            tripCode = generateRoomCode();
            const existing = await Trip.findOne({ tripCode, status: 'active' });
            if (!existing) isUnique = true;
        }

        const host = await User.create({
            username,
            isHost: true,
        });

        const newTrip = await Trip.create({
            tripCode,
            source,
            destination,
            status: 'active',
            hostId: host._id,
            tripMode: normalizedTripMode,
            hasStarted: normalizedTripMode === 'solo',
            startedAt: normalizedTripMode === 'solo' ? new Date() : null,
        });

        const vehicleData = await Vehicle.create({
            tripId: newTrip._id,
            vehicleName,
            type: normalizedVehicleType,
        });

        host.tripId = newTrip._id;
        host.vehicleId = vehicleData._id;
        await host.save();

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
        return res.status(500).json({ message: 'Error creating trip', error: error.message });
    }
    };

    export const joinTrip = async (req, res) => {
    try {
        const { username, tripCode, vehicleName, vehicleType } = req.body;
        const normalizedUsername = typeof username === 'string' ? username.trim() : username;
        const normalizedVehicleType = typeof vehicleType === 'string' ? vehicleType.toLowerCase() : vehicleType;

        if (!normalizedUsername || !tripCode || !vehicleName || !normalizedVehicleType) {
            return res.status(400).json({ message: 'username, tripCode, vehicleName and vehicleType are required' });
        }

        const trip = await Trip.findOne({ tripCode, status: 'active' });
        if (!trip) {
            return res.status(404).json({ message: 'Invalid or inactive Trip Code' });
        }

        if (trip.tripMode === 'solo') {
            return res.status(400).json({ message: 'This is a solo trip and cannot be joined' });
        }

        const existingUser = await User.findOne({
            tripId: trip._id,
            username: { $regex: `^${normalizedUsername}$`, $options: 'i' },
        }).populate('vehicleId');

        if (existingUser) {
            return res.status(200).json({
                tripId: trip._id,
                userId: existingUser._id,
                source: trip.source,
                destination: trip.destination,
                tripMode: trip.tripMode,
                tripCode: trip.tripCode,
                hasStarted: Boolean(trip.hasStarted),
                vehicle: existingUser.vehicleId
                    ? {
                        id: existingUser.vehicleId._id,
                        vehicleName: existingUser.vehicleId.vehicleName,
                        type: existingUser.vehicleId.type,
                    }
                    : null,
                alreadyJoined: true,
            });
        }

        const newUser = await User.create({
            username: normalizedUsername,
            tripId: trip._id,
            isHost: false,
        });

        const vehicleData = await Vehicle.create({
            tripId: trip._id,
            vehicleName,
            type: normalizedVehicleType,
        });

        newUser.vehicleId = vehicleData._id;
        await newUser.save();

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

        return res.status(200).json({
            message: 'Trip started',
            tripId: trip._id,
            hasStarted: true,
            startedAt: trip.startedAt,
        });
    } catch (error) {
        return res.status(500).json({ message: 'Error starting trip', error: error.message });
    }
};