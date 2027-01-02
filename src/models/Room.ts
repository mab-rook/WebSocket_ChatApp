import mongoose from 'mongoose';

// An open room has a name. A direct chat has two members instead, and a pair
// built from their ids so the same two people can't end up with two chats.
const roomSchema = new mongoose.Schema({
  name: { type: String, trim: true, maxlength: 50 },
  members: {
    type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    default: undefined
  },
  pair: String,
  // for each member, by user id, the newest message from the other one they have seen
  lastRead: { type: Map, of: mongoose.Schema.Types.ObjectId }
}, { autoIndex: false });

roomSchema.index({ name: 1 }, { unique: true, sparse: true });
roomSchema.index({ pair: 1 }, { unique: true, sparse: true });
roomSchema.index({ members: 1 });

export const Room = mongoose.model('Room', roomSchema);
