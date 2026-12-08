import { RedisPubSubDouble as RedisDouble } from './redis-pubsub.double.js';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Server } from 'socket.io';
import { initializeRealtime, realtimeReady, broadcastRoom, disconnectRoom, endTripRoom, drainRealtime, beginTripOperation, leaveRoom } from '../services/realtime.js';

vi.mock('../utils/logger.js', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
const servers = [];

async function node(bus = new Set(), configure = () => {}) {
  const io = new Server();
  servers.push(io);
  const publisher = new RedisDouble(bus);
  const subscriber = new RedisDouble(bus);
  configure(publisher, subscriber);
  await initializeRealtime(io, publisher, subscriber);
  return { io, publisher, subscriber };
}

function member(io, id, room) {
  const socket = {
    id, rooms: new Set([id, room]), client: { writeToEngine: vi.fn() },
    notifyOutgoingListeners: vi.fn(),
    leave: vi.fn((target) => { socket.rooms.delete(target); io.sockets.adapter.del(id, target); }),
    disconnect: vi.fn(() => { io.sockets.adapter.delAll(id); io.sockets.sockets.delete(id); }),
  };
  io.sockets.sockets.set(id, socket);
  io.sockets.adapter.addAll(id, socket.rooms);
  return socket;
}

afterEach(async () => {
  for (const io of servers.splice(0)) {
    io.sockets.sockets.clear();
    io.sockets.adapter.close();
    await drainRealtime(io).catch(() => {});
  }
});

describe('managed Redis adapter boundaries', () => {
  test('waits for subscription acknowledgements before reporting ready', async () => {
    let release;
    const setup = node(new Set(), (_pub, sub) => {
      sub.psubscribe = () => new Promise((resolve) => { release = resolve; });
    });
    expect(realtimeReady(servers.at(-1))).toBe(false);
    release(1);
    const { io } = await setup;
    expect(realtimeReady(io)).toBe(true);
  });

  test('rejected subscribe promises fail startup without unhandled rejections', async () => {
    await expect(node(new Set(), (_pub, sub) => { sub.rejectSubscribe = true; })).rejects.toMatchObject({ code: 'REALTIME_UNAVAILABLE' });
    expect(realtimeReady(servers.at(-1))).toBe(false);
  });

  test('failed publish rejects caller and disconnects local clients', async () => {
    const { io, publisher } = await node();
    const socket = member(io, 'local', 'trip');
    publisher.rejectPublish = true;
    await expect(broadcastRoom(io, 'trip', 'receive-location', { locationVersion: 1 })).rejects.toMatchObject({ code: 'REALTIME_UNAVAILABLE' });
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(realtimeReady(io)).toBe(false);
  });

  test('subscriber failure closes existing clients and suspends admission until recovery', async () => {
    vi.useFakeTimers();
    try {
      const { io, subscriber } = await node();
      const socket = member(io, 'local', 'trip');
      subscriber.status = 'end';
      subscriber.emit('close');
      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(realtimeReady(io)).toBe(false);
      subscriber.status = 'ready';
      expect(realtimeReady(io)).toBe(false);
      await vi.advanceTimersByTimeAsync(2500);
      expect(realtimeReady(io)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  test('recovers admission after a transient heartbeat failure', async () => {
    vi.useFakeTimers();
    try {
      const { io, subscriber } = await node();
      const socket = member(io, 'local', 'trip');
      const healthyPing = subscriber.ping.bind(subscriber);
      subscriber.ping = () => new Promise(() => {});
      await vi.advanceTimersByTimeAsync(4200);
      expect(realtimeReady(io)).toBe(false);
      expect(socket.disconnect).toHaveBeenCalledWith(true);
      subscriber.ping = () => healthyPing();
      await vi.advanceTimersByTimeAsync(4200);
      expect(realtimeReady(io)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  test('detects a silent subscriber partition even while its status remains ready', async () => {
    vi.useFakeTimers();
    try {
      const { io, subscriber } = await node();
      const socket = member(io, 'local', 'trip');
      subscriber.ping = () => new Promise(() => {});
      await vi.advanceTimersByTimeAsync(4000);
      expect(subscriber.status).toBe('ready');
      expect(realtimeReady(io)).toBe(false);
      expect(socket.disconnect).toHaveBeenCalledWith(true);
    } finally { vi.useRealTimers(); }
  });

  test('successful heartbeats retain readiness beyond the initial proof window', async () => {
    vi.useFakeTimers();
    try {
      const { io } = await node();
      await vi.advanceTimersByTimeAsync(8000);
      expect(realtimeReady(io)).toBe(true);
      await drainRealtime(io);
      expect(realtimeReady(io)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test('disconnects local members even when cluster propagation is unavailable', async () => {
    const { io, publisher } = await node();
    const socket = member(io, 'local', 'auth:session:one');
    publisher.status = 'end';
    await expect(disconnectRoom(io, 'auth:session:one')).rejects.toMatchObject({ code: 'REALTIME_UNAVAILABLE' });
    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });

  test('acknowledges revocation only after both adapter nodes evict the target', async () => {
    const bus = new Set();
    const first = await node(bus);
    const second = await node(bus);
    const local = member(first.io, 'local', 'auth:session:one');
    const remote = member(second.io, 'remote', 'auth:session:one');
    const other = member(second.io, 'other', 'auth:session:two');
    await disconnectRoom(first.io, 'auth:session:one');
    expect(local.disconnect).toHaveBeenCalledWith(true);
    expect(remote.disconnect).toHaveBeenCalledWith(true);
    expect(other.disconnect).not.toHaveBeenCalled();
  });

  test('eviction invalidates in-flight trip operations across all nodes without requiring room membership', async () => {
    const bus = new Set();
    const first = await node(bus);
    const second = await node(bus);
    const local = beginTripOperation(first.io, 'trip');
    const remote = beginTripOperation(second.io, 'trip');
    const unrelated = beginTripOperation(second.io, 'other-trip');
    await leaveRoom(first.io, 'membership:departed', 'trip');
    expect(() => local.assertCurrent()).toThrow('Trip authorization changed');
    expect(() => remote.assertCurrent()).toThrow('Trip authorization changed');
    expect(() => unrelated.assertCurrent()).not.toThrow();
    for (const guard of [local, remote, unrelated]) guard.close();
    const fresh = beginTripOperation(second.io, 'trip');
    expect(() => fresh.assertCurrent()).not.toThrow();
    fresh.close();
    fresh.close();
    expect(() => fresh.assertCurrent()).toThrow('Trip authorization changed');
  });

  test('session revocation invalidates pending admissions before identity rooms exist', async () => {
    const { io } = await node();
    const guard = beginTripOperation(io, 'trip');
    await disconnectRoom(io, 'auth:session:one');
    expect(() => guard.assertCurrent()).toThrow('Trip authorization changed');
    guard.close();
  });

  test('delivers trip ended before room eviction on every node', async () => {
    const bus = new Set();
    const first = await node(bus);
    const second = await node(bus);
    const local = member(first.io, 'local', 'trip');
    const remote = member(second.io, 'remote', 'trip');
    await endTripRoom(first.io, 'trip', { status: 'completed' });
    for (const socket of [local, remote]) {
      expect(socket.client.writeToEngine).toHaveBeenCalledOnce();
      expect(socket.leave).toHaveBeenCalledWith('trip');
      expect(socket.client.writeToEngine.mock.invocationCallOrder[0]).toBeLessThan(socket.leave.mock.invocationCallOrder[0]);
    }
  });

  test('invalid incoming adapter packets are contained and fail closed', async () => {
    const { io, subscriber } = await node();
    expect(() => subscriber.emit('pmessageBuffer', Buffer.from('convoy-socket#/#*'), Buffer.from('convoy-socket#/#'), Buffer.from('bad packet'))).not.toThrow();
    expect(realtimeReady(io)).toBe(false);
  });

  test('unsubscribe rejections during close are handled', async () => {
    const { io, subscriber } = await node();
    subscriber.rejectUnsubscribe = true;
    io.sockets.adapter.close();
    await expect(drainRealtime(io)).rejects.toMatchObject({ code: 'REALTIME_UNAVAILABLE' });
    expect(realtimeReady(io)).toBe(false);
  });
});
