const test = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../lib/cloud');
const watchLib = require('../lib/cloud-watch');

// A made-up service, a made-up clock and a made-up sign-in.
const MIN = 60 * 1000;
const START = Date.UTC(2027, 0, 4, 18, 0, 0);

function harness(more = {}) {
  const h = { t: START, calls: [], told: [], renewals: 0, logs: [], saves: [], answer: { status: 200, body: { data: [] } }, creds: { token: 'tok-one', expired: false } };
  h.fetch = async (url, options) => {
    h.calls.push({ url, options });
    if (h.answer.throws) throw h.answer.throws;
    const a = h.answer;
    return {
      ok: a.status >= 200 && a.status < 300,
      status: a.status,
      headers: { get: (k) => (a.headers || {})[k.toLowerCase()] || null },
      text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)),
    };
  };
  h.watch = watchLib.create(
    Object.assign(
      {
        name: 'cloud test',
        credentials: () => h.creds,
        request: (c) => ({ url: 'https://service.example/list', headers: { Authorization: `Bearer ${c.token}` } }),
        read: (json) => json.data.map((r) => Object.assign({ at: h.t - MIN, state: 'working' }, r)),
        hosts: ['service.example'],
        save: (s) => h.saves.push(JSON.parse(JSON.stringify(s))),
        on: { rows: (list, opts) => h.told.push({ ids: list.map((r) => `${r.id}:${r.state}`), news: opts.news }), renew: () => (h.renewals += 1) },
        fetch: h.fetch,
        now: () => h.t,
        log: (line) => h.logs.push(line),
      },
      more
    )
  );
  return h;
}

test('at a start it shows what it knew, asks once, and says how things stand', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a' }] };
  await h.watch.start();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].options.headers.Authorization, 'Bearer tok-one');
  assert.equal(h.calls[0].options.redirect, 'error');
  assert.deepEqual(h.told, [{ ids: [], news: false }, { ids: ['a:working'], news: false }]);
  // and the books were written down before the request went, and after it came back
  assert.equal(h.saves[0].lastAttemptAt, START);
  assert.equal(h.saves.at(-1).rows.length, 1);
});

test('the next answer, soon after, is news; one long after is not', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a' }] };
  await h.watch.start();
  h.t += 3 * MIN;
  h.answer.body = { data: [{ id: 'a', state: 'finished' }] };
  await h.watch.look('timer');
  assert.deepEqual(h.told.at(-1), { ids: ['a:finished'], news: true });
  h.t += 3 * 60 * MIN;
  await h.watch.look('timer');
  assert.equal(h.calls.length, 3);
  assert.equal(h.told.at(-1).news, false);
});

test('it asks no sooner than the books allow, whoever asks', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  await h.watch.start();
  await h.watch.look('open');
  await h.watch.look('startup');
  await h.watch.look('timer');
  assert.equal(h.calls.length, 1);
  h.t += 2 * MIN + 1000;
  await h.watch.look('open');
  assert.equal(h.calls.length, 2);
});

test('two asked for at once are one request', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const inner = h.fetch;
  h.watch.stop();
  const slow = harness({ fetch: async (...args) => (await held, inner(...args)) });
  t.after(() => slow.watch.stop());
  const first = slow.watch.start();
  const second = slow.watch.look('open');
  release();
  await Promise.all([first, second]);
  assert.equal(h.calls.length, 1);
});

test('a refusal is waited out as long as it asks, and the rows stay', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a', state: 'waiting' }] };
  await h.watch.start();
  h.t += 11 * MIN;
  h.answer = { status: 429, headers: { 'retry-after': '1800' }, body: 'slow down' };
  await h.watch.look('timer');
  assert.equal(h.calls.length, 2);
  assert.equal(h.watch.state().retryAt, h.t + 30 * MIN);
  assert.match(h.logs.at(-1), /answered 429.*30 min/);
  h.t += 29 * MIN;
  await h.watch.look('open');
  assert.equal(h.calls.length, 2);
  assert.deepEqual(cloud.rowsNow(h.watch.state(), h.t).map((r) => r.id), ['a']);
  h.t += 2 * MIN;
  h.answer = { status: 200, body: { data: [] } };
  await h.watch.look('timer');
  assert.equal(h.calls.length, 3);
});

