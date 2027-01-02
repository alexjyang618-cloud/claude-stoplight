const test = require('node:test');
const assert = require('node:assert/strict');
const usage = require('../lib/usage');

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 10, 24, 9, 0, 0);

const fresh = (now, extra) => {
  const s = usage.createState();
  usage.apply(s, [
    { key: 'session', label: '5h', percent: 10, resetsAt: null, asOf: now, source: 'statusline' },
    { key: 'weekly', label: 'Week', percent: 20, resetsAt: null, asOf: now, source: 'statusline' },
  ]);
  s.lastOkAt = now;
  return Object.assign(s, extra);
};

test('the status line payload gives the 5-hour and weekly figures', () => {
  const got = usage.fromStatusLine(
    { rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1738425600 }, seven_day: { used_percentage: 41.2, resets_at: 1738857600 } } },
    T0
  );
  assert.deepEqual(
    got.map((r) => [r.key, r.label, r.percent, r.resetsAt, r.asOf, r.source]),
    [
      ['session', '5h', 24, 1738425600000, T0, 'statusline'],
      ['weekly', 'Week', 41, 1738857600000, T0, 'statusline'],
    ]
  );
});

test('a status line payload may lack either window, or all of them', () => {
  assert.deepEqual(usage.fromStatusLine({}, T0), []);
  assert.deepEqual(usage.fromStatusLine({ rate_limits: null }, T0), []);
  assert.deepEqual(usage.fromStatusLine(null, T0), []);
  const only = usage.fromStatusLine({ rate_limits: { seven_day: { used_percentage: 150 } } }, T0);
  assert.equal(only.length, 1);
  assert.equal(only[0].key, 'weekly');
  assert.equal(only[0].percent, 100); // clamped
  assert.equal(only[0].resetsAt, null);
  // a window with no percentage is no reading at all
  assert.deepEqual(usage.fromStatusLine({ rate_limits: { five_hour: { resets_at: 1738425600 } } }, T0), []);
});

test('the endpoint answer gives all three, by limits[] or by the older fields', () => {
  const byLimits = usage.fromApi(
    {
      limits: [
        { kind: 'session', percent: 42, resets_at: '2026-11-24T11:10:00Z' },
        { kind: 'weekly_all', percent: 61, resets_at: '2026-11-26T13:00:00Z' },
        { kind: 'weekly_scoped', percent: 28, resets_at: '2026-11-27T11:00:00Z', scope: { model: { display_name: 'Fable' } } },
      ],
    },
    T0
  );
  assert.deepEqual(
    byLimits.map((r) => [r.key, r.label, r.percent]),
    [
      ['session', '5h', 42],
      ['weekly', 'Week', 61],
      ['model', 'Fable', 28],
    ]
  );
  assert.equal(byLimits[0].resetsAt, Date.parse('2026-11-24T11:10:00Z'));
  assert.equal(byLimits[0].source, 'api');

  const byFields = usage.fromApi({ five_hour: { utilization: 7, resets_at: '2026-11-24T11:10:00Z' }, seven_day: { utilization: 9 } }, T0);
  assert.deepEqual(
    byFields.map((r) => [r.key, r.percent]),
    [
      ['session', 7],
      ['weekly', 9],
    ]
  );
  assert.deepEqual(usage.fromApi({}, T0), []);
  assert.deepEqual(usage.fromApi(null, T0), []);
});

test('a figure that is missing is no figure, not an empty gauge', () => {
  assert.deepEqual(usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: null, resets_at: 1738425600 } } }, T0), []);
  assert.deepEqual(usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: '', resets_at: 1738425600 } } }, T0), []);
  assert.deepEqual(usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: false } } }, T0), []);
  assert.deepEqual(usage.fromApi({ five_hour: { utilization: null }, seven_day: { utilization: [] } }, T0), []);
  assert.deepEqual(usage.fromApi({ limits: [{ kind: 'session', percent: null }] }, T0), []);
  // nought is a figure, and so is a number written as text
  assert.equal(usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: 0 } } }, T0)[0].percent, 0);
  assert.equal(usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: '12.4' } } }, T0)[0].percent, 12);
});

test('a limit is full only when the service says all of it is used', () => {
  const said = (v) => usage.fromStatusLine({ rate_limits: { seven_day: { used_percentage: v } } }, T0)[0].percent;
  // (99.6% of a week still has some of it left: rounded to 100 it would read
  // as used up, and hold the five hours back on the panel)
  assert.deepEqual([99.4, 99.5, 99.6, 99.99, '99.7'].map(said), [99, 99, 99, 99, 99]);
  assert.deepEqual([100, 100.0, 104, '100'].map(said), [100, 100, 100, 100]);
  // everything else is rounded as it was
  assert.deepEqual([0, 0.4, 0.5, 41.2, 98.5].map(said), [0, 0, 1, 41, 99]);
  const [api] = usage.fromApi({ limits: [{ kind: 'weekly_all', percent: 99.6 }] }, T0);
  assert.equal(api.percent, 99);
});

