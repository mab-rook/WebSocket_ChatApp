import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// An open room has a name and no members. A group has a title, which doesn't
// have to be unique, and members. A direct chat has two members, and a pair
// built from their ids so the same two people can't end up with two chats.
const roomSchema = new mongoose.Schema({
  name: { type: String, trim: true, maxlength: 50 },
  title: { type: String, trim: true, maxlength: 50 },
  // who made the room or group, and can delete what others write in it
  owner: { type: ObjectId, ref: 'User' },
  members: {
    type: [{ type: ObjectId, ref: 'User' }],
    default: undefined
  },
  pair: String,
  // for each member, by user id, the newest message from the others they have seen
  lastRead: { type: Map, of: ObjectId }
}, { autoIndex: false });

roomSchema.index({ name: 1 }, { unique: true, sparse: true });
roomSchema.index({ pair: 1 }, { unique: true, sparse: true });
roomSchema.index({ members: 1 });

export const Room = mongoose.model('Room', roomSchema);
