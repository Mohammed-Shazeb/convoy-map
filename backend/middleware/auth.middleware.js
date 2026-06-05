import { OAuth2Client } from 'google-auth-library';
import { logger } from '../utils/logger.js';
import { getRedisClient } from '../utils/redisClient.js';

let googleClient = null;
const redis = getRedisClient();

function getGoogleClient() {
  if (googleClient) return googleClient;
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return null;
  googleClient = new OAuth2Client(clientId);
  return googleClient;
}

export async function requireGoogleAuth(req, res, next) {
  try {
    // Extract token from Authorization header or cookie `session_token`
    let token = null;
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) {
      token = header.slice(7).trim();
    }

    if (!token && req.headers.cookie) {
      const cookie = req.headers.cookie
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith('session_token='));
      if (cookie) {
        token = decodeURIComponent(cookie.split('=')[1] || '');
      }
    }

    if (!token) {
      logger.warn('Missing authorization token', { path: req.path, ip: req.ip });
      return res.status(401).json({ message: 'Google auth required' });
    }

    if (redis) {
      try {
        const tokenKey = `blacklisted_token:${token}`;
        const isBlacklisted = await redis.get(tokenKey);
        if (isBlacklisted) {
          logger.warn('Blacklisted token used', { path: req.path, ip: req.ip });
          return res.status(401).json({ message: 'Token has been logged out' });
        }
      } catch (error) {
        logger.warn('Failed to check token blacklist', { error: error.message, path: req.path });
      }
    }

    // If Redis has a session mapping for this token, accept it as an authenticated session.
    if (redis) {
      try {
        const sessionData = await redis.get(`session:${token}`);
        if (sessionData) {
          const parsed = JSON.parse(sessionData);
          req.authUser = {
            googleId: parsed.googleId,
            email: parsed.email,
            name: parsed.name || parsed.email,
            picture: parsed.picture || null,
            tokenExpiry: parsed.expiresAt || null,
            isSession: true,
          };
          return next();
        }
      } catch (err) {
        logger.warn('Failed to read session from redis', { error: err.message });
      }
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const client = getGoogleClient();
    if (!client || !clientId) {
      logger.error('Google auth not configured', { path: req.path });
      return res.status(500).json({ message: 'Google auth not configured' });
    }

    const ticket = await client.verifyIdToken({ idToken: token, audience: clientId });
    const payload = ticket.getPayload();

    if (!payload?.sub) {
      logger.warn('Invalid Google token payload', { path: req.path, ip: req.ip });
      return res.status(401).json({ message: 'Invalid Google credential' });
    }

    // Validate token expiry explicitly
    const now = Math.floor(Date.now() / 1000);
    const tokenExpiry = payload.exp;

    if (tokenExpiry && tokenExpiry < now) {
      logger.warn('Expired token used', { email: payload.email, ip: req.ip });
      return res.status(401).json({ message: 'Token expired' });
    }

    // Warn if token expires soon (within 5 minutes)
    if (tokenExpiry && tokenExpiry - now < 300) {
      logger.info('Token expiring soon', { email: payload.email });
    }

    req.authUser = {
      googleId: payload.sub,
      email: payload.email,
      name: payload.name,
      picture: payload.picture,
      tokenExpiry: tokenExpiry,
    };

    return next();
  } catch (error) {
    const errorMessage = error?.message || 'Google auth failed';
    const isExpired =
      errorMessage.includes('Token used too late') ||
      errorMessage.toLowerCase().includes('token expired') ||
      errorMessage.toLowerCase().includes('expired');

    if (isExpired) {
      logger.warn('Expired token used', { path: req.path, ip: req.ip });
      return res.status(401).json({ message: 'Token expired' });
    }

    logger.error('Google auth failed', { error: errorMessage, path: req.path, ip: req.ip });
    return res.status(401).json({ message: 'Google auth failed', error: errorMessage });
  }
}