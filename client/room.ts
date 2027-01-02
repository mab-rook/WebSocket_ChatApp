import type { ChatMessage, MessagePage, Quote, Reply, RoomKind } from '../types/events.d.ts';
import { setupCall } from './call.js';
import { watchChats } from './chats.js';
import { announce, confirm, find } from './dom.js';
import { setupMenu, type Action } from './menu.js';
import { setupPeople } from './people.js';
import { watchRings } from './ring.js';
import { attempt, newId, socket } from './socket.js';
import { arrange, createItem, fillItem, fillQuote } from './view.js';

interface OutgoingMessage {
  content: string;
  replyTo?: string;
  item: HTMLLIElement;
  note: HTMLElement;
  retry: HTMLButtonElement;
}

const room = find('room', HTMLElement);
const roomId = room.dataset.roomId!;
const username = room.dataset.username!;
const kind = room.dataset.kind as RoomKind;
const log = find('log', HTMLDivElement);
const list = find('messages', HTMLUListElement);
const pendingList = find('pending', HTMLUListElement);
const older = find('older', HTMLButtonElement);
const form = find('form', HTMLFormElement);
const input = find('input', HTMLTextAreaElement);
const context = find('context', HTMLDivElement);
const statusLine = find('status', HTMLParagraphElement);
const typingLine = find('typing', HTMLParagraphElement);
const beginning = find('beginning', HTMLDivElement);
const latest = find('latest', HTMLButtonElement);
const draft = `draft:${username}:${roomId}`;

const messages = new Map<string, ChatMessage>();
// The newest version of everything we heard was edited or deleted. A page of
// history that was on its way at that moment can still hold the old text.
const changed = new Map<string, ChatMessage>();
const outbox = new Map<string, OutgoingMessage>();
const typing = new Map<string, number>();

// Newest message we know has nothing missing before it, and the same for
// changes. They stay put while we are catching up, so dropping out halfway
// doesn't leave a hole.
let cursor: string | null = null;
let changeCursor = '';
let synced = false;
let lastTyped = 0;

// newest message from someone else, and the newest one we reported as read
let incoming = '';
let reported = '';

// whether the list follows new messages, which a resize must not change
let pinned = true;

// what the message box is for, if it isn't just a new message
let mode: { action: 'reply' | 'edit'; message: ChatMessage } | null = null;
let setAside = '';
let saving = false;

const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
// during a call on a phone the messages can be out of sight altogether
const isReading = () => !document.hidden && log.clientHeight > 0 && atBottom();
const itemOf = (id: string) => list.querySelector<HTMLElement>(`[data-id="${id}"]`);

function keepScroll(change: () => void) {
  const follow = atBottom();
  change();
  if (follow) log.scrollTop = log.scrollHeight;
}

function markRead() {
  if (kind === 'open' || !synced || incoming <= reported || !isReading()) return;
  reported = incoming;
  socket.emit('read', { roomId, messageId: incoming });
}

const people = setupPeople({ roomId, username, kind });
const call = setupCall({
  roomId,
  kind,
  chatShown() {
    if (pinned) log.scrollTop = log.scrollHeight;
    markRead();
  }
});

function isNewer(message: ChatMessage, than: ChatMessage | undefined) {
  return (message.change ?? '') >= (than?.change ?? '');
}

function current(message: ChatMessage) {
  const change = changed.get(message.id);
  const version = change && !isNewer(message, change) ? change : message;
  const original = version.replyTo && changed.get(version.replyTo.id);
  return original ? { ...version, replyTo: quoteOf(original) } : version;
}

function quoteOf({ id, user, content, deleted }: ChatMessage): Quote {
  return { id, user, content: content.slice(0, 140), ...(deleted && { deleted }) };
}

// Ids sort by creation time, so a message that turns up late still lands
// where it belongs.
function addMessage(received: ChatMessage) {
  const { id, user } = received;
  let next: HTMLElement | null = null;
  let previous = list.lastElementChild as HTMLElement | null;
  while (previous && previous.dataset.id! > id) {
    next = previous;
    previous = previous.previousElementSibling as HTMLElement | null;
  }
  if (previous?.dataset.id === id) return;
  if (user !== username && id > incoming) incoming = id;
  const message = current(received);
  messages.set(id, message);
  const item = createItem(message, username);
  list.insertBefore(item, next);
  arrange(item);
  arrange(next);
  return item;
}

