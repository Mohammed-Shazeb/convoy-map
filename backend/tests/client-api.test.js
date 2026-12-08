import { afterEach, expect, test, vi } from 'vitest';
import { updateLocation, getTripStatus } from '../../frontend/src/services/api.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test('a stalled HTTP upload times out and a later request can succeed', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  })));
  const request = updateLocation('trip', { lat: 28, lng: 77 });
  const result = expect(request).rejects.toThrow('timed out');
  await vi.advanceTimersByTimeAsync(20000);
  await result;
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: 'active' }) }));
  await expect(getTripStatus('trip')).resolves.toEqual({ status: 'active' });
  expect(vi.getTimerCount()).toBe(0);
});

test('the timeout also covers a stalled response body', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (_url, { signal }) => ({ ok: true, json: () => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }) })));
  const result = expect(getTripStatus('trip')).rejects.toThrow('timed out');
  await vi.advanceTimersByTimeAsync(20000);
  await result;
});

test('an unreadable successful response never counts as a confirmed update', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new SyntaxError(); } }));
  await expect(updateLocation('trip', {})).rejects.toThrow('unreadable response');
});

test('server rejection remains visible and cookies accompany requests', async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ message: 'Trip is no longer active' }) });
  vi.stubGlobal('fetch', fetch);
  await expect(updateLocation('trip', {})).rejects.toThrow('Trip is no longer active');
  expect(fetch.mock.calls[0][1].credentials).toBe('include');
});
