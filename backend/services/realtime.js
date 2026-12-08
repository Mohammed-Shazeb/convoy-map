import { createAdapter } from '@socket.io/redis-adapter';
import { logger } from '../utils/logger.js';

const states = new WeakMap();
const ACTION_EVENT = 'convoy:security-action';
const DEADLINE_MS = 3500;

function unavailable() {
  return Object.assign(new Error('Realtime service unavailable'), { code: 'REALTIME_UNAVAILABLE', status: 503 });
}

function bounded(promise, timeoutMS = DEADLINE_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => { timer = setTimeout(() => reject(unavailable()), timeoutMS); }),
  ]).finally(() => clearTimeout(timer));
}

export function realtimeReady(io) {
  const state = states.get(io);
  return Boolean(state?.ready && !state.failed && !state.closed && Date.now() - state.lastProof <= 5000 &&
    state.publisher.status === 'ready' && state.subscriber.status === 'ready');
}

export function assertRealtimeReady(io) {
  if (!realtimeReady(io)) throw unavailable();
}

function failClosed(io, state) {
  if (state.failed) return;
  state.failed = true;
  state.ready = false;
  if (state.closed) return;
  logger.error('Realtime transport unavailable', { code: 'REALTIME_UNAVAILABLE' });
  try { io.local.disconnectSockets(true); }
  catch { logger.error('Local socket eviction failed', { code: 'LOCAL_EVICTION_FAILED' }); }
}

function managedClient(client, io, state) {
  const listeners = new Map();
  const commands = new Set(['publish', 'subscribe', 'psubscribe', 'unsubscribe', 'punsubscribe', 'send_command']);
  return new Proxy(client, {
    get(target, name) {
      if (commands.has(name)) {
        return (...args) => {
          // The adapter discards command promises, so rejection ownership stays here.
          let command;
          try { command = target[name](...args); }
          catch { command = Promise.reject(unavailable()); }
          const handled = Promise.resolve(command).then(
            (value) => { state.pending.delete(handled); return value; },
            () => { state.pending.delete(handled); failClosed(io, state); return undefined; },
          );
          state.pending.add(handled);
          return handled;
        };
      }
      if (name === 'on' || name === 'off') {
        return (event, listener) => {
          if (event !== 'messageBuffer' && event !== 'pmessageBuffer') return target[name](event, listener);
          if (name === 'off') {
            const wrapped = listeners.get(listener);
            listeners.delete(listener);
            return target.off(event, wrapped || listener);
          }
          const wrapped = (...args) => {
            try { Promise.resolve(listener(...args)).catch(() => failClosed(io, state)); }
            catch { failClosed(io, state); }
          };
          listeners.set(listener, wrapped);
          return target.on(event, wrapped);
        };
      }
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' && name !== 'constructor' ? value.bind(target) : value;
    },
  });
}

async function drain(io, state, initializing = false) {
  await bounded((async () => {
    while (state.pending.size) await Promise.all([...state.pending]);
  })());
  if (state.failed || (!initializing && !realtimeReady(io))) throw unavailable();
}

export function beginTripOperation(io, tripId) {
  if (!io) return { assertCurrent() {}, close() {} };
  assertRealtimeReady(io);
  const state = states.get(io);
  const key = String(tripId);
  let operation = state.operations.get(key);
  if (!operation) {
    operation = { generation: 0, references: 0 };
    state.operations.set(key, operation);
  }
  operation.references += 1;
  const generation = operation.generation;
  let closed = false;
  return {
    assertCurrent() {
      assertRealtimeReady(io);
      if (closed || operation.generation !== generation) {
        throw Object.assign(new Error('Trip authorization changed'), { code: 'MEMBERSHIP_CHANGED', status: 403 });
      }
    },
    close() {
      if (closed) return;
      closed = true;
      operation.references -= 1;
      if (operation.references === 0) state.operations.delete(key);
    },
  };
}

