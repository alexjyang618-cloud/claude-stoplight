const test = require('node:test');
const assert = require('node:assert/strict');
const Pace = require('../renderer/pace.js');
const CodexUsage = require('../lib/codex-usage.js');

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
  // 24% in 51 hours of 168 is 79% by the end of them
  assert.ok(Math.abs(p.elapsed - 51 / 168) < 1e-9);
  assert.equal(p.settled, true);
  assert.equal(p.projected, 79);
});

test('over an even pace it runs out before the reset, going on as it has', () => {
  const left = 4 * DAY + 21 * HOUR;
  const p = week(34, left, 'model');
  assert.equal(p.points, 4);
  assert.equal(p.state, 'over');
  // 34% in 51 hours is 100% in 150: 99 hours from now, 18 before the reset
  assert.ok(Math.abs(p.runsOutAt - (NOW + ((51 * 66) / 34) * HOUR)) < 1000);
  assert.ok(p.runsOutAt < NOW + left);
});

test('within a point or two of the pace is on it', () => {
  const p = week(50, 3.5 * DAY);
  assert.equal(p.expected, 50);
  assert.equal(p.points, 0);
  assert.equal(p.state, 'even');
  assert.equal(p.runsOutAt, null);
  assert.equal(p.projected, 100);
  assert.equal(week(30, 4 * DAY + 21 * HOUR).state, 'even'); // 30 against 30.4
  // figures are whole percents: a reply or two over says nothing yet, and
  // nothing is said to run out
  const at = (percent) => week(percent, 3.5 * DAY);
  assert.deepEqual([at(52).points, at(52).state, at(52).runsOutAt], [2, 'even', null]);
  assert.deepEqual([at(48).points, at(48).state], [-2, 'even']);
  assert.equal(at(53).state, 'over');
  assert.ok(at(53).runsOutAt > NOW);
  assert.equal(at(47).state, 'under');
  assert.equal(Pace.TOLERANCE, 3);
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
  // a first reply that used 5% is over the pace, but two minutes of a
  // window are too few to say where that leads
  const q = Pace.of({ key: 'session', percent: 5, resetsAt: NOW + 5 * HOUR - 2 * 60 * 1000 }, NOW);
  assert.equal(q.state, 'over');
  assert.equal(q.settled, false);
  assert.equal(q.projected, null);
  assert.equal(q.runsOutAt, null);
  // ten minutes in, there is: 8% in ten minutes is all of it in 125
  const r = Pace.of({ key: 'session', percent: 8, resetsAt: NOW + 5 * HOUR - 10 * 60 * 1000 }, NOW);
  assert.equal(r.settled, true);
  assert.equal(r.projected, 240);
  assert.ok(Math.abs(r.runsOutAt - (NOW + 115 * 60 * 1000)) < 1000);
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
  assert.equal(at(50.5).points, 1);
  assert.equal(at(49.5).points, -1);
  assert.equal(at(50.4).points, 0);
  assert.equal(at(49.6).points, 0);
  assert.equal(Object.is(at(50).points, -0), false);
});

test('over and under begin at three points of difference as it is, not as it is said', () => {
  const at = (percent) => week(percent, 3.5 * DAY);
  // two and a half are said as three, and are on the pace
  assert.deepEqual([at(52.5).points, at(52.5).state, at(52.5).runsOutAt], [3, 'even', null]);
  assert.deepEqual([at(47.5).points, at(47.5).state], [-3, 'even']);
  assert.equal(at(52.9).state, 'even');
  assert.equal(at(53).state, 'over');
  assert.equal(at(47.1).state, 'even');
  assert.equal(at(47).state, 'under');
  // a whole percent against a pace that is not: 33 against 30.4 is 2.6 over, said as 3, and no worry
  const p = week(33, 4 * DAY + 21 * HOUR);
  assert.deepEqual([p.points, p.state, p.runsOutAt], [3, 'even', null]);
  assert.equal(Pace.tone(33, p), '');
});

