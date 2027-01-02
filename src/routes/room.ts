import express from 'express';
import {
  changes, createRoom, messages, room, startChat, startGroup
} from '../controllers/chatController.ts';
import { ensureAuth } from '../middleware/auth.ts';

const router = express.Router();

router.use(ensureAuth);
router.post('/', createRoom);
router.post('/direct', startChat);
router.post('/group', startGroup);
router.get('/:id', room);
router.get('/:id/messages', messages);
router.get('/:id/changes', changes);

export default router;
