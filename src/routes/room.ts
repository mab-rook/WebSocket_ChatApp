import express from 'express';
import { createRoom, messages, room, startChat } from '../controllers/chatController.ts';
import { ensureAuth } from '../middleware/auth.ts';

const router = express.Router();

router.use(ensureAuth);
router.post('/', createRoom);
router.post('/direct', startChat);
router.get('/:id', room);
router.get('/:id/messages', messages);

export default router;
