import Trip from "../models/trip.model.js";
import User from "../models/user.model.js";
import Vehicle from "../models/vehicle.model.js";
import { getRedisClient } from "../utils/redisClient.js";
import { sanitizeVehicleName, validateCoordinates, validateSpeed, validateHeading } from "../utils/validation.js";
import { logger } from "../utils/logger.js";

const redis = getRedisClient();
const CACHE_TTL_SECONDS = 5;  //Cached data in Redis lives for 5 seconds
const LOCATION_FLUSH_MS = 4000;  //Location updates are saved to the database every 4 seconds
const STALE_THRESHOLD_MS = 25000; // If a user hasn’t updated their location in 25 seconds, they are considered offline

// Track user IDs to pending updates for cleanup
const pendingLocationUpdates = new Map();
let flushTimer = null;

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

const isOnline = (date) => {
  if (!date) return false;
  return Date.now() - new Date(date).getTime() <= STALE_THRESHOLD_MS;
};

const hydrateLocations = (users) =>
  users.map((user) => ({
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
    location: user.location,
    speed: user.speed,
    heading: user.heading,
    lastLocationUpdate: user.lastLocationUpdate,
    online: isOnline(user.lastLocationUpdate),
  }));

const hydrateParticipants = (users) =>
  users.map((user) => ({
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
  }));

async function flushLocationQueue(io) {
  if (pendingLocationUpdates.size === 0) return;

  const operations = [];
  const broadcasts = [];

  pendingLocationUpdates.forEach((payload) => {
    operations.push({
      updateOne: {
        filter: { _id: payload.userId, tripId: payload.tripId },
        update: {
          $set: {
            location: { lat: payload.lat, lng: payload.lng },
            speed: payload.speed,
            heading: payload.heading,
            lastLocationUpdate: payload.lastLocationUpdate,
          },
        },
      },
    });

    broadcasts.push(payload);
  });

  pendingLocationUpdates.clear();

  if (operations.length > 0) {
    try {
      const result = await User.bulkWrite(operations, { ordered: false });
      logger.debug('Location updates flushed', { count: result.modifiedCount, upserted: result.upsertedCount });
    } catch (err) {
      logger.error('Bulk write failed', { error: err.message, operationCount: operations.length });
      // Re-add failed operations back to pending
      broadcasts.forEach((payload) => {
        pendingLocationUpdates.set(String(payload.userId), payload);
      });
      return;
    }
  }

  broadcasts.forEach((payload) => {
    io?.to(payload.tripId).emit('receive-location', {
      userId: payload.userId,
      latitude: payload.lat,
      longitude: payload.lng,
      speed: payload.speed,
      heading: payload.heading,
      timestamp: payload.lastLocationUpdate,
    });
  });

  if (redis) {
    try {
      const keysToClear = broadcasts.map((b) => [cacheKeys.locations(b.tripId), cacheKeys.participants(b.tripId)]).flat();
      if (keysToClear.length) {
        await redis.del(...keysToClear);
      }
    } catch (err) {
      logger.warn('Redis clear failed', { error: err.message });
    }
  }
}

const scheduleFlush = (io) => {
  if (flushTimer) return;
  flushTimer = setTimeout(async () => {
    flushTimer = null;
    await flushLocationQueue(io);
  }, LOCATION_FLUSH_MS);
};

// Export cleanup function for socket handlers
export const cleanupUserOnDisconnect = (userId) => {
  pendingLocationUpdates.delete(String(userId));
  logger.debug('User cleanup on disconnect', { userId });
};

