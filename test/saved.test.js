const test = require('node:test');
const assert = require('node:assert/strict');
const saved = require('../lib/saved');

test('a number in the settings file is taken as one, kept within its bounds, or the usual one is used', () => {
  assert.equal(saved.number(47000, 1024, 65535, 47615), 47000);
  assert.equal(saved.number('47000.4', 1024, 65535, 47615), 47000);
  assert.equal(saved.number(80, 1024, 65535, 47615), 1024);
  for (const not of [undefined, null, 'port', Infinity, {}, [], [1]]) assert.equal(saved.number(not, 1024, 65535, 47615), 47615, String(not));
  // (one that cannot even be asked what number it is)
  assert.equal(saved.number(JSON.parse('{"toString":1,"valueOf":1}'), 0, 168, 6), 6);
});

test('a place is on a display or it is not: one that is unplugged has taken its places with it', () => {
  const left = { x: 0, y: 0, width: 1920, height: 1080 };
  const right = { x: 1920, y: -200, width: 2560, height: 1440 };
  const lamp = { x: 4446, y: 1206 };
  assert.equal(saved.onDisplay(lamp, [left, right]), true);
  assert.equal(saved.onDisplay(lamp, [left]), false);
  assert.equal(saved.onDisplay({ x: 1886, y: 1046 }, [left]), true);
  // the edge a display ends at is the next one's
  assert.equal(saved.onDisplay({ x: 1920, y: -100 }, [left]), false);
  assert.equal(saved.onDisplay({ x: 1920, y: -100 }, [left, right]), true);
  assert.equal(saved.onDisplay(null, [left]), false);
});

test('a place on screen is one only when a display could be there', () => {
  assert.equal(saved.point({ x: -1920, y: 40 }), true);
  for (const not of [null, undefined, {}, { x: 1 }, { x: '1', y: 2 }, { x: 1e300, y: 0 }, { x: 0, y: -Infinity }]) assert.equal(saved.point(not), false, JSON.stringify(not));
});
