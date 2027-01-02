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

// the rows in view: each session's id, and which turn of it its row shows (when it ended)
const rowsOf = (...ids) => new Map(ids.map((id) => [id, 50]));
const turnsOf = (...ids) => ids.map((id) => ({ id, at: 50 }));

test('a finished turn is said to be seen while its row is still in view, and once', () => {
  const inView = new Map();
  const a = rowsOf('a');
  assert.deepEqual(Page.look(inView, a, 1000), []);
  assert.deepEqual(Page.look(inView, a, 1000 + Page.SEEN_MS - 1), []);
  assert.deepEqual(Page.look(inView, a, 1000 + Page.SEEN_MS), turnsOf('a'));
  assert.deepEqual(Page.look(inView, a, 9000), []);
  assert.deepEqual(Page.look(inView, rowsOf(), 9500), []);
});

test('one scrolled away once it has been in view long enough still counts, and one sooner does not', () => {
  const inView = new Map();
  Page.look(inView, rowsOf('long', 'brief'), 0);
  assert.deepEqual(Page.look(inView, rowsOf('brief'), 5000), turnsOf('long', 'brief'));
  Page.look(inView, rowsOf('late'), 5100);
  assert.deepEqual(Page.look(inView, rowsOf(), 5200), []);
  // back again, it counts from then
  assert.deepEqual(Page.look(inView, rowsOf('late'), 6000), []);
  assert.deepEqual(Page.look(inView, rowsOf('late'), 6000 + Page.SEEN_MS), turnsOf('late'));
});

