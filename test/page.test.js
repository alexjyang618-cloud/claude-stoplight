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

// rows of a list from its top down, as high as they are said to be
const laid = (...heights) => heights.map((height, i) => ({ top: heights.slice(0, i).reduce((a, b) => a + b, 0), height }));

test('a row is brought into sight by a move to where a row begins', () => {
  const rows = laid(121, 28, 28, 28, 28, 28);
  assert.equal(Page.reveal(rows, 0, 0, 121), null);
  // the next one down: the first row's top would leave it out, so the list goes to its own
  assert.equal(Page.reveal(rows, 1, 0, 121), 121);
  // from there the next three are in sight, and the fifth takes one row more
  assert.equal(Page.reveal(rows, 4, 121, 121), null);
  assert.equal(Page.reveal(rows, 5, 121, 121), 149);
  // upwards, the row's own top
  assert.equal(Page.reveal(rows, 0, 177, 121), 0);
  // and one taller than there is room for starts at its top
  assert.equal(Page.reveal(rows, 0, 0, 60), 0);
});

test('a list can rest at its end with a whole row at its top', () => {
  // 261 high with 121 showing: the end is at 140, between rows at 121 and 149
  assert.equal(Page.endSpace(laid(121, 28, 28, 28, 28, 28), 121), 9);
  // rows all alike come out even, and one that does not scroll wants nothing
  assert.equal(Page.endSpace(laid(28, 28, 28, 28), 56), 0);
  assert.equal(Page.endSpace(laid(28, 28), 224), 0);
  // a last row taller than the room is read to its end as it is
  assert.equal(Page.endSpace(laid(28, 121), 56), 0);
});

const cloud = (more) => session('c', Object.assign({ cloud: { repo: 'sam/api', branch: 'fix' }, subject: null, said: null }, more));

test('a cloud session asking nothing is about what its service says of it, and failing that where it is', () => {
  assert.equal(Page.cloudAbout(cloud({ state: 'working', subject: 'Running the tests' })), 'Running the tests');
  assert.equal(Page.cloudAbout(cloud({ state: 'working' })), 'Working in the cloud');
  // finished, it is where it is: what it said is on its plate
  assert.equal(Page.cloudAbout(cloud({ said: 'All done.' })), 'In the cloud \u00b7 sam/api');
  assert.equal(Page.cloudAbout(cloud({ cloud: { repo: null, branch: 'fix' } })), 'In the cloud');
  // one that stopped is about what it came to, when it says
  assert.equal(Page.cloudAbout(cloud({ failure: 'stopped', said: 'The build broke.' })), 'The build broke.');
  assert.equal(Page.cloudAbout(cloud({ failure: 'stopped' })), 'In the cloud \u00b7 sam/api');
});

test('that a session is in the cloud is said wherever whose it is is said, and only once on a row', () => {
  const here = session('h', { cloud: null });
  assert.equal(Page.whoseSaid('Codex', cloud()), 'Codex \u00b7 in the cloud');
  assert.equal(Page.whoseSaid('Codex', here), 'Codex');
  assert.equal(Page.whoseSpoken('Claude', cloud(), true), 'Claude, in the cloud');
  assert.equal(Page.whoseSpoken('Claude', cloud(), false), 'In the cloud');
  assert.equal(Page.whoseSpoken('Claude', here, true), 'Claude');
  assert.equal(Page.whoseSpoken('Claude', here, false), '');
  assert.equal(Page.cloudSpoken(cloud(), 'Running the tests'), 'in the cloud');
  assert.equal(Page.cloudSpoken(cloud(), 'Question'), 'in the cloud');
  assert.equal(Page.cloudSpoken(cloud(), 'In the cloud \u00b7 sam/api'), '');
  assert.equal(Page.cloudSpoken(cloud(), 'Working in the cloud'), '');
  assert.equal(Page.cloudSpoken(here, 'Running the tests'), '');
  assert.deepEqual(Page.lampNames('ready', [here, cloud()]), ['h', 'c (in the cloud)']);
});

test("a cloud session's plate says that a click opens it in the browser, which is where one that asks is answered", () => {
  assert.equal(Page.cloudOpens(cloud({ wait: { kind: 'question' } })), 'Answer it on its page: a click opens it in the browser.');
  assert.equal(Page.cloudOpens(cloud()), 'A click opens it in the browser.');
});

test('what is said beside the resting lamp is the first of: a wait for the user, a stop, turns finished, and then a limit at red', () => {
  const HOUR = 60 * 60 * 1000;
  const spent = { percent: 100, resetsAt: 1e12 + HOUR };
  assert.equal(Page.restAbout('permission', 2, spent), 'asked');
  assert.equal(Page.restAbout('failed', 2, spent), 'stopped');
  assert.equal(Page.restAbout('ready', 2, spent), 'finished');
  assert.equal(Page.restAbout('working', 0, spent), 'wait');
  assert.equal(Page.restAbout('off', 0, spent), 'wait');
  // a limit that is used up and does not say when it resets is not a wait for anything; nor is one only nearly full
  assert.equal(Page.restAbout('off', 0, { percent: 100, resetsAt: null }), 'limit');
  assert.equal(Page.restAbout('off', 0, { percent: 97, resetsAt: 1e12 + HOUR }), 'limit');
  assert.equal(Page.restAbout('ready', 0, null), '');
});

test('only the wait for a reset gives way to the timer, and only once its line has been looked at', () => {
  const MIN = 60 * 1000;
  const at = Date.UTC(2027, 0, 1, 17);
  const lim = { percent: 100, resetsAt: at, span: 300 * MIN };
  // said in full first
  assert.equal(Page.timed('wait', lim, undefined), false);
  // looked at, in this window (its reset time may be said a little differently from one reading to the next)
  assert.equal(Page.timed('wait', lim, at), true);
  assert.equal(Page.timed('wait', lim, at - 2 * MIN), true);
  // whatever else is said is said as it was, looked at or not
  for (const about of ['asked', 'stopped', 'finished', 'limit', '']) assert.equal(Page.timed(about, lim, at), false, about);
});

test('the next window of the same limit says its line in full again', () => {
  const HOUR = 60 * 60 * 1000;
  const at = Date.UTC(2027, 0, 1, 17);
  const next = { percent: 100, resetsAt: at + 5 * HOUR, span: 5 * HOUR };
  assert.equal(Page.timed('wait', next, at), false);
  assert.equal(Page.timed('wait', next, at + 5 * HOUR), true);
});

test('that main says the line was looked at is enough, as it is after a restart', () => {
  const lim = { percent: 100, resetsAt: Date.UTC(2027, 0, 1, 17), span: 5 * 60 * 60 * 1000, looked: true };
  assert.equal(Page.timed('wait', lim, undefined), true);
  assert.equal(Page.timed('limit', lim, undefined), false);
});

test('a limit whose window has no known length keeps its line, there being no share of it to draw', () => {
  const at = Date.UTC(2027, 0, 1, 17);
  assert.equal(Page.timed('wait', { percent: 100, resetsAt: at, span: 0, looked: true }, at), false);
});
