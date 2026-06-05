import "dotenv/config";
import express from "express";
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from "cors";
import { OAuth2Client } from 'google-auth-library';
import connectDB from "./config/db.js";
import mapRoutes from "./routes/map.routes.js";
import userRoutes from "./routes/user.routes.js";
import tripRoutes from './routes/trip.routes.js';
import authRoutes from './routes/auth.routes.js';
import sessionRoutes from './routes/session.routes.js';
import { requestLogger, logger } from './utils/logger.js';
import { cleanupUserOnDisconnect } from './controllers/location.controller.js';
import { generalApiLimiter } from './middleware/rateLimit.middleware.js';
import { errorHandler } from './middleware/error.middleware.js';
import User from './models/user.model.js';

const app = express();
app.set('trust proxy', 1);

const httpServer = createServer(app);

// CORS configuration - restrict to specific domains
const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:5173', // Vite dev server
  'http://localhost:9080',
  process.env.FRONTEND_URL || 'http://localhost:3000',
].filter(Boolean);

const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        logger.warn('CORS blocked origin', { origin });
        callback(new Error('Not allowed by CORS'));
      }
    },
    methods: ["GET", "POST"],
    credentials: true,
  }
});

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

io.use(async (socket, next) => {
  try {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.headers?.authorization?.split(' ')[1];

    if (!token) {
      return next(new Error('Unauthorized'));
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: token,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();

    if (!payload?.sub) {
      return next(new Error('Unauthorized'));
    }

    socket.data.googleId = payload.sub;
    return next();
  } catch (error) {
    return next(new Error('Unauthorized'));
  }
});

app.set('io', io);

// CORS middleware
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      logger.warn('CORS blocked origin', { origin });
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
}));

app.use(express.json());
app.use(requestLogger);
app.use(generalApiLimiter);

connectDB();

app.use('/api/auth', authRoutes);
app.use("/api", mapRoutes);
app.use('/api/users', userRoutes);
app.use('/api/trips', tripRoutes);
app.use('/api/sessions', sessionRoutes);

app.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

app.use(errorHandler);

// Socket.io Real-time Logic
io.on('connection', (socket) => {
  logger.info('User connected', { socketId: socket.id });

  // Store user ID when they join trip room
  let currentUserId = null;

  // When a user joins a trip, put them in a dedicated 'room'
  socket.on('join-trip-room', async (tripId) => {
    if (!tripId || !socket.data.googleId) return;

    try {
      const user = await User.findOne({ authSub: socket.data.googleId, tripId });
      if (!user) {
        socket.emit('error', 'Not authorized for this trip');
        return;
      }

      socket.join(String(tripId));
      currentUserId = user._id;
      logger.debug('User joined trip room', { socketId: socket.id, tripId, userId: user._id });
    } catch (error) {
      logger.error('Failed to join trip room', { socketId: socket.id, error: error.message });
    }
  });

  socket.on('subscribe-lobby', async (tripId) => {
    if (!tripId || !socket.data.googleId) return;

    try {
      const user = await User.findOne({ authSub: socket.data.googleId, tripId });
      if (!user) {
        socket.emit('error', 'Not authorized for this trip');
        return;
      }

      socket.join(String(tripId));
      logger.debug('Lobby subscribed', { socketId: socket.id, tripId });
    } catch (error) {
      logger.error('Failed to subscribe lobby', { socketId: socket.id, error: error.message });
    }
  });

  // Listen for location updates from any vehicle
  socket.on('send-location', async (data) => {
    const { tripId, latitude, longitude, speed, heading } = data;

    if (!currentUserId || !tripId) return;

    // Verify user is authorized for this trip
    try {
      const user = await User.findOne({ _id: currentUserId, tripId });
      if (!user) {
        socket.emit('error', 'Not authorized for this trip');
        return;
      }
    } catch (error) {
      logger.error('Failed to verify trip membership', { error: error.message, userId: currentUserId, tripId });
      socket.emit('error', 'Authorization verification failed');
      return;
    }

    // Broadcast the location to EVERYONE ELSE in the same trip room
    socket.to(tripId).emit('receive-location', {
      userId: currentUserId,
      latitude,
      longitude,
      speed,
      heading,
      timestamp: new Date()
    });
  });

  // Cleanup on disconnect
  socket.on('disconnect', () => {
    logger.info('User disconnected', { socketId: socket.id, userId: currentUserId });
    if (currentUserId) {
      cleanupUserOnDisconnect(currentUserId);
    }
  });

  // Error handling
  socket.on('error', (error) => {
    logger.error('Socket error', { socketId: socket.id, error: error.message });
  });
});

const DEFAULT_PORT = Number(process.env.PORT || 9080);

function startServer(port, attemptsLeft = 3) {
  const cleanup = (onError, onListening) => {
    httpServer.removeListener('error', onError);
    httpServer.removeListener('listening', onListening);
  };

  const onError = (error) => {
    cleanup(onError, onListening);

    if (error.code === 'EADDRINUSE' && attemptsLeft > 0) {
      const nextPort = port + 1;
      logger.warn(`Port ${port} is busy. Retrying on ${nextPort}...`, { port, nextPort });
      setTimeout(() => startServer(nextPort, attemptsLeft - 1), 300);
      return;
    }

    logger.error(`Failed to start server on port ${port}`, { error: error.message });
    process.exit(1);
  };

  const onListening = () => {
    cleanup(onError, onListening);
    const address = httpServer.address();
    const activePort = typeof address === 'object' && address ? address.port : port;
    console.log(`Server running on port ${activePort}`);
  };

  httpServer.once('error', onError);
  httpServer.once('listening', onListening);
  httpServer.listen(port);
}

startServer(DEFAULT_PORT);