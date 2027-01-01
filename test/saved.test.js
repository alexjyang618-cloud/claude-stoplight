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

test('a place on screen is one only when a display could be there', () => {
  assert.equal(saved.point({ x: -1920, y: 40 }), true);
  for (const not of [null, undefined, {}, { x: 1 }, { x: '1', y: 2 }, { x: 1e300, y: 0 }, { x: 0, y: -Infinity }]) assert.equal(saved.point(not), false, JSON.stringify(not));
});
