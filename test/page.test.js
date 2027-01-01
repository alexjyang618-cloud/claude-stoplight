const test = require('node:test');
const assert = require('node:assert/strict');
const Page = require('../renderer/page.js');

const session = (label, more) => Object.assign({ id: label, label, state: 'ready', wait: null, failure: null, unread: false }, more);

test('the lamp names the failures nobody has looked at, and not the ones that have been', () => {
  const list = [session('new', { failure: 'Rate limit', unread: true }), session('seen', { failure: 'Rate limit' }), session('quiet')];
  assert.deepEqual(Page.lampNames('failed', list), ['new']);
  assert.deepEqual(list.map(Page.lightOf), ['failed', 'ready', 'ready']);
  // otherwise it names those in the state it shows
  assert.deepEqual(Page.lampNames('ready', list), ['new', 'seen', 'quiet']);
  assert.deepEqual(Page.lampNames('working', [...list, session('busy', { state: 'working' })]), ['busy']);
  assert.deepEqual(Page.lampNames('off', []), []);
});
