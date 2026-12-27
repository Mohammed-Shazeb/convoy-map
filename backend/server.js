import 'dotenv/config';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from 'socket.io';
import { initializeRealtime, assertRealtimeReady, realtimeReady, drainRealtime, beginTripOperation } from './services/realtime.js';
import cors from 'cors';
import mongoose from 'mongoose';
import connectDB from './config/db.js';
import mapRoutes from './routes/map.routes.js';
import userRoutes from './routes/user.routes.js';
import tripRoutes from './routes/trip.routes.js';
import authRoutes from './routes/auth.routes.js';
import sessionRoutes from './routes/session.routes.js';
import { requestLogger, logger } from './utils/logger.js';
import { ingestLocation, shutdownLocationQueue } from './controllers/location.controller.js';
import { generalApiLimiter } from './middleware/rateLimit.middleware.js';
import { errorHandler } from './middleware/error.middleware.js';
import { verifyCredential, extractCredential, assertCredentialActive } from './middleware/auth.middleware.js';
import { validateTripId, validateTelemetry, ValidationError } from './utils/validation.js';
import { getRedisClient } from './utils/redisClient.js';
import User from './models/user.model.js';
import Trip from './models/trip.model.js';
import { configureDns } from './utils/dns.js';

const allowedOrigins = new Set([
  ...(process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:9080']),
  process.env.FRONTEND_URL,
  ...(process.env.FRONTEND_URL === 'https://convoymap-live-3297.vercel.app'
    ? ['https://convoymap-live.vercel.app'] : []),
].filter(Boolean));

function operationError(code, status = 403) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function errorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z_]{1,50}$/.test(error.code) ? error.code : 'OPERATION_FAILED';
}

