import User from '../models/user.model.js';
import { logger } from '../utils/logger.js';
import { getRedisClient } from '../utils/redisClient.js';

const redis = getRedisClient();

async function getAuthenticatedUser(req) {
  const googleId = req.authUser?.googleId;
  if (!googleId) return null;
  return User.findOne({ authSub: googleId });
}

export const getUser = async (req, res) => {
    try {
        const { userId } = req.params;
    const currentUser = await getAuthenticatedUser(req);

    if (!currentUser) {
      return res.status(401).json({ message: 'Authenticated user not found' });
    }

    if (String(currentUser._id) !== String(userId)) {
      return res.status(403).json({ message: 'Forbidden' });
    }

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
        logger.error('Error fetching user', { error: error.message, userId: req.params.userId });
        res.status(500).json({ message: "Error fetching user", error });
    }
};

// Logout user - mark token as invalidated
export const logout = async (req, res) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    const user = await getAuthenticatedUser(req);

    if (!token) {
      return res.status(400).json({ message: 'token required' });
    }

    if (!user) {
      return res.status(401).json({ message: 'Authenticated user not found' });
    }

    // Invalidate token in Redis (if Redis is available)
    if (redis) {
      try {
        const tokenKey = `blacklisted_token:${token}`;
        // Set token as blacklisted for 24 hours
        await redis.set(tokenKey, '1', 'EX', 24 * 60 * 60);
        logger.info('Token blacklisted', { userId: user._id });
      } catch (err) {
        logger.warn('Failed to blacklist token', { error: err.message });
      }
    }

    return res.status(200).json({
      message: 'Logged out successfully',
      userId: user._id,
    });
  } catch (error) {
    logger.error('Error logging out', { error: error.message });
    return res.status(500).json({ message: 'Error logging out', error: error.message });
  }
};

// Leave trip
export const leaveTrip = async (req, res) => {
  try {
    const { tripId } = req.body;
    const user = await getAuthenticatedUser(req);

    if (!tripId) {
      return res.status(400).json({ message: 'tripId required' });
    }

    if (!user) {
      return res.status(401).json({ message: 'Authenticated user not found' });
    }

    if (String(user.tripId) !== String(tripId)) {
      return res.status(400).json({ message: 'User not in this trip' });
    }

    // Remove user from trip
    user.tripId = null;
    await user.save();

    logger.info('User left trip', { userId: user._id, tripId });

    return res.status(200).json({
      message: 'Left trip successfully',
      userId: user._id,
    });
  } catch (error) {
    logger.error('Error leaving trip', { error: error.message });
    return res.status(500).json({ message: 'Error leaving trip', error: error.message });
  }
};

// Delete user (cleanup)
export const deleteUser = async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);

    if (!user) {
      return res.status(401).json({ message: 'Authenticated user not found' });
    }

    const deletedUser = await User.findByIdAndDelete(user._id);

    if (!deletedUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    logger.info('User deleted', { userId: user._id });

    return res.status(200).json({
      message: 'User deleted successfully',
      userId: user._id,
    });
  } catch (error) {
    logger.error('Error deleting user', { error: error.message });
    return res.status(500).json({ message: 'Error deleting user', error: error.message });
  }
};
