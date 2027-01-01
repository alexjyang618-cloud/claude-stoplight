const { test } = require('node:test');
const assert = require('node:assert/strict');

const usage = require('../lib/codex-usage');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = 1_800_000_000_000;
const secs = (ms) => Math.round(ms / 1000);

// as a session file has it
const fromFile = (extra) =>
  Object.assign(
    {
      limit_id: 'codex',
      limit_name: null,
      primary: { used_percent: 57.4, window_minutes: 300, resets_at: secs(NOW + 2 * HOUR) },
      secondary: { used_percent: 9, window_minutes: 10080, resets_at: secs(NOW + 100 * HOUR) },
      credits: { has_credits: false, unlimited: false, balance: '0' },
      individual_limit: null,
      plan_type: 'plus',
    },
    extra
  );

// as Codex's app-server answers
const fromApp = (more) => ({
  rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent: 60, windowDurationMins: 300, resetsAt: secs(NOW + 2 * HOUR) }, secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: secs(NOW + 100 * HOUR) }, planType: 'plus' },
  rateLimitsByLimitId: Object.assign({ codex: { limitId: 'codex', primary: { usedPercent: 60, windowDurationMins: 300, resetsAt: secs(NOW + 2 * HOUR) }, secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: secs(NOW + 100 * HOUR) }, planType: 'plus' } }, more),
});

test('a session file\'s limits are read by how long each window is, not by the order they came in', () => {
  const got = usage.fromLimits(fromFile(), NOW);
  assert.equal(got.main, true);
  assert.equal(got.plan, 'Plus');
  assert.deepEqual(
    got.readings.map((r) => [r.key, r.label, r.percent, r.resetsAt, r.windowMs]),
    [
      ['session', '5h', 57, NOW + 2 * HOUR, 5 * HOUR],
      ['weekly', 'Week', 9, NOW + 100 * HOUR, 168 * HOUR],
    ]
  );
  // the free plan has a month, and a week may come first
  const free = usage.fromLimits(fromFile({ primary: { used_percent: 4, window_minutes: 43200, resets_at: secs(NOW + 400 * HOUR) }, secondary: null, plan_type: 'free' }), NOW);
  assert.deepEqual(free.readings.map((r) => [r.key, r.label]), [['monthly', 'Month']]);
  assert.equal(free.plan, 'Free');
  const weekFirst = usage.fromLimits(fromFile({ primary: { used_percent: 4, window_minutes: 10079, resets_at: null }, secondary: null }), NOW);
  assert.deepEqual(weekFirst.readings.map((r) => [r.key, r.resetsAt]), [['weekly', null]]);
  assert.deepEqual(usage.windowOf(720), { minutes: 720, key: 'w720', label: '12h' });
  assert.equal(usage.windowOf(4320).label, '3d');
});

test('what Codex itself answers reads the same, and names any further limits', () => {
  const got = usage.fromLimits(fromApp({ spark: { limitId: 'gpt-5.3-codex-spark', limitName: 'Spark', primary: { usedPercent: 31, windowDurationMins: 10080, resetsAt: secs(NOW + 50 * HOUR) }, secondary: null } }), NOW);
  assert.equal(got.main, true);
  assert.deepEqual(
    got.readings.map((r) => [r.key, r.label, r.percent]),
    [
      ['session', '5h', 60],
      ['weekly', 'Week', 10],
      ['gpt-5.3-codex-spark:weekly', 'Spark', 31],
    ]
  );
});

test('a limit with no windows says nothing, and never passes for the plan having none', () => {
  const premium = usage.fromLimits({ limit_id: 'premium', primary: null, secondary: null, plan_type: 'plus' }, NOW);
  assert.deepEqual(premium, { main: false, all: false, readings: [], plan: null });
  const state = usage.createState();
  usage.apply(state, usage.fromLimits(fromFile(), NOW));
  assert.equal(usage.apply(state, premium), false);
  assert.equal(usage.apply(state, usage.fromLimits({ limit_id: 'codex', primary: null, secondary: null }, NOW + MIN)), false);
  assert.equal(usage.snapshot(state, NOW + MIN).bars.length, 2);
  for (const junk of [null, 3, 'x', [], { rateLimits: 7 }, { primary: { used_percent: 'many', window_minutes: 300 } }, { primary: { used_percent: 5 } }]) {
    assert.deepEqual(usage.fromLimits(junk, NOW).readings, []);
  }
});

