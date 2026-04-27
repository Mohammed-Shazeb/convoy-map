import { beforeEach, describe, expect, test, vi } from 'vitest';

const {
  verifyIdTokenMock,
  redisGetMock,
} = vi.hoisted(() => ({
  verifyIdTokenMock: vi.fn(),
  redisGetMock: vi.fn(),
}));

vi.mock('google-auth-library', () => ({
  OAuth2Client: vi.fn(() => ({
    verifyIdToken: verifyIdTokenMock,
  })),
}));

vi.mock('../utils/redisClient.js', () => ({
  getRedisClient: vi.fn(() => ({
    get: redisGetMock,
  })),
}));

import { requireGoogleAuth } from '../middleware/auth.middleware.js';

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('requireGoogleAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';
  });

  test('rejects missing bearer header', async () => {
    const req = { headers: {}, path: '/api/trips/create', ip: '::1' };
    const res = createRes();
    const next = vi.fn();

    await requireGoogleAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('rejects blacklisted token', async () => {
    redisGetMock.mockResolvedValueOnce('1');

    const req = {
      headers: { authorization: 'Bearer blacklisted-token' },
      path: '/api/trips/create',
      ip: '::1',
    };
    const res = createRes();
    const next = vi.fn();

    await requireGoogleAuth(req, res, next);

    expect(redisGetMock).toHaveBeenCalledWith('blacklisted_token:blacklisted-token');
    expect(res.statusCode).toBe(401);
    expect(res.body?.message).toBe('Token has been logged out');
    expect(next).not.toHaveBeenCalled();
  });

  test('accepts valid token and populates req.authUser', async () => {
    redisGetMock.mockResolvedValueOnce(null);
    verifyIdTokenMock.mockResolvedValueOnce({
      getPayload: () => ({
        sub: 'google-sub-1',
        email: 'user@example.com',
        name: 'User One',
        picture: 'https://example.com/u.png',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    });

    const req = {
      headers: { authorization: 'Bearer valid-token' },
      path: '/api/trips/create',
      ip: '::1',
    };
    const res = createRes();
    const next = vi.fn();

    await requireGoogleAuth(req, res, next);

    expect(res.statusCode).toBe(200);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.authUser?.googleId).toBe('google-sub-1');
  });
});
