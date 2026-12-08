import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { logger } from '../utils/logger.js';
import { getRedisClient } from '../utils/redisClient.js';

const DEADLINE_MS = 2000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CREDENTIAL_LENGTH = 8192;
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const GOOGLE_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const PUBLIC_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SUBJECT = /^[A-Za-z0-9_-]{1,255}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MESSAGES = Object.freeze({
  AUTH_REQUIRED: 'Authentication required',
  INVALID_CREDENTIAL: 'Invalid authentication credential',
  CONFLICTING_CREDENTIALS: 'Conflicting authentication credentials',
  CREDENTIAL_EXPIRED: 'Authentication credential expired',
  CREDENTIAL_REVOKED: 'Authentication credential revoked',
  AUTH_UNAVAILABLE: 'Authentication temporarily unavailable',
  GOOGLE_REQUIRED: 'Google credential required',
  SESSION_FORBIDDEN: 'Session not available',
  SESSION_LIMIT: 'Session limit reached; revoke a session before signing in',
});

export class AuthError extends Error {
  constructor(code = 'INVALID_CREDENTIAL', status = 401) {
    const safeCode = Object.hasOwn(MESSAGES, code) ? code : 'INVALID_CREDENTIAL';
    super(MESSAGES[safeCode]);
    this.name = 'AuthError';
    this.code = safeCode;
    this.status = safeCode === 'AUTH_UNAVAILABLE' ? 401 : ([401, 403, 503].includes(status) ? status : 401);
  }
}

function credentialString(value) {
  if (typeof value !== 'string' || !value.length || value.length > MAX_CREDENTIAL_LENGTH ||
      !/^[A-Za-z0-9._~-]+$/.test(value)) {
    throw new AuthError('INVALID_CREDENTIAL');
  }
  return value;
}

