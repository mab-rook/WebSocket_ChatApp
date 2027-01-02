import type { Types } from 'mongoose';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isDuplicateKey } from '../db.ts';
import { User } from '../models/User.ts';
import type { ChatServer } from '../sockets/server.ts';

const USERNAME = /^[A-Za-z0-9_]{3,20}$/;

// username[$ne]=x and friends arrive as something other than a plain string
function readCredentials(req: Request) {
  const { username, password }: Record<string, unknown> = req.body ?? {};
  return {
    username: typeof username === 'string' ? username : '',
    password: typeof password === 'string' ? password : ''
  };
}

function validate(username: string, password: string) {
  if (!USERNAME.test(username)) return 'Username must be 3 to 20 letters, numbers or underscores';
  if (password.length < 8) return 'Password must be at least 8 characters';
  // bcrypt ignores everything past 72 bytes
  if (Buffer.byteLength(password) > 72) return 'Password is too long';
  return null;
}

function signIn(
  req: Request,
  res: Response,
  next: NextFunction,
  user: { _id: Types.ObjectId; username: string }
) {
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.user = { _id: user._id.toString(), username: user.username };
    req.session.save((err) => (err ? next(err) : res.redirect('/')));
  });
}

export const registerForm: RequestHandler = (req, res) => {
  res.render('auth/register', { title: 'Register', error: null, username: '' });
};

export const loginForm: RequestHandler = (req, res) => {
  res.render('auth/login', { title: 'Login', error: null, username: '' });
};

export const register: RequestHandler = async (req, res, next) => {
  const { username, password } = readCredentials(req);
  const fail = (status: number, error: string) =>
    res.status(status).render('auth/register', { title: 'Register', error, username });

  const error = validate(username, password);
  if (error) return fail(400, error);

  try {
    const user = await User.create({ username, password });
    signIn(req, res, next, user);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    fail(409, 'That username is taken');
  }
};

export const login: RequestHandler = async (req, res, next) => {
  const { username, password } = readCredentials(req);
  const user = await User.findOne({ username });
  if (user && await user.comparePassword(password)) return signIn(req, res, next, user);
  res.status(401).render('auth/login', {
    title: 'Login',
    error: 'Wrong username or password',
    username
  });
};

export const logout: RequestHandler = (req, res, next) => {
  const { id } = req.session;
  const io: ChatServer = req.app.get('io');
  req.session.destroy((err) => {
    if (err) return next(err);
    io.in(`session:${id}`).disconnectSockets();
    res.redirect('/auth/login');
  });
};
