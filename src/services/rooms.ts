import mongoose, { type Types } from 'mongoose';
import { isId } from '../db.ts';
import { Message } from '../models/Message.ts';
import { Room } from '../models/Room.ts';
import { User } from '../models/User.ts';
import type { ChatSummary } from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';

// The page shows 99+ from here on, so there is no point in counting further
const MAX_UNREAD = 100;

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
  const [open, direct] = await Promise.all([
    Room.find({ members: { $exists: false } }, 'name').sort({ name: 1 }).lean(),
    Room.find({ members: user._id }, 'members')
      .populate<{ members: Member[] }>('members', 'username')
      .lean()
  ]);
  return {
    rooms: open.map(({ _id, name }) => describe({ _id, name }, user._id)),
    chats: direct
      .map((room) => describe(room, user._id))
      .sort((a, b) => a.name.localeCompare(b.name))
  };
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

// All direct chats of a user with their unread counts, or just the one
export async function countUnread(userId: string, roomId?: string): Promise<ChatSummary[]> {
  const chats = await Room.find({ members: userId, ...(roomId && { _id: roomId }) })
    .populate<{ members: Member[] }>('members', 'username')
    .lean<(StoredRoom & { lastRead?: Record<string, Types.ObjectId> })[]>();

  return Promise.all(chats.map(async (chat) => {
    const seen = chat.lastRead?.[userId];
    const unread = await Message.countDocuments(
      { room: chat._id, sender: { $ne: userId }, ...(seen && { _id: { $gt: seen } }) },
      { limit: MAX_UNREAD }
    );
    return { ...describe(chat, userId), unread };
  }));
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
