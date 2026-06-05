import { logger } from '../utils/logger.js';

export function errorHandler(err, _req, res, _next) {
	const message = err?.message || 'Internal server error';
	logger.error('Unhandled error', { error: message });
	return res.status(500).json({ message: 'Internal server error' });
}
