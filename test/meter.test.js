const test = require('node:test');
const assert = require('node:assert/strict');
const { WIDTH, TICK, measure } = require('../renderer/meter.js');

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

test('both measurements are whole pixels and the fill never runs past the bar', () => {
  for (let i = -10; i <= 1010; i++) {
    const { fill, tick } = measure(i / 10, i / 1000);
    assert.ok(Number.isInteger(fill) && fill <= WIDTH);
    assert.ok(i > 0 ? fill >= 2 : fill === 0);
    assert.ok(Number.isInteger(tick) && tick >= 0 && tick + TICK <= WIDTH);
  }
});
