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