test('a row that comes to show another turn of its session is in view from then, and each turn is said as itself', () => {
  const inView = new Map();
  const row = (at) => new Map([['a', at]]);
  // A result has been in view for most of the time it takes, and the session
  // then shows a newer one in the same row (a cloud session's, that has stopped
  // since): that one has been in view for no time at all.
  Page.look(inView, row(50), 1000);
  assert.deepEqual(Page.look(inView, row(70), 1000 + Page.SEEN_MS - 10), []);
  assert.deepEqual(Page.look(inView, row(70), 1000 + Page.SEEN_MS), []);
  assert.deepEqual(Page.look(inView, row(70), 1000 + 2 * Page.SEEN_MS - 11), []);
  assert.deepEqual(Page.look(inView, row(70), 1000 + 2 * Page.SEEN_MS - 10), [{ id: 'a', at: 70 }]);
  // One that had been in view long enough by the time the next took its place
  // is said, as the turn it was; and the next in its turn.
  assert.deepEqual(Page.look(inView, row(90), 9000), []);
  assert.deepEqual(Page.look(inView, row(95), 9000 + Page.SEEN_MS), [{ id: 'a', at: 90 }]);
  assert.deepEqual(Page.look(inView, row(95), 9000 + 2 * Page.SEEN_MS), [{ id: 'a', at: 95 }]);
  // (a session that does not say which turn is one row for as long as it is in view, as it was)
  const plain = new Map();
  Page.look(plain, new Map([['b', undefined]]), 0);
  assert.deepEqual(Page.look(plain, new Map([['b', undefined]]), Page.SEEN_MS), [{ id: 'b', at: undefined }]);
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

test('opening the panel on Finished is having seen every finished turn there was, in view or not', () => {
  // (each with which turn it is, by when it ended, where main has said)
  const list = [session('a', { unread: true, unreadAt: 40 }), session('quiet'), session('b', { unread: true }), session('busy', { state: 'working' })];
  assert.deepEqual(Page.seenOnOpening('finished', list), [{ id: 'a', at: 40 }, { id: 'b', at: undefined }]);
  // opened on anything else, nothing is seen for the opening alone: each row has to have been in view
  for (const about of ['asked', 'stopped', 'wait', 'limit', '']) assert.deepEqual(Page.seenOnOpening(about, list), [], about);
  // (a turn that stopped on an error has not finished, and is not seen for this)
  assert.deepEqual(Page.seenOnOpening('finished', [session('err', { failure: 'Rate limit', unread: true }), session('a', { unread: true, unreadAt: 40 })]), [{ id: 'a', at: 40 }]);
  assert.deepEqual(Page.seenOnOpening('finished', []), []);
});

test('a turn the opening of the panel counted as seen is shown as it stood until the panel shuts', () => {
  const s = (id, rank, since, unread) => ({ id, rank, since, unread, state: rank === 2 ? 'working' : 'ready' });
  const shown = (list, seen) => Page.asOpened(list, seen).map((x) => [x.id, x.unread, x.rank]);
  const seen = new Map([['done', { rank: 3, since: 50, opened: true }]]);
  // main has been told, and has it as ready with nothing new: here it is still the one that finished
  const list = [s('older', 4, 10, false), s('done', 4, 50, false)];
  assert.deepEqual(shown(list, seen), [['older', false, 4], ['done', true, 3]]);
  // (what main said is left as it was said)
  assert.equal(list[1].unread, false);
  // before main has answered it is as main has it, which is the same
  assert.deepEqual(shown([s('done', 3, 50, true)], seen), [['done', true, 3]]);
  // at work again, or finished anew, it is as main has it
  assert.deepEqual(shown([s('done', 2, 80, false)], seen), [['done', false, 2]]);
  assert.deepEqual(shown([s('done', 3, 70, true)], seen), [['done', true, 3]]);
  assert.deepEqual(shown([s('done', 4, 70, false)], seen), [['done', false, 4]]);
  // one that finished while the panel was open, and was seen by being in view, is no longer marked
  assert.deepEqual(shown([s('late', 4, 60, false)], new Map([['late', { rank: 3, since: 60 }]])), [['late', false, 4]]);
  // and with the panel shut nothing is held: every one is as main has it
  assert.deepEqual(shown(list, new Map()), [['older', false, 4], ['done', false, 4]]);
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

test('a light comes from the one light\'s colour to its own by way of the colours between, and is never the brown they make mixed', () => {
  const light = { red: [210, 48, 31], amber: [221, 146, 0], green: [42, 146, 71] };
  const dark = { red: [238, 76, 57], amber: [240, 168, 28], green: [63, 180, 99] };
  const strong = (c) => (Math.max(...c) - Math.min(...c)) / 255;
  for (const set of [light, dark]) {
    for (const from of Object.values(set)) {
      for (const to of Object.values(set)) {
        assert.deepEqual(Page.tint(from, to, 0), from);
        assert.deepEqual(Page.tint(from, to, 1), to);
        for (let k = 0; k <= 1; k += 0.05) {
          const c = Page.tint(from, to, k);
          assert.ok(c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255), `${from} to ${to} at ${k}`);
          // as strong a colour as the weaker of the two, all the way
          assert.ok(strong(c) >= Math.min(strong(from), strong(to)) - 0.02, `${from} to ${to} at ${k}: ${c}`);
        }
      }
    }
    // from red to green it is amber on the way: more red and green in it than blue, and no less green than red by the middle
    const mid = Page.tint(set.red, set.green, 0.5);
    assert.ok(mid[0] > mid[2] && mid[1] > mid[2] && mid[1] >= mid[0] * 0.9, String(mid));
  }
  // (out of range is the nearer end)
  assert.deepEqual(Page.tint(light.red, light.green, -1), light.red);
  assert.deepEqual(Page.tint(light.red, light.green, 2), light.green);
});

test('the one light\'s colour leaves the ink it has on a red housing straight for its own', () => {
  assert.deepEqual(Page.mix([255, 255, 255], [210, 48, 31], 0), [255, 255, 255]);
  assert.deepEqual(Page.mix([255, 255, 255], [210, 48, 31], 1), [210, 48, 31]);
  assert.deepEqual(Page.mix([255, 255, 255], [210, 48, 31], 0.5), [233, 152, 143]);
  assert.deepEqual(Page.mix([26, 5, 2], [238, 76, 57], 2), [238, 76, 57]);
  // and a colour with no hue in it has no way round to go: it is mixed straight too
  assert.deepEqual(Page.tint([255, 255, 255], [42, 146, 71], 0.5), Page.mix([255, 255, 255], [42, 146, 71], 0.5));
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

test('whether a line has been looked at can be asked apart from whether it has a timer', () => {
  const at = Date.UTC(2027, 0, 1, 17);
  const lim = { percent: 100, resetsAt: at, span: 0 };
  assert.equal(Page.lookedAt(lim, undefined), false);
  assert.equal(Page.lookedAt(lim, at - 2 * 60 * 1000), true);
  assert.equal(Page.lookedAt(lim, at - 60 * 60 * 1000), false);
  assert.equal(Page.lookedAt(Object.assign({ looked: true }, lim), undefined), true);
  // with no reset there is no window it can have been looked at in
  assert.equal(Page.lookedAt({ percent: 100, resetsAt: null, span: 0 }, undefined), false);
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
