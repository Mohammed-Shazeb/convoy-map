import {
  AuthError, createSession, sessionCookieOptions, verifyCredential,
} from '../middleware/auth.middleware.js';
import { logger } from '../utils/logger.js';

export const googleLogin = async (req, res) => {
  try {
    const user = await verifyCredential(req.body?.credential);
    if (user.kind !== 'google') throw new AuthError('GOOGLE_REQUIRED');
    const session = await createSession(user, req.headers?.['user-agent']);
    res.cookie('session_token', session.token, {
      ...sessionCookieOptions(),
      maxAge: Math.max(0, session.expiresAt - Date.now()),
      expires: new Date(session.expiresAt),
    });
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({
      profile: { googleId: user.googleId, email: user.email, name: user.name, picture: user.picture },
      session: true,
      expiresAt: session.expiresAt,
    });
  } catch (error) {
    const safe = error instanceof AuthError ? error : new AuthError('AUTH_UNAVAILABLE');
    logger.warn('Google login rejected', { code: safe.code });
    return res.status(safe.status).json({ message: safe.message, code: safe.code });
  }
};
