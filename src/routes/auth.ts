import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { login, loginForm, logout, register, registerForm } from '../controllers/authController.ts';
import { ensureGuest } from '../middleware/auth.ts';

const router = express.Router();

const loginLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  message: 'Too many attempts, try again later'
});

router.get('/login', ensureGuest, loginForm);
router.get('/register', ensureGuest, registerForm);
router.post('/register', loginLimit, register);
router.post('/login', loginLimit, login);
router.post('/logout', logout);

export default router;
