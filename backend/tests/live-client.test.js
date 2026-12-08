import { afterEach, describe, expect, test, vi } from 'vitest';
import { normalizeLocation, isLocationFresh, mergeLocations, interpolatePosition, escapeMarkerLabel } from '../../frontend/src/utils/liveTracking.js';
import { bindTripConnection } from '../../frontend/src/utils/tripConnection.js';

describe('map coordinate and freshness regressions', () => {
  test('nearby vehicles retain their actual coordinates', () => {
    const positions = [{ lat: 28.6139, lng: 77.209 }, { lat: 28.614, lng: 77.2091 }];
    expect(positions.map(normalizeLocation)).toEqual([[28.6139, 77.209], [28.614, 77.2091]]);
  });
  test.each([null, {}, { lat: null, lng: null }, { lat: '', lng: '' }, { lat: Infinity, lng: 0 }, { lat: 91, lng: 0 }, { lat: 0, lng: -181 }])('rejects unavailable or invalid coordinates: %j', (value) => {
    expect(normalizeLocation(value)).toBeNull();
  });
  test('zero coordinates are a valid fix', () => expect(normalizeLocation({ lat: 0, lng: 0 })).toEqual([0, 0]));
  test('ages out a previously online event even if its online flag stays true', () => {
    const entry = { lat: 28, lng: 77, observedAt: 100000, online: true };
    expect(isLocationFresh(entry, 124999)).toBe(true);
    expect(isLocationFresh(entry, 125001)).toBe(false);
  });
  test('receipt time cannot make an old observation fresh', () => {
    expect(isLocationFresh({ lat: 28, lng: 77, observedAt: 100000, lastLocationUpdate: 140000 }, 140000)).toBe(false);
  });
  test('an invalid timestamp or missing fix is never live', () => {
    expect(isLocationFresh({ lat: 28, lng: 77, online: true })).toBe(false);
    expect(isLocationFresh({ observedAt: Date.now(), online: true })).toBe(false);
  });
  test('an older snapshot cannot replace a newer socket observation', () => {
    const latest = { userId: 'a', membershipEpoch: 2, locationVersion: 10, lat: 28, lng: 77 };
    expect(mergeLocations([latest, { ...latest, locationVersion: 9, lat: 50 }])).toEqual([latest]);
  });
  test('a new membership replaces the old fix without inheriting old coordinates', () => {
    const latest = { userId: 'a', membershipEpoch: 3, locationVersion: 1 };
    expect(mergeLocations([{ userId: 'a', membershipEpoch: 2, locationVersion: 100, lat: 28, lng: 77 }, latest])).toEqual([latest]);
    expect(mergeLocations([latest, { userId: 'a', membershipEpoch: 2, locationVersion: 101 }])).toEqual([latest]);
  });
  test('interpolation reaches the fix and never extrapolates beyond it', () => {
    expect(interpolatePosition([28, 77], [30, 79], 0.5)).toEqual([29, 78]);
    expect(interpolatePosition([28, 77], [30, 79], 2)).toEqual([30, 79]);
  });
  test('interpolation crosses the date line by the short path', () => {
    expect(interpolatePosition([0, 179], [0, -179], 0.5)).toEqual([0, -180]);
  });
  test('marker names cannot inject HTML', () => expect(escapeMarkerLabel('<img onerror="bad">')).toBe('&lt;img onerror=&quot;bad&quot;&gt;'));
});

function fixture() {
  vi.useFakeTimers();
  const listeners = new Map();
  const socket = {
    connected: false, ack: null,
    on: (name, fn) => listeners.set(name, fn),
    off: (name) => listeners.delete(name),
    timeout() { return this; },
    emit: vi.fn((_event, _id, ack) => { socket.ack = ack; }),
    connect: vi.fn(), disconnect: vi.fn(),
  };
  const options = { tripId: 'trip', onReady: vi.fn(), onState: vi.fn(), onError: vi.fn() };
  const dispose = bindTripConnection(socket, options);
  return { socket, options, dispose, event: (name, value) => listeners.get(name)?.(value) };
}
afterEach(() => vi.useRealTimers());
describe('trip connection recovery', () => {
  test('server disconnect schedules a new authenticated connection', async () => {
    const f = fixture(); f.event('disconnect', 'io server disconnect');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.socket.connect).toHaveBeenCalledOnce();
    f.dispose();
  });
  test('waits for authorized room acknowledgement before declaring connected', () => {
    const f = fixture(); f.socket.connected = true; f.event('connect');
    expect(f.socket.convoyJoined).toBe(false);
    f.socket.ack(null, { ok: true });
    expect(f.socket.convoyJoined).toBe(true);
    expect(f.options.onReady).toHaveBeenCalledOnce(); f.dispose();
  });
  test('temporary service failure retries instead of logging the user out', async () => {
    const f = fixture(); f.event('connect_error', { data: { code: 'REALTIME_UNAVAILABLE' } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.socket.connect).toHaveBeenCalledOnce();
    expect(f.socket.disconnect).not.toHaveBeenCalled(); f.dispose();
  });
  test('revoked credentials stop retries', async () => {
    const f = fixture(); f.event('disconnect', 'io server disconnect');
    f.event('connect_error', { data: { code: 'UNAUTHORIZED' } });
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.socket.connect).not.toHaveBeenCalled();
    expect(f.socket.convoyBlocked).toBe(true); f.dispose();
  });
  test('removed membership stops retries', async () => {
    const f = fixture(); f.socket.connected = true; f.event('connect');
    f.socket.ack(null, { ok: false, error: 'FORBIDDEN' });
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.socket.disconnect).toHaveBeenCalledOnce();
    expect(f.socket.connect).not.toHaveBeenCalled(); f.dispose();
  });
  test('ignores a join acknowledgement arriving after disconnect', () => {
    const f = fixture(); f.socket.connected = true; f.event('connect');
    const ack = f.socket.ack;
    f.socket.connected = false; f.event('disconnect', 'transport close');
    ack(null, { ok: true });
    expect(f.options.onReady).not.toHaveBeenCalled(); f.dispose();
  });
  test('cleanup cancels retries and late acknowledgements', async () => {
    const f = fixture(); f.socket.connected = true; f.event('connect');
    const ack = f.socket.ack; f.event('disconnect', 'io server disconnect'); f.dispose();
    ack(null, { ok: true }); await vi.advanceTimersByTimeAsync(60000);
    expect(f.socket.connect).not.toHaveBeenCalled();
    expect(f.options.onReady).not.toHaveBeenCalled();
  });
});
