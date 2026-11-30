# The BLOCKBURG server API

One server runs the multiplayer for **BLOCKBURG**, **MINECRAP** and **GRAND WALK AUTO**.
It has two ways to talk to it:

1. **The web API**: normal web addresses any page can ask (like the games page showing who's online).
2. **Room messages**: what a game in your browser and the server send each other while you play.

Server address: `https://us-ewr-fb65e743.colyseus.cloud`

---

## 1. Web API

Everything answers in JSON. Any website may ask (CORS is open), answers are never cached, and every
answer has an `X-BLOCKBURG-API: 1` header.

| Address | What it tells you |
|---|---|
| `GET /api/v1` | The list of addresses below |
| `GET /api/v1/health` | `{ "ok": true }` if the server is up |
| `GET /api/v1/status` | Every game: rooms, public rooms, players, room limit, version, and server uptime |
| `GET /api/v1/rooms` | Public rooms you could join right now. Add `?game=blockburg`, `minecrap` or `gwa` for just one game |
| `GET /api/v1/online` | Players in each public game: `{ "classic": 3, "minecrap": 1, "gwa": 2 }` |
| `GET /api/online` | The old address for `/api/v1/online`. The game pages use it, so it stays forever |

Example: `GET /api/v1/rooms?game=blockburg`

```json
{ "rooms": [
  { "game": "blockburg", "code": "ABCD", "players": 3, "maxPlayers": 8, "full": false, "place": "classic" }
] }
```

**Private rooms are never listed.** A friend's room code only ever travels the way you send it.

**Errors** say what went wrong: `400` for a wrong `?game=`, `404` for an address that doesn't exist,
`429` if one visitor asks more than 60 times in 10 seconds (the pages ask once every 15 seconds).

The code is in `src/api.js`. Tests: `node --test src/api.test.js`

---

## 2. Room messages

### The door guard

Before a room uses any message a player sends, `src/guard.js` checks it:

- **Shape**: it looks like that kind of message (an object, a list of numbers...).
- **Size**: it's not too big (each type has a limit below).
- **Rate**: the player isn't sending too fast. Each player gets about **90 messages a second**, and up to
  **300 in a rush**. Chat has its own limit of **2 a second** (5 in a rush).

Anything that fails is ignored. Normal play is far under the limits (BLOCKBURG about 20-60 a second,
MINECRAP and GRAND WALK AUTO about 10-20). Only a player who keeps blasting way past them
(1500 ignored messages in 10 seconds) gets disconnected, with close code `4002`.

Nothing a player sends can be bigger than 2 MB at all.

Tests: `node --test src/guard.test.js`

### BLOCKBURG (room name `blockburg`)

The real game runs on the server with no screen (`src/headless.js`). It's the host: it decides what
happens, and every player is a client.

**Player → server**

| Message | What it is | Limit |
|---|---|---|
| `toHost` | Anything for the game: `{ t: 'type', ... }` (see the list below) | 1 MB, must have a `t` |
| `bricks` | "I just joined, send me where every brick is" | 1 every 2 seconds (3 in a rush) |

The `t` types inside `toHost`. The game checks each one (can you reach that brick, do you own this room, and so on):
`hello` (joining), `me` (where I am, 20 a second), `drive`, `drag`, `dragEnd`, `shoot`, `sword`, `trowel`,
`insert`, `delete`, `clone`, `paint`, `resize`, `weld`, `script`, `stest`, `stouch`, `sclick`, `chat`, `cmd`,
`die`, `spawned`, `drophat`, `badge`, `undo`, `redo`, `loadplace` (the owner bringing a saved place, 250 bricks a piece).

**Server → player**

| Message | What it is |
|---|---|
| `m` | From the game: the welcome (the whole world), events (`ev`), snapshots of everyone (`s`), chat... |
| `w` | Where the bricks are now (`bs`), and bricks that fell off the world |
| `m` with `t: 'kicked'` | The room restarted because it was lagging or crashing. Rejoin with the same code |

### MINECRAP (room name `minecrap`)

The room keeps the world and relays what players do. One player (the leader) runs the mobs for everyone.
Join with `{ v: 'mc-1', name }`. An old open tab is asked to refresh.

| Player → server | What it is | Limit | Others get |
|---|---|---|---|
| `p` | Where I am: up to 8 numbers | 400 bytes | `p { id, s }` |
| `b` | I changed a block: `{ i, t }` | 200 bytes | `b` |
| `c` | A chest's contents: `{ i, items }` | 4 KB | `c` |
| `chat` | `{ text }` | 2 a second | `chat { id, name, text }` |
| `to` | To one player: `{ to, m }` | 16 KB | them: `m { from, m }` |
| `all` | To everyone else: `{ m }` (the leader's mobs) | 64 KB | `m { from, m }` |

The server also sends `welcome`, `join` and `leave`.

### GRAND WALK AUTO (room name `gwa`)

Every browser runs its own city. The room relays players, chat and hits.
Join with `{ v: 'gwa-1', name, look }`.

| Player → server | What it is | Limit | Others get |
|---|---|---|---|
| `p` | Where I am: up to 12 numbers (position, car, speed, stars, weapon, flags) | 600 bytes | `p { id, s }` |
| `chat` | `{ text }` | 2 a second | `chat { id, name, text }` |
| `to` | To one player: `{ to, m }` (shot them, ran them over) | 16 KB | them: `m { from, m }` |
| `all` | To everyone else: `{ m }` (explosions, "X got wasted") | 16 KB | `m { from, m }` |

The server also sends `welcome`, `join` and `leave`.

---

## Changing things

- **A new message type**: add it in the room with `guard.wrap(...)`, give it a shape check and a size, and add it to this file.
- **A limit is too tight** (a real message is getting ignored): the server log says `ignoring a message from ... (rate|shape|size, 'type')` once per player. Raise that type's limit in its room.
- **A new web address**: add a `route(...)` in `src/api.js` and a line in the table above. Never list private rooms.
