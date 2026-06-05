import { OAuth2Client } from 'google-auth-library';
import { logger } from '../utils/logger.js';
import { getRedisClient } from '../utils/redisClient.js';
import crypto from 'crypto';

let googleClient = null;
 
const redis = getRedisClient();
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

function getGoogleClient() {
  if (googleClient) return googleClient;
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return null;
  googleClient = new OAuth2Client(clientId);
  return googleClient;
}

export const googleLogin = async (req, res) => {
  try {
    const { credential } = req.body;
    const clientId = process.env.GOOGLE_CLIENT_ID;

    if (!credential) {
      logger.warn('Missing Google credential', { ip: req.ip });
      return res.status(400).json({ message: 'Google credential is required' });
    }

    const client = getGoogleClient();
    if (!client || !clientId) {
      logger.error('Google login not configured');
      return res.status(500).json({ message: 'Google login is not configured' });
    }

    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    const payload = ticket.getPayload();

    if (!payload?.sub) {
      logger.warn('Invalid Google credential', { ip: req.ip });
      return res.status(401).json({ message: 'Invalid Google credential' });
    }

    // Check token expiry
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && payload.exp < now) {
      logger.warn('Expired token in login', { email: payload.email, ip: req.ip });
      return res.status(401).json({ message: 'Token expired' });
    }

    const profile = {
      googleId: payload.sub,
      email: payload.email,
      name: payload.name,
      picture: payload.picture,
    };

    logger.info('User logged in', { email: payload.email });

    // Create a server-side session token (if Redis available) so the client
    // can use a long-lived session instead of reusing short-lived Google tokens.
    let sessionToken = null;
    if (redis) {
      try {
        const sessionId = crypto.randomUUID();
        const sessionKey = `session:${sessionId}`;
        const sessionData = {
          googleId: payload.sub,
          email: payload.email,
          name: payload.name,
          picture: payload.picture,
          createdAt: Date.now(),
        };
        await redis.set(sessionKey, JSON.stringify(sessionData), 'EX', SESSION_TTL_SECONDS);
        sessionToken = sessionId;
      } catch (err) {
        logger.warn('Failed to create session in Redis', { error: err.message });
      }
    }

    // If we created a server-side session, set it as an HttpOnly cookie.
    if (sessionToken) {
      const cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
        path: '/',
      };
      try {
        res.cookie('session_token', sessionToken, cookieOptions);
      } catch (err) {
        // Some environments might not support res.cookie; ignore silently.
        logger.warn('Failed to set session cookie', { error: err.message });
      }
    }

    return res.status(200).json({
      profile,
      // `sessionToken` is also returned for compatibility when testing.
      sessionToken,
      googleToken: credential,
      expiresAt: payload.exp ? payload.exp * 1000 : null,
    });
  } catch (error) {
    logger.error('Google login failed', { error: error.message });
    return res.status(500).json({ message: 'Google login failed', error: error.message });
  }
};
