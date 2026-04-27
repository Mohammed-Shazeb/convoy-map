// Rate limiting middleware
import rateLimit from 'express-rate-limit';

export const createRateLimiter = (windowMs, maxRequests, message) => {
  return rateLimit({
    windowMs, // Time window in milliseconds
    max: maxRequests, // Max requests per window
    message: message || 'Too many requests, please try again later',
    standardHeaders: true, // Return rate limit info in RateLimit-* headers
    legacyHeaders: false, // Disable X-RateLimit-* headers
    skip: (req) => {
      // Skip rate limiting for health check
      return req.path === '/healthz';
    },
  });
};

// Location update rate limiter - 100 requests per minute per IP
export const locationUpdateLimiter = createRateLimiter(
  60 * 1000, // 1 minute window
  100, // 100 requests max
  'Too many location updates. Max 100 per minute'
);

// Trip creation limiter - 10 per 15 minutes per IP
export const tripCreationLimiter = createRateLimiter(
  15 * 60 * 1000, // 15 minutes
  10,
  'Too many trip creations. Max 10 per 15 minutes'
);

// General API limiter - 1000 requests per 15 minutes
export const generalApiLimiter = createRateLimiter(
  15 * 60 * 1000,
  1000,
  'API rate limit exceeded'
);
