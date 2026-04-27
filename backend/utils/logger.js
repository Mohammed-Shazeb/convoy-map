import fs from 'fs';
import path from 'path';

const LOG_DIR = process.env.LOG_DIR || './logs';

// Ensure log directory exists
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

const LOG_LEVELS = {
  ERROR: 'ERROR',
  WARN: 'WARN',
  INFO: 'INFO',
  DEBUG: 'DEBUG',
};

function getTimestamp() {
  return new Date().toISOString();
}

function formatLog(level, message, metadata) {
  return JSON.stringify({
    timestamp: getTimestamp(),
    level,
    message,
    metadata: metadata || {},
  });
}

function writeLog(level, message, metadata) {
  const logEntry = formatLog(level, message, metadata);
  const logFile = path.join(LOG_DIR, `${level.toLowerCase()}.log`);
  
  try {
    fs.appendFileSync(logFile, logEntry + '\n');
  } catch (err) {
    console.error('Failed to write log:', err.message);
  }
  
  // Also log to console in development
  if (process.env.NODE_ENV !== 'production') {
    console.log(logEntry);
  }
}

export const logger = {
  error: (message, metadata) => {
    writeLog(LOG_LEVELS.ERROR, message, metadata);
  },
  
  warn: (message, metadata) => {
    writeLog(LOG_LEVELS.WARN, message, metadata);
  },
  
  info: (message, metadata) => {
    writeLog(LOG_LEVELS.INFO, message, metadata);
  },
  
  debug: (message, metadata) => {
    writeLog(LOG_LEVELS.DEBUG, message, metadata);
  },
};

// Express middleware for request logging
export const requestLogger = (req, res, next) => {
  const startTime = Date.now();
  
  const originalJson = res.json;
  res.json = function(data) {
    const duration = Date.now() - startTime;
    logger.info('HTTP Request', {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration: `${duration}ms`,
      ip: req.ip,
    });
    return originalJson.call(this, data);
  };
  
  next();
};