test('a limit is full only when the service says all of it is used', () => {
  const week = (v) => usage.fromLimits(fromFile({ secondary: { used_percent: v, window_minutes: 10080, resets_at: secs(NOW + 100 * HOUR) } }), NOW).readings.find((r) => r.key === 'weekly').percent;
  assert.deepEqual([99.4, 99.6, 99.99, '99.6'].map(week), [99, 99, 99, 99]);
  assert.deepEqual([100, 100.4, '100'].map(week), [100, 100, 100]);
  assert.deepEqual([0.4, 57.4, 57.5].map(week), [0, 57, 58]);
  // nor is a cap with a little left to spend
  const cap = (limit) => usage.fromLimits(fromFile({ individual_limit: limit }), NOW).readings.find((r) => r.key === 'spend').percent;
  assert.equal(cap({ remaining_percent: 0.4 }), 99);
  assert.equal(cap({ used: 99.8, limit: 100, unit: 'usd' }), 99);
  assert.equal(cap({ remaining_percent: 0 }), 100);
  // so a week at 99.6% holds nothing back (renderer/pace.js: holders)
  const Pace = require('../renderer/pace');
  const bars = usage.fromLimits(fromFile({ secondary: { used_percent: 99.6, window_minutes: 10080, resets_at: secs(NOW + 100 * HOUR) } }), NOW).readings;
  assert.deepEqual(Pace.holders(bars, NOW), [-1, -1]);
});

test('a spending cap is a figure of its own, in dollars when it is in dollars', () => {
  const usd = usage.fromLimits(fromFile({ individual_limit: { limit: '50', used: '12.5', remaining_percent: 75, resets_at: secs(NOW + 200 * HOUR), unit: 'usd' } }), NOW);
  const cap = usd.readings.find((r) => r.key === 'spend');
  assert.deepEqual([cap.percent, cap.usedUsd, cap.limitUsd, cap.resetsAt], [25, 12.5, 50, NOW + 200 * HOUR]);
  const credits = usage.fromLimits(fromFile({ individual_limit: { limit: '1000', used: '400', unit: 'credit' } }), NOW);
  const other = credits.readings.find((r) => r.key === 'spend');
  assert.equal(other.percent, 40);
  assert.equal(other.usedUsd, undefined);
});

test('the newest word on the plan\'s own limit replaces all of it; an older one changes nothing', () => {
  const state = usage.createState();
  assert.equal(usage.apply(state, usage.fromLimits(fromFile(), NOW)), true);
  assert.equal(usage.apply(state, usage.fromLimits(fromFile(), NOW)), false);
  // read later from an older file
  assert.equal(usage.apply(state, usage.fromLimits(fromFile({ primary: { used_percent: 99, window_minutes: 300, resets_at: 1 } }), NOW - HOUR)), false);
  assert.equal(state.readings.session.percent, 57);
  // another plan now: the week is gone, there is a month
  usage.apply(state, usage.fromLimits(fromFile({ primary: { used_percent: 1, window_minutes: 43200, resets_at: secs(NOW + 700 * HOUR) }, secondary: null, plan_type: 'free' }), NOW + MIN));
  assert.deepEqual(Object.keys(state.readings), ['monthly']);
  assert.equal(state.plan, 'Free');
  assert.deepEqual(usage.snapshot(state, NOW + MIN).plan, 'Free');
});

test('what is drawn is the plan\'s own windows, shortest first, then the rest', () => {
  const state = usage.createState();
  usage.apply(state, usage.fromLimits(fromApp({ spark: { limitId: 'spark', limitName: 'Spark', primary: { usedPercent: 31, windowDurationMins: 10080, resetsAt: null }, secondary: null } }), NOW));
  usage.apply(state, usage.fromLimits(fromFile({ individual_limit: { limit: '50', used: '5', unit: 'usd' } }), NOW + 1));
  assert.deepEqual(usage.snapshot(state, NOW + 2).bars.map((b) => b.key), ['session', 'weekly', 'spark:weekly', 'spend']);
  // a figure older than any window it could describe is not drawn
  assert.deepEqual(usage.snapshot(state, NOW + usage.KEEP_MS + HOUR).bars, []);
});

