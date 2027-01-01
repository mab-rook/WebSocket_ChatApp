import type { Types } from 'mongoose';
import { isDuplicateKey } from '../db.ts';
import { Message } from '../models/Message.ts';
import type { ChatMessage, MessagePage } from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';

export const PAGE_SIZE = 50;
export const MAX_LENGTH = 2000;

interface StoredMessage {
  _id: Types.ObjectId;
  room: Types.ObjectId;
  content: string;
  timestamp: Date;
}

interface NewMessage {
  roomId: string;
  user: SessionUser;
  content: string;
  clientId: string;
}

function serialize(doc: StoredMessage, username: string): ChatMessage {
  return {
    id: doc._id.toString(),
    roomId: doc.room.toString(),
    user: username,
    content: doc.content,
    timestamp: doc.timestamp.toISOString()
  };
}

// Returns a page in reading order. `before` pages back through history,
// `after` catches a client up on what it missed.
export async function getPage(
  roomId: string,
  { before, after }: { before?: string; after?: string } = {}
): Promise<MessagePage> {
  const forward = Boolean(after && !before);
  const range = before ? { _id: { $lt: before } } : after ? { _id: { $gt: after } } : {};

  const docs = await Message.find({ room: roomId, ...range })
    .sort({ _id: forward ? 1 : -1 })
    .limit(PAGE_SIZE + 1)
    .populate<{ sender: { username: string } | null }>('sender', 'username')
    .lean();

  const hasMore = docs.length > PAGE_SIZE;
  if (hasMore) docs.pop();
  if (!forward) docs.reverse();

  return {
    messages: docs.map((doc) => serialize(doc, doc.sender?.username ?? 'deleted user')),
    hasMore
  };
}

// A client that never got its ack sends the same clientId again,
// in that case hand back the message we already have.
export async function saveMessage({ roomId, user, content, clientId }: NewMessage) {
  try {
    const doc = await Message.create({ room: roomId, sender: user._id, content, clientId });
    return { message: serialize(doc, user.username), created: true };
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const doc = await Message.findOne({ sender: user._id, clientId }).orFail().lean();
    return { message: serialize(doc, user.username), created: false };
  }
}
