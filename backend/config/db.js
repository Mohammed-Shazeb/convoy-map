import mongoose from "mongoose";
import { logger } from "../utils/logger.js";

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("MongoDb connected");
    return true;
  } catch (error) {
    logger.error("MongoDB connection error", { error: error.message });
    // Don't exit the process here; allow the server to start and handle
    // degraded functionality. This is helpful during development or when
    // the DB is temporarily unreachable.
    return false;
  }
};

export default connectDB;