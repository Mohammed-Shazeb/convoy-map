import Trip from "../models/trip.model.js";
import User from "../models/user.model.js";
import Vehicle from "../models/vehicle.model.js";


// save user live lat/lng, speed, heading, optional vehicle
export const updateLocation = async (req, res) => {
	try {
		const { tripId } = req.params;
		const { userId, lat, lng, speed = 0, heading = 0, vehicleName, vehicleType } = req.body;

		if (!userId || lat === undefined || lng === undefined) {
			return res.status(400).json({ message: "userId, lat and lng are required" });
		}

		const trip = await Trip.findById(tripId);
		if (!trip || trip.status !== "active") {
			return res.status(404).json({ message: "Trip not found or inactive" });
		}

		const user = await User.findOne({ _id: userId, tripId });
		if (!user) {
			return res.status(404).json({ message: "User not found in this trip" });
		}

		if (vehicleName && vehicleType && !user.vehicleId) {
			const vehicle = await Vehicle.create({
				tripId,
				vehicleName,
				type: vehicleType,
			});
			user.vehicleId = vehicle._id;
		}

		user.location = {
			lat: Number(lat),
			lng: Number(lng),
		};
		user.speed = Number(speed) || 0;
		user.heading = Number(heading) || 0;
		user.lastLocationUpdate = new Date();

		await user.save();

		return res.status(200).json({
			message: "Location updated",
			user: {
				userId: user._id,
				username: user.username,
				location: user.location,
				speed: user.speed,
				heading: user.heading,
				lastLocationUpdate: user.lastLocationUpdate,
				vehicleId: user.vehicleId,
			},
		});
	} catch (error) {
		return res.status(500).json({ message: "Error updating location", error: error.message });
	}
};

//  get all users’ live positions for a trip
export const getTripLiveLocations = async (req, res) => {
	try {
		const { tripId } = req.params;

		const trip = await Trip.findById(tripId);
		if (!trip) {
			return res.status(404).json({ message: "Trip not found" });
		}

		const users = await User.find({ tripId })
			.populate("vehicleId")
			.select("username isHost location speed heading lastLocationUpdate vehicleId");

		return res.status(200).json({
			tripId,
			locations: users.map((user) => ({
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
			})),
		});
	} catch (error) {
		return res.status(500).json({ message: "Error fetching live locations", error: error.message });
	}
};

// list joined users + vehicle info
export const getTripParticipants = async (req, res) => {
	try {
		const { tripId } = req.params;

		const users = await User.find({ tripId })
			.populate("vehicleId")
			.select("username isHost vehicleId");

		return res.status(200).json({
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
		});
	} catch (error) {
		return res.status(500).json({ message: "Error fetching participants", error: error.message });
	}
};
