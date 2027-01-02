import mongoose, { type Types } from 'mongoose';
import { isId } from '../db.ts';
import { Message } from '../models/Message.ts';
import { Room } from '../models/Room.ts';
import { User } from '../models/User.ts';
import type { ChatSummary } from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';

// The page shows 99+ from here on, so there is no point in counting further
const MAX_UNREAD = 100;
const PREVIEW_LENGTH = 100;

interface Member {
  _id: Types.ObjectId;
  username: string;
}

interface StoredRoom {
  _id: Types.ObjectId;
  name?: string | null;
  members?: Member[] | null;
}

// A direct chat goes by the name of the other person
function describe({ _id, name, members }: StoredRoom, userId: string) {
  const other = members?.find((member) => member._id.toString() !== userId);
  return { id: _id.toString(), name: name ?? other?.username ?? 'deleted user' };
}

// Every way into a room goes through this: the page, its history and the socket
const openTo = (id: string, user: SessionUser) => ({
  _id: id,
  $or: [{ members: { $exists: false } }, { members: user._id }]
});

// Returns the ids of the members, none for an open room, or null if this user
// is not allowed in.
export async function enter(id: unknown, user: SessionUser) {
  if (!isId(id)) return null;
  const room = await Room.findOne(openTo(id, user), 'members').lean();
  return room && (room.members ?? []).map(String);
}

export async function findRoom(id: unknown, user: SessionUser) {
  if (!isId(id)) return null;
  const room = await Room.findOne(openTo(id, user))
    .populate<{ members?: Member[] }>('members', 'username')
    .lean();
  return room && { ...describe(room, user._id), direct: !room.name };
}

export async function listRooms(user: SessionUser) {
  const [open, chats] = await Promise.all([
    Room.find({ members: { $exists: false } }, 'name').sort({ name: 1 }).lean(),
    listChats(user._id)
  ]);
  return { rooms: open.map(({ _id, name }) => describe({ _id, name }, user._id)), chats };
}

// Returns the id of the chat with that person, or null if there is no such user
export async function openChat(user: SessionUser, username: string) {
  const other = await User.findOne({ username }, '_id').lean();
  if (!other) return null;
  const members = [user._id, other._id.toString()].sort();
  const chat = await Room.findOneAndUpdate(
    { pair: members.join(':') },
    { $setOnInsert: { members } },
    { upsert: true, returnDocument: 'after' }
  ).lean();
  return chat._id.toString();
}

// What the chat list shows for a user's direct chats, or just for the one.
// The latest comes first.
export async function listChats(userId: string, roomId?: string): Promise<ChatSummary[]> {
  const chats = await Room.find({ members: userId, ...(roomId && { _id: roomId }) })
    .populate<{ members: Member[] }>('members', 'username')
    .lean<(StoredRoom & { lastRead?: Record<string, Types.ObjectId> })[]>();

  const list = await Promise.all(chats.map(async (chat) => {
    const seen = chat.lastRead?.[userId];
    const [unread, last] = await Promise.all([
      Message.countDocuments(
        { room: chat._id, sender: { $ne: userId }, ...(seen && { _id: { $gt: seen } }) },
        { limit: MAX_UNREAD }
      ),
      Message.findOne({ room: chat._id }, 'content sender timestamp').sort({ _id: -1 }).lean()
    ]);
    return {
      order: (last ?? chat)._id.toString(),
      summary: {
        ...describe(chat, userId),
        unread,
        last: last && {
          content: last.content.slice(0, PREVIEW_LENGTH),
          mine: last.sender.toString() === userId,
          timestamp: last.timestamp.toISOString()
        }
      }
    };
  }));
  return list.sort((a, b) => (a.order < b.order ? 1 : -1)).map(({ summary }) => summary);
}

// Returns whether anything changed. $max keeps a slower tab from moving the
// marker back.
export async function markRead(roomId: string, userId: string, messageId: string) {
  if (!(await Message.exists({ _id: messageId, room: roomId }))) return false;
  const { modifiedCount } = await Room.updateOne(
    { _id: roomId, members: userId },
    { $max: { [`lastRead.${userId}`]: new mongoose.Types.ObjectId(messageId) } }
  );
  return modifiedCount > 0;
}