function applyChange(message: ChatMessage) {
  const { id } = message;
  if (!isNewer(message, changed.get(id))) return;
  changed.set(id, message);
  keepScroll(() => {
    const item = itemOf(id);
    if (item) {
      messages.set(id, message);
      fillItem(item, message);
    }
    for (const quote of log.querySelectorAll(`[data-quote="${id}"]`)) fillQuote(quote, quoteOf(message));
  });
  if (!message.deleted) return;
  menu.closeFor(id);
  if (mode?.message.id === id) setMode(null);
}

function advance(id: string) {
  if (!cursor || id > cursor) cursor = id;
}

async function fetchJson<T>(path: string, params: Record<string, string>): Promise<T> {
  const query = new URLSearchParams(params);
  const res = await fetch(`/room/${roomId}/${path}?${query}`, {
    headers: { Accept: 'application/json' }
  });
  if (res.status === 401) location.href = '/auth/login';
  if (!res.ok) throw new Error(`History request failed with ${res.status}`);
  return res.json();
}

const fetchPage = (params: Record<string, string>) => fetchJson<MessagePage>('messages', params);

// Ids made by different server processes are only ordered to the second, and a
// slow write can land after a newer one. Starting ten seconds back covers both,
// what we already have is dropped.
function rewind(id: string) {
  const seconds = parseInt(id.slice(0, 8), 16) - 10;
  return seconds.toString(16).padStart(8, '0') + '0'.repeat(16);
}

function showBeginning({ hasMore }: MessagePage) {
  older.hidden = !hasMore;
  beginning.hidden = hasMore;
}

async function catchUp() {
  // The first page is as new as it gets, and by now we hear about every change
  if (!cursor) {
    const page = await fetchPage({});
    keepScroll(() => {
      page.messages.forEach(addMessage);
      showBeginning(page);
    });
    const last = page.messages.at(-1);
    if (last) advance(last.id);
    changeCursor ||= page.at;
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
  await catchUpOnChanges();
}

async function catchUpOnChanges() {
  let position = rewind(changeCursor);
  let page: Omit<MessagePage, 'at'>;
  do {
    page = await fetchJson('changes', { after: position });
    page.messages.forEach(applyChange);
    position = page.messages.at(-1)?.change ?? position;
    if (position > changeCursor) changeCursor = position;
  } while (page.hasMore);
}

async function enterRoom() {
  const connection = socket.id;
  const isCurrent = () => socket.connected && socket.id === connection;
  try {
    const res = await socket.timeout(5000).emitWithAck('join-room', { roomId });
    if (!res.ok) throw new Error(res.error);
    people.setGroup(res.group);
    await catchUp();
  } catch (err) {
    if (!isCurrent()) return;
    console.error(err);
    statusLine.textContent = 'Could not load messages, trying again...';
    setTimeout(() => isCurrent() && enterRoom(), 2000);
    return;
  }
  if (!isCurrent()) return;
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
      content: entry.content,
      replyTo: entry.replyTo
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

function queue(content: string, original?: ChatMessage) {
  const clientId = newId();
  const item = createItem({
    user: username,
    content,
    timestamp: new Date().toISOString(),
    ...(original && { replyTo: quoteOf(original) })
  }, username);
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

  outbox.set(clientId, { content, replyTo: original?.id, item, note, retry });
  pendingList.append(item);
  log.scrollTop = log.scrollHeight;
  deliver(clientId);
}

function fitInput() {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function setMode(next: typeof mode) {
  // give back what was being written before the edit
  if (mode?.action === 'edit') input.value = setAside;
  mode = next;
  context.hidden = !next;
  if (next) {
    const { action, message } = next;
    if (action === 'edit') {
      setAside = input.value;
      input.value = message.content;
    }
    context.querySelector('strong')!.textContent =
      action === 'edit' ? 'Editing your message' : `Replying to ${message.user}`;
    context.querySelector('span')!.textContent = message.content;
    input.focus();
  }
  fitInput();
}

async function saveEdit(message: ChatMessage, content: string) {
  if (saving) return;
  if (content !== message.content) {
    saving = true;
    const res = await attempt(socket.timeout(5000).emitWithAck('edit-message', {
      roomId, messageId: message.id, content
    }));
    saving = false;
    if (!res.ok) return announce(res.error);
    applyChange(res.message);
  }
  if (mode?.message.id === message.id) setMode(null);
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const content = input.value.trim();
  if (!content) return;
  if (mode?.action === 'edit') {
    saveEdit(mode.message, content);
    return;
  }
  queue(content, mode?.message);
  input.value = '';
  sessionStorage.removeItem(draft);
  lastTyped = 0;
  setMode(null);
});

// On a phone Enter is the only way to start a new line, so there it does that
const hasKeyboard = matchMedia('(pointer: fine)').matches;

function editLast() {
  const item = [...list.querySelectorAll<HTMLElement>('.own:not(.deleted)')].at(-1);
  const message = item && messages.get(item.dataset.id!);
  if (message) setMode({ action: 'edit', message });
}

input.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Escape' && mode) setMode(null);
  if (event.key === 'ArrowUp' && !input.value && !mode) {
    event.preventDefault();
    editLast();
  }
  if (event.key !== 'Enter' || event.shiftKey || !hasKeyboard) return;
  event.preventDefault();
  form.requestSubmit();
});

