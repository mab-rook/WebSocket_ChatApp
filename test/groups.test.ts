import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Socket } from 'socket.io-client';
import { Message } from '../src/models/Message.ts';
import { Room } from '../src/models/Room.ts';
import type { ChatMessage, MessagePage, ServerToClientEvents } from '../types/events.d.ts';
import { startApp, type ChatSocket, type TestApp } from './helpers.ts';

let app: TestApp;
let count = 0;

before(async () => {
  app = await startApp();
});
after(() => app?.stop());

const next = <E extends keyof ServerToClientEvents>(socket: ChatSocket, event: E) =>
  new Promise<Parameters<ServerToClientEvents[E]>[0]>((resolve) => {
    (socket as Socket).once(event as string, resolve);
  });

// New accounts for every test, because the message limit is counted per user
async function signUp<N extends string>(...names: N[]) {
  count += 1;
  const people = await Promise.all(names.map(async (name) => {
    const username = `${name}${count}`;
    const cookie = await app.signUp(username);
    return [name, { username, cookie, socket: await app.open(cookie) }] as const;
  }));
  return Object.fromEntries(people) as Record<N, { username: string; cookie: string; socket: ChatSocket }>;
}

const close = (people: Record<string, { socket: ChatSocket }>) =>
  Object.values(people).forEach(({ socket }) => socket.close());

const join = (socket: ChatSocket, roomId: string) =>
  socket.timeout(5000).emitWithAck('join-room', { roomId });

async function say(socket: ChatSocket, roomId: string, content: string, replyTo?: string) {
  const reply = await socket.timeout(5000).emitWithAck('send-message', {
    roomId, content, clientId: `id-${++count}`, replyTo
  });
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.message;
}

const makeGroup = (cookie: string, title: string, people: string) =>
  app.request('/room/group', { cookie, form: { title, people } });
const idOf = (res: Response) => res.headers.get('location')!.split('/').at(-1)!;

test('only the author can edit a message, and everyone sees it', async () => {
  const people = await signUp('ada', 'bob');
  const { ada, bob } = people;
  const roomId = (await Room.create({ name: `edit ${count}` })).id;
  await Promise.all([join(ada.socket, roomId), join(bob.socket, roomId)]);
  const message = await say(ada.socket, roomId, 'helo');
  const edit = (socket: ChatSocket, content: string) => socket.timeout(5000)
    .emitWithAck('edit-message', { roomId, messageId: message.id, content });

  assert.deepEqual(await edit(bob.socket, 'mine now'), { ok: false, error: 'You can not edit that message' });
  assert.equal((await edit(ada.socket, '  ')).ok, false);

  const seen = next(bob.socket, 'message-changed');
  const reply = await edit(ada.socket, 'hello');
  assert.ok(reply.ok);
  assert.deepEqual(await seen, reply.message);
  assert.equal(reply.message.content, 'hello');
  assert.equal(reply.message.edited, true);
  assert.equal(reply.message.timestamp, message.timestamp);
  close(people);
});

test('a deleted message is gone from the database and from replies to it', async () => {
  const people = await signUp('ada', 'bob', 'eve');
  const { ada, bob, eve } = people;
  const created = await app.request('/room', { cookie: ada.cookie, form: { name: `delete ${count}` } });
  const roomId = idOf(created);
  await Promise.all(Object.values(people).map(({ socket }) => join(socket, roomId)));
  const secret = await say(bob.socket, roomId, 'my password is hunter2');
  const answer = await say(eve.socket, roomId, 'oh no', secret.id);
  assert.deepEqual(answer.replyTo, { id: secret.id, user: bob.username, content: secret.content });
  const remove = (socket: ChatSocket, messageId: string) =>
    socket.timeout(5000).emitWithAck('delete-message', { roomId, messageId });

  assert.equal((await remove(eve.socket, secret.id)).ok, false);
  assert.ok((await remove(bob.socket, secret.id)).ok);
  assert.equal((await remove(bob.socket, secret.id)).ok, false);
  assert.equal(await Message.countDocuments({ content: /hunter2/ }), 0);
  const res = await app.request(`/room/${roomId}/messages`, { cookie: eve.cookie });
  const { messages } = await res.json() as MessagePage;
  assert.deepEqual(messages.map(({ content, deleted }) => ({ content, deleted })), [
    { content: '', deleted: true },
    { content: 'oh no', deleted: undefined }
  ]);
  assert.deepEqual(messages[1].replyTo, { id: secret.id, user: bob.username, content: '', deleted: true });

  // ada made the room, so she can clean up
  assert.ok((await remove(ada.socket, answer.id)).ok);
  close(people);
});

test('a reply can only point at a message in the same room', async () => {
  const people = await signUp('ada');
  const { socket } = people.ada;
  const [here, there] = await Promise.all(['here', 'there'].map((name) => Room.create({ name: `${name} ${count}` })));
  await join(socket, there.id);
  const elsewhere = await say(socket, there.id, 'somewhere else');
  await join(socket, here.id);
  const reply = await socket.timeout(5000).emitWithAck('send-message', {
    roomId: here.id, content: 'hm', clientId: 'x', replyTo: elsewhere.id
  });
  assert.equal(reply.ok, false);
  close(people);
});

