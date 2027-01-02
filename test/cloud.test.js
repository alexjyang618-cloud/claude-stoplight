const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../lib/cloud');
const C = require('../lib/cloud-claude');
const sessionLib = require('../lib/sessions');
const alerts = require('../lib/alerts');

// Every row here is made up, in the shape the service gives them.
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2027, 0, 4, 18, 0, 0);
const iso = (t) => new Date(t).toISOString();
const TOKEN = 'tok-one';

const rowOf = (more) => Object.assign({ id: 'cse_a', title: 'Fix the flaky test', state: 'working', at: NOW - MIN, url: 'https://claude.ai/code/cse_a' }, more);
const answered = (rows, at = NOW) => {
  const s = K.createState();
  K.decide(s, { now: at, reason: 'startup', token: TOKEN, expired: false });
  K.onAttempt(s, at);
  K.onSuccess(s, at, rows);
  return s;
};
const ask = (s, now, reason, more) => K.decide(s, Object.assign({ now, reason, token: TOKEN, expired: false }, more));

// ------------------------------------------------------------ when to ask

test('nobody signed in is never asked for, and a first start asks at once', () => {
  const s = K.createState();
  assert.deepEqual(K.decide(s, { now: NOW, reason: 'startup', token: null, expired: false }), { fetch: false, why: 'not signed in' });
  assert.deepEqual(ask(s, NOW, 'startup'), { fetch: true, why: 'startup' });
});

test('the list is never asked for twice within a minute, whatever asks', () => {
  const s = K.createState();
  ask(s, NOW, 'startup');
  K.onAttempt(s, NOW);
  K.onFailure(s, NOW, {});
  // (the wait after a dropped connection is longer than the minute, so take it away to see the floor alone)
  s.retryAt = 0;
  for (const reason of ['startup', 'wake', 'open', 'timer']) assert.equal(ask(s, NOW + 59 * 1000, reason).why, 'asked recently', reason);
  assert.equal(ask(s, NOW + 61 * 1000, 'startup').fetch, true);
});

test('a restart is no way round the time between two requests, or a wait', () => {
  const s = answered([rowOf()]);
  const again = K.restore(JSON.parse(JSON.stringify(K.serialize(s))), NOW + 30 * 1000);
  assert.equal(ask(again, NOW + 30 * 1000, 'startup').fetch, false);
  assert.equal(ask(again, NOW + 4 * MIN, 'startup').why, 'fresh enough');
  assert.equal(ask(again, NOW + 6 * MIN, 'startup').fetch, true);
  K.onAttempt(s, NOW + HOUR);
  K.onFailure(s, NOW + HOUR, { status: 429 });
  const refused = K.restore(JSON.parse(JSON.stringify(K.serialize(s))), NOW + HOUR + 5 * MIN);
  assert.equal(ask(refused, NOW + HOUR + 5 * MIN, 'startup').why, 'backing off');
});

test('how often it is asked follows what the last answer held', () => {
  assert.equal(K.pace(answered([rowOf()]), NOW), K.WORKING_MS);
  assert.equal(K.pace(answered([rowOf({ state: 'waiting' })]), NOW), K.WAITING_MS);
  assert.equal(K.pace(answered([rowOf({ state: 'finished' })]), NOW), K.WAITING_MS);
  assert.equal(K.pace(answered([]), NOW), K.IDLE_MS);
  // one that finished long ago is as good as none
  assert.equal(K.pace(answered([rowOf({ state: 'finished', at: NOW - 13 * HOUR })]), NOW), K.IDLE_MS);
  // but one still working is followed however long it has been at it
  assert.equal(K.pace(answered([rowOf({ at: NOW - 13 * HOUR })]), NOW), K.WORKING_MS);
});

test('the timer asks when the pace says, the panel when the answer is two minutes old', () => {
  const working = answered([rowOf()]);
  assert.equal(ask(working, NOW + 2 * MIN, 'timer').why, 'fresh enough');
  assert.equal(ask(working, NOW + 3 * MIN, 'timer').fetch, true);
  const none = answered([]);
  assert.equal(ask(none, NOW + 29 * MIN, 'timer').fetch, false);
  assert.equal(ask(none, NOW + 30 * MIN, 'timer').fetch, true);
  assert.equal(ask(none, NOW + 90 * 1000, 'open').why, 'fresh enough');
  assert.equal(ask(none, NOW + 2 * MIN + 1000, 'open').fetch, true);
  assert.equal(K.nextLook(none, NOW), NOW + 30 * MIN);
  assert.equal(K.nextLook(working, NOW), NOW + 3 * MIN);
});

test('after the user has gone to one, it is looked at as often as one at work, for a while', () => {
  const s = answered([rowOf({ state: 'waiting' })]);
  K.onVisit(s, NOW + MIN);
  assert.equal(K.pace(s, NOW + 2 * MIN), K.WORKING_MS);
  assert.equal(ask(s, NOW + 3 * MIN, 'timer').fetch, true);
  assert.equal(K.pace(s, NOW + 12 * MIN), K.WAITING_MS);
});

