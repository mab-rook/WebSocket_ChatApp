import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
  sender: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  room: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    required: true
  },
  content: { type: String, required: true },
  clientId: String,
  timestamp: {
    type: Date,
    required: true,
    default: Date.now
  }
});

messageSchema.index({ room: 1, _id: -1 });

// Partial because messages saved before clientId was added don't have one.
messageSchema.index(
  { sender: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $exists: true } } }
);

export const Message = mongoose.model('Message', messageSchema);
