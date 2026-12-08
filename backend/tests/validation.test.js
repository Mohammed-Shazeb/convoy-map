import { describe, test, expect } from 'vitest';
import { validateCoordinates, validateTelemetry, validateTripId, sanitizeUsername, sanitizeVehicleName, sanitizeLocation, validateSpeed, validateHeading } from '../utils/validation.js';

const now = 1800000000000;
const payload = { lat: 28.6, lng: 77.2, speed: 60, heading: 180, observedAt: now };

describe('strict telemetry validation', () => {
  test.each([null, false, true, '', '28', [], [28], {}, NaN, Infinity, undefined])('rejects nonnumeric latitude %j', (lat) => {
    expect(validateCoordinates(lat, 77).valid).toBe(false);
  });
  test.each([[-90, -180], [90, 180], [0, 0]])('accepts coordinate boundary %j %j', (lat, lng) => {
    expect(validateCoordinates(lat, lng)).toEqual({ valid: true, lat, lng });
  });
  test.each([[91, 0], [-91, 0], [0, 181], [0, -181]])('rejects out-of-bounds %j %j', (lat, lng) => {
    expect(validateCoordinates(lat, lng).valid).toBe(false);
  });
  test.each([null, undefined, false, [], 'text'])('rejects malformed telemetry %j', (value) => {
    expect(() => validateTelemetry(value, now)).toThrow();
  });
  test('accepts a valid sample and assigns server receipt time', () => {
    expect(validateTelemetry(payload, now)).toEqual({ ...payload, receivedAt: now });
  });
  test.each([now - 30001, now + 5001, null, 'yesterday', {}, true, Infinity])('rejects timestamp %j', (observedAt) => {
    expect(() => validateTelemetry({ ...payload, observedAt }, now)).toThrow();
  });
  test.each([now - 30000, now + 5000, new Date(now).toISOString()])('accepts valid timestamp %j', (observedAt) => {
    expect(validateTelemetry({ ...payload, observedAt }, now).observedAt).toBe(typeof observedAt === 'string' ? now : observedAt);
  });
  test.each([-1, null, '10', NaN, Infinity, false])('rejects speed %j', (speed) => {
    expect(() => validateSpeed(speed)).toThrow();
  });
  test.each([-1, 361, null, '10', NaN, Infinity, false])('rejects heading %j', (heading) => {
    expect(() => validateHeading(heading)).toThrow();
  });
  test('accepts finite speeds and heading endpoints without coercion', () => {
    expect(validateSpeed(0)).toBe(0);
    expect(validateSpeed(123.5)).toBe(123.5);
    expect(validateHeading(0)).toBe(0);
    expect(validateHeading(360)).toBe(360);
  });
  test('ignores caller-supplied identity, roles and versions', () => {
    const parsed = validateTelemetry({ ...payload, userId: 'victim', hostId: 'victim', isHost: true, locationVersion: 999 }, now);
    expect(Object.keys(parsed).sort()).toEqual(['heading', 'lat', 'lng', 'observedAt', 'receivedAt', 'speed']);
  });
});

describe('identifiers and text fields', () => {
  test.each([null, [], { $ne: null }, 'trip-123', 'a'.repeat(25)])('rejects trip identifier %j', (id) => {
    expect(() => validateTripId(id)).toThrow();
  });
  test('normalizes valid hexadecimal trip IDs', () => {
    expect(validateTripId('ABCDEF123456ABCDEF123456')).toBe('abcdef123456abcdef123456');
  });
  test('preserves valid sanitized text', () => {
    expect(sanitizeUsername('  Alex Doe ')).toBe('Alex Doe');
    expect(sanitizeVehicleName(' Tesla-3 ')).toBe('Tesla-3');
    expect(sanitizeLocation(' Delhi, India ')).toBe('Delhi, India');
  });
  test.each([null, '', {}, '<img onerror=alert(1)>', 'a'.repeat(300)])('rejects unsafe text %j', (value) => {
    expect(sanitizeUsername(value)).toBeNull();
    expect(sanitizeVehicleName(value)).toBeNull();
    expect(sanitizeLocation(value)).toBeNull();
  });
});
