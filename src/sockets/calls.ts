import { isId } from '../db.ts';
import { Rejected } from '../errors.ts';
import { createLimit } from '../limit.ts';
import { iceServers } from '../services/ice.ts';
import { enter } from '../services/rooms.ts';
import type {
  CallKind, CallPerson, CallSignal, CallState, MediaState, Ring, RoomKind
} from '../../types/events.d.ts';
import type { SessionUser } from '../../types/session.d.ts';
import { handle, type ChatServer, type ChatSocket } from './server.ts';

// Everyone in a call sends their picture to everyone else, and the one
// streaming sends it to every viewer. Home connections don't go further.
const MAX_PEOPLE = 6;
const MAX_VIEWERS = 10;
const RING_TIME = 40_000;
// how long someone who lost the connection keeps their place
const GRACE = 15_000;
const PEER = /^[a-f0-9]{16,32}$/;

interface Person extends CallPerson {
  userId: string;
  socketId: string;
  lost?: NodeJS.Timeout;
}

interface Call {
  kind: CallKind;
  room: { kind: RoomKind; members: string[] };
  startedBy: SessionUser;
  startedAt: number;
  host: string;
  people: Map<string, Person>;
  answered: boolean;
  ring: Ring;
  ringing: Set<string>;
  ringTimer?: NodeJS.Timeout;
}

type AddNote = (roomId: string, user: SessionUser, text: string, members: string[]) => Promise<void>;

const isKind = (value: unknown): value is CallKind =>
  value === 'voice' || value === 'video' || value === 'live';

const readMedia = ({ mic, camera, screen }: Record<string, unknown>): MediaState => ({
  mic: mic === true,
  camera: camera === true,
  screen: screen === true
});

function describe({ kind, room, answered, startedAt }: Call) {
  const minutes = Math.round((Date.now() - startedAt) / 60_000);
  const length = minutes ? `${minutes} min` : 'under a minute';
  if (kind === 'live') return `went live, ${length}`;
  if (!answered && room.members.length) return 'called, no answer';
  return `started a ${kind} call, ${length}`;
}

