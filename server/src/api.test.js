// Tests for the web API (api.js). Run: node src/api.test.js   (no packages needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { installApi, publicRooms, onlineCounts, statusOf, makeLimiter, visitor } from './api.js';

// rooms the way matchMaker.query gives them
const ROOMS = {
  blockburg: [
    { roomId: 'ABCD', clients: 3, maxClients: 8, locked: false, metadata: { place: 'classic', pub: true } },
    { roomId: 'SECR', clients: 2, maxClients: 8, locked: false, metadata: { place: 'city', pub: false } },   // a friend's private room
    { roomId: 'FULL', clients: 8, maxClients: 8, locked: true, metadata: { place: 'city', pub: true } },
  ],
  minecrap: [{ roomId: 'MINE', clients: 1, maxClients: 10, metadata: { game: 'minecrap', pub: true, mode: 'survival' } }],
  gwa: [],
};

test('/api/online keeps the exact same answer as before', () => {
  assert.deepEqual(onlineCounts(ROOMS), { classic: 3, city: 8, minecrap: 1 });
});

test('the room list only shows public rooms, never a private code', () => {
  const list = publicRooms(ROOMS);
  assert.deepEqual(list.map(r => r.code), ['ABCD', 'FULL', 'MINE']);
  assert.ok(!JSON.stringify(list).includes('SECR'));
  assert.deepEqual(list[0], { game: 'blockburg', code: 'ABCD', players: 3, maxPlayers: 8, full: false, place: 'classic' });
  assert.equal(list[1].full, true);
  assert.deepEqual(publicRooms(ROOMS, 'minecrap').map(r => r.code), ['MINE']);
});

test('status counts every game', () => {
  const s = statusOf(ROOMS, { startedAt: Date.now() - 5000, limits: { blockburg: 4 }, versions: { minecrap: 'mc-1' } });
  assert.equal(s.ok, true);
  assert.equal(s.games.blockburg.rooms, 3);
  assert.equal(s.games.blockburg.publicRooms, 2);
  assert.equal(s.games.blockburg.players, 13);
  assert.equal(s.games.blockburg.maxRooms, 4);
  assert.equal(s.games.minecrap.version, 'mc-1');
  assert.equal(s.games.gwa.players, 0);
  assert.ok(s.uptime >= 5);
});

test('the limiter lets 60 through in 10 seconds, then says slow down, then forgives', () => {
  let t = 0;
  const ok = makeLimiter(60, 10000, () => t);
  for (let i = 0; i < 60; i++) assert.equal(ok('1.2.3.4'), true);
  assert.equal(ok('1.2.3.4'), false);
  assert.equal(ok('5.6.7.8'), true);   // someone else is fine
  t += 10001;
  assert.equal(ok('1.2.3.4'), true);
});

test('visitors are told apart by their real address behind Colyseus Cloud', () => {
  assert.equal(visitor({ headers: { 'x-forwarded-for': '9.9.9.9, 10.0.0.1' }, ip: '10.0.0.1' }), '9.9.9.9');
  assert.equal(visitor({ headers: {}, ip: '1.1.1.1' }), '1.1.1.1');
});

// a tiny pretend express: enough to send requests through installApi's routes
function fakeApp() {
  const stack = [];
  const app = {
    use: (path, fn) => stack.push({ kind: 'use', path, fn }),
    get: (path, fn) => stack.push({ kind: 'get', path, fn }),
    async request(url, ip = '1.1.1.1') {
      const [path, qs] = url.split('?');
      const req = { path, originalUrl: url, ip, headers: {}, query: Object.fromEntries(new URLSearchParams(qs || '')) };
      const out = { code: 200, headers: {}, body: undefined };
      const r = { set(k, v) { out.headers[k] = v; return r; }, status(c) { out.code = c; return r; }, json(b) { out.body = b; return r; } };
      for (const layer of stack) {
        if (out.body !== undefined) break;
        if (layer.kind === 'use' && path.startsWith(layer.path)) {
          let next = false;
          await layer.fn(req, r, () => { next = true; });
          if (!next) break;
        } else if (layer.kind === 'get' && layer.path === path) { await layer.fn(req, r); break; }
      }
      return out;
    },
  };
  return app;
}
function apiApp() {
  const app = fakeApp();
  installApi(app, { query: async (g) => ROOMS[g], limits: { blockburg: 4, minecrap: 20, gwa: 20 }, versions: { minecrap: 'mc-1', gwa: 'gwa-1' } });
  return app;
}

test('every address answers through the pretend server', async () => {
  const app = apiApp();
  assert.deepEqual((await app.request('/api/v1/health')).body, { ok: true });
  assert.equal((await app.request('/api/v1')).body.api, 1);
  assert.equal((await app.request('/api/v1/status')).body.games.minecrap.players, 1);
  assert.equal((await app.request('/api/v1/rooms')).body.rooms.length, 3);
  assert.deepEqual((await app.request('/api/v1/rooms?game=blockburg')).body.rooms.map(r => r.code), ['ABCD', 'FULL']);
  assert.deepEqual((await app.request('/api/online')).body, { classic: 3, city: 8, minecrap: 1 });
  assert.deepEqual((await app.request('/api/v1/online')).body, { classic: 3, city: 8, minecrap: 1 });
  const h = await app.request('/api/online');
  assert.equal(h.headers['Access-Control-Allow-Origin'], '*');   // the github.io website can still ask
});

test('mistakes get clear answers', async () => {
  const app = apiApp();
  const bad = await app.request('/api/v1/rooms?game=fortnite');
  assert.equal(bad.code, 400);
  assert.match(bad.body.error, /Unknown game "fortnite"/);
  const nope = await app.request('/api/v2/whatever');
  assert.equal(nope.code, 404);
  assert.match(nope.body.error, /No API at \/api\/v2\/whatever/);
});

test('hammering the API gets 429, other people are unaffected', async () => {
  const app = apiApp();
  for (let i = 0; i < 60; i++) assert.equal((await app.request('/api/online', '6.6.6.6')).code, 200);
  assert.equal((await app.request('/api/online', '6.6.6.6')).code, 429);
  assert.equal((await app.request('/api/online', '7.7.7.7')).code, 200);
});
