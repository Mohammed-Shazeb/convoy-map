import "dotenv/config";
import express from "express";
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from "cors";
import connectDB from "./config/db.js";
import mapRoutes from "./routes/map.routes.js";
// import userRoutes from "./routes/user.routes.js";
import tripRoutes from './routes/trip.routes.js';


const app = express();

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "*", // During development, allow all origins
    methods: ["GET", "POST"]
  }
});

app.use(cors());
app.use(express.json());

connectDB();

app.use("/api", mapRoutes);

app.use('/api/trips', tripRoutes);
// app.use("/api/users", userRoutes);

app.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

// Socket.io Real-time Logic
io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // When a user joins a trip, put them in a dedicated 'room'
  socket.on('join-trip-room', (tripId) => {
    socket.join(tripId);
    console.log(`User joined room: ${tripId}`);
  });

  // Listen for location updates from any vehicle
  socket.on('send-location', (data) => {
    const { tripId, userId, latitude, longitude, speed, heading } = data;
    
    // Broadcast the location to EVERYONE ELSE in the same trip room
    socket.to(tripId).emit('receive-location', {
      userId,
      latitude,
      longitude,
      speed,
      heading,
      timestamp: new Date()
    });
  });

  socket.on('disconnect', () => {
    console.log('User disconnected');
  });
});

const PORT = process.env.PORT || 9080;

httpServer.listen(PORT, () => {
  console.log(`Server running on port http://localhost:${PORT}`);
});