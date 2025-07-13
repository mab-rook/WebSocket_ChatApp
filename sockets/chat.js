//const Message = require('../models/Message.js')
const Room = require('../models/Room');
const User = require('../models/User');

module.exports = (io) => {
  io.on('connection', (socket) => {
    const session = socket.request.session;
    const user = session?.user;

    if (!user) return;

    socket.on('join-room', async (roomId) => {
      socket.join(roomId);
    });

    socket.on('private-message', async ({ roomId, message }) => {
      if (!message || !roomId) return;

      // Save message to DB
      const userDoc = await User.findById(user._id);
      const newMsg = new Message({
        sender: user._id,
        content: message,
        room: roomId
      });
      await newMsg.save();

      await Room.findByIdAndUpdate(roomId, {
        $push: { messages: newMsg._id }
      });

      io.to(roomId).emit('private-message', {
        user: user.username,
        message
      });
    });
  });
};