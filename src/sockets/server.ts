import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import { Rejected } from '../errors.ts';
import type { ClientToServerEvents, Reply, ServerToClientEvents } from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';

interface SocketData {
  user: SessionUser;
}

export type ChatServer = Server<
  ClientToServerEvents, ServerToClientEvents, DefaultEventsMap, SocketData
>;
export type ChatSocket = Socket<
  ClientToServerEvents, ServerToClientEvents, DefaultEventsMap, SocketData
>;

// Keeps a throwing handler from taking the process down, and makes sure the
// client always hears back. Payloads are unknown because the event types only
// hold for our own client, anyone can send anything.
export function handle<T extends object>(
  fn: (payload: Record<string, unknown>) => T | Promise<T>
) {
  return async (payload: unknown, ack?: (reply: Reply<T>) => void) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      reply({ ok: true, ...(await fn((payload ?? {}) as Record<string, unknown>)) });
    } catch (err) {
      const expected = err instanceof Rejected;
      if (!expected) console.error(err);
      reply({ ok: false, error: expected ? err.message : 'Something went wrong' });
    }
  };
}
