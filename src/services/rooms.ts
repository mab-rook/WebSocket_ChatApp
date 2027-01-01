import type { Types } from 'mongoose';
import { isId } from '../db.ts';
import { Room } from '../models/Room.ts';
import { User } from '../models/User.ts';
import type { SessionUser } from '../../types/session.d.ts';

interface StoredRoom {
  _id: Types.ObjectId;
  name?: string | null;
  members?: { username: string }[] | null;
}

// A direct chat goes by the name of the other person
function describe({ _id, name, members }: StoredRoom, user: SessionUser) {
  const other = members?.find((member) => member.username !== user.username);
  return { id: _id.toString(), name: name ?? other?.username ?? 'deleted user' };
}

// Every way into a room goes through this: the page, its history and the socket
const openTo = (id: string, user: SessionUser) => ({
  _id: id,
  $or: [{ members: { $exists: false } }, { members: user._id }]
});

export async function canEnter(id: unknown, user: SessionUser): Promise<boolean> {
  return isId(id) && Boolean(await Room.exists(openTo(id, user)));
}

export async function findRoom(id: unknown, user: SessionUser) {
  if (!isId(id)) return null;
  const room = await Room.findOne(openTo(id, user))
    .populate<{ members?: { username: string }[] }>('members', 'username')
    .lean();
  return room && describe(room, user);
}

export async function listRooms(user: SessionUser) {
  const [open, direct] = await Promise.all([
    Room.find({ members: { $exists: false } }, 'name').sort({ name: 1 }).lean(),
    Room.find({ members: user._id }, 'members')
      .populate<{ members: { username: string }[] }>('members', 'username')
      .lean()
  ]);
  return {
    rooms: open.map(({ _id, name }) => describe({ _id, name }, user)),
    chats: direct
      .map((room) => describe(room, user))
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