test('what is said aloud is the most pressing limit at red, whether or not it binds first', () => {
  const five = (name, percent, leftMs) => ({ name, percent, pace: Pace.of({ key: 'session', percent, resetsAt: NOW + leftMs }, NOW) });
  const r = (name, percent, leftMs, more) => Object.assign({ name, percent, pace: week(percent, leftMs) }, more);
  // half an hour into five hours, 80% of them: amber, and gone in minutes, so it is what binds first
  const soon = five('five', 80, 4.5 * HOUR);
  const red = r('week', 92, 2 * DAY);
  assert.equal(Pace.tone(soon.percent, soon.pace), 'amber');
  assert.equal(Pace.tone(red.percent, red.pace), 'red');
  assert.equal(Pace.tightest([soon, red]).name, 'five');
  // but the week is the one at red
  assert.equal(Pace.reddest([soon, red]).name, 'week');
  // of two at red, the one that is reached; else the one that runs out sooner
  assert.equal(Pace.reddest([red, r('full', 100, DAY)]).name, 'full');
  assert.equal(Pace.reddest([red, five('nearly', 95, 2 * HOUR)]).name, 'nearly');
  // one that is held by a longer limit is at nothing
  assert.equal(Pace.reddest([r('held', 100, HOUR, { held: 'week' }), red]).name, 'week');
  assert.equal(Pace.reddest([r('held', 100, HOUR, { held: 'week' })]), null);
  // and with none at red there is nothing to say
  assert.equal(Pace.reddest([soon, r('calm', 71, DAY)]), null);
  assert.equal(Pace.reddest([]), null);
  assert.equal(Pace.reddest(null), null);
});

test('of limits that are used up, one whose line has not been looked at is said before one that is only a timer', () => {
  const up = (provider, name, leftMs, extra) => Object.assign({ provider, name, percent: 100, pace: null, resetsAt: leftMs && NOW + leftMs }, extra);
  const week = up('claude', 'week', 4 * DAY, { looked: true });
  const five = up('codex', 'five', 2 * HOUR);
  // whichever of them comes first in the list
  assert.equal(Pace.reddest([week, five]).name, 'five');
  assert.equal(Pace.reddest([five, week]).name, 'five');
  // it may be for the caller to say what has been looked at
  assert.equal(Pace.reddest([week, five], (r) => r.name === 'five').name, 'week');
  // with none looked at, the first, as it is for the dial
  assert.equal(Pace.reddest([up('claude', 'week', 4 * DAY), five]).name, 'week');
  // one with no reset to wait for can never be looked at and give way: one that
  // can is said before it, and it is said before a timer
  const spend = up('claude', 'spend', null);
  assert.equal(Pace.reddest([spend, five]).name, 'five');
  assert.equal(Pace.reddest([week, spend]).name, 'spend');
  // one that is held by a longer one is at nothing, looked at or not
  assert.equal(Pace.reddest([week, up('claude', 'five', HOUR, { held: 'week' })]).name, 'week');
  // and one that is only nearly full is still after any that is used up
  assert.equal(Pace.reddest([week, up('codex', 'five', 2 * HOUR, { percent: 95, pace: { state: 'over', runsOutAt: NOW + HOUR } })]).name, 'week');
});

test('with every line looked at, the timer is for the agent that can be used again first', () => {
  const up = (provider, name, leftMs) => ({ provider, name, percent: 100, pace: null, resetsAt: NOW + leftMs, looked: true });
  const week = up('claude', 'week', 4 * DAY);
  const five = up('codex', 'five', 2 * HOUR);
  assert.equal(Pace.reddest([week, five]).name, 'five');
  assert.equal(Pace.reddest([five, week]).name, 'five');
  // of one agent's own it is the first, as it is for the dial: with the plan's
  // week used up, one model's limit brings nothing back by resetting before it
  const model = up('claude', 'model', DAY);
  assert.equal(Pace.reddest([week, model]).name, 'week');
  assert.equal(Pace.reddest([week, model, up('codex', 'week', 2 * DAY)]).provider, 'codex');
});

