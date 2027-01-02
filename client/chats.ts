import type { ChatSummary } from '../types/events.d.ts';
import { find, paintAvatar } from './dom.js';
import { socket } from './socket.js';
import { shortLabel } from './time.js';

const counts = new Map<string, number>();
const totals = document.querySelectorAll<HTMLElement>('.total');
const chats = find('chats', HTMLUListElement);
const rooms = find('rooms', HTMLUListElement);
const filter = find('filter', HTMLInputElement);
const noMatch = find('no-match', HTMLParagraphElement);
const template = find('chat-row', HTMLTemplateElement);
const title = document.title;

const label = (count: number) => (count > 99 ? '99+' : String(count));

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

function addRow(id: string, name: string) {
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
  row.querySelector('a')!.href = `/room/${id}`;
  row.querySelector('.row-name')!.textContent = name;
  paintAvatar(row.querySelector('.avatar')!, name);
  chats.prepend(row);
  chats.nextElementSibling!.setAttribute('hidden', '');
  return row;
}

function showChat({ id, name, last }: ChatSummary, unread: number) {
  const link = chats.querySelector(`a[href="/room/${id}"]`);
  const row = link?.parentElement ?? addRow(id, name);
  showBadge(row.querySelector('.badge')!, unread);
  if (!last) return;

  const time = row.querySelector('time')!;
  if (last.timestamp > time.dateTime && chats.firstElementChild !== row) chats.prepend(row);
  time.dateTime = last.timestamp;
  time.textContent = shortLabel(new Date(last.timestamp));
  row.querySelector('.row-last')!.textContent = (last.mine ? 'You: ' : '') + last.content;
}

function applyFilter() {
  const wanted = filter.value.trim().toLowerCase();
  let matches = 0;
  for (const row of [...chats.children, ...rooms.children] as HTMLElement[]) {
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
}
