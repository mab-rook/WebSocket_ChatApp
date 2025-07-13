const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
  sender: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User' 
  },
  content: String,
  timestamp: { 
    type: Date, 
    default: Date.now 
  },
  room: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Room' 
  }
});

module.exports = mongoose.model('Message', messageSchema);