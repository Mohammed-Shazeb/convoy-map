import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AuthRedisDouble, GOOGLE_A, GOOGLE_B, NOW, googlePayload, responseDouble } from './auth-session.redis-double.js';

const state = vi.hoisted(() => ({ redis: null, verify: vi.fn(), warn: vi.fn() }));
vi.mock('google-auth-library', () => ({ OAuth2Client: vi.fn(function () { this.verifyIdToken = state.verify; }) }));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => state.redis }));
vi.mock('../utils/logger.js', () => ({ logger: { warn: state.warn } }));
vi.mock('../services/realtime.js', () => ({ disconnectRoom: async (io, room) => io?.in(room).disconnectSockets(true) }));
import { googleLogin } from '../controllers/auth.controller.js';
import { listSessions, revokeSession } from '../controllers/sessions.controller.js';
import { requireGoogleAuth, revokeCredential, verifyCredential } from '../middleware/auth.middleware.js';

function request(user, sessionId) {
  const disconnectSockets = vi.fn();
  const io = { in: vi.fn(() => ({ disconnectSockets })) };
  return { user, body: { sessionId }, headers: {}, app: { get: vi.fn(() => io) }, io, disconnectSockets };
}
async function login(credential = GOOGLE_A) {
  const res = responseDouble();
  await googleLogin({ body: { credential }, headers: { 'user-agent': 'Test Browser' } }, res);
  return res;
}
async function cookieUser(res) {
  const req = { headers: { cookie: `session_token=${res.cookies[0].value}` } };
  const next = vi.fn();
  const authResponse = responseDouble();
  await requireGoogleAuth(req, authResponse, next);
  expect(next).toHaveBeenCalledOnce();
  return req.user;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'test-google-client-id');
  vi.stubEnv('NODE_ENV', 'test');
  state.redis = new AuthRedisDouble();
  state.warn.mockClear();
  state.verify.mockReset().mockImplementation(async ({ idToken }) => ({
    getPayload: () => googlePayload(idToken === GOOGLE_B ? 'google-sub-2' : 'google-sub-1'),
  }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('Google exchange and HTTP session controllers', () => {
  test.each(['production', 'test'])('login sets a %s HttpOnly cookie and returns no credentials', async (environment) => {
    vi.stubEnv('NODE_ENV', environment);
    const res = await login();
    const expiresAt = NOW + 30 * 24 * 60 * 60 * 1000;
    expect(res.statusCode).toBe(200);
    expect(res.cookies).toHaveLength(1);
    expect(res.cookies[0]).toMatchObject({ name: 'session_token', options: {
      httpOnly: true, secure: environment === 'production', sameSite: 'lax', path: '/',
      maxAge: expiresAt - NOW, expires: new Date(expiresAt),
    } });
    expect(res.body).toEqual({ session: true, expiresAt, profile: {
      googleId: 'google-sub-1', email: 'user@example.com', name: 'User One', picture: 'https://example.com/u.png',
    } });
    expect(res.headers['Cache-Control']).toBe('no-store');
    const user = await cookieUser(res);
    expect(user).toMatchObject({ kind: 'session', expiresAt });
    const serialized = JSON.stringify(res.body);
    for (const secret of [res.cookies[0].value, GOOGLE_A, user.credentialHash]) expect(serialized).not.toContain(secret);
    for (const key of ['token', 'sessionToken', 'googleToken', 'credentialHash']) expect(res.body).not.toHaveProperty(key);
  });

  test('session credentials cannot be exchanged for additional sessions', async () => {
    const first = await login();
    const second = await login(first.cookies[0].value);
    expect(second.statusCode).toBe(401);
    expect(second.body.code).toBe('GOOGLE_REQUIRED');
    expect(second.cookies).toEqual([]);
    expect(state.redis.index('google-sub-1').size).toBe(1);
  });

  test.each([undefined, null, '', {}, 123, 'not-a-google-token'])('invalid login body credential %j is rejected safely', async (credential) => {
    const res = responseDouble();
    await googleLogin({ body: { credential }, headers: {} }, res);
    expect(res.statusCode).toBe(401);
    expect(res.cookies).toEqual([]);
    expect(state.redis.index('google-sub-1').size).toBe(0);
  });

  test('a missing body is handled as structured 401 rather than a thrown TypeError', async () => {
    const res = responseDouble();
    await googleLogin({ headers: {} }, res);
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIAL');
  });

  test.each(['redis-absent', 'redis-error', 'verifier-error', 'revoked'])('login fails closed on %s without setting a cookie', async (failure) => {
    if (failure === 'revoked') await revokeCredential(await verifyCredential(GOOGLE_A));
    if (failure === 'redis-absent') state.redis = null;
    if (failure === 'redis-error') vi.spyOn(state.redis, 'eval').mockRejectedValue(new Error(`secret ${GOOGLE_A}`));
    if (failure === 'verifier-error') state.verify.mockRejectedValue(new Error(`secret ${GOOGLE_A}`));
    const res = await login();
    expect(res.statusCode).toBe(401);
    expect(res.cookies).toEqual([]);
    const output = JSON.stringify([res.body, state.warn.mock.calls]);
    expect(output).not.toContain(GOOGLE_A);
    expect(output).not.toContain('secret');
  });

  test('listing uses req.user, returns public metadata, and accepts cookie-only auth', async () => {
    const loginRes = await login();
    const user = await cookieUser(loginRes);
    const req = request(user);
    const res = responseDouble();
    await listSessions(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.sessions).toEqual([{ sessionId: user.sessionId, device: 'Test Browser',
      createdAt: NOW, lastActive: NOW, expiresAt: user.expiresAt, current: true }]);
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(JSON.stringify(res.body)).not.toContain(loginRes.cookies[0].value);
    expect(JSON.stringify(res.body)).not.toContain(user.credentialHash);
  });

  test('single revoke disconnects the public session room, clears the exact current cookie, and refuses replay', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const loginRes = await login();
    const user = await cookieUser(loginRes);
    const req = request(user, user.sessionId);
    const res = responseDouble();
    await revokeSession(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ removed: 1 });
    expect(req.app.get).toHaveBeenCalledWith('io');
    expect(req.io.in).toHaveBeenCalledWith(`auth:session:${user.sessionId}`);
    expect(req.disconnectSockets).toHaveBeenCalledWith(true);
    expect(res.cleared).toEqual([{ name: 'session_token', options: {
      httpOnly: true, secure: true, sameSite: 'lax', path: '/',
    } }]);
    const replay = responseDouble();
    const next = vi.fn();
    await requireGoogleAuth({ headers: { cookie: `session_token=${loginRes.cookies[0].value}` } }, replay, next);
    expect(replay.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('revoking a different owned session does not clear the current cookie', async () => {
    const user = await cookieUser(await login());
    const other = await cookieUser(await login());
    const req = request(user, other.sessionId);
    // A substring match on arbitrary cookies must not trigger current-session logic.
    req.headers.cookie = `unrelated=${other.sessionId}`;
    const res = responseDouble();
    await revokeSession(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.cleared).toEqual([]);
    expect(req.io.in).toHaveBeenCalledWith(`auth:session:${other.sessionId}`);
  });

  test('logout-all disconnects the account room, clears matching cookie options, and blocks Google replay', async () => {
    const user = await cookieUser(await login());
    await login();
    const req = request(user, 'all');
    const res = responseDouble();
    await revokeSession(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ removed: 2 });
    expect(req.io.in).toHaveBeenCalledWith(`auth:user:${user.googleId}`);
    expect(req.disconnectSockets).toHaveBeenCalledWith(true);
    expect(res.cleared).toEqual([{ name: 'session_token', options: {
      httpOnly: true, secure: false, sameSite: 'lax', path: '/',
    } }]);
    const replay = await login();
    expect(replay.statusCode).toBe(401);
    expect(replay.body.code).toBe('CREDENTIAL_REVOKED');
    expect(replay.cookies).toEqual([]);
  });

  test('ownership failures cannot clear a cookie or disconnect any sockets', async () => {
    const a = await cookieUser(await login());
    const b = await cookieUser(await login(GOOGLE_B));
    const req = request(b, a.sessionId);
    const res = responseDouble();
    await revokeSession(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('SESSION_FORBIDDEN');
    expect(req.io.in).not.toHaveBeenCalled();
    expect(res.cleared).toEqual([]);
  });

  test.each([listSessions, revokeSession])('%s handles missing identities with structured errors', async (controller) => {
    const req = request(undefined, 'all');
    req.authUser = { googleId: 'google-sub-1' };
    const res = responseDouble();
    await controller(req, res);
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIAL');
    expect(req.io.in).not.toHaveBeenCalled();
  });

  test.each(['list', 'single', 'all'])('%s dependency failures reject 401, do not disconnect, and do not log secrets', async (operation) => {
    const user = await cookieUser(await login());
    const req = request(user, operation === 'all' ? 'all' : user.sessionId);
    vi.spyOn(state.redis, 'eval').mockRejectedValue(new Error(`secret ${GOOGLE_A}`));
    const res = responseDouble();
    await (operation === 'list' ? listSessions : revokeSession)(req, res);
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('AUTH_UNAVAILABLE');
    expect(req.io.in).not.toHaveBeenCalled();
    expect(res.cleared).toEqual([]);
    const output = JSON.stringify([res.body, state.warn.mock.calls]);
    expect(output).not.toContain('secret');
    expect(output).not.toContain(GOOGLE_A);
  });

  test('expired session cookie cannot list or recreate a session', async () => {
    const loginRes = await login();
    const user = await cookieUser(loginRes);
    vi.setSystemTime(user.expiresAt);
    const replay = responseDouble();
    const next = vi.fn();
    await requireGoogleAuth({ headers: { cookie: `session_token=${loginRes.cookies[0].value}` } }, replay, next);
    expect(replay.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
    const listRes = responseDouble();
    await listSessions(request(user), listRes);
    expect(listRes.statusCode).toBe(401);
    expect(state.redis.record(user.sessionId)).toBeNull();
  });
});