// The server only keeps track of who is in which call and passes on what two
// browsers need to find each other. Sound and picture never come through here,
// so a call goes on while the server restarts, and everyone signs up again.
export function setupCalls(io: ChatServer, addNote: AddNote) {
  const calls = new Map<string, Call>();
  const allowCall = createLimit(6, 60_000);
  // a bad connection signs up again every time it comes back
  const allowJoin = createLimit(30, 60_000);
  const allowSignal = createLimit(600, 10_000);

  const stateOf = (roomId: string, { kind, people }: Call): CallState => ({
    roomId,
    kind,
    people: [...people.values()].map(({ peer, user, mic, camera, screen }) =>
      ({ peer, user, mic, camera, screen }))
  });

  const canSee = ({ room }: Call, userId: string) =>
    room.kind === 'open' || room.members.includes(userId);

  // Everyone who can see the room hears about its call, whatever page they are on
  function tell(roomId: string, call: Call) {
    const update = { roomId, call: calls.has(roomId) ? stateOf(roomId, call) : null };
    if (call.room.kind === 'open') io.emit('call', update);
    else if (call.room.members.length) {
      io.to(call.room.members.map((id) => `user:${id}`)).emit('call', update);
    }
  }

  function stopRinging(roomId: string, call: Call, userIds = [...call.ringing]) {
    for (const id of userIds) {
      if (call.ringing.delete(id)) io.to(`user:${id}`).emit('call-ring-end', roomId);
    }
    if (!call.ringing.size) clearTimeout(call.ringTimer);
  }

  function finish(roomId: string, call: Call) {
    calls.delete(roomId);
    for (const { lost } of call.people.values()) clearTimeout(lost);
    stopRinging(roomId, call);
    tell(roomId, call);
    addNote(roomId, call.startedBy, describe(call), call.room.members).catch(console.error);
  }

  function startRinging(roomId: string, call: Call) {
    call.ringing = new Set(call.room.members.filter((id) => id !== call.startedBy._id));
    for (const id of call.ringing) io.to(`user:${id}`).emit('call-ring', call.ring);
    call.ringTimer = setTimeout(() => {
      stopRinging(roomId, call);
      if (!call.answered && call.room.kind === 'direct') finish(roomId, call);
    }, RING_TIME).unref();
  }

  function remove(roomId: string, peer: string) {
    const call = calls.get(roomId);
    if (!call?.people.has(peer)) return;
    clearTimeout(call.people.get(peer)!.lost);
    call.people.delete(peer);
    const over = !call.people.size
      || call.room.kind === 'direct'
      || (call.kind === 'live' && call.host === peer);
    if (over) finish(roomId, call);
    else tell(roomId, call);
  }

  function connect(socket: ChatSocket) {
    const { user } = socket.data;

    // the call and the person in it that this socket speaks for
    function own(roomId: unknown, peer: unknown) {
      const call = calls.get(String(roomId));
      const person = call?.people.get(String(peer));
      if (!call || person?.socketId !== socket.id) throw new Rejected('You are not in that call');
      return { call, person };
    }

    const visible = [...calls].filter(([, call]) => canSee(call, user._id));
    socket.emit('calls', visible.map(([roomId, call]) => stateOf(roomId, call)));
    for (const [, call] of visible) {
      if (call.ringing.has(user._id)) socket.emit('call-ring', call.ring);
    }

    socket.on('call-join', handle(async ({ roomId, peer, start, rejoin, ...media }) => {
      if (typeof peer !== 'string' || !PEER.test(peer)) throw new Rejected('Invalid peer');
      if (!allowJoin(user._id)) throw new Rejected('Too many attempts, try again in a minute');
      const room = await enter(roomId, user);
      if (!room || !isId(roomId)) throw new Rejected('Room not found');
      const ice = await iceServers();
      if (!socket.connected) throw new Rejected('Connection lost');

      let call = calls.get(roomId);
      const known = call?.people.get(peer);
      if (known && known.userId !== user._id) throw new Rejected('Invalid peer');

      if (call) {
        const taken = start === 'live' ? !known : isKind(start) && start !== call.kind;
        if (taken) {
          throw new Rejected(`There is already a ${call.kind === 'live' ? 'live stream' : 'call'} here`);
        }
      } else {
        if (!isKind(start)) throw new Rejected('That call is over');
        if (start === 'live' && room.kind === 'direct') throw new Rejected('Go live in a group or a room');
        if (!rejoin && !allowCall(user._id)) {
          throw new Rejected('Too many calls, try again in a minute');
        }
        call = {
          kind: start,
          room,
          startedBy: user,
          startedAt: Date.now(),
          host: peer,
          people: new Map(),
          answered: Boolean(rejoin),
          ring: { roomId, name: room.title ?? user.username, from: user.username, kind: start },
          ringing: new Set()
        };
        calls.set(roomId, call);
        if (start !== 'live' && !call.answered) startRinging(roomId, call);
      }

      // one tab per person, the newest wins
      for (const [id, other] of call.people) {
        if (other.userId !== user._id || id === peer) continue;
        if (call.kind === 'live' && id === call.host) throw new Rejected('You are the one streaming');
        clearTimeout(other.lost);
        call.people.delete(id);
      }
      const limit = call.kind === 'live' ? MAX_VIEWERS + 1 : MAX_PEOPLE;
      if (!known && call.people.size >= limit) {
        throw new Rejected(call.kind === 'live' ? 'The stream is full' : 'The call is full');
      }

      clearTimeout(known?.lost);
      call.people.set(peer, {
        peer,
        user: user.username,
        userId: user._id,
        socketId: socket.id,
        ...readMedia(media)
      });
      if (user._id !== call.startedBy._id) call.answered = true;
      stopRinging(roomId, call, [user._id]);
      tell(roomId, call);
      return { call: stateOf(roomId, call), ice };
    }));

    socket.on('call-leave', handle(({ roomId, peer }) => {
      own(roomId, peer);
      remove(String(roomId), String(peer));
      return {};
    }));

    socket.on('call-decline', handle(({ roomId }) => {
      const call = calls.get(String(roomId));
      if (!call?.ringing.has(user._id)) return {};
      stopRinging(String(roomId), call, [user._id]);
      for (const { socketId } of call.people.values()) {
        io.to(socketId).emit('call-declined', { roomId: String(roomId), user: user.username });
      }
      if (call.room.kind === 'direct') finish(String(roomId), call);
      return {};
    }));

    socket.on('call-media', handle(({ roomId, peer, ...media }) => {
      const { call, person } = own(roomId, peer);
      Object.assign(person, readMedia(media));
      tell(String(roomId), call);
      return {};
    }));

    socket.on('call-signal', handle(({ roomId, peer, to, signal }) => {
      const { call, person } = own(roomId, peer);
      const target = call.people.get(String(to));
      if (!target || typeof signal !== 'object' || !signal) throw new Rejected('Invalid signal');
      // viewers have no business with each other
      if (call.kind === 'live' && ![person.peer, target.peer].includes(call.host)) {
        throw new Rejected('Invalid signal');
      }
      if (!allowSignal(user._id)) throw new Rejected('Too many signals');
      io.to(target.socketId).emit('call-signal', {
        from: person.peer,
        signal: signal as CallSignal
      });
      return {};
    }));

    socket.on('disconnect', () => {
      for (const [roomId, { people }] of calls) {
        for (const person of people.values()) {
          if (person.socketId !== socket.id) continue;
          person.lost = setTimeout(() => remove(roomId, person.peer), GRACE).unref();
        }
      }
    });
  }

  function setMembers(roomId: string, members: string[]) {
    const call = calls.get(roomId);
    if (call) call.room.members = members;
  }

  function drop(roomId: string, userId: string) {
    const call = calls.get(roomId);
    if (!call) return;
    stopRinging(roomId, call, [userId]);
    io.to(`user:${userId}`).emit('call', { roomId, call: null });
    for (const person of [...call.people.values()]) {
      if (person.userId === userId) remove(roomId, person.peer);
    }
  }

  return { connect, setMembers, drop };
}