// Do not select a preferred source: a stale cookie/header must not change the identity.
export function extractCredential(headers = {}, authToken) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    throw new AuthError('INVALID_CREDENTIAL');
  }
  const credentials = [];
  if (authToken !== undefined && authToken !== null && authToken !== '') {
    credentials.push(credentialString(authToken));
  }
  const headerValues = (name) => Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === name).map(([, value]) => value);
  const authorization = headerValues('authorization');
  const cookies = headerValues('cookie');
  if (authorization.length > 1 || cookies.length > 1) throw new AuthError('INVALID_CREDENTIAL');
  if (authorization.length && authorization[0] !== '') {
    const header = authorization[0];
    if (typeof header !== 'string' || header.length > MAX_CREDENTIAL_LENGTH + 7) {
      throw new AuthError('INVALID_CREDENTIAL');
    }
    const match = /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(header);
    if (!match) throw new AuthError('INVALID_CREDENTIAL');
    credentials.push(credentialString(match[1]));
  }
  if (cookies.length && cookies[0] !== '') {
    const cookie = cookies[0];
    if (typeof cookie !== 'string' || cookie.length > 16384) throw new AuthError('INVALID_CREDENTIAL');
    const names = new Set();
    for (const part of cookie.split(';')) {
      const match = /^\s*([!#$%&'*+.^_`|~0-9A-Za-z-]+)=([^;]*)$/.exec(part);
      if (!match || names.has(match[1])) throw new AuthError('INVALID_CREDENTIAL');
      names.add(match[1]);
      let value;
      try {
        value = decodeURIComponent(match[2].trim());
      } catch {
        throw new AuthError('INVALID_CREDENTIAL');
      }
      if (/[\u0000-\u0020\u007f]/.test(value)) throw new AuthError('INVALID_CREDENTIAL');
      if (match[1] === 'session_token' && value !== '') credentials.push(credentialString(value));
    }
  }
  if (!credentials.length) throw new AuthError('AUTH_REQUIRED');
  if (credentials.some((value) => value !== credentials[0])) throw new AuthError('CONFLICTING_CREDENTIALS');
  return credentials[0];
}

async function bounded(operation) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AuthError('AUTH_UNAVAILABLE')), DEADLINE_MS);
      }),
    ]);
  } catch (error) {
    throw error instanceof AuthError ? error : new AuthError('AUTH_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
}

const connecting = new WeakMap();
async function readyStore() {
  let redis;
  try {
    redis = getRedisClient();
  } catch {
    throw new AuthError('AUTH_UNAVAILABLE');
  }
  if (!redis) throw new AuthError('AUTH_UNAVAILABLE');
  if (redis.status === 'ready') return redis;
  if (!['wait', 'connecting', 'connect'].includes(redis.status)) throw new AuthError('AUTH_UNAVAILABLE');
  if (!connecting.has(redis)) {
    let finish;
    const ready = new Promise((resolve, reject) => {
      finish = (error) => error ? reject(new AuthError('AUTH_UNAVAILABLE')) : resolve();
    });
    const onReady = () => finish();
    const onFailure = () => finish(true);
    redis.once('ready', onReady);
    redis.once('error', onFailure);
    redis.once('end', onFailure);
    redis.once('close', onFailure);
    // Starting inside the deadline also catches synchronous connect failures.
    const pending = bounded(async () => {
      if (redis.status === 'wait') {
        Promise.resolve().then(() => redis.connect()).catch(onFailure);
      }
      await ready;
    }).finally(() => {
      redis.removeListener('ready', onReady);
      redis.removeListener('error', onFailure);
      redis.removeListener('end', onFailure);
      redis.removeListener('close', onFailure);
      connecting.delete(redis);
    });
    connecting.set(redis, pending);
  }
  await connecting.get(redis);
  if (redis.status !== 'ready') throw new AuthError('AUTH_UNAVAILABLE');
  return redis;
}

// Account epochs/cutoffs never expire: expiry could resurrect an old credential.
const AUTH_SCRIPT = `
-- convoy-auth-v1
local op = ARGV[1]
local input = cjson.decode(ARGV[2])
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local function failure(code) return cjson.encode({error = code}) end
local function account(subject) return 'auth:account:' .. subject end
local function index(subject) return 'auth:sessions:' .. subject end
local function epoch(subject)
  return tonumber(redis.call('HGET', account(subject), 'epoch') or '0')
end
local function cutoff(subject)
  return tonumber(redis.call('HGET', account(subject), 'cutoff') or '0')
end
local function record(id)
  local raw = redis.call('GET', 'auth:session:' .. id)
  if not raw then return nil end
  local ok, data = pcall(cjson.decode, raw)
  if not ok or type(data) ~= 'table' or data.sessionId ~= id
    or type(data.googleId) ~= 'string' or not string.match(data.googleId, '^[%w_-]+$')
    or #data.googleId > 255 or type(data.credentialHash) ~= 'string'
    or #data.credentialHash ~= 64 or not string.match(data.credentialHash, '^[a-f0-9]+$')
    or type(data.createdAt) ~= 'number' or type(data.lastActive) ~= 'number'
    or type(data.expiresAt) ~= 'number' or type(data.authEpoch) ~= 'number'
    or type(data.device) ~= 'string' or data.createdAt <= 0
    or data.expiresAt <= data.createdAt or data.authEpoch < 0 then return nil end
  return data
end
local function remove(data)
  redis.call('DEL', 'auth:token:' .. data.credentialHash, 'auth:session:' .. data.sessionId)
  redis.call('ZREM', index(data.googleId), data.sessionId)
end
local function touch(data)
  data.lastActive = now
  -- XX and the original absolute expiry prevent both resurrection and TTL extension.
  redis.call('SET', 'auth:session:' .. data.sessionId, cjson.encode(data),
    'PX', data.expiresAt - now, 'XX')
end
local function active(user, initialGoogle)
  if user.expiresAt <= now then return 'CREDENTIAL_EXPIRED' end
  if user.issuedAt > now then return 'INVALID_CREDENTIAL' end
  if redis.call('EXISTS', 'auth:deny:' .. user.credentialHash) == 1 then return 'CREDENTIAL_REVOKED' end
  local currentEpoch = epoch(user.googleId)
  if not initialGoogle and user.authEpoch ~= currentEpoch then return 'CREDENTIAL_REVOKED' end
  if user.kind == 'google' then
    if user.issuedAt <= cutoff(user.googleId) then return 'CREDENTIAL_REVOKED' end
  else
    local data = record(user.sessionId)
    if not data or data.googleId ~= user.googleId or data.credentialHash ~= user.credentialHash
      or data.authEpoch ~= currentEpoch or data.createdAt ~= user.issuedAt
      or data.expiresAt ~= user.expiresAt
      or redis.call('GET', 'auth:token:' .. user.credentialHash) ~= user.sessionId then
      return 'CREDENTIAL_REVOKED'
    end
  end
  return nil
end

if op == 'verifySession' then
  local id = redis.call('GET', 'auth:token:' .. input.credentialHash)
  if not id then return failure('CREDENTIAL_REVOKED') end
  local data = record(id)
  if not data or data.credentialHash ~= input.credentialHash then return failure('CREDENTIAL_REVOKED') end
  local user = {kind = 'session', googleId = data.googleId, credentialHash = data.credentialHash,
    sessionId = id, issuedAt = data.createdAt, expiresAt = data.expiresAt, authEpoch = data.authEpoch}
  local err = active(user, false)
  if err then return failure(err) end
  touch(data)
  return cjson.encode(data)
end

local user = input.user
local err = active(user, op == 'verifyGoogle')
if err then return failure(err) end
if op == 'verifyGoogle' then return cjson.encode({authEpoch = epoch(user.googleId)}) end
if op == 'active' then
  if user.kind == 'session' then touch(record(user.sessionId)) end
  return cjson.encode({active = true})
end
if op == 'create' then
  if user.kind ~= 'google' then return failure('GOOGLE_REQUIRED') end
  local idx = index(user.googleId)
  if redis.call('ZCARD', idx) > 100 then return failure('AUTH_UNAVAILABLE') end
  redis.call('ZREMRANGEBYSCORE', idx, '-inf', now)
  if redis.call('ZCARD', idx) >= 20 then return failure('SESSION_LIMIT') end
  if redis.call('EXISTS', 'auth:session:' .. input.sessionId) == 1
    or redis.call('EXISTS', 'auth:token:' .. input.credentialHash) == 1 then return failure('AUTH_UNAVAILABLE') end
  local data = {sessionId = input.sessionId, credentialHash = input.credentialHash,
    googleId = user.googleId, email = user.email, name = user.name, picture = user.picture,
    createdAt = now, lastActive = now, expiresAt = now + input.ttl,
    authEpoch = epoch(user.googleId), device = input.device}
  redis.call('SET', 'auth:token:' .. data.credentialHash, data.sessionId, 'PX', input.ttl)
  redis.call('SET', 'auth:session:' .. data.sessionId, cjson.encode(data), 'PX', input.ttl)
  redis.call('ZADD', idx, data.expiresAt, data.sessionId)
  return cjson.encode({sessionId = data.sessionId, expiresAt = data.expiresAt})
end
if op == 'list' then
  local idx = index(user.googleId)
  if redis.call('ZCARD', idx) > 100 then return failure('AUTH_UNAVAILABLE') end
  redis.call('ZREMRANGEBYSCORE', idx, '-inf', now)
  local ids = redis.call('ZRANGE', idx, 0, 99)
  local items = {}
  for _, id in ipairs(ids) do
    local data = record(id)
    if data and data.googleId == user.googleId and data.authEpoch == user.authEpoch
      and data.expiresAt > now
      and redis.call('GET', 'auth:token:' .. data.credentialHash) == id then
      table.insert(items, {sessionId = id, device = data.device, createdAt = data.createdAt,
        lastActive = data.lastActive, expiresAt = data.expiresAt, current = id == user.sessionId})
    else
      redis.call('ZREM', idx, id)
    end
  end
  return cjson.encode({items = items})
end
if op == 'revokeSession' then
  local data = record(input.sessionId)
  if not data or data.googleId ~= user.googleId then return failure('SESSION_FORBIDDEN') end
  remove(data)
  return cjson.encode({removed = 1, sessionId = data.sessionId})
end
if op == 'revokeCredential' then
  if user.kind == 'session' then
    remove(record(user.sessionId))
  else
    redis.call('SET', 'auth:deny:' .. user.credentialHash, '1', 'PX', user.expiresAt - now)
  end
  return cjson.encode({removed = 1})
end
if op == 'revokeAll' then
  local idx = index(user.googleId)
  local ids = redis.call('ZRANGE', idx, 0, 99)
  local records = {}
  for _, id in ipairs(ids) do
    local data = record(id)
    if data and data.googleId == user.googleId then table.insert(records, data) end
  end
  local newCutoff = math.max(now, cutoff(user.googleId))
  local newEpoch = redis.call('HINCRBY', account(user.googleId), 'epoch', 1)
  redis.call('HSET', account(user.googleId), 'cutoff', newCutoff)
  for _, data in ipairs(records) do remove(data) end
  redis.call('DEL', idx)
  return cjson.encode({removed = #records, authEpoch = newEpoch, cutoff = newCutoff})
end
return failure('INVALID_CREDENTIAL')
`;

async function execute(op, input, redis) {
  const store = redis || await readyStore();
  const raw = await bounded(() => store.eval(AUTH_SCRIPT, 0, op, JSON.stringify(input)));
  let result;
  try {
    result = JSON.parse(raw);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
  } catch {
    throw new AuthError('AUTH_UNAVAILABLE');
  }
  if (result.error) {
    throw new AuthError(result.error, ['SESSION_FORBIDDEN', 'SESSION_LIMIT'].includes(result.error) ? 403 : 401);
  }
  const valid = {
    verifySession: () => result.credentialHash === input.credentialHash,
    verifyGoogle: () => Number.isSafeInteger(result.authEpoch) && result.authEpoch >= 0,
    active: () => result.active === true,
    create: () => result.sessionId === input.sessionId && Number.isSafeInteger(result.expiresAt) && result.expiresAt > Date.now(),
    list: () => result.items && typeof result.items === 'object',
    revokeSession: () => result.removed === 1 && result.sessionId === input.sessionId,
    revokeCredential: () => result.removed === 1,
    revokeAll: () => Number.isSafeInteger(result.removed) && result.removed >= 0 && result.removed <= 100 &&
      Number.isSafeInteger(result.authEpoch) && result.authEpoch > input.user.authEpoch &&
      Number.isSafeInteger(result.cutoff) && result.cutoff > 0,
  }[op];
  if (!valid || !valid()) throw new AuthError('AUTH_UNAVAILABLE');
  return result;
}

function assertIdentity(user) {
  if (!user || typeof user.googleId !== 'string' || !SUBJECT.test(user.googleId) || user.id !== user.googleId ||
      typeof user.credentialHash !== 'string' || !DIGEST.test(user.credentialHash) ||
      !['google', 'session'].includes(user.kind) ||
      (user.kind === 'session' ? typeof user.sessionId !== 'string' || !PUBLIC_ID.test(user.sessionId) : user.sessionId !== null) ||
      !Number.isSafeInteger(user.authEpoch) || user.authEpoch < 0 ||
      !Number.isSafeInteger(user.issuedAt) || user.issuedAt <= 0 ||
      !Number.isSafeInteger(user.expiresAt) || user.expiresAt <= user.issuedAt) {
    throw new AuthError('INVALID_CREDENTIAL');
  }
  if (user.expiresAt <= Date.now()) throw new AuthError('CREDENTIAL_EXPIRED');
  if (user.issuedAt > Date.now()) throw new AuthError('INVALID_CREDENTIAL');
}

const profileString = (value, max) => typeof value === 'string' ? value.slice(0, max) : null;
function identity(data, kind, credentialHash) {
  return {
    id: data.googleId,
    googleId: data.googleId,
    kind,
    credentialHash,
    sessionId: kind === 'session' ? data.sessionId : null,
    issuedAt: kind === 'session' ? data.createdAt : data.issuedAt,
    expiresAt: data.expiresAt,
    authEpoch: data.authEpoch,
    email: profileString(data.email, 320),
    name: profileString(data.name, 256),
    picture: profileString(data.picture, 2048),
  };
}

let googleClient;
let googleClientId;
export async function verifyCredential(token) {
  credentialString(token);
  if (!SESSION_TOKEN.test(token) && !GOOGLE_TOKEN.test(token)) throw new AuthError('INVALID_CREDENTIAL');
  const redis = await readyStore();
  const credentialHash = createHash('sha256').update(token).digest('hex');
  if (SESSION_TOKEN.test(token)) {
    const data = await execute('verifySession', { credentialHash }, redis);
    const user = identity(data, 'session', credentialHash);
    assertIdentity(user);
    return user;
  }
  const audience = process.env.GOOGLE_CLIENT_ID;
  if (!audience) throw new AuthError('AUTH_UNAVAILABLE');
  let payload;
  await bounded(async () => {
    if (!googleClient || googleClientId !== audience) {
      googleClient = new OAuth2Client({
        clientId: audience,
        transporterOptions: {
          timeout: DEADLINE_MS,
          retryConfig: { retry: 0, noResponseRetries: 0, totalTimeout: DEADLINE_MS },
        },
      });
      googleClientId = audience;
    }
    const ticket = await googleClient.verifyIdToken({ idToken: token, audience });
    payload = ticket.getPayload();
  });
  if (!payload || typeof payload.sub !== 'string' || !SUBJECT.test(payload.sub) ||
      !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp)) {
    throw new AuthError('INVALID_CREDENTIAL');
  }
  const user = identity({ ...payload, googleId: payload.sub, issuedAt: payload.iat * 1000,
    expiresAt: payload.exp * 1000, authEpoch: 0 }, 'google', credentialHash);
  assertIdentity(user);
  const result = await execute('verifyGoogle', { user }, redis);
  user.authEpoch = result.authEpoch;
  assertIdentity(user);
  return user;
}

