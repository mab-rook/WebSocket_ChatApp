import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import type { Browser, BrowserContextOptions } from 'playwright-core';
import { io as connect, type Socket } from 'socket.io-client';
import { createServer } from '../src/app.ts';
import { User } from '../src/models/User.ts';
import type { ClientToServerEvents, ServerToClientEvents } from '../types/events.d.ts';

export type ChatSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
// without this, browsers that never asked for a camera hide their local address
export const callArgs = ['--disable-features=WebRtcHideLocalIpsWithMdns'];

// Chrome can simulate a camera, but that one gives up on a busy machine. This one
// draws its picture, and keeps every track to see whether it is let go of again.
export const camera = {
  content: `window.tracks = [];
    navigator.mediaDevices.getUserMedia = async ({ audio, video }) => {
      const stream = new MediaStream();
      if (audio) {
        const [track] = new AudioContext().createMediaStreamDestination().stream.getTracks();
        stream.addTrack(track);
      }
      if (video) {
        const canvas = document.createElement('canvas');
        const pen = canvas.getContext('2d');
        let hue = 0;
        setInterval(() => {
          pen.fillStyle = 'hsl(' + (hue += 7) + ' 80% 50%)';
          pen.fillRect(0, 0, canvas.width, canvas.height);
        }, 50);
        stream.addTrack(canvas.captureStream(20).getVideoTracks()[0]);
      }
      window.tracks.push(...stream.getTracks());
      return stream;
    };`
};

export type TestApp = Awaited<ReturnType<typeof startApp>>;

interface RequestOptions {
  cookie?: string;
  form?: Record<string, string>;
  accept?: string;
  headers?: Record<string, string>;
}

export async function eventually(check: () => Promise<void>) {
  const deadline = Date.now() + 20_000;
  while (true) {
    try {
      return await check();
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await sleep(100);
    }
  }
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

  // for tests that need more accounts than one visitor may register
  const signUp = async (username: string) => {
    await User.create({ username, password: 'password123' });
    return login(username);
  };

  // `listen` is for events the server sends right after connecting
  const open = (
    cookie?: string,
    listen?: (socket: ChatSocket) => void
  ) => new Promise<ChatSocket>((resolve, reject) => {
    const socket: ChatSocket = connect(url, {
      forceNew: true,
      reconnection: false,
      extraHeaders: cookie ? { cookie } : {}
    });
    listen?.(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });

  // signs up and lands on the home page
  const visit = async (browser: Browser, username: string, options: BrowserContextOptions = {}) => {
    const [name, value] = (await register(username)).split('=');
    const context = await browser.newContext({ baseURL: url, ...options });
    await context.addCookies([{ name, value, url }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto('/');
    return page;
  };

  const stop = async () => {
    await close();
    await stopMongo();
  };

  return { url, request, register, login, signUp, open, visit, stop };
}
