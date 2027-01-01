import type { AddressInfo } from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { io as connect, type Socket } from 'socket.io-client';
import { createServer } from '../src/app.ts';
import type { ClientToServerEvents, ServerToClientEvents } from '../types/events.d.ts';

export type ChatSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
export type TestApp = Awaited<ReturnType<typeof startApp>>;

interface RequestOptions {
  cookie?: string;
  form?: Record<string, string>;
  accept?: string;
  headers?: Record<string, string>;
}

export async function startApp() {
  const mongo = await MongoMemoryServer.create();
  const stopMongo = async () => {
    await mongoose.disconnect();
    await mongo.stop();
  };

  await mongoose.connect(mongo.getUri('chat'));
  const { server, close } = await createServer({ sessionSecret: 'test' }).catch(async (err) => {
    await stopMongo();
    throw err;
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const request = (
    path: string,
    { cookie, form, accept = 'text/html', headers }: RequestOptions = {}
  ) => fetch(url + path, {
    method: form ? 'POST' : 'GET',
    redirect: 'manual',
    headers: {
      accept,
      ...headers,
      ...(cookie && { cookie }),
      ...(form && { 'content-type': 'application/x-www-form-urlencoded' })
    },
    body: form && new URLSearchParams(form).toString()
  });

  const enter = async (path: string, username: string) => {
    const res = await request(path, { form: { username, password: 'password123' } });
    return res.headers.getSetCookie()[0].split(';')[0];
  };
  const register = (username: string) => enter('/auth/register', username);
  const login = (username: string) => enter('/auth/login', username);

  const open = (cookie?: string) => new Promise<ChatSocket>((resolve, reject) => {
    const socket: ChatSocket = connect(url, {
      forceNew: true,
      reconnection: false,
      extraHeaders: cookie ? { cookie } : {}
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });

  const stop = async () => {
    await close();
    await stopMongo();
  };

  return { request, register, login, open, stop };
}