test('a figure wants attention for where it is heading, not for how full it is', () => {
  const tone = (percent, leftMs, key = 'weekly') => Pace.tone(percent, week(percent, leftMs, key));
  // 95% with an hour of the week left lasts: no colour
  assert.equal(tone(95, HOUR), '');
  // 40% a tenth of the way in runs out first: amber
  assert.equal(tone(40, 6.3 * DAY), 'amber');
  // nearly gone and over the pace: red
  assert.equal(tone(92, 2 * DAY), 'red');
  // at its limit: red, whatever the pace
  assert.equal(tone(100, HOUR), 'red');
  assert.equal(Pace.tone(100, null), 'red');
  // a point or two over is on the pace
  assert.equal(tone(52, 3.5 * DAY), '');
  // too soon to say where it leads: nothing, unless it is nearly gone already
  const early = (percent) => Pace.tone(percent, Pace.of({ key: 'session', percent, resetsAt: NOW + 5 * HOUR - 2 * 60 * 1000 }, NOW));
  assert.equal(early(5), '');
  assert.equal(early(95), 'red');
  // with no window to judge it by, only how full it is can be said
  assert.equal(Pace.tone(89, null), '');
  assert.equal(Pace.tone(90, null), 'amber');
});

test('the lamp shows the limit that binds first', () => {
  const r = (name, percent, leftMs, more) => Object.assign({ name, percent, pace: week(percent, leftMs) }, more);
  const calm = [r('a', 5, 6 * DAY), r('b', 71, DAY), r('c', 56, DAY)];
  // none of them wants attention: the fullest
  assert.equal(Pace.tightest(calm).name, 'b');
  // one that runs out before its reset comes before a fuller one that lasts
  assert.equal(Pace.tightest([...calm, r('d', 40, 6.3 * DAY)]).name, 'd');
  // of two that run out, the one that does so sooner, however full the other
  const five = Object.assign({ name: 'f', percent: 30 }, { pace: Pace.of({ key: 'session', percent: 30, resetsAt: NOW + 4.5 * HOUR }, NOW) });
  assert.ok(five.pace.runsOutAt < week(40, 6.3 * DAY).runsOutAt);
  assert.equal(Pace.tightest([...calm, r('d', 40, 6.3 * DAY), five]).name, 'f');
  // and one at its limit before them all
  assert.equal(Pace.tightest([...calm, r('d', 40, 6.3 * DAY), five, r('e', 100, DAY)]).name, 'e');
  // how old a figure is does not come into it: what is used only grows until the reset
  assert.equal(Pace.tightest([r('old', 71, DAY, { stale: true }), r('new', 9, DAY)]).name, 'old');
  assert.equal(Pace.tightest([r('new', 80, DAY), r('old', 71, DAY, { stale: true })]).name, 'new');
  // one that is held by another gives way to any that is not, however full it is
  assert.equal(Pace.tightest([r('held', 100, HOUR, { held: 'week' }), r('holds', 100, DAY)]).name, 'holds');
  assert.equal(Pace.tightest([r('held', 60, HOUR, { held: 'week' }), r('other', 3, DAY)]).name, 'other');
  assert.equal(Pace.tightest([r('held', 60, HOUR, { held: 'week' })]).name, 'held');
  assert.equal(Pace.tightest([]), null);
  assert.equal(Pace.tightest(null), null);
  assert.equal(Pace.tightest([{ percent: NaN }]), null);
});