test('an idle session\'s status line does not pass old figures off as new', () => {
  const HOUR = 60 * MIN;
  const window1 = (T0 + 2 * HOUR) / 1000; // reset times, in the seconds Claude Code sends
  const window2 = (T0 + 7 * HOUR) / 1000;
  const say = (percent, resets) => usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: percent, resets_at: resets } } }, 0);
  const s = usage.createState();
  const bar = (now) => usage.snapshot(s, now).bars[0];

  // a session in a turn: its figures are the latest there are
  assert.equal(usage.applyStatusLine(s, say(40, window1), { now: T0, fresh: true, activeAt: T0 }), true);
  assert.deepEqual([bar(T0).percent, bar(T0).asOf], [40, T0]);

  // another session, idle for an hour, has its status line re-run: it still
  // carries what it was told an hour ago, which is less than is known now
  const later = T0 + 10 * MIN;
  assert.equal(usage.applyStatusLine(s, say(25, window1), { now: later, fresh: false, activeAt: T0 - 60 * MIN }), false);
  assert.deepEqual([bar(later).percent, bar(later).asOf], [40, T0]);
  // nor does it make the figure younger by repeating it
  assert.equal(usage.applyStatusLine(s, say(40, window1), { now: later, fresh: false, activeAt: T0 - 60 * MIN }), false);
  assert.equal(bar(later).asOf, T0);

  // an idle session that knows more (further into the same window) is believed,
  // as of when it was last active, not as of now
  assert.equal(usage.applyStatusLine(s, say(55, window1), { now: later, fresh: false, activeAt: T0 + 4 * MIN }), true);
  assert.deepEqual([bar(later).percent, bar(later).asOf], [55, T0 + 4 * MIN]);
  // and so is one that has seen a later window
  assert.equal(usage.applyStatusLine(s, say(3, window2), { now: later, fresh: false, activeAt: T0 + 6 * MIN }), true);
  assert.deepEqual([bar(later).percent, bar(later).resetsAt, bar(later).asOf], [3, window2 * 1000, T0 + 6 * MIN]);
  // but never one from the window before
  assert.equal(usage.applyStatusLine(s, say(99, window1), { now: later, fresh: false, activeAt: T0 + 8 * MIN }), false);
  assert.equal(bar(later).percent, 3);

  // with nothing known at all, an idle session's figures are better than none
  const empty = usage.createState();
  assert.equal(usage.applyStatusLine(empty, say(25, window1), { now: later, fresh: false, activeAt: T0 - 60 * MIN }), true);
  assert.deepEqual([usage.snapshot(empty, later).bars[0].percent, usage.snapshot(empty, later).bars[0].asOf], [25, T0 - 60 * MIN]);

  // a fresh one always wins, even downwards (a new window with no reset time yet)
  assert.equal(usage.applyStatusLine(s, say(1, undefined), { now: later, fresh: true, activeAt: later }), true);
  assert.deepEqual([bar(later).percent, bar(later).asOf], [1, later]);
  assert.equal(usage.applyStatusLine(s, [], { now: later, fresh: true, activeAt: later }), false);
});

test('a session just heard from does not put back the window before the one that is held', () => {
  const HOUR = 60 * MIN;
  const ended = T0 - 30 * MIN;
  const open = T0 + 4.5 * HOUR;
  const say = (percent, resets) => usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: percent, resets_at: resets / 1000 } } }, 0);
  const s = usage.createState();
  const bar = (now) => usage.snapshot(s, now).bars[0];
  // the endpoint has said how the new window stands
  usage.onSuccess(s, T0, [{ key: 'session', label: '5h', percent: 23, resetsAt: open, asOf: T0, source: 'api' }]);
  // An older session starts a turn, and its status line runs again before it
  // has a reply: it says what it was last told, of the window that has ended.
  // That window is over, whoever says so and for however long.
  for (const now of [T0 + MIN, T0 + 30 * MIN]) {
    assert.equal(usage.applyStatusLine(s, say(88, ended), { now, fresh: true, activeAt: now }), false);
    assert.deepEqual([bar(now).percent, bar(now).resetsAt, bar(now).asOf], [23, open, T0]);
  }
  // nor is it taken from a session that has sat idle
  assert.equal(usage.applyStatusLine(s, say(88, ended), { now: T0 + 31 * MIN, fresh: false, activeAt: T0 - HOUR }), false);
  // One that ends sooner and is still open is another matter: it may be the
  // same window with its end brought forward, and a session just heard from
  // is believed about it at once, as it always was.
  const sooner = open - HOUR;
  const now = T0 + 40 * MIN;
  assert.equal(usage.applyStatusLine(s, say(30, sooner), { now, fresh: true, activeAt: now }), true);
  assert.deepEqual([bar(now).percent, bar(now).resetsAt], [30, sooner]);
  // (with the window held over as well, a session just heard from is believed as before)
  const late = sooner + MIN;
  assert.equal(usage.applyStatusLine(s, say(5, sooner - 5 * HOUR), { now: late, fresh: true, activeAt: late }), true);
});

test('reset times five minutes apart are one window, and a millisecond more are two', () => {
  const HOUR = 60 * MIN;
  const ends = T0 + 2 * HOUR;
  const idle = { now: T0 + 10 * MIN, fresh: false, activeAt: T0 + 5 * MIN };
  const held = () => {
    const s = usage.createState();
    usage.applyStatusLine(s, [{ key: 'session', label: '5h', percent: 40, resetsAt: ends, asOf: T0, source: 'statusline' }], { now: T0, fresh: true, activeAt: T0 });
    return s;
  };
  const said = (percent, apart) => usage.applyStatusLine(held(), [{ key: 'session', label: '5h', percent, resetsAt: ends + apart, asOf: 0, source: 'statusline' }], idle);
  assert.equal(usage.SAME_WINDOW_MS, 5 * MIN);
  // the same window: an idle session is believed where it says more, and not where it says less
  assert.equal(said(55, usage.SAME_WINDOW_MS), true);
  assert.equal(said(30, usage.SAME_WINDOW_MS), false);
  assert.equal(said(30, -usage.SAME_WINDOW_MS), false);
  // another window: the later one is taken though it says less, and the earlier never
  assert.equal(said(30, usage.SAME_WINDOW_MS + 1), true);
  assert.equal(said(55, -usage.SAME_WINDOW_MS - 1), false);
});

