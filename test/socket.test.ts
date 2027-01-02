import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { Message } from '../src/models/Message.ts';
import { Room } from '../src/models/Room.ts';
import { User } from '../src/models/User.ts';
import type { ChatSummary, ServerToClientEvents } from '../types/events.d.ts';
import type { Socket } from 'socket.io-client';
import { startApp, type ChatSocket, type TestApp } from './helpers.ts';

let app: TestApp;
let cookies: { ada: string; bob: string };
let roomId: string;
let ada: ChatSocket;
let bob: ChatSocket;
let count = 0;

// for payloads the types would not let through
const untyped = (socket: ChatSocket) => socket as Socket;

const next = <E extends keyof ServerToClientEvents>(socket: ChatSocket, event: E) =>
  new Promise<Parameters<ServerToClientEvents[E]>[0]>((resolve) => {
    untyped(socket).once(event as string, resolve);
  });

async function directChat() {
  const [a, b] = await User.find({ username: { $in: ['ada', 'bob'] } });
  return (await Room.create({ members: [a._id, b._id], pair: `test ${count}` })).id as string;
}

// waits until the server reports this count for the current room
const unread = (socket: ChatSocket, expected: number) => new Promise<void>((resolve) => {
  socket.on('chats', function check(chats) {
    if (chats.find((chat) => chat.id === roomId)?.unread !== expected) return;
    socket.off('chats', check);
    resolve();
  });
});

const join = (socket: ChatSocket) => socket.timeout(5000).emitWithAck('join-room', { roomId });
const send = (socket: ChatSocket, content: string, clientId = `id-${++count}`) =>
  socket.timeout(5000).emitWithAck('send-message', { roomId, content, clientId });

before(async () => {
  app = await startApp();
});
after(() => app?.stop());

beforeEach(async () => {
  // new accounts every time, because the message limit is counted per user
  await User.deleteMany();
  await User.create(['ada', 'bob'].map((username) => ({ username, password: 'password123' })));
  cookies = { ada: await app.login('ada'), bob: await app.login('bob') };
  roomId = (await Room.create({ name: `room ${++count}` })).id;
  [ada, bob] = await Promise.all([app.open(cookies.ada), app.open(cookies.bob)]);
});
afterEach(() => {
  ada?.close();
  bob?.close();
});

test('sockets without a session are refused', async () => {
  await assert.rejects(app.open(), /unauthorized/);
});

test('a message is stored, acked and sent to the others', async () => {
  await Promise.all([join(ada), join(bob)]);
  const received = next(bob, 'message');
  const reply = await send(ada, '  <b>hi</b>  ');

  assert.ok(reply.ok);
  const { message } = reply;
  assert.equal(message.user, 'ada');
  assert.equal(message.content, '<b>hi</b>');
  assert.deepEqual(await received, message);
  assert.equal(await Message.countDocuments({ room: roomId }), 1);
});

test('resending the same message does not duplicate it', async () => {
  await Promise.all([join(ada), join(bob)]);
  const received: string[] = [];
  bob.on('message', (message) => received.push(message.content));

  const [first, second] = await Promise.all([
    send(ada, 'once', 'same'),
    send(ada, 'once', 'same')
  ]);
  await send(ada, 'next');
  await send(bob, 'flush');

  assert.ok(first.ok && second.ok);
  assert.equal(first.message.id, second.message.id);
  assert.deepEqual(received, ['once', 'next']);
  assert.equal(await Message.countDocuments({ room: roomId, content: 'once' }), 1);
});

test('you have to join a real room before sending', async () => {
  assert.equal((await send(ada, 'hi')).ok, false);
  const reply = await ada.timeout(5000).emitWithAck('join-room', { roomId: 'nope' });
  assert.deepEqual(reply, { ok: false, error: 'Room not found' });
  assert.equal(await Message.countDocuments({ room: roomId }), 0);
});

test('bad payloads are rejected and the server keeps running', async () => {
  await join(ada);
  const raw = untyped(ada);
  raw.emit('send-message');
  raw.emit('send-message', null, 'not a function');
  raw.emit('typing', { roomId });
  assert.equal((await send(ada, '   ')).ok, false);
  const operator = { roomId, content: { $gt: '' }, clientId: 'operator' };
  assert.equal((await raw.timeout(5000).emitWithAck('send-message', operator)).ok, false);
  assert.equal((await send(ada, 'x'.repeat(2001))).ok, false);
  assert.equal((await send(ada, 'still here')).ok, true);
});

test('messages sent at the same moment keep their order', async () => {
  const dora = await app.open(await app.signUp('dora'));
  await join(dora);
  const texts = Array.from({ length: 8 }, (_, i) => `line ${i}`);
  const heard: string[] = [];
  await join(ada);
  ada.on('message', ({ content }) => heard.push(content));
  await Promise.all(texts.map((text) => send(dora, text)));
  ada.off('message');
  dora.close();
  const stored = await Message.find({ room: roomId, content: /^line/ }).sort({ _id: 1 });
  assert.deepEqual(stored.map(({ content }) => content), texts);
  assert.deepEqual(heard, texts);
});

test('flooding a room is throttled', async () => {
  const carol = await app.open(await app.register('carol'));
  await join(carol);
  const replies = await Promise.all(Array.from({ length: 12 }, (_, i) => send(carol, `${i}`)));
  carol.close();
  assert.equal(replies.filter((reply) => reply.ok).length, 10);
  const last = replies.at(-1)!;
  assert.ok(!last.ok);
  assert.match(last.error, /too fast/);

  // a second connection doesn't get a fresh allowance
  const again = await app.open(await app.login('carol'));
  await join(again);
  assert.equal((await send(again, 'hi')).ok, false);
  again.close();
});

