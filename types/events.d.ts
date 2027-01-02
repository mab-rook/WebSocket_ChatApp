export interface ChatMessage {
  id: string;
  roomId: string;
  user: string;
  content: string;
  timestamp: string;
}

export interface MessagePage {
  messages: ChatMessage[];
  hasMore: boolean;
}

export interface ChatSummary {
  id: string;
  name: string;
  unread: number;
  last: { content: string; mine: boolean; timestamp: string } | null;
}

export type Reply<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export interface ClientToServerEvents {
  'join-room': (payload: { roomId: string }, ack: (reply: Reply) => void) => void;
  'send-message': (
    payload: { roomId: string; clientId: string; content: string },
    ack: (reply: Reply<{ message: ChatMessage }>) => void
  ) => void;
  read: (payload: { roomId: string; messageId: string }) => void;
  typing: (roomId: string) => void;
}

export interface ServerToClientEvents {
  message: (message: ChatMessage) => void;
  typing: (username: string) => void;
  'room-users': (usernames: string[]) => void;
  chats: (chats: ChatSummary[]) => void;
}
