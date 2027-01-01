const test = require('node:test');
const assert = require('node:assert/strict');
const push = require('../lib/push');

test('an ntfy address is a server and a topic', () => {
  assert.deepEqual(push.addressOf('https://ntfy.sh/my-topic'), { server: 'https://ntfy.sh/', topic: 'my-topic', auth: null });
  assert.deepEqual(push.addressOf('  http://192.168.1.20:8080/telltale_alerts/ '), { server: 'http://192.168.1.20:8080/', topic: 'telltale_alerts', auth: null });
  // a server kept under a path of its own
  assert.deepEqual(push.addressOf('https://example.com/ntfy/topic1'), { server: 'https://example.com/ntfy/', topic: 'topic1', auth: null });
});

test('anything else is not an address', () => {
  for (const bad of ['', '   ', null, 42, 'ntfy.sh/topic', 'ftp://ntfy.sh/topic', 'https://ntfy.sh', 'https://ntfy.sh/', 'https://ntfy.sh/has space', 'https://ntfy.sh/a.b', 'javascript:alert(1)', `https://ntfy.sh/${'x'.repeat(65)}`, `https://ntfy.sh/${'x'.repeat(600)}`]) {
    assert.equal(push.addressOf(bad), null, String(bad));
  }
});

test('a name and password in the address are sent as a sign-in, and kept out of it', () => {
  const to = push.addressOf('https://alex:s%40cret@ntfy.example.com/topic');
  assert.equal(to.server, 'https://ntfy.example.com/');
  assert.equal(to.auth, `Basic ${Buffer.from('alex:s@cret').toString('base64')}`);
  const r = push.request('https://alex:s%40cret@ntfy.example.com/topic', { title: 't', body: 'b' });
  assert.equal(r.url, 'https://ntfy.example.com/');
  assert.equal(r.options.headers.Authorization, to.auth);
});

test('a notification is posted as JSON, as it reads on the computer', () => {
  const r = push.request('https://ntfy.sh/my-topic', { title: 'alpha needs you', body: 'Bash: npm publish \u2014 caf\u00e9', urgent: true });
  assert.equal(r.url, 'https://ntfy.sh/');
  assert.equal(r.options.method, 'POST');
  assert.equal(r.options.headers['Content-Type'], 'application/json');
  assert.equal(r.options.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(r.options.body), { topic: 'my-topic', title: 'alpha needs you', message: 'Bash: npm publish \u2014 caf\u00e9', priority: 4 });
});

test('what is sent is one line and not endless, and never empty', () => {
  const r = JSON.parse(push.request('https://ntfy.sh/t', { title: `a\n${'b'.repeat(300)}`, body: 'x'.repeat(2000) }).options.body);
  assert.equal(r.title.length, 120);
  assert.equal(r.title.includes('\n'), false);
  assert.equal(r.message.length, 600);
  assert.equal(r.priority, 3);
  assert.equal(JSON.parse(push.request('https://ntfy.sh/t', { title: 'only a title', body: '' }).options.body).message, 'only a title');
  assert.equal(JSON.parse(push.request('https://ntfy.sh/t', {}).options.body).message, 'Telltale');
  assert.equal(push.request('nonsense', { title: 't', body: 'b' }), null);
});

test('a token given as a password with no name is sent; a sign-in that cannot be read is no address', () => {
  const to = push.addressOf('https://:tk_abc123@ntfy.example.com/topic');
  assert.equal(to.auth, `Basic ${Buffer.from(':tk_abc123').toString('base64')}`);
  assert.equal(push.addressOf('https://alex:100%@ntfy.example.com/topic'), null);
  assert.equal(push.request('https://alex:100%@ntfy.example.com/topic', { title: 't', body: 'b' }), null);
});

test('a server that passed the request on is believed only where what came back is the notification', () => {
  const req = push.request('https://ntfy.sh/my-topic', { title: 't', body: 'b' });
  const receipt = JSON.stringify({ id: 'x1', time: 1, event: 'message', topic: 'my-topic', title: 't', message: 'b' });
  assert.equal(push.isReceipt(receipt, req), true);
  // what a redirect that turned the post into a visit brings back: the server's own page
  assert.equal(push.isReceipt('<!doctype html><title>ntfy</title>', req), false);
  assert.equal(push.isReceipt('{"healthy":true}', req), false);
  assert.equal(push.isReceipt(receipt.replace('my-topic', 'other'), req), false);
  for (const not of ['', 'null', '[]', undefined]) assert.equal(push.isReceipt(not, req), false, String(not));
});