test('outsiders can not join, write to or hear a direct chat', async () => {
  roomId = await directChat();
  const eve = await app.open(await app.register('eve'));
  const heard: string[] = [];
  eve.on('message', (message) => heard.push(message.content));

  assert.deepEqual(await join(eve), { ok: false, error: 'Room not found' });
  assert.equal((await send(eve, 'let me in')).ok, false);

  await Promise.all([join(ada), join(bob)]);
  const received = next(bob, 'message');
  assert.ok((await send(ada, 'secret')).ok);
  assert.equal((await received).content, 'secret');
  assert.ok(!(await send(eve, 'still here')).ok);
  assert.deepEqual(heard, []);
  eve.close();
});

test('unread messages are counted until they are read', { timeout: 30_000 }, async () => {
  roomId = await directChat();
  await join(ada);

  // bob only has the home page open
  let counted = unread(bob, 2);
  const first = await send(ada, 'one');
  const second = await send(ada, 'two');
  assert.ok(first.ok && second.ok);
  await counted;

  // a second tab gets the same count when it connects, and both hear when it is read
  let greeted: Promise<void>;
  const tab = await app.open(cookies.bob, (socket) => { greeted = unread(socket, 2); });
  await greeted!;
  await join(tab);
  const read = (messageId: string) =>
    (untyped(tab).timeout(5000).emitWithAck('read', { roomId, messageId }));

  counted = unread(bob, 1);
  assert.ok((await read(first.message.id)).ok);
  await counted;
  const cleared = Promise.all([unread(bob, 0), unread(tab, 0)]);
  await read(second.message.id);
  await cleared;

  // a slower tab reporting an older message doesn't bring it back
  await read(first.message.id);
  counted = unread(bob, 1);
  await send(ada, 'three');
  await counted;
  tab.close();
});

test('your own messages and open rooms are not counted', { timeout: 30_000 }, async () => {
  const open = roomId;
  await Promise.all([join(ada), join(bob)]);
  await send(ada, 'to everyone');
  roomId = await directChat();
  await join(ada);
  // your other tabs need the preview as well
  const told = new Promise<void>((resolve) => {
    ada.on('chats', (chats) => chats[0]?.last?.text === 'You: to bob' && resolve());
  });
  const sent = await send(ada, 'to bob');
  assert.ok(sent.ok);
  await told;

  const lists = await Promise.all([cookies.ada, cookies.bob].map(async (cookie) => {
    let greeting: Promise<ChatSummary[]>;
    const socket = await app.open(cookie, (socket) => { greeting = next(socket, 'chats'); });
    const chats = await greeting!;
    socket.close();
    assert.ok(!chats.some((chat) => chat.id === open));
    return chats.find((chat) => chat.id === roomId);
  }));
  const { timestamp } = sent.message;
  assert.deepEqual(lists, [
    { id: roomId, name: 'bob', kind: 'direct', unread: 0, last: { text: 'You: to bob', timestamp } },
    { id: roomId, name: 'ada', kind: 'direct', unread: 1, last: { text: 'to bob', timestamp } }
  ]);
});

test('only messages from a chat you are in can be marked as read', async () => {
  await join(ada);
  const elsewhere = await send(ada, 'in an open room');
  assert.ok(elsewhere.ok);
  roomId = await directChat();
  await join(ada);
  const message = await send(ada, 'hi');
  assert.ok(message.ok);

  const read = (messageId: unknown) => untyped(bob).timeout(5000).emitWithAck('read', { roomId, messageId });
  assert.deepEqual(await read(message.message.id), { ok: false, error: 'Join the room first' });
  await join(bob);
  assert.equal((await read({ $gt: '' })).ok, false);
  await read(elsewhere.message.id);
  await read('f'.repeat(24));
  assert.equal((await Room.findById(roomId).orFail()).lastRead, undefined);
  await read(message.message.id);
  assert.equal((await Room.findById(roomId).orFail()).lastRead?.size, 1);
});

test('a socket closes when its session runs out', { timeout: 30_000 }, async () => {
  const cookie = await app.register('dave');
  const sessions = mongoose.connection.collection<{ session: string }>('sessions');
  const stored = await sessions.findOne({ session: /"dave"/ });
  const session = JSON.parse(stored!.session);
  session.cookie.originalMaxAge = 500;
  session.cookie.expires = new Date(Date.now() + 500);
  await sessions.updateOne({ _id: stored!._id }, { $set: { session: JSON.stringify(session) } });

  const dave = await app.open(cookie);
  const closed = new Promise((resolve) => dave.once('disconnect', resolve));
  assert.equal(await closed, 'io server disconnect');
});

test('the user list follows joins and disconnects', async () => {
  await join(ada);
  const joined = next(ada, 'room-users');
  await join(bob);
  assert.deepEqual(await joined, ['ada', 'bob']);

  const left = next(ada, 'room-users');
  bob.close();
  assert.deepEqual(await left, ['ada']);
});

test('typing goes to everyone else in the room', async () => {
  await Promise.all([join(ada), join(bob)]);
  const typing = next(bob, 'typing');
  ada.emit('typing', roomId);
  assert.equal(await typing, 'ada');
});

test('logging out closes the sockets of that session', async () => {
  const cookie = await app.register('frank');
  const frank = await app.open(cookie);
  const closed = new Promise((resolve) => frank.once('disconnect', resolve));
  await app.request('/auth/logout', { cookie, form: {} });
  assert.equal(await closed, 'io server disconnect');
  await assert.rejects(app.open(cookie), /unauthorized/);
});
