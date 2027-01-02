import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Socket } from 'socket.io-client';
import { Message } from '../src/models/Message.ts';
import { Room } from '../src/models/Room.ts';
import { iceServers } from '../src/services/ice.ts';
import type { CallKind, CallState, ServerToClientEvents } from '../types/events.d.ts';
import { eventually, startApp, type ChatSocket, type TestApp } from './helpers.ts';

let app: TestApp;
let count = 0;

before(async () => {
  app = await startApp();
});
after(() => app?.stop());

const next = <E extends keyof ServerToClientEvents>(
  socket: ChatSocket,
  event: E,
  wanted: (value: Parameters<ServerToClientEvents[E]>[0]) => boolean = () => true
) => new Promise<Parameters<ServerToClientEvents[E]>[0]>((resolve) => {
  (socket as Socket).on(event as string, function check(value) {
    if (!wanted(value)) return;
    (socket as Socket).off(event as string, check);
    resolve(value);
  });
});

async function signUp(name: string) {
  const username = `${name}${++count}`;
  const cookie = await app.signUp(username);
  return { username, cookie, peer: randomBytes(16).toString('hex'), socket: await app.open(cookie) };
}
type Person = Awaited<ReturnType<typeof signUp>>;

const off = { mic: true, camera: false, screen: false };
const call = ({ socket, peer }: Person, roomId: string, start?: CallKind, more = {}) =>
  socket.timeout(5000).emitWithAck('call-join', { roomId, peer, start, ...off, ...more });

const directChat = async (a: Person, b: Person) =>
  (await app.request('/room/direct', { cookie: a.cookie, form: { username: b.username } }))
    .headers.get('location')!.split('/').at(-1)!;

const peers = (call: CallState) => call.people.map(({ peer }) => peer);

const notes = async (room: string) =>
  (await Message.find({ room, note: true }).sort({ _id: 1 }).lean()).map(({ content }) => content);

test('a call rings for the other person until they pick up', { timeout: 30_000 }, async () => {
  const [ada, bob, eve] = [await signUp('ada'), await signUp('bob'), await signUp('eve')];
  const roomId = await directChat(ada, bob);
  let leaked = false;
  for (const event of ['call', 'call-ring'] as const) eve.socket.on(event, () => { leaked = true; });

  const ring = next(bob.socket, 'call-ring');
  const started = await call(ada, roomId, 'video');
  assert.ok(started.ok && started.ice.length);
  assert.deepEqual(await ring, { roomId, name: ada.username, from: ada.username, kind: 'video' });

  // it also rings on a page opened in the meantime
  let late: Promise<unknown>;
  const tab = await app.open(bob.cookie, (socket) => { late = next(socket, 'call-ring'); });
  await late!;

  const quiet = [next(bob.socket, 'call-ring-end'), next(tab, 'call-ring-end')];
  const answered = await call(bob, roomId);
  assert.ok(answered.ok);
  assert.deepEqual(peers(answered.call), [ada.peer, bob.peer]);
  await Promise.all(quiet);

  assert.equal((await call(eve, roomId)).ok, false);
  const over = next(ada.socket, 'call', ({ call }) => !call);
  bob.socket.emit('call-leave', { roomId, peer: bob.peer });
  await over;
  await eventually(async () => assert.deepEqual(await notes(roomId), ['started a video call, under a minute']));
  assert.equal(leaked, false);
  for (const socket of [ada.socket, bob.socket, eve.socket, tab]) socket.close();
});

test('a declined call ends and is noted as not answered', { timeout: 30_000 }, async () => {
  const [ada, bob] = [await signUp('ada'), await signUp('bob')];
  const roomId = await directChat(ada, bob);
  const ring = next(bob.socket, 'call-ring');
  await call(ada, roomId, 'voice');
  await ring;
  const declined = next(ada.socket, 'call-declined');
  const over = next(ada.socket, 'call', ({ call }) => !call);
  const missed = next(bob.socket, 'chats', ([chat]) => chat?.last?.text === `${ada.username} called, no answer`);
  bob.socket.emit('call-decline', { roomId });
  assert.equal((await declined).user, bob.username);
  await over;
  assert.equal((await missed)[0].unread, 1);
  assert.equal((await call(bob, roomId)).ok, false);
  ada.socket.close();
  bob.socket.close();
});

