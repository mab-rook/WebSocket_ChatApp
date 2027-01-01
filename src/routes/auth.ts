import express, { type Request, type RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { login, loginForm, logout, register, registerForm } from '../controllers/authController.ts';
import { ensureGuest } from '../middleware/auth.ts';

const router = express.Router();

// Some hosts put a changing number of proxies in front of the app, which makes
// req.ip useless, and pass the visitor's address in a header of their own.
// Only set this where the host overwrites whatever the visitor sends.
function visitor(req: Request) {
  const header = process.env.CLIENT_IP_HEADER;
  return ipKeyGenerator((header && req.get(header)) || req.ip || '');
}

const tooMany: RequestHandler = (req, res) => {
  res.status(429).render('error', { message: 'Too many attempts, try again later' });
};

const loginLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: visitor,
  handler: tooMany
});

const accountLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  skipFailedRequests: true,
  keyGenerator: visitor,
  handler: tooMany
});

router.get('/login', ensureGuest, loginForm);
router.get('/register', ensureGuest, registerForm);
router.post('/register', loginLimit, accountLimit, register);
router.post('/login', loginLimit, login);
router.post('/logout', logout);

export default router;
