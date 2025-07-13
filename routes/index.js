const express = require('express');
const router = express.Router();
const chatController = require('../controllers/chatController');
const { ensureAuth } = require('../middleware/auth');

// Home
router.get('/', ensureAuth, chatController.home);

module.exports = router;