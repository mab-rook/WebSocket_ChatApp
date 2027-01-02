import type { Request, RequestHandler, Response } from 'express';
import { isDuplicateKey, isId } from '../db.ts';
import { Room } from '../models/Room.ts';
import { getPage, MAX_LENGTH } from '../services/messages.ts';
import { enter, findRoom, listRooms, openChat } from '../services/rooms.ts';

// On a phone there is only space for the list or the forms to start something
// new. The list wins, unless it is empty or someone is filling in a form.
async function renderHome(
  req: Request,
  res: Response,
  { status = 200, errors = {}, view = 'list' }: {
    status?: number;
    errors?: { room?: string; chat?: string };
    view?: 'list' | 'pane';
  } = {}
) {
  const lists = await listRooms(req.session.user!);
  const empty = !lists.rooms.length && !lists.chats.length;
  res.status(status).render('chat/index', {
    title: 'Chats',
    ...lists,
    errors,
    empty,
    view: empty ? 'pane' : view
  });
}

const refuse = (
  req: Request,
  res: Response,
  status: number,
  errors: { room?: string; chat?: string }
) => renderHome(req, res, { status, errors, view: 'pane' });

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export const home: RequestHandler = (req, res) => renderHome(req, res);
export const start: RequestHandler = (req, res) => renderHome(req, res, { view: 'pane' });

export const createRoom: RequestHandler = async (req, res) => {
  const name = text(req.body?.name);
  if (!name || name.length > 50) {
    return refuse(req, res, 400, { room: 'Room name must be 1 to 50 characters' });
  }
  try {
    const room = await Room.create({ name });
    res.redirect(`/room/${room._id}`);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    await refuse(req, res, 409, { room: 'There is already a room with that name' });
  }
};

export const startChat: RequestHandler = async (req, res) => {
  const user = req.session.user!;
  const username = text(req.body?.username);
  if (username.toLowerCase() === user.username.toLowerCase()) {
    return refuse(req, res, 400, { chat: 'That is you, pick someone else' });
  }
  const id = await openChat(user, username);
  if (!id) return refuse(req, res, 404, { chat: 'There is no user with that name' });
  res.redirect(`/room/${id}`);
};

// Someone else's chat gets the same answer as a room that doesn't exist, so
// nobody can find out which ids are real.
export const room: RequestHandler = async (req, res) => {
  const user = req.session.user!;
  const [room, lists] = await Promise.all([findRoom(req.params.id, user), listRooms(user)]);
  if (!room) return res.status(404).render('error', { message: 'Room not found' });
  res.render('chat/room', { title: room.name, ...lists, room, maxLength: MAX_LENGTH });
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
  if (!(await enter(id, req.session.user!))) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  res.json(await getPage(id, { before, after }));
};
