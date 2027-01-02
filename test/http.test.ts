import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import mongoose from 'mongoose';
import { Message } from '../src/models/Message.ts';
import { Room } from '../src/models/Room.ts';
import { User } from '../src/models/User.ts';
import type { ChatMessage, MessagePage } from '../types/events.d.ts';
import { startApp, type TestApp } from './helpers.ts';

let app: TestApp;
let cookie: string;

before(async () => {
  app = await startApp();
  cookie = await app.register('ada');
});
after(() => app?.stop());

test('pages and assets load', async () => {
  const paths = [
    '/auth/login', '/auth/register', '/style.css', '/icon.svg', '/fonts/inter.woff2',
    '/js/client/room.js', '/js/client/home.js', '/js/client/password.js', '/js/shared/avatar.js'
  ];
  for (const path of paths) assert.equal((await app.request(path)).status, 200, path);

  const home = await app.request('/', { cookie });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Press New to open the first one/);
});

test('guests are sent to login', async () => {
  for (const path of ['/', '/new']) {
    const page = await app.request(path);
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/auth/login');
  }

  const id = new mongoose.Types.ObjectId();
  const api = await app.request(`/room/${id}/messages`, { accept: 'application/json' });
  assert.equal(api.status, 401);
});

test('registration rejects bad input and taken names', async () => {
  const status = async (username: string, password: string) =>
    (await app.request('/auth/register', { form: { username, password } })).status;

  assert.equal(await status('a', 'password123'), 400);
  assert.equal(await status('<b>bob</b>', 'password123'), 400);
  assert.equal(await status('bob', 'short'), 400);
  assert.equal(await status('bob', 'x'.repeat(73)), 400);
  assert.equal(await status('ada', 'password123'), 409);
});

test('login needs the right password and ignores query operators', async () => {
  const login = (form: Record<string, string>) => app.request('/auth/login', { form });

  assert.equal((await login({ username: 'ada', password: 'password123' })).status, 302);
  assert.equal((await login({ username: 'ada', password: 'wrong-password' })).status, 401);
  assert.equal((await login({ 'username[$ne]': 'x', password: 'password123' })).status, 401);
});

test('usernames ignore case', async () => {
  const form = { username: 'ADA', password: 'password123' };
  assert.equal((await app.request('/auth/register', { form })).status, 409);
  assert.equal((await app.request('/auth/login', { form })).status, 302);
});

test('the password hash stays out of the session', async () => {
  const sessions = await mongoose.connection.collection('sessions').find().toArray();
  assert.ok(sessions.length);
  for (const { session } of sessions) assert.doesNotMatch(JSON.stringify(session), /\$2b\$/);
});

test('rooms can be created once per name', async () => {
  const create = (name: string) => app.request('/room', { cookie, form: { name } });

  const created = await create('general');
  assert.equal(created.status, 302);
  assert.equal((await app.request(created.headers.get('location')!, { cookie })).status, 200);
  assert.equal((await create('general')).status, 409);
  assert.equal((await create('   ')).status, 400);
});

test('unknown and malformed room ids give a 404', async () => {
  assert.equal((await app.request('/room/nope', { cookie })).status, 404);
  const id = new mongoose.Types.ObjectId();
  assert.equal((await app.request(`/room/${id}`, { cookie })).status, 404);
});

test('a direct chat is only visible to its two members', async () => {
  const bob = await app.register('bob');
  const eve = await app.register('eve');
  const start = (cookie: string, username: string) =>
    app.request('/room/direct', { cookie, form: { username } });

  const chat = (await start(cookie, 'bob')).headers.get('location')!;
  assert.match(chat, /^\/room\/[a-f0-9]{24}$/);
  assert.equal((await start(bob, 'Ada')).headers.get('location'), chat);

  const see = async (cookie: string) => ({
    page: (await app.request(chat, { cookie })).status,
    history: (await app.request(`${chat}/messages`, { cookie })).status,
    listed: (await (await app.request('/', { cookie })).text()).includes(chat)
  });
  assert.deepEqual(await see(cookie), { page: 200, history: 200, listed: true });
  assert.deepEqual(await see(bob), { page: 200, history: 200, listed: true });
  assert.deepEqual(await see(eve), { page: 404, history: 404, listed: false });

  assert.match(await (await app.request(chat, { cookie: bob })).text(), /<h1>ada<\/h1>/);
  assert.equal((await start(cookie, 'nobody')).status, 404);
  assert.equal((await start(cookie, 'ada')).status, 400);
  assert.equal((await app.request('/room/direct', { cookie, form: { 'username[$ne]': 'x' } })).status, 404);
});

test('two people starting the same chat at once share it', async () => {
  const [carol, dave] = await Promise.all([app.register('carol'), app.register('dave')]);
  const replies = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    app.request('/room/direct', i % 2
      ? { cookie: carol, form: { username: 'dave' } }
      : { cookie: dave, form: { username: 'carol' } })
  ));
  assert.equal(new Set(replies.map((res) => res.headers.get('location'))).size, 1);
});

test('history pages in both directions without gaps', async () => {
  const room = await Room.create({ name: 'history' });
  const sender = await User.findOne({ username: 'ada' }).orFail();
  await Message.insertMany(
    Array.from({ length: 120 }, (_, i) => ({
      room: room._id,
      sender: sender._id,
      content: String(i)
    }))
  );
  const page = async (query: string) => {
    const res = await app.request(`/room/${room._id}/messages?${query}`, { cookie });
    return await res.json() as MessagePage;
  };
  const contents = (messages: ChatMessage[]) => messages.map((m) => Number(m.content));
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

  const latest = await page('');
  assert.deepEqual(contents(latest.messages), range(70, 120));
  assert.equal(latest.hasMore, true);

  const middle = await page(`before=${latest.messages[0].id}`);
  assert.deepEqual(contents(middle.messages), range(20, 70));

  const first = await page(`before=${middle.messages[0].id}`);
  assert.deepEqual(contents(first.messages), range(0, 20));
  assert.equal(first.hasMore, false);

  const missed = await page(`after=${first.messages.at(-1)!.id}`);
  assert.deepEqual(contents(missed.messages), range(20, 70));
  assert.equal(missed.hasMore, true);

  const bad = await app.request(`/room/${room._id}/messages?before=x`, { cookie });
  assert.equal(bad.status, 400);
});

test('failed logins are limited per visitor', async () => {
  const attempt = async (headers: Record<string, string>) =>
    (await app.request('/auth/login', { headers, form: { username: 'nobody', password: 'x' } })).status;

  process.env.CLIENT_IP_HEADER = 'x-real-ip';
  try {
    for (let i = 0; i < 20; i++) assert.equal(await attempt({ 'x-real-ip': '203.0.113.1' }), 401);
    assert.equal(await attempt({ 'x-real-ip': '203.0.113.1' }), 429);
    assert.equal(await attempt({ 'x-real-ip': '203.0.113.2' }), 401);
  } finally {
    delete process.env.CLIENT_IP_HEADER;
  }
  assert.equal(await attempt({ 'x-real-ip': '203.0.113.1' }), 401);
});

test('new accounts are limited per visitor', async () => {
  const register = async (username: string) => (await app.request('/auth/register', {
    headers: { 'x-real-ip': '203.0.113.3' },
    form: { username, password: 'password123' }
  })).status;

  process.env.CLIENT_IP_HEADER = 'x-real-ip';
  try {
    for (let i = 0; i < 10; i++) assert.equal(await register(`visitor${i}`), 302);
    assert.equal(await register('visitor10'), 429);
  } finally {
    delete process.env.CLIENT_IP_HEADER;
  }
});
