# WebSocket ChatApp

Chat rooms built in TypeScript with Express, Socket.IO, MongoDB and EJS. Users register, join an open room or start a direct chat with one other person, and talk in real time. Messages survive dropped connections and server restarts.

**Live demo: https://websocket-chatapp-production-c51b70f3.up.railway.app**

Register with any username, no email needed. Open it in two browsers to see messages, typing, unread counts and the online list update live.

## Running it

With Docker:

    docker compose up --build

Without Docker you need Node 24.12 or newer and a running MongoDB. Create a `.env` file in the project root:

    MONGO_URI=mongodb://127.0.0.1:27017/chatapp
    SESSION_SECRET=any long random string
    PORT=3000

Then:

    npm install
    npm run dev

Then open http://localhost:3000.

Node runs the TypeScript in `src` directly, so the server has no build step. The browser code in `client`, and the little it has in common with the server in `shared`, is compiled to `public/js` by `npm run build`, which `npm run dev` does once at startup. To rebuild it as you edit, run `npm run build -- --watch` in a second terminal. With `npm start`, run `npm run build` first.

In production set `NODE_ENV=production` and a long random `SESSION_SECRET`. Session cookies are then only sent over HTTPS, so run it behind a proxy that terminates TLS.

## Deploying

The demo runs on [Railway](https://railway.com), which builds the `Dockerfile` and deploys `master` once the tests pass. The database is a free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster in the same part of Europe. The app needs these variables:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `SESSION_SECRET` | a long random string |
| `MONGO_URI` | `mongodb+srv://user:password@cluster.mongodb.net/chatapp` |
| `PORT` | `3000` |
| `CLIENT_IP_HEADER` | `x-real-ip` |

`CLIENT_IP_HEADER` names the header that holds the visitor's address, which the login limit counts by. Leave it out on hosts that don't overwrite that header themselves, otherwise anyone can fake it.

The database user only needs `readWrite` on `chatapp`. The app has no fixed outgoing address on Railway, so the Atlas access list has to allow any address, and a long random password is what keeps others out. Atlas pauses a free cluster after 30 days without a connection.

## Tests

    npm run typecheck
    npm test

The tests start their own MongoDB, which is downloaded the first time. `test/layout.test.ts`, `test/reconnect.test.ts` and `test/unread.test.ts` also need Google Chrome installed. The reconnect test kills the server while two people are chatting, restarts it, and checks that both end up with every message, once and in order.

## How messages are delivered

1. The browser gives each message a `clientId` and shows it as pending.
2. The server saves it, acks the sender and sends it to everyone else in the room.
3. If the ack doesn't arrive, the browser sends the message again with the same `clientId`. A unique index on sender and `clientId` stops it from being stored twice.
4. After a reconnect the browser joins the room first and then asks for everything since the last message it is sure about. Joining first means nothing can slip in between. Duplicates are dropped by id.

Mongo ids from different processes are only ordered to the second, so step 4 starts ten seconds before the last known message instead of exactly at it.

History is loaded 50 messages at a time using the message id as the cursor and an index on room and id, so old pages cost the same as new ones.

## Unread counts

Each direct chat remembers, for each of the two people, the newest message they have seen. The unread count is the number of messages from the other person after that one, so it can't drift and needs no counter to keep in step. Counting stops at 100 and shows as 99+.

A message counts as seen when the chat is open, the tab is visible and the list is scrolled to the bottom. The server sends the new count and the last message to every tab both people have open, which keeps the previews and the order of the chat list current. A tab gets the full list each time it connects, which covers anything missed while offline. Open rooms have no unread counts.

## Interface

- On a wide screen the chat list stays next to the open chat. Below 860 pixels there is one or the other, with a back button that shows the total unread count.
- Messages from the same person within five minutes share one heading, and each day starts with a label.
- If you are reading older messages, new ones don't move the page. A button appears that takes you down to them.
- Enter sends and Shift+Enter starts a new line. On a touch screen Enter starts a new line, since there is no other way to get one there.
- A half written message is kept per chat until the tab is closed.
- Text has a contrast of at least 4.5 to 1, everything works from the keyboard, and animations are off for people who ask their system for less motion.

The font is [Inter](https://rsms.me/inter/), served by the app itself. Its license is in `public/fonts`.

## Who can read what

Open rooms are for every registered user. A direct chat is only for its two members. That is checked on the server in `src/services/rooms.ts`, and the page, the history and the socket all go through it. Anyone else gets the same "Room not found" as for an id that doesn't exist.

The sender of a message is always the user in the session, never something the browser sends. Logging out closes that session's sockets, and a socket left open is closed when its session runs out.

## Socket events

These are typed in `types/events.d.ts`, which the server and the browser both use. The server still checks every payload itself, since the types say nothing about what other clients send.

| Event | Direction | Payload |
| --- | --- | --- |
| `join-room` | client to server, acked | `{ roomId }` |
| `send-message` | client to server, acked | `{ roomId, clientId, content }` |
| `read` | client to server | `{ roomId, messageId }` |
| `typing` | client to server | `roomId` |
| `message` | server to client | `{ id, roomId, user, content, timestamp }` |
| `typing` | server to client | `username` |
| `room-users` | server to client | `[username]` |
| `chats` | server to client | `[{ id, name, unread, last }]`, where `last` is `{ content, mine, timestamp }` or `null` |

Acks are `{ ok: true, ... }` or `{ ok: false, error }`.

## Limits

- Direct chats are between two people, there are no private groups.
- There are no notifications outside the app, unread counts only show while a page is open.
- There is no password reset, since accounts have no email address.
- It runs as one process. Running several needs a Socket.IO adapter such as Redis, sticky sessions, and a shared store for the rate limits.
- Pending messages live in the page. The browser warns before closing a tab that still has some, but closing it anyway loses them.
