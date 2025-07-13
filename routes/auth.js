const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { ensureGuest } = require('../middleware/auth');

//Login & Register Pages
router.get('/login', ensureGuest, (req, res) => res.render('auth/login'));
router.get('/register', ensureGuest, (req, res) => res.render('auth/register'));

//Login & Register
router.post('/register', authController.register);
router.post('/login', authController.login);


router.get('/logout', authController.logout);

module.exports = router;