test('a refusal is waited out: as long as it asks, or a doubling wait of our own', () => {
  const s = answered([rowOf()]);
  const fail = (at, failure) => {
    K.onAttempt(s, at);
    return K.onFailure(s, at, failure);
  };
  assert.equal(fail(NOW, { status: 429 }), K.BACKOFF_MS);
  assert.equal(ask(s, NOW + 9 * MIN, 'open').why, 'backing off');
  assert.equal(fail(NOW + 10 * MIN, { status: 429 }), 2 * K.BACKOFF_MS);
  assert.equal(fail(NOW + 40 * MIN, { status: 429, retryAfter: 3 * HOUR }), 3 * HOUR);
  for (let i = 0; i < 10; i += 1) fail(NOW, { status: 429 });
  assert.equal(s.retryAt - NOW, K.BACKOFF_MAX_MS);
  assert.equal(K.retryAfterMs('120', NOW), 2 * MIN);
  assert.equal(K.retryAfterMs(new Date(NOW + 90 * 1000).toUTCString(), NOW), 90 * 1000);
  // (taken at its word for up to a day)
  assert.equal(K.retryAfterMs('86400', NOW), 24 * HOUR);
  assert.equal(K.retryAfterMs('999999', NOW), 24 * HOUR);
  assert.equal(K.retryAfterMs('soon', NOW), 0);
});

test('after being told it asks too often, it asks half as often for a day', () => {
  const s = answered([rowOf()]);
  K.onAttempt(s, NOW);
  K.onFailure(s, NOW, { status: 429 });
  K.onSuccess(s, NOW + 20 * MIN, [rowOf()]);
  assert.equal(K.pace(s, NOW + 20 * MIN), 2 * K.WORKING_MS);
  s.lastAttemptAt = NOW + 20 * MIN;
  assert.equal(ask(s, NOW + 21 * MIN + 30 * 1000, 'open').why, 'asked recently');
  K.onSuccess(s, NOW + 25 * HOUR, [rowOf({ at: NOW + 25 * HOUR })]);
  assert.equal(K.pace(s, NOW + 25 * HOUR), K.WORKING_MS);
});

test('an answer that has grown old no longer says what is working', () => {
  const s = answered([rowOf(), rowOf({ id: 'cse_b', state: 'waiting' })]);
  assert.deepEqual(K.rowsNow(s, NOW + 59 * MIN).map((r) => r.state), ['working', 'waiting']);
  assert.deepEqual(K.rowsNow(s, NOW + 61 * MIN).map((r) => r.state), ['idle', 'waiting']);
  // and what nothing has happened in for half a day is not shown at all
  assert.deepEqual(K.rowsNow(s, NOW + 13 * HOUR), []);
});

test('each kind of refusal has its own wait, and a new sign-in is tried at once', () => {
  const wait = (failure) => {
    const s = answered([]);
    K.onAttempt(s, NOW);
    return K.onFailure(s, NOW, failure);
  };
  assert.equal(wait({ status: 401 }), K.AUTH_RETRY_MS);
  assert.equal(wait({ status: 403 }), K.FORBIDDEN_MS);
  assert.equal(wait({ status: 404 }), K.MISSING_MS);
  assert.equal(wait({ status: 500 }), K.NETWORK_RETRY_MS);
  assert.equal(wait({}), K.NETWORK_RETRY_MS);
  const s = answered([]);
  K.onAttempt(s, NOW);
  K.onFailure(s, NOW, { status: 401 });
  assert.equal(ask(s, NOW + 10 * MIN, 'open').why, 'backing off');
  assert.equal(K.decide(s, { now: NOW + 10 * MIN, reason: 'open', token: 'tok-two', expired: false }).fetch, true);
});

test('a renewed sign-in ends no wait but one for the sign-in itself', () => {
  // told it asks too often, with five hours named: the account is meant, and
  // Claude Code renews its token every few hours
  for (const status of [429, 404, 500]) {
    const s = answered([rowOf()]);
    K.onAttempt(s, NOW);
    K.onFailure(s, NOW, { status, retryAfter: 5 * HOUR });
    const saved = K.restore(JSON.parse(JSON.stringify(K.serialize(s))), NOW + 20 * MIN);
    for (const books of [s, saved]) {
      assert.equal(K.decide(books, { now: NOW + 20 * MIN, reason: 'open', token: 'tok-two', expired: false }).why, 'backing off', String(status));
      assert.ok(books.retryAt >= NOW + 5 * HOUR, String(status));
    }
  }
  const forbidden = answered([]);
  K.onAttempt(forbidden, NOW);
  K.onFailure(forbidden, NOW, { status: 403 });
  assert.equal(K.decide(forbidden, { now: NOW + 20 * MIN, reason: 'open', token: 'tok-two', expired: false }).fetch, true);
});

test('signed in as another, the rows held are the other\'s and go, and nothing is asked the sooner for it', () => {
  const s = answered([rowOf({ state: 'waiting' })]);
  // (with none on record there is no telling whose they are: they stay)
  assert.equal(K.claim(s, 'account-a'), false);
  assert.equal(s.rows.length, 1);
  assert.match(s.ownerTag, /^[0-9a-f]{12}$/);
  assert.equal(JSON.stringify(K.serialize(s)).includes('account-a'), false);
  // the same account, and a sign-in that does not say whose it is, change nothing
  for (const who of ['account-a', ' account-a ', null, undefined, '', 7]) assert.equal(K.claim(s, who), false);
  assert.equal(s.rows.length, 1);
  const due = K.nextLook(s, NOW + MIN);
  assert.equal(K.claim(s, 'account-b'), true);
  assert.deepEqual(s.rows, []);
  // when it was last answered stands, so it is asked no sooner than with none listed
  assert.equal(s.lastOkAt, NOW);
  assert.ok(K.nextLook(s, NOW + MIN) >= due);
  assert.equal(ask(s, NOW + MIN + 1000, 'timer').fetch, false);
  // and whose they are survives a restart
  const back = K.restore(JSON.parse(JSON.stringify(K.serialize(s))), NOW + MIN);
  assert.equal(K.claim(back, 'account-b'), false);
  assert.equal(K.restore({ ownerTag: 'not a tag' }, NOW).ownerTag, null);
});

