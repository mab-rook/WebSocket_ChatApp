import type { Session, SessionData } from 'express-session';

export interface SessionUser {
  _id: string;
  username: string;
}

declare module 'express-session' {
  interface SessionData {
    user: SessionUser;
  }
}

// Socket.IO hands us the raw request, with the session middleware already run
declare module 'http' {
  interface IncomingMessage {
    session: Session & Partial<SessionData>;
  }
}
