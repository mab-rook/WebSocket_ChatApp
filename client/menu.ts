import type { ChatMessage } from '../types/events.d.ts';
import { find } from './dom.js';

export type Action = 'reply' | 'edit' | 'copy' | 'delete';

interface Options {
  list: HTMLElement;
  messageOf: (item: HTMLElement) => ChatMessage | undefined;
  allowed: (message: ChatMessage) => Record<Action, boolean>;
  run: (action: Action, message: ChatMessage) => void;
}

// With a mouse a button shows up next to the message, on a touch screen a tap
// on the message itself opens the same menu.
export function setupMenu({ list, messageOf, allowed, run }: Options) {
  const menu = find('message-menu', HTMLDivElement);
  const buttons = [...menu.querySelectorAll<HTMLButtonElement>('[data-action]')];
  const touch = matchMedia('(hover: none)');
  let chosen: ChatMessage | undefined;

  function open(item: HTMLElement, near: DOMRect) {
    chosen = messageOf(item);
    if (!chosen) return;
    const can = allowed(chosen);
    for (const button of buttons) button.hidden = !can[button.dataset.action as Action];

    menu.showPopover();
    const { offsetWidth: width, offsetHeight: height } = menu;
    const below = near.bottom + 6;
    const top = below + height < innerHeight - 8 ? below : near.top - height - 6;
    const left = Math.min(Math.max(near.right - width, 8), innerWidth - width - 8);
    menu.style.setProperty('--top', `${Math.max(top, 8)}px`);
    menu.style.setProperty('--left', `${left}px`);
    buttons.find((button) => !button.hidden)?.focus({ preventScroll: true });
  }

  list.addEventListener('click', (event) => {
    const target = event.target as Element;
    const item = target.closest<HTMLElement>('li[data-id]:not(.note, .deleted)');
    if (!item || target.closest('.quote')) return;
    const more = target.closest('.more');
    const tapped = touch.matches && target.closest('.bubble') && getSelection()?.isCollapsed;
    if (more || tapped) open(item, (more ?? item.querySelector('.bubble')!).getBoundingClientRect());
  });

  menu.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLElement>('[data-action]');
    if (!button || !chosen) return;
    menu.hidePopover();
    run(button.dataset.action as Action, chosen);
  });

  // The menu comes last in the page, so Tab would lead out of it and leave it open
  menu.addEventListener('keydown', (event) => {
    const back = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey);
    if (!back && event.key !== 'ArrowDown' && event.key !== 'Tab') return;
    event.preventDefault();
    const shown = buttons.filter((button) => !button.hidden);
    const at = shown.indexOf(document.activeElement as HTMLButtonElement);
    shown.at((at + (back ? -1 : 1)) % shown.length)?.focus();
  });

  return {
    // the message may change or disappear while its menu is open
    closeFor(id: string) {
      if (chosen?.id === id && menu.matches(':popover-open')) menu.hidePopover();
    }
  };
}