test('books that are there and cannot be read are no way round a wait', () => {
  const s = K.restore(K.unread(NOW), NOW);
  assert.equal(ask(s, NOW + 2 * MIN, 'startup').why, 'backing off');
  assert.equal(ask(s, NOW + K.BACKOFF_MS + 1000, 'startup').fetch, true);
});

test('an expired sign-in is not sent, and is worth renewing only for a session that is live', () => {
  const none = answered([rowOf({ state: 'finished' })]);
  assert.deepEqual(ask(none, NOW + HOUR, 'timer', { expired: true }), { fetch: false, why: 'token expired' });
  const live = answered([rowOf()]);
  assert.deepEqual(ask(live, NOW + HOUR, 'timer', { expired: true }), { fetch: false, why: 'token expired', renew: true });
  assert.deepEqual(ask(live, NOW + MIN, 'timer', { expired: true }), { fetch: false, why: 'token expired' });
});

test('a clock put back holds nothing up, and what is saved comes back as it was', () => {
  const s = answered([rowOf(), rowOf({ id: 'cse_b', state: 'waiting', since: NOW - 5 * MIN })]);
  K.onAttempt(s, NOW);
  K.onFailure(s, NOW, { status: 404 });
  assert.equal(K.settleClock(s, NOW - 3 * HOUR), true);
  assert.equal(s.lastOkAt, 0);
  assert.equal(s.retryAt, NOW - 3 * HOUR + K.MISSING_MS);
  // the last request is taken to have just gone, so the minute between two still stands
  assert.equal(s.lastAttemptAt, NOW - 3 * HOUR);
  assert.equal(K.restore({ lastAttemptAt: NOW + HOUR }, NOW).lastAttemptAt, NOW);
  assert.equal(ask(K.restore({ lastAttemptAt: NOW + HOUR, tokenTag: K.tagOf(TOKEN) }, NOW), NOW + 30 * 1000, 'startup').why, 'asked recently');
  const back = K.restore(JSON.parse(JSON.stringify(K.serialize(answered([rowOf(), rowOf({ id: 'cse_b' })])))), NOW + MIN);
  assert.deepEqual(back.rows.map((r) => r.id), ['cse_a', 'cse_b']);
  assert.equal(K.restore({ rows: [null, { id: 7 }, { id: 'x' }], retryAt: 'soon', lastOkAt: NOW + HOUR }, NOW).rows.length, 0);
  assert.equal(K.restore(null, NOW).lastOkAt, 0);
  assert.equal(K.restore({ rows: 'none', lastOkAt: NOW + HOUR }, NOW).lastOkAt, 0);
});

test('a row is kept only with an id and a time, and nothing but a web page is opened for it', () => {
  assert.equal(K.row({ title: 'no id', at: NOW }, NOW), null);
  assert.equal(K.row({ id: 'a' }, NOW), null);
  assert.equal(K.row({ id: 'a', at: NOW, url: 'file:///C:/x' }, NOW).url, null);
  assert.equal(K.row({ id: 'a', at: NOW, url: 'https://claude.ai/code/a' }, NOW).url, 'https://claude.ai/code/a');
  assert.equal(K.row({ id: 'a', at: NOW + HOUR, state: 'odd' }, NOW).at, NOW);
  assert.equal(K.row({ id: 'a', at: NOW, state: 'odd' }, NOW).state, 'idle');
  assert.equal(K.row({ id: 'a', at: iso(NOW - MIN), title: 'x'.repeat(200) }, NOW).title.length, 60);
  const many = answered(Array.from({ length: 150 }, (_, i) => rowOf({ id: `cse_${i}` })));
  assert.equal(many.rows.length, K.ROWS_MAX);
  assert.equal(answered([rowOf(), rowOf()]).rows.length, 1);
});

// ------------------------------------------------------------- as sessions

const took = (known, more, opts) => K.take(known, K.row(rowOf(more), (opts && opts.now) || NOW), Object.assign({ provider: 'claude', now: NOW, news: true }, opts));

test('a cloud session at work is working, by its title, with a page to open', () => {
  const { session: s, changed } = took(null, { subject: 'Running the tests', repo: 'me/app', branch: 'fix', model: 'claude-opus-5-6' });
  assert.equal(changed, true);
  assert.equal(s.state, 'working');
  assert.equal(s.provider, 'claude');
  assert.equal(s.name, 'Fix the flaky test');
  assert.equal(s.nameSource, 'cloud');
  assert.equal(s.subject, 'Running the tests');
  assert.deepEqual(s.cloud, { state: 'working', at: NOW - MIN, url: 'https://claude.ai/code/cse_a', repo: 'me/app', branch: 'fix' });
  assert.equal(s.context.model, 'claude-opus-5-6');
  assert.equal(sessionLib.lamp([s]), 'working');
  assert.equal(took(s, { subject: 'Running the tests', repo: 'me/app', branch: 'fix', model: 'claude-opus-5-6' }).changed, false);
});

test('one seen to finish is marked as new, and a long turn is marked by the lamp', () => {
  const { session: s } = took(null, {}, { now: NOW - 10 * MIN });
  s.turnStart = NOW - 10 * MIN;
  const r = took(s, { state: 'finished', at: NOW - MIN, said: 'All green.' });
  assert.equal(r.react, 'done');
  assert.equal(s.state, 'ready');
  assert.equal(s.unreadAt, NOW);
  assert.equal(s.since, NOW - MIN);
  assert.equal(s.turnMs, 9 * MIN);
  assert.equal(s.said, 'All green.');
  assert.equal(sessionLib.view('x', s, 'x').unread, true);
  // looked at here, it stays looked at however often the service lists it
  s.unreadAt = null;
  assert.equal(took(s, { state: 'finished', at: NOW - MIN, said: 'All green.', unread: true }).changed, false);
  assert.equal(s.unreadAt, null);
});