test('the snapshot lists the figures outer gauge first and drops ancient ones', () => {
  const s = usage.createState();
  usage.apply(s, usage.fromApi({ limits: [{ kind: 'weekly_scoped', percent: 5, scope: { model: { display_name: 'Opus' } } }] }, T0));
  usage.apply(s, usage.fromStatusLine({ rate_limits: { seven_day: { used_percentage: 3 }, five_hour: { used_percentage: 1 } } }, T0 + MIN));
  assert.deepEqual(
    usage.snapshot(s, T0 + 2 * MIN).bars.map((b) => [b.key, b.label, b.asOf]),
    [
      ['session', '5h', T0 + MIN],
      ['weekly', 'Week', T0 + MIN],
      ['model', 'Opus', T0],
    ]
  );
  assert.deepEqual(usage.snapshot(s, T0 + usage.KEEP_MS + 2 * MIN).bars, []);
});

test('credentials: the token, and whether it has run out', () => {
  assert.deepEqual(usage.credentials(null, T0), { token: null, expiresAt: null, expired: false });
  assert.deepEqual(usage.credentials({ claudeAiOauth: {} }, T0), { token: null, expiresAt: null, expired: false });
  // milliseconds, as Claude Code writes it
  assert.equal(usage.credentials({ claudeAiOauth: { accessToken: 't', expiresAt: T0 + 60 * MIN } }, T0).expired, false);
  assert.equal(usage.credentials({ claudeAiOauth: { accessToken: 't', expiresAt: T0 - 1 } }, T0).expired, true);
  // about to: not worth a request that would be refused on arrival
  assert.equal(usage.credentials({ claudeAiOauth: { accessToken: 't', expiresAt: T0 + 30 * 1000 } }, T0).expired, true);
  // seconds are understood too
  assert.equal(usage.credentials({ claudeAiOauth: { accessToken: 't', expiresAt: (T0 - 5000) / 1000 } }, T0).expired, true);
  // an expiry that is missing or zero says nothing, so the token is tried
  assert.equal(usage.credentials({ claudeAiOauth: { accessToken: 't', expiresAt: 0 } }, T0).expired, false);
  assert.equal(usage.credentials({ claudeAiOauth: { accessToken: 't' } }, T0).expired, false);
});

test('the endpoint is not asked without a sign-in, or with an expired one', () => {
  const s = usage.createState();
  assert.equal(usage.decide(s, { now: T0, reason: 'startup', token: null }).fetch, false);
  assert.equal(usage.decide(s, { now: T0, reason: 'startup', token: 't', expired: true }).fetch, false);
  assert.equal(usage.decide(s, { now: T0, reason: 'hover', token: 't', expired: true }).fetch, false);
  assert.equal(usage.decide(s, { now: T0, reason: 'startup', token: 't', expired: false }).fetch, true);
});

test('it is asked at most once in five minutes, however often the tray is opened', () => {
  const s = usage.createState();
  const ctx = (now, reason) => ({ now, reason, token: 't', expired: false, active: true });
  assert.equal(usage.decide(s, ctx(T0, 'hover')).fetch, true);
  usage.onAttempt(s, T0);
  usage.onFailure(s, T0, {}); // a dropped connection: no wait beyond the spacing
  assert.equal(usage.decide(s, ctx(T0 + 3 * MIN, 'hover')).fetch, false);
  assert.equal(usage.decide(s, ctx(T0 + 3 * MIN, 'stop')).fetch, false);
  assert.equal(usage.decide(s, ctx(T0 + 3 * MIN, 'timer')).fetch, false);
  assert.equal(usage.decide(s, ctx(T0 + 5 * MIN + 1, 'hover')).fetch, true);
});

test('with fresh figures from the status line, only the endpoint-only figure prompts a request', () => {
  const s = fresh(T0);
  const ctx = (now, reason, active = true) => ({ now, reason, token: 't', expired: false, active });
  assert.equal(usage.decide(s, ctx(T0 + MIN, 'startup')).fetch, false);
  assert.equal(usage.decide(s, ctx(T0 + 6 * MIN, 'stop')).fetch, false);
  // the status line keeps the live figures fresh...
  usage.apply(s, usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: 11 }, seven_day: { used_percentage: 21 } } }, T0 + 16 * MIN));
  // ...so it is the endpoint's own age that brings the next request
  assert.equal(usage.decide(s, ctx(T0 + 16 * MIN, 'stop')).fetch, true);
  assert.equal(usage.decide(s, ctx(T0 + 16 * MIN, 'hover')).fetch, true);
  assert.equal(usage.decide(s, ctx(T0 + 16 * MIN, 'timer')).fetch, false); // unprompted: not before twenty
  assert.equal(usage.decide(s, ctx(T0 + 21 * MIN, 'timer')).fetch, true);
  assert.equal(usage.decide(s, ctx(T0 + 21 * MIN, 'timer', false)).fetch, false); // and never with nothing running
});

test('a refusal is waited out: ten minutes, doubling, an hour at most, and never less than asked', () => {
  const s = usage.createState();
  let now = T0;
  const waits = [];
  for (let i = 0; i < 6; i += 1) {
    usage.onAttempt(s, now);
    waits.push(usage.onFailure(s, now, { status: 429 }) / MIN);
    assert.equal(usage.decide(s, { now: s.retryAt - 1, reason: 'hover', token: 't', expired: false }).fetch, false);
    now = s.retryAt;
  }
  assert.deepEqual(waits, [10, 20, 40, 60, 60, 60]);

  const t = usage.createState();
  assert.equal(usage.onFailure(t, T0, { status: 429, retryAfter: 95 * MIN }), 95 * MIN);
  assert.equal(usage.onFailure(usage.createState(), T0, { status: 429, retryAfter: 3 * MIN }), 10 * MIN);
  assert.equal(usage.onFailure(usage.createState(), T0, { status: 401 }), usage.AUTH_RETRY_MS);
  assert.equal(usage.onFailure(usage.createState(), T0, { status: 403 }), usage.AUTH_RETRY_MS);
  assert.equal(usage.onFailure(usage.createState(), T0, {}), usage.NETWORK_RETRY_MS);
});

