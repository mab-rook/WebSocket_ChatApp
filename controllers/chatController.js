const Room = require('../models/Room');
const Message = require('../models/Message');

exports.home = async (req, res) => {
  const rooms = await Room.find({});
  res.render('chat/index', {
    user: req.session.user,
    rooms
  });
};

exports.room = async (req, res) => {
  const room = await Room.findById(req.params.id).populate('messages');
  res.render('chat/room', {
    user: req.session.user,
    room
  });
};