test('one that failed is stopped, and the lamp flinches', () => {
  const { session: s } = took(null, {});
  const r = took(s, { state: 'failed', at: NOW, failure: 'stopped' });
  assert.equal(r.react, 'flinch');
  assert.equal(s.failure, 'stopped');
  assert.equal(sessionLib.lamp([s]), 'failed');
});

test('how things stand at a start is not news: nothing is new, and nobody is notified', () => {
  const finished = took(null, { state: 'finished', at: NOW - 3 * HOUR, unread: false }, { news: false }).session;
  assert.equal(finished.unreadAt, null);
  assert.equal(finished.since, NOW - 3 * HOUR);
  // (what the service says has not been looked at is marked, at the time it ended)
  assert.equal(took(null, { state: 'finished', at: NOW - 3 * HOUR, unread: true }, { news: false }).session.unreadAt, NOW - 3 * HOUR);
  const waiting = took(null, { state: 'waiting', at: NOW - 2 * HOUR, since: NOW - 2 * HOUR, subject: 'Which branch?' }, { news: false }).session;
  assert.equal(waiting.state, 'permission');
  assert.equal(waiting.since, NOW - 2 * HOUR);
  const config = { notify: true, notifyAfterSec: 30, notifyDone: true };
  const wanted = (s) => alerts.wanted([['cloud:claude:cse_a', s]], { names: new Map(), config, up: new Map(), now: NOW }).list;
  assert.equal(wanted(waiting).length, 0);
  // the same wait, read again a moment later, is still not news
  assert.equal(wanted(took(waiting, { state: 'waiting', at: NOW - 2 * HOUR, since: NOW - 2 * HOUR, subject: 'Which branch?' }).session).length, 0);
});

// A session as the widget has it, from the row its books give for it now.
const met = (books, known, now, news) => K.take(known, K.rowsNow(books, now).find((r) => r.id === 'cse_a'), { provider: 'claude', now, news }).session;
const flagged = (more) => rowOf(Object.assign({ state: 'finished', at: NOW - HOUR, unread: true, said: 'All green.' }, more));

test('a finished turn looked at here stays looked at, whatever its service goes on saying of it, and through a restart', () => {
  const books = answered([flagged()]);
  // as it stands at a start: not looked at, its service says
  const s = met(books, null, NOW, false);
  assert.equal(s.unreadAt, NOW - HOUR);
  // looked at on the widget
  assert.equal(K.see(books, 'cse_a'), true);
  s.unreadAt = null;
  // (once is enough to write down)
  assert.equal(K.see(books, 'cse_a'), false);
  // the next answer says the same of it, and is kept as it was given; what the widget goes by is that it was looked at
  K.onSuccess(books, NOW + 10 * MIN, [flagged()]);
  assert.equal(books.rows[0].unread, true);
  assert.equal(K.rowsNow(books, NOW + 10 * MIN)[0].unread, false);
  assert.equal(met(books, s, NOW + 10 * MIN, true).unreadAt, null);
  // started again, the books come back from the disk and the session is met as if for the first time
  const back = K.restore(JSON.parse(JSON.stringify(K.serialize(books))), NOW + 20 * MIN);
  const again = met(back, null, NOW + 20 * MIN, false);
  assert.equal(again.state, 'ready');
  assert.equal(again.unreadAt, null);
  assert.equal(sessionLib.view('x', again, 'x').unread, false);
  // and so it is after the first answer of that start, which is no news either
  K.onSuccess(back, NOW + 21 * MIN, [flagged()]);
  assert.equal(met(back, again, NOW + 21 * MIN, false).unreadAt, null);
});

test('one that stopped and was looked at here is not red again after a restart', () => {
  const books = answered([flagged({ state: 'failed', failure: 'stopped' })]);
  assert.equal(sessionLib.lamp([met(books, null, NOW, false)]), 'failed');
  K.see(books, 'cse_a');
  const again = met(K.restore(JSON.parse(JSON.stringify(K.serialize(books))), NOW + MIN), null, NOW + MIN, false);
  assert.equal(again.failure, 'stopped');
  assert.equal(sessionLib.lamp([again]), 'ready');
});

test('a session looked at here is new again once it has finished something since', () => {
  // seen to end, between two answers close together: it is news
  const books = answered([flagged()]);
  const s = met(books, null, NOW, false);
  K.see(books, 'cse_a');
  s.unreadAt = null;
  K.onSuccess(books, NOW + 10 * MIN, [flagged({ at: NOW + 8 * MIN })]);
  assert.equal(met(books, s, NOW + 10 * MIN, true).unreadAt, NOW + 10 * MIN);
  // found to have ended while nobody was asking (a start, or hours without an answer): as its service says it stands
  const late = answered([flagged()]);
  const known = met(late, null, NOW, false);
  K.see(late, 'cse_a');
  known.unreadAt = null;
  K.onSuccess(late, NOW + 5 * HOUR, [flagged({ at: NOW + 4 * HOUR })]);
  assert.equal(met(late, known, NOW + 5 * HOUR, false).unreadAt, NOW + 4 * HOUR);
  // and met for the first time with that later turn, after a restart, the same
  const back = K.restore(JSON.parse(JSON.stringify(K.serialize(late))), NOW + 5 * HOUR);
  assert.equal(met(back, null, NOW + 5 * HOUR, false).unreadAt, NOW + 4 * HOUR);
  // looked at in its turn, that one stays looked at too
  K.see(back, 'cse_a');
  assert.equal(met(back, null, NOW + 5 * HOUR, false).unreadAt, null);
});

