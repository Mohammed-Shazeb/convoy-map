import { EventEmitter } from 'node:events';

// Stateful, synchronous model of the atomic Lua boundary. No Redis service is used.
// This exercises API/state transitions, not a Lua interpreter; script invariants
// are checked separately in the session tests.
export class AuthRedisDouble extends EventEmitter {
  constructor() {
    super();
    this.status = 'ready';
    this.values = new Map();
    this.indexes = new Map();
    this.accounts = new Map();
    this.calls = [];
  }

  get(key) {
    const entry = this.values.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.values.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value, expiresAt = Infinity) {
    this.values.set(key, { value, expiresAt });
  }

  index(subject) {
    if (!this.indexes.has(subject)) this.indexes.set(subject, new Map());
    return this.indexes.get(subject);
  }

  account(subject) {
    return this.accounts.get(subject) || { epoch: 0, cutoff: 0 };
  }

  record(id) {
    try {
      const data = JSON.parse(this.get(`auth:session:${id}`));
      if (!data || data.sessionId !== id || typeof data.googleId !== 'string' ||
          !/^[a-f0-9]{64}$/.test(data.credentialHash) || typeof data.createdAt !== 'number' ||
          typeof data.lastActive !== 'number' || typeof data.expiresAt !== 'number' ||
          typeof data.authEpoch !== 'number' || typeof data.device !== 'string') return null;
      return data;
    } catch {
      return null;
    }
  }

  remove(data) {
    this.values.delete(`auth:token:${data.credentialHash}`);
    this.values.delete(`auth:session:${data.sessionId}`);
    this.index(data.googleId).delete(data.sessionId);
  }

  touch(data) {
    const key = `auth:session:${data.sessionId}`;
    if (this.get(key)) this.set(key, JSON.stringify({ ...data, lastActive: Date.now() }), data.expiresAt);
  }

  active(user, initialGoogle = false) {
    if (user.expiresAt <= Date.now()) return 'CREDENTIAL_EXPIRED';
    if (user.issuedAt > Date.now()) return 'INVALID_CREDENTIAL';
    if (this.get(`auth:deny:${user.credentialHash}`)) return 'CREDENTIAL_REVOKED';
    const account = this.account(user.googleId);
    if (!initialGoogle && user.authEpoch !== account.epoch) return 'CREDENTIAL_REVOKED';
    if (user.kind === 'google') {
      if (user.issuedAt <= account.cutoff) return 'CREDENTIAL_REVOKED';
    } else {
      const data = this.record(user.sessionId);
      if (!data || data.googleId !== user.googleId || data.credentialHash !== user.credentialHash ||
          data.authEpoch !== account.epoch || data.createdAt !== user.issuedAt ||
          data.expiresAt !== user.expiresAt || this.get(`auth:token:${user.credentialHash}`) !== user.sessionId) {
        return 'CREDENTIAL_REVOKED';
      }
    }
    return null;
  }

  async eval(script, keyCount, op, json) {
    const input = JSON.parse(json);
    this.calls.push({ script, keyCount, op, input });
    return JSON.stringify(this.run(op, input));
  }

  run(op, input) {
    if (op === 'verifySession') {
      const id = this.get(`auth:token:${input.credentialHash}`);
      const data = id && this.record(id);
      if (!data || data.credentialHash !== input.credentialHash) return { error: 'CREDENTIAL_REVOKED' };
      const error = this.active({ ...data, kind: 'session', issuedAt: data.createdAt });
      if (error) return { error };
      this.touch(data);
      return this.record(id);
    }
    const user = input.user;
    const error = this.active(user, op === 'verifyGoogle');
    if (error) return { error };
    const account = this.account(user.googleId);
    if (op === 'verifyGoogle') return { authEpoch: account.epoch };
    if (op === 'active') {
      if (user.kind === 'session') this.touch(this.record(user.sessionId));
      return { active: true };
    }
    const index = this.index(user.googleId);
    if (op === 'create' || op === 'list') {
      if (index.size > 100) return { error: 'AUTH_UNAVAILABLE' };
      for (const [id, expiry] of index) if (expiry <= Date.now()) index.delete(id);
    }
    if (op === 'create') {
      if (user.kind !== 'google') return { error: 'GOOGLE_REQUIRED' };
      if (index.size >= 20) return { error: 'SESSION_LIMIT' };
      if (this.get(`auth:session:${input.sessionId}`) || this.get(`auth:token:${input.credentialHash}`)) {
        return { error: 'AUTH_UNAVAILABLE' };
      }
      const data = {
        sessionId: input.sessionId, credentialHash: input.credentialHash, googleId: user.googleId,
        email: user.email, name: user.name, picture: user.picture, device: input.device,
        createdAt: Date.now(), lastActive: Date.now(), expiresAt: Date.now() + input.ttl,
        authEpoch: account.epoch,
      };
      this.set(`auth:token:${data.credentialHash}`, data.sessionId, data.expiresAt);
      this.set(`auth:session:${data.sessionId}`, JSON.stringify(data), data.expiresAt);
      index.set(data.sessionId, data.expiresAt);
      return { sessionId: data.sessionId, expiresAt: data.expiresAt };
    }
    if (op === 'list') {
      const items = [];
      for (const [id] of [...index.entries()].sort((a, b) => a[1] - b[1]).slice(0, 100)) {
        const data = this.record(id);
        if (data && data.googleId === user.googleId && data.authEpoch === user.authEpoch &&
            data.expiresAt > Date.now() && this.get(`auth:token:${data.credentialHash}`) === id) {
          items.push({ sessionId: id, device: data.device, createdAt: data.createdAt,
            lastActive: data.lastActive, expiresAt: data.expiresAt, current: id === user.sessionId });
        } else index.delete(id);
      }
      return { items: items.length ? items : {} };
    }
    if (op === 'revokeSession') {
      const data = this.record(input.sessionId);
      if (!data || data.googleId !== user.googleId) return { error: 'SESSION_FORBIDDEN' };
      this.remove(data);
      return { removed: 1, sessionId: data.sessionId };
    }
    if (op === 'revokeCredential') {
      if (user.kind === 'session') this.remove(this.record(user.sessionId));
      else this.set(`auth:deny:${user.credentialHash}`, '1', user.expiresAt);
      return { removed: 1 };
    }
    if (op === 'revokeAll') {
      const records = [...index.keys()].slice(0, 100).map((id) => this.record(id))
        .filter((data) => data?.googleId === user.googleId);
      const next = { epoch: account.epoch + 1, cutoff: Math.max(Date.now(), account.cutoff) };
      this.accounts.set(user.googleId, next);
      records.forEach((data) => this.remove(data));
      this.indexes.delete(user.googleId);
      return { removed: records.length, authEpoch: next.epoch, cutoff: next.cutoff };
    }
    throw new Error('Unexpected auth operation');
  }
}

export function responseDouble() {
  return {
    statusCode: 200, body: null, cookies: [], cleared: [], headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    cookie(name, value, options) { this.cookies.push({ name, value, options }); return this; },
    clearCookie(name, options) { this.cleared.push({ name, options }); return this; },
  };
}

export const NOW = 1800000000000;
export const GOOGLE_A = 'header.googleA.signature';
export const GOOGLE_B = 'header.googleB.signature';
export function googlePayload(sub = 'google-sub-1', overrides = {}) {
  return { sub, email: 'user@example.com', name: 'User One', picture: 'https://example.com/u.png',
    iat: Math.floor(Date.now() / 1000) - 60, exp: Math.floor(Date.now() / 1000) + 3600, ...overrides };
}
