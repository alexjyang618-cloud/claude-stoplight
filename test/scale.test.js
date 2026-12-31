const { test } = require('node:test');
const assert = require('node:assert/strict');

const S = require('../renderer/scale.js');

const of = (list, kind) => list.filter((p) => (kind === 'track' ? p.kind === 'track' || p.kind === 'ahead' : p.kind === kind));
// a track's blocks, whole: the part of one that has passed and the part to come are one block
const blocksOf = (list) => {
  const out = [];
  for (const p of of(list, 'track')) {
    const last = out[out.length - 1];
    if (last && last.x + last.w === p.x) last.w += p.w;
    else out.push({ x: p.x, w: p.w });
  }
  return out;
};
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
  const blocks = blocksOf(S.track({ used: 0, elapsed: 0.5, parts: 7 }));
  assert.equal(blocks.length, 7);
  for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i].x - (blocks[i - 1].x + blocks[i - 1].w), S.GAP);
  // and what is filled keeps to the blocks, gaps and all
  const full = S.track({ used: 1, elapsed: 1, parts: 5 });
  assert.equal(of(full, 'used').length, 5);
  assert.deepEqual(of(full, 'used').map((p) => [p.x, p.w]), blocksOf(full).map((p) => [p.x, p.w]));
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
  assert.equal(blocksOf(S.track({ used: 7, elapsed: -1, parts: 0 })).length, 1);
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
  assert.match(svg, /class="s-over"/);
  assert.match(svg, /class="s-track" x="\d+" y="7" width="\d+" height="6"/);
  // what is to come is drawn as a line
  assert.match(svg, /class="s-ahead" x="\d+" y="9" width="\d+" height="2"/);
});

test('what of a track has passed and what is to come are parted at the needle', () => {
  const list = S.track({ used: 0.2, elapsed: 0.5, parts: 5 });
  for (const p of list.filter((x) => x.kind === 'track')) assert.ok(p.x + p.w <= S.NEEDLE);
  for (const p of list.filter((x) => x.kind === 'ahead')) assert.ok(p.x >= S.NEEDLE);
  // a window that has only begun is all to come, and one about to end has all but passed
  assert.equal(S.track({ used: 0, elapsed: 0, parts: 5 }).every((p) => p.kind === 'ahead'), true);
  assert.equal(S.track({ used: 0, elapsed: 1, parts: 5 }).every((p) => p.kind === 'track'), true);
});

test('whatever is asked of it, the pieces of a track tile it: whole pixels, in its room, none over another', () => {
  const values = [-0.2, 0, 0.004, 0.01, 0.13, 0.25, 1 / 3, 0.5, 0.61, 0.75, 0.9, 0.996, 1, 1.3];
  for (const parts of [1, 2, 4, 5, 6, 7, 12]) {
    for (const elapsed of [null, ...values]) {
      for (const used of values) {
        const said = JSON.stringify({ used, elapsed, parts });
        const list = S.track({ used, elapsed, parts });
        for (const p of list) {
          assert.ok(Number.isInteger(p.x) && Number.isInteger(p.w) && p.w > 0, said);
          assert.ok(p.x >= 0 && p.x + p.w <= S.ZONE, said);
        }
        // the track itself: blocks in order, a gap of exactly GAP between two, the whole LENGTH long
        const blocks = blocksOf(list);
        assert.ok(blocks.length >= 1 && blocks.length <= parts, said);
        for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i].x - (blocks[i - 1].x + blocks[i - 1].w), S.GAP, said);
        const first = blocks[0];
        const last = blocks[blocks.length - 1];
        assert.equal(last.x + last.w - first.x, S.LENGTH, said);
        // what has passed ends at the needle, and what is to come starts there
        for (const p of list.filter((q) => q.kind === 'track')) assert.ok(p.x + p.w <= S.NEEDLE, said);
        for (const p of list.filter((q) => q.kind === 'ahead')) assert.ok(p.x >= S.NEEDLE, said);
        // the filling lies on the blocks and nowhere else, and no two pieces of it share a pixel
        const fill = list.filter((q) => q.kind === 'used' || q.kind === 'over').sort((a, b) => a.x - b.x);
        for (let i = 0; i < fill.length; i++) {
          assert.ok(blocks.some((b) => fill[i].x >= b.x && fill[i].x + fill[i].w <= b.x + b.w), said);
          if (i) assert.ok(fill[i].x >= fill[i - 1].x + fill[i - 1].w, said);
        }
        // and the part of it beyond an even pace is the part beyond the needle
        for (const p of list.filter((q) => q.kind === 'over')) assert.ok(p.x >= S.NEEDLE, said);
        for (const p of list.filter((q) => q.kind === 'used')) assert.ok(elapsed === null || p.x + p.w <= S.NEEDLE, said);
      }
    }
  }
});

test('a window is in its own parts, at every length there is', () => {
  const HOUR = 60 * 60 * 1000;
  const parts = (hours) => S.partsFor(hours * HOUR);
  assert.deepEqual([1, 2, 5, 12].map(parts), [2, 2, 5, 12]); // its hours, and never one block alone
  assert.deepEqual([13, 24, 36].map(parts), [6, 6, 6]); // a day, in fours of hours
  assert.deepEqual([37, 7 * 24, 8 * 24].map(parts), [7, 7, 7]); // a week, in days
  assert.deepEqual([8 * 24 + 1, 30 * 24, 45 * 24].map(parts), [4, 4, 4]); // a month, in weeks
  assert.deepEqual([45 * 24 + 1, 365 * 24].map(parts), [12, 12]); // a year, in months
  assert.deepEqual([0, -1, NaN, undefined].map((ms) => S.partsFor(ms)), [4, 4, 4, 4]); // no telling
});