test('a turn looked at here is written down as that turn, and what the session has finished since is still new', () => {
  // The turn of an hour ago was on the widget and was looked at; before that
  // is heard, an answer has the session at a later turn, which nobody has seen.
  const books = answered([flagged()]);
  K.onSuccess(books, NOW + 10 * MIN, [flagged({ at: NOW + 8 * MIN, state: 'failed', failure: 'stopped' })]);
  assert.equal(K.see(books, 'cse_a', NOW - HOUR), true);
  assert.deepEqual(K.serialize(books).seen, [['cse_a', NOW - HOUR]]);
  assert.equal(K.rowsNow(books, NOW + 10 * MIN)[0].unread, true);
  // and through a restart: it is still to be looked at
  const back = K.restore(JSON.parse(JSON.stringify(K.serialize(books))), NOW + 20 * MIN);
  assert.equal(met(back, null, NOW + 20 * MIN, false).unreadAt, NOW + 8 * MIN);
  // looked at in its turn, it is written down; and never a later turn than the row shows
  assert.equal(K.see(books, 'cse_a', NOW + 8 * MIN), true);
  assert.equal(K.rowsNow(books, NOW + 10 * MIN)[0].unread, false);
  assert.equal(K.see(books, 'cse_a', NOW + 9 * HOUR), false);
  assert.deepEqual(K.serialize(books).seen, [['cse_a', NOW + 8 * MIN]]);
  // (an earlier turn than one written down already is nothing new, and a time that is none is the row's own)
  assert.equal(K.see(books, 'cse_a', NOW - HOUR), false);
  const plain = answered([flagged()]);
  for (const at of [undefined, null, NaN, 'x', 0]) assert.equal(K.see(answered([flagged()]), 'cse_a', at), true, String(at));
  K.see(plain, 'cse_a', NaN);
  assert.deepEqual(K.serialize(plain).seen, [['cse_a', NOW - HOUR]]);
});

test('nothing is remembered of a session its service no longer lists, or of another account\'s', () => {
  const kept = (books) => K.serialize(books).seen;
  const books = answered([flagged(), flagged({ id: 'cse_b' })]);
  K.see(books, 'cse_a');
  K.see(books, 'cse_b');
  assert.deepEqual(kept(books), [['cse_a', NOW - HOUR], ['cse_b', NOW - HOUR]]);
  // one that is not listed was never on the widget to be looked at
  assert.equal(K.see(books, 'cse_c'), false);
  assert.equal(K.see(books, '__proto__'), false);
  K.onSuccess(books, NOW + 10 * MIN, [flagged({ id: 'cse_b' })]);
  assert.deepEqual(kept(books), [['cse_b', NOW - HOUR]]);
  // (listed again, it is as its service says: what was known of it went with it)
  K.onSuccess(books, NOW + 20 * MIN, [flagged(), flagged({ id: 'cse_b' })]);
  assert.equal(K.rowsNow(books, NOW + 20 * MIN).find((r) => r.id === 'cse_a').unread, true);
  assert.equal(K.rowsNow(books, NOW + 20 * MIN).find((r) => r.id === 'cse_b').unread, false);
  // signed in as another, the rows go, and so does what was looked at among them
  K.claim(books, 'org-one');
  K.see(books, 'cse_a');
  assert.equal(K.claim(books, 'org-two'), true);
  assert.deepEqual(kept(books), []);
  // what is read back is only what could have been written: a time, of a row that is held
  const saved = Object.assign(K.serialize(answered([flagged()])), { seen: [['cse_a', NOW - HOUR], ['cse_gone', NOW], ['cse_a'], 'cse_a', null, [7, 7]] });
  assert.deepEqual(kept(K.restore(JSON.parse(JSON.stringify(saved)), NOW)), [['cse_a', NOW - HOUR]]);
  assert.deepEqual(kept(K.restore(Object.assign({}, saved, { seen: { cse_a: NOW } }), NOW)), []);
  assert.deepEqual(kept(K.restore({ seen: [['cse_a', NOW]] }, NOW)), []);
});

test('one seen to start waiting is the user\'s to answer, and they are told', () => {
  const { session: s } = took(null, {}, { now: NOW - 5 * MIN });
  took(s, { state: 'waiting', at: NOW - MIN, since: NOW - MIN, subject: 'Which branch?' });
  assert.equal(s.state, 'permission');
  assert.equal(s.since, NOW - MIN);
  assert.deepEqual(sessionLib.view('x', s, 'x').wait.subject, 'Which branch?');
  assert.equal(sessionLib.lamp([s]), 'permission');
  const list = alerts.wanted([['cloud:claude:cse_a', s]], { names: new Map([['cloud:claude:cse_a', 'Fix the flaky test']]), config: { notify: true, notifyAfterSec: 30, notifyDone: true }, up: new Map(), now: NOW }).list;
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Fix the flaky test has a question');
  // answered on the web: at work again, and nothing is waited for
  took(s, { state: 'working', at: NOW });
  assert.equal(s.state, 'working');
  assert.equal(s.wait, null);
});

test('one that waits for leave to do something needs permission, and says so', () => {
  const { session: s } = took(null, {}, { now: NOW - 5 * MIN });
  took(s, { state: 'waiting', at: NOW - MIN, since: NOW - MIN, wants: 'permission' });
  assert.equal(sessionLib.view('x', s, 'x').wait.kind, 'permission');
  const [toast] = alerts.wanted([['c', s]], { names: new Map([['c', 'Tidy the build']]), config: { notify: true, notifyAfterSec: 30, notifyDone: true }, up: new Map(), now: NOW }).list;
  assert.equal(toast.title, 'Tidy the build needs you');
  assert.equal(toast.body, 'Claude is waiting for your permission.');
});

