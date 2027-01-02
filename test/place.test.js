const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/place');
const G = require('../renderer/geometry.js');

// the window at a size set in the settings, and a display at that place with a
// taskbar along its foot
const frame = (k = 1) => ({ width: Math.round(G.WINDOW_W * k), height: Math.round(G.WINDOW_H * k), inset: Math.round(G.LAMP_INSET * k) });
const SCREEN = { x: 0, y: 0, width: 1920, height: 1040 };
const TOL = 12;
const CORNERS = ['br', 'bl', 'tr', 'tl'];

// the window pushed into a corner of a work area
const into = (f, a, c) => ({ x: c[1] === 'l' ? a.x : a.x + a.width - f.width, y: c[0] === 't' ? a.y : a.y + a.height - f.height });
const dockedTo = (c) => ({ left: c[1] === 'l', right: c[1] === 'r', top: c[0] === 't', bottom: c[0] === 'b' });

test('let go in any corner, the lamp is remembered where it is, and the window comes back to the same place', () => {
  for (const k of [0.7, 0.73, 1, 1.15, 1.5]) {
    for (const a of [SCREEN, { x: -2560, y: -400, width: 2560, height: 1400 }, { x: 1920, y: 217, width: 1707, height: 912 }]) {
      const f = frame(k);
      for (const c of CORNERS) {
        const pos = into(f, a, c);
        const left = P.settle(f, a, P.lampAt(f, pos, c), TOL);
        assert.deepEqual(left, { pos, corner: c, lamp: P.lampAt(f, pos, c), dock: dockedTo(c) }, `${c} at ${k}`);
        assert.deepEqual(P.place(f, a, left.lamp, left.dock), { pos, corner: c }, `${c} at ${k}, placed again`);
      }
    }
  }
});

test('let go in the open, it is docked to nothing and stays there', () => {
  const f = frame();
  const lamp = { x: 1400, y: 800 };
  const left = P.settle(f, SCREEN, lamp, TOL);
  assert.deepEqual([left.corner, left.lamp, left.dock], ['br', lamp, { left: false, right: false, top: false, bottom: false }]);
  assert.deepEqual(P.place(f, SCREEN, lamp, left.dock).pos, left.pos);
  // the quarter of the display it is in is the corner it is held by
  assert.deepEqual([[300, 800], [1400, 200], [300, 200], [959, 519], [960, 520]].map(([x, y]) => P.cornerFor(SCREEN, { x, y }, null)), ['bl', 'tr', 'tl', 'tl', 'br']);
});

test('a display left of the main one has places less than nothing, and they are as good as any', () => {
  const f = frame();
  const a = { x: -1920, y: -200, width: 1920, height: 1040 };
  const left = P.settle(f, a, { x: -30, y: 820 }, TOL);
  assert.deepEqual(left.pos, { x: -f.width, y: 840 - f.height });
  assert.deepEqual([left.corner, left.dock], ['br', dockedTo('br')]);
  assert.equal(P.settle(f, a, { x: -1900, y: -190 }, TOL).corner, 'tl');
});

test('let go hanging off the screen, it is brought back onto it', () => {
  const f = frame();
  // (at the top of the screen, having been at the foot: held by its lower corner, most of it was off the top)
  const top = P.settle(f, SCREEN, { x: 1900, y: -15 }, TOL);
  assert.deepEqual([top.corner, top.pos], ['tr', { x: 1920 - f.width, y: 0 }]);
  assert.deepEqual(top.lamp, { x: 1920 - f.inset, y: f.inset });
  // not quite against an edge is against it, and is pushed no further
  const near = P.settle(f, SCREEN, P.lampAt(f, { x: 1920 - f.width - 9, y: 1040 - f.height - 13 }, 'br'), TOL);
  assert.deepEqual([near.dock.right, near.dock.bottom, near.pos.x], [true, false, 1920 - f.width - 9]);
});

test('a docked edge is followed when the work area changes, and the other axis is left alone', () => {
  const f = frame();
  const lamp = { x: 1920 - f.inset, y: 700 };
  const dock = { left: false, right: true, top: false, bottom: false };
  const was = P.place(f, SCREEN, lamp, dock);
  // the taskbar goes to the right-hand edge
  const now = P.place(f, { x: 0, y: 0, width: 1860, height: 1080 }, lamp, dock);
  assert.deepEqual([now.pos.x, now.pos.y, now.corner], [1860 - f.width, was.pos.y, 'br']);
  // one against the foot comes down when the taskbar is hidden
  const foot = P.settle(f, SCREEN, { x: 1400, y: 1030 }, TOL);
  assert.equal(P.place(f, { x: 0, y: 0, width: 1920, height: 1080 }, foot.lamp, foot.dock).pos.y, 1080 - f.height);
  // and docked to the right it opens to the left, whichever half the lamp is in by then
  assert.equal(P.place(f, { x: 0, y: 0, width: 4000, height: 1040 }, lamp, dock).corner[1], 'r');
});

test('on a display smaller than the window it is the lamp that stays on screen', () => {
  const f = frame(1.5);
  const a = { x: 100, y: -50, width: f.width - 200, height: f.height - 90 };
  for (const c of CORNERS) {
    const at = { x: c[1] === 'l' ? a.x + 30 : a.x + a.width - 30, y: c[0] === 't' ? a.y + 30 : a.y + a.height - 30 };
    const left = P.settle(f, a, at, TOL);
    assert.equal(left.corner, c);
    assert.deepEqual(left.pos, into(f, a, c));
    assert.deepEqual(left.lamp, P.lampAt(f, into(f, a, c), c));
    assert.deepEqual(left.dock, dockedTo(c));
    assert.deepEqual(P.place(f, a, left.lamp, left.dock), { pos: left.pos, corner: c });
  }
});

test('where the window reaches both sides of a display, only the lamp\'s side is docked', () => {
  const f = frame();
  const a = { x: 0, y: 0, width: f.width + 5, height: 1040 };
  const left = P.settle(f, a, { x: a.width - f.inset, y: 900 }, TOL);
  assert.deepEqual([P.dockOf(a, Object.assign({}, f, left.pos), TOL).left, left.dock.left, left.dock.right], [true, false, true]);
});

test('made larger, a docked lamp keeps to its corner and one in the open to its place, as far as the screen allows', () => {
  const small = frame(1);
  const large = frame(1.5);
  const docked = P.settle(small, SCREEN, { x: 1900, y: 1020 }, TOL);
  assert.deepEqual(P.place(large, SCREEN, docked.lamp, docked.dock), { pos: into(large, SCREEN, 'br'), corner: 'br' });
  const open = P.settle(small, SCREEN, { x: 1500, y: 800 }, TOL);
  const grown = P.place(large, SCREEN, open.lamp, open.dock);
  assert.deepEqual(P.lampAt(large, grown.pos, grown.corner), { x: 1500, y: 800 });
});
