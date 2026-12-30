const { test } = require('node:test');
const assert = require('node:assert');

const limits = require('../lib/limits');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

const reading = (key, percent, resetsIn, extra) => Object.assign({ key, label: key === 'session' ? '5h' : key === 'weekly' ? 'Week' : 'Fable', percent, resetsAt: NOW + resetsIn, asOf: NOW }, extra);
const by = (...list) => Object.fromEntries(list.map((r) => [r.key, r]));

test('a limit below the first mark is not worth a word', () => {
  const memory = limits.createMemory();
  const r = limits.check(by(reading('session', 79, 2 * HOUR)), memory, NOW);
  assert.deepStrictEqual(r.list, []);
  assert.strictEqual(r.next, null);
  assert.strictEqual(memory.session.peak, 79);
});

test('each mark is said once in a window, with what is left and when it resets', () => {
  const memory = limits.createMemory();
  let r = limits.check(by(reading('session', 82, 2 * HOUR + 20 * MIN)), memory, NOW);
  assert.deepStrictEqual(r.list, [{ key: 'session', kind: 'near', title: '5-hour limit: 82% used', body: '18% is left. It resets in 2h 20m.' }]);
  assert.strictEqual(limits.check(by(reading('session', 85, 2 * HOUR + 20 * MIN)), memory, NOW + MIN).list.length, 0);
  r = limits.check(by(reading('session', 96, 2 * HOUR + 20 * MIN)), memory, NOW + 2 * MIN);
  assert.strictEqual(r.list.length, 1);
  assert.match(r.list[0].title, /96% used/);
  assert.strictEqual(limits.check(by(reading('session', 100, 2 * HOUR + 20 * MIN)), memory, NOW + 3 * MIN).list.length, 0);
});

test('a limit first seen past both marks is said once, not twice', () => {
  const memory = limits.createMemory();
  const r = limits.check(by(reading('weekly', 100, 3 * 24 * HOUR + 4 * HOUR)), memory, NOW);
  assert.deepStrictEqual(r.list, [{ key: 'weekly', kind: 'near', title: 'Weekly limit: 100% used', body: 'It resets in 3d 4h.' }]);
});

test('the top model\'s limit is named after the model', () => {
  const r = limits.check(by(reading('model', 81, HOUR)), limits.createMemory(), NOW);
  assert.strictEqual(r.list[0].title, 'Weekly Fable limit: 81% used');
});

test('a window nearly used up is said to have reset when its time comes, with nothing new read', () => {
  const memory = limits.createMemory();
  let r = limits.check(by(reading('session', 93, 40 * MIN)), memory, NOW);
  assert.strictEqual(r.next, NOW + 40 * MIN);
  // nothing yet a minute before
  r = limits.check({}, memory, NOW + 39 * MIN);
  assert.deepStrictEqual(r.list, []);
  assert.strictEqual(r.next, NOW + 40 * MIN);
  r = limits.check({}, memory, NOW + 40 * MIN + 1000);
  assert.deepStrictEqual(r.list, [{ key: 'session', kind: 'reset', title: '5-hour limit has reset', body: 'You had used 93% of it.' }]);
  assert.strictEqual(r.next, null);
  // and only once
  assert.deepStrictEqual(limits.check({}, memory, NOW + 41 * MIN).list, []);
});

test('a window that was not nearly used up resets without a word', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 85, 40 * MIN)), memory, NOW);
  const r = limits.check({}, memory, NOW + 41 * MIN);
  assert.deepStrictEqual(r.list, []);
  assert.strictEqual(memory.session.told, 0);
});

test('a reset found out about hours late (the computer was asleep) is not news', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 99, 40 * MIN)), memory, NOW);
  assert.deepStrictEqual(limits.check({}, memory, NOW + 40 * MIN + limits.LATE_MS).list, []);
});

test('a new window starts the marks again', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 96, 40 * MIN)), memory, NOW);
  // read again in the next window, before the clock check has run
  const later = NOW + 50 * MIN;
  const next = { key: 'session', label: '5h', percent: 81, resetsAt: later + 4 * HOUR, asOf: later };
  const r = limits.check(by(next), memory, later);
  assert.deepStrictEqual(r.list.map((a) => a.kind), ['reset', 'near']);
  assert.strictEqual(memory.session.told, 80);
});

test('a reset time reported a little differently is the same window', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 82, 2 * HOUR)), memory, NOW);
  const r = limits.check(by(reading('session', 83, 2 * HOUR + 2 * MIN)), memory, NOW + MIN);
  assert.deepStrictEqual(r.list, []);
});

test('an old figure, and one whose window has passed, say nothing', () => {
  const memory = limits.createMemory();
  assert.deepStrictEqual(limits.check(by(reading('session', 99, HOUR, { asOf: NOW - limits.FRESH_MS - 1 })), memory, NOW).list, []);
  assert.deepStrictEqual(limits.check(by(reading('session', 99, -MIN)), memory, NOW).list, []);
  assert.deepStrictEqual(limits.check(by({ key: 'session', label: '5h', percent: 99, resetsAt: null, asOf: NOW }), memory, NOW).list, []);
  assert.deepStrictEqual(memory, {});
});

test('what has been said survives a restart, and nonsense on disk does not', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 96, HOUR)), memory, NOW);
  const back = limits.restore(JSON.parse(JSON.stringify(memory)));
  assert.deepStrictEqual(back, memory);
  assert.deepStrictEqual(limits.check(by(reading('session', 97, HOUR)), back, NOW + MIN).list, []);
  assert.deepStrictEqual(limits.restore(null), {});
  assert.deepStrictEqual(limits.restore({ session: 3, 'x y': { name: 'a' }, weekly: { name: 'weekly limit', window: 'soon', peak: 400, told: -1 } }), {
    weekly: { name: 'weekly limit', window: null, peak: 100, told: 0 },
  });
});