test('one wait is one wait, however often it is listed and whatever else happens in it', () => {
  const stats = require('../lib/stats');
  const day = stats.createState();
  const { session: s } = took(null, {}, { now: NOW - 10 * MIN });
  // where the service says when it asked
  took(s, { state: 'waiting', at: NOW - 5 * MIN, since: NOW - 5 * MIN, subject: 'Which branch?' }, { now: NOW - 4 * MIN });
  const wait = s.wait;
  for (const [at, subject] of [[NOW - 3 * MIN, 'Which branch?'], [NOW - 2 * MIN, 'Which branch, then?']]) {
    const before = stats.mark(s);
    took(s, { state: 'waiting', at, since: NOW - 5 * MIN, subject }, { now: at + 1000 });
    stats.note(day, before, s, at + 1000);
    assert.equal(s.wait, wait);
    assert.equal(s.since, NOW - 5 * MIN);
  }
  assert.equal(s.wait.subject, 'Which branch, then?');
  assert.equal(stats.summary(day, NOW).today.waits, 0);
  // where it does not (Codex's), it has waited since it was first seen to
  const { session: t } = took(null, {}, { now: NOW - 10 * MIN });
  took(t, { state: 'waiting', at: NOW - 5 * MIN, wants: 'permission' }, { now: NOW - 4 * MIN });
  took(t, { state: 'waiting', at: NOW - MIN, wants: 'permission' });
  assert.equal(t.since, NOW - 5 * MIN);
  // a wait that was there at the start is not announced for something else happening in it
  const old = took(null, { state: 'waiting', at: NOW - 3 * HOUR }, { news: false }).session;
  took(old, { state: 'waiting', at: NOW - MIN });
  assert.equal(old.since, NOW - 3 * HOUR);
  assert.equal(alerts.wanted([['c', old]], { names: new Map(), config: { notify: true, notifyAfterSec: 30, notifyDone: true }, up: new Map(), now: NOW }).list.length, 0);
});

test('a turn that began and ended between two looks is new, with no length claimed for it', () => {
  const { session: s } = took(null, { state: 'finished', at: NOW - HOUR }, { news: false });
  const r = took(s, { state: 'finished', at: NOW - MIN, said: 'Done again.' });
  assert.equal(r.react, null);
  assert.equal(s.unreadAt, NOW);
  assert.equal(s.turnMs, null);
});

test('one whose outcome the service does not say is ready, and claims nothing', () => {
  const { session: s } = took(null, { state: 'idle', at: NOW - HOUR }, { news: false });
  assert.equal(s.state, 'ready');
  assert.equal(s.unreadAt, null);
  assert.equal(s.since, NOW - HOUR);
});

test('a session taken off the widget comes back only for work begun or a question asked since', () => {
  const at = NOW - HOUR;
  const row = (more) => K.row(rowOf(more), NOW);
  // one hidden when it had finished is back when it is at work, or asks something
  const done = took(null, { state: 'finished', at: at - MIN }).session;
  assert.equal(K.wakes(row({ state: 'working', at: NOW }), done), true);
  assert.equal(K.wakes(row({ state: 'waiting', at: NOW }), done), true);
  assert.equal(K.wakes(row({ state: 'finished', at: NOW }), done), false);
  // one hidden while it worked is not back for going on working, but is when it asks something
  const hidden = took(null, { state: 'working', at: at - MIN }).session;
  assert.equal(K.wakes(row({ state: 'working', at: NOW }), hidden), false);
  assert.equal(K.wakes(row({ state: 'waiting', at: NOW, since: NOW }), hidden), true);
  // nor one hidden while it waited, for waiting still; a new question brings it back
  const asking = took(null, { state: 'waiting', at: at - MIN, since: at - MIN }).session;
  assert.equal(K.wakes(row({ state: 'waiting', at: at - MIN, since: at - MIN }), asking), false);
  assert.equal(K.wakes(row({ state: 'waiting', at: NOW }), asking), false);
  assert.equal(K.wakes(row({ state: 'waiting', at: NOW, since: NOW }), asking), true);
  assert.equal(K.wakes(row({ state: 'working', at: NOW }), asking), true);
  // with nothing kept of it (the widget has started since) there is nothing to tell a beginning by
  assert.equal(K.wakes(row({ state: 'working', at: NOW }), null), false);
  assert.equal(K.isCloud(K.idOf('claude', 'cse_a')), true);
  assert.equal(K.isCloud('0b1f6e52-aaaa-bbbb-cccc-000000000000'), false);
});

test('a hidden session still at work is not back after a start for the hour its service could not be asked in', () => {
  // hidden while it worked; the computer is shut down for the night, and the
  // copy kept of the session out of sight is gone with it
  const saved = K.serialize(answered([rowOf({ state: 'working', at: NOW - 10 * HOUR })], NOW - 9 * HOUR));
  const books = K.restore(saved, NOW);
  const [old] = K.rowsNow(books, NOW);
  assert.equal(old.stale, true);
  // what is shown at the start is not how it stands, and nothing is made of it
  assert.equal(K.hidden(old, undefined), 'pass');
  // (made a copy of, it would be back for going on with what it never left off)
  assert.equal(K.wakes(K.row(rowOf({ state: 'working', at: NOW }), NOW), K.take(null, old, { provider: 'claude', now: NOW, news: false }).session), true);
  // the service answers: it is at work, as it was, and that is the copy
  const [r] = K.onSuccess(books, NOW + MIN, [rowOf({ state: 'working', at: NOW })]);
  assert.equal(K.hidden(r, undefined), 'keep');
  const kept = K.take(null, r, { provider: 'claude', now: NOW + MIN, news: false }).session;
  assert.equal(K.hidden(K.row(rowOf({ state: 'working', at: NOW + 3 * MIN }), NOW + 4 * MIN), kept), 'keep');
  // nor is a copy there already brought to a row like that
  assert.equal(K.hidden(old, kept), 'pass');
  // and it is back when it asks something, or begins again after it is seen to end
  assert.equal(K.hidden(K.row(rowOf({ state: 'waiting', at: NOW + 5 * MIN, since: NOW + 5 * MIN }), NOW + 6 * MIN), kept), 'wake');
  const done = K.take(kept, K.row(rowOf({ state: 'finished', at: NOW + 5 * MIN }), NOW + 6 * MIN), { provider: 'claude', now: NOW + 6 * MIN, news: false }).session;
  assert.equal(K.hidden(K.row(rowOf({ state: 'working', at: NOW + 9 * MIN }), NOW + 9 * MIN), done), 'wake');
});

