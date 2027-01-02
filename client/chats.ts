import type { CallState, ChatSummary } from '../types/events.d.ts';
import { copy, find, paintAvatar } from './dom.js';
import { socket } from './socket.js';
import { shortLabel } from './time.js';

const counts = new Map<string, number>();
const totals = document.querySelectorAll<HTMLElement>('.total');
const chats = find('chats', HTMLUListElement);
const rooms = find('rooms', HTMLUListElement);
const filter = find('filter', HTMLInputElement);
const noMatch = find('no-match', HTMLParagraphElement);
const title = document.title;

const label = (count: number) => (count > 99 ? '99+' : String(count));
const rows = () => [...chats.children, ...rooms.children] as HTMLElement[];
const rowOf = (id: string) => rows().find((row) => row.querySelector(`a[href="/room/${id}"]`));

function showBadge(badge: HTMLElement, count: number) {
  badge.hidden = !count;
  badge.textContent = label(count);
  badge.ariaLabel = `${label(count)} unread`;
}

function showTotal() {
  const sum = [...counts.values()].reduce((a, b) => a + b, 0);
  for (const badge of totals) showBadge(badge, sum);
  document.title = sum ? `(${label(sum)}) ${title}` : title;
}

function addRow({ id, name, kind }: ChatSummary) {
  const row = copy('chat-row');
  row.querySelector('a')!.href = `/room/${id}`;
  row.querySelector('.row-name')!.textContent = name;
  paintAvatar(row.querySelector('.avatar')!, name, kind);
  chats.prepend(row);
  chats.nextElementSibling!.setAttribute('hidden', '');
  return row;
}

function showChat(chat: ChatSummary, unread: number) {
  const row = rowOf(chat.id) ?? addRow(chat);
  showBadge(row.querySelector('.badge')!, unread);
  if (!chat.last) return;

  const { text, timestamp } = chat.last;
  const time = row.querySelector('time')!;
  if (timestamp > time.dateTime && chats.firstElementChild !== row) chats.prepend(row);
  time.dateTime = timestamp;
  time.textContent = shortLabel(new Date(timestamp));
  row.querySelector('.row-last')!.textContent = text;
}

function showCall(roomId: string, call: CallState | null) {
  const chip = rowOf(roomId)?.querySelector<HTMLElement>('.chip');
  if (!chip) return;
  chip.hidden = !call;
  chip.textContent = call?.kind === 'live' ? 'Live' : 'Call';
}

function applyFilter() {
  const wanted = filter.value.trim().toLowerCase();
  let matches = 0;
  for (const row of rows()) {
    row.hidden = !row.querySelector('.row-name')!.textContent!.toLowerCase().includes(wanted);
    if (!row.hidden) matches += 1;
  }
  noMatch.hidden = !wanted || matches > 0;
}

// The chat being read right now would otherwise flash a count for every
// message that comes in, until the server hears that it was seen.
export function watchChats(isReading: (roomId: string) => boolean = () => false) {
  for (const time of chats.querySelectorAll('time')) {
    if (time.dateTime) time.textContent = shortLabel(new Date(time.dateTime));
  }
  filter.addEventListener('input', applyFilter);

  socket.on('chats', (list) => {
    // they come latest first, and each one that is new goes on top
    for (const chat of [...list].reverse()) {
      const unread = isReading(chat.id) ? 0 : chat.unread;
      counts.set(chat.id, unread);
      showChat(chat, unread);
    }
    applyFilter();
    showTotal();
  });

  socket.on('chat-removed', (roomId) => {
    rowOf(roomId)?.remove();
    counts.delete(roomId);
    showTotal();
  });

  socket.on('calls', (calls) => {
    for (const chip of document.querySelectorAll<HTMLElement>('.chip')) chip.hidden = true;
    for (const call of calls) showCall(call.roomId, call);
  });
  socket.on('call', ({ roomId, call }) => showCall(roomId, call));
}
