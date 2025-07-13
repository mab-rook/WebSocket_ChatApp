const express = require('express');
const router = express.Router();
const chatController = require('../controllers/chatController');
const { ensureAuth } = require('../middleware/auth');

router.get('/:id', ensureAuth, chatController.room);

module.exports = router;
