import type { ChatMessage, MessagePage, Reply } from '../types/events.d.ts';
import { socket } from './socket.js';
import { watchUnread } from './unread.js';

interface OutgoingMessage {
  content: string;
  item: HTMLLIElement;
  note: HTMLElement;
  retry: HTMLButtonElement;
}

function find<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`#${id} is missing from the page`);
  return element;
}

const room = find('room', HTMLDivElement);
const roomId = room.dataset.roomId!;
const username = room.dataset.username!;
const direct = room.dataset.direct === 'true';
const log = find('log', HTMLDivElement);
const list = find('messages', HTMLUListElement);
const pendingList = find('pending', HTMLUListElement);
const older = find('older', HTMLButtonElement);
const form = find('form', HTMLFormElement);
const input = find('input', HTMLInputElement);
const statusLine = find('status', HTMLParagraphElement);
const typingLine = find('typing', HTMLParagraphElement);
const users = find('users', HTMLSpanElement);

const outbox = new Map<string, OutgoingMessage>();
const typing = new Map<string, number>();

// Newest message we know has nothing missing before it. It stays put while
// we are catching up, so dropping out halfway doesn't leave a hole.
let cursor: string | null = null;
let synced = false;
let lastTyped = 0;

// newest message from the other person, and the newest one we reported as read
let incoming = '';
let reported = '';

const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
const isReading = () => !document.hidden && atBottom();

function keepScroll(change: () => void) {
  const follow = atBottom();
  change();
  if (follow) log.scrollTop = log.scrollHeight;
}

function markRead() {
  if (!direct || !synced || incoming <= reported || !isReading()) return;
  reported = incoming;
  socket.emit('read', { roomId, messageId: incoming });
}

function messageItem(user: string, content: string, timestamp: string | number) {
  const item = document.createElement('li');
  if (user === username) item.className = 'own';
  const name = document.createElement('strong');
  name.textContent = user;
  const time = document.createElement('time');
  const date = new Date(timestamp);
  time.dateTime = date.toISOString();
  time.title = date.toLocaleString();
  const today = date.toDateString() === new Date().toDateString();
  time.textContent = date.toLocaleString([], {
    ...(!today && { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit'
  });
  const body = document.createElement('p');
  body.textContent = content;
  item.append(name, time, body);
  return item;
}

// Ids sort by creation time, so a message that turns up late still lands
// where it belongs.
function addMessage({ id, user, content, timestamp }: ChatMessage) {
  let next: HTMLElement | null = null;
  let previous = list.lastElementChild as HTMLElement | null;
  while (previous && previous.dataset.id! > id) {
    next = previous;
    previous = previous.previousElementSibling as HTMLElement | null;
  }
  if (previous?.dataset.id === id) return;
  if (user !== username && id > incoming) incoming = id;
  const item = messageItem(user, content, timestamp);
  item.dataset.id = id;
  list.insertBefore(item, next);
}

function advance(id: string) {
  if (!cursor || id > cursor) cursor = id;
}

async function fetchPage(params: Record<string, string>): Promise<MessagePage> {
  const query = new URLSearchParams(params);
  const res = await fetch(`/room/${roomId}/messages?${query}`, {
    headers: { Accept: 'application/json' }
  });
  if (res.status === 401) location.href = '/auth/login';
  if (!res.ok) throw new Error(`History request failed with ${res.status}`);
  return res.json();
}

// Ids made by different server processes are only ordered to the second, and a
// slow write can land after a newer one. Starting ten seconds back covers both,
// addMessage drops what we already have.
function rewind(id: string) {
  const seconds = parseInt(id.slice(0, 8), 16) - 10;
  return seconds.toString(16).padStart(8, '0') + '0'.repeat(16);
}

async function catchUp() {
  if (!cursor) {
    const page = await fetchPage({});
    keepScroll(() => page.messages.forEach(addMessage));
    older.hidden = !page.hasMore;
    const last = page.messages.at(-1);
    if (last) advance(last.id);
    return;
  }
  let position = rewind(cursor);
  let page: MessagePage;
  do {
    page = await fetchPage({ after: position });
    keepScroll(() => page.messages.forEach(addMessage));
    const last = page.messages.at(-1);
    if (last) {
      position = last.id;
      advance(position);
    }
  } while (page.hasMore);
}

async function enterRoom() {
  const connection = socket.id;
  const current = () => socket.connected && socket.id === connection;
  try {
    const res = await socket.timeout(5000).emitWithAck('join-room', { roomId });
    if (!res.ok) throw new Error(res.error);
    await catchUp();
  } catch (err) {
    if (!current()) return;
    console.error(err);
    statusLine.textContent = 'Could not load messages, trying again...';
    setTimeout(() => current() && enterRoom(), 2000);
    return;
  }
  if (!current()) return;
  const last = list.lastElementChild as HTMLElement | null;
  if (last) advance(last.dataset.id!);
  synced = true;
  statusLine.textContent = '';
  markRead();
  for (const clientId of [...outbox.keys()]) await deliver(clientId);
}

async function deliver(clientId: string) {
  const entry = outbox.get(clientId);
  if (!entry || !synced) return;
  entry.note.textContent = 'Sending...';
  entry.retry.hidden = true;

  let res: Reply<{ message: ChatMessage }>;
  try {
    res = await socket.timeout(5000).emitWithAck('send-message', {
      roomId,
      clientId,
      content: entry.content
    });
  } catch {
    res = { ok: false, error: 'Not sent' };
  }

  if (!res.ok) {
    entry.note.textContent = synced ? res.error : 'Waiting for connection';
    entry.retry.hidden = !synced;
    return;
  }
  const { message } = res;
  outbox.delete(clientId);
  keepScroll(() => {
    entry.item.remove();
    addMessage(message);
  });
  if (synced) advance(message.id);
}

function newClientId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const content = input.value.trim();
  if (!content) return;

  const clientId = newClientId();
  const item = messageItem(username, content, Date.now());
  const note = document.createElement('small');
  note.textContent = 'Waiting for connection';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Retry';
  retry.hidden = true;
  retry.addEventListener('click', () => deliver(clientId));
  item.append(note, retry);

  outbox.set(clientId, { content, item, note, retry });
  pendingList.append(item);
  log.scrollTop = log.scrollHeight;
  input.value = '';
  lastTyped = 0;
  deliver(clientId);
});

