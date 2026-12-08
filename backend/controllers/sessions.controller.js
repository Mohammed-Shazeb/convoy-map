import {
  AuthError, listUserSessions, revokeAllSessions, revokeSessionById, sessionCookieOptions,
} from '../middleware/auth.middleware.js';
import { logger } from '../utils/logger.js';
import { disconnectRoom } from '../services/realtime.js';

function reject(res, error, operation) {
  const safe = error instanceof AuthError ? error : new AuthError('AUTH_UNAVAILABLE');
  logger.warn('Session operation rejected', { operation, code: safe.code });
  return res.status(safe.status).json({ message: safe.message, code: safe.code });
}

export const listSessions = async (req, res) => {
  try {
    const sessions = await listUserSessions(req.user);
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({ sessions });
  } catch (error) {
    return reject(res, error, 'list');
  }
};

export const revokeSession = async (req, res) => {
  try {
    const sessionId = req.body?.sessionId;
    if (sessionId === 'all') {
      const result = await revokeAllSessions(req.user);
      await disconnectRoom(req.app.get('io'), `auth:user:${req.user.googleId}`);
      res.clearCookie('session_token', sessionCookieOptions());
      return res.status(200).json({ removed: result.removed });
    }
    const result = await revokeSessionById(req.user, sessionId);
    await disconnectRoom(req.app.get('io'), `auth:session:${sessionId}`);
    if (sessionId === req.user.sessionId) res.clearCookie('session_token', sessionCookieOptions());
    return res.status(200).json({ removed: result.removed });
  } catch (error) {
    return reject(res, error, 'revoke');
  }
};
