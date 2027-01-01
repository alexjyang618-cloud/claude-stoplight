const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { listen, takeOver } = require('../lib/listen');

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
