import { avatar } from '../shared/avatar.js';

export function find<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`#${id} is missing from the page`);
  return element;
}

export function paintAvatar(element: HTMLElement, name: string) {
  const { letter, tone } = avatar(name);
  element.textContent = letter;
  element.dataset.tone = String(tone);
}

export function createAvatar(name: string) {
  const element = document.createElement('span');
  element.className = 'avatar';
  element.ariaHidden = 'true';
  paintAvatar(element, name);
  return element;
}