test('where the service has no word for finished, one seen at work and then idle has finished', () => {
  const { session: s } = took(null, {}, { now: NOW - 10 * MIN });
  s.turnStart = NOW - 10 * MIN;
  const r = took(s, { state: 'idle', over: true, at: NOW - MIN });
  assert.equal(r.react, 'done');
  assert.equal(s.unreadAt, NOW);
  assert.equal(s.turnMs, 9 * MIN);
  // and it is not finished over again at every look after
  s.unreadAt = null;
  assert.equal(took(s, { state: 'idle', over: true, at: NOW - MIN }).changed, false);
  assert.equal(s.unreadAt, null);
  // one first met idle has nothing to show for itself
  assert.equal(took(null, { state: 'idle', over: true, at: NOW - MIN }, { news: false }).session.unreadAt, null);
});

// ------------------------------------------------------ Claude's own answer

const claudeRow = (more) =>
  Object.assign(
    {
      id: 'cse_0123456789abcdefghijklmn',
      title: 'Fix the flaky test',
      status: 'active',
      worker_status: 'idle',
      connection_status: 'disconnected',
      status_bucket: 'completed',
      status_line: 'Opened a pull request',
      unread: true,
      environment_kind: 'anthropic_cloud',
      created_at: iso(NOW - 3 * HOUR),
      updated_at: iso(NOW - 10 * MIN),
      last_event_at: iso(NOW - 20 * MIN),
      config: {
        origin: 'desktop_app',
        model: 'claude-opus-5-6',
        sources: [{ type: 'git_repository', url: 'https://github.com/me/app.git' }],
        outcomes: [{ type: 'git_repository', git_info: { type: 'github', repo: 'me/app', branches: ['claude/fix-flaky'], ref: null } }],
      },
      external_metadata: { post_turn_summary: { status_category: 'completed', status_detail: 'The test passes now.', needs_action: '' }, current_branches: { 'me/app': 'claude/fix-flaky-2' } },
    },
    more
  );

test('what is sent is one request, with the sign-in, to the service alone', () => {
  const req = C.request({ token: 'tok', org: 'org-1', version: '3.3.0' });
  assert.equal(new URL(req.url).hostname, 'api.anthropic.com');
  assert.equal(req.url, 'https://api.anthropic.com/v1/code/sessions?limit=100&statuses=active');
  assert.equal(req.headers.Authorization, 'Bearer tok');
  assert.equal(req.headers['x-organization-uuid'], 'org-1');
  assert.equal(req.headers['User-Agent'], 'telltale/3.3.0');
  assert.equal('x-organization-uuid' in C.request({ token: 'tok', org: 'not an id\r\nX: y' }).headers, false);
  assert.equal(C.orgOf({ claudeAiOauth: { organizationUuid: 'org-1' } }), 'org-1');
  assert.equal(C.orgOf(null), null);
});

test('a finished cloud session is read with where it worked and what it said', () => {
  const [r] = C.rows({ data: [claudeRow()] });
  assert.deepEqual(r, {
    repo: 'me/app',
    branch: 'claude/fix-flaky-2',
    id: 'cse_0123456789abcdefghijklmn',
    title: 'Fix the flaky test',
    state: 'finished',
    at: iso(NOW - 20 * MIN),
    since: null,
    subject: null,
    said: 'The test passes now.',
    failure: null,
    wants: null,
    // (the page goes by the same letters under another prefix)
    url: 'https://claude.ai/code/session_0123456789abcdefghijklmn',
    model: 'claude-opus-5-6',
    unread: true,
  });
});

test('a session is opened at the page Claude Code itself gives for it', () => {
  assert.equal(C.pageOf('cse_01AbC'), 'https://claude.ai/code/session_01AbC');
  assert.equal(C.pageOf('session_01AbC'), 'https://claude.ai/code/session_01AbC');
});

test('how a session stands is read from whichever way the service says it', () => {
  const state = (more) => C.stateOf(claudeRow(more));
  assert.equal(state({ worker_status: 'running', status_bucket: 'working' }), 'working');
  assert.equal(state({ worker_status: 'running', status_bucket: undefined }), 'working');
  assert.equal(state({ status_bucket: 'blocked' }), 'waiting');
  assert.equal(state({ worker_status: 'requires_action', status_bucket: undefined }), 'waiting');
  assert.equal(state({ status_bucket: 'review_ready' }), 'finished');
  assert.equal(state({ status_bucket: 'failed' }), 'failed');
  assert.equal(state({ status: 'failed' }), 'failed');
  const bare = (category) => state({ status_bucket: undefined, external_metadata: { post_turn_summary: { status_category: category } } });
  assert.equal(bare('need_input'), 'waiting');
  assert.equal(bare('completed'), 'finished');
  assert.equal(bare('failed'), 'failed');
  assert.equal(bare(undefined), 'idle');
  assert.equal(state({ status_bucket: 'something_new', external_metadata: {} }), 'idle');
});

