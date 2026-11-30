// Tests for the door guard (guard.js). Run: node src/guard.test.js   (no packages needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGuard, is, sizeOf } from './guard.js';

// a pretend room and players, and a clock we move by hand
function setup(opts) {
  let t = 0;
  const clock = { now: () => t, wait: (ms) => { t += ms; } };
  const room = { roomId: 'TEST' };
  const guard = makeGuard(room, 'TEST', opts, clock.now);
  const player = (id) => ({ sessionId: id, left: null, leave(code) { this.left = code; } });
  return { guard, clock, player };
}
const quiet = () => { const w = console.warn; console.warn = () => { }; return () => { console.warn = w; }; };

test('normal BLOCKBURG play gets through: 60 messages a second for 10 seconds', () => {
  const { guard, clock, player } = setup();
  let got = 0;
  const h = guard.wrap('toHost', () => got++, { check: is.typed, maxBytes: 1024 * 1024 });
  const me = player('a');
  for (let s = 0; s < 10; s++) for (let i = 0; i < 60; i++) { h(me, { t: 'me', p: [1, 2, 3] }); clock.wait(1000 / 60); }
  assert.equal(got, 600);
  assert.equal(guard.stats.dropped.rate, 0);
});

test('a saved place arriving in 200 quick pieces all gets through', () => {
  const { guard, player } = setup();
  let got = 0;
  const h = guard.wrap('toHost', () => got++, { check: is.typed, maxBytes: 1024 * 1024 });
  const me = player('a');
  const piece = { t: 'loadplace', b: Array.from({ length: 250 }, (_, i) => ({ s: [4, 1, 2], p: [i, 0, 0], c: 1 })) };
  for (let i = 0; i < 200; i++) h(me, piece);
  assert.equal(got, 200);
});

test('spam past the limit gets dropped, and the room keeps working for others', () => {
  const restore = quiet();
  const { guard, player } = setup();
  let got = 0;
  const h = guard.wrap('toHost', () => got++, { check: is.typed });
  const spammer = player('bad'), friend = player('ok');
  for (let i = 0; i < 1000; i++) h(spammer, { t: 'shoot' });   // 1000 at once
  assert.equal(got, 300);                                        // only the burst got in
  h(friend, { t: 'me' });
  assert.equal(got, 301);                                        // a friend's message still works
  restore();
});

test('wrong shapes and huge messages are ignored', () => {
  const restore = quiet();
  const { guard, player } = setup();
  let got = 0;
  const h = guard.wrap('toHost', () => got++, { check: is.typed, maxBytes: 1000 });
  const me = player('a');
  for (const bad of [null, 5, 'hi', [1, 2], {}, { t: 5 }, { t: '' }, { t: 'x'.repeat(30) }]) h(me, bad);
  h(me, { t: 'chat', text: 'x'.repeat(5000) });
  assert.equal(got, 0);
  assert.equal(guard.stats.dropped.shape, 8);
  assert.equal(guard.stats.dropped.size, 1);
  h(me, { t: 'chat', text: 'hi' });
  assert.equal(got, 1);
  restore();
});

test('chat has its own slower limit: 2 a second, 5 in a rush', () => {
  const restore = quiet();
  const { guard, clock, player } = setup();
  let got = 0;
  const chat = guard.wrap('chat', () => got++, { rate: 2, burst: 5 });
  const me = player('a');
  for (let i = 0; i < 20; i++) chat(me, { text: 'spam' });
  assert.equal(got, 5);
  clock.wait(1000);
  for (let i = 0; i < 20; i++) chat(me, { text: 'spam' });
  assert.equal(got, 7);   // a second later: 2 more
  restore();
});

test('someone who keeps blasting way past the limits gets disconnected', () => {
  const restore = quiet();
  const { guard, clock, player } = setup();
  const h = guard.wrap('toHost', () => { }, { check: is.typed });
  const bad = player('bad');
  for (let i = 0; i < 3000; i++) { h(bad, { t: 'shoot' }); clock.wait(1); }
  assert.equal(bad.left, 4002);
  assert.equal(guard.stats.kicked, 1);
  restore();
});

test('a burst that refills is fine: nobody gets disconnected for normal rushes', () => {
  const { guard, clock, player } = setup();
  const h = guard.wrap('toHost', () => { }, { check: is.typed });
  const me = player('a');
  for (let round = 0; round < 20; round++) { for (let i = 0; i < 250; i++) h(me, { t: 'drag' }); clock.wait(5000); }
  assert.equal(me.left, null);
});

test('leaving forgets the player', () => {
  const { guard, player } = setup();
  const h = guard.wrap('x', () => { }, { rate: 1, burst: 1 });
  const me = player('a');
  h(me, {}); guard.forget(me);
  let ran = false;
  guard.wrap('x', () => { ran = true; }, { rate: 1, burst: 1 })(me, {});
  assert.equal(ran, true);
});

test('shape helpers', () => {
  assert.equal(is.numbers(8)([1, 2.5, -3, null, 0, 1, 0, 1]), true);
  assert.equal(is.numbers(8)([1, 2, 3, 4, 5, 6, 7, 8, 9]), false);
  assert.equal(is.numbers(8)([1, 'big string']), false);
  assert.equal(is.numbers(8)([NaN]), false);
  assert.equal(sizeOf({ a: 1 }), 7);
  assert.equal(sizeOf(null), 0);
});