function applyLocal(io, action) {
  const state = states.get(io);
  // Revocation invalidates in-flight admissions even when they have not joined any room yet.
  if (action.type === 'disconnect') {
    for (const operation of state?.operations.values() || []) operation.generation += 1;
  } else {
    const operation = state?.operations.get(action.type === 'leave' ? action.target : action.room);
    if (operation) operation.generation += 1;
  }
  const room = io.local.in(action.room);
  if (action.type === 'disconnect') room.disconnectSockets(true);
  else if (action.type === 'leave') room.socketsLeave(action.target);
  else if (action.type === 'end') {
    try { room.emit('trip-ended', action.payload); }
    finally { room.socketsLeave(action.room); }
  } else throw unavailable();
}

function scheduleHeartbeat(io, state) {
  if (state.closed) return;
  clearTimeout(state.heartbeat);
  state.heartbeat = setTimeout(() => { void runHeartbeat(io, state); }, 2000);
  state.heartbeat.unref?.();
}

async function runHeartbeat(io, state) {
  state.heartbeat = null;
  if (state.closed) return;
  let healthy = false;
  try {
    await bounded(Promise.all([state.publisher.ping(), state.subscriber.ping()]), 2000);
    healthy = state.publisher.status === 'ready' && state.subscriber.status === 'ready';
  } catch {
    healthy = false;
  }
  if (state.closed) return;
  if (healthy) {
    if (state.failed) {
      state.failed = false;
      logger.warn('Realtime transport restored', { code: 'REALTIME_RESTORED' });
    }
    state.ready = true;
    state.lastProof = Date.now();
  } else {
    failClosed(io, state);
  }
  scheduleHeartbeat(io, state);
}

export async function initializeRealtime(io, publisher, subscriber) {
  if (states.has(io)) throw unavailable();
  const state = { ready: false, failed: false, closed: false, lastProof: 0, pending: new Set(), operations: new Map(), publisher, subscriber };
  states.set(io, state);
  for (const client of [publisher, subscriber]) {
    client.on('error', () => failClosed(io, state));
    client.on('close', () => failClosed(io, state));
    client.on('end', () => failClosed(io, state));
  }
  io.on(ACTION_EVENT, (action, acknowledge) => {
    try {
      assertRealtimeReady(io);
      applyLocal(io, action);
      acknowledge({ ok: true });
    } catch {
      failClosed(io, state);
      try { acknowledge({ ok: false }); } catch { /* The originating node will time out. */ }
    }
  });
  try {
    io.adapter(createAdapter(managedClient(publisher, io, state), managedClient(subscriber, io, state), {
      key: 'convoy-socket', requestsTimeout: 3000,
    }));
    await drain(io, state, true);
    if (publisher.status !== 'ready' || subscriber.status !== 'ready') throw unavailable();
    state.lastProof = Date.now();
    state.ready = true;
    scheduleHeartbeat(io, state);
  } catch {
    failClosed(io, state);
    throw unavailable();
  }
}

export async function drainRealtime(io) {
  const state = states.get(io);
  if (!state) return;
  state.closed = true;
  state.ready = false;
  clearTimeout(state.heartbeat);
  await drain(io, state, true);
}

async function securityAction(io, action) {
  if (!io) return;
  const state = states.get(io);
  try {
    // Local revocation must not depend on a Redis pub/sub round trip.
    applyLocal(io, action);
    assertRealtimeReady(io);
    const responses = await bounded(io.serverSideEmitWithAck(ACTION_EVENT, action));
    if (responses.some((response) => response?.ok !== true)) throw unavailable();
    await drain(io, state);
  } catch {
    if (state) failClosed(io, state);
    throw unavailable();
  }
}

export function disconnectRoom(io, room) {
  return securityAction(io, { type: 'disconnect', room: String(room) });
}

export function leaveRoom(io, room, target) {
  return securityAction(io, { type: 'leave', room: String(room), target: String(target) });
}

export function endTripRoom(io, tripId, payload) {
  return securityAction(io, { type: 'end', room: String(tripId), payload });
}

export async function broadcastRoom(io, room, event, payload) {
  if (!io) return;
  const state = states.get(io);
  try {
    assertRealtimeReady(io);
    io.to(String(room)).emit(event, payload);
    await drain(io, state);
  } catch {
    if (state) failClosed(io, state);
    throw unavailable();
  }
}
