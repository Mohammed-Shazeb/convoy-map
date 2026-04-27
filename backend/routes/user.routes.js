import { Router } from 'express';
import { getUser, logout, leaveTrip, deleteUser } from '../controllers/user.controller.js';
import { requireGoogleAuth } from '../middleware/auth.middleware.js';

const router = Router();

router.get('/:userId', requireGoogleAuth, getUser);
router.post('/logout', requireGoogleAuth, logout);
router.post('/leave-trip', requireGoogleAuth, leaveTrip);
router.post('/delete', requireGoogleAuth, deleteUser);

export default router;
