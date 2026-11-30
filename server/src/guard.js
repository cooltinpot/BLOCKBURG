/* The door guard: every message a player sends goes through here before a room uses it.

   It checks three things, so one player (a cheater, a broken tab, a script spamming the server)
   can't lag or crash a room for everyone else:
     1. SHAPE  the message is the kind of thing that message type should be (a room says what it expects)
     2. SIZE   it isn't huge (each message type has a byte limit)
     3. RATE   the player isn't sending too many too fast (a "bucket" of tokens per player that refills
               every second; each message spends one, and an empty bucket means the message is dropped)

   Normal play never gets near the limits: BLOCKBURG sends about 20-60 messages a second while you're
   moving, dragging and driving; MINECRAP and GRAND WALK AUTO about 10-20. Messages over a limit are
   simply ignored. Only a player who keeps blasting way past the limits gets disconnected.

   No packages needed, so it can be tested on its own: node src/guard.test.js */

export const DEFAULTS = {
  rate: 90,          // messages a second each player can send (all types together)
  burst: 300,        // how many can come in one rush (a whole saved place arrives in quick pieces)
  maxBytes: 64 * 1024,
  kickAfter: 1500,   // messages dropped within 10 seconds before the player gets disconnected
  kickCode: 4002,    // the close code they get (4000-4999 are ours to use)
};

// about how many bytes a message is (what it would take as JSON)
export function sizeOf(msg) {
  if (msg === undefined || msg === null) return 0;
  if (typeof msg === 'string') return msg.length;
  try { return JSON.stringify(msg)?.length ?? 0; } catch { return Infinity; }   // (can't measure it: treat it as too big)
}

// handy shape checks for rooms to use
export const is = {
  object: (m) => !!m && typeof m === 'object' && !Array.isArray(m),
  // { t: 'something' }: BLOCKBURG's messages to the game all look like this
  typed: (m) => is.object(m) && typeof m.t === 'string' && m.t.length > 0 && m.t.length <= 24,
  // a short list of plain numbers (positions, rotations, flags); null is allowed for "nothing held"
  numbers: (max) => (s) => Array.isArray(s) && s.length <= max && s.every(v => v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))),
};

/* One guard per room.
     const guard = makeGuard(this, 'MINECRAP');
     this.onMessage('chat', guard.wrap('chat', (client, m) => ..., { maxBytes: 600, rate: 2, burst: 5 }));
     onLeave(client) { guard.forget(client); }
   A message type can have its own rate/burst (like chat: a few a second), which it uses instead of the
   shared bucket. `now` is only there so the test can pretend time passes. */
export function makeGuard(room, label = 'room', opts = {}, now = () => performance.now()) {
  const cfg = { ...DEFAULTS, ...opts };
  const players = new Map();   // sessionId -> { buckets: Map(name -> { tokens, at }), drops: [times], kicked }
  const stats = { allowed: 0, dropped: { shape: 0, size: 0, rate: 0 }, kicked: 0 };

  const playerOf = (id) => {
    let p = players.get(id);
    if (!p) players.set(id, p = { buckets: new Map(), drops: [], kicked: false });
    return p;
  };
  function take(p, name, rate, burst) {
    const t = now();
    let b = p.buckets.get(name);
    if (!b) p.buckets.set(name, b = { tokens: burst, at: t });
    b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * rate);
    b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
  function dropped(client, p, why, type) {
    stats.dropped[why]++;
    const t = now();
    p.drops.push(t);
    while (p.drops.length && t - p.drops[0] > 10000) p.drops.shift();
    if (!p.warned) { p.warned = true; console.warn(`${label} ${room.roomId}: ignoring a message from ${client.sessionId} (${why}, '${type}')`); }
    if (p.drops.length >= cfg.kickAfter && !p.kicked) {
      p.kicked = true; stats.kicked++;
      console.warn(`${label} ${room.roomId}: disconnecting ${client.sessionId}, way too many bad messages`);
      try { client.leave(cfg.kickCode); } catch { }
    }
  }

  return {
    stats,
    // wrap a room's message handler: it only runs for messages that pass
    wrap(type, handler, o = {}) {
      const maxBytes = o.maxBytes ?? cfg.maxBytes;
      return (client, msg) => {
        const p = playerOf(client.sessionId);
        if (p.kicked) return;
        const own = o.rate !== undefined;
        if (!take(p, own ? type : '*', own ? o.rate : cfg.rate, own ? (o.burst ?? o.rate) : cfg.burst)) return dropped(client, p, 'rate', type);
        if (o.check && !o.check(msg)) return dropped(client, p, 'shape', type);
        if (sizeOf(msg) > maxBytes) return dropped(client, p, 'size', type);
        stats.allowed++;
        return handler(client, msg);
      };
    },
    forget(client) { players.delete(client.sessionId ?? client); },
  };
}
