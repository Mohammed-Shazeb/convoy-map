import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { AuthRedisDouble, GOOGLE_A, GOOGLE_B, NOW, googlePayload } from './auth-session.redis-double.js';

const state = vi.hoisted(() => ({ redis: null, verify: vi.fn() }));
vi.mock('google-auth-library', () => ({ OAuth2Client: vi.fn(function () { this.verifyIdToken = state.verify; }) }));
vi.mock('../utils/redisClient.js', () => ({ getRedisClient: () => state.redis }));
vi.mock('../utils/logger.js', () => ({ logger: { warn: vi.fn() } }));
import {
  assertCredentialActive, createSession, listUserSessions, revokeAllSessions,
  revokeCredential, revokeSessionById, verifyCredential,
} from '../middleware/auth.middleware.js';

const TTL = 30 * 24 * 60 * 60 * 1000;
const hash = (token) => createHash('sha256').update(token).digest('hex');
async function sessionFor(token = GOOGLE_A, device = 'Test Browser') {
  const google = await verifyCredential(token);
  const session = await createSession(google, device);
  const user = await verifyCredential(session.token);
  return { google, session, user };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'test-google-client-id');
  state.redis = new AuthRedisDouble();
  state.verify.mockReset().mockImplementation(async ({ idToken }) => ({
    getPayload: () => googlePayload(idToken === GOOGLE_B ? 'google-sub-2' : 'google-sub-1'),
  }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('hashed sessions and atomic lifecycle', () => {
  test('creates random 32-byte tokens with distinct public UUIDs and never stores bearer values', async () => {
    const { google, session, user } = await sessionFor();
    const second = await createSession(google, 'Second Browser');
    expect(Buffer.from(session.token, 'base64url')).toHaveLength(32);
    expect(session.token).toHaveLength(43);
    expect(session.sessionId).toMatch(/^[a-f0-9-]{36}$/);
    expect(session.sessionId).not.toBe(session.token);
    expect(second.token).not.toBe(session.token);
    expect(second.sessionId).not.toBe(session.sessionId);
    expect(session.expiresAt).toBe(NOW + TTL);
    expect(user).toMatchObject({ kind: 'session', credentialHash: hash(session.token),
      id: google.googleId, googleId: google.googleId, sessionId: session.sessionId,
      issuedAt: NOW, expiresAt: NOW + TTL, authEpoch: 0 });
    expect(state.redis.get(`auth:token:${hash(session.token)}`)).toBe(session.sessionId);
    expect(state.redis.record(session.sessionId)).toMatchObject({ device: 'Test Browser',
      credentialHash: hash(session.token), createdAt: NOW, lastActive: NOW, expiresAt: NOW + TTL, authEpoch: 0 });
    const stored = JSON.stringify([...state.redis.values.entries()]);
    expect(stored).not.toContain(session.token);
    expect(stored).not.toContain(GOOGLE_A);
    expect(JSON.stringify(state.redis.calls)).not.toContain(session.token);
    expect(JSON.stringify(state.redis.calls)).not.toContain(GOOGLE_A);
    expect([...state.redis.values.keys()].every((key) => key.startsWith('auth:'))).toBe(true);
    await expect(verifyCredential(session.sessionId)).rejects.toMatchObject({ status: 401 });
  });

  test('listing is subject scoped, metadata-only, and marks the current public ID', async () => {
    const { user, google, session } = await sessionFor();
    const second = await createSession(google, 'Phone');
    await sessionFor(GOOGLE_B, 'Other account');
    const items = await listUserSessions(user);
    expect(items).toHaveLength(2);
    expect(items).toEqual(expect.arrayContaining([
      { sessionId: session.sessionId, device: 'Test Browser', createdAt: NOW, lastActive: NOW,
        expiresAt: NOW + TTL, current: true },
      { sessionId: second.sessionId, device: 'Phone', createdAt: NOW, lastActive: NOW,
        expiresAt: NOW + TTL, current: false },
    ]));
    for (const item of items) expect(Object.keys(item).sort()).toEqual([
      'createdAt', 'current', 'device', 'expiresAt', 'lastActive', 'sessionId',
    ]);
    const json = JSON.stringify(items);
    for (const secret of [session.token, second.token, user.credentialHash, user.email, user.googleId]) {
      expect(json).not.toContain(secret);
    }
    expect((await listUserSessions(google)).every((item) => !item.current)).toBe(true);
  });

  test('touch updates lastActive without extending absolute expiry', async () => {
    const { user, session } = await sessionFor();
    vi.setSystemTime(NOW + 10000);
    await assertCredentialActive(user);
    expect(state.redis.record(session.sessionId)).toMatchObject({ lastActive: NOW + 10000, expiresAt: NOW + TTL });
    expect(state.redis.values.get(`auth:session:${session.sessionId}`).expiresAt).toBe(NOW + TTL);
    vi.setSystemTime(NOW + TTL);
    await expect(verifyCredential(session.token)).rejects.toMatchObject({ status: 401 });
    await expect(assertCredentialActive(user)).rejects.toMatchObject({ code: 'CREDENTIAL_EXPIRED' });
  });

  test('expired lookup, stale/malformed metadata, or mismatched digest fail closed', async () => {
    const { session, user } = await sessionFor();
    state.redis.set(`auth:session:${session.sessionId}`, '{bad-json');
    await expect(verifyCredential(session.token)).rejects.toMatchObject({ status: 401 });
    await expect(assertCredentialActive(user)).rejects.toMatchObject({ status: 401 });
    expect(state.verify).toHaveBeenCalledTimes(1);
  });

  test('a lookup cannot authenticate metadata with a different credential digest', async () => {
    const { session } = await sessionFor();
    const data = state.redis.record(session.sessionId);
    data.credentialHash = 'a'.repeat(64);
    state.redis.set(`auth:session:${session.sessionId}`, JSON.stringify(data), data.expiresAt);
    await expect(verifyCredential(session.token)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
  });

  test('listing prunes expired and dangling subject index entries', async () => {
    const google = await verifyCredential(GOOGLE_A);
    state.redis.index(google.googleId).set(randomUUID(), NOW - 1);
    state.redis.index(google.googleId).set(randomUUID(), NOW + 10000);
    expect(await listUserSessions(google)).toEqual([]);
    expect(state.redis.index(google.googleId).size).toBe(0);
  });

  test('fails explicitly at the 20-session cap; existing sessions remain active', async () => {
    const google = await verifyCredential(GOOGLE_A);
    const sessions = await Promise.all(Array.from({ length: 20 }, (_, i) => createSession(google, `Device ${i}`)));
    await expect(createSession(google, 'Over cap')).rejects.toMatchObject({ code: 'SESSION_LIMIT', status: 403 });
    expect(await listUserSessions(google)).toHaveLength(20);
    await expect(verifyCredential(sessions[0].token)).resolves.toMatchObject({ sessionId: sessions[0].sessionId });
    await revokeSessionById(google, sessions[0].sessionId);
    await expect(createSession(google)).resolves.toHaveProperty('sessionId');
  });

  test('concurrent creation cannot race past the cap', async () => {
    const google = await verifyCredential(GOOGLE_A);
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => createSession(google)));
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(20);
    expect(results.filter((item) => item.status === 'rejected')).toHaveLength(5);
    expect(state.redis.index(google.googleId).size).toBe(20);
  });

  test('bounded listing refuses an unexpectedly oversized index', async () => {
    const google = await verifyCredential(GOOGLE_A);
    for (let i = 0; i < 101; i++) state.redis.index(google.googleId).set(randomUUID(), NOW + 10000);
    await expect(listUserSessions(google)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', status: 401 });
  });

  test('single revocation asserts ownership and removes the lookup, metadata, and index member', async () => {
    const a = await sessionFor();
    const b = await sessionFor(GOOGLE_B);
    await expect(revokeSessionById(b.user, a.session.sessionId)).rejects.toMatchObject({ code: 'SESSION_FORBIDDEN', status: 403 });
    await expect(verifyCredential(a.session.token)).resolves.toHaveProperty('sessionId', a.session.sessionId);
    await expect(revokeSessionById(a.user, a.session.token)).rejects.toMatchObject({ status: 403 });
    await revokeSessionById(a.user, a.session.sessionId);
    expect(state.redis.get(`auth:token:${a.user.credentialHash}`)).toBeNull();
    expect(state.redis.get(`auth:session:${a.session.sessionId}`)).toBeNull();
    expect(state.redis.index(a.user.googleId).has(a.session.sessionId)).toBe(false);
    await expect(verifyCredential(a.session.token)).rejects.toMatchObject({ status: 401 });
    await expect(assertCredentialActive(a.user)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await expect(verifyCredential(b.session.token)).resolves.toHaveProperty('googleId', b.user.googleId);
  });

  test('revokeCredential invalidates only the exact session; replay and touch cannot recreate it', async () => {
    const { google, session, user } = await sessionFor();
    const other = await createSession(google, 'Other device');
    expect(await revokeCredential(user)).toMatchObject({ sessionId: session.sessionId, credentialHash: user.credentialHash });
    await expect(verifyCredential(session.token)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await expect(assertCredentialActive(user)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    expect(state.redis.record(session.sessionId)).toBeNull();
    await expect(verifyCredential(other.token)).resolves.toHaveProperty('sessionId', other.sessionId);
    await expect(verifyCredential(GOOGLE_A)).resolves.toHaveProperty('kind', 'google');
  });

  test('Google logout stores a digest denylist through its remaining lifetime and prevents exchange replay', async () => {
    const google = await verifyCredential(GOOGLE_A);
    await revokeCredential(google);
    const key = `auth:deny:${google.credentialHash}`;
    expect(state.redis.values.get(key)).toEqual({ value: '1', expiresAt: google.expiresAt });
    await expect(verifyCredential(GOOGLE_A)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await expect(createSession(google)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await expect(assertCredentialActive(google)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await expect(verifyCredential('header.other.signature')).resolves.toHaveProperty('kind', 'google');
    vi.setSystemTime(google.expiresAt);
    expect(state.redis.get(key)).toBeNull();
  });

  test('logout-all advances account epoch/cutoff and invalidates all old Google and session credentials only for that subject', async () => {
    const a = await sessionFor();
    const second = await createSession(a.google, 'Second');
    const b = await sessionFor(GOOGLE_B);
    const result = await revokeAllSessions(a.user);
    expect(result).toEqual({ removed: 2, authEpoch: 1, cutoff: NOW });
    for (const token of [a.session.token, second.token, GOOGLE_A, 'header.unseen.signature']) {
      await expect(verifyCredential(token)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    }
    await expect(assertCredentialActive(a.google)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await expect(assertCredentialActive(a.user)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await expect(verifyCredential(b.session.token)).resolves.toHaveProperty('googleId', b.user.googleId);
    await expect(verifyCredential(GOOGLE_B)).resolves.toHaveProperty('kind', 'google');
    expect(state.redis.index(a.user.googleId).size).toBe(0);
    expect(state.redis.record(a.session.sessionId)).toBeNull();
  });

  test('iat at the cutoff is rejected; newer Google credentials use the new persistent epoch', async () => {
    const a = await sessionFor();
    await revokeAllSessions(a.google);
    state.verify.mockImplementation(async () => ({ getPayload: () => googlePayload('google-sub-1', { iat: NOW / 1000 }) }));
    await expect(verifyCredential('header.sameSecond.signature')).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    vi.setSystemTime(NOW + 2000);
    state.verify.mockImplementation(async () => ({ getPayload: () => googlePayload('google-sub-1', { iat: (NOW + 2000) / 1000 }) }));
    const fresh = await verifyCredential('header.new.signature');
    expect(fresh.authEpoch).toBe(1);
    const newSession = await createSession(fresh);
    await expect(verifyCredential(newSession.token)).resolves.toMatchObject({ authEpoch: 1 });
    await expect(assertCredentialActive({ ...a.google, issuedAt: fresh.issuedAt })).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
  });

  test('account epoch survives past session TTL; restoring old metadata does not restore access', async () => {
    const a = await sessionFor();
    const oldRecord = state.redis.record(a.session.sessionId);
    await revokeAllSessions(a.user);
    oldRecord.expiresAt += TTL;
    state.redis.set(`auth:session:${a.session.sessionId}`, JSON.stringify(oldRecord), oldRecord.expiresAt);
    state.redis.set(`auth:token:${a.user.credentialHash}`, a.session.sessionId, oldRecord.expiresAt);
    vi.setSystemTime(NOW + TTL + 1000);
    await expect(verifyCredential(a.session.token)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    const fresh = await verifyCredential('header.muchLater.signature');
    expect(fresh.authEpoch).toBe(1);
  });

  test.each(['revokeAll', 'revokeCredential'])('exchange rechecks revocation atomically after verification races %s', async (operation) => {
    const google = await verifyCredential(GOOGLE_A);
    const original = state.redis.eval.bind(state.redis);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    vi.spyOn(state.redis, 'eval').mockImplementation(async (...args) => {
      if (args[2] === 'create') await gate;
      return original(...args);
    });
    const pending = createSession(google);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    if (operation === 'revokeAll') await revokeAllSessions(google);
    else await revokeCredential(google);
    release();
    await rejected;
    expect(state.redis.index(google.googleId).size).toBe(0);
  });

  test('a queued touch running after revocation never resurrects a deleted session', async () => {
    const { google, user, session } = await sessionFor();
    const original = state.redis.eval.bind(state.redis);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    vi.spyOn(state.redis, 'eval').mockImplementation(async (...args) => {
      if (args[2] === 'active') await gate;
      return original(...args);
    });
    const rejected = expect(assertCredentialActive(user)).rejects.toMatchObject({ code: 'CREDENTIAL_REVOKED' });
    await revokeSessionById(google, session.sessionId);
    release();
    await rejected;
    expect(state.redis.record(session.sessionId)).toBeNull();
  });

  test('session exchange requires a Google identity; untrusted identity shapes are refused', async () => {
    const { user } = await sessionFor();
    await expect(createSession(user)).rejects.toMatchObject({ code: 'GOOGLE_REQUIRED' });
    for (const invalid of [undefined, {}, { ...user, id: 'membership-id' }, { ...user, authEpoch: -1 },
      { ...user, credentialHash: 'raw-token' }, { ...user, expiresAt: null }]) {
      await expect(assertCredentialActive(invalid)).rejects.toMatchObject({ status: 401 });
    }
  });

  test.each(['active', 'create', 'list', 'single', 'credential', 'all'])('%s fails closed on store errors and malformed successful responses', async (operation) => {
    const { google, user } = await sessionFor();
    const actions = {
      active: () => assertCredentialActive(user),
      create: () => createSession(google),
      list: () => listUserSessions(user),
      single: () => revokeSessionById(user, user.sessionId),
      credential: () => revokeCredential(user),
      all: () => revokeAllSessions(user),
    };
    const mock = vi.spyOn(state.redis, 'eval');
    mock.mockRejectedValueOnce(new Error('private driver details'));
    await expect(actions[operation]()).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', status: 401 });
    mock.mockResolvedValueOnce('{}');
    await expect(actions[operation]()).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE', status: 401 });
    await expect(assertCredentialActive(user)).resolves.toBe(user);
  });

  test('rejects malformed public metadata rather than forwarding unexpected values', async () => {
    const { user } = await sessionFor();
    vi.spyOn(state.redis, 'eval').mockResolvedValueOnce(JSON.stringify({ items: [{ sessionId: user.sessionId,
      device: { token: 'secret' }, createdAt: NOW, lastActive: NOW, expiresAt: NOW + TTL, current: true }] }));
    await expect(listUserSessions(user)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
  });

  test('script enforces server time, bounded indexes, atomic touch and no global/raw-key scanning', async () => {
    const { user } = await sessionFor();
    await assertCredentialActive(user);
    const scripts = new Set(state.redis.calls.map((call) => call.script));
    expect(scripts.size).toBe(1);
    const [script] = scripts;
    expect(script).toContain("redis.call('TIME')");
    expect(script).toContain("redis.call('ZRANGE', idx, 0, 99)");
    expect(script).toContain("redis.call('ZREMRANGEBYSCORE', idx, '-inf', now)");
    expect(script).toContain("redis.call('HINCRBY', account(user.googleId), 'epoch', 1)");
    expect(script).toContain("'PX', data.expiresAt - now, 'XX'");
    expect(script).not.toMatch(/redis\.call\(['"](?:KEYS|SCAN)['"]/i);
    expect(script).not.toContain('blacklisted_token:');
    expect(script).not.toMatch(/['"]session:/);
    expect(state.redis.calls.every((call) => call.keyCount === 0)).toBe(true);
  });
});
