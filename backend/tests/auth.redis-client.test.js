import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ constructor: vi.fn(), client: null }));
vi.mock('ioredis', () => ({
  default: vi.fn(function (url, options) {
    state.constructor(url, options);
    return state.client;
  }),
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('REDIS_URL', '');
  vi.stubEnv('REDIS_CONNECTION_STRING', '');
  state.client = { on: vi.fn(), connect: vi.fn() };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('auth Redis client configuration without network access', () => {
  test('optional missing configuration returns null without constructing or connecting', async () => {
    const { getRedisClient } = await import('../utils/redisClient.js');
    expect(getRedisClient()).toBeNull();
    expect(state.constructor).not.toHaveBeenCalled();
    expect(state.client.connect).not.toHaveBeenCalled();
  });

  test.each(['REDIS_URL', 'REDIS_CONNECTION_STRING'])('%s enables a lazy singleton with finite command/connection behavior', async (variable) => {
    vi.stubEnv(variable, 'redis://example.invalid:6379');
    const { getRedisClient } = await import('../utils/redisClient.js');
    expect(getRedisClient()).toBe(state.client);
    expect(getRedisClient()).toBe(state.client);
    expect(state.constructor).toHaveBeenCalledOnce();
    expect(state.client.connect).not.toHaveBeenCalled();
    const [url, options] = state.constructor.mock.calls[0];
    expect(url).toBe('redis://example.invalid:6379');
    expect(options).toMatchObject({
      family: 4,
      lazyConnect: true, enableOfflineQueue: false, enableReadyCheck: true,
      connectTimeout: 2000, commandTimeout: 2000, maxRetriesPerRequest: 1,
      autoResendUnfulfilledCommands: false,
    });
    expect(options.retryStrategy(1)).toBeNull();
    expect(options.retryStrategy(10000)).toBeNull();
    expect(options.reconnectOnError(new Error('private error'))).toBe(false);
  });

  test('driver error logging never includes connection strings, tokens or error details', async () => {
    vi.stubEnv('REDIS_URL', 'redis://example.invalid:6379');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { getRedisClient } = await import('../utils/redisClient.js');
    getRedisClient();
    const [event, listener] = state.client.on.mock.calls[0];
    expect(event).toBe('error');
    listener(new Error('redis://username:secret@example.invalid/token-secret'));
    expect(warn).toHaveBeenCalledExactlyOnceWith('Redis connection unavailable');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });
});
