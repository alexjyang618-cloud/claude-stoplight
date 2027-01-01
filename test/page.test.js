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

test("only the user's own folder is written ~", () => {
  const said = (cwd) => Page.tildePath(cwd, 'C:\\Users\\sam');
  assert.equal(said('C:\\Users\\sam'), '~');
  assert.equal(said('C:\\Users\\sam\\dev\\x'), '~\\dev\\x');
  assert.equal(said('c:/users/Sam/dev'), '~/dev');
  // the public folder, another's, and one whose name only begins the same
  for (const other of ['C:\\Users\\Public', 'C:\\Users\\Public\\shared', 'C:\\Users\\alex\\dev', 'C:\\Users\\samantha', 'D:\\work']) assert.equal(said(other), other);
  assert.equal(Page.tildePath('/home/sam/x', '/home/sam/'), '~/x');
  assert.equal(Page.tildePath('/home/Sam', '/home/sam'), '/home/Sam');
  // with no home folder told, nothing is taken for it
  assert.equal(Page.tildePath('C:\\Users\\sam', ''), 'C:\\Users\\sam');
  assert.equal(Page.tildePath(null, 'C:\\Users\\sam'), '');
});
