import type { io as connect, Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '../types/events.d.ts';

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