const tickets = new Map();
export function registerSocketHandlers(io) {
  io.use(async (socket, next) => {
    try {
      assertRealtimeReady(io);
      const ticket = socket.handshake.auth?.ticket;
      if (ticket) {
        const grant = tickets.get(ticket);
        tickets.delete(ticket);
        if (!grant || grant.expires <= Date.now() || socket.handshake.headers.origin !== grant.origin) {
          throw operationError('UNAUTHORIZED');
        }
        await assertCredentialActive(grant.user);
        socket.data.user = grant.user;
      } else {
        const token = extractCredential(socket.handshake.headers, socket.handshake.auth?.token);
        socket.data.user = await verifyCredential(token);
      }
      assertRealtimeReady(io);
      next();
    } catch (cause) {
      const unavailable = cause?.code === 'REALTIME_UNAVAILABLE' || cause?.code === 'AUTH_UNAVAILABLE' ||
        socket.handshake.auth?.retry === true;
      const code = unavailable ? 'REALTIME_UNAVAILABLE' : 'UNAUTHORIZED';
      logger.warn('Socket handshake rejected', { code });
      const error = new Error(unavailable ? 'Service temporarily unavailable' : 'Unauthorized');
      error.data = { code };
      next(error);
    }
  });

  io.on('connection', (socket) => {
    let guardTimer;
    let closed = false;
    let pendingOperations = 0;
    let packetWindow = Date.now();
    let packetCount = 0;
    let motionCount = 0;
    const user = socket.data.user;
    const identityRooms = [`auth:user:${user.googleId}`, `auth:credential:${user.credentialHash}`];
    if (user.sessionId) identityRooms.push(`auth:session:${user.sessionId}`);
    const registration = Promise.resolve().then(() => socket.join(identityRooms));
    registration.catch(() => { socket.disconnect(true); });

    const checkSession = async () => {
      if (closed) return;
      try {
        assertRealtimeReady(io);
        await assertCredentialActive(user);
        if (closed) return;
        const remaining = user.expiresAt - Date.now();
        if (remaining <= 0) { socket.disconnect(true); return; }
        guardTimer = setTimeout(() => { void checkSession(); }, Math.min(5000, remaining));
        guardTimer.unref?.();
      } catch {
        logger.warn('Socket credential expired or unavailable', { code: 'UNAUTHORIZED', socketId: socket.id });
        socket.disconnect(true);
      }
    };
    void checkSession();

    socket.use((packet, next) => {
      const now = Date.now();
      if (now - packetWindow >= 10000) { packetWindow = now; packetCount = 0; motionCount = 0; }
      // A normal trip can send 22 motion samples plus 10 durable updates per window.
      const count = packet[0] === 'motion-sample' ? ++motionCount : ++packetCount;
      if (count > 30) {
        const ack = packet.at(-1);
        if (typeof ack === 'function') {
          try { ack({ ok: false, error: 'RATE_LIMITED' }); } catch { socket.disconnect(true); }
        }
        next(operationError('RATE_LIMITED', 429));
        socket.disconnect(true);
        return;
      }
      next();
    });

    function listen(event, operation) {
      socket.on(event, (data, ack) => {
        const respond = (payload) => {
          try {
            if (typeof ack === 'function') ack(payload);
            else if (!payload.ok && socket.connected) socket.emit('operation-error', { event, ...payload });
          } catch { socket.disconnect(true); }
        };
        if (pendingOperations >= 2) { respond({ ok: false, error: 'BUSY' }); return; }
        pendingOperations += 1;
        void (async () => {
          try {
            await registration;
            assertRealtimeReady(io);
            // Motion checks the credential alongside the membership lookup.
            if (event !== 'motion-sample') await assertCredentialActive(user);
            if (closed) return;
            const result = await operation(data);
            assertRealtimeReady(io);
            respond({ ok: true, ...result });
          } catch (error) {
            logger.warn('Socket operation rejected', { event, code: errorCode(error), socketId: socket.id });
            respond({ ok: false, error: errorCode(error) });
            if (error.status === 401 || error.code === 'REALTIME_UNAVAILABLE') socket.disconnect(true);
          } finally { pendingOperations -= 1; }
        })().catch(() => {
          logger.error('Socket async boundary failed', { code: 'SOCKET_HANDLER_FAILED', socketId: socket.id });
          socket.disconnect(true);
        });
      });
    }

    const joinTrip = async (requestedTripId) => {
      assertRealtimeReady(io);
      const tripId = validateTripId(requestedTripId);
      if (!socket.rooms.has(tripId) && socket.rooms.size >= 20) throw operationError('ROOM_LIMIT', 429);
      const guard = beginTripOperation(io, tripId);
      let member;
      try {
        member = await User.findOne({ tripId, authSub: user.googleId, telemetryEnabled: true }).maxTimeMS(2000).lean();
        if (!member || !await Trip.exists({ _id: tripId, status: 'active' }).maxTimeMS(2000)) throw operationError('FORBIDDEN');
        await assertCredentialActive(user);
        const stillMember = await User.exists({ _id: member._id, tripId, authSub: user.googleId, membershipEpoch: member.membershipEpoch, telemetryEnabled: true }).maxTimeMS(2000);
        const active = await Trip.exists({ _id: tripId, status: 'active' }).maxTimeMS(2000);
        if (!stillMember || !active || closed) throw operationError('FORBIDDEN');
        guard.assertCurrent();
        await socket.join([tripId, `membership:${member._id}`]);
        guard.assertCurrent();
        return { tripId, userId: String(member._id), membershipEpoch: member.membershipEpoch };
      } catch (error) {
        await socket.leave(tripId);
        if (member) await socket.leave(`membership:${member._id}`);
        throw error;
      } finally {
        guard.close();
      }
    };

    listen('join-trip-room', joinTrip);
    listen('subscribe-lobby', joinTrip);
    // Transient GPS samples only. Durable acknowledgements still require a commit.
    let lastSample = 0;
    listen('motion-sample', async (data) => {
      const tripId = validateTripId(data?.tripId);
      if (!socket.rooms.has(tripId)) throw operationError('ROOM_NOT_JOINED');
      const fix = validateTelemetry(data);
      const now = Date.now();
      // Allow two packets to arrive together after network jitter, while
      // retaining the sustained limit of one sample per 350 ms.
      if (now < lastSample || Math.abs(now - fix.observedAt) > 5000) return {};
      lastSample = Math.max(now - 350, lastSample) + 350;
      const guard = beginTripOperation(io, tripId);
      try {
        const [member, active] = await Promise.all([
          User.findOne({ tripId, authSub: user.googleId, telemetryEnabled: true }).maxTimeMS(1500).lean(),
          Trip.exists({ _id: tripId, status: 'active', hasStarted: true }).maxTimeMS(1500),
          assertCredentialActive(user),
        ]);
        if (!active || !member || !socket.rooms.has('membership:' + member._id)) throw operationError('FORBIDDEN');
        guard.assertCurrent();
        if (!closed && socket.rooms.has(tripId)) socket.to(tripId).emit('motion-sample', {
          userId: String(member._id), membershipEpoch: member.membershipEpoch,
          lat: fix.lat, lng: fix.lng, observedAt: fix.observedAt,
        });
        return {};
      } finally { guard.close(); }
    });
    listen('send-location', async (data) => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ValidationError('Telemetry must be an object');
      const tripId = validateTripId(data.tripId);
      if (!socket.rooms.has(tripId)) throw operationError('ROOM_NOT_JOINED');
      const location = await ingestLocation(user, tripId, data, io);
      return { location };
    });

    socket.on('disconnect', () => {
      closed = true;
      clearTimeout(guardTimer);
      logger.debug('Socket disconnected', { socketId: socket.id });
    });
    socket.on('error', (error) => {
      logger.warn('Socket error', { socketId: socket.id, code: errorCode(error) });
    });
  });
}