test('a sign-in that was refused is tried again at once when it is another', () => {
  const s = usage.createState();
  usage.decide(s, { now: T0, reason: 'startup', token: 'old', expired: false });
  usage.onAttempt(s, T0);
  usage.onFailure(s, T0, { status: 401 });
  assert.equal(usage.decide(s, { now: T0 + 6 * MIN, reason: 'hover', token: 'old', expired: false }).fetch, false);
  assert.equal(usage.decide(s, { now: T0 + 6 * MIN, reason: 'hover', token: 'new', expired: false }).fetch, true);
  assert.equal(s.fails, 0);
});

test('a renewed sign-in ends no wait but one for the sign-in itself', () => {
  const HOUR = 60 * MIN;
  const hover = (now, token) => ({ now, reason: 'hover', token, expired: false, active: true });
  // told to wait twelve hours: Claude Code renews its token an hour later, and the wait stands
  const s = usage.createState();
  usage.decide(s, hover(T0, 'old'));
  usage.onAttempt(s, T0);
  usage.onFailure(s, T0, { status: 429, retryAfter: 12 * HOUR });
  assert.deepEqual(usage.decide(s, hover(T0 + HOUR, 'new')), { fetch: false, why: 'backing off' });
  assert.equal(s.retryAt, T0 + 12 * HOUR);
  assert.equal(s.fails, 1);
  assert.equal(usage.decide(s, hover(T0 + 12 * HOUR, 'new')).fetch, true);
  // so does one of our own after a server's fault, and the spacing after a dropped connection
  for (const failure of [{ status: 500 }, { status: 429 }, {}]) {
    const t = usage.createState();
    usage.decide(t, hover(T0, 'old'));
    usage.onAttempt(t, T0);
    const wait = usage.onFailure(t, T0, failure);
    assert.equal(usage.decide(t, hover(T0 + wait - 1, 'new')).fetch, false);
  }
  // which of the two it was survives a restart
  const through = (st, now) => usage.restore(JSON.parse(JSON.stringify(usage.serialize(st))), now);
  const refused = usage.createState();
  usage.decide(refused, hover(T0, 'old'));
  usage.onAttempt(refused, T0);
  usage.onFailure(refused, T0, { status: 403 });
  assert.equal(usage.decide(through(refused, T0 + 6 * MIN), hover(T0 + 6 * MIN, 'new')).fetch, true);
  assert.equal(usage.decide(through(s, T0 + 2 * HOUR), hover(T0 + 2 * HOUR, 'newer')).fetch, false);
  // and an answer leaves nothing of a refusal behind
  usage.onFailure(refused, T0 + 6 * MIN, { status: 401 });
  usage.onSuccess(refused, T0 + 40 * MIN, []);
  assert.equal(refused.refused, 0);
});

test('success clears the backoff and records the figures', () => {
  const s = usage.createState();
  usage.onFailure(s, T0, { status: 429 });
  usage.onSuccess(s, T0 + 11 * MIN, usage.fromApi({ five_hour: { utilization: 50 } }, T0 + 11 * MIN));
  assert.equal(s.fails, 0);
  assert.equal(s.retryAt, 0);
  assert.equal(s.lastOkAt, T0 + 11 * MIN);
  assert.equal(usage.snapshot(s, T0 + 12 * MIN).bars[0].percent, 50);
});

test('Retry-After: seconds or a date, capped', () => {
  assert.equal(usage.retryAfterMs('471', T0), 471000);
  assert.equal(usage.retryAfterMs('0', T0), 0);
  assert.equal(usage.retryAfterMs(null, T0), 0);
  assert.equal(usage.retryAfterMs(new Date(T0 + 90 * 1000).toUTCString(), T0), 90000);
  assert.equal(usage.retryAfterMs('999999', T0), 24 * 60 * MIN);
  assert.equal(usage.retryAfterMs('soon', T0), 0);
});

test('the books survive a restart, and a restart is no way round a wait', () => {
  const s = fresh(T0);
  usage.onAttempt(s, T0 + MIN);
  usage.onFailure(s, T0 + MIN, { status: 429 });
  const back = usage.restore(JSON.parse(JSON.stringify(usage.serialize(s))), T0 + 2 * MIN);
  assert.deepEqual(usage.snapshot(back, T0 + 2 * MIN), usage.snapshot(s, T0 + 2 * MIN));
  assert.equal(back.retryAt, s.retryAt);
  // hours on, with every figure old enough to want, the wait still stands...
  const later = { now: s.retryAt - MIN, reason: 'startup', token: 't', expired: false };
  back.readings = {};
  back.lastOkAt = 0;
  assert.deepEqual(usage.decide(back, later), { fetch: false, why: 'backing off' });
  // ...after another restart too, and for a renewed sign-in as for the same
  // one: "asked too often" is said of the account
  const again = usage.restore(JSON.parse(JSON.stringify(usage.serialize(back))), later.now);
  assert.equal(usage.decide(again, later).fetch, false);
  assert.equal(usage.decide(again, Object.assign({}, later, { token: 'another' })).fetch, false);
  // the token itself is never written down
  assert.ok(!JSON.stringify(usage.serialize(again)).includes('another'));
  // nonsense on disk is ignored, and a wait is never longer than one we could set
  assert.deepEqual(usage.restore('nope', T0).readings, {});
  assert.deepEqual(usage.restore({ readings: { session: { percent: 'x', asOf: T0 } } }, T0).readings, {});
  assert.equal(usage.restore({ retryAt: T0 + 99 * 60 * MIN }, T0).retryAt, T0 + 24 * 60 * MIN);
  // figures from before any window they could describe are not restored
  assert.deepEqual(usage.restore({ readings: { session: { percent: 5, asOf: T0 - usage.KEEP_MS - MIN } } }, T0).readings, {});
});

