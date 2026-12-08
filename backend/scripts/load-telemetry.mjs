// Run only against a disposable test trip. No authentication bypass or fake IDs.
import fs from 'node:fs/promises';
import { io } from 'socket.io-client';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const target = args.get('--url');
const configPath = args.get('--config');
const seconds = Number(args.get('--seconds') || 60);
if (!target || !configPath || !/^https?:\/\//.test(target) || !Number.isFinite(seconds) || seconds < 2 || seconds > 3600) {
  throw new Error('Usage: node scripts/load-telemetry.mjs --url http://localhost:9080 --config users.local.json --seconds 60');
}
const users = JSON.parse(await fs.readFile(configPath, 'utf8'));
if (!Array.isArray(users) || !users.length || users.length > 100 || new Set(users.map(u => u.sessionToken)).size !== users.length ||
    users.some(u => !/^[a-f\d]{24}$/i.test(u.tripId) || !/^[A-Za-z0-9_-]{43}$/.test(u.sessionToken) ||
      !Number.isFinite(u.lat) || Math.abs(u.lat) > 90 || !Number.isFinite(u.lng) || Math.abs(u.lng) > 180)) {
  throw new Error('Use 1–100 distinct real session tokens, valid trip IDs and numeric lat/lng values.');
}
const clients = [];
const latency = [];
let failed = 0;
let received = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  for (const user of users) {
    const socket = io(target, { autoConnect: false, transports: ['websocket'], auth: { token: user.sessionToken }, reconnection: false, timeout: 10000 });
    clients.push({ socket, user });
    socket.on('receive-location', () => { received++; });
    await new Promise((resolve, reject) => {
      const ready = () => { socket.off('connect_error', error); resolve(); };
      const error = () => { socket.off('connect', ready); reject(new Error('A test session could not connect. Check its validity and server readiness.')); };
      socket.once('connect', ready); socket.once('connect_error', error); socket.connect();
    });
    const joined = await socket.timeout(5000).emitWithAck('join-trip-room', user.tripId);
    if (!joined?.ok) throw new Error('A test user cannot join the requested trip. Use active trip memberships.');
  }
  const until = Date.now() + seconds * 1000;
  await Promise.all(clients.map(async ({ socket, user }) => {
    while (Date.now() < until) {
      const start = performance.now();
      try {
        const result = await socket.timeout(16000).emitWithAck('send-location', {
          tripId: user.tripId, lat: user.lat, lng: user.lng, speed: 0, heading: 0, observedAt: Date.now(),
        });
        if (!result?.ok) failed++;
        else latency.push(performance.now() - start);
      } catch { failed++; }
      await sleep(Math.max(0, 2000 - (performance.now() - start)));
    }
  }));
  latency.sort((a, b) => a - b);
  const percentile = p => latency.length ? Math.round(latency[Math.ceil(p * latency.length) - 1]) : null;
  console.log(JSON.stringify({ clients: clients.length, acknowledged: latency.length, failed, receivedEvents: received, acknowledgementMs: { p50: percentile(.5), p95: percentile(.95), max: latency.length ? Math.round(latency.at(-1)) : null } }, null, 2));
  if (failed || !latency.length || !received) process.exitCode = 1;
} finally {
  for (const { socket } of clients) socket.disconnect();
}
