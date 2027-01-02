import type {
  CallKind, CallPerson, CallState, IceServer, MediaState, RoomKind
} from '../types/events.d.ts';
import { announce, copy, find, paintAvatar } from './dom.js';
import { openCamera, openMedia, openMicrophone, type Facing } from './media.js';
import { createPeer, type Peer } from './peer.js';
import { takeAnswered } from './ring.js';
import { attempt, newId, socket } from './socket.js';

// what a home connection can usually upload, shared between everyone who watches
const UPLOAD = 3_000_000;
const SETTLE = 15_000;

interface Tile {
  box: HTMLElement;
  video: HTMLVideoElement;
}

interface Session {
  kind: CallKind;
  peer: string;
  // someone watching a live stream only receives
  watching: boolean;
  start: CallKind | undefined;
  ice: IceServer[];
  joined: boolean;
  returned: number;
  people: CallPerson[];
  audio: MediaStreamTrack | null;
  video: MediaStreamTrack | null;
  screen: MediaStreamTrack | null;
  facing: Facing;
  peers: Map<string, Peer>;
  tiles: Map<string, Tile>;
  since: number;
}

interface Place {
  roomId: string;
  kind: RoomKind;
  chatShown: () => void;
}

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

function clockOf(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return `${hours ? `${hours}:` : ''}${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

export function setupCall({ roomId, kind: roomKind, chatShown }: Place) {
  const room = find('room', HTMLElement);
  const stage = find('call', HTMLElement);
  const info = find('call-info', HTMLParagraphElement);
  const tiles = find('tiles', HTMLDivElement);
  const bar = find('call-bar', HTMLDivElement);
  const join = bar.querySelector('button')!;
  const menuButton = find('call-button', HTMLButtonElement);
  const menu = find('call-menu', HTMLDivElement);
  const soundButton = find('sound', HTMLButtonElement);
  const controls = Object.fromEntries(
    [...stage.querySelectorAll<HTMLButtonElement>('[data-do]')].map((button) => [button.dataset.do, button])
  ) as Record<'mic' | 'camera' | 'flip' | 'screen' | 'chat' | 'leave', HTMLButtonElement>;

  // Links open in a new tab during a call, because leaving the page would end it
  const newTabs = document.createElement('base');
  newTabs.target = '_blank';

  let current: CallState | null = null;
  let session: Session | null = null;
  let opening = false;
  let chatOpen = true;
  let clock = 0;
  let wake: WakeLockSentinel | null = null;

  const mediaOf = ({ audio, video, screen }: Session): MediaState => ({
    mic: Boolean(audio?.enabled),
    camera: Boolean(video),
    screen: Boolean(screen)
  });

  function showInfo() {
    if (!session) return;
    const { kind, people, since } = session;
    const watching = people.length - 1;
    if (kind === 'live') info.textContent = `Live, ${watching} watching`;
    else if (people.length > 1) info.textContent = clockOf(Date.now() - since);
    else info.textContent = roomKind === 'direct' ? 'Calling...' : 'Waiting for others to join';
  }

  function showBar() {
    bar.hidden = !current || Boolean(session);
    room.classList.toggle('has-bar', !bar.hidden);
    menuButton.hidden = Boolean(current || session);
    if (!current) return;
    const names = current.people.map(({ user }) => user);
    const live = current.kind === 'live';
    bar.querySelector('p')!.textContent = live
      ? `${names[0]} is live`
      : `${current.kind === 'video' ? 'Video' : 'Voice'} call with ${names.join(', ')}`;
    join.textContent = live ? 'Watch' : 'Join';
  }

  function showControls() {
    if (!session) return;
    const { watching, audio, video, screen } = session;
    controls.mic.ariaPressed = String(Boolean(audio?.enabled));
    controls.camera.ariaPressed = String(Boolean(video));
    controls.screen.ariaPressed = String(Boolean(screen));
    controls.chat.ariaPressed = String(chatOpen);
    controls.mic.hidden = controls.camera.hidden = watching;
    controls.screen.hidden = watching || !navigator.mediaDevices?.getDisplayMedia;
    controls.flip.hidden = watching || !video || !matchMedia('(pointer: coarse)').matches;
    controls.leave.ariaLabel = watching ? 'Stop watching' : session.kind === 'live' ? 'End the stream' : 'Hang up';
  }

  function play(video: HTMLVideoElement) {
    video.play().catch((err: DOMException) => {
      if (err.name !== 'NotAllowedError' || video.muted) return;
      // the browser wants a click before it makes a sound
      video.muted = true;
      soundButton.hidden = false;
      video.play().catch(() => {});
    });
  }

  function showTile(person: CallPerson) {
    const { tiles: shown, peers, peer, screen, video, facing } = session!;
    const self = person.peer === peer;
    let tile = shown.get(person.peer);
    if (!tile) {
      const box = copy('tile');
      tile = { box, video: box.querySelector('video')! };
      paintAvatar(box.querySelector('.avatar')!, person.user);
      box.querySelector('.who')!.textContent = self ? 'You' : person.user;
      tile.video.muted = self;
      shown.set(person.peer, tile);
      tiles.append(box);
    }
    const connection = peers.get(person.peer);
    const { box } = tile;
    box.classList.toggle('seen', person.camera || person.screen);
    box.classList.toggle('whole', person.screen);
    box.classList.toggle('mirrored', self && !screen && facing === 'user');
    box.classList.toggle('muted', !person.mic);
    box.querySelector<HTMLElement>('.state')!.hidden = self || Boolean(connection?.connected());

    if (self) {
      const track = screen ?? video;
      const [showing] = (tile.video.srcObject as MediaStream | null)?.getTracks() ?? [];
      if (showing === track) return;
      tile.video.srcObject = track ? new MediaStream([track]) : null;
      if (track) play(tile.video);
    } else if (connection && tile.video.srcObject !== connection.stream) {
      tile.video.srcObject = connection.stream;
      play(tile.video);
    }
  }

  function connectTo(id: string, offers: boolean) {
    const mine = session!;
    const live = mine.kind === 'live';
    const connection = createPeer({
      ice: mine.ice,
      offers,
      direction: !live ? 'sendrecv' : mine.watching ? 'recvonly' : 'sendonly',
      tracks: () => ({ audio: mine.audio, video: mine.screen ?? mine.video }),
      send: (signal) => socket.emit('call-signal', { roomId, peer: mine.peer, to: id, signal }),
      changed: () => session === mine && showPeople()
    });
    mine.peers.set(id, connection);
    return connection;
  }

  function showPeople() {
    const mine = session;
    if (!mine) return;
    const { people, peers, peer } = mine;
    const live = mine.kind === 'live';
    const me = people.findIndex((person) => person.peer === peer);

    people.forEach((person, i) => {
      if (person.peer === peer || peers.has(person.peer)) return;
      // viewers only connect to the one streaming, who comes first
      if (live && i !== 0 && me !== 0) return;
      if (i < me) connectTo(person.peer, true);
    });

    // After a server restart people sign up again one by one. Until they had the
    // time to do that, someone we still see and hear hasn't left.
    const settling = Date.now() - mine.returned < SETTLE;
    for (const [id, connection] of peers) {
      if (people.some((person) => person.peer === id)) continue;
      if (settling && connection.connected()) continue;
      connection.close();
      peers.delete(id);
    }
    const shown = live ? people.slice(0, 1) : people;
    for (const [id, { box, video }] of mine.tiles) {
      if (peers.has(id) || shown.some((person) => person.peer === id)) continue;
      video.srcObject = null;
      box.remove();
      mine.tiles.delete(id);
    }
    for (const person of shown) showTile(person);
    tiles.dataset.count = String(mine.tiles.size);

    const share = Math.max(peers.size, 1);
    for (const connection of peers.values()) {
      connection.limit(Math.min(1_500_000, UPLOAD / share), share > 3 ? 2 : 1);
    }
    showInfo();
    showControls();
  }

  function update(call: CallState | null) {
    current = call;
    if (session?.joined) {
      if (!call) end(session.watching ? 'The stream has ended' : 'The call has ended');
      else if (!call.people.some((person) => person.peer === session!.peer)) {
        end('You joined this call somewhere else');
      } else {
        if (session.people.length < 2 && call.people.length > 1) session.since = Date.now();
        session.people = call.people;
        showPeople();
      }
    }
    showBar();
  }

  async function signUp(mine: Session, rejoin: boolean) {
    const { peer, start } = mine;
    const sent = mediaOf(mine);
    const res = await attempt(socket.timeout(8000).emitWithAck('call-join', {
      roomId, peer, start, rejoin, ...sent
    }));
    if (session !== mine) {
      socket.emit('call-leave', { roomId, peer });
      return;
    }
    if (!res.ok) throw new Error(res.error);
    mine.ice = res.ice;
    mine.joined = true;
    if (rejoin) {
      mine.returned = Date.now();
      setTimeout(() => session === mine && showPeople(), SETTLE);
      for (const connection of mine.peers.values()) connection.nudge();
    }
    update(res.call);
    // the buttons already work while this is under way
    const { mic, camera, screen } = mediaOf(mine);
    if (mic !== sent.mic || camera !== sent.camera || screen !== sent.screen) publish();
  }

  // A track also ends by itself, when a webcam is unplugged, a phone takes the
  // camera back or the browser's own button stops the screen
  function use(mine: Session, kind: 'audio' | 'video' | 'screen', track: MediaStreamTrack | null) {
    mine[kind] = track;
    track?.addEventListener('ended', () => {
      if (session !== mine || mine[kind] !== track) return;
      mine[kind] = null;
      publish();
      if (kind !== 'screen') announce(`Your ${kind === 'video' ? 'camera' : 'microphone'} stopped`);
    });
  }

  function setOpening(value: boolean) {
    opening = value;
    join.disabled = menuButton.disabled = value;
  }

  // Without a kind this joins the call that is already going on
  async function open(start?: CallKind) {
    const kind = start ?? current?.kind;
    if (session || opening || !kind) return;
    setOpening(true);
    try {
      const watching = kind === 'live' && !start;
      const media = watching ? { audio: null, video: null } : await openMedia(kind);
      const mine: Session = {
        audio: null,
        video: null,
        screen: null,
        kind,
        peer: newId(),
        watching,
        start,
        ice: [],
        joined: false,
        returned: 0,
        people: [],
        facing: 'user',
        peers: new Map(),
        tiles: new Map(),
        since: Date.now()
      };
      use(mine, 'audio', media.audio);
      use(mine, 'video', media.video);
      session = mine;
      chatOpen = kind === 'live' || !matchMedia('(max-width: 860px)').matches;
      document.head.append(newTabs);
      room.classList.add('calling');
      stage.hidden = false;
      stage.dataset.kind = kind;
      showChat();
      showBar();
      showControls();
      clock = window.setInterval(showInfo, 1000);
      // keeps a phone from locking, which would stop the camera
      navigator.wakeLock?.request('screen').then((lock) => {
        if (session === mine) wake = lock;
        else lock.release();
      }, () => {});
      await signUp(mine, false);
      // from now on we may bring the call back after a server restart
      if (!watching) mine.start = kind;
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Could not join the call';
      if (session) end(text);
      else announce(text);
    } finally {
      setOpening(false);
    }
  }

  function end(text?: string) {
    const old = session;
    if (!old) return;
    session = null;
    if (old.joined && socket.connected) socket.emit('call-leave', { roomId, peer: old.peer });
    for (const connection of old.peers.values()) connection.close();
    for (const track of [old.audio, old.video, old.screen]) track?.stop();
    for (const { video } of old.tiles.values()) video.srcObject = null;
    tiles.replaceChildren();
    clearInterval(clock);
    wake?.release().catch(() => {});
    wake = null;
    newTabs.remove();
    soundButton.hidden = true;
    stage.hidden = true;
    room.classList.remove('calling', 'chat-hidden');
    chatOpen = true;
    chatShown();
    showBar();
    if (text) announce(text);
  }

  // Tells everyone, and every connection, what we are sending now
  function publish() {
    const mine = session!;
    for (const connection of mine.peers.values()) connection.refresh();
    const media = mediaOf(mine);
    mine.people = mine.people.map((person) =>
      (person.peer === mine.peer ? { ...person, ...media } : person));
    if (mine.joined) socket.emit('call-media', { roomId, peer: mine.peer, ...media });
    showPeople();
  }

  function showChat() {
    room.classList.toggle('chat-hidden', !chatOpen);
    if (chatOpen) {
      controls.chat.classList.remove('news');
      chatShown();
    }
    showControls();
  }

  // Runs a change to our own microphone or camera. Permission questions take a
  // while, and by the time they are answered the call may be over.
  function change(button: HTMLButtonElement, job: (mine: Session) => Promise<void>) {
    button.addEventListener('click', async () => {
      const mine = session;
      if (!mine) return;
      button.disabled = true;
      try {
        await job(mine);
      } catch (err) {
        // closing the screen picker is not a problem worth mentioning
        if (!(err instanceof DOMException)) announce((err as Error).message);
      } finally {
        button.disabled = false;
      }
      if (session === mine) publish();
      else for (const track of [mine.audio, mine.video, mine.screen]) track?.stop();
    });
  }

  change(controls.mic, async (mine) => {
    if (mine.audio) mine.audio.enabled = !mine.audio.enabled;
    else use(mine, 'audio', await openMicrophone());
  });
  change(controls.camera, async (mine) => {
    // stopping it, and not just hiding the picture, turns the light off
    mine.video?.stop();
    use(mine, 'video', mine.video ? null : await openCamera(mine.facing));
  });
  change(controls.flip, async (mine) => {
    // most phones can only have one camera open
    mine.video?.stop();
    mine.facing = mine.facing === 'user' ? 'environment' : 'user';
    mine.video = null;
    use(mine, 'video', await openCamera(mine.facing));
  });
  change(controls.screen, async (mine) => {
    if (mine.screen) {
      mine.screen.stop();
      mine.screen = null;
      return;
    }
    const [track] = (await navigator.mediaDevices.getDisplayMedia({ video: true })).getVideoTracks();
    use(mine, 'screen', track);
  });
  controls.chat.addEventListener('click', () => {
    chatOpen = !chatOpen;
    showChat();
  });
  controls.leave.addEventListener('click', () => end());

  soundButton.addEventListener('click', () => {
    soundButton.hidden = true;
    for (const [id, { video }] of session?.tiles ?? []) video.muted = id === session!.peer;
  });
  join.addEventListener('click', () => open());
  menu.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-kind]');
    if (!button) return;
    menu.hidePopover();
    open(button.dataset.kind as CallKind);
  });

  socket.on('calls', (calls) => {
    update(calls.find((call) => call.roomId === roomId) ?? null);
    if (takeAnswered(roomId)) {
      if (current) open();
      else announce('That call is over');
    }
  });
  socket.on('call', (changed) => {
    if (changed.roomId === roomId) update(changed.call);
  });
  socket.on('call-declined', (who) => {
    if (who.roomId === roomId && session) announce(`${who.user} can't talk right now`);
  });
  socket.on('call-signal', ({ from, signal }) => {
    if (!session) return;
    (session.peers.get(from) ?? connectTo(from, false)).receive(signal);
  });
  socket.on('message', () => {
    if (session && !chatOpen) controls.chat.classList.add('news');
  });

  socket.on('disconnect', () => {
    if (session) session.joined = false;
  });
  // The call itself goes on without the server, we only have to sign up again
  socket.on('connect', async () => {
    const mine = session;
    const connection = socket.id;
    if (!mine?.people.length) return;
    // If the others are gone too it was our own network. They may have given up
    // on us by now, so start over with them. Only a streamer has to stay who they
    // were, since the stream hangs on them.
    const streaming = mine.kind === 'live' && !mine.watching;
    const connections = [...mine.peers.values()];
    if (connections.length && !streaming && !connections.some((peer) => peer.connected())) {
      for (const old of connections) old.close();
      mine.peers.clear();
      mine.peer = newId();
    }
    const deadline = Date.now() + SETTLE;
    while (session === mine && socket.id === connection) {
      try {
        return await signUp(mine, true);
      } catch (err) {
        if (socket.id !== connection) return;
        // whoever is streaming may not be back yet
        if (Date.now() > deadline) return end((err as Error).message);
        await sleep(2000);
      }
    }
  });

  window.addEventListener('pagehide', () => end());

  return {
    active: () => Boolean(session),
    leave: () => end(),
    answer() {
      if (!session) open();
    }
  };
}
