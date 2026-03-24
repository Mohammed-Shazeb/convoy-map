import User from '../models/user.model.js';

export const getUser = async (req, res) => {
    try {
        const { userId } = req.params;
        const user = await User.findById(userId).populate('tripId');

        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }
        res.json({
            username: user.username,
            trip: user.tripId ? {
                tripCode: user.tripId.tripCode,
                source: user.tripId.source,
                destination: user.tripId.destination,
                status: user.tripId.status
            } : null,
            isHost: user.isHost
        });
    } catch (error) {   
        res.status(500).json({ message: "Error fetching user", error });
    }
};
