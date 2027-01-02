import type { ChatMessage, Quote } from '../types/events.d.ts';
import { copy, createAvatar } from './dom.js';
import { clock, dayLabel } from './time.js';

// messages this close together from the same person share one heading
const GROUP = 5 * 60 * 1000;

// one that is still on its way has no id yet
export type Shown = Omit<ChatMessage, 'id' | 'roomId'> & { id?: string };

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K, className: string, text = ''
) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

export function fillQuote(element: Element, { user, content, deleted }: Quote) {
  element.replaceChildren(
    createElement('strong', '', user),
    createElement('span', '', deleted ? 'Message deleted' : content)
  );
}

function createQuote(quote: Quote) {
  const element = createElement('button', 'quote');
  element.type = 'button';
  element.dataset.quote = quote.id;
  fillQuote(element, quote);
  return element;
}

// Puts the current text in, for a new message as well as a changed one
export function fillItem(item: HTMLElement, { content, edited, deleted, replyTo }: Shown) {
  item.classList.toggle('deleted', Boolean(deleted));
  const body = document.createElement('p');
  body.textContent = deleted ? 'Message deleted' : content;
  const parts: HTMLElement[] = [body];
  if (replyTo && !deleted) parts.unshift(createQuote(replyTo));
  if (edited && !deleted) parts.push(createElement('small', 'edited', 'Edited'));
  item.querySelector('.bubble')!.replaceChildren(...parts);
}

export function createItem(message: Shown, username: string) {
  const { id, user, content, timestamp, note } = message;
  const date = new Date(timestamp);
  const item = document.createElement('li');
  if (id) item.dataset.id = id;
  item.dataset.user = user;
  item.dataset.sent = date.toISOString();

  if (note) {
    item.className = 'note';
    const line = createElement('p', '', `${user === username ? 'You' : user} ${content}`);
    line.title = date.toLocaleString();
    item.append(line);
    return item;
  }

  item.classList.toggle('own', user === username);
  const heading = createElement('div', 'heading');
  const time = document.createElement('time');
  time.dateTime = date.toISOString();
  time.textContent = clock(date);
  heading.append(createElement('strong', '', user), time);

  const line = createElement('div', 'line');
  const bubble = createElement('div', 'bubble');
  bubble.title = date.toLocaleString();
  line.append(bubble);
  if (id) line.append(copy('more'));
  item.append(createAvatar(user), heading, line);
  fillItem(item, message);
  return item;
}

// Starts a new day or a new group depending on the message before it
export function arrange(item: HTMLElement | null) {
  if (!item) return;
  const previous = item.previousElementSibling as HTMLElement | null;
  const sent = new Date(item.dataset.sent!);
  const before = previous ? new Date(previous.dataset.sent!) : null;
  const sameDay = before?.toDateString() === sent.toDateString();

  item.querySelector('.day')?.remove();
  if (!sameDay) item.prepend(createElement('div', 'day', dayLabel(sent)));
  const close = before !== null && sent.getTime() - before.getTime() < GROUP;
  const sameKind = previous?.dataset.user === item.dataset.user
    && !previous?.matches('.note') && !item.matches('.note');
  item.classList.toggle('joined', sameDay && close && sameKind);
}
