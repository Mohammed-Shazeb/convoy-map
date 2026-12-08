import { describe, expect, test } from 'vitest';
import mongoose from 'mongoose';
import User from '../models/user.model.js';
import Trip from '../models/trip.model.js';
import Vehicle from '../models/vehicle.model.js';

// Validation and index declaration only: no model initialization, connection or index migration.
const id = () => new mongoose.Types.ObjectId();
const user = (values = {}) => new User({ username: 'Rider', authSub: 'google-subject', ...values });
const trip = (values = {}) => new Trip({ tripCode: 'ABC123', source: 'London', destination: 'Oxford', hostId: id(), ...values });
const vehicle = (values = {}) => new Vehicle({ tripId: id(), vehicleName: 'My car', type: 'car', ...values });

async function expectInvalid(document, path) {
  await expect(document.validate()).rejects.toMatchObject({
    name: 'ValidationError', ...(path ? { errors: { [path]: expect.anything() } } : {}),
  });
}

describe('User lifecycle schema', () => {
  test('declares the exact partial unique membership index without sparse semantics', () => {
    const indexes = User.schema.indexes().filter(([keys]) => Object.keys(keys).length === 2 && keys.tripId === 1 && keys.authSub === 1);
    expect(indexes).toHaveLength(1);
    expect(indexes[0][0]).toEqual({ tripId: 1, authSub: 1 });
    expect(indexes[0][1]).toEqual({ unique: true, partialFilterExpression: { tripId: { $type: 'objectId' } } });
    expect(indexes[0][1]).not.toHaveProperty('sparse');
  });

  test('defaults to a new enabled membership with empty nullable telemetry', async () => {
    const document = user();
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.membershipEpoch).toBe(1);
    expect(document.locationVersion).toBe(0);
    expect(document.telemetryEnabled).toBe(true);
    expect(document.location.lat).toBeNull();
    expect(document.location.lng).toBeNull();
    expect(document.observedAt).toBeNull();
    expect(document.lastLocationUpdate).toBeNull();
    expect(document.speed).toBe(0);
    expect(document.heading).toBe(0);
    expect(document.tripId).toBeNull();
  });

  test.each([
    ['membershipEpoch', 0], ['membershipEpoch', -1], ['membershipEpoch', 1.5], ['membershipEpoch', Infinity],
    ['locationVersion', -1], ['locationVersion', 0.5], ['locationVersion', Number.MAX_SAFE_INTEGER + 1],
    ['locationVersion', Infinity], ['speed', -0.1], ['speed', Infinity], ['speed', NaN], ['speed', null],
    ['heading', -1], ['heading', 361], ['heading', Infinity], ['heading', null],
    ['location.lat', -91], ['location.lat', 91], ['location.lat', Infinity], ['location.lat', NaN],
    ['location.lng', -181], ['location.lng', 181], ['location.lng', -Infinity],
  ])('rejects invalid %s value %s', async (path, value) => {
    const document = user();
    document.set(path, value);
    await expectInvalid(document, path);
  });

  test.each([
    { username: '' }, { username: ' ' }, { username: 'a'.repeat(51) }, { username: 'bad<script>' },
    { authSub: null }, { authSub: '' }, { authSub: ' ' }, { authSub: 'a'.repeat(256) },
    { authProvider: 'untrusted' }, { telemetryEnabled: null }, { observedAt: 'not-a-date' },
  ])('rejects malformed identity or telemetry fields %j', async (values) => {
    await expectInvalid(user(values));
  });

  test('allows telemetry boundaries and keeps speed in km/h without arbitrary clipping', async () => {
    const document = user({ location: { lat: -90, lng: 180 }, heading: 360, speed: 501.25,
      membershipEpoch: 2, locationVersion: Number.MAX_SAFE_INTEGER, telemetryEnabled: false,
      observedAt: new Date('2026-01-01T00:00:00Z') });
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.speed).toBe(501.25);
  });
});

describe('Trip lifecycle schema', () => {
  test('defaults revision to zero and preserves route and status fields', async () => {
    const document = trip();
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.revision).toBe(0);
    expect(document.source).toBe('London');
    expect(document.destination).toBe('Oxford');
    expect(Trip.schema.path('status').enumValues).toEqual(['active', 'completed', 'cancelled']);
  });

  test.each([-1, 0.5, Infinity, NaN, null, Number.MAX_SAFE_INTEGER + 1])('rejects invalid revision %s', async (revision) => {
    await expectInvalid(trip({ revision }), 'revision');
  });

  test.each(['active', 'completed', 'cancelled'])('preserves supported trip status %s', async (status) => {
    await expect(trip({ status }).validate()).resolves.toBeUndefined();
  });
});

describe('Vehicle schema', () => {
  test.each(['car', 'bike', 'others'])('allows supported vehicle type %s', async (type) => {
    await expect(vehicle({ type }).validate()).resolves.toBeUndefined();
  });

  test.each([{ type: 'truck' }, { type: '' }, { vehicleName: ' ' }, { vehicleName: 'x'.repeat(101) }])('rejects malformed vehicle %j', async (values) => {
    await expectInvalid(vehicle(values));
  });

  test('allows the longest valid trimmed vehicle name', async () => {
    const document = vehicle({ vehicleName: ` ${'x'.repeat(100)} ` });
    await expect(document.validate()).resolves.toBeUndefined();
    expect(document.vehicleName).toHaveLength(100);
  });
});
