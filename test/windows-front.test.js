// Whose window is in front, as far as it can be tried without one:
// test/windows.test.js opens a real console, and is run where nobody is typing.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/windows');

test('a window asked forward has come once it is in front, which may take Windows a moment', async () => {
  let looks = 0;
  const after = (n) => () => ++looks >= n;
  assert.equal(await W.cameForward(after(1), { tries: 5, every: 1 }), true);
  assert.equal(looks, 1);
  looks = 0;
  assert.equal(await W.cameForward(after(4), { tries: 5, every: 1 }), true);
  assert.equal(looks, 4);
});

test('one Windows would not bring forward is not said to have come', async () => {
  let looks = 0;
  assert.equal(await W.cameForward(() => void looks++, { tries: 5, every: 1 }), false);
  assert.equal(looks, 5);
  // nor is one that cannot be asked about
  assert.equal(
    await W.cameForward(() => {
      throw new Error('no such window');
    }, { tries: 2, every: 1 }),
    false
  );
});

test('elsewhere than on Windows no window is brought forward', () => {
  const none = W.open('linux', 'x64');
  assert.equal(none.bring({ pid: process.pid }), null);
  assert.equal(none.reached(1), false);
});