// save user live lat/lng, speed, heading, optional vehicle (batched)
export const updateLocation = async (req, res) => {
	try {
		const { tripId } = req.params;
		const { lat, lng, speed = 0, heading = 0, vehicleName, vehicleType } = req.body;
		const authUser = await getAuthenticatedUser(req, tripId);

		if (!authUser) {
			return res.status(401).json({ message: "Authenticated user not found" });
		}

		if (lat === undefined || lng === undefined) {
			return res.status(400).json({ message: "lat and lng are required" });
		}

		// Validate coordinates
		const coordsValidation = validateCoordinates(lat, lng);
		if (!coordsValidation.valid) {
			logger.warn('Invalid coordinates received', { error: coordsValidation.error, userId, lat, lng });
			return res.status(400).json({ message: coordsValidation.error });
		}

		const trip = await Trip.findById(tripId);
		if (!trip || trip.status !== "active") {
			return res.status(404).json({ message: "Trip not found or inactive" });
		}

		const user = await User.findOne({ _id: authUser._id, tripId });
		if (!user) {
			return res.status(404).json({ message: "User not found in this trip" });
		}

		const sanitizedVehicleName = sanitizeVehicleName(vehicleName);
		const normalizedVehicleType = typeof vehicleType === 'string' ? vehicleType.toLowerCase() : null;
		const validVehicleTypes = new Set(['car', 'bike', 'others']);

		if (vehicleName || vehicleType) {
			if (!sanitizedVehicleName || !normalizedVehicleType || !validVehicleTypes.has(normalizedVehicleType)) {
				return res.status(400).json({ message: 'Invalid vehicle information' });
			}
		}

		if (sanitizedVehicleName && normalizedVehicleType && !user.vehicleId) {
			const vehicle = await Vehicle.create({
				tripId,
				vehicleName: sanitizedVehicleName,
				type: normalizedVehicleType,
			});
			user.vehicleId = vehicle._id;
			await user.save({ validateModifiedOnly: true });
		}

		const now = new Date();
		const validatedSpeed = validateSpeed(speed);
		const validatedHeading = validateHeading(heading);

		const payload = {
			tripId: trip._id.toString(),
			userId: user._id,
			lat: coordsValidation.lat,
			lng: coordsValidation.lng,
			speed: validatedSpeed,
			heading: validatedHeading,
			lastLocationUpdate: now,
		};

		pendingLocationUpdates.set(String(user._id), payload);
		scheduleFlush(req.app.get('io'));

		return res.status(202).json({
			message: "Location accepted",
			user: {
				userId: user._id,
				username: user.username,
				location: { lat: payload.lat, lng: payload.lng },
				speed: payload.speed,
				heading: payload.heading,
				lastLocationUpdate: now,
				vehicleId: user.vehicleId,
			},
		});
	} catch (error) {
		logger.error('Error updating location', { error: error.message, userId: req.body.userId });
		return res.status(500).json({ message: "Error updating location", error: error.message });
	}
};

//  get all users’ live positions for a trip (cached, marks stale)
export const getTripLiveLocations = async (req, res) => {
	try {
		const { tripId } = req.params;
		const authUser = await getAuthenticatedUser(req, tripId);

		if (!authUser) {
			return res.status(401).json({ message: "Authenticated user not found" });
		}

		if (String(authUser.tripId) !== String(tripId)) {
			return res.status(403).json({ message: "Forbidden" });
		}

		const trip = await Trip.findById(tripId);
		if (!trip) {
			return res.status(404).json({ message: "Trip not found" });
		}

		if (redis) {
			try {
				const cached = await redis.get(cacheKeys.locations(tripId));
				if (cached) {
					return res.status(200).json(JSON.parse(cached));
				}
			} catch (err) {
				logger.warn('Redis read failed', { error: err.message, tripId });
			}
		}

		const users = await User.find({ tripId })
			.populate("vehicleId")
			.select("username isHost location speed heading lastLocationUpdate vehicleId");

		const response = {
			tripId,
			locations: hydrateLocations(users),
		};

		if (redis) {
			try {
				await redis.set(cacheKeys.locations(tripId), JSON.stringify(response), 'EX', CACHE_TTL_SECONDS);
			} catch (err) {
				logger.warn('Redis write failed', { error: err.message, tripId });
			}
		}

		return res.status(200).json(response);
	} catch (error) {
		logger.error('Error fetching live locations', { error: error.message, tripId: req.params.tripId });
		return res.status(500).json({ message: "Error fetching live locations", error: error.message });
	}
};

// list joined users + vehicle info (cached)
export const getTripParticipants = async (req, res) => {
	try {
		const { tripId } = req.params;
		const authUser = await getAuthenticatedUser(req, tripId);

		if (!authUser) {
			return res.status(401).json({ message: "Authenticated user not found" });
		}

		if (String(authUser.tripId) !== String(tripId)) {
			return res.status(403).json({ message: "Forbidden" });
		}

		if (redis) {
			try {
				const cached = await redis.get(cacheKeys.participants(tripId));
				if (cached) {
					return res.status(200).json(JSON.parse(cached));
				}
			} catch (err) {
				logger.warn('Redis read failed', { error: err.message, tripId });
			}
		}

		const users = await User.find({ tripId })
			.populate("vehicleId")
			.select("username isHost vehicleId lastLocationUpdate");

		const response = {
			tripId,
			count: users.length,
			participants: hydrateParticipants(users).map((participant) => ({
				...participant,
				online: isOnline(users.find((u) => String(u._id) === String(participant.userId))?.lastLocationUpdate),
			})),
		};

		if (redis) {
			try {
				await redis.set(cacheKeys.participants(tripId), JSON.stringify(response), 'EX', CACHE_TTL_SECONDS);
			} catch (err) {
				logger.warn('Redis write failed', { error: err.message, tripId });
			}
		}

		return res.status(200).json(response);
	} catch (error) {
		logger.error('Error fetching participants', { error: error.message, tripId: req.params.tripId });
		return res.status(500).json({ message: "Error fetching participants", error: error.message });
	}
};
