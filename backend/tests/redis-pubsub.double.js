import { EventEmitter } from 'node:events';

export class RedisPubSubDouble extends EventEmitter {
  constructor(bus) {
    super();
    this.bus = bus;
    this.status = 'ready';
    this.channels = new Set();
    this.patterns = new Set();
    this.rejectPublish = false;
    this.rejectSubscribe = false;
    this.rejectUnsubscribe = false;
    bus.add(this);
  }
  async ping() { return 'PONG'; }
  async subscribe(channels) {
    if (this.rejectSubscribe) throw new Error('secret connection string');
    for (const channel of channels) this.channels.add(channel);
    return this.channels.size;
  }
  async psubscribe(pattern) {
    if (this.rejectSubscribe) throw new Error('secret connection string');
    this.patterns.add(pattern);
    return this.patterns.size;
  }
  async unsubscribe(channels) {
    if (this.rejectUnsubscribe) throw new Error('secret connection string');
    for (const channel of channels) this.channels.delete(channel);
    return this.channels.size;
  }
  async punsubscribe(pattern) {
    if (this.rejectUnsubscribe) throw new Error('secret connection string');
    this.patterns.delete(pattern);
    return this.patterns.size;
  }
  async publish(channel, value) {
    if (this.rejectPublish) throw new Error('secret connection string');
    for (const client of this.bus) {
      if (client.status !== 'ready') continue;
      if (client.channels.has(channel)) queueMicrotask(() => client.emit('messageBuffer', Buffer.from(channel), Buffer.from(value)));
      for (const pattern of client.patterns) {
        if (channel.startsWith(pattern.slice(0, -1))) queueMicrotask(() => client.emit('pmessageBuffer', Buffer.from(pattern), Buffer.from(channel), Buffer.from(value)));
      }
    }
    return 1;
  }
  send_command(_name, args, callback) {
    const channel = args[1];
    const count = [...this.bus].filter((client) => client.status === 'ready' && client.channels.has(channel)).length;
    callback(null, [channel, count]);
    return Promise.resolve([channel, count]);
  }
}
