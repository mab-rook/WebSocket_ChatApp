# WebSocket ChatApp

A chat app built in TypeScript with Express, Socket.IO, MongoDB and EJS. People talk one to one, in groups or in open rooms. They can reply to, edit and delete messages, make voice and video calls, share their screen and stream live. Messages survive dropped connections and server restarts, and so do calls.

**Live demo: https://websocket-chatapp-production-c51b70f3.up.railway.app**

Register with any username, no email needed. Open it in two browsers to see messages, typing, unread counts and the online list update live, or to call yourself.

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

Then open http://localhost:3000. Browsers only hand out the camera and microphone over HTTPS or on `localhost`, so calls don't work on a plain `http://` address in your network.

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
| `TURN_KEY_ID`, `TURN_KEY_TOKEN` | optional, a [Cloudflare TURN key](https://developers.cloudflare.com/realtime/turn/) for calls |

`CLIENT_IP_HEADER` names the header that holds the visitor's address, which the login limit counts by. Leave it out on hosts that don't overwrite that header themselves, otherwise anyone can fake it.

Without the TURN key calls still work between most home networks. Some company and mobile networks block direct connections, and people there need it to get through.

The database user only needs `readWrite` on `chatapp`. The app has no fixed outgoing address on Railway, so the Atlas access list has to allow any address, and a long random password is what keeps others out. Atlas pauses a free cluster after 30 days without a connection.

## Tests

    npm run typecheck
    npm test

The tests start their own MongoDB, which is downloaded the first time. Google Chrome has to be installed as well, because the editing, layout, reconnect, unread and video tests run in a real browser. The reconnect test kills the server while two people are chatting, restarts it, and checks that both end up with every message, once and in order. It does the same during a video call. The calls use a drawn picture instead of a camera, and the tests check that it is really moving on the other side.

## How messages are delivered

1. The browser gives each message a `clientId` and shows it as pending.
2. The server saves it, acks the sender and sends it to everyone else in the room.
3. If the ack doesn't arrive, the browser sends the message again with the same `clientId`. A unique index on sender and `clientId` stops it from being stored twice.
4. After a reconnect the browser joins the room first and then asks for everything since the last message it is sure about. Joining first means nothing can slip in between. Duplicates are dropped by id.

Mongo ids from different processes are only ordered to the second, so step 4 starts ten seconds before the last known message instead of exactly at it.

History is loaded 50 messages at a time using the message id as the cursor and an index on room and id, so old pages cost the same as new ones.

One connection's messages are saved one at a time, so two sent right after each other can't swap places.

## Replies, edits and deletions

A reply stores the id of the original and not its text, so the quote changes along with it. Editing is for the author. Deleting is for the author and for whoever made the room or group, and it erases the text from the database. The message itself stays as "Message deleted", so replies and unread markers still have something to point at.

Every edit and deletion puts a new id in the message's `change` field. After a reconnect the browser asks for all changes since the last one it knows, in the same way it asks for messages. The app keeps the newest version it has seen, so a page of history that was already on its way can't bring old text back.

## Groups

A group has up to 50 members. Whoever makes it is the owner and can add and remove people. New members can read what was said before. If the owner leaves, the group goes to whoever has been in it longest, and when the last person leaves it is deleted along with its messages. Someone who is removed stops receiving messages at once, in every tab, and is taken out of the group's call.

## Calls and live streams

Sound and video go straight from browser to browser with WebRTC. The server keeps track of who is in which call and passes on the messages two browsers need to find each other, nothing else.

- In a direct chat or a group a call rings for 40 seconds, on whatever page the others have open. In an open room nobody is rung, a bar shows that a call is on.
- Up to 6 people can be in a call. Everyone sends their picture to everyone else, and more than that is too much for a home connection.
- A live stream goes from one person to up to 10 viewers, who never have to share a camera or microphone.
- Of two people, the one who joined last makes the connection. With only one side making offers, two offers can't cross.
- Someone who loses the connection keeps their place for 15 seconds. If the server restarts the call goes on, and the browsers sign up for it again.
- When a call is over, the chat gets a line with what it was and how long it took, or that nobody answered.

## Unread counts

Each direct chat and group remembers, for each member, the newest message they have seen. The unread count is the number of messages from others after that one, so it can't drift and needs no counter to keep in step. Counting stops at 100 and shows as 99+.

A message counts as seen when the chat is open, the tab is visible and the list is scrolled to the bottom. The server sends the new count and the last message to every tab the members have open, which keeps the previews and the order of the chat list current. A tab gets the full list each time it connects, which covers anything missed while offline. Open rooms have no unread counts.

## Interface

- On a wide screen the chat list stays next to the open chat. Below 860 pixels there is one or the other, with a back button that shows the total unread count.
- Messages from the same person within five minutes share one heading, and each day starts with a label.
- If you are reading older messages, new ones don't move the page. A button appears that takes you down to them.
- Enter sends and Shift+Enter starts a new line. On a touch screen Enter starts a new line, since there is no other way to get one there.
- A half written message is kept per chat until the tab is closed.
- The options for a message open from a button next to it, or with a tap on a touch screen. Arrow up in an empty message box edits your last message.
- During a call the chat is next to the video, and on a phone one button switches between them. Links open in a new tab, since leaving the page ends the call.
- Text has a contrast of at least 4.5 to 1, everything works from the keyboard, and animations are off for people who ask their system for less motion.

The font is [Inter](https://rsms.me/inter/), served by the app itself. Its license is in `public/fonts`.

## Who can read what

Open rooms are for every registered user. Direct chats and groups are only for their members. That is checked on the server in `src/services/rooms.ts`, and the page, the history, the socket and calls all go through it. It is checked again for every message, since people can be removed from a group. Anyone else gets the same "Room not found" as for an id that doesn't exist.

The sender of a message is always the user in the session, never something the browser sends. Logging out closes that session's sockets, and a socket left open is closed when its session runs out.

## Socket events

These are typed in `types/events.d.ts`, which the server and the browser both use. The server still checks every payload itself, since the types say nothing about what other clients send.

| Event | Direction | Payload |
| --- | --- | --- |
| `join-room` | client to server, acked | `{ roomId }` |
| `send-message` | client to server, acked | `{ roomId, clientId, content, replyTo? }` |
| `edit-message` | client to server, acked | `{ roomId, messageId, content }` |
| `delete-message` | client to server, acked | `{ roomId, messageId }` |
| `read` | client to server | `{ roomId, messageId }` |
| `typing` | client to server | `roomId` |
| `add-member`, `remove-member` | client to server, acked | `{ roomId, username }` |
| `leave-group` | client to server, acked | `{ roomId }` |
| `message`, `message-changed` | server to client | `{ id, roomId, user, content, timestamp, replyTo?, edited?, deleted?, change?, note? }` |
| `typing` | server to client | `username` |
| `room-users` | server to client | `[username]` |
| `members` | server to client | `{ members, owner }` |
| `chats` | server to client | `[{ id, name, kind, unread, last }]`, where `last` is `{ text, timestamp }` or `null` |
| `chat-removed` | server to client | `roomId` |

Calls have their own:

| Event | Direction | Payload |
| --- | --- | --- |
| `call-join` | client to server, acked | `{ roomId, peer, start?, rejoin?, mic, camera, screen }`, where `peer` is an id the browser makes up for this call |
| `call-leave` | client to server | `{ roomId, peer }` |
| `call-decline` | client to server | `{ roomId }` |
| `call-media` | client to server | `{ roomId, peer, mic, camera, screen }` |
| `call-signal` | both | what WebRTC needs to connect two browsers |
| `calls` | server to client | every call you can join, sent on connecting |
| `call` | server to client | `{ roomId, call }`, where `call` is `null` once it is over |
| `call-ring`, `call-ring-end` | server to client | `{ roomId, name, from, kind }`, `roomId` |
| `call-declined` | server to client | `{ roomId, user }` |

Acks are `{ ok: true, ... }` or `{ ok: false, error }`.

## Limits

- Calls stop at 6 people and streams at 10 viewers. Going further takes a media server that passes the video on, which needs a host that accepts UDP.
- People in a call connect directly, so their browsers learn each other's IP address.
- There are no notifications outside the app. Calls only ring and unread counts only show while a page is open.
- Nobody can be blocked or reported yet.
- There is no password reset, since accounts have no email address.
- It runs as one process. Running several needs a Socket.IO adapter such as Redis, sticky sessions, and a shared store for the rate limits and for who is in which call.
- Pending messages live in the page. The browser warns before closing a tab that still has some, but closing it anyway loses them.
