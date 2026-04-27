import Redis from 'ioredis';

let client = null;
let connectAttempted = false;

export function getRedisClient() {
  if (client) return client;

  const redisUrl = process.env.REDIS_URL || process.env.REDIS_CONNECTION_STRING || null;
  if (!redisUrl) return null;

  client = new Redis(redisUrl, { lazyConnect: true });

  if (!connectAttempted) {
    connectAttempted = true;
    client.connect().catch((err) => {
      console.warn('Redis connection failed, continuing without cache:', err.message);
    });
  }

  client.on('error', (err) => {
    console.warn('Redis error:', err.message);
  });

  return client;
}
