import { logger } from '../utils/logger.js';

export function errorHandler(error, _req, res, next) {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.too.large') return res.status(413).json({ message: 'Request body too large' });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON' });
  logger.error('Request failed', { code: 'REQUEST_FAILED' });
  return res.status(500).json({ message: 'Internal server error' });
}
