import type { RequestHandler, Response } from 'express';
import { isDuplicateKey, isId } from '../db.ts';
import { Room } from '../models/Room.ts';
import { getPage, MAX_LENGTH } from '../services/messages.ts';

async function renderHome(res: Response, status: number, error: string | null) {
  const rooms = await Room.find({}, 'name').sort({ name: 1 }).lean();
  res.status(status).render('chat/index', { rooms, error });
}

export const home: RequestHandler = (req, res) => renderHome(res, 200, null);

export const createRoom: RequestHandler = async (req, res) => {
  const input: unknown = req.body?.name;
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 50) {
    return renderHome(res, 400, 'Room name must be 1 to 50 characters');
  }
  try {
    const room = await Room.create({ name });
    res.redirect(`/room/${room._id}`);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    await renderHome(res, 409, 'There is already a room with that name');
  }
};

export const room: RequestHandler = async (req, res) => {
  const { id } = req.params;
  const room = isId(id) ? await Room.findById(id, 'name').lean() : null;
  if (!room) return res.status(404).render('error', { message: 'Room not found' });
  res.render('chat/room', { room, maxLength: MAX_LENGTH });
};

const isOptionalId = (value: unknown): value is string | undefined =>
  value === undefined || isId(value);

export const messages: RequestHandler = async (req, res) => {
  const { id } = req.params;
  const { before, after } = req.query;
  if (!isId(id) || !isOptionalId(before) || !isOptionalId(after)) {
    res.status(400).json({ error: 'Invalid id' });
    return;
  }
  res.json(await getPage(id, { before, after }));
};