test('a limit that is reached holds the shorter ones that reset before it does', () => {
  const five = (percent, leftMs) => ({ key: 'session', percent, resetsAt: leftMs === null ? null : NOW + leftMs });
  const weekly = (percent, leftMs) => ({ key: 'weekly', percent, resetsAt: NOW + leftMs });
  // the week is used up: what is left of the five hours waits for it
  assert.deepEqual(Pace.holders([five(60, 2 * HOUR), weekly(100, DAY)], NOW), [1, -1]);
  // and so do five hours that are used up themselves, that have not begun, or that have reset
  assert.deepEqual(Pace.holders([five(100, 2 * HOUR), weekly(100, DAY)], NOW), [1, -1]);
  assert.deepEqual(Pace.holders([five(0, null), weekly(100, DAY)], NOW), [1, -1]);
  assert.deepEqual(Pace.holders([five(40, -HOUR), weekly(100, DAY)], NOW), [1, -1]);
  // not while the week has anything left, and not once it has reset
  assert.deepEqual(Pace.holders([five(60, 2 * HOUR), weekly(99, DAY)], NOW), [-1, -1]);
  assert.deepEqual(Pace.holders([five(60, 2 * HOUR), weekly(100, -HOUR)], NOW), [-1, -1]);
  // five hours that go on past the week's reset are not held by it
  assert.deepEqual(Pace.holders([five(60, 3 * HOUR), weekly(100, HOUR)], NOW), [-1, -1]);
  // a shorter limit holds no longer one
  assert.deepEqual(Pace.holders([five(100, 2 * HOUR), weekly(40, DAY)], NOW), [-1, -1]);
  // one model's limit and a limit on spend neither hold nor are held
  const model = (percent) => ({ key: 'model', percent, resetsAt: NOW + DAY });
  const spend = (percent) => ({ key: 'spend', percent, resetsAt: NOW + 12 * DAY, windowMs: 30 * DAY });
  assert.deepEqual(Pace.holders([five(60, 2 * HOUR), model(100), spend(100)], NOW), [-1, -1, -1]);
  assert.deepEqual(Pace.holders([five(60, 2 * HOUR), weekly(100, 2 * DAY), model(60), spend(10)], NOW), [1, -1, -1, -1]);
  // windows that say their own length (Codex's): held by the one that resets last
  const own = (key, days, percent, leftMs) => ({ key, percent, resetsAt: NOW + leftMs, windowMs: days * DAY });
  assert.deepEqual(Pace.holders([five(10, HOUR), own('weekly', 7, 100, 2 * DAY), own('monthly', 30, 100, 9 * DAY)], NOW), [2, 2, -1]);
  // a figure whose window nobody knows the length of is left alone
  assert.deepEqual(Pace.holders([{ key: 'other', percent: 10, resetsAt: NOW + HOUR }, weekly(100, DAY)], NOW), [-1, -1]);
  assert.deepEqual(Pace.holders(null, NOW), []);
});

test('a limit is called by the length of its window, and by whose it is when it is one model\'s', () => {
  assert.equal(Pace.limitName({ key: 'session', label: '5h' }), '5 hours');
  assert.equal(Pace.limitName({ key: 'weekly', label: 'Week' }), 'Week');
  assert.equal(Pace.limitName({ key: 'model', label: 'Fable' }), 'Week \u00b7 Fable');
  // (one that is named some other way keeps its name)
  assert.equal(Pace.limitName({ key: 'session', label: 'Spark 5h' }), 'Spark 5h');
  assert.equal(Pace.limitName({ key: 'spend', label: 'Spend' }), 'Spend');
});

test('the limit the ring shows can be chosen from every limit of every agent followed', () => {
  const agents = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }];
  const claude = { id: 'claude', bars: [{ key: 'session', label: '5h' }, { key: 'weekly', label: 'Week' }, { key: 'model', label: 'Fable' }] };
  const list = Pace.choices({ agents, providers: [claude], chosen: 'auto' });
  assert.deepEqual(list.map((c) => c.value), ['auto', 'claude:session', 'claude:weekly', 'claude:model', 'codex:session', 'codex:weekly']);
  // the one that binds first comes first; an agent with no figures yet still has its two usual limits
  assert.deepEqual(list.map((c) => c.label), ['The limit that binds first', 'Claude: 5 hours', 'Claude: Week', 'Claude: Week \u00b7 Fable', 'Codex: 5 hours', 'Codex: Week']);
  // a plan with other windows has those, the usual ones first
  const codex = { id: 'codex', bars: [{ key: 'monthly', label: 'Month' }, { key: 'weekly', label: 'Week' }] };
  assert.deepEqual(Pace.choices({ agents: agents.slice(1), providers: [codex] }).map((c) => c.value), ['auto', 'codex:session', 'codex:weekly', 'codex:monthly']);
  // an agent that is not followed has none
  assert.deepEqual(Pace.choices({ agents: agents.slice(0, 1), providers: [claude, codex] }).map((c) => c.value), ['auto', 'claude:session', 'claude:weekly', 'claude:model']);
  // what is chosen stays on the list while it has no figure, and says so
  const lost = Pace.choices({ agents, providers: [], chosen: 'claude:model' });
  assert.deepEqual(lost[lost.length - 1], { value: 'claude:model', label: 'Claude: Week, one model (no figures now)' });
  assert.equal(Pace.choices({ agents, providers: [claude], chosen: 'claude:model' }).length, 6);
  assert.deepEqual(Pace.choices(), [{ value: 'auto', label: 'The limit that binds first' }]);
});