test('changes can be caught up on, and only by people in the chat', async () => {
  const people = await signUp('ada', 'bob', 'eve');
  const { ada, bob, eve } = people;
  const roomId = idOf(await makeGroup(ada.cookie, 'changes', bob.username));
  await join(ada.socket, roomId);
  const [first, second] = [await say(ada.socket, roomId, 'one'), await say(ada.socket, roomId, 'two')];
  const { at } = await (await app.request(`/room/${roomId}/messages`, { cookie: bob.cookie })).json() as MessagePage;

  const { socket } = ada;
  await socket.timeout(5000).emitWithAck('edit-message', { roomId, messageId: second.id, content: 'zwei' });
  await socket.timeout(5000).emitWithAck('delete-message', { roomId, messageId: first.id });
  const changes = (cookie: string) => app.request(`/room/${roomId}/changes?after=${at}`, { cookie });
  const { messages } = await (await changes(bob.cookie)).json() as { messages: ChatMessage[] };
  assert.deepEqual(messages.map(({ id, content }) => [id, content]), [[second.id, 'zwei'], [first.id, '']]);

  assert.equal((await changes(eve.cookie)).status, 404);
  assert.equal((await app.request(`/room/${roomId}/changes`, { cookie: bob.cookie })).status, 400);
  close(people);
});

test('a group is made with people who exist, and only they get in', async () => {
  const people = await signUp('ada', 'bob', 'eve');
  const { ada, bob, eve } = people;

  const wrong = await makeGroup(ada.cookie, 'Trip', `${bob.username}, nobody`);
  assert.equal(wrong.status, 400);
  const page = await wrong.text();
  assert.match(page, /There is no user called nobody/);
  assert.ok(page.includes(`value="${bob.username}, nobody"`));
  assert.equal((await makeGroup(ada.cookie, ' ', bob.username)).status, 400);

  const told = next(bob.socket, 'chats');
  const roomId = idOf(await makeGroup(ada.cookie, 'Trip', `${bob.username.toUpperCase()} , ${bob.username}`));
  const [chat] = await told;
  assert.deepEqual([chat.name, chat.kind, chat.unread, chat.last?.text], [
    'Trip', 'group', 1, `${ada.username} created the group`
  ]);
  assert.equal((await Room.findById(roomId).orFail()).members?.length, 2);
  assert.equal((await app.request(`/room/${roomId}`, { cookie: bob.cookie })).status, 200);
  assert.equal((await app.request(`/room/${roomId}`, { cookie: eve.cookie })).status, 404);
  assert.equal((await join(eve.socket, roomId)).ok, false);
  close(people);
});

test('the owner adds and removes people, and who is out hears nothing more', async () => {
  const people = await signUp('ada', 'bob', 'eve');
  const { ada, bob, eve } = people;
  const roomId = idOf(await makeGroup(ada.cookie, 'Trip', bob.username));
  await Promise.all([join(ada.socket, roomId), join(bob.socket, roomId)]);
  const change = (event: 'add-member' | 'remove-member', socket: ChatSocket, username: string) =>
    socket.timeout(5000).emitWithAck(event, { roomId, username });

  assert.equal((await change('add-member', bob.socket, eve.username)).ok, false);
  assert.equal((await change('remove-member', bob.socket, ada.username)).ok, false);
  assert.equal((await change('add-member', ada.socket, 'nobody')).ok, false);
  const members = next(bob.socket, 'members');
  assert.ok((await change('add-member', ada.socket, eve.username)).ok);
  assert.deepEqual((await members).members, [ada.username, bob.username, eve.username]);
  assert.equal((await change('add-member', ada.socket, eve.username)).ok, false);
  assert.ok((await join(eve.socket, roomId)).ok);

  const removed = next(eve.socket, 'chat-removed');
  assert.ok((await change('remove-member', ada.socket, eve.username)).ok);
  assert.equal(await removed, roomId);
  const heard: string[] = [];
  eve.socket.on('message', ({ content }) => heard.push(content));
  await say(ada.socket, roomId, 'about eve');
  const late = await eve.socket.timeout(5000)
    .emitWithAck('send-message', { roomId, content: 'hi', clientId: 'late' });
  assert.equal(late.ok, false);
  assert.deepEqual(heard, []);
  close(people);
});

test('a group gets a new owner when the old one leaves, and ends with the last', async () => {
  const people = await signUp('ada', 'bob');
  const { ada, bob } = people;
  const roomId = idOf(await makeGroup(ada.cookie, 'Trip', bob.username));
  await Promise.all([join(ada.socket, roomId), join(bob.socket, roomId)]);
  const leave = (socket: ChatSocket) => socket.timeout(5000).emitWithAck('leave-group', { roomId });

  const members = next(bob.socket, 'members');
  assert.ok((await leave(ada.socket)).ok);
  assert.deepEqual(await members, { members: [bob.username], owner: bob.username });
  assert.equal((await app.request(`/room/${roomId}`, { cookie: ada.cookie })).status, 404);
  assert.ok(await Message.exists({ room: roomId }));
  assert.ok((await leave(bob.socket)).ok);
  assert.equal(await Room.exists({ _id: roomId }), null);
  assert.equal(await Message.exists({ room: roomId }), null);
  close(people);
});

test('a direct chat can not be left or added to', async () => {
  const people = await signUp('ada', 'bob', 'eve');
  const { ada, bob, eve } = people;
  const roomId = idOf(await app.request('/room/direct', { cookie: ada.cookie, form: { username: bob.username } }));
  await join(ada.socket, roomId);
  assert.equal((await ada.socket.timeout(5000).emitWithAck('leave-group', { roomId })).ok, false);
  const add = await ada.socket.timeout(5000).emitWithAck('add-member', { roomId, username: eve.username });
  assert.equal(add.ok, false);
  assert.equal((await Room.findById(roomId).orFail()).members?.length, 2);
  close(people);
});