test('Codex is asked when the figures are old and somebody is looking, and not twice in a row', () => {
  const state = usage.createState();
  const ask = (reason, more) => usage.decide(state, Object.assign({ now: NOW, reason, signedIn: true, active: true }, more));
  assert.deepEqual(ask('startup'), { ask: true, why: 'startup' });
  assert.equal(ask('hover', { signedIn: false }).why, 'not signed in');
  usage.onAttempt(state, NOW);
  assert.equal(ask('hover').why, 'asked recently');
  assert.equal(usage.onSuccess(state, NOW, usage.fromLimits(fromApp(), NOW)), true);
  assert.equal(ask('hover', { now: NOW + 6 * MIN - 1 }).ask, true);
  assert.equal(ask('hover', { now: NOW + 4 * MIN }).why, 'asked recently');
  // a reply in a session has just said: fresh enough
  usage.apply(state, usage.fromLimits(fromFile(), NOW + 9 * MIN));
  assert.equal(ask('hover', { now: NOW + 10 * MIN }).why, 'fresh enough');
  assert.equal(ask('timer', { now: NOW + 25 * MIN }).why, 'fresh enough');
  assert.equal(ask('timer', { now: NOW + 30 * MIN }).ask, true);
  assert.equal(ask('timer', { now: NOW + 30 * MIN, active: false }).ask, false);
});

test('a further limit, which only Codex itself tells of, is asked after while the files keep the plan\'s own figures fresh', () => {
  const spark = { limitId: 'spark', limitName: 'Spark', primary: { usedPercent: 31, windowDurationMins: 10080, resetsAt: secs(NOW + 50 * HOUR) }, secondary: null };
  const working = (state, until) => {
    // (a reply a minute, each writing the plan's own limit down in its file)
    for (let at = NOW + MIN; at <= until; at += MIN) usage.apply(state, usage.fromLimits(fromFile(), at));
  };
  const ask = (state, reason, now, more) => usage.decide(state, Object.assign({ now, reason, signedIn: true, active: true }, more));
  const state = usage.createState();
  usage.onAttempt(state, NOW);
  usage.onSuccess(state, NOW, usage.fromLimits(fromApp({ spark }), NOW));
  working(state, NOW + 30 * MIN);
  assert.equal(state.readings['spark:weekly'].asOf, NOW);
  // somebody looks: Codex's own answer is old, and it is asked, at the pace it is asked anything
  assert.equal(ask(state, 'hover', NOW + 4 * MIN).why, 'asked recently');
  assert.equal(ask(state, 'hover', NOW + 5 * MIN).why, 'fresh enough');
  assert.deepEqual(ask(state, 'hover', NOW + 6 * MIN), { ask: true, why: 'hover' });
  // unprompted, as seldom as ever, and only with sessions running
  assert.equal(ask(state, 'timer', NOW + 19 * MIN).why, 'fresh enough');
  assert.equal(ask(state, 'timer', NOW + 21 * MIN).ask, true);
  assert.equal(ask(state, 'timer', NOW + 21 * MIN, { active: false }).ask, false);
  // a failure is waited out all the same
  usage.onAttempt(state, NOW + 21 * MIN);
  usage.onFailure(state, NOW + 21 * MIN);
  assert.equal(ask(state, 'hover', NOW + 30 * MIN).why, 'backing off');
  // its answer says the limit is no more: it goes, and the files are enough again
  usage.onAttempt(state, NOW + 40 * MIN);
  usage.onSuccess(state, NOW + 40 * MIN, usage.fromLimits(fromApp(), NOW + 40 * MIN));
  assert.equal('spark:weekly' in state.readings, false);
  working(state, NOW + 90 * MIN);
  assert.equal(ask(state, 'hover', NOW + 90 * MIN).why, 'fresh enough');
  assert.equal(ask(state, 'timer', NOW + 90 * MIN).why, 'fresh enough');
  // with no further limit held, Codex is not asked while its files say enough
  const plain = usage.createState();
  usage.onAttempt(plain, NOW);
  usage.onSuccess(plain, NOW, usage.fromLimits(fromApp(), NOW));
  working(plain, NOW + 30 * MIN);
  assert.equal(ask(plain, 'hover', NOW + 30 * MIN).why, 'fresh enough');
  assert.equal(ask(plain, 'timer', NOW + 30 * MIN).why, 'fresh enough');
});