test('the ring shows the limit that was chosen, while it has a figure', () => {
  const list = [
    { provider: 'claude', key: 'session', percent: 5 },
    { provider: 'claude', key: 'weekly', percent: 71 },
    { provider: 'codex', key: 'weekly', percent: 9 },
  ];
  assert.equal(Pace.chosen(list, 'codex:weekly').percent, 9);
  assert.equal(Pace.chosen(list, 'claude:session').percent, 5);
  // nothing is chosen when it is left to the one that binds first
  assert.equal(Pace.chosen(list, 'auto'), null);
  assert.equal(Pace.chosen(list, undefined), null);
  // nor when the limit chosen has no figure just now: the ring falls back
  assert.equal(Pace.chosen(list, 'codex:session'), null);
  assert.equal(Pace.chosen(null, 'codex:weekly'), null);
  // and only what could be a choice is taken for one
  for (const good of ['auto', 'claude:weekly', 'codex:w1440', 'claude:model']) assert.ok(Pace.isChoice(good), good);
  for (const bad of ['', 'claude', 'claude:', ':weekly', 'claude:week ly', 'CLAUDE:weekly', 7, null, undefined, {}]) assert.ok(!Pace.isChoice(bad), String(bad));
});

// a Codex plan with a further, model's own limit, as the app-server says it
// (lib/codex-usage.js), with that one's week used up
function plan() {
  const window = (used, mins, leftMs) => ({ usedPercent: used, windowDurationMins: mins, resetsAt: Math.round((NOW + leftMs) / 1000) });
  const main = { limitId: 'codex', primary: window(95, 300, HOUR), secondary: window(40, 10080, 5 * DAY) };
  const spark = { limitId: 'gpt_spark', limitName: 'GPT-5.3-Codex-Spark', primary: window(20, 300, 4 * HOUR), secondary: window(100, 10080, 3 * DAY) };
  return CodexUsage.fromLimits({ rateLimits: main, rateLimitsByLimitId: { codex: main, gpt_spark: spark } }, NOW).readings;
}

test("a Codex model's own limit, used up, holds nothing and is held by nothing", () => {
  const bars = plan();
  assert.deepEqual(bars.map((b) => b.key), ['session', 'weekly', 'gpt_spark:session', 'gpt_spark:weekly']);
  assert.deepEqual(Pace.holders(bars, NOW), [-1, -1, -1, -1]);
  // and the plan's week, used up, does not hold the model's five hours
  const full = bars.map((b) => (b.key === 'weekly' ? { ...b, percent: 100 } : b));
  assert.deepEqual(Pace.holders(full, NOW), [1, -1, -1, -1]);
});

test('every limit there is to choose for the ring is one that can be kept', () => {
  const agents = [{ id: 'codex', name: 'Codex' }];
  const list = Pace.choices({ agents, providers: [{ id: 'codex', bars: plan() }] });
  assert.equal(list.length, 5);
  for (const c of list) assert.ok(Pace.isChoice(c.value), c.value);
  // and the one chosen is found, and kept on the list while it has no figure
  const figures = plan().map((b) => ({ ...b, provider: 'codex' }));
  assert.equal(Pace.chosen(figures, 'codex:gpt_spark:weekly').key, 'gpt_spark:weekly');
  const lost = Pace.choices({ agents, providers: [], chosen: 'codex:gpt_spark:weekly' });
  assert.deepEqual(lost[lost.length - 1], { value: 'codex:gpt_spark:weekly', label: 'Codex: gpt spark, Week (no figures now)' });
});

test("a further limit's two windows are told apart by name", () => {
  const bars = plan();
  assert.deepEqual(Pace.limitNames(bars), ['5 hours', 'Week', 'GPT 5.3 Co 5h', 'GPT 5.3 Co Week']);
  // one with no other to be taken for goes by its name alone
  assert.deepEqual(Pace.limitNames(bars.slice(0, 3)), ['5 hours', 'Week', 'GPT 5.3 Co']);
  const list = Pace.choices({ agents: [{ id: 'codex', name: 'Codex' }], providers: [{ id: 'codex', bars }] });
  assert.deepEqual(list.slice(1).map((c) => c.label), ['Codex: 5 hours', 'Codex: Week', 'Codex: GPT 5.3 Co 5h', 'Codex: GPT 5.3 Co Week']);
});

