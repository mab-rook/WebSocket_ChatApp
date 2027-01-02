import { isId } from '../db.ts';
import { Rejected } from '../errors.ts';
import { createLimit } from '../limit.ts';
import {
  deleteMessage, editMessage, MAX_LENGTH, saveMessage, saveNote
} from '../services/messages.ts';
import {
  addMember, dropMember, enter, findGroup, findMember, listChats, markRead
} from '../services/rooms.ts';
import type { SessionUser } from '../../types/session.d.ts';
import { setupCalls } from './calls.ts';
import { handle, type ChatServer } from './server.ts';

function readText(content: unknown) {
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) throw new Rejected('Message is empty');
  if (text.length > MAX_LENGTH) throw new Rejected('Message is too long');
  return text;
}

export function setupChat(io: ChatServer) {
  const allowMessage = createLimit(10, 5000);
  const calls = setupCalls(io, addNote);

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

  // Goes to every tab the user has open, whatever page it is on. One at a time
  // per user, otherwise an older count could overtake a newer one.
  const sending = new Map<string, Promise<void>>();

  function sendChats(userId: string, roomId?: string) {
    const job = (sending.get(userId) ?? Promise.resolve())
      .then(async () => {
        io.to(`user:${userId}`).emit('chats', await listChats(userId, roomId));
      })
      .catch(console.error)
      .finally(() => {
        if (sending.get(userId) === job) sending.delete(userId);
      });
    sending.set(userId, job);
  }

  async function addNote(roomId: string, user: SessionUser, text: string, members: string[]) {
    io.to(roomId).emit('message', await saveNote(roomId, user, text));
    for (const member of members) sendChats(member, roomId);
  }

  async function groupChanged(roomId: string, user: SessionUser, text: string) {
    const group = await findGroup(roomId);
    if (!group) return;
    calls.setMembers(roomId, group.ids);
    io.to(roomId).emit('members', { members: group.members, owner: group.owner });
    await addNote(roomId, user, text, group.ids);
  }

  // Whoever is out of the group stops hearing it at once, in every tab
  async function removeFrom(roomId: string, userId: string) {
    await dropMember(roomId, userId);
    io.in(`user:${userId}`).socketsLeave(roomId);
    calls.drop(roomId, userId);
    io.to(`user:${userId}`).emit('chat-removed', roomId);
    await sendUserList(roomId);
  }

  io.on('connection', (socket) => {
    const { user } = socket.data;
    const { session } = socket.request;
    const joined = new Set<string>();

    // lets logout close every tab that shares the session
    socket.join(`session:${session.id}`);

    // The full list on every connection makes up for whatever was missed
    socket.join(`user:${user._id}`);
    sendChats(user._id);
    calls.connect(socket);

    // The session is only read when a socket connects, so one left open would
    // outlive it. The browser reconnects by itself if it is still logged in.
    const expiry = setTimeout(() => socket.disconnect(), session.cookie.maxAge!);

    // Looked up every time, since people can be taken out of a group
    async function current(roomId: unknown) {
      if (!isId(roomId) || !socket.rooms.has(roomId)) throw new Rejected('Join the room first');
      const room = await enter(roomId, user);
      if (!room) throw new Rejected('Room not found');
      return { ...room, id: roomId };
    }

    // One at a time, otherwise a message could be saved before the one that was
    // sent just ahead of it
    let turn: Promise<unknown> = Promise.resolve();
    function inTurn<T>(job: () => Promise<T>) {
      const result = turn.then(job);
      turn = result.catch(() => {});
      return result;
    }

    socket.on('join-room', handle(async ({ roomId }) => {
      if (!isId(roomId) || !(await enter(roomId, user))) throw new Rejected('Room not found');
      if (!socket.connected) return { group: null };
      socket.join(roomId);
      // they may have been removed just before the line above
      if (!(await enter(roomId, user))) {
        socket.leave(roomId);
        throw new Rejected('Room not found');
      }
      joined.add(roomId);
      await sendUserList(roomId);
      const group = await findGroup(roomId);
      return { group: group && { members: group.members, owner: group.owner } };
    }));

    socket.on('send-message', handle(async ({ roomId, content, clientId, replyTo }) => {
      const text = readText(content);
      if (typeof clientId !== 'string' || !clientId || clientId.length > 64) {
        throw new Rejected('Invalid clientId');
      }
      if (replyTo !== undefined && !isId(replyTo)) throw new Rejected('Invalid replyTo');
      if (!allowMessage(user._id)) throw new Rejected('You are sending messages too fast');

      return inTurn(async () => {
        const room = await current(roomId);
        const { message, created } = await saveMessage({
          roomId: room.id, user, content: text, clientId, replyTo
        });
        if (created) {
          socket.to(room.id).emit('message', message);
          for (const member of room.members) sendChats(member, room.id);
        }
        return { message };
      });
    }));

    socket.on('edit-message', handle(async ({ roomId, messageId, content }) => {
      if (!isId(messageId)) throw new Rejected('Invalid messageId');
      const text = readText(content);
      if (!allowMessage(user._id)) throw new Rejected('You are changing messages too fast');

      return inTurn(async () => {
        const room = await current(roomId);
        const message = await editMessage(room.id, messageId, user, text);
        if (!message) throw new Rejected('You can not edit that message');
        socket.to(room.id).emit('message-changed', message);
        for (const member of room.members) sendChats(member, room.id);
        return { message };
      });
    }));

    socket.on('delete-message', handle(async ({ roomId, messageId }) => {
      if (!isId(messageId)) throw new Rejected('Invalid messageId');
      if (!allowMessage(user._id)) throw new Rejected('You are changing messages too fast');

      return inTurn(async () => {
        const room = await current(roomId);
        const anyone = room.owner === user._id;
        const message = await deleteMessage(room.id, messageId, anyone ? undefined : user._id);
        if (!message) throw new Rejected('You can not delete that message');
        socket.to(room.id).emit('message-changed', message);
        for (const member of room.members) sendChats(member, room.id);
        return { message };
      });
    }));

    socket.on('read', handle(async ({ roomId, messageId }) => {
      const room = await current(roomId);
      if (!isId(messageId)) throw new Rejected('Invalid messageId');
      if (await markRead(room.id, user._id, messageId)) sendChats(user._id, room.id);
      return {};
    }));

    socket.on('typing', (roomId) => {
      if (isId(roomId) && socket.rooms.has(roomId)) {
        socket.to(roomId).volatile.emit('typing', user.username);
      }
    });

    socket.on('add-member', handle(async ({ roomId, username }) => {
      const room = await current(roomId);
      const person = await addMember(room.id, user, String(username ?? '').trim());
      await groupChanged(room.id, user, `added ${person.username}`);
      return {};
    }));

    socket.on('remove-member', handle(async ({ roomId, username }) => {
      const room = await current(roomId);
      const person = await findMember(room.id, user, String(username ?? '').trim());
      if (person.id === user._id) throw new Rejected('Leave the group instead');
      await removeFrom(room.id, person.id);
      await groupChanged(room.id, user, `removed ${person.username}`);
      return {};
    }));

    socket.on('leave-group', handle(async ({ roomId }) => {
      const room = await current(roomId);
      await removeFrom(room.id, user._id);
      await groupChanged(room.id, user, 'left');
      return {};
    }));

    socket.on('disconnect', () => {
      clearTimeout(expiry);
      for (const roomId of joined) sendUserList(roomId).catch(console.error);
    });
  });

  return { addNote };
}
