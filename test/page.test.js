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

test('a finished turn is said to be seen while its row is still in view, and once', () => {
  const inView = new Map();
  const a = new Set(['a']);
  assert.deepEqual(Page.look(inView, a, 1000), []);
  assert.deepEqual(Page.look(inView, a, 1000 + Page.SEEN_MS - 1), []);
  assert.deepEqual(Page.look(inView, a, 1000 + Page.SEEN_MS), ['a']);
  assert.deepEqual(Page.look(inView, a, 9000), []);
  assert.deepEqual(Page.look(inView, new Set(), 9500), []);
});

test('one scrolled away once it has been in view long enough still counts, and one sooner does not', () => {
  const inView = new Map();
  Page.look(inView, new Set(['long', 'brief']), 0);
  assert.deepEqual(Page.look(inView, new Set(['brief']), 5000), ['long', 'brief']);
  Page.look(inView, new Set(['late']), 5100);
  assert.deepEqual(Page.look(inView, new Set(), 5200), []);
  // back again, it counts from then
  assert.deepEqual(Page.look(inView, new Set(['late']), 6000), []);
  assert.deepEqual(Page.look(inView, new Set(['late']), 6000 + Page.SEEN_MS), ['late']);
});

test('a row keeps its place when it has been seen, until it is put to use', () => {
  const s = (id, rank, since) => ({ id, rank, since });
  const order = (list, seen) => Page.rowOrder(list, seen).map((x) => x.id);
  const seen = new Map([['done', { rank: 3, since: 50 }]]);
  // read, it would fall in behind the one that has been ready longer
  assert.deepEqual(order([s('older', 4, 10), s('done', 4, 50)], new Map()), ['older', 'done']);
  assert.deepEqual(order([s('older', 4, 10), s('done', 4, 50)], seen), ['done', 'older']);
  // at work again, or finished anew, it stands where main has it
  assert.deepEqual(order([s('asks', 0, 90), s('done', 2, 80)], seen), ['asks', 'done']);
  assert.deepEqual(order([s('older', 4, 10), s('done', 4, 70)], seen), ['older', 'done']);
});