test('a dropped connection, a timeout and an answer that is not a list all count as failures', async (t) => {
  for (const answer of [{ throws: Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }) }, { throws: Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }, { status: 200, body: 'not json' }, { status: 200, body: { data: null } }]) {
    const h = harness({ read: (json) => json.data });
    t.after(() => h.watch.stop());
    h.answer = answer;
    await h.watch.start();
    assert.equal(h.watch.state().fails, 1);
    assert.equal(h.watch.state().retryAt, START + cloud.NETWORK_RETRY_MS);
    assert.equal(h.watch.state().lastOkAt, 0);
  }
});

test('an answer with no list in it leaves the rows as they were', async (t) => {
  const claude = require('../lib/cloud-claude');
  const h = harness({ read: claude.rows });
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'cse_a', status: 'active', worker_status: 'running', last_event_at: new Date(START - MIN).toISOString() }] };
  await h.watch.start();
  assert.equal(h.watch.state().rows.length, 1);
  h.t += 5 * MIN;
  h.answer.body = { message: 'this has moved' };
  await h.watch.look('timer');
  assert.equal(h.watch.state().fails, 1);
  assert.equal(h.watch.state().rows.length, 1);
  assert.match(h.logs.at(-1), /not a list/);
});

test('with nobody signed in, or a sign-in that has run out, the sign-in is looked at every few minutes and no oftener', async (t) => {
  for (const creds of [null, { token: 'tok-one', expired: true }]) {
    const h = harness();
    t.after(() => h.watch.stop());
    h.creds = creds;
    await h.watch.start();
    assert.equal(h.watch.due(), START + cloud.NO_SIGN_IN_MS);
    // and so on at every turn of the timer, however old the last answer
    h.t += 3 * 60 * MIN;
    await h.watch.look('timer');
    assert.equal(h.watch.due(), h.t + cloud.NO_SIGN_IN_MS);
    assert.equal(h.calls.length, 0);
  }
});

test('a request that cannot be put on record does not go', async (t) => {
  const h = harness({ save: () => false });
  t.after(() => h.watch.stop());
  await h.watch.start();
  assert.equal(h.calls.length, 0);
  assert.equal(h.watch.state().retryAt, START + cloud.NETWORK_RETRY_MS);
  assert.match(h.logs.at(-1), /books could not be written/);
  const thrower = harness({ save: () => { throw new Error('disk full'); } });
  t.after(() => thrower.watch.stop());
  await thrower.watch.start();
  assert.equal(thrower.calls.length, 0);
});

test('turned off while a request is out, nothing of its answer is kept', async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const h = harness();
  const inner = h.fetch;
  h.watch.stop();
  const slow = harness({ fetch: async (...args) => (await held, inner(...args)) });
  t.after(() => slow.watch.stop());
  h.answer.body = { data: [{ id: 'a' }] };
  const going = slow.watch.start();
  await new Promise((resolve) => setImmediate(resolve));
  slow.watch.stop();
  slow.watch.forget();
  release();
  await going;
  assert.equal(slow.watch.state().rows.length, 0);
  assert.equal(slow.saves.at(-1).rows.length, 0);
  assert.deepEqual(slow.told, [{ ids: [], news: false }]);
});

test('turned off and on again while a request is out, its answer is still nobody\'s, and the list is asked for afresh once the minute is up', async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const h = harness();
  const inner = h.fetch;
  h.watch.stop();
  let wait = true;
  const slow = harness({ fetch: async (...args) => (wait && (await held), inner(...args)) });
  t.after(() => slow.watch.stop());
  h.answer.body = { data: [{ id: 'a' }] };
  const going = slow.watch.start();
  await new Promise((resolve) => setImmediate(resolve));
  slow.watch.stop();
  slow.watch.forget();
  const again = slow.watch.start();
  release();
  await Promise.all([going, again]);
  assert.equal(h.calls.length, 1);
  assert.equal(slow.watch.state().rows.length, 0);
  assert.equal(slow.watch.state().lastOkAt, 0);
  assert.equal(slow.saves.at(-1).rows.length, 0);
  assert.deepEqual(slow.told, [{ ids: [], news: false }, { ids: [], news: false }]);
  // the time between two requests stands, and then it is asked for what it is to show
  assert.equal(slow.watch.due(), START + cloud.FLOOR_MS);
  wait = false;
  slow.t += cloud.FLOOR_MS;
  await slow.watch.look('timer');
  assert.equal(h.calls.length, 2);
  assert.deepEqual(slow.told.at(-1), { ids: ['a:working'], news: false });
});

