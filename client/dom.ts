import { avatar } from '../shared/avatar.js';
import type { RoomKind } from '../types/events.d.ts';

export function find<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`#${id} is missing from the page`);
  return element;
}

// A copy of the one element inside a <template>
export function copy(id: string) {
  const { content } = find(id, HTMLTemplateElement);
  return content.firstElementChild!.cloneNode(true) as HTMLElement;
}

export function paintAvatar(element: HTMLElement, name: string, kind: RoomKind = 'direct') {
  const { letter, tone } = avatar(name);
  element.textContent = kind === 'open' ? '#' : letter;
  element.dataset.tone = String(tone);
  element.classList.toggle('square', kind !== 'direct');
}

export function createAvatar(name: string) {
  const element = document.createElement('span');
  element.className = 'avatar';
  element.ariaHidden = 'true';
  paintAvatar(element, name);
  return element;
}

let hideToast = 0;

// A short line at the bottom of the screen that goes away by itself
export function announce(text: string) {
  const toast = find('toast', HTMLParagraphElement);
  toast.textContent = text;
  clearTimeout(hideToast);
  hideToast = window.setTimeout(() => { toast.textContent = ''; }, 5000);
}

export function confirm(question: string, yes: string): Promise<boolean> {
  const dialog = find('confirm', HTMLDialogElement);
  dialog.querySelector('p')!.textContent = question;
  dialog.querySelector('[value=yes]')!.textContent = yes;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}