test('an expired sign-in is worth renewing exactly when a request would have gone out', () => {
  const ctx = (now, reason, extra) => Object.assign({ now, reason, token: 't', expired: true, active: true }, extra);
  // nothing known: a look at the tray, a turn ending, or starting up all want figures
  for (const reason of ['startup', 'hover', 'stop', 'timer']) {
    assert.deepEqual(usage.decide(usage.createState(), ctx(T0, reason)), { fetch: false, why: 'token expired', renew: true });
  }
  // the timer alone never does, with nothing running
  assert.deepEqual(usage.decide(usage.createState(), ctx(T0, 'timer', { active: false })), { fetch: false, why: 'token expired' });
  // figures that are fresh enough are no reason to
  assert.deepEqual(usage.decide(fresh(T0), ctx(T0 + MIN, 'hover')), { fetch: false, why: 'token expired' });
  // nor is there any point while the endpoint has asked to be left alone
  const refused = usage.createState();
  usage.decide(refused, { now: T0, reason: 'startup', token: 't', expired: false });
  usage.onAttempt(refused, T0);
  usage.onFailure(refused, T0, { status: 429 });
  assert.equal(usage.decide(refused, ctx(T0 + 6 * MIN, 'hover')).renew, undefined);
  assert.equal(usage.decide(refused, ctx(refused.retryAt, 'hover')).renew, true);
  // and with no sign-in at all there is nothing to renew
  assert.deepEqual(usage.decide(usage.createState(), { now: T0, reason: 'hover', token: null, expired: false }), { fetch: false, why: 'not signed in' });
});

test('Claude Code is run to renew its sign-in rarely, and less often while that does not help', () => {
  const s = usage.createState();
  const ask = (now) => usage.decide(s, { now, reason: 'hover', token: 't', expired: true, active: true }).renew === true;
  assert.equal(ask(T0), true);
  usage.onRenewStart(s, T0);
  assert.equal(ask(T0 + MIN), false); // one is under way, or just was
  // it left the token expired: half an hour, doubling, six hours at most
  const waits = [];
  let now = T0 + 2000;
  for (let i = 0; i < 6; i += 1) {
    waits.push(usage.onRenewResult(s, now, false) / MIN);
    assert.equal(ask(s.renewAt - 1), false);
    assert.equal(ask(s.renewAt), true);
    now = s.renewAt;
  }
  assert.deepEqual(waits, [30, 60, 120, 240, 360, 360]);
  // one that works starts the count again
  assert.equal(usage.onRenewResult(s, now, true), usage.RENEW_SPACING_MS);
  assert.equal(s.renewFails, 0);
  assert.equal(usage.onRenewResult(s, now + usage.RENEW_SPACING_MS, false), usage.RENEW_BACKOFF_MS);

  // a restart is no way round the wait, and neither is a token that has
  // changed and is still expired: a renewal is what changes it
  const back = usage.restore(JSON.parse(JSON.stringify(usage.serialize(s))), now + usage.RENEW_SPACING_MS + MIN);
  assert.equal(back.renewAt, s.renewAt);
  assert.equal(back.renewFails, 1);
  usage.decide(back, { now: now + 20 * MIN, reason: 'hover', token: 't', expired: true });
  assert.equal(usage.decide(back, { now: now + 20 * MIN, reason: 'hover', token: 't', expired: true }).renew, undefined);
  assert.equal(usage.decide(back, { now: now + 20 * MIN, reason: 'hover', token: 'another', expired: true }).renew, undefined);
  assert.equal(usage.decide(back, { now: back.renewAt, reason: 'hover', token: 'another', expired: true }).renew, true);
  // a wait on disk is never longer than one we could have set
  assert.equal(usage.restore({ renewAt: T0 + 99 * 60 * MIN }, T0).renewAt, T0 + usage.RENEW_BACKOFF_MAX_MS);
});

