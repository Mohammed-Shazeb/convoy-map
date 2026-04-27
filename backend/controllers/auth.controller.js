import { OAuth2Client } from 'google-auth-library';
import { logger } from '../utils/logger.js';

let googleClient = null;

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

    return res.status(200).json({
      profile,
      token: credential,
      expiresAt: payload.exp ? payload.exp * 1000 : null,
    });
  } catch (error) {
    logger.error('Google login failed', { error: error.message });
    return res.status(500).json({ message: 'Google login failed', error: error.message });
  }
};
