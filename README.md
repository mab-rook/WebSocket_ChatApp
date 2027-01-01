# WebSocket ChatApp

Chat rooms built in TypeScript with Express, Socket.IO, MongoDB and EJS. Users register, join an open room or start a direct chat with one other person, and talk in real time. Messages survive dropped connections and server restarts.

**Live demo: https://websocket-chatapp-production-c51b70f3.up.railway.app**

Register with any username, no email needed. Open it in two browsers to see messages, typing and the online list update live.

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

Node runs the TypeScript in `src` directly, so the server has no build step. The browser code in `client` is compiled to `public/js` by `npm run build`, which `npm run dev` does once at startup. To rebuild it as you edit, run `npm run build -- --watch` in a second terminal. With `npm start`, run `npm run build` first.

In production set `NODE_ENV=production` and a long random `SESSION_SECRET`. Session cookies are then only sent over HTTPS, so run it behind a proxy that terminates TLS.

## Deploying

The demo runs on [Railway](https://railway.com), which builds the `Dockerfile` and deploys `master` once the tests pass. The app service needs these variables:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `SESSION_SECRET` | a long random string |
| `MONGO_URI` | `${{MongoDB.MONGO_URL}}/chatapp?authSource=admin` |
| `PORT` | `3000` |
| `CLIENT_IP_HEADER` | `x-real-ip` |

`CLIENT_IP_HEADER` names the header that holds the visitor's address, which the login limit counts by. Leave it out on hosts that don't overwrite that header themselves, otherwise anyone can fake it.

MongoDB refuses to build indexes with less than 500 MB of free disk. On a small volume, add `--setParameter indexBuildMinAvailableDiskSpaceMB=50` to its start command.

## Tests

    npm run typecheck
    npm test

The tests start their own MongoDB, which is downloaded the first time. `test/reconnect.test.ts` also needs Google Chrome installed. It kills the server while two people are chatting, restarts it, and checks that both end up with every message, once and in order.

## How messages are delivered

1. The browser gives each message a `clientId` and shows it as pending.
2. The server saves it, acks the sender and sends it to everyone else in the room.
3. If the ack doesn't arrive, the browser sends the message again with the same `clientId`. A unique index on sender and `clientId` stops it from being stored twice.
4. After a reconnect the browser joins the room first and then asks for everything since the last message it is sure about. Joining first means nothing can slip in between. Duplicates are dropped by id.

Mongo ids from different processes are only ordered to the second, so step 4 starts ten seconds before the last known message instead of exactly at it.

History is loaded 50 messages at a time using the message id as the cursor and an index on room and id, so old pages cost the same as new ones.

## Who can read what

Open rooms are for every registered user. A direct chat is only for its two members. That is checked on the server in `src/services/rooms.ts`, and the page, the history and the socket all go through it. Anyone else gets the same "Room not found" as for an id that doesn't exist.

The sender of a message is always the user in the session, never something the browser sends. Logging out closes that session's sockets, and a socket left open is closed when its session runs out.

## Socket events

These are typed in `types/events.d.ts`, which the server and the browser both use. The server still checks every payload itself, since the types say nothing about what other clients send.

| Event | Direction | Payload |
| --- | --- | --- |
| `join-room` | client to server, acked | `{ roomId }` |
| `send-message` | client to server, acked | `{ roomId, clientId, content }` |
| `typing` | client to server | `roomId` |
| `message` | server to client | `{ id, roomId, user, content, timestamp }` |
| `typing` | server to client | `username` |
| `room-users` | server to client | `[username]` |

Acks are `{ ok: true, ... }` or `{ ok: false, error }`.

## Limits

- Direct chats are between two people, there are no private groups. Nothing tells you about a new message unless you have the chat open.
- There is no password reset, since accounts have no email address.
- It runs as one process. Running several needs a Socket.IO adapter such as Redis, sticky sessions, and a shared store for the rate limits.
- Pending messages live in the page, so closing the tab before they are sent loses them.