test('the figures Claude Code saved are read from its config file, dated to when it was given them', () => {
  const at = T0 - 3 * MIN;
  const config = {
    oauthAccount: { accountUuid: 'acct-1' },
    cachedUsageUtilization: {
      fetchedAtMs: at,
      accountUuid: 'acct-1',
      utilization: {
        five_hour: { utilization: 12, resets_at: '2026-11-24T11:10:00Z' },
        seven_day: { utilization: 34, resets_at: '2026-11-26T13:00:00Z' },
        limits: [
          { kind: 'session', group: 'session', percent: 12, resets_at: '2026-11-24T11:10:00Z' },
          { kind: 'weekly_all', group: 'weekly', percent: 34, resets_at: '2026-11-26T13:00:00Z' },
          { kind: 'weekly_scoped', group: 'weekly', percent: 5, resets_at: '2026-11-27T11:00:00Z', scope: { model: { display_name: 'Fable' } } },
        ],
      },
    },
  };
  const saved = usage.fromCache(config, T0);
  assert.equal(saved.at, at);
  assert.deepEqual(
    saved.readings.map((r) => [r.key, r.label, r.percent, r.asOf, r.source]),
    [
      ['session', '5h', 12, at, 'api'],
      ['weekly', 'Week', 34, at, 'api'],
      ['model', 'Fable', 5, at, 'api'],
    ]
  );

  // nothing there, nothing usable, or not this account's
  assert.equal(usage.fromCache(null, T0), null);
  assert.equal(usage.fromCache({}, T0), null);
  assert.equal(usage.fromCache({ cachedUsageUtilization: { fetchedAtMs: at, utilization: {} } }, T0), null);
  assert.equal(usage.fromCache({ cachedUsageUtilization: { fetchedAtMs: 'soon', utilization: config.cachedUsageUtilization.utilization } }, T0), null);
  assert.equal(usage.fromCache(Object.assign({}, config, { oauthAccount: { accountUuid: 'acct-2' } }), T0), null);
  // too old to describe any window, or from a clock ahead of ours
  assert.equal(usage.fromCache(config, at + usage.KEEP_MS + MIN), null);
  assert.equal(usage.fromCache(config, at - 5 * MIN), null);
  // an account is not always on record on either side: then it is taken
  const bare = { cachedUsageUtilization: { fetchedAtMs: at, utilization: { five_hour: { utilization: 9 } } } };
  assert.equal(usage.fromCache(bare, T0).readings[0].percent, 9);
});

test('saved figures fill in what is older, and stand for an answer from the endpoint', () => {
  const at = T0 + 10 * MIN;
  const saved = usage.fromCache(
    { cachedUsageUtilization: { fetchedAtMs: at, utilization: { limits: [
      { kind: 'session', percent: 50 },
      { kind: 'weekly_all', percent: 60 },
      { kind: 'weekly_scoped', percent: 70, scope: { model: { display_name: 'Fable' } } },
    ] } } },
    at + MIN
  );
  // with nothing held, all three show, and the endpoint is not asked for them again
  const empty = usage.createState();
  assert.equal(usage.applyCached(empty, saved), true);
  assert.deepEqual(usage.snapshot(empty, at + MIN).bars.map((b) => [b.key, b.percent, b.asOf]), [['session', 50, at], ['weekly', 60, at], ['model', 70, at]]);
  assert.equal(empty.lastOkAt, at);
  assert.equal(usage.decide(empty, { now: at + MIN, reason: 'hover', token: 't', expired: false }).fetch, false);
  assert.equal(usage.decide(empty, { now: at + MIN, reason: 'hover', token: 't', expired: true }).renew, undefined);
  // the same again changes nothing
  assert.equal(usage.applyCached(empty, saved), false);

  // a status line that has spoken since keeps its figures; the endpoint-only one is still taken
  const s = fresh(at + 30 * 1000);
  s.lastOkAt = T0;
  assert.equal(usage.applyCached(s, saved), true);
  assert.deepEqual(usage.snapshot(s, at + MIN).bars.map((b) => [b.key, b.percent]), [['session', 10], ['weekly', 20], ['model', 70]]);
  // older than everything held: left alone
  const newer = fresh(at + MIN);
  usage.onSuccess(newer, at + MIN, usage.fromApi({ limits: [{ kind: 'weekly_scoped', percent: 71, scope: { model: { display_name: 'Fable' } } }] }, at + MIN));
  assert.equal(usage.applyCached(newer, saved), false);
  assert.equal(usage.applyCached(newer, null), false);
});

test('an account with a spend limit: the status line says how much of it is spent', () => {
  const got = usage.fromStatusLine(
    { rate_limits: { spend_limit: { used_percentage: 62.8, resets_at: 1740787200, used_usd: 314.123, limit_usd: 500, period: 'monthly' } } },
    T0
  );
  assert.deepEqual(got.map((r) => [r.key, r.label, r.percent, r.usedUsd, r.limitUsd]), [['spend', 'Spend', 63, 314.12, 500]]);
  const s = usage.createState();
  usage.applyStatusLine(s, got, { now: T0, fresh: true, activeAt: T0 });
  assert.deepEqual(usage.snapshot(s, T0).bars, [{ key: 'spend', label: 'Spend', percent: 63, resetsAt: 1740787200000, asOf: T0, usedUsd: 314.12, limitUsd: 500 }]);
  // and it is kept through a restart
  const back = usage.restore(JSON.parse(JSON.stringify(usage.serialize(s))), T0 + MIN);
  assert.deepEqual(usage.snapshot(back, T0 + MIN).bars[0].usedUsd, 314.12);
  // the others carry no such figures
  assert.equal('usedUsd' in usage.snapshot(fresh(T0), T0).bars[0], false);
});

test('a model limit the endpoint no longer reports is let go of', () => {
  const s = fresh(T0);
  usage.onSuccess(s, T0, [{ key: 'model', label: 'Fable', percent: 91, resetsAt: T0 + 60 * MIN, asOf: T0, source: 'api' }]);
  assert.equal(usage.snapshot(s, T0).bars.length, 3);
  usage.onSuccess(s, T0 + 20 * MIN, [{ key: 'session', label: '5h', percent: 12, resetsAt: null, asOf: T0 + 20 * MIN, source: 'api' }]);
  assert.deepEqual(usage.snapshot(s, T0 + 20 * MIN).bars.map((b) => b.key), ['session', 'weekly']);
  // the same from the answer Claude Code saved, when that is the newer
  const t = fresh(T0);
  usage.onSuccess(t, T0, [{ key: 'model', label: 'Fable', percent: 91, resetsAt: null, asOf: T0, source: 'api' }]);
  usage.applyCached(t, { at: T0 - MIN, readings: [] });
  assert.equal(Boolean(t.readings.model), true);
  usage.applyCached(t, { at: T0 + MIN, readings: [{ key: 'weekly', label: 'Week', percent: 30, resetsAt: null, asOf: T0 + MIN, source: 'api' }] });
  assert.equal(Boolean(t.readings.model), false);
});

