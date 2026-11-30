import { fileURLToPath } from 'node:url';
import express from 'express';
import { defineServer, defineRoom, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { BlockburgRoom, MAX_ROOMS as BLOCKBURG_ROOMS } from './BlockburgRoom.js';
import { MinecrapRoom, MAX_ROOMS as MINECRAP_ROOMS, VERSION as MINECRAP_VERSION } from './MinecrapRoom.js';
import { GwaRoom, MAX_ROOMS as GWA_ROOMS, VERSION as GWA_VERSION } from './GwaRoom.js';
import { installApi } from './api.js';

const PORT = Number(process.env.PORT) || 2567;
const GAME_DIR = fileURLToPath(new URL('../../', import.meta.url));   // the folder with the game's .html files

const server = defineServer({
  // the biggest thing a player ever sends is a piece of a saved place (up to 1 MB, see guard.js), so nothing bigger gets in.
  // (this only limits what players send: the welcome the server sends out, with the whole world in it, can be any size)
  transport: new WebSocketTransport({ maxPayload: 2 * 1024 * 1024 }),
  // Play Online matches on the game and on pub, so it never lands in a friend's private room
  rooms: {
    blockburg: defineRoom(BlockburgRoom).filterBy(['place', 'pub']),
    // MINECRAP (minecrap.html): Play Online matches on pub, so it never lands in a friend's private room
    minecrap: defineRoom(MinecrapRoom).filterBy(['pub']),
    // GRAND WALK AUTO (gwa.html): same idea, the public city or a private room with a code
    gwa: defineRoom(GwaRoom).filterBy(['pub']),
  },
  // also serve the game itself, so http://localhost:2567 is all anyone needs to open
  express: (app) => {
    // the web API (/api/v1/...: status, public rooms, who's online; and the old /api/online the Play Online buttons ask). See api.js and API.md.
    installApi(app, {
      query: (game) => matchMaker.query({ name: game }),
      limits: { blockburg: BLOCKBURG_ROOMS, minecrap: MINECRAP_ROOMS, gwa: GWA_ROOMS },
      versions: { minecrap: MINECRAP_VERSION, gwa: GWA_VERSION },
    });
    app.use((req, res, next) => (req.path.startsWith('/server') ? res.sendStatus(404) : next()));
    app.use(express.static(GAME_DIR, { index: 'index.html' }));
  },
});

server.listen(PORT).then(() => {
  console.log(`BLOCKBURG is running: open http://localhost:${PORT}`);
  process.send?.('ready');   // tells PM2 (on Colyseus Cloud) the server is up
});