test('a refusal is waited out though it came for a request nobody wanted any more', async (t) => {
  for (const back of [false, true]) {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const h = harness();
    const inner = h.fetch;
    h.watch.stop();
    const slow = harness({ fetch: async (...args) => (await held, inner(...args)) });
    t.after(() => slow.watch.stop());
    h.answer = { status: 429, headers: { 'retry-after': '1800' }, body: 'slow down' };
    const going = slow.watch.start();
    await new Promise((resolve) => setImmediate(resolve));
    slow.watch.stop();
    slow.watch.forget();
    if (back) slow.watch.start();
    release();
    await going;
    assert.equal(slow.watch.state().retryAt, START + 30 * MIN);
    assert.equal(slow.saves.at(-1).retryAt, START + 30 * MIN);
    // and turned on again, nothing is asked before the wait is over
    if (!back) await slow.watch.start();
    slow.t += 29 * MIN;
    await slow.watch.look('open');
    assert.equal(h.calls.length, 1);
  }
});

test('turned off and on again, the list is asked for afresh once the minute is up', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a', state: 'waiting' }] };
  await h.watch.start();
  h.watch.stop();
  h.watch.forget();
  h.t += 30 * 1000;
  await h.watch.start();
  assert.equal(h.calls.length, 1);
  h.t += 31 * 1000;
  await h.watch.look('timer');
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.told.at(-1).ids, ['a:waiting']);
});

test('started again soon after an answer, what changes next is news', async (t) => {
  const h = harness();
  h.answer.body = { data: [{ id: 'a' }] };
  await h.watch.start();
  h.watch.stop();
  const next = harness({ saved: h.saves.at(-1) });
  t.after(() => next.watch.stop());
  next.t = START + 2 * MIN;
  await next.watch.start();
  assert.equal(next.calls.length, 0);
  next.t += 2 * MIN;
  next.answer.body = { data: [{ id: 'a', state: 'waiting' }] };
  await next.watch.look('timer');
  assert.deepEqual(next.told.at(-1), { ids: ['a:waiting'], news: true });
});

test('a sign-in that is not plain characters is not sent, and is not written to the log', async (t) => {
  const h = harness({ request: () => ({ url: 'https://service.example/list', headers: { Authorization: 'Bearer sk-SECRET\r\nX: y' } }) });
  t.after(() => h.watch.stop());
  await h.watch.start();
  assert.equal(h.calls.length, 0);
  assert.equal(h.logs.some((line) => line.includes('SECRET')), false);
  // nor is what a failed request says of itself
  const loud = harness({ fetch: async () => { throw new Error('Headers.append: "Bearer sk-SECRET" is an invalid header value'); } });
  t.after(() => loud.watch.stop());
  await loud.watch.start();
  assert.equal(loud.logs.some((line) => line.includes('SECRET')), false);
  assert.equal(loud.watch.state().fails, 1);
});

test('the sign-in is sent nowhere but to the service', async (t) => {
  for (const url of ['https://elsewhere.example/list', 'http://service.example/list', 'not a url']) {
    const h = harness({ request: () => ({ url, headers: { Authorization: 'Bearer tok-one' } }) });
    t.after(() => h.watch.stop());
    await h.watch.start();
    assert.equal(h.calls.length, 0, url);
    assert.equal(h.watch.state().fails, 1);
  }
});