test('an account with no weekly window is not asked after it at every turn of the timer', () => {
  const s = usage.createState();
  usage.onSuccess(s, T0, [{ key: 'session', label: '5h', percent: 10, resetsAt: null, asOf: T0, source: 'api' }]);
  usage.onAttempt(s, T0);
  const ask = (at) => usage.decide(s, { now: at, reason: 'timer', token: 'tok', expired: false, active: true });
  assert.equal(ask(T0 + 10 * MIN).fetch, false);
  assert.equal(ask(T0 + usage.TIMER_AGE_MS + MIN).fetch, true);
  // with nothing ever answered, the first request still goes out
  assert.equal(usage.decide(usage.createState(), { now: T0, reason: 'startup', token: 'tok', expired: false, active: false }).fetch, true);
});

test('times from a clock that has since been put back hold nothing up', () => {
  const ahead = T0 + 8 * 60 * MIN;
  const s = fresh(ahead, { lastAttemptAt: ahead, retryAt: ahead + 100 * 60 * MIN, renewAt: ahead + 100 * 60 * MIN });
  assert.equal(usage.decide(s, { now: T0, reason: 'hover', token: 'tok', expired: false, active: true }).fetch, false);
  assert.equal(usage.settleClock(s, T0), true);
  // (the last request counts as just made: a clock is no way round the time between two)
  assert.equal(s.lastAttemptAt, T0);
  assert.equal(s.lastOkAt, 0);
  assert.equal(s.readings.session.asOf, T0);
  assert.ok(s.retryAt <= T0 + 24 * 60 * MIN);
  assert.ok(s.renewAt <= T0 + 6 * 60 * MIN);
  // a wait that long is still a wait; with it over, the request goes out
  s.retryAt = 0;
  const hover = (now) => usage.decide(s, { now, reason: 'hover', token: 'tok', expired: false, active: true });
  assert.deepEqual(hover(T0 + 4 * MIN), { fetch: false, why: 'asked recently' });
  assert.equal(hover(T0 + 5 * MIN).fetch, true);
  // nothing to do when the clock is as it was
  assert.equal(usage.settleClock(fresh(T0), T0 + MIN), false);
});

test('a restart is no way round the five minutes between two requests', () => {
  const through = (s, now) => usage.restore(JSON.parse(JSON.stringify(usage.serialize(s))), now);
  const startup = (now) => ({ now, reason: 'startup', token: 't', expired: false });
  // after a dropped connection, with no figures to show for it
  const failed = usage.createState();
  usage.onAttempt(failed, T0);
  usage.onFailure(failed, T0, {});
  assert.equal(usage.decide(through(failed, T0 + 3 * MIN), startup(T0 + 3 * MIN)).fetch, false);
  assert.equal(usage.decide(through(failed, T0 + 5 * MIN), startup(T0 + 5 * MIN)).fetch, true);
  // with a request that was still out when the widget quit
  const out = usage.createState();
  usage.onAttempt(out, T0);
  assert.deepEqual(usage.decide(through(out, T0 + MIN), startup(T0 + MIN)), { fetch: false, why: 'asked recently' });
  // nor is an expired sign-in renewed for it inside those five minutes
  assert.equal(usage.decide(through(out, T0 + MIN), Object.assign(startup(T0 + MIN), { expired: true })).renew, undefined);
  // a clock put back between the two runs does not lose the attempt: it counts
  // as just made, which holds things up five minutes and no longer
  const back = through(out, T0 - 30 * MIN);
  assert.equal(back.lastAttemptAt, T0 - 30 * MIN);
  assert.equal(usage.decide(back, startup(T0 - 30 * MIN)).fetch, false);
  assert.equal(usage.decide(back, startup(T0 - 25 * MIN)).fetch, true);
});

test('a dropped connection costs only the usual spacing', () => {
  assert.equal(usage.onFailure(usage.createState(), T0, {}), usage.MIN_SPACING_MS);
});

test('a longer wait the service asks for is kept to, up to a day, and through a restart', () => {
  const DAY = 24 * 60 * MIN;
  assert.equal(usage.retryAfterMs(String(5 * 60 * 60), T0), 5 * 60 * MIN);
  assert.equal(usage.retryAfterMs('999999', T0), DAY);
  const s = usage.createState();
  usage.onFailure(s, T0, { status: 429, retryAfter: usage.retryAfterMs(String(5 * 60 * 60), T0) });
  const back = usage.restore(JSON.parse(JSON.stringify(usage.serialize(s))), T0 + MIN);
  assert.equal(back.retryAt, T0 + 5 * 60 * MIN);
  assert.equal(usage.settleClock(back, T0 + 2 * MIN), false);
  assert.equal(usage.restore({ retryAt: T0 + 99 * DAY }, T0).retryAt, T0 + DAY);
});

test('a spend limit is a month\'s, and is kept as long', () => {
  const DAY = 24 * 60 * MIN;
  const s = usage.createState();
  const got = usage.fromStatusLine({ rate_limits: { spend_limit: { used_percentage: 100, resets_at: (T0 + 20 * DAY) / 1000 }, seven_day: { used_percentage: 40 } } }, T0);
  usage.applyStatusLine(s, got, { now: T0, fresh: true, activeAt: T0 });
  const later = T0 + 19 * DAY;
  assert.deepEqual(usage.snapshot(s, later).bars.map((b) => [b.key, b.percent]), [['spend', 100]]);
  const back = usage.restore(JSON.parse(JSON.stringify(usage.serialize(s))), later);
  assert.deepEqual(Object.keys(back.readings), ['spend']);
  // but not for ever
  assert.deepEqual(usage.snapshot(s, T0 + usage.SPEND_KEEP_MS + MIN).bars, []);
  assert.deepEqual(usage.restore(JSON.parse(JSON.stringify(usage.serialize(s))), T0 + usage.SPEND_KEEP_MS + MIN).readings, {});
});