test('signals only go between people in the same call', { timeout: 30_000 }, async () => {
  const [ada, bob, eve] = [await signUp('ada'), await signUp('bob'), await signUp('eve')];
  const roomId = (await Room.create({ name: `signals ${count}` })).id;
  await call(ada, roomId, 'video');
  await call(bob, roomId);
  const heard: string[] = [];
  for (const { socket } of [ada, bob]) socket.on('call-signal', ({ from }) => heard.push(from));
  const signal = ({ socket }: Person, peer: string, to: string) =>
    (socket as Socket).timeout(5000).emitWithAck('call-signal', { roomId, peer, to, signal: { round: 1 } });

  assert.equal((await signal(eve, eve.peer, ada.peer)).ok, false);
  assert.equal((await signal(eve, bob.peer, ada.peer)).ok, false);
  // taking over someone's place does not work either
  assert.equal((await call({ ...eve, peer: bob.peer }, roomId)).ok, false);
  assert.ok((await signal(bob, bob.peer, ada.peer)).ok);
  await eventually(async () => assert.deepEqual(heard, [bob.peer]));
  for (const { socket } of [ada, bob, eve]) socket.close();
});

test('a dropped connection keeps its place, a second tab takes it over', { timeout: 30_000 }, async () => {
  const [ada, bob] = [await signUp('ada'), await signUp('bob')];
  const roomId = await directChat(ada, bob);
  await call(ada, roomId, 'voice');
  await call(bob, roomId);

  bob.socket.close();
  bob.socket = await app.open(bob.cookie);
  const back = await call(bob, roomId, 'voice', { rejoin: true });
  assert.ok(back.ok);
  assert.deepEqual(peers(back.call), [ada.peer, bob.peer]);

  const tab = { ...bob, peer: randomBytes(16).toString('hex'), socket: await app.open(bob.cookie) };
  const moved = await call(tab, roomId);
  assert.ok(moved.ok);
  assert.deepEqual(peers(moved.call), [ada.peer, tab.peer]);
  for (const { socket } of [ada, bob, tab]) socket.close();
});

test('a call holds six people, a stream one host and ten viewers', { timeout: 30_000 }, async () => {
  const people = await Promise.all(Array.from({ length: 12 }, () => signUp('p')));
  const [first, ...rest] = people;
  const [full, live] = await Promise.all(['full', 'live'].map((name) => Room.create({ name: `${name} ${count}` })));

  await call(first, full.id, 'voice');
  const joined = await Promise.all(rest.slice(0, 6).map((person) => call(person, full.id)));
  assert.equal(joined.filter(({ ok }) => ok).length, 5);

  await call(first, live.id, 'live');
  assert.equal((await call(rest[0], live.id, 'live')).ok, false);
  const watching = await Promise.all(rest.map((person) => call(person, live.id)));
  assert.equal(watching.filter(({ ok }) => ok).length, 10);
  const [one, two] = rest;
  const between = await (one.socket as Socket).timeout(5000)
    .emitWithAck('call-signal', { roomId: live.id, peer: one.peer, to: two.peer, signal: {} });
  assert.equal(between.ok, false);

  // the stream ends with whoever was streaming
  const over = next(one.socket, 'call', ({ roomId, call }) => roomId === live.id && !call);
  first.socket.emit('call-leave', { roomId: live.id, peer: first.peer });
  await over;
  for (const { socket } of people) socket.close();
});

test('someone removed from a group is out of its call too', { timeout: 30_000 }, async () => {
  const [ada, bob, eve] = [await signUp('ada'), await signUp('bob'), await signUp('eve')];
  const res = await app.request('/room/group', {
    cookie: ada.cookie, form: { title: 'Calls', people: `${bob.username} ${eve.username}` }
  });
  const roomId = res.headers.get('location')!.split('/').at(-1)!;
  await ada.socket.timeout(5000).emitWithAck('join-room', { roomId });
  await call(ada, roomId, 'voice');
  await call(bob, roomId);
  await call(eve, roomId);
  const out = next(eve.socket, 'call', ({ call }) => !call);
  const left = next(bob.socket, 'call', ({ call }) => call?.people.length === 2);
  await ada.socket.timeout(5000).emitWithAck('remove-member', { roomId, username: eve.username });
  await Promise.all([out, left]);
  assert.equal((await call(eve, roomId)).ok, false);
  for (const { socket } of [ada, bob, eve]) socket.close();
});

test('relay servers come from Cloudflare if there is a key', async (t) => {
  const stun = await iceServers();
  const relay = [{ urls: ['turn:example.com'], username: 'a', credential: 'b' }];
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ iceServers: relay }, { status: 201 }));
  process.env.TURN_KEY_ID = 'id';
  process.env.TURN_KEY_TOKEN = 'token';
  try {
    assert.deepEqual(await iceServers(), relay);
    // a call without a relay is better than no call
    t.mock.method(console, 'error', () => {});
    request.mock.mockImplementation(async () => new Response('', { status: 500 }));
    assert.deepEqual(await iceServers(), stun);
  } finally {
    delete process.env.TURN_KEY_ID;
    delete process.env.TURN_KEY_TOKEN;
  }
});
