import path from 'node:path';
import http from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import session from 'express-session';
import { MongoStore } from 'connect-mongo';
import expressLayouts from 'express-ejs-layouts';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { Server } from 'socket.io';
import { avatar } from '../shared/avatar.ts';
import { Message } from './models/Message.ts';
import { Room } from './models/Room.ts';
import { User } from './models/User.ts';
import authRoutes from './routes/auth.ts';
import indexRoutes from './routes/index.ts';
import roomRoutes from './routes/room.ts';
import { setupChat } from './sockets/chat.ts';
import type { ChatServer } from './sockets/server.ts';

const root = path.join(import.meta.dirname, '..');
const production = process.env.NODE_ENV === 'production';
const WEEK = 7 * 24 * 60 * 60 * 1000;

const handleError: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).render('error', {
    message: status >= 500 ? 'Something went wrong' : err.message
  });
};

export async function createServer({ sessionSecret }: { sessionSecret: string }) {
  // The unique indexes have to exist before the first write. Syncing also drops
  // the ones older versions left behind. Usernames used to be case sensitive,
  // so that index is built first: if two names clash we stop here, with the old
  // index still in place.
  await User.createIndexes();
  await Promise.all([User.syncIndexes(), Room.syncIndexes(), Message.init()]);

  const app = express();
  const server = http.createServer(app);
  const io: ChatServer = new Server(server, { maxHttpBufferSize: 64 * 1024 });

  const sessionMiddleware = session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({ client: mongoose.connection.getClient() }),
    cookie: { httpOnly: true, sameSite: 'lax', secure: production, maxAge: WEEK }
  });

  if (production) app.set('trust proxy', 1);
  app.set('io', io);
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.set('layout', 'layout');
  app.locals.avatar = avatar;

  app.use(helmet({
    contentSecurityPolicy: {
      directives: { upgradeInsecureRequests: production ? [] : null }
    }
  }));
  app.use(express.static(path.join(root, 'public')));
  app.use(express.urlencoded({ extended: false }));
  app.use(sessionMiddleware);
  app.use(expressLayouts);
  app.use((req, res, next) => {
    res.locals.user = req.session.user || null;
    next();
  });

  app.use('/', indexRoutes);
  app.use('/auth', authRoutes);
  app.use('/room', roomRoutes);

  app.use((req, res) => {
    res.status(404).render('error', { message: 'Page not found' });
  });
  app.use(handleError);

  io.engine.use(sessionMiddleware);
  app.set('addNote', setupChat(io).addNote);

  // The callback fires once open requests are done, the promise io.close()
  // returns doesn't wait for them.
  const close = () => new Promise<void>((resolve) => {
    io.close(() => resolve());
  });

  return { server, close };
}