test('with nobody signed in, or an expired sign-in, nothing is sent', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.creds = null;
  await h.watch.start();
  assert.equal(h.calls.length, 0);
  h.creds = { token: 'tok-one', expired: false };
  h.answer.body = { data: [{ id: 'a' }] };
  h.t += MIN;
  await h.watch.look('open');
  assert.equal(h.calls.length, 1);
  h.creds = { token: 'tok-one', expired: true };
  h.t += 10 * MIN;
  await h.watch.look('timer');
  assert.equal(h.calls.length, 1);
  // (one is at work: worth having the sign-in renewed for)
  assert.equal(h.renewals, 1);
});

test('when the service cannot be asked, a session last seen at work is no longer said to be', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a' }] };
  await h.watch.start();
  h.creds = { token: 'tok-one', expired: true };
  h.t += 61 * MIN;
  await h.watch.look('timer');
  assert.deepEqual(h.told.at(-1), { ids: ['a:idle'], news: false });
});

test('when every request fails, a session last seen at work is no longer said to be, and in the end is not shown', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a' }] };
  await h.watch.start();
  h.answer = { throws: Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }) };
  // (each look comes when the wait is over, so each one asks, and fails)
  for (let i = 0; i < 4; i++) {
    h.t = Math.max(h.watch.state().retryAt, h.t + 3 * MIN);
    await h.watch.look('timer');
  }
  assert.equal(h.calls.length, 5);
  assert.ok(h.t - START < cloud.STALE_MS);
  assert.deepEqual(h.told.at(-1), { ids: ['a:working'], news: false });
  h.t = START + cloud.STALE_MS + MIN;
  await h.watch.look('timer');
  assert.equal(h.calls.length, 6);
  assert.deepEqual(h.told.at(-1), { ids: ['a:idle'], news: false });
  h.t = START + cloud.KEEP_MS + MIN;
  await h.watch.look('timer');
  assert.equal(h.calls.length, 7);
  assert.deepEqual(h.told.at(-1), { ids: [], news: false });
});

test('a request that could not be put on record leaves the rows to grow old all the same', async (t) => {
  let writes = true;
  const h = harness({ save: () => writes });
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a' }] };
  await h.watch.start();
  writes = false;
  h.t = START + cloud.STALE_MS + MIN;
  await h.watch.look('timer');
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.told.at(-1), { ids: ['a:idle'], news: false });
});

test('signed in as another, the sessions held are no longer shown, and the list is asked for no sooner', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.creds = { token: 'tok-one', expired: false, who: 'account-a' };
  h.answer.body = { data: [{ id: 'a', state: 'waiting' }] };
  await h.watch.start();
  // the same account with its sign-in renewed keeps its rows
  h.t += MIN;
  h.creds = { token: 'tok-two', expired: false, who: 'account-a' };
  await h.watch.look('timer');
  assert.deepEqual(h.told.at(-1).ids, ['a:waiting']);
  h.t += 2 * MIN;
  h.creds = { token: 'tok-three', expired: false, who: 'account-b' };
  h.answer.body = { data: [{ id: 'b' }] };
  await h.watch.look('timer');
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.told.at(-1), { ids: [], news: false });
  assert.equal(h.saves.at(-1).rows.length, 0);
  assert.equal(h.watch.due(), START + cloud.IDLE_MS);
  // asked as it would have been anyway (the panel is opened, and the answer is old), the other's are shown, as how things stand
  await h.watch.look('open');
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.told.at(-1), { ids: ['b:working'], news: false });
});

test('started again just after signing in as another, what the next answer lists is how things stand, and no news', async (t) => {
  const first = harness();
  first.creds = { token: 'tok-one', expired: false, who: 'account-a' };
  first.answer.body = { data: [{ id: 'a', state: 'waiting' }] };
  await first.watch.start();
  first.watch.stop();
  const again = harness({ saved: first.saves.at(-1) });
  t.after(() => again.watch.stop());
  again.t = first.t + 2 * MIN;
  again.creds = { token: 'tok-two', expired: false, who: 'account-b' };
  again.answer.body = { data: [{ id: 'b', state: 'waiting' }] };
  await again.watch.start();
  // the list is not old, so it is not asked for yet
  assert.equal(again.calls.length, 0);
  assert.deepEqual(again.told.at(-1), { ids: [], news: false });
  // nor is it news where the widget was started once more before that answer
  again.watch.stop();
  const once = harness({ saved: again.saves.at(-1) });
  t.after(() => once.watch.stop());
  once.t = again.t + MIN / 2;
  once.creds = again.creds;
  once.answer = again.answer;
  await once.watch.start();
  assert.equal(once.calls.length, 0);
  for (const h of [again, once]) {
    if (h === again) await h.watch.start();
    h.t = first.t + 3 * MIN;
    await h.watch.look('open');
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.told.at(-1), { ids: ['b:waiting'], news: false });
  }
  // from then on what changes is
  once.t += 3 * MIN;
  once.answer = { status: 200, body: { data: [{ id: 'b', state: 'finished' }] } };
  await once.watch.look('open');
  assert.deepEqual(once.told.at(-1), { ids: ['b:finished'], news: true });
});

