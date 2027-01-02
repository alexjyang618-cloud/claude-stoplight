const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { listen, takeOver, insist, missing } = require('../lib/listen');

const server = () => http.createServer((_req, res) => res.end('here'));

// Is anything of `s` listening, and answering?
async function answers(s) {
  if (!s.listening) return false;
  const res = await fetch(`http://127.0.0.1:${s.address().port}/`, { headers: { Connection: 'close' } });
  return (await res.text()) === 'here';
}

test('the port in use is given up only once the new one is had', async () => {
  const old = server();
  const next = server();
  assert.equal(await listen(old, 0), null);
  assert.equal(await takeOver(old, next, 0), null);
  assert.equal(old.listening, false);
  assert.equal(await answers(next), true);
  next.close();
});

test('a port that another program has leaves the old one listening, and says why', async () => {
  const other = server();
  const old = server();
  const next = server();
  await listen(other, 0);
  await listen(old, 0);
  const err = await takeOver(old, next, other.address().port);
  assert.equal(err.code, 'EADDRINUSE');
  assert.equal(next.listening, false);
  assert.equal(await answers(old), true);
  other.close();
  old.close();
});

test('a port another program has is tried again until it is had, and that is said once', async () => {
  const other = server();
  await listen(other, 0);
  const { port } = other.address();
  const made = [];
  const failed = [];
  const make = () => {
    made.push(server());
    return made.at(-1);
  };
  const had = await new Promise((resolve) => {
    insist(make, port, {
      every: 20,
      had: resolve,
      failed: (err) => {
        failed.push(err.code);
        setTimeout(() => other.close(), 50);
      },
    });
  });
  assert.equal(await answers(had), true);
  assert.equal(had.address().port, port);
  assert.deepEqual(failed, ['EADDRINUSE']);
  assert.ok(made.length > 2, String(made.length));
  had.close();
});

test('why a port was not had is said in a few words, with what is being done about it and what can be', () => {
  const inUse = missing(Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }), 47615, { name: 'Telltale', before: 'Clawd' });
  assert.equal(inUse.title, 'Port 47615 is already in use');
  assert.match(inUse.body, /tries again every half minute/);
  assert.match(inUse.body, /Clawd/);
  assert.match(inUse.body, /Settings/);
  // one that Windows keeps back is not another program's, nor the old widget's
  const kept = missing(Object.assign(new Error('listen EACCES'), { code: 'EACCES' }), 47615, { name: 'Telltale', before: 'Clawd' });
  assert.equal(kept.title, 'Port 47615 could not be opened (EACCES)');
  assert.match(kept.body, /tries again every half minute/);
  assert.match(kept.body, /Settings/);
  assert.doesNotMatch(kept.body, /Clawd/);
  // (a notification has room for some four lines)
  for (const { body } of [inUse, kept]) assert.ok(body.length <= 200, String(body.length));
});

test('one no longer wanted is not tried again, and is given back if it was had just then', async () => {
  const other = server();
  await listen(other, 0);
  let tries = 0;
  const stop = insist(() => (tries++, server()), other.address().port, { every: 10, had: () => assert.fail('had'), failed: () => stop() });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(tries, 1);
  const late = server();
  insist(() => late, 0, { every: 10, had: () => assert.fail('had'), failed: () => {} })();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(late.listening, false);
  other.close();
});

test('a port that is had and cannot be kept is given back, and the old one goes on', async () => {
  const old = server();
  const next = server();
  await listen(old, 0);
  let asked = 0;
  const err = await takeOver(old, next, 0, () => {
    asked += 1;
    // it is asked with both of them listening
    assert.equal(old.listening && next.listening, true);
    return false;
  });
  assert.equal(err.code, 'NOTKEPT');
  assert.equal(asked, 1);
  assert.equal(next.listening, false);
  assert.equal(await answers(old), true);
  // and one that is not had is not asked about
  const other = server();
  await listen(other, 0);
  assert.equal((await takeOver(old, server(), other.address().port, () => assert.fail('asked'))).code, 'EADDRINUSE');
  // kept, it is as without the question
  const third = server();
  assert.equal(await takeOver(old, third, 0, () => true), null);
  assert.equal(old.listening, false);
  other.close();
  third.close();
});

test('one that never got its own port to begin with can still take another', async () => {
  const other = server();
  const old = server();
  const next = server();
  await listen(other, 0);
  assert.notEqual(await listen(old, other.address().port), null);
  assert.equal(await takeOver(old, next, 0), null);
  assert.equal(await answers(next), true);
  other.close();
  next.close();
});
