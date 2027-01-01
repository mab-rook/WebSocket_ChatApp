import type { DefaultEventsMap, Server } from 'socket.io';
import { isId } from '../db.ts';
import { MAX_LENGTH, saveMessage } from '../services/messages.ts';
import { canEnter } from '../services/rooms.ts';
import type { ClientToServerEvents, Reply, ServerToClientEvents } from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';

export type ChatServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  DefaultEventsMap,
  { user: SessionUser }
>;

const RATE_LIMIT = 10;
const RATE_WINDOW = 5000;

// Counted per user and not per socket, or reconnecting would reset it
const recent = new Map<string, number>();

function allowMessage(userId: string) {
  const count = recent.get(userId) ?? 0;
  if (count >= RATE_LIMIT) return false;
  recent.set(userId, count + 1);
  setTimeout(() => {
    const left = recent.get(userId)! - 1;
    if (left) recent.set(userId, left);
    else recent.delete(userId);
  }, RATE_WINDOW).unref();
  return true;
}

// Thrown for mistakes the client should be told about
class Rejected extends Error {}

// Keeps a throwing handler from taking the process down, and makes sure the
// client always hears back. Payloads are unknown because the event types only
// hold for our own client, anyone can send anything.
function handle<T extends object>(fn: (payload: Record<string, unknown>) => Promise<T>) {
  return async (payload: unknown, ack: (reply: Reply<T>) => void) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      reply({ ok: true, ...(await fn((payload ?? {}) as Record<string, unknown>)) });
    } catch (err) {
      const expected = err instanceof Rejected;
      if (!expected) console.error(err);
      reply({ ok: false, error: expected ? err.message : 'Something went wrong' });
    }
  };
}

export function setupChat(io: ChatServer) {
  io.use((socket, next) => {
    const user = socket.request.session?.user;
    if (!user) return next(new Error('unauthorized'));
    socket.data.user = user;
    next();
  });

  async function sendUserList(roomId: string) {
    const sockets = await io.in(roomId).fetchSockets();
    const names = new Set(sockets.map((s) => s.data.user.username));
    io.to(roomId).emit('room-users', [...names].sort());
  }

  io.on('connection', (socket) => {
    const { user } = socket.data;
    const { session } = socket.request;
    const joined = new Set<string>();

    // lets logout close every tab that shares the session
    socket.join(`session:${session.id}`);

    // The session is only read when a socket connects, so one left open would
    // outlive it. The browser reconnects by itself if it is still logged in.
    const expiry = setTimeout(() => socket.disconnect(), session.cookie.maxAge!);

    socket.on('join-room', handle(async ({ roomId }) => {
      if (!isId(roomId) || !(await canEnter(roomId, user))) throw new Rejected('Room not found');
      if (socket.connected) {
        socket.join(roomId);
        joined.add(roomId);
        await sendUserList(roomId);
      }
      return {};
    }));

    socket.on('send-message', handle(async ({ roomId, content, clientId }) => {
      if (!isId(roomId) || !joined.has(roomId)) throw new Rejected('Join the room first');
      const text = typeof content === 'string' ? content.trim() : '';
      if (!text) throw new Rejected('Message is empty');
      if (text.length > MAX_LENGTH) throw new Rejected('Message is too long');
      if (typeof clientId !== 'string' || !clientId || clientId.length > 64) {
        throw new Rejected('Invalid clientId');
      }

      if (!allowMessage(user._id)) throw new Rejected('You are sending messages too fast');

      const { message, created } = await saveMessage({ roomId, user, content: text, clientId });
      if (created) socket.to(roomId).emit('message', message);
      return { message };
    }));

    socket.on('typing', (roomId) => {
      if (joined.has(roomId)) socket.to(roomId).volatile.emit('typing', user.username);
    });

    socket.on('disconnect', () => {
      clearTimeout(expiry);
      for (const roomId of joined) sendUserList(roomId).catch(console.error);
    });
  });
}
