import type { Ring } from '../types/events.d.ts';
import { find, paintAvatar } from './dom.js';
import { socket } from './socket.js';

const ANSWERED = 'answered call';

const card = find('ring', HTMLDivElement);
const rings = new Map<string, Ring>();
let sound: number | undefined;
let audio: AudioContext | undefined;

// Two soft notes. Browsers keep this silent until the page has been used once.
function play() {
  audio ??= new AudioContext();
  audio.resume().catch(() => {});
  [659, 880].forEach((pitch, i) => {
    const note = audio!.createOscillator();
    const volume = audio!.createGain();
    const start = audio!.currentTime + i * 0.22;
    note.frequency.value = pitch;
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.exponentialRampToValueAtTime(0.12, start + 0.03);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.4);
    note.connect(volume).connect(audio!.destination);
    note.start(start);
    note.stop(start + 0.45);
  });
}

const latest = () => [...rings.values()].at(-1);

function show() {
  const ring = latest();
  if (!ring) {
    clearInterval(sound);
    sound = undefined;
    card.hidePopover();
    return;
  }
  const group = ring.name !== ring.from;
  paintAvatar(card.querySelector('.avatar')!, ring.name, group ? 'group' : 'direct');
  card.querySelector('strong')!.textContent = ring.name;
  card.querySelector('.about')!.textContent =
    group ? `${ring.kind === 'video' ? 'Video' : 'Voice'} call from ${ring.from}` : `Incoming ${ring.kind} call`;
  if (sound !== undefined) return;
  card.showPopover();
  play();
  sound = window.setInterval(play, 2000);
}

// `answer` gets the first go at a call, for when its room is already open.
// Otherwise the room page picks it up. That goes through session storage and
// not the address, or any link could put someone in a call.
export function watchRings(answer: (roomId: string) => boolean = () => false) {
  socket.on('call-ring', (ring) => {
    rings.set(ring.roomId, ring);
    show();
  });
  socket.on('call-ring-end', (roomId) => {
    if (rings.delete(roomId)) show();
  });
  // it rings again after reconnecting if the call is still on
  socket.on('disconnect', () => {
    rings.clear();
    show();
  });

  find('accept', HTMLButtonElement).addEventListener('click', () => {
    const { roomId } = latest()!;
    rings.delete(roomId);
    show();
    if (answer(roomId)) return;
    sessionStorage.setItem(ANSWERED, roomId);
    location.assign(`/room/${roomId}`);
  });
  find('decline', HTMLButtonElement).addEventListener('click', () => {
    const { roomId } = latest()!;
    rings.delete(roomId);
    show();
    socket.emit('call-decline', { roomId });
  });
}

export function takeAnswered(roomId: string) {
  const answered = sessionStorage.getItem(ANSWERED) === roomId;
  sessionStorage.removeItem(ANSWERED);
  return answered;
}
