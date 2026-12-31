const test = require('node:test');
const assert = require('node:assert/strict');
const { WIDTH, TICK, CLEAR, SEEN, seen, measure } = require('../renderer/meter.js');

test('the bar shows what was used even when it is close to an even pace', () => {
  assert.deepEqual(measure(0, null), { fill: 0, tick: null });
  assert.deepEqual(measure(1, null), { fill: 2, tick: null });
  assert.deepEqual(measure(24, null), { fill: 29, tick: null });
  assert.deepEqual(measure(49, 0.5), { fill: 59, tick: 59 });
  assert.deepEqual(measure(92, 0.567), { fill: 110, tick: 67 });
  assert.deepEqual(measure(100, 0.85), { fill: WIDTH, tick: 101 });
});

test('the tick stays inside the bar even at the start and end of a window', () => {
  for (const elapsed of [-1, 0, 0.001, 0.01]) assert.equal(measure(0, elapsed).tick, 0);
  for (const elapsed of [0.99, 0.999, 1, 2]) assert.equal(measure(100, elapsed).tick, WIDTH - TICK);
  assert.equal(measure(50, undefined).tick, null);
  assert.equal(measure(50, NaN).tick, null);
});

test('a fill of one or two percent is seen beside the tick, which never stands on it', () => {
  // the first moments of a window: the tick belongs on the bar's first pixels, where the fill is
  for (const percent of [1, 2]) {
    for (const elapsed of [0, 0.004, 0.01, 0.02, 0.025]) {
      const { fill, tick } = measure(percent, elapsed);
      assert.equal(fill, SEEN);
      assert.equal(tick, SEEN + CLEAR, `${percent}% at ${elapsed}`); // just past it, a pixel of ground between
    }
    // (further on there is nothing to put right)
    assert.equal(measure(percent, 0.5).tick, 59);
    assert.equal(measure(percent, 0.03).tick, 3);
  }
  // a longer fill is seen past a tick that stands at its start, and the tick stays where it belongs
  assert.deepEqual(measure(5, 0), { fill: 6, tick: 0 });
  assert.deepEqual(measure(10, 0.01), { fill: 12, tick: 0 });
  // one that would show a single pixel either side of it is not
  assert.deepEqual(measure(3, 0), { fill: 4, tick: 3 });
  assert.deepEqual(measure(5, 0.025), { fill: 6, tick: 3 });
  assert.deepEqual(measure(5, 0.02), { fill: 6, tick: 1 });
  // with nothing used there is nothing to hide, and the tick is at the very start
  assert.equal(measure(0, 0).tick, 0);
  // whatever is used, at any moment of the window, two pixels of it are seen, and the tick is moved three at most
  for (let p = 1; p <= 1000; p++) {
    for (let e = 0; e <= 1000; e += 2) {
      const { fill, tick } = measure(p / 10, e / 1000);
      assert.ok(seen(fill, tick) >= SEEN, `${p / 10}% at ${e / 1000}`);
      const plain = Math.max(0, Math.min(WIDTH - TICK, Math.round((e / 1000) * WIDTH) - TICK / 2));
      assert.ok(tick >= plain && tick - plain <= SEEN + CLEAR, `${p / 10}% at ${e / 1000}`);
    }
  }
});

test('how much of a fill is seen with the tick on it', () => {
  assert.equal(seen(10, null), 10);
  assert.equal(seen(2, 0), 0); // all of it under the tick
  assert.equal(seen(2, 3), 2); // all of it before the tick's ground
  assert.equal(seen(6, 0), 3); // what is past the tick and its ground
  assert.equal(seen(59, 59), 58);
  assert.equal(seen(0, 5), 0);
});

test('both measurements are whole pixels and the fill never runs past the bar', () => {
  for (let i = -10; i <= 1010; i++) {
    const { fill, tick } = measure(i / 10, i / 1000);
    assert.ok(Number.isInteger(fill) && fill <= WIDTH);
    assert.ok(i > 0 ? fill >= 2 : fill === 0);
    assert.ok(Number.isInteger(tick) && tick >= 0 && tick + TICK <= WIDTH);
  }
});
