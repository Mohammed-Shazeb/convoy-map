import { beforeEach, describe, expect, test, vi } from 'vitest';

const {
  findOneMock,
  findByIdMock,
  findByIdAndDeleteMock,
  redisSetMock,
} = vi.hoisted(() => ({
  findOneMock: vi.fn(),
  findByIdMock: vi.fn(),
  findByIdAndDeleteMock: vi.fn(),
  redisSetMock: vi.fn(),
}));

vi.mock('../models/user.model.js', () => ({
  default: {
    findOne: findOneMock,
    findById: findByIdMock,
    findByIdAndDelete: findByIdAndDeleteMock,
  },
}));

vi.mock('../utils/redisClient.js', () => ({
  getRedisClient: vi.fn(() => ({
    set: redisSetMock,
  })),
}));

import { deleteUser, leaveTrip, logout } from '../controllers/user.controller.js';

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

describe('user.controller security flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('logout rejects when authenticated user not found', async () => {
    findOneMock.mockResolvedValueOnce(null);

    const req = {
      authUser: { googleId: 'missing-sub' },
      headers: { authorization: 'Bearer token-1' },
      body: {},
    };
    const res = createRes();

    await logout(req, res);

    expect(res.statusCode).toBe(401);
    expect(redisSetMock).not.toHaveBeenCalled();
  });

  test('logout blacklists token for authenticated user', async () => {
    findOneMock.mockResolvedValueOnce({ _id: 'user-1' });
    redisSetMock.mockResolvedValueOnce('OK');

    const req = {
      authUser: { googleId: 'sub-1' },
      headers: { authorization: 'Bearer token-2' },
      body: {},
    };
    const res = createRes();

    await logout(req, res);

    expect(res.statusCode).toBe(200);
    expect(redisSetMock).toHaveBeenCalledWith('blacklisted_token:token-2', '1', 'EX', 86400);
  });

  test('leaveTrip requires authenticated user trip membership', async () => {
    findOneMock.mockResolvedValueOnce({
      _id: 'user-2',
      tripId: 'trip-abc',
      save: vi.fn().mockResolvedValueOnce(true),
    });

    const req = {
      authUser: { googleId: 'sub-2' },
      body: { tripId: 'other-trip' },
    };
    const res = createRes();

    await leaveTrip(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body?.message).toBe('User not in this trip');
  });

  test('deleteUser deletes only authenticated user', async () => {
    findOneMock.mockResolvedValueOnce({ _id: 'self-user-id' });
    findByIdAndDeleteMock.mockResolvedValueOnce({ _id: 'self-user-id' });

    const req = {
      authUser: { googleId: 'self-sub' },
      body: { userId: 'different-id' },
    };
    const res = createRes();

    await deleteUser(req, res);

    expect(findByIdAndDeleteMock).toHaveBeenCalledWith('self-user-id');
    expect(res.statusCode).toBe(200);
  });
});
