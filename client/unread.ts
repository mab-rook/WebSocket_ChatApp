import { socket } from './socket.js';

const counts = new Map<string, number>();
const total = document.getElementById('unread')!;
const list = document.getElementById('chats');
const title = document.title;

const label = (count: number) => (count > 99 ? '99+' : String(count));

function showTotal() {
  const sum = [...counts.values()].reduce((a, b) => a + b, 0);
  total.hidden = !sum;
  total.textContent = `${label(sum)} unread`;
  document.title = sum ? `(${label(sum)}) ${title}` : title;
}

// Only the home page has the list. A chat someone else just started isn't in
// it yet.
function showInList(id: string, name: string, unread: number) {
  if (!list) return;
  let link = list.querySelector<HTMLAnchorElement>(`a[href="/room/${id}"]`);
  if (!link) {
    const item = document.createElement('li');
    link = document.createElement('a');
    link.href = `/room/${id}`;
    link.textContent = name;
    item.append(link, ' ', document.createElement('strong'));
    list.append(item);
  }
  link.parentElement!.querySelector('strong')!.textContent = unread ? `${label(unread)} unread` : '';
}

// The chat being read right now would otherwise flash a count for every
// message that comes in, until the server hears that it was seen.
export function watchUnread(isReading: (roomId: string) => boolean = () => false) {
  socket.on('chats', (chats) => {
    for (const { id, name, unread } of chats) {
      counts.set(id, isReading(id) ? 0 : unread);
      showInList(id, name, unread);
    }
    showTotal();
  });
}