test('a figure that has really gone down is believed once sessions at work have said nothing higher for a while', () => {
  const HOUR = 60 * MIN;
  const resets = (T0 + 2 * 24 * HOUR) / 1000;
  const say = (percent) => usage.fromStatusLine({ rate_limits: { seven_day: { used_percentage: percent, resets_at: resets } } }, 0);
  const s = usage.createState();
  const heard = (now) => ({ now, fresh: true, activeAt: now });
  const idle = (now) => ({ now, fresh: false, activeAt: T0 });
  usage.applyStatusLine(s, say(96), heard(T0));
  // a larger plan is taken: every reply says 20 from now on
  assert.equal(usage.applyStatusLine(s, say(20), heard(T0 + MIN)), false);
  assert.equal(usage.applyStatusLine(s, say(20), heard(T0 + 5 * MIN)), false);
  // (a session that has sat idle goes on sending what it was told before: it settles nothing)
  assert.equal(usage.applyStatusLine(s, say(96), idle(T0 + 6 * MIN)), false);
  assert.equal(s.readings.weekly.percent, 96);
  assert.equal(usage.applyStatusLine(s, say(21), heard(T0 + MIN + usage.LOWER_STANDS_MS)), true);
  assert.deepEqual([s.readings.weekly.percent, s.readings.weekly.asOf], [21, T0 + MIN + usage.LOWER_STANDS_MS]);
  // but one session's old figure does not stand while another at work says more
  const t = usage.createState();
  usage.applyStatusLine(t, say(96), heard(T0));
  usage.applyStatusLine(t, say(65), heard(T0 + MIN));
  usage.applyStatusLine(t, say(97), heard(T0 + 6 * MIN));
  assert.equal(usage.applyStatusLine(t, say(65), heard(T0 + MIN + usage.LOWER_STANDS_MS)), false);
  assert.equal(t.readings.weekly.percent, 97);
});

test('within one window a status line does not take a figure back down, however lately its session was heard from', () => {
  const HOUR = 60 * MIN;
  const resets = (T0 + 2 * HOUR) / 1000;
  const say = (percent, at = resets) => usage.fromStatusLine({ rate_limits: { five_hour: { used_percentage: percent, resets_at: at } } }, 0);
  const s = usage.createState();
  const bar = () => usage.snapshot(s, T0 + 3 * MIN).bars[0];
  const heard = (now) => ({ now, fresh: true, activeAt: now });
  usage.applyStatusLine(s, say(65), heard(T0));
  usage.applyStatusLine(s, say(95), heard(T0 + MIN));
  // the first session's status line runs again, with what it was told before
  assert.equal(usage.applyStatusLine(s, say(65, resets + 60), heard(T0 + 2 * MIN)), false);
  assert.deepEqual([bar().percent, bar().asOf], [95, T0 + MIN]);
  // the same figure again is as new as the session that says it
  assert.equal(usage.applyStatusLine(s, say(95), heard(T0 + 2 * MIN)), true);
  assert.equal(bar().asOf, T0 + 2 * MIN);
  // a spend limit that has been raised reads lower with no less spent, and is
  // believed; one with less spent is older
  const spend = (percent, used) => usage.fromStatusLine({ rate_limits: { spend_limit: { used_percentage: percent, used_usd: used, resets_at: resets } } }, 0);
  const t = usage.createState();
  usage.applyStatusLine(t, spend(100, 500), heard(T0));
  assert.equal(usage.applyStatusLine(t, spend(50, 500), heard(T0 + MIN)), true);
  assert.equal(usage.applyStatusLine(t, spend(40, 400), heard(T0 + 2 * MIN)), false);
  assert.equal(t.readings.spend.percent, 50);
  // another window (a reset, or another account's) starts where it starts
  assert.equal(usage.applyStatusLine(s, say(4, resets + 3 * 60 * 60), heard(T0 + 3 * MIN)), true);
  assert.equal(bar().percent, 4);
  // and the service's own answer has the last word either way
  usage.onSuccess(s, T0 + 3 * MIN, usage.fromApi({ five_hour: { utilization: 2, resets_at: new Date((resets + 3 * 60 * 60) * 1000).toISOString() } }, T0 + 3 * MIN));
  assert.equal(bar().percent, 2);
});

test('an older saved answer does not bring back a model limit a newer one dropped', () => {
  const model = { kind: 'weekly_scoped', percent: 100, scope: { model: { display_name: 'Fable' } } };
  const s = fresh(T0);
  usage.onSuccess(s, T0 + 10 * MIN, usage.fromApi({ five_hour: { utilization: 5 } }, T0 + 10 * MIN));
  const older = usage.fromCache({ cachedUsageUtilization: { fetchedAtMs: T0 + MIN, utilization: { limits: [model] } } }, T0 + 11 * MIN);
  usage.applyCached(s, older);
  assert.equal(s.readings.model, undefined);
  // one saved since that answer is believed
  const newer = usage.fromCache({ cachedUsageUtilization: { fetchedAtMs: T0 + 12 * MIN, utilization: { limits: [model] } } }, T0 + 13 * MIN);
  assert.equal(usage.applyCached(s, newer), true);
  assert.equal(s.readings.model.percent, 100);
});
