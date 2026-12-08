import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

export default async function connectDB() {
  try {
    if (!process.env.MONGO_URI) return false;
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 3000,
      connectTimeoutMS: 3000,
      socketTimeoutMS: 15000,
      maxPoolSize: 50,
      bufferCommands: false,
      autoIndex: false,
      // The OS resolver advertises a NAT64 address first and that path aborts
      // the TLS handshake; the IPv4 records reach Atlas normally.
      family: 4,
    });
    return true;
  } catch (error) {
    const cause = error?.cause?.code || error?.code;
    const reason = ['ENOTFOUND', 'EAI_AGAIN', 'ESERVFAIL'].includes(cause) || /querySrv/i.test(error?.message || '')
      ? 'DATABASE_DNS_UNAVAILABLE'
      : /authentication failed|bad auth/i.test(error?.message || '')
        ? 'DATABASE_AUTH_FAILED'
        : /whitelist|could not connect to any servers/i.test(error?.message || '')
          ? 'DATABASE_UNREACHABLE'
          : 'DATABASE_UNAVAILABLE';
    logger.error('MongoDB connection failed', { code: reason });
    return false;
  }
}
