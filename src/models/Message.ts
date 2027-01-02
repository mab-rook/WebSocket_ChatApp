import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const messageSchema = new mongoose.Schema({
  sender: { type: ObjectId, ref: 'User', required: true },
  room: { type: ObjectId, ref: 'Room', required: true },
  content: { type: String, required: true },
  clientId: String,
  timestamp: { type: Date, required: true, default: Date.now },
  replyTo: { type: ObjectId, ref: 'Message' },
  note: Boolean,
  edited: Boolean,
  deleted: Boolean,
  // a new id for every edit or deletion, so they can be caught up on like messages
  change: ObjectId
});

messageSchema.index({ room: 1, _id: -1 });
messageSchema.index(
  { room: 1, change: 1 },
  { partialFilterExpression: { change: { $exists: true } } }
);

// Partial because messages saved before clientId was added don't have one.
messageSchema.index(
  { sender: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $exists: true } } }
);

export const Message = mongoose.model('Message', messageSchema);