export function createApplication() {
  const app = express();
  if (process.env.TRUST_PROXY_HOPS) {
    const hops = Number(process.env.TRUST_PROXY_HOPS);
    if (!Number.isSafeInteger(hops) || hops < 0 || hops > 5) throw new Error('Invalid proxy configuration');
    app.set('trust proxy', hops);
  }
  const httpServer = createServer(app);
  const corsOptions = {
    origin(origin, callback) {
      callback(origin && !allowedOrigins.has(origin) ? new Error('Origin not allowed') : null, true);
    },
    credentials: true,
    methods: ['GET', 'POST'],
  };
  const io = new Server(httpServer, {
    cors: corsOptions,
    maxHttpBufferSize: 8192,
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      const sameOriginPolling = !origin && req.headers['sec-fetch-site'] === 'same-origin' &&
        req.method === 'GET' && req._query?.transport === 'polling';
      callback(null, Boolean(origin && allowedOrigins.has(origin)) || sameOriginPolling ||
        (!origin && /^Bearer\s+\S+$/.test(req.headers.authorization || '')));
    },
  });
  app.set('io', io);
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use(requestLogger);
  app.use(generalApiLimiter);
  app.post('/api/socket-ticket', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const origin = req.headers.origin;
    if (!allowedOrigins.has(origin)) return res.sendStatus(403);
    try {
      const user = await verifyCredential(extractCredential(req.headers));
      if (tickets.size >= 2000) return res.sendStatus(503);
      const ticket = randomBytes(32).toString('base64url');
      tickets.set(ticket, { user, origin, expires: Date.now() + 15000 });
      setTimeout(() => tickets.delete(ticket), 15000).unref();
      return res.json({ ticket });
    } catch { return res.sendStatus(401); }
  });
  app.use('/api/auth', authRoutes);
  app.use('/api', mapRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/trips', tripRoutes);
  app.use('/api/sessions', sessionRoutes);
  app.get('/healthz', (_req, res) => {
    const ready = mongoose.connection.readyState === 1 && getRedisClient()?.status === 'ready' && realtimeReady(io);
    res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'unavailable' });
  });
  if (process.env.SERVE_FRONTEND === 'true') {
    const dist = fileURLToPath(new URL('../frontend/dist/', import.meta.url));
    app.use('/api', (_req, res) => res.sendStatus(404));
    app.use(express.static(dist));
    app.get('/{*path}', (req, res, next) => {
      if (!req.accepts('html') || req.path.includes('.')) return next();
      res.sendFile('index.html', { root: dist });
    });
  }
  app.use(errorHandler);
  registerSocketHandlers(io);
  return { app, io, httpServer };
}

