export interface Quote {
  id: string;
  user: string;
  content: string;
  deleted?: true;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  user: string;
  content: string;
  timestamp: string;
  // something the user did, like adding a person, instead of something they wrote
  note?: true;
  edited?: true;
  deleted?: true;
  replyTo?: Quote;
  // id of the latest edit or deletion, which sort by time like message ids do
  change?: string;
}

export interface MessagePage {
  messages: ChatMessage[];
  hasMore: boolean;
  // changes made from here on may be missing from this page
  at: string;
}

export type RoomKind = 'open' | 'group' | 'direct';

export interface ChatSummary {
  id: string;
  name: string;
  kind: RoomKind;
  unread: number;
  last: { text: string; timestamp: string } | null;
}

export interface Group {
  members: string[];
  owner: string;
}

export type CallKind = 'voice' | 'video' | 'live';

export interface MediaState {
  mic: boolean;
  camera: boolean;
  screen: boolean;
}

export interface CallPerson extends MediaState {
  // one tab in the call, it stays the same when the connection drops
  peer: string;
  user: string;
}

export interface CallState {
  roomId: string;
  kind: CallKind;
  // in the order they joined, a live stream starts with the one streaming
  people: CallPerson[];
}

export interface Ring {
  roomId: string;
  name: string;
  from: string;
  kind: CallKind;
}

// What two browsers tell each other to get connected
export interface CallSignal {
  round?: number;
  description?: { type: 'offer' | 'answer'; sdp: string };
  candidate?: {
    candidate?: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
    usernameFragment?: string | null;
  };
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type Reply<T = object> = ({ ok: true } & T) | { ok: false; error: string };
type Ack<T = object> = (reply: Reply<T>) => void;

export interface ClientToServerEvents {
  'join-room': (payload: { roomId: string }, ack: Ack<{ group: Group | null }>) => void;
  'send-message': (
    payload: { roomId: string; clientId: string; content: string; replyTo?: string },
    ack: Ack<{ message: ChatMessage }>
  ) => void;
  'edit-message': (
    payload: { roomId: string; messageId: string; content: string },
    ack: Ack<{ message: ChatMessage }>
  ) => void;
  'delete-message': (
    payload: { roomId: string; messageId: string },
    ack: Ack<{ message: ChatMessage }>
  ) => void;
  read: (payload: { roomId: string; messageId: string }) => void;
  typing: (roomId: string) => void;
  'add-member': (payload: { roomId: string; username: string }, ack: Ack) => void;
  'remove-member': (payload: { roomId: string; username: string }, ack: Ack) => void;
  'leave-group': (payload: { roomId: string }, ack: Ack) => void;
  'call-join': (
    payload: MediaState & {
      roomId: string;
      peer: string;
      // start a call of this kind if there is none
      start?: CallKind;
      // true when coming back after losing the connection
      rejoin?: boolean;
    },
    ack: Ack<{ call: CallState; ice: IceServer[] }>
  ) => void;
  'call-leave': (payload: { roomId: string; peer: string }) => void;
  'call-decline': (payload: { roomId: string }) => void;
  'call-media': (payload: MediaState & { roomId: string; peer: string }) => void;
  'call-signal': (
    payload: { roomId: string; peer: string; to: string; signal: CallSignal }
  ) => void;
}

export interface ServerToClientEvents {
  message: (message: ChatMessage) => void;
  'message-changed': (message: ChatMessage) => void;
  typing: (username: string) => void;
  'room-users': (usernames: string[]) => void;
  members: (group: Group) => void;
  chats: (chats: ChatSummary[]) => void;
  'chat-removed': (roomId: string) => void;
  calls: (calls: CallState[]) => void;
  call: (update: { roomId: string; call: CallState | null }) => void;
  'call-ring': (ring: Ring) => void;
  'call-ring-end': (roomId: string) => void;
  'call-declined': (who: { roomId: string; user: string }) => void;
  'call-signal': (payload: { from: string; signal: CallSignal }) => void;
}
