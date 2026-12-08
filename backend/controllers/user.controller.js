import User from '../models/user.model.js';
import { assertCredentialActive, revokeCredential } from '../middleware/auth.middleware.js';
import { tripLifecycle } from './trip.controller.js';
import { disconnectRoom } from '../services/realtime.js';

export const getUser = async (req, res) => {
  try {
    const googleId = tripLifecycle.requireIdentity(req);
    const userId = tripLifecycle.objectId(req.params?.userId, 'userId');
    await assertCredentialActive(req.user);
    const user = await User.findOne({ _id: userId, authSub: googleId }).populate('tripId');
    if (!user) return res.status(404).json({ message: 'User not found' });
    return res.json({
      username: user.username,
      trip: user.tripId ? {
        tripCode: user.tripId.tripCode,
        source: user.tripId.source,
        destination: user.tripId.destination,
        status: user.tripId.status,
      } : null,
      isHost: user.isHost,
    });
  } catch (error) {
    return tripLifecycle.handleError(res, error, 'Error fetching user');
  }
};

export const logout = async (req, res) => {
  try {
    tripLifecycle.requireIdentity(req);
    // Logout revokes credentials, independently of trip membership.
    await revokeCredential(req.user);
    const io = req.app?.get('io');
    const room = req.user.kind === 'google'
      ? `auth:credential:${req.user.credentialHash}`
      : `auth:session:${req.user.sessionId}`;
    try {
      res.clearCookie('session_token', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
      });
    } finally {
      await disconnectRoom(io, room);
    }
    return res.status(200).json({
      message: 'Logged out successfully',
      userId: req.user._id || req.user.id,
    });
  } catch (error) {
    return tripLifecycle.handleError(res, error, 'Error logging out');
  }
};

export const leaveTrip = async (req, res) => {
  try {
    const userId = await tripLifecycle.removeMembership(req, false);
    return res.status(200).json({ message: 'Left trip successfully', userId });
  } catch (error) {
    return tripLifecycle.handleError(res, error, 'Error leaving trip');
  }
};

// This endpoint deletes one scoped trip membership, not the Google identity.
export const deleteUser = async (req, res) => {
  try {
    const userId = await tripLifecycle.removeMembership(req, true);
    return res.status(200).json({ message: 'User deleted successfully', userId });
  } catch (error) {
    return tripLifecycle.handleError(res, error, 'Error deleting user');
  }
};