test("a limit named in a sentence keeps a model's capital", () => {
  assert.equal(Pace.limitSpoken({ key: 'session', label: '5h', name: '5 hours' }), '5-hour limit');
  assert.equal(Pace.limitSpoken({ key: 'weekly', label: 'Week', name: 'Week' }), 'week');
  assert.equal(Pace.limitSpoken({ key: 'model', label: 'Fable', name: 'Week \u00b7 Fable' }), 'Fable week');
  assert.equal(Pace.limitSpoken({ key: 'spend', label: 'Spend', name: 'Spend' }), 'spend');
  assert.equal(Pace.limitSpoken({ key: 'gpt_spark:weekly', label: 'GPT 5.3 Co', name: 'GPT 5.3 Co Week' }), 'GPT 5.3 Co Week');
});

test('with none reached or running out, the ring shows the fullest', () => {
  const r = (name, percent, pace) => ({ name, percent, pace });
  const lasts = week(96, HOUR);
  assert.equal(lasts.runsOutAt, null);
  // a spend limit has no pace and is amber at 90%, but is not fuller than 96%
  assert.equal(Pace.tone(93, null), 'amber');
  assert.equal(Pace.tightest([r('spend', 93, null), r('week', 96, lasts)]).name, 'week');
  assert.equal(Pace.tightest([r('week', 96, lasts), r('spend', 93, null)]).name, 'week');
  // one that does run out still comes first
  assert.equal(Pace.tightest([r('week', 96, lasts), r('soon', 40, week(40, 6.3 * DAY))]).name, 'soon');
});

test('a window is as long as its figure says, or as long as its kind is; and there is no telling of one that is neither', () => {
  assert.equal(Pace.span({ key: 'session' }), 5 * HOUR);
  assert.equal(Pace.span({ key: 'weekly' }), 7 * DAY);
  assert.equal(Pace.span({ key: 'model' }), 7 * DAY);
  assert.equal(Pace.span({ key: 'codex_x:session', windowMs: 3 * HOUR }), 3 * HOUR);
  assert.equal(Pace.span({ key: 'session', windowMs: 3 * HOUR }), 3 * HOUR);
  assert.equal(Pace.span({ key: 'spend' }), 0);
  assert.equal(Pace.span(null), 0);
});

test('a figure is too old to go by a quarter of an hour after it was read, unless it is full and waiting for its reset', () => {
  const MIN = 60 * 1000;
  const read = (percent, ago, resetsIn) => ({ key: 'weekly', percent, asOf: NOW - ago, resetsAt: resetsIn === null ? null : NOW + resetsIn });
  assert.equal(Pace.STALE_MS, 15 * MIN);
  assert.equal(Pace.stale(read(40, 14 * MIN, DAY), NOW), false);
  assert.equal(Pace.stale(read(40, 15 * MIN, DAY), NOW), true);
  assert.equal(Pace.stale(read(99, 3 * HOUR, DAY), NOW), true);
  // an agent at its limit stops replying: one that is full is as it was read until its window resets
  assert.equal(Pace.stale(read(100, 3 * DAY, DAY), NOW), false);
  // One that is full and has no reset to wait for is not kept so: a spending
  // cap may have none, and would go on reading as reached, at red, for as long
  // as it was kept, whatever had been done about it since.
  assert.equal(Pace.stale({ key: 'spend', percent: 100, asOf: NOW - 14 * MIN, resetsAt: null }, NOW), false);
  assert.equal(Pace.stale({ key: 'spend', percent: 100, asOf: NOW - 15 * MIN, resetsAt: null }, NOW), true);
  assert.equal(Pace.stale({ key: 'spend', percent: 100, asOf: NOW - 3 * DAY }, NOW), true);
  // one whose window has reset since is shown as nothing used, which is not an old figure
  assert.equal(Pace.stale(read(100, 3 * HOUR, -MIN), NOW), false);
  assert.equal(Pace.stale(read(40, 3 * HOUR, -MIN), NOW), false);
  assert.equal(Pace.stale(read(40, 3 * HOUR, 0), NOW), false);
  // one that does not say when it was read was read who knows when
  assert.equal(Pace.stale({ key: 'weekly', percent: 40, resetsAt: NOW + DAY }, NOW), true);
  assert.equal(Pace.stale(null, NOW), false);
  // and how old is too old can be said
  assert.equal(Pace.stale(read(40, 5 * MIN, DAY), NOW, 5 * MIN), true);
});
