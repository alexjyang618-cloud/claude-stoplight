const { test } = require('node:test');
const assert = require('node:assert/strict');

const S = require('../renderer/scale.js');

const of = (list, kind) => list.filter((p) => p.kind === kind);
const end = (list) => Math.max(...list.map((p) => p.x + p.w));
const start = (list) => Math.min(...list.map((p) => p.x));

test('a track is slid until the present moment in its window is under the needle', () => {
  for (const elapsed of [0, 0.25, 0.6, 1]) {
    const blocks = of(S.track({ used: 0, elapsed, parts: 5 }), 'track');
    assert.equal(start(blocks), S.NEEDLE - Math.round(elapsed * S.LENGTH), `${elapsed} of the way through`);
    assert.equal(end(blocks) - start(blocks), S.LENGTH);
    assert.ok(start(blocks) >= 0 && end(blocks) <= S.ZONE);
  }
});

test('what is used within an even pace stops short of the needle, by as much as is in hand', () => {
  const list = S.track({ used: 0.42, elapsed: 0.6, parts: 5 });
  assert.equal(of(list, 'over').length, 0);
  assert.equal(end(of(list, 'used')), S.NEEDLE - Math.round(0.6 * S.LENGTH) + Math.round(0.42 * S.LENGTH));
  assert.ok(end(of(list, 'used')) < S.NEEDLE);
});

test('what is used beyond an even pace is the part past the needle, and only that', () => {
  const list = S.track({ used: 0.61, elapsed: 0.57, parts: 7 });
  const over = of(list, 'over');
  assert.ok(over.length >= 1);
  assert.equal(start(over) >= S.NEEDLE, true);
  assert.equal(end(of(list, 'used')) <= S.NEEDLE, true);
  assert.equal(end(over), S.NEEDLE - Math.round(0.57 * S.LENGTH) + Math.round(0.61 * S.LENGTH));
});

test('a track is in blocks, the parts of its window, with a gap between two', () => {
  const blocks = of(S.track({ used: 0, elapsed: 0.5, parts: 7 }), 'track');
  assert.equal(blocks.length, 7);
  for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i].x - (blocks[i - 1].x + blocks[i - 1].w), S.GAP);
  // and what is filled keeps to the blocks, gaps and all
  const full = S.track({ used: 1, elapsed: 1, parts: 5 });
  assert.equal(of(full, 'used').length, 5);
  assert.deepEqual(of(full, 'used').map((p) => [p.x, p.w]), of(full, 'track').map((p) => [p.x, p.w]));
  for (const p of S.track({ used: 0.37, elapsed: 0.81, parts: 7 })) assert.ok(Number.isInteger(p.x) && Number.isInteger(p.w) && p.w > 0);
});

test('a window that has not begun, or whose length is not known, is filled just to the needle', () => {
  const unknown = S.track({ used: 0.35, elapsed: null, parts: 4 });
  assert.equal(end(of(unknown, 'used')), S.NEEDLE);
  assert.equal(of(unknown, 'over').length, 0);
  const fresh = S.track({ used: 0, elapsed: 0, parts: 5 });
  assert.equal(of(fresh, 'used').length, 0);
  assert.equal(start(of(fresh, 'track')), S.NEEDLE);
  // figures out of range are brought into it
  assert.equal(of(S.track({ used: 7, elapsed: -1, parts: 0 }), 'track').length, 1);
});

test('a window is marked in its own parts: hours, days, weeks', () => {
  const HOUR = 3600 * 1000;
  assert.equal(S.partsFor(5 * HOUR), 5);
  assert.equal(S.partsFor(24 * HOUR), 6);
  assert.equal(S.partsFor(7 * 24 * HOUR), 7);
  assert.equal(S.partsFor(30 * 24 * HOUR), 4);
  assert.equal(S.partsFor(365 * 24 * HOUR), 12);
  assert.equal(S.partsFor(0), 4);
});

test('it is drawn as rects that say which part each is', () => {
  const svg = S.draw({ used: 0.61, elapsed: 0.57, parts: 7 }, 20);
  assert.equal((svg.match(/class="s-track"/g) || []).length, 7);
  assert.match(svg, /class="s-over"/);
  assert.match(svg, /y="7" width="\d+" height="6"/);
});
