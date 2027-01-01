import express from 'express';
import { home } from '../controllers/chatController.ts';
import { ensureAuth } from '../middleware/auth.ts';

const router = express.Router();

router.get('/', ensureAuth, home);

export default router;