input.addEventListener('input', () => {
  fitInput();
  if (mode?.action === 'edit') return;
  sessionStorage.setItem(draft, input.value);
  if (!synced || !input.value || Date.now() - lastTyped < 2000) return;
  lastTyped = Date.now();
  socket.volatile.emit('typing', roomId);
});

context.querySelector('button')!.addEventListener('click', () => {
  setMode(null);
  input.focus();
});

const actions: Record<Action, (message: ChatMessage) => void> = {
  reply: (message) => setMode({ action: 'reply', message }),
  edit: (message) => setMode({ action: 'edit', message }),
  copy: ({ content }) => {
    navigator.clipboard.writeText(content).then(() => announce('Copied'), () => announce('Could not copy'));
  },
  async delete({ id }) {
    if (!(await confirm('Delete this message for everyone?', 'Delete'))) return;
    const res = await attempt(
      socket.timeout(5000).emitWithAck('delete-message', { roomId, messageId: id })
    );
    if (res.ok) applyChange(res.message);
    else announce(res.error);
  }
};

const menu = setupMenu({
  list,
  messageOf: (item) => messages.get(item.dataset.id!),
  allowed: ({ user }) => ({
    reply: true,
    copy: Boolean(navigator.clipboard),
    edit: user === username,
    // whoever made the room or group can clean up in it
    delete: user === username || people.mine() || room.dataset.mine === 'true'
  }),
  run: (action, message) => actions[action](messages.get(message.id) ?? message)
});

async function loadOlder() {
  const first = list.firstElementChild as HTMLElement | null;
  if (!first) return false;
  older.disabled = true;
  try {
    const page = await fetchPage({ before: first.dataset.id! });
    const fromBottom = log.scrollHeight - log.scrollTop;
    page.messages.forEach(addMessage);
    showBeginning(page);
    log.scrollTop = log.scrollHeight - fromBottom;
    return true;
  } catch (err) {
    console.error(err);
    announce('Could not load older messages');
    return false;
  } finally {
    older.disabled = false;
  }
}

older.addEventListener('click', loadOlder);

// A reply can point at something from long ago, which has to be loaded first
async function showOriginal(id: string) {
  for (let pages = 0; pages < 20 && !itemOf(id) && !older.hidden; pages++) {
    if (!(await loadOlder())) return;
  }
  const item = itemOf(id);
  if (!item) return announce('That message is too far back');
  item.scrollIntoView({ block: 'center', behavior: 'smooth' });
  item.classList.add('found');
  setTimeout(() => item.classList.remove('found'), 2000);
}

log.addEventListener('click', (event) => {
  const quote = (event.target as Element).closest<HTMLElement>('.quote');
  if (quote) showOriginal(quote.dataset.quote!);
});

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
  statusLine.textContent = 'Connection lost, reconnecting...';
});

socket.on('connect_error', () => {
  statusLine.textContent = 'Connection lost, reconnecting...';
});

watchChats((id) => id === roomId && isReading());
watchRings((id) => {
  if (id === roomId) call.answer();
  else call.leave();
  return id === roomId;
});
document.addEventListener('visibilitychange', markRead);

log.addEventListener('scroll', () => {
  if (!log.clientHeight) return;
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
  if (outbox.size || call.active()) event.preventDefault();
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

socket.on('message-changed', (message) => {
  applyChange(message);
  if (synced && message.change! > changeCursor) changeCursor = message.change!;
});

socket.on('chat-removed', (id) => {
  if (id !== roomId) return;
  outbox.clear();
  call.leave();
  location.replace('/');
});

socket.on('typing', (name) => {
  if (name === username) return;
  clearTimeout(typing.get(name));
  typing.set(name, window.setTimeout(() => stopTyping(name), 3000));
  showTyping();
});
