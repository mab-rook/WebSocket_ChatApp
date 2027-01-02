import type { Group, RoomKind } from '../types/events.d.ts';
import { announce, confirm, createAvatar, find } from './dom.js';
import { attempt, socket } from './socket.js';

interface Place {
  roomId: string;
  username: string;
  kind: RoomKind;
}

// Who is here, and for a group who is in it
export function setupPeople({ roomId, username, kind }: Place) {
  const presence = find('presence', HTMLElement);
  let here: string[] = [];
  let group: Group | null = null;

  const mine = () => group?.owner === username;

  // opens a direct chat
  function messageButton(name: string) {
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/room/direct';
    const field = document.createElement('input');
    field.type = 'hidden';
    field.name = 'username';
    field.value = name;
    const button = document.createElement('button');
    button.className = 'quiet';
    button.textContent = 'Message';
    button.ariaLabel = `Message ${name}`;
    form.append(field, button);
    return form;
  }

  function removeButton(name: string) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quiet danger';
    button.textContent = 'Remove';
    button.ariaLabel = `Remove ${name}`;
    button.addEventListener('click', async () => {
      if (!(await confirm(`Remove ${name} from the group?`, 'Remove'))) return;
      const res = await attempt(
        socket.timeout(5000).emitWithAck('remove-member', { roomId, username: name })
      );
      if (!res.ok) announce(res.error);
    });
    return button;
  }

  function personItem(name: string) {
    const item = document.createElement('li');
    const avatar = createAvatar(name);
    const label = document.createElement('span');
    label.textContent = name === username ? `${name} (you)` : name;
    if (name === group?.owner) {
      const role = document.createElement('small');
      role.textContent = 'Owner';
      label.append(role);
    }
    item.append(avatar, label);
    if (group && here.includes(name)) avatar.classList.add('here');
    if (name !== username) item.append(messageButton(name));
    if (name !== username && mine()) item.append(removeButton(name));
    return item;
  }

  function show() {
    const others = here.filter((name) => name !== username);
    if (kind === 'direct') {
      presence.textContent = others.length ? 'Here now' : 'Not here';
      presence.classList.toggle('here', others.length > 0);
      return;
    }
    presence.classList.add('here');
    presence.textContent = group
      ? `${here.length} of ${group.members.length} here`
      : `${here.length} here now`;
    find('people', HTMLDivElement).querySelector('ul')!
      .replaceChildren(...(group?.members ?? here).map(personItem));
    if (group) find('add-person', HTMLFormElement).hidden = !mine();
  }

  if (kind === 'group') {
    const form = find('add-person', HTMLFormElement);
    const field = form.querySelector('input')!;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const res = await attempt(
        socket.timeout(5000).emitWithAck('add-member', { roomId, username: field.value })
      );
      if (res.ok) field.value = '';
      else announce(res.error);
    });
    find('leave-group', HTMLButtonElement).addEventListener('click', async () => {
      if (!(await confirm('Leave this group? Someone has to add you to get back in.', 'Leave'))) return;
      const res = await attempt(socket.timeout(5000).emitWithAck('leave-group', { roomId }));
      if (!res.ok) announce(res.error);
    });
  }

  socket.on('room-users', (names) => {
    here = names;
    presence.hidden = false;
    show();
  });
  socket.on('members', (changed) => {
    group = changed;
    show();
  });
  // nobody knows who is here while the connection is down
  socket.on('disconnect', () => { presence.hidden = true; });

  return {
    mine,
    setGroup(joined: Group | null) {
      group = joined;
      if (!presence.hidden) show();
    }
  };
}