export async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const origin = new URL(process.env.FRONTEND_URL);
    if (origin.protocol !== 'https:' || origin.origin !== process.env.FRONTEND_URL) {
      throw new Error('FRONTEND_URL must be an HTTPS origin in production');
    }
  }
  let stage = 'configuration';
  const { io, httpServer } = createApplication();
  let subscriber;
  let shuttingDown = false;
  let redis;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const deadline = setTimeout(() => { process.exitCode = 1; httpServer.closeAllConnections(); }, 15000);
    deadline.unref();
    try {
      io.local.disconnectSockets(true);
      await shutdownLocationQueue();
      await new Promise((resolve) => io.close(resolve));
      await drainRealtime(io);
    } catch {
      logger.error('Server shutdown failed', { code: 'SHUTDOWN_FAILED' });
      process.exitCode = 1;
    } finally {
      subscriber?.disconnect();
      redis?.disconnect();
      try { await mongoose.disconnect(); }
      catch { process.exitCode = 1; }
      clearTimeout(deadline);
    }
  };
  try {
    configureDns();
    redis = getRedisClient();
    if (!process.env.GOOGLE_CLIENT_ID || !redis || allowedOrigins.size === 0) throw new Error('Missing server configuration');
    if (redis.status !== 'ready') {
      await new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(deadline);
          redis.removeListener('ready', onReady);
          redis.removeListener('error', onError);
        };
        const onReady = () => { cleanup(); resolve(); };
        const onError = () => { cleanup(); reject(new Error('Security store unavailable')); };
        const deadline = setTimeout(onError, 2500);
        redis.once('ready', onReady);
        redis.once('error', onError);
        if (redis.status === 'wait') void redis.connect().catch(onError);
      });
    }
    stage = 'security-store';
    if (await redis.ping() !== 'PONG') throw new Error('Security store unavailable');
    stage = 'database';
    if (!await connectDB()) throw new Error('Database unavailable');
    const topology = await mongoose.connection.db.admin().command({ hello: 1 });
    if (!topology.setName && topology.msg !== 'isdbgrid') throw new Error('MongoDB transactions are required');
    const indexes = await User.collection.indexes();
    if (!indexes.some((index) => index.unique && Object.keys(index.key).length === 2 && index.key.tripId === 1 && index.key.authSub === 1 &&
      JSON.stringify(index.partialFilterExpression) === JSON.stringify({ tripId: { $type: 'objectId' } }) && !index.sparse)) {
      throw new Error('Security index migration required');
    }
    const tripIndexes = await Trip.collection.indexes();
    if (!tripIndexes.some((index) => index.unique && Object.keys(index.key).length === 1 && index.key.tripCode === 1 && !index.partialFilterExpression && !index.sparse)) {
      throw new Error('Trip code index migration required');
    }
    if (await User.exists({ $or: [{ membershipEpoch: { $exists: false } }, { locationVersion: { $exists: false } }, { telemetryEnabled: { $exists: false } }] })) {
      throw new Error('Membership backfill required');
    }
    subscriber = redis.duplicate({ lazyConnect: true });
    subscriber.on('error', () => { logger.warn('Socket subscriber unavailable', { code: 'ADAPTER_UNAVAILABLE' }); });
    await subscriber.connect();
    await initializeRealtime(io, redis, subscriber);
    const port = Number(process.env.PORT || 9080);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid server port');
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, process.env.HOST || '0.0.0.0', () => {
        httpServer.removeListener('error', reject);
        resolve();
      });
    });
    httpServer.on('error', () => {
      logger.error('HTTP server failed', { code: 'SERVER_ERROR' });
      void shutdown();
    });
    process.once('SIGTERM', () => { void shutdown(); });
    process.once('SIGINT', () => { void shutdown(); });
    logger.info('Server listening', { port });
    return { io, httpServer, shutdown };
  } catch {
    await shutdown();
    logger.error('Server startup rejected', { code: 'STARTUP_FAILED', stage });
    process.exitCode = 1;
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startServer().catch(() => {
    logger.error('Server startup failed', { code: 'STARTUP_FAILED' });
    process.exitCode = 1;
  });
}