test('a finished turn looked at on the widget is written down at once, and is not new again at the next start', async (t) => {
  const h = harness({ on: { rows: (list) => h.told.push(list.map((r) => `${r.id}:${r.unread ? 'new' : 'looked at'}`)) } });
  h.answer.body = { data: [{ id: 'a', state: 'finished', unread: true }, { id: 'b', state: 'finished', unread: true }] };
  await h.watch.start();
  assert.deepEqual(h.told.at(-1), ['a:new', 'b:new']);
  const written = h.saves.length;
  h.watch.seen(['a', 'nobody']);
  assert.equal(h.saves.length, written + 1);
  assert.deepEqual(h.saves.at(-1).seen, [['a', START - MIN]]);
  // (nothing new to write, nothing written)
  h.watch.seen(['a']);
  assert.equal(h.saves.length, written + 1);
  h.watch.stop();
  // started again from what was saved, with the service saying what it said
  const next = harness({ saved: h.saves.at(-1), now: () => START + 10 * MIN, on: { rows: (list) => next.told.push(list.map((r) => `${r.id}:${r.unread ? 'new' : 'looked at'}`)) } });
  t.after(() => next.watch.stop());
  next.answer.body = { data: [{ id: 'a', state: 'finished', unread: true, at: START - MIN }, { id: 'b', state: 'finished', unread: true, at: START - MIN }] };
  await next.watch.start();
  assert.equal(next.calls.length, 1);
  assert.deepEqual(next.told, [['a:looked at', 'b:new'], ['a:looked at', 'b:new']]);
  // no longer followed, nothing of it is kept for a later day
  next.watch.stop();
  next.watch.forget();
  assert.deepEqual(next.saves.at(-1).seen, []);
});

test('a turn said to have been looked at is written down as the turn it was', async (t) => {
  const h = harness();
  t.after(() => h.watch.stop());
  h.answer.body = { data: [{ id: 'a', state: 'finished', unread: true }, { id: 'b', state: 'finished', unread: true }] };
  await h.watch.start();
  const written = h.saves.length;
  // an earlier turn than the one the row shows now: that one is written down, and the row's is still new
  h.watch.seen([['b', START - 60 * MIN]]);
  assert.deepEqual(h.saves.at(-1).seen, [['b', START - 60 * MIN]]);
  h.watch.seen([['b', START - MIN], 'a']);
  assert.deepEqual(h.saves.at(-1).seen, [['b', START - MIN], ['a', START - MIN]]);
  // (nothing new to write, nothing written)
  h.watch.seen([['a', START - MIN], ['b', START - 60 * MIN]]);
  assert.equal(h.saves.length, written + 2);
});

test('stopped, it asks nothing more; and what is saved is what it starts from', async (t) => {
  const h = harness();
  h.answer.body = { data: [{ id: 'a', state: 'waiting' }] };
  await h.watch.start();
  h.watch.stop();
  h.t += 60 * MIN;
  await h.watch.look('timer');
  assert.equal(h.calls.length, 1);
  const next = harness({ saved: h.saves.at(-1), now: () => START + 2 * MIN });
  t.after(() => next.watch.stop());
  await next.watch.start();
  assert.equal(next.calls.length, 0);
  assert.deepEqual(next.told, [{ ids: ['a:waiting'], news: false }]);
});
