import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { type Types } from 'mongoose';
import { chromium, type Browser, type Page } from 'playwright-core';
import { Message } from '../src/models/Message.ts';
import { Room } from '../src/models/Room.ts';
import { User } from '../src/models/User.ts';
import { deleteMessage, editMessage } from '../src/services/messages.ts';
import { callArgs, camera, eventually } from './helpers.ts';

const root = path.join(import.meta.dirname, '..');
const password = 'password123';

let mongo: MongoMemoryServer;
let browser: Browser;
let server: ChildProcess;
let port: number;
let bobId: Types.ObjectId;

async function freePort() {
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

// The app runs as its own process so it can be killed like a real crash.
async function startServer() {
  server = spawn(process.execPath, ['src/index.ts'], {
    cwd: root,
    env: { ...process.env, MONGO_URI: mongo.getUri('chat'), SESSION_SECRET: 'test', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const ready = once(server.stdout!, 'data');
  const failed = once(server, 'exit').then(([code]) => {
    throw new Error(`Server exited with ${code} before it was ready`);
  });
  await Promise.race([ready, failed]);
}

async function killServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit');
  server.kill('SIGKILL');
  await exited;
}

async function openRoom(username: string, roomId: string) {
  const context = await browser.newContext({ baseURL: `http://127.0.0.1:${port}` });
  const page = await context.newPage();
  await page.addInitScript(camera);
  await page.goto('/auth/login');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.click('button[type=submit]');
  await page.waitForURL('/');
  await page.goto(`/room/${roomId}`);
  await connected(page);
  return page;
}

const status = (page: Page) => page.locator('#status').textContent();
const connected = (page: Page) => eventually(async () => assert.equal(await status(page), ''));
const shown = (page: Page) => page.locator('#messages li p').allTextContents();

async function say(page: Page, text: string) {
  await page.fill('#input', text);
  await page.press('#input', 'Enter');
}

async function stored(room: Types.ObjectId) {
  const docs = await Message.find({ room }).sort({ _id: 1 }).lean();
  return docs.map((doc) => doc.content);
}

// Straight into the database, so nobody in the room is told about them
function insert(room: Types.ObjectId, messages: { _id?: Types.ObjectId; content: string }[]) {
  return Message.insertMany(messages.map((message) => ({ ...message, room, sender: bobId })));
}

function idFrom(seconds: number, count: number) {
  const hex = seconds.toString(16).padStart(8, '0') + count.toString(16).padStart(16, '0');
  return new mongoose.Types.ObjectId(hex);
}

const numbered = (name: string, length: number) =>
  Array.from({ length }, (_, i) => `${name} ${i}`);

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('chat'));
  port = await freePort();
  await startServer();
  await User.create({ username: 'ada', password });
  bobId = (await User.create({ username: 'bob', password }))._id;
  browser = await chromium.launch({ channel: 'chrome', args: callArgs });
});

after(async () => {
  await browser?.close();
  await killServer();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('a server crash loses nothing and duplicates nothing', async () => {
  const room = await Room.create({ name: 'crash' });
  const [ada, bob] = await Promise.all([openRoom('ada', room.id), openRoom('bob', room.id)]);
  await say(ada, 'before');
  await eventually(async () => assert.deepEqual(await shown(bob), ['before']));

  await killServer();
  await eventually(async () => assert.match(await status(ada) ?? '', /Connection lost/));
  await say(ada, 'offline 1');
  await say(ada, 'offline 2');
  assert.equal(await ada.locator('#pending li').count(), 2);

  // the first one shares its second with the last message seen but sorts below it
  const last = await Message.findOne({ content: 'before' }).orFail();
  const second = last._id.getTimestamp().getTime() / 1000;
  await insert(room._id, [
    { _id: idFrom(second, 1), content: 'same second' },
    ...numbered('missed', 60).map((content) => ({ content }))
  ]);
  await startServer();

  await eventually(async () => {
    const expected = await stored(room._id);
    assert.equal(expected.length, 64);
    assert.deepEqual(await shown(ada), expected);
    assert.deepEqual(await shown(bob), expected);
  });
  const mine = (await shown(bob)).filter((text) => text.startsWith('offline'));
  assert.deepEqual(mine, ['offline 1', 'offline 2']);
  assert.equal(await ada.locator('#pending li').count(), 0);
});

test('a live message during catch-up does not hide the ones still missing', async () => {
  const room = await Room.create({ name: 'catch-up' });
  const now = Math.floor(Date.now() / 1000);
  await insert(room._id, [{ _id: idFrom(now - 600, 0), content: 'first' }]);
  const [ada, bob] = await Promise.all([openRoom('ada', room.id), openRoom('bob', room.id)]);
  assert.deepEqual(await shown(bob), ['first']);

  await insert(room._id, numbered('missed', 120).map((content, i) => ({
    _id: idFrom(now - 300, i),
    content
  })));

  // let bob's second page fail, but only once a live message has come in
  let requests = 0;
  await bob.route('**/messages?after=*', async (route) => {
    requests += 1;
    if (requests !== 2) return route.continue();
    await connected(ada);
    await say(ada, 'live');
    await eventually(async () => assert.ok((await shown(bob)).includes('live')));
    await route.abort();
  });
  await killServer();
  await startServer();

  await eventually(async () => {
    assert.deepEqual(await shown(bob), ['first', ...numbered('missed', 120), 'live']);
  });
  assert.ok(requests > 3);
});

test('edits and deletions made while away are caught up on', async () => {
  const room = await Room.create({ name: 'changes' });
  const [first, second] = await insert(room._id, [{ content: 'typo' }, { content: 'secret' }]);
  const ada = await openRoom('ada', room.id);
  assert.deepEqual(await shown(ada), ['typo', 'secret']);

  await killServer();
  const bob = { _id: bobId.toString(), username: 'bob' };
  await editMessage(room.id, first.id, bob, 'fixed');
  await deleteMessage(room.id, second.id);
  await startServer();
  await eventually(async () => assert.deepEqual(await shown(ada), ['fixed', 'Message deleted']));
});

test('a call goes on while the server restarts', async () => {
  const room = await Room.create({ name: 'call' });
  const [ada, bob] = await Promise.all([openRoom('ada', room.id), openRoom('bob', room.id)]);
  const frames = () => ada.locator('.tile', { hasText: 'bob' }).locator('video')
    .evaluate((video) => video.getVideoPlaybackQuality().totalVideoFrames);
  await ada.click('#call-button');
  await ada.click('#call-menu [data-kind=video]');
  await bob.click('#call-bar button');
  await eventually(async () => assert.ok(await frames() > 0));

  await killServer();
  await eventually(async () => assert.match(await status(ada) ?? '', /Connection lost/));
  const before = await frames();
  await eventually(async () => assert.ok(await frames() > before + 5));
  await startServer();
  await Promise.all([connected(ada), connected(bob)]);

  // the new server knows about the call again, so hanging up reaches the other
  const carol = await openRoom('bob', room.id);
  await carol.locator('#call-bar', { hasText: 'ada' }).waitFor();
  await bob.click('[data-do=leave]');
  await eventually(async () => assert.equal(await ada.locator('.tile').count(), 1));
});