export async function assertCredentialActive(user) {
  assertIdentity(user);
  await execute('active', { user });
  return user;
}

export async function createSession(googleIdentity, device = 'Unknown device') {
  assertIdentity(googleIdentity);
  if (googleIdentity.kind !== 'google') throw new AuthError('GOOGLE_REQUIRED');
  const token = randomBytes(32).toString('base64url');
  const sessionId = randomUUID();
  const credentialHash = createHash('sha256').update(token).digest('hex');
  const result = await execute('create', {
    user: googleIdentity, credentialHash, sessionId, ttl: SESSION_TTL_MS,
    device: typeof device === 'string' ? device.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 256) : 'Unknown device',
  });
  return { token, sessionId, expiresAt: result.expiresAt };
}

export async function listUserSessions(user) {
  assertIdentity(user);
  const { items } = await execute('list', { user });
  // Redis cjson encodes an empty Lua array as {}. Always return an array to callers.
  if (!Array.isArray(items)) {
    if (items && typeof items === 'object' && Object.keys(items).length === 0) return [];
    throw new AuthError('AUTH_UNAVAILABLE');
  }
  if (items.length > 100 || items.some((item) => !item || typeof item.sessionId !== 'string' ||
      !PUBLIC_ID.test(item.sessionId) || typeof item.device !== 'string' || item.device.length > 256 ||
      !Number.isSafeInteger(item.createdAt) || item.createdAt <= 0 ||
      !Number.isSafeInteger(item.lastActive) || item.lastActive < item.createdAt ||
      !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= item.lastActive || typeof item.current !== 'boolean')) {
    throw new AuthError('AUTH_UNAVAILABLE');
  }
  return items.map((item) => ({
    sessionId: item.sessionId, device: item.device, createdAt: item.createdAt,
    lastActive: item.lastActive, expiresAt: item.expiresAt, current: item.current,
  }));
}

export async function revokeSessionById(user, publicSessionId) {
  assertIdentity(user);
  if (typeof publicSessionId !== 'string' || !PUBLIC_ID.test(publicSessionId)) {
    throw new AuthError('SESSION_FORBIDDEN', 403);
  }
  return execute('revokeSession', { user, sessionId: publicSessionId });
}

export async function revokeCredential(user) {
  assertIdentity(user);
  const result = await execute('revokeCredential', { user });
  return { ...result, sessionId: user.sessionId, credentialHash: user.credentialHash };
}

export async function revokeAllSessions(user) {
  assertIdentity(user);
  return execute('revokeAll', { user });
}

export function sessionCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' };
}

export async function requireGoogleAuth(req, res, next) {
  try {
    req.user = await verifyCredential(extractCredential(req.headers));
    return next();
  } catch (error) {
    const safe = error instanceof AuthError ? error : new AuthError('AUTH_UNAVAILABLE');
    logger.warn('Authentication rejected', { code: safe.code });
    return res.status(safe.status).json({ message: safe.message, code: safe.code });
  }
}
