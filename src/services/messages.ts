import mongoose, { type Types } from 'mongoose';
import { isDuplicateKey } from '../db.ts';
import { Rejected } from '../errors.ts';
import { Message } from '../models/Message.ts';
import type { ChatMessage, MessagePage } from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';

export const PAGE_SIZE = 50;
export const MAX_LENGTH = 2000;
const QUOTE_LENGTH = 140;

interface Sender {
  username: string;
}

interface StoredMessage {
  _id: Types.ObjectId;
  room: Types.ObjectId;
  sender: Sender | null;
  content: string;
  timestamp: Date;
  note?: boolean | null;
  edited?: boolean | null;
  deleted?: boolean | null;
  change?: Types.ObjectId | null;
  replyTo?: Omit<StoredMessage, 'replyTo'> | null;
}

interface NewMessage {
  roomId: string;
  user: SessionUser;
  content: string;
  clientId: string;
  replyTo?: string;
}

const withNames = [
  { path: 'sender', select: 'username' },
  {
    path: 'replyTo',
    select: 'sender content deleted',
    populate: { path: 'sender', select: 'username' }
  }
];
type Populated = Pick<StoredMessage, 'sender' | 'replyTo'>;

const nameOf = (sender: Sender | null) => sender?.username ?? 'deleted user';

function serialize(doc: StoredMessage): ChatMessage {
  const { replyTo } = doc;
  return {
    id: doc._id.toString(),
    roomId: doc.room.toString(),
    user: nameOf(doc.sender),
    content: doc.content,
    timestamp: doc.timestamp.toISOString(),
    ...(doc.note && { note: true }),
    ...(doc.edited && { edited: true }),
    ...(doc.deleted && { deleted: true }),
    ...(doc.change && { change: doc.change.toString() }),
    ...(replyTo && {
      replyTo: {
        id: replyTo._id.toString(),
        user: nameOf(replyTo.sender),
        content: replyTo.content.slice(0, QUOTE_LENGTH),
        ...(replyTo.deleted && { deleted: true })
      }
    })
  };
}

// Returns a page in reading order. `before` pages back through history,
// `after` catches a client up on what it missed.
export async function getPage(
  roomId: string,
  { before, after }: { before?: string; after?: string } = {}
): Promise<MessagePage> {
  const at = new mongoose.Types.ObjectId().toString();
  const forward = Boolean(after && !before);
  const range = before ? { _id: { $lt: before } } : after ? { _id: { $gt: after } } : {};

  const docs = await Message.find({ room: roomId, ...range })
    .sort({ _id: forward ? 1 : -1 })
    .limit(PAGE_SIZE + 1)
    .populate<Populated>(withNames)
    .lean();

  const hasMore = docs.length > PAGE_SIZE;
  if (hasMore) docs.pop();
  if (!forward) docs.reverse();
  return { messages: docs.map(serialize), hasMore, at };
}

// Messages edited or deleted after the given change, oldest change first
export async function getChanges(roomId: string, after: string) {
  const docs = await Message.find({ room: roomId, change: { $gt: after } })
    .sort({ change: 1 })
    .limit(PAGE_SIZE + 1)
    .populate<Populated>(withNames)
    .lean();

  const hasMore = docs.length > PAGE_SIZE;
  if (hasMore) docs.pop();
  return { messages: docs.map(serialize), hasMore };
}

// A client that never got its ack sends the same clientId again,
// in that case hand back the message we already have.
export async function saveMessage({ roomId, user, content, clientId, replyTo }: NewMessage) {
  const original = replyTo
    ? await Message.findOne({ _id: replyTo, room: roomId, note: { $ne: true } })
      .populate<{ sender: Sender | null }>('sender', 'username')
      .lean()
    : null;
  if (replyTo && !original) throw new Rejected('The message you are replying to is gone');

  try {
    const doc = await Message.create({
      room: roomId,
      sender: user._id,
      content,
      clientId,
      ...(original && { replyTo: original._id })
    });
    const message = serialize({ ...doc.toObject(), sender: user, replyTo: original as never });
    return { message, created: true };
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const doc = await Message.findOne({ sender: user._id, clientId })
      .orFail()
      .populate<Populated>(withNames)
      .lean();
    return { message: serialize(doc), created: false };
  }
}

export async function saveNote(roomId: string, user: SessionUser, content: string) {
  const doc = await Message.create({ room: roomId, sender: user._id, content, note: true });
  return serialize({ ...doc.toObject(), sender: user, replyTo: null });
}

// Without a sender this changes anyone's message. Returns null if there is
// nothing to change, notes and deleted messages stay as they are.
async function change(
  where: { _id: string; room: string; sender?: string },
  update: object
) {
  const doc = await Message.findOneAndUpdate(
    { ...where, note: { $ne: true }, deleted: { $ne: true } },
    { ...update, $max: { change: new mongoose.Types.ObjectId() } },
    { returnDocument: 'after' }
  ).populate<Populated>(withNames).lean();
  return doc && serialize(doc);
}

export const editMessage = (roomId: string, messageId: string, user: SessionUser, content: string) =>
  change({ _id: messageId, room: roomId, sender: user._id }, { $set: { content, edited: true } });

// The row stays so replies and unread markers still have something to point at,
// but what it said is gone for good.
export const deleteMessage = (roomId: string, messageId: string, sender?: string) =>
  change({ _id: messageId, room: roomId, ...(sender && { sender }) }, {
    $set: { content: '', deleted: true },
    $unset: { edited: 1, replyTo: 1 }
  });
