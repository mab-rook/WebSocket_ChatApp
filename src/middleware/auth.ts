import type { RequestHandler } from 'express';

export const ensureAuth: RequestHandler = (req, res, next) => {
  if (req.session.user) return next();
  if (req.accepts(['html', 'json']) === 'json') {
    res.status(401).json({ error: 'Not logged in' });
    return;
  }
  res.redirect('/auth/login');
};

export const ensureGuest: RequestHandler = (req, res, next) => {
  if (req.session.user) return res.redirect('/');
  next();
};