test('a waiting one says what it wants, and since when it has asked', () => {
  const [r] = C.rows({
    data: [claudeRow({ status_bucket: 'blocked', external_metadata: { open_ask: { id: 'q', asked_at: iso(NOW - 7 * MIN) }, post_turn_summary: { status_category: 'need_input', status_detail: 'Two ways to do it.', needs_action: 'Choose a branch name' } } })],
  });
  assert.equal(r.state, 'waiting');
  assert.equal(r.subject, 'Choose a branch name');
  assert.equal(r.since, iso(NOW - 7 * MIN));
  assert.equal(r.said, null);
});

test('one held for leave, which says no time of asking, is one wait whatever else happens in it', () => {
  const held = (at) => C.rows({ data: [claudeRow({ worker_status: 'requires_action', status_bucket: 'blocked', last_event_at: iso(at), external_metadata: {} })] });
  const [first] = held(NOW - 9 * MIN);
  assert.equal(first.wants, 'permission');
  // (no time is made up for it: lib/cloud.js counts from when it was first seen to wait)
  assert.equal(first.since, null);
  const books = K.createState();
  const config = { notify: true, notifyAfterSec: 30, notifyDone: true };
  const key = (s) => alerts.wanted([['c', s]], { names: new Map(), config, up: new Map(), now: NOW }).list.map((a) => a.key).join();
  let s = K.take(null, K.onSuccess(books, NOW - 12 * MIN, C.rows({ data: [claudeRow({ worker_status: 'running', status_bucket: 'working' })] }))[0], { provider: 'claude', now: NOW - 12 * MIN, news: false }).session;
  s = K.take(s, K.onSuccess(books, NOW - 8 * MIN, held(NOW - 9 * MIN))[0], { provider: 'claude', now: NOW - 8 * MIN, news: true }).session;
  const wait = s.wait;
  const told = key(s);
  assert.equal(s.since, NOW - 9 * MIN);
  // something else happens in it, twice, while it is still held
  for (const at of [NOW - 5 * MIN, NOW - 2 * MIN]) {
    const [r] = K.onSuccess(books, at + MIN, held(at));
    // (hidden while it waited, it is not back for that)
    assert.equal(K.wakes(r, s), false);
    s = K.take(s, r, { provider: 'claude', now: at + MIN, news: true }).session;
    assert.equal(s.wait, wait);
    assert.equal(s.since, NOW - 9 * MIN);
    assert.equal(key(s), told);
  }
});

test('sessions on a computer of the user\'s, archived ones and scheduled runs are left out', () => {
  const data = [
    claudeRow({ id: 'cse_bridge', environment_kind: 'bridge' }),
    claudeRow({ id: 'cse_old', status: 'archived' }),
    claudeRow({ id: 'cse_run', trigger_id: 'trig_1' }),
    claudeRow({ id: 'bad id' }),
    null,
    claudeRow({ id: 'cse_new_kind', environment_kind: 'something_new' }),
  ];
  assert.deepEqual(C.rows({ data }).map((r) => r.id), ['cse_new_kind']);
  assert.deepEqual(C.rows({ data: [] }), []);
  // an answer with no list in it is not a list with nothing in it
  assert.equal(C.rows(null), null);
  assert.equal(C.rows({ data: 'none' }), null);
  assert.equal(C.rows({ error: 'gone' }), null);
});

test('one the service lists as failed is a row that stopped, and is not left out with the archived', () => {
  const [r] = C.rows({ data: [claudeRow({ status: 'failed', status_bucket: undefined, status_line: 'The container could not be started' })] });
  assert.equal(r.state, 'failed');
  assert.equal(r.failure, 'stopped');
  assert.equal(r.said, 'The test passes now.');
  // seen at work and then listed so, it has stopped, and the lamp flinches
  const { session: s } = took(null, {}, { now: NOW - 5 * MIN });
  const out = K.take(s, K.row(r, NOW), { provider: 'claude', now: NOW, news: true });
  assert.equal(out.react, 'flinch');
  assert.equal(s.failure, 'stopped');
});

test('where it works is found however the answer says it', () => {
  const where = (more) => {
    const [r] = C.rows({ data: [claudeRow(more)] });
    return [r.repo, r.branch];
  };
  assert.deepEqual(where({ config: { sources: [{ type: 'git_repository', url: 'git@github.com:me/tool.git' }], outcomes: [] }, external_metadata: {} }), ['me/tool', null]);
  assert.deepEqual(where({ config: {}, external_metadata: { display_repository: { owner: 'me', repo: 'site' } } }), ['me/site', null]);
  assert.deepEqual(where({ config: {}, external_metadata: {} }), [null, null]);
  assert.equal(C.repoOf('https://github.com/me/app'), 'me/app');
  assert.equal(C.repoOf(''), null);
});

test('an answer goes all the way to a session on the widget', () => {
  const s = K.createState();
  const rows = K.onSuccess(s, NOW, C.rows({ data: [claudeRow({ worker_status: 'running', status_bucket: 'working', status_line: 'Running the tests' })] }));
  const { session } = K.take(null, rows[0], { provider: 'claude', now: NOW, news: false });
  const v = sessionLib.view(K.idOf('claude', rows[0].id), session, session.name);
  assert.equal(v.state, 'working');
  assert.equal(v.subject, 'Running the tests');
  assert.equal(v.label, 'Fix the flaky test');
});
