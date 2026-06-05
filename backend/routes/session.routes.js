import { Router } from 'express';
import { listSessions, revokeSession } from '../controllers/sessions.controller.js';
import { requireGoogleAuth } from '../middleware/auth.middleware.js';

const router = Router();

router.get('/', requireGoogleAuth, listSessions);
router.post('/revoke', requireGoogleAuth, revokeSession);

export default router;
