import mongoose, { type Types } from 'mongoose';
import { isId } from '../db.ts';
import { Rejected } from '../errors.ts';
import { Message } from '../models/Message.ts';
import { Room } from '../models/Room.ts';
import { User } from '../models/User.ts';
import type { ChatSummary, RoomKind } from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';

// The page shows 99+ from here on, so there is no point in counting further
const MAX_UNREAD = 100;
const PREVIEW_LENGTH = 100;
const MAX_MEMBERS = 50;

interface Member {
  _id: Types.ObjectId;
  username: string;
}

interface StoredRoom {
  _id: Types.ObjectId;
  name?: string | null;
  title?: string | null;
  members?: Member[] | null;
}

const kindOf = ({ name, title }: Pick<StoredRoom, 'name' | 'title'>): RoomKind =>
  name ? 'open' : title ? 'group' : 'direct';

// A direct chat goes by the name of the other person
function describe({ _id, name, title, members }: StoredRoom, userId: string) {
  const other = members?.find((member) => member._id.toString() !== userId);
  return {
    id: _id.toString(),
    name: name ?? title ?? other?.username ?? 'deleted user',
    kind: kindOf({ name, title })
  };
}

// Every way into a room goes through this: the page, its history, the socket
// and calls
const openTo = (id: string, user: SessionUser) => ({
  _id: id,
  $or: [{ members: { $exists: false } }, { members: user._id }]
});

// Returns what the socket needs to know about a room, or null if this user is
// not allowed in. An open room has no members.
export async function enter(id: unknown, user: SessionUser) {
  if (!isId(id)) return null;
  const room = await Room.findOne(openTo(id, user), 'name title members owner').lean();
  return room && {
    kind: kindOf(room),
    title: room.title ?? null,
    members: (room.members ?? []).map(String),
    owner: room.owner?.toString() ?? null
  };
}

export async function findRoom(id: unknown, user: SessionUser) {
  if (!isId(id)) return null;
  const room = await Room.findOne(openTo(id, user))
    .populate<{ members?: Member[] }>('members', 'username')
    .lean();
  return room && { ...describe(room, user._id), mine: room.owner?.toString() === user._id };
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

export async function createGroup(user: SessionUser, title: string, usernames: string[]) {
  if (usernames.length >= MAX_MEMBERS) {
    throw new Rejected(`A group can have at most ${MAX_MEMBERS} people`);
  }
  const found = await User.find({ username: { $in: usernames } }, 'username').lean();
  const known = new Set(found.map(({ username }) => username.toLowerCase()));
  const missing = usernames.filter((name) => !known.has(name.toLowerCase()));
  if (missing.length) throw new Rejected(`There is no user called ${missing.join(' or ')}`);

  const members = [...new Set([user._id, ...found.map(({ _id }) => _id.toString())])];
  const group = await Room.create({ title, owner: user._id, members });
  return { id: group.id as string, members };
}

export async function findGroup(roomId: string) {
  const group = await Room.findOne({ _id: roomId, title: { $exists: true } })
    .populate<{ members: Member[]; owner: Member | null }>('members owner', 'username')
    .lean();
  return group && {
    ids: group.members.map(({ _id }) => _id.toString()),
    members: group.members.map(({ username }) => username),
    owner: group.owner?.username ?? ''
  };
}

// Returns the id and name of whoever was added
export async function addMember(roomId: string, owner: SessionUser, username: string) {
  const person = await User.findOne({ username }, 'username').lean();
  if (!person) throw new Rejected('There is no user with that name');
  const id = person._id.toString();

  // what was said before they came doesn't count as unread
  const last = await Message.findOne({ room: roomId }, '_id').sort({ _id: -1 }).lean();
  const { matchedCount } = await Room.updateOne({
    _id: roomId,
    title: { $exists: true },
    owner: owner._id,
    members: { $ne: id },
    [`members.${MAX_MEMBERS - 1}`]: { $exists: false }
  }, {
    $push: { members: id },
    ...(last && { $set: { [`lastRead.${id}`]: last._id } })
  });
  if (matchedCount) return { id, username: person.username };

  const group = await Room.findOne({ _id: roomId, owner: owner._id }, 'members').lean();
  if (!group) throw new Rejected('Only the owner can add people');
  if (group.members?.some((member) => member.toString() === id)) {
    throw new Rejected(`${person.username} is already in the group`);
  }
  throw new Rejected(`A group can have at most ${MAX_MEMBERS} people`);
}

export async function findMember(roomId: string, owner: SessionUser, username: string) {
  const person = await User.findOne({ username }, 'username').lean();
  const group = person && await Room.exists({ _id: roomId, owner: owner._id, members: person._id });
  if (!group) throw new Rejected('Only the owner can remove people');
  return { id: person._id.toString(), username: person.username };
}

// One update, so the group can't be left with an owner who is no longer in it.
// It goes to whoever has been there longest. The last one out takes the group
// and its messages with them.
export async function dropMember(roomId: string, userId: string) {
  const id = new mongoose.Types.ObjectId(userId);
  const group = await Room.findOneAndUpdate(
    { _id: roomId, title: { $exists: true }, members: id },
    [
      { $set: { members: { $filter: { input: '$members', cond: { $ne: ['$$this', id] } } } } },
      {
        $set: {
          owner: { $cond: [{ $in: ['$owner', '$members'] }, '$owner', { $first: '$members' }] }
        }
      },
      { $unset: `lastRead.${userId}` }
    ],
    { returnDocument: 'after', updatePipeline: true }
  ).lean();
  if (!group) throw new Rejected('You are not in that group');

  if (!group.members?.length) {
    await Room.deleteOne({ _id: roomId, members: { $size: 0 } });
    await Message.deleteMany({ room: roomId });
  }
}

interface LastMessage {
  content: string;
  sender: Member | null;
  timestamp: Date;
  note?: boolean | null;
  deleted?: boolean | null;
}

function preview(last: LastMessage, kind: RoomKind, userId: string) {
  const mine = last.sender?._id.toString() === userId;
  const name = mine ? 'You' : last.sender?.username ?? 'deleted user';
  if (last.note) return `${name} ${last.content}`;
  const text = last.deleted ? 'Message deleted' : last.content.slice(0, PREVIEW_LENGTH);
  return mine || kind === 'group' ? `${name}: ${text}` : text;
}

// What the chat list shows for a user's groups and direct chats, or just for
// the one. The latest comes first.
export async function listChats(userId: string, roomId?: string): Promise<ChatSummary[]> {
  const chats = await Room.find({ members: userId, ...(roomId && { _id: roomId }) })
    .populate<{ members: Member[] }>('members', 'username')
    .lean<(StoredRoom & { lastRead?: Record<string, Types.ObjectId> })[]>();

  const list = await Promise.all(chats.map(async (chat) => {
    const seen = chat.lastRead?.[userId];
    const [unread, last] = await Promise.all([
      Message.countDocuments({
        room: chat._id,
        sender: { $ne: userId },
        deleted: { $ne: true },
        ...(seen && { _id: { $gt: seen } })
      }, { limit: MAX_UNREAD }),
      Message.findOne({ room: chat._id }, 'content sender timestamp note deleted')
        .sort({ _id: -1 })
        .populate<{ sender: Member | null }>('sender', 'username')
        .lean()
    ]);
    return {
      order: (last ?? chat)._id.toString(),
      summary: {
        ...describe(chat, userId),
        unread,
        last: last && {
          text: preview(last, kindOf(chat), userId),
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