input.addEventListener('input', () => {
  if (!synced || !input.value || Date.now() - lastTyped < 2000) return;
  lastTyped = Date.now();
  socket.volatile.emit('typing', roomId);
});

older.addEventListener('click', async () => {
  const first = list.firstElementChild as HTMLElement | null;
  if (!first) return;
  older.disabled = true;
  try {
    const page = await fetchPage({ before: first.dataset.id! });
    const fromBottom = log.scrollHeight - log.scrollTop;
    page.messages.forEach(addMessage);
    older.hidden = !page.hasMore;
    log.scrollTop = log.scrollHeight - fromBottom;
  } catch (err) {
    console.error(err);
    statusLine.textContent = 'Could not load older messages';
  } finally {
    older.disabled = false;
  }
});

function showTyping() {
  const names = [...typing.keys()];
  if (!names.length) typingLine.textContent = '';
  else if (names.length === 1) typingLine.textContent = `${names[0]} is typing`;
  else typingLine.textContent = `${names.length} people are typing`;
}

function stopTyping(name: string) {
  clearTimeout(typing.get(name));
  typing.delete(name);
  showTyping();
}

socket.on('connect', enterRoom);

socket.on('disconnect', () => {
  synced = false;
  // the last report may not have made it
  reported = '';
  statusLine.textContent = 'Connection lost, reconnecting...';
});

socket.on('connect_error', () => {
  statusLine.textContent = 'Connection lost, reconnecting...';
});

watchUnread((id) => id === roomId && isReading());
log.addEventListener('scroll', markRead);
document.addEventListener('visibilitychange', markRead);

socket.on('message', (message) => {
  keepScroll(() => addMessage(message));
  if (synced) advance(message.id);
  markRead();
  stopTyping(message.user);
});

socket.on('typing', (name) => {
  if (name === username) return;
  clearTimeout(typing.get(name));
  typing.set(name, window.setTimeout(() => stopTyping(name), 3000));
  showTyping();
});

socket.on('room-users', (names) => {
  users.textContent = names.join(', ');
});
