import Redis from 'ioredis';

let client = null;

// Optional configuration is useful for non-auth cache callers. Authentication
// explicitly rejects null and waits for bounded readiness before issuing commands.
export function getRedisClient() {
  if (client) return client;
  const redisUrl = process.env.REDIS_URL || process.env.REDIS_CONNECTION_STRING;
  if (!redisUrl) return null;

  client = new Redis(redisUrl, {
    // The OS resolver advertises a NAT64 address first and that path stalls
    // intermittently; the IPv4 records are stable.
    family: 4,
    lazyConnect: true,
    enableOfflineQueue: false,
    enableReadyCheck: true,
    connectTimeout: 2000,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    reconnectOnError: () => false,
    autoResendUnfulfilledCommands: false,
  });
  // Never print driver errors: they can include credentials, URLs or commands.
  client.on('error', () => {
    console.warn('Redis connection unavailable');
  });
  return client;
}
