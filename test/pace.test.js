const test = require('node:test');
const assert = require('node:assert/strict');
const Pace = require('../renderer/pace.js');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 10, 29, 12);

const week = (percent, leftMs, key = 'weekly') => Pace.of({ key, percent, resetsAt: NOW + leftMs }, NOW);

test('under an even pace there is a reserve, and nothing runs out', () => {
  // 2d 3h into the week (4d 21h left), an even pace has used 30.4%
  const p = week(24, 4 * DAY + 21 * HOUR);
  assert.ok(Math.abs(p.expected - 30.357) < 0.01);
  assert.equal(p.points, -6);
  assert.equal(p.state, 'under');
  assert.equal(p.runsOutAt, null);
});

test('over an even pace it runs out before the reset, going on as it has', () => {
  const left = 4 * DAY + 21 * HOUR;
  const p = week(33, left, 'model');
  assert.equal(p.points, 3);
  assert.equal(p.state, 'over');
  // 33% in 51 hours is 100% in 154.5: 103.5 hours from now, 13.5 before the reset
  assert.ok(Math.abs(p.runsOutAt - (NOW + ((51 * 67) / 33) * HOUR)) < 1000);
  assert.ok(p.runsOutAt < NOW + left);
});

test('within half a point of the pace is on it', () => {
  const p = week(50, 3.5 * DAY);
  assert.equal(p.expected, 50);
  assert.equal(p.points, 0);
  assert.equal(p.state, 'even');
  assert.equal(p.runsOutAt, null);
  assert.equal(week(30, 4 * DAY + 21 * HOUR).state, 'even'); // 30 against 30.4
});

test('the 5-hour window is paced over five hours', () => {
  const p = Pace.of({ key: 'session', percent: 62, resetsAt: NOW + 3.5 * HOUR }, NOW);
  assert.ok(Math.abs(p.expected - 30) < 1e-9);
  assert.equal(p.points, 32);
  // 62% in an hour and a half: the rest goes in about 55 minutes
  assert.ok(Math.abs(p.runsOutAt - (NOW + ((1.5 * 38) / 62) * HOUR)) < 1000);
});

test('nothing used yet is all reserve', () => {
  const p = Pace.of({ key: 'session', percent: 0, resetsAt: NOW + HOUR }, NOW);
  assert.equal(p.points, -80);
  assert.equal(p.state, 'under');
  assert.equal(p.runsOutAt, null);
});

test('a limit already reached is over the pace, with no time left to give', () => {
  const p = week(100, DAY);
  assert.equal(p.state, 'over');
  assert.equal(p.points, 14);
  assert.equal(p.runsOutAt, null);
});

test('a window that has only just begun', () => {
  // the reset time is rounded by whoever reports it, so it can be a little
  // more than a whole window off: that is the window's first moment
  const p = week(0, 7 * DAY + 2 * 60 * 1000);
  assert.equal(p.expected, 0);
  assert.equal(p.state, 'even');
  // a first reply that used 2% is over the pace, but two minutes of a
  // window are too few to say when it would run out
  const q = Pace.of({ key: 'session', percent: 2, resetsAt: NOW + 5 * HOUR - 2 * 60 * 1000 }, NOW);
  assert.equal(q.state, 'over');
  assert.equal(q.runsOutAt, null);
  // ten minutes in, there is
  const r = Pace.of({ key: 'session', percent: 5, resetsAt: NOW + 5 * HOUR - 10 * 60 * 1000 }, NOW);
  assert.ok(Math.abs(r.runsOutAt - (NOW + 190 * 60 * 1000)) < 1000);
});

test('no pace without a window to measure it against', () => {
  assert.equal(Pace.of({ key: 'session', percent: 0, resetsAt: null }, NOW), null); // not begun
  assert.equal(week(40, 0), null); // resetting now
  assert.equal(week(40, -HOUR), null); // has reset since it was read
  assert.equal(week(40, 9 * DAY), null); // a reset further off than any week
  assert.equal(Pace.of({ key: 'other', percent: 40, resetsAt: NOW + HOUR }, NOW), null);
  assert.equal(Pace.of({ key: 'weekly', percent: NaN, resetsAt: NOW + HOUR }, NOW), null);
  assert.equal(Pace.of(null, NOW), null);
});

test('every figure the widget draws has a window', () => {
  // lib/usage.js's ORDER
  for (const key of ['session', 'weekly', 'model']) assert.ok(Pace.WINDOW_MS[key] > 0, key);
  assert.equal(Pace.WINDOW_MS.session, 5 * HOUR);
  assert.equal(Pace.WINDOW_MS.weekly, 7 * DAY);
});

test('a figure that says how long its window is, is paced by that', () => {
  // a month, as the free plan of Codex has it: ten days in, a third should be used
  const month = Pace.of({ key: 'monthly', percent: 50, resetsAt: NOW + 20 * DAY, windowMs: 30 * DAY }, NOW);
  assert.ok(Math.abs(month.expected - 33.333) < 0.01);
  assert.equal(month.state, 'over');
  assert.equal(month.points, 17);
  // without it, a key nobody knows the length of has no pace at all
  assert.equal(Pace.of({ key: 'monthly', percent: 50, resetsAt: NOW + 20 * DAY }, NOW), null);
  // and it is the figure's own word that counts, where the key has one too
  assert.equal(Pace.of({ key: 'session', percent: 10, resetsAt: NOW + 2 * HOUR, windowMs: 4 * HOUR }, NOW).expected, 50);
});

test('half a point is a point, over an even pace as under it', () => {
  // halfway through the week an even pace has used 50%
  const at = (percent) => week(percent, 3.5 * DAY);
  assert.deepEqual([at(50.5).points, at(50.5).state], [1, 'over']);
  assert.deepEqual([at(49.5).points, at(49.5).state], [-1, 'under']);
  assert.deepEqual([at(50.4).points, at(50.4).state], [0, 'even']);
  assert.deepEqual([at(49.6).points, at(49.6).state], [0, 'even']);
  assert.equal(Object.is(at(50).points, -0), false);
});
