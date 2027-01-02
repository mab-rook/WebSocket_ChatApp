import type { io as connect, Socket } from 'socket.io-client';
import type { ClientToServerEvents, Reply, ServerToClientEvents } from '../types/events.d.ts';

// comes from the /socket.io/socket.io.js script tag
declare const io: typeof connect;

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io();

// socket.io only reconnects by itself when the server didn't hang up
socket.on('disconnect', (reason) => {
  if (reason === 'io server disconnect') socket.connect();
});

socket.on('connect_error', (err) => {
  if (err.message === 'unauthorized') location.href = '/auth/login';
});

// Turns a missing answer into a refusal, so there is one kind of failure to handle
export async function attempt<T>(answer: Promise<Reply<T>>): Promise<Reply<T>> {
  try {
    return await answer;
  } catch {
    return { ok: false, error: 'No connection, try again' };
  }
}

export function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