test('after a failure Codex is left alone, longer each time', () => {
  const state = usage.createState();
  assert.equal(usage.onFailure(state, NOW), 10 * MIN);
  assert.equal(usage.decide(state, { now: NOW + 5 * MIN, reason: 'startup', signedIn: true }).why, 'backing off');
  assert.equal(usage.onFailure(state, NOW), 20 * MIN);
  for (let i = 0; i < 10; i++) usage.onFailure(state, NOW);
  assert.equal(state.retryAt, NOW + HOUR);
  usage.onSuccess(state, NOW, usage.fromLimits(null, NOW));
  assert.equal(state.fails, 0);
  // an account with no limits to report has answered all the same
  assert.equal(usage.decide(state, { now: NOW + MIN, reason: 'hover', signedIn: true }).ask, false);
});

test('a restart is no way round the five minutes between two questions to Codex', () => {
  const state = usage.createState();
  usage.onAttempt(state, NOW);
  const through = (now) => usage.restore(JSON.parse(JSON.stringify(usage.serialize(state))), now);
  const startup = (now) => ({ now, reason: 'startup', signedIn: true });
  // (the question was still out, or failed, when the widget quit)
  assert.deepEqual(usage.decide(through(NOW + MIN), startup(NOW + MIN)), { ask: false, why: 'asked recently' });
  assert.equal(usage.decide(through(NOW + 5 * MIN), startup(NOW + 5 * MIN)).ask, true);
  // a clock put back between the two runs does not lose the attempt
  const back = through(NOW - 30 * MIN);
  assert.equal(back.lastAttemptAt, NOW - 30 * MIN);
  assert.equal(usage.decide(back, startup(NOW - 30 * MIN)).ask, false);
  assert.equal(usage.decide(back, startup(NOW - 25 * MIN)).ask, true);
  // nor the wait a failure set
  usage.onFailure(state, NOW);
  assert.equal(usage.decide(through(NOW + 6 * MIN), startup(NOW + 6 * MIN)).why, 'backing off');
});

test('the books survive a restart, without what does not belong in them', () => {
  const state = usage.createState();
  usage.onAttempt(state, NOW);
  usage.onSuccess(state, NOW, usage.fromLimits(fromFile({ individual_limit: { limit: '50', used: '5', unit: 'usd' } }), NOW));
  const saved = JSON.parse(JSON.stringify(usage.serialize(state)));
  const back = usage.restore(saved, NOW + MIN);
  assert.deepEqual(usage.snapshot(back, NOW + MIN), usage.snapshot(state, NOW + MIN));
  assert.equal(back.lastOkAt, NOW);
  saved.readings['bad key!'] = { percent: 5, asOf: NOW };
  saved.readings.session.percent = 'x';
  saved.retryAt = NOW + 1000 * HOUR;
  const mended = usage.restore(saved, NOW + MIN);
  assert.deepEqual(Object.keys(mended.readings), ['weekly', 'spend']);
  assert.equal(mended.retryAt, NOW + MIN + HOUR);
  assert.deepEqual(usage.restore(null, NOW), usage.createState());
});

test('a clock put back leaves no time still to come', () => {
  const state = usage.createState();
  usage.onSuccess(state, NOW + 10 * HOUR, usage.fromLimits(fromFile(), NOW + 10 * HOUR));
  assert.equal(usage.settleClock(state, NOW), true);
  assert.equal(state.lastOkAt, 0);
  assert.equal(state.readings.session.asOf, NOW);
  assert.equal(usage.settleClock(state, NOW), false);
});

test('a plan is called what people call it', () => {
  assert.equal(usage.planName('plus'), 'Plus');
  assert.equal(usage.planName('prolite'), 'Pro Lite');
  assert.equal(usage.planName('self_serve_business_usage_based'), 'Self');
  assert.equal(usage.planName('edu_plus'), 'Edu');
  assert.equal(usage.planName('unknown'), null);
  assert.equal(usage.planName(null), null);
});

