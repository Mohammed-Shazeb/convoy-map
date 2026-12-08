import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { AuthRedisDouble, GOOGLE_A, NOW, googlePayload, responseDouble } from './auth-session.redis-double.js';

const state = vi.hoisted(() => ({ redis: null, verify: vi.fn(), warn: vi.fn() }));
vi.mock('google-auth-library', () => ({
  OAuth2Client: vi.fn(function () { this.verifyIdToken = state.verify; }),
}));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => state.redis }));
vi.mock('../utils/logger.js', () => ({ logger: { warn: state.warn } }));

import {
  AuthError, assertCredentialActive, createSession, extractCredential, requireGoogleAuth,
  revokeCredential, verifyCredential,
} from '../middleware/auth.middleware.js';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'test-google-client-id');
  state.redis = new AuthRedisDouble();
  state.verify.mockReset().mockImplementation(async () => ({ getPayload: () => googlePayload() }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('extractCredential', () => {
  test('accepts socket auth, bearer, cookie, and identical sources', () => {
    expect(extractCredential({}, GOOGLE_A)).toBe(GOOGLE_A);
    expect(extractCredential({ authorization: `Bearer ${GOOGLE_A}` })).toBe(GOOGLE_A);
    expect(extractCredential({ Cookie: 'other=value; session_token=header%2EgoogleA%2Esignature' })).toBe(GOOGLE_A);
    expect(extractCredential({ authorization: `bearer ${GOOGLE_A}`, cookie: `session_token=${GOOGLE_A}` }, GOOGLE_A)).toBe(GOOGLE_A);
    expect(extractCredential({ cookie: 'session_token=' }, GOOGLE_A)).toBe(GOOGLE_A);
  });

  test.each([
    [{}, undefined, 'AUTH_REQUIRED'],
    [{ authorization: '' }, '', 'AUTH_REQUIRED'],
    [{ authorization: `Bearer ${GOOGLE_A}`, cookie: 'session_token=another' }, undefined, 'CONFLICTING_CREDENTIALS'],
    [{ cookie: `session_token=${GOOGLE_A}` }, 'another', 'CONFLICTING_CREDENTIALS'],
    [{ authorization: 'Bearer another' }, GOOGLE_A, 'CONFLICTING_CREDENTIALS'],
    [{ authorization: ['Bearer x', 'Bearer y'] }, undefined, 'INVALID_CREDENTIAL'],
    [{ Authorization: `Bearer ${GOOGLE_A}`, authorization: `Bearer ${GOOGLE_A}` }, undefined, 'INVALID_CREDENTIAL'],
    [{ authorization: 'Basic x' }, undefined, 'INVALID_CREDENTIAL'],
    [{ authorization: 'Bearer  x' }, undefined, 'INVALID_CREDENTIAL'],
    [{ authorization: `Bearer ${GOOGLE_A}, Bearer other` }, undefined, 'INVALID_CREDENTIAL'],
    [{ cookie: 'session_token=a; session_token=a' }, undefined, 'INVALID_CREDENTIAL'],
    [{ cookie: 'session_token=%E0%A4%A' }, undefined, 'INVALID_CREDENTIAL'],
    [{ cookie: 'session_token=%00bad' }, undefined, 'INVALID_CREDENTIAL'],
    [{ cookie: 'session_token=abc; broken' }, undefined, 'INVALID_CREDENTIAL'],
    [{ cookie: 'session_token=a%3Bb' }, undefined, 'INVALID_CREDENTIAL'],
    [{ cookie: ['session_token=a'] }, undefined, 'INVALID_CREDENTIAL'],
    [{ cookie: 'x='.padEnd(16385, 'x') }, undefined, 'INVALID_CREDENTIAL'],
    [{}, 'a'.repeat(8193), 'INVALID_CREDENTIAL'],
    [{}, { token: GOOGLE_A }, 'INVALID_CREDENTIAL'],
    [{}, 123, 'INVALID_CREDENTIAL'],
    [{}, 'token\nvalue', 'INVALID_CREDENTIAL'],
  ])('rejects invalid or ambiguous inputs %#', (headers, token, code) => {
    expect(() => extractCredential(headers, token)).toThrow(expect.objectContaining({ code, status: 401 }));
  });
});

describe('requireGoogleAuth and verification', () => {
  test('rejects missing credentials without contacting a dependency', async () => {
    const res = responseDouble();
    const next = vi.fn();
    await requireGoogleAuth({ headers: {} }, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('AUTH_REQUIRED');
    expect(next).not.toHaveBeenCalled();
    expect(state.redis.calls).toHaveLength(0);
    expect(state.verify).not.toHaveBeenCalled();
  });

  test('sets ONLY req.user with the canonical, credential-free Google identity', async () => {
    const req = { headers: { authorization: `Bearer ${GOOGLE_A}` } };
    const res = responseDouble();
    const next = vi.fn();
    await requireGoogleAuth(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req).not.toHaveProperty('authUser');
    expect(req.user).toEqual({
      id: 'google-sub-1', googleId: 'google-sub-1', kind: 'google',
      credentialHash: createHash('sha256').update(GOOGLE_A).digest('hex'),
      sessionId: null, issuedAt: NOW - 60000, expiresAt: NOW + 3600000, authEpoch: 0,
      email: 'user@example.com', name: 'User One', picture: 'https://example.com/u.png',
    });
    expect(JSON.stringify(req.user)).not.toContain(GOOGLE_A);
    expect(state.verify).toHaveBeenCalledWith({ idToken: GOOGLE_A, audience: 'test-google-client-id' });
  });

  test('authenticates via session cookie alone and never verifies the opaque token with Google', async () => {
    const google = await verifyCredential(GOOGLE_A);
    const session = await createSession(google, 'Browser');
    state.verify.mockClear();
    const req = { headers: { cookie: `session_token=${session.token}` } };
    const next = vi.fn();
    await requireGoogleAuth(req, responseDouble(), next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.user).toMatchObject({ id: google.googleId, kind: 'session', sessionId: session.sessionId });
    expect(req).not.toHaveProperty('authUser');
    expect(state.verify).not.toHaveBeenCalled();
    expect(JSON.stringify(req.user)).not.toContain(session.token);
  });

  test.each([
    { exp: NOW / 1000 }, { exp: NOW / 1000 - 1 }, { exp: undefined }, { exp: '1800000001' },
    { iat: undefined }, { iat: NOW / 1000 + 1 }, { iat: 0 }, { iat: 1.1 },
    { exp: Number.MAX_SAFE_INTEGER }, { sub: '' }, { sub: '../bad' }, { sub: 123 },
  ])('rejects expired/malformed Google claims %j', async (override) => {
    state.verify.mockResolvedValue({ getPayload: () => googlePayload('google-sub-1', override) });
    await expect(verifyCredential(GOOGLE_A)).rejects.toMatchObject({ status: 401 });
    expect(state.redis.calls).toHaveLength(0);
  });

  test('rejects exact Google digest after logout without exposing dependency errors', async () => {
    const google = await verifyCredential(GOOGLE_A);
    await revokeCredential(google);
    const req = { headers: { authorization: `Bearer ${GOOGLE_A}` } };
    const res = responseDouble();
    const next = vi.fn();
    await requireGoogleAuth(req, res, next);
    expect(res.body).toEqual({ message: 'Authentication credential revoked', code: 'CREDENTIAL_REVOKED' });
    expect(next).not.toHaveBeenCalled();
    expect(req.user).toBeUndefined();
  });

  test('unknown opaque credentials and legacy raw-session keys never fall back to Google', async () => {
    const token = 'x'.repeat(43);
    state.redis.set(`session:${token}`, JSON.stringify({ googleId: 'google-sub-1' }));
    await expect(verifyCredential(token)).rejects.toMatchObject({ status: 401 });
    await expect(verifyCredential('old-raw-session-id')).rejects.toMatchObject({ status: 401 });
    expect(state.verify).not.toHaveBeenCalled();
  });

  test.each(['missing', 'error', 'malformed', 'google'])('fails closed on %s dependency failure', async (mode) => {
    const secret = 'redis://secret@example.invalid/token-secret';
    if (mode === 'missing') state.redis = null;
    if (mode === 'error') vi.spyOn(state.redis, 'eval').mockRejectedValue(new Error(secret));
    if (mode === 'malformed') vi.spyOn(state.redis, 'eval').mockResolvedValue('{broken');
    if (mode === 'google') state.verify.mockRejectedValue(new Error(secret));
    const res = responseDouble();
    const next = vi.fn();
    await requireGoogleAuth({ headers: { authorization: `Bearer ${GOOGLE_A}` } }, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('AUTH_UNAVAILABLE');
    expect(next).not.toHaveBeenCalled();
    expect(JSON.stringify([res.body, state.warn.mock.calls])).not.toContain(secret);
    expect(JSON.stringify(state.warn.mock.calls)).not.toContain(GOOGLE_A);
    if (mode === 'missing') expect(state.verify).not.toHaveBeenCalled();
  });

  test.each(['redis', 'google'])('%s operations have a two-second deadline', async (dependency) => {
    if (dependency === 'redis') vi.spyOn(state.redis, 'eval').mockImplementation(() => new Promise(() => {}));
    else state.verify.mockImplementation(() => new Promise(() => {}));
    const res = responseDouble();
    const next = vi.fn();
    const request = requireGoogleAuth({ headers: { authorization: `Bearer ${GOOGLE_A}` } }, res, next);
    await vi.advanceTimersByTimeAsync(2001);
    await request;
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('AUTH_UNAVAILABLE');
    expect(next).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('parallel initial authentication shares one lazy connection and waits for readiness', async () => {
    state.redis.status = 'wait';
    state.redis.connect = vi.fn(async () => {
      state.redis.status = 'connecting';
      await new Promise((resolve) => setTimeout(resolve, 100));
      state.redis.status = 'ready';
      state.redis.emit('ready');
    });
    const requests = Promise.all([verifyCredential(GOOGLE_A), verifyCredential(GOOGLE_A)]);
    await vi.advanceTimersByTimeAsync(99);
    expect(state.verify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await requests;
    expect(state.redis.connect).toHaveBeenCalledOnce();
    expect(state.redis.listenerCount('ready')).toBe(0);
    expect(state.redis.listenerCount('error')).toBe(0);
  });

  test.each(['timeout', 'reject', 'ended'])('initial connection %s is bounded and fail-closed', async (mode) => {
    state.redis.status = mode === 'ended' ? 'end' : 'wait';
    state.redis.connect = vi.fn(() => mode === 'reject' ? Promise.reject(new Error('secret')) : new Promise(() => {}));
    const rejection = expect(verifyCredential(GOOGLE_A)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', status: 401 });
    await vi.advanceTimersByTimeAsync(2001);
    await rejection;
    expect(state.verify).not.toHaveBeenCalled();
    expect(state.redis.listenerCount('ready')).toBe(0);
    expect(state.redis.listenerCount('error')).toBe(0);
  });

  test('activity checks do not repeat Google signature verification and reject local expiry', async () => {
    const user = await verifyCredential(GOOGLE_A);
    state.verify.mockClear();
    await expect(assertCredentialActive(user)).resolves.toBe(user);
    expect(state.verify).not.toHaveBeenCalled();
    vi.setSystemTime(user.expiresAt);
    await expect(assertCredentialActive(user)).rejects.toMatchObject({ code: 'CREDENTIAL_EXPIRED' });
  });

  test('Google certificate transport has a deadline and no background retries', async () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', 'bounded-transport-client-id');
    const { OAuth2Client } = await import('google-auth-library');
    await verifyCredential(GOOGLE_A);
    expect(OAuth2Client).toHaveBeenLastCalledWith({
      clientId: 'bounded-transport-client-id',
      transporterOptions: { timeout: 2000, retryConfig: { retry: 0, noResponseRetries: 0, totalTimeout: 2000 } },
    });
  });

  test('unconfigured Google auth and AuthError dependency statuses are safe 401s', async () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    await expect(verifyCredential(GOOGLE_A)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', status: 401 });
    expect(new AuthError('AUTH_UNAVAILABLE', 503).status).toBe(401);
    expect(new AuthError('unknown secret').message).toBe('Invalid authentication credential');
  });
});
