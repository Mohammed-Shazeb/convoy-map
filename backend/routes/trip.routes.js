import express from 'express';
const router = express.Router();

import { createTrip, joinTrip, getTripByCode, getTripStatus, startTrip, endTrip } from '../controllers/trip.controller.js';
import {
	updateLocation,
	getTripLiveLocations,
	getTripParticipants,
} from '../controllers/location.controller.js';
import { requireGoogleAuth } from '../middleware/auth.middleware.js';
import { locationUpdateLimiter, tripCreationLimiter } from '../middleware/rateLimit.middleware.js';

router.post('/create', tripCreationLimiter, requireGoogleAuth, createTrip);
router.post('/join', requireGoogleAuth, joinTrip);
router.get('/code/:tripCode', requireGoogleAuth, getTripByCode);
router.get('/:tripId/status', requireGoogleAuth, getTripStatus);
router.post('/:tripId/start', requireGoogleAuth, startTrip);
router.post('/:tripId/end', requireGoogleAuth, endTrip);
router.post('/:tripId/location', locationUpdateLimiter, requireGoogleAuth, updateLocation);
router.get('/:tripId/locations', requireGoogleAuth, getTripLiveLocations);
router.get('/:tripId/participants', requireGoogleAuth, getTripParticipants);

export default router;