test('a further limit with two windows has each told apart where there is room to', () => {
  const two = { limitId: 'gpt-5.3-codex-spark', limitName: 'Spark', primary: { usedPercent: 31, windowDurationMins: 300, resetsAt: secs(NOW + 2 * HOUR) }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: secs(NOW + 50 * HOUR) } };
  const got = usage.fromLimits(fromApp({ spark: two }), NOW).readings.filter((r) => r.title);
  assert.deepEqual(got.map((r) => [r.label, r.title]), [['Spark', 'Spark 5h'], ['Spark', 'Spark Week']]);
  assert.equal(new Set(got.map((r) => r.key)).size, 2);
  // (the plan's own are known by their window, and need no more said)
  assert.ok(usage.fromLimits(fromFile(), NOW).readings.every((r) => r.title === undefined));
});

const month = (percent) => fromFile({ primary: { used_percent: percent, window_minutes: 43200, resets_at: secs(NOW + 700 * HOUR) }, secondary: null, plan_type: 'free' });
const spark = { limitId: 'gpt-5.3-codex-spark', limitName: 'Spark', primary: { usedPercent: 31, windowDurationMins: 300, resetsAt: secs(NOW + 2 * HOUR) }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: secs(NOW + 50 * HOUR) } };

test('the windows of a plan that is no more do not come back with an older file', () => {
  const state = usage.createState();
  usage.apply(state, usage.fromLimits(month(1), NOW));
  const old = usage.fromLimits(fromFile({ individual_limit: { limit: '50', used: '50', unit: 'usd' } }), NOW - HOUR);
  assert.equal(usage.apply(state, old), false);
  assert.deepEqual(Object.keys(state.readings), ['monthly']);
  assert.equal(state.plan, 'Free');
  // after a restart as well
  const back = usage.restore(JSON.parse(JSON.stringify(usage.serialize(state))), NOW + MIN);
  assert.equal(usage.apply(back, old), false);
  assert.deepEqual(Object.keys(back.readings), ['monthly']);
});

test('a further limit that a full answer no longer names is gone, and an older file does not bring it back', () => {
  const state = usage.createState();
  usage.onSuccess(state, NOW, usage.fromLimits(fromApp({ spark }), NOW));
  assert.equal(Object.keys(state.readings).length, 4);
  // a session file has one limit at a time, and says nothing of the others
  usage.apply(state, usage.fromLimits(fromFile(), NOW + MIN));
  assert.equal(Object.keys(state.readings).length, 4);
  assert.equal(usage.onSuccess(state, NOW + 2 * MIN, usage.fromLimits(fromApp(), NOW + 2 * MIN)), true);
  assert.deepEqual(Object.keys(state.readings), ['session', 'weekly']);
  const named = (at) => usage.fromLimits({ limit_id: 'gpt-5.3-codex-spark', limit_name: 'Spark', primary: { used_percent: 100, window_minutes: 300, resets_at: null }, secondary: null }, at);
  const back = usage.restore(JSON.parse(JSON.stringify(usage.serialize(state))), NOW + 3 * MIN);
  for (const books of [state, back]) assert.equal(usage.apply(books, named(NOW + MIN)), false);
  // a newer word of it is believed
  assert.equal(usage.apply(state, named(NOW + 4 * MIN)), true);
  assert.equal(state.readings['gpt-5.3-codex-spark:session'].percent, 100);
  // and an older answer, come late, takes nothing away
  usage.apply(state, usage.fromLimits(fromApp(), NOW + MIN));
  assert.equal(state.readings['gpt-5.3-codex-spark:session'].percent, 100);
});

test('the two windows of a further limit are still told apart after a restart', () => {
  const state = usage.createState();
  usage.onSuccess(state, NOW, usage.fromLimits(fromApp({ spark }), NOW));
  const saved = JSON.parse(JSON.stringify(usage.serialize(state)));
  assert.deepEqual(usage.snapshot(usage.restore(saved, NOW + MIN), NOW + MIN), usage.snapshot(state, NOW + MIN));
  saved.readings['gpt-5.3-codex-spark:session'].title = { not: 'a name' };
  assert.equal(usage.restore(saved, NOW + MIN).readings['gpt-5.3-codex-spark:session'].title, undefined);
});
