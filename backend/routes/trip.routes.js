import express from 'express';
const router = express.Router();


import { createTrip, joinTrip, getTripByCode, getTripStatus, startTrip } from '../controllers/trip.controller.js';
import {
	updateLocation,
	getTripLiveLocations,
	getTripParticipants,
} from '../controllers/location.controller.js';

router.post('/create', createTrip);
router.post('/join', joinTrip);
router.get('/code/:tripCode', getTripByCode);
router.get('/:tripId/status', getTripStatus);
router.post('/:tripId/start', startTrip);
router.post('/:tripId/location', updateLocation);
router.get('/:tripId/locations', getTripLiveLocations);
router.get('/:tripId/participants', getTripParticipants);

export default router;