import type { ChatMessage, MessagePage, Reply } from '../types/events.d.ts';
import { watchChats } from './chats.js';
import { createAvatar, find } from './dom.js';
import { socket } from './socket.js';
import { clock, dayLabel } from './time.js';

// messages this close together from the same person share one heading
const GROUP = 5 * 60 * 1000;

interface OutgoingMessage {
  content: string;
  item: HTMLLIElement;
  note: HTMLElement;
  retry: HTMLButtonElement;
}

const room = find('room', HTMLElement);
const roomId = room.dataset.roomId!;
const username = room.dataset.username!;
const direct = room.dataset.direct === 'true';
const log = find('log', HTMLDivElement);
const list = find('messages', HTMLUListElement);
const pendingList = find('pending', HTMLUListElement);
const older = find('older', HTMLButtonElement);
const form = find('form', HTMLFormElement);
const input = find('input', HTMLTextAreaElement);
const statusLine = find('status', HTMLParagraphElement);
const typingLine = find('typing', HTMLParagraphElement);
const presence = find('presence', HTMLElement);
const beginning = find('beginning', HTMLDivElement);
const latest = find('latest', HTMLButtonElement);
const draft = `draft:${username}:${roomId}`;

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

// whether the list follows new messages, which a resize must not change
let pinned = true;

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
  const date = new Date(timestamp);
  item.classList.toggle('own', user === username);
  item.dataset.user = user;
  item.dataset.sent = date.toISOString();

  const heading = document.createElement('div');
  heading.className = 'heading';
  const name = document.createElement('strong');
  name.textContent = user;
  const time = document.createElement('time');
  time.dateTime = date.toISOString();
  time.textContent = clock(date);
  heading.append(name, time);

  const body = document.createElement('p');
  body.textContent = content;
  body.title = date.toLocaleString();
  item.append(createAvatar(user), heading, body);
  return item;
}

// Starts a new day or a new group depending on the message before it
function arrange(item: HTMLElement | null) {
  if (!item) return;
  const previous = item.previousElementSibling as HTMLElement | null;
  const sent = new Date(item.dataset.sent!);
  const before = previous ? new Date(previous.dataset.sent!) : null;
  const sameDay = before?.toDateString() === sent.toDateString();

  item.querySelector('.day')?.remove();
  if (!sameDay) {
    const day = document.createElement('div');
    day.className = 'day';
    day.textContent = dayLabel(sent);
    item.prepend(day);
  }
  const close = before !== null && sent.getTime() - before.getTime() < GROUP;
  item.classList.toggle('joined', sameDay && close && previous!.dataset.user === item.dataset.user);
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
  arrange(item);
  arrange(next);
  return item;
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

function showBeginning({ hasMore }: MessagePage) {
  older.hidden = !hasMore;
  beginning.hidden = hasMore;
}

async function catchUp() {
  if (!cursor) {
    const page = await fetchPage({});
    keepScroll(() => {
      page.messages.forEach(addMessage);
      showBeginning(page);
    });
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
  entry.note.textContent = '';
  entry.item.classList.remove('failed');
  entry.retry.hidden = true;
  // most acks are back before anyone would read this
  const slow = setTimeout(() => {
    keepScroll(() => { entry.note.textContent = 'Sending...'; });
  }, 800);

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
  clearTimeout(slow);

  if (!res.ok) {
    const { error } = res;
    keepScroll(() => {
      entry.note.textContent = synced ? error : 'Waiting for connection';
      entry.retry.hidden = !synced;
      entry.item.classList.toggle('failed', synced);
    });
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
  item.classList.add('fresh');
  const note = document.createElement('small');
  note.textContent = synced ? '' : 'Waiting for connection';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'quiet';
  retry.textContent = 'Retry';
  retry.hidden = true;
  retry.addEventListener('click', () => deliver(clientId));
  const outcome = document.createElement('div');
  outcome.className = 'outcome';
  outcome.append(note, retry);
  item.append(outcome);

  outbox.set(clientId, { content, item, note, retry });
  pendingList.append(item);
  input.value = '';
  sessionStorage.removeItem(draft);
  fitInput();
  log.scrollTop = log.scrollHeight;
  lastTyped = 0;
  deliver(clientId);
});

function fitInput() {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

// On a phone Enter is the only way to start a new line, so there it does that
const hasKeyboard = matchMedia('(pointer: fine)').matches;

input.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !hasKeyboard) return;
  event.preventDefault();
  form.requestSubmit();
});

input.addEventListener('input', () => {
  fitInput();
  sessionStorage.setItem(draft, input.value);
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
    showBeginning(page);
    log.scrollTop = log.scrollHeight - fromBottom;
  } catch (err) {
    console.error(err);
    statusLine.textContent = 'Could not load older messages';
  } finally {
    older.disabled = false;
  }
});

function showPresence(names: string[]) {
  presence.hidden = false;
  const others = names.filter((name) => name !== username);
  if (direct) {
    presence.textContent = others.length ? 'Here now' : 'Not here';
    presence.classList.toggle('here', others.length > 0);
    return;
  }
  presence.textContent = `${names.length} here now`;
  presence.classList.add('here');
  find('people', HTMLDivElement).querySelector('ul')!.replaceChildren(...names.map(personItem));
}

// Everyone but yourself comes with a button that opens a direct chat
function personItem(name: string) {
  const item = document.createElement('li');
  const label = document.createElement('span');
  label.textContent = name === username ? `${name} (you)` : name;
  item.append(createAvatar(name), label);
  if (name === username) return item;

  const start = document.createElement('form');
  start.method = 'POST';
  start.action = '/room/direct';
  const field = document.createElement('input');
  field.type = 'hidden';
  field.name = 'username';
  field.value = name;
  const button = document.createElement('button');
  button.className = 'quiet';
  button.textContent = 'Message';
  button.ariaLabel = `Message ${name}`;
  start.append(field, button);
  item.append(start);
  return item;
}

function showTyping() {
  const names = [...typing.keys()];
  typingLine.classList.toggle('active', names.length > 0);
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
  presence.hidden = true;
  statusLine.textContent = 'Connection lost, reconnecting...';
});

socket.on('connect_error', () => {
  statusLine.textContent = 'Connection lost, reconnecting...';
});

watchChats((id) => id === roomId && isReading());
document.addEventListener('visibilitychange', markRead);

log.addEventListener('scroll', () => {
  pinned = atBottom();
  latest.hidden = pinned;
  if (pinned) latest.classList.remove('new');
  markRead();
});

latest.addEventListener('click', () => {
  log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
});

// The list gets shorter when the message box grows or a phone keyboard opens
new ResizeObserver(() => {
  if (pinned) log.scrollTop = log.scrollHeight;
}).observe(log);

window.addEventListener('beforeunload', (event) => {
  if (outbox.size) event.preventDefault();
});

input.value = sessionStorage.getItem(draft) ?? '';
fitInput();
if (hasKeyboard) input.focus();

socket.on('message', (message) => {
  const wasPinned = atBottom();
  keepScroll(() => addMessage(message)?.classList.add('fresh'));
  latest.classList.toggle('new', !wasPinned);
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

socket.on('room-users', showPresence);
