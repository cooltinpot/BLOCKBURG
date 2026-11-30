/* The web API: questions any web page (like games.html on github.io) can ask the server.
   Everything is JSON, under /api/v1/, and anyone can call it (Access-Control-Allow-Origin: *).
   Private rooms stay private: only public servers (Play Online) are ever listed, never a friend's code.

     GET /api/v1           what's here (this list)
     GET /api/v1/health    { ok: true }: is the server up at all?
     GET /api/v1/status    every game: how many rooms and players, room limits, versions, uptime
     GET /api/v1/rooms     the public rooms you could join right now   (?game=blockburg|minecrap|gwa)
     GET /api/v1/online    players in each public game, by name: { classic: 3, minecrap: 1, gwa: 2 }
     GET /api/online       the old address for /api/v1/online (games.html uses it), kept forever

   Each visitor can ask 60 times in 10 seconds (pages ask once every 15 seconds); past that it says 429 "slow down".
   All of it is described in server/API.md. Tested without the server: node src/api.test.js */

export const API_VERSION = 1;
export const GAMES = ['blockburg', 'minecrap', 'gwa'];
const NAMES = { blockburg: 'BLOCKBURG', minecrap: 'MINECRAP', gwa: 'GRAND WALK AUTO' };

// a public room as the API shows it (no private details: those rooms aren't listed at all)
export function roomInfo(game, r) {
  const m = r.metadata || {};
  const out = { game, code: r.roomId, players: r.clients || 0, maxPlayers: r.maxClients ?? null, full: !!r.locked || (r.maxClients != null && r.clients >= r.maxClients) };
  if (game === 'blockburg') out.place = m.place || 'classic';
  if (game === 'minecrap') out.mode = m.mode || 'survival';
  return out;
}

// lists = { blockburg: [rooms], minecrap: [rooms], gwa: [rooms] } as matchMaker.query gives them
export function publicRooms(lists, game) {
  const out = [];
  for (const g of GAMES) {
    if (game && g !== game) continue;
    for (const r of lists[g] || []) if (r.metadata?.pub) out.push(roomInfo(g, r));
  }
  return out;
}

// the old /api/online answer: public players by place (BLOCKBURG) or by game (the others)
export function onlineCounts(lists) {
  const n = {};
  for (const r of lists.blockburg || []) if (r.metadata?.pub) n[r.metadata.place] = (n[r.metadata.place] || 0) + (r.clients || 0);
  for (const g of ['minecrap', 'gwa']) for (const r of lists[g] || []) if (r.metadata?.pub) n[g] = (n[g] || 0) + (r.clients || 0);
  return n;
}

export function statusOf(lists, { startedAt, limits = {}, versions = {} }) {
  const games = {};
  for (const g of GAMES) {
    const rooms = lists[g] || [];
    games[g] = {
      name: NAMES[g],
      rooms: rooms.length,
      publicRooms: rooms.filter(r => r.metadata?.pub).length,
      players: rooms.reduce((a, r) => a + (r.clients || 0), 0),
      maxRooms: limits[g] ?? null,
      version: versions[g] ?? null,
    };
  }
  return { ok: true, api: API_VERSION, uptime: Math.round((Date.now() - startedAt) / 1000), games };
}

// at most `max` answers per visitor every `perMs` (so nobody can hammer the server through the API)
export function makeLimiter(max = 60, perMs = 10000, now = () => Date.now()) {
  const seen = new Map();   // ip -> [times]
  return (ip) => {
    const t = now(), list = (seen.get(ip) || []).filter(x => t - x < perMs);
    if (list.length >= max) { seen.set(ip, list); return false; }
    list.push(t); seen.set(ip, list);
    if (seen.size > 5000) for (const [k, v] of seen) if (!v.length || t - v[v.length - 1] > perMs) seen.delete(k);   // forget old visitors
    return true;
  };
}

/* Hook it all into the server's express app.
   query(game) must give that game's rooms (matchMaker.query({ name: game })). */
// who's asking: Colyseus Cloud sits in front of the server, so the visitor's own address is in X-Forwarded-For
export function visitor(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.ip || 'someone';
}

export function installApi(app, { query, limits, versions }) {
  const startedAt = Date.now();
  const allowed = makeLimiter();
  const everything = async () => Object.fromEntries(await Promise.all(GAMES.map(async g => [g, await query(g)])));

  // every /api answer: anyone may ask, never cached, and gently refuse visitors who ask way too often
  app.use('/api', (req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cache-Control', 'no-store');
    res.set('X-BLOCKBURG-API', String(API_VERSION));
    if (!allowed(visitor(req))) return res.status(429).json({ error: 'Too many requests: slow down and try again in a few seconds.' });
    next();
  });
  const route = (path, answer) => app.get(path, async (req, res) => {
    try { res.json(await answer(req)); }
    catch (e) { console.warn('API error on', path, e); res.status(500).json({ error: 'Something went wrong on the server.' }); }
  });

  route('/api/v1', () => ({
    api: API_VERSION,
    endpoints: {
      '/api/v1/health': 'is the server up',
      '/api/v1/status': 'rooms, players, limits and versions for every game',
      '/api/v1/rooms': 'public rooms you can join now (?game=blockburg|minecrap|gwa)',
      '/api/v1/online': 'players in each public game',
    },
  }));
  route('/api/v1/health', () => ({ ok: true }));
  route('/api/v1/status', async () => statusOf(await everything(), { startedAt, limits, versions }));
  app.get('/api/v1/rooms', async (req, res) => {
    const game = req.query.game ? String(req.query.game).toLowerCase() : null;
    if (game && !GAMES.includes(game)) return res.status(400).json({ error: `Unknown game "${game}". Use one of: ${GAMES.join(', ')}` });
    try { res.json({ rooms: publicRooms(await everything(), game) }); }
    catch (e) { console.warn('API error on /api/v1/rooms', e); res.status(500).json({ error: 'Something went wrong on the server.' }); }
  });
  route('/api/v1/online', async () => onlineCounts(await everything()));
  route('/api/online', async () => onlineCounts(await everything()));   // the old address: games.html still asks here
  // anything else under /api: a clear "no such thing" instead of the game's web page
  app.use('/api', (req, res) => res.status(404).json({ error: `No API at ${req.originalUrl.split('?')[0]}. See /api/v1 for what's here.` }));
}
