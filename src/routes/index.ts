import express from 'express';
import { home, start } from '../controllers/chatController.ts';
import { ensureAuth } from '../middleware/auth.ts';

const router = express.Router();

router.get('/', ensureAuth, home);
router.get('/new', ensureAuth, start);

export default router;
