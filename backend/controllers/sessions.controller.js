import { getRedisClient } from '../utils/redisClient.js';
import { logger } from '../utils/logger.js';

const redis = getRedisClient();

export const listSessions = async (req, res) => {
  try {
    if (!redis) return res.status(501).json({ message: 'Session store not configured' });

    const googleId = req.authUser?.googleId;
    if (!googleId) return res.status(401).json({ message: 'Authenticated user not found' });

    const keys = await redis.keys('session:*');
    if (!keys || keys.length === 0) return res.status(200).json({ sessions: [] });

    const values = await redis.mget(...keys);
    const sessions = [];

    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = values[i];
      if (!v) continue;
      try {
        const parsed = JSON.parse(v);
        if (parsed.googleId === googleId) {
          sessions.push({ sessionId: k.slice('session:'.length), createdAt: parsed.createdAt });
        }
      } catch (err) {
        logger.warn('Malformed session value', { key: k });
      }
    }

    return res.status(200).json({ sessions });
  } catch (err) {
    logger.error('Error listing sessions', { error: err.message });
    return res.status(500).json({ message: 'Error listing sessions', error: err.message });
  }
};

export const revokeSession = async (req, res) => {
  try {
    if (!redis) return res.status(501).json({ message: 'Session store not configured' });

    const { sessionId } = req.body || {};
    const googleId = req.authUser?.googleId;
    if (!googleId) return res.status(401).json({ message: 'Authenticated user not found' });

    if (sessionId === 'all') {
      const keys = await redis.keys('session:*');
      let removed = 0;
      for (const k of keys) {
        try {
          const v = await redis.get(k);
          if (!v) continue;
          const parsed = JSON.parse(v);
          if (parsed.googleId === googleId) {
            await redis.del(k);
            removed++;
          }
        } catch (err) {
          logger.warn('Failed to revoke session', { key: k, error: err.message });
        }
      }
      // Clear cookie for current session
      res.clearCookie('session_token');
      return res.status(200).json({ removed });
    }

    if (!sessionId) return res.status(400).json({ message: 'sessionId required or use "all"' });

    const key = `session:${sessionId}`;
    const value = await redis.get(key);
    if (!value) return res.status(404).json({ message: 'Session not found' });

    const parsed = JSON.parse(value);
    if (parsed.googleId !== googleId) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    await redis.del(key);

    // If client revoked their own session, clear cookie
    const cookieToken = req.headers.cookie && req.headers.cookie.includes(sessionId);
    if (cookieToken) res.clearCookie('session_token');

    return res.status(200).json({ removed: 1 });
  } catch (err) {
    logger.error('Error revoking session', { error: err.message });
    return res.status(500).json({ message: 'Error revoking session', error: err.message });
  }
};
