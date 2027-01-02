const { test } = require('node:test');
const assert = require('node:assert');

const limits = require('../lib/limits');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

const reading = (key, percent, resetsIn, extra) => Object.assign({ key, label: key === 'session' ? '5h' : key === 'weekly' ? 'Week' : 'Fable', percent, resetsAt: NOW + resetsIn, asOf: NOW }, extra);
const by = (...list) => Object.fromEntries(list.map((r) => [r.key, r]));

test('a limit below the first mark is not worth a word', () => {
  const memory = limits.createMemory();
  const r = limits.check(by(reading('session', 79, 2 * HOUR)), memory, NOW);
  assert.deepStrictEqual(r.list, []);
  assert.strictEqual(r.next, null);
  assert.strictEqual(memory.session.peak, 79);
});

test('each mark is said once in a window, with what is left and when it resets', () => {
  const memory = limits.createMemory();
  let r = limits.check(by(reading('session', 82, 2 * HOUR + 20 * MIN)), memory, NOW);
  assert.deepStrictEqual(r.list, [{ key: 'session', kind: 'near', title: '5-hour limit: 82% used', body: '18% is left. It resets in 2h 20m.' }]);
  assert.strictEqual(limits.check(by(reading('session', 85, 2 * HOUR + 20 * MIN)), memory, NOW + MIN).list.length, 0);
  r = limits.check(by(reading('session', 96, 2 * HOUR + 20 * MIN)), memory, NOW + 2 * MIN);
  assert.strictEqual(r.list.length, 1);
  assert.match(r.list[0].title, /96% used/);
  assert.strictEqual(limits.check(by(reading('session', 100, 2 * HOUR + 20 * MIN)), memory, NOW + 3 * MIN).list.length, 0);
});

test('a limit first seen past both marks is said once, not twice', () => {
  const memory = limits.createMemory();
  const r = limits.check(by(reading('weekly', 100, 3 * 24 * HOUR + 4 * HOUR)), memory, NOW);
  assert.deepStrictEqual(r.list, [{ key: 'weekly', kind: 'near', title: 'Weekly limit: 100% used', body: 'It resets in 3d 4h.' }]);
});

test('the top model\'s limit is named after the model', () => {
  const r = limits.check(by(reading('model', 81, HOUR)), limits.createMemory(), NOW);
  assert.strictEqual(r.list[0].title, 'Weekly Fable limit: 81% used');
});

test('a further limit is named with its window where it has more than one', () => {
  const further = (key, window, resetsIn) => reading(key, 81, resetsIn, { id: `codex:${key}`, label: 'GPT 5.3 Co', title: `GPT 5.3 Co ${window}`, who: 'Codex' });
  const r = limits.check([further('codex_x:session', '5h', HOUR), further('codex_x:weekly', 'Week', 50 * HOUR)], limits.createMemory(), NOW);
  assert.deepStrictEqual(r.list.map((a) => a.title), ['Codex GPT 5.3 Co 5h limit: 81% used', 'Codex GPT 5.3 Co Week limit: 81% used']);
});

test('a window nearly used up is said to have reset when its time comes, with nothing new read', () => {
  const memory = limits.createMemory();
  let r = limits.check(by(reading('session', 93, 40 * MIN)), memory, NOW);
  assert.strictEqual(r.next, NOW + 40 * MIN);
  // nothing yet a minute before
  r = limits.check({}, memory, NOW + 39 * MIN);
  assert.deepStrictEqual(r.list, []);
  assert.strictEqual(r.next, NOW + 40 * MIN);
  r = limits.check({}, memory, NOW + 40 * MIN + 1000);
  assert.deepStrictEqual(r.list, [{ key: 'session', kind: 'reset', title: '5-hour limit has reset', body: 'You had used 93% of it.' }]);
  assert.strictEqual(r.next, null);
  // and only once
  assert.deepStrictEqual(limits.check({}, memory, NOW + 41 * MIN).list, []);
});

test('a window that was not nearly used up resets without a word', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 85, 40 * MIN)), memory, NOW);
  const r = limits.check({}, memory, NOW + 41 * MIN);
  assert.deepStrictEqual(r.list, []);
  assert.strictEqual(r.changed, true);
  // (and nothing is kept of a window that is over: the next figure starts afresh)
  assert.deepStrictEqual(memory, {});
});

test('nothing is kept of a window that is over, so a limit that is never read again leaves nothing behind', () => {
  const memory = limits.createMemory();
  const spark = (percent, resetsIn, at) => [{ key: 'spark:weekly', id: 'codex:spark:weekly', label: 'Spark', percent, resetsAt: NOW + resetsIn, asOf: at }];
  limits.check(spark(96, HOUR, NOW), memory, NOW);
  assert.deepStrictEqual(limits.check([], memory, NOW + HOUR + MIN).list.map((a) => a.kind), ['reset']);
  assert.deepStrictEqual(memory, {});
  // read again in a later window, it is warned of as anything first seen is
  assert.deepStrictEqual(limits.check(spark(82, 9 * HOUR, NOW + 2 * HOUR), memory, NOW + 2 * HOUR).list.map((a) => a.kind), ['near']);
  assert.strictEqual(memory['codex:spark:weekly'].told, 80);
  // what older versions kept of such windows is not brought back, and what still says something is
  assert.deepStrictEqual(limits.restore({ old: { name: 'old limit', window: null, peak: 0, told: 0 }, spend: { name: 'spend limit', window: null, peak: 85, told: 80 }, weekly: { name: 'weekly limit', window: NOW + HOUR, peak: 0, told: 0 } }), {
    spend: { name: 'spend limit', window: null, peak: 85, told: 80 },
    weekly: { name: 'weekly limit', window: NOW + HOUR, peak: 0, told: 0 },
  });
});

test('a reset found out about hours late (the computer was asleep) is not news', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 99, 40 * MIN)), memory, NOW);
  assert.deepStrictEqual(limits.check({}, memory, NOW + 40 * MIN + limits.LATE_MS).list, []);
});

test('a new window starts the marks again', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 96, 40 * MIN)), memory, NOW);
  // read again in the next window, before the clock check has run
  const later = NOW + 50 * MIN;
  const next = { key: 'session', label: '5h', percent: 81, resetsAt: later + 4 * HOUR, asOf: later };
  const r = limits.check(by(next), memory, later);
  assert.deepStrictEqual(r.list.map((a) => a.kind), ['reset', 'near']);
  assert.strictEqual(memory.session.told, 80);
});

test('a reset time reported a little differently is the same window', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 82, 2 * HOUR)), memory, NOW);
  const r = limits.check(by(reading('session', 83, 2 * HOUR + 2 * MIN)), memory, NOW + MIN);
  assert.deepStrictEqual(r.list, []);
});

test('reset times five minutes apart are one window, as they are for the figures, and a millisecond more are two', () => {
  const { SAME_WINDOW_MS } = require('../lib/usage');
  assert.strictEqual(SAME_WINDOW_MS, 5 * MIN);
  const again = (apart) => {
    const memory = limits.createMemory();
    limits.check(by(reading('session', 82, 2 * HOUR)), memory, NOW);
    return limits.check(by(reading('session', 83, 2 * HOUR + apart)), memory, NOW + MIN).list.map((a) => a.kind);
  };
  assert.deepStrictEqual(again(SAME_WINDOW_MS), []);
  assert.deepStrictEqual(again(-SAME_WINDOW_MS), []);
  assert.deepStrictEqual(again(SAME_WINDOW_MS + 1), ['near']);
  assert.deepStrictEqual(again(-SAME_WINDOW_MS - 1), ['near']);
});

test('an old figure, and one whose window has passed, say nothing', () => {
  const memory = limits.createMemory();
  assert.deepStrictEqual(limits.check(by(reading('session', 99, HOUR, { asOf: NOW - limits.FRESH_MS - 1 })), memory, NOW).list, []);
  assert.deepStrictEqual(limits.check(by(reading('session', 99, -MIN)), memory, NOW).list, []);
  assert.deepStrictEqual(limits.check(by({ key: 'session', label: '5h', percent: 99, resetsAt: null, asOf: NOW }), memory, NOW).list, []);
  assert.deepStrictEqual(memory, {});
});

test('what has been said survives a restart, and nonsense on disk does not', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 96, HOUR)), memory, NOW);
  const back = limits.restore(JSON.parse(JSON.stringify(memory)));
  assert.deepStrictEqual(back, memory);
  assert.deepStrictEqual(limits.check(by(reading('session', 97, HOUR)), back, NOW + MIN).list, []);
  assert.deepStrictEqual(limits.restore(null), {});
  assert.deepStrictEqual(limits.restore({ session: 3, 'x y': { name: 'a' }, weekly: { name: 'weekly limit', window: 'soon', peak: 400, told: -1 } }), {
    weekly: { name: 'weekly limit', window: null, peak: 100, told: 0 },
  });
});

test("with two agents' limits, each says whose it is, and each is remembered apart", () => {
  const memory = limits.createMemory();
  const list = [
    reading('session', 82, 2 * HOUR, { who: 'Claude' }),
    reading('session', 96, 3 * HOUR, { who: 'Codex', id: 'codex:session' }),
    reading('monthly', 85, 240 * HOUR, { who: 'Codex', id: 'codex:monthly', label: 'Month' }),
  ];
  const r = limits.check(list, memory, NOW);
  assert.deepStrictEqual(r.list.map((a) => a.title), ['Claude 5-hour limit: 82% used', 'Codex 5-hour limit: 96% used', 'Codex monthly limit: 85% used']);
  assert.deepStrictEqual(Object.keys(memory).sort(), ['codex:monthly', 'codex:session', 'session']);
  assert.deepStrictEqual(limits.check(list, memory, NOW + MIN).list, []);
  // what is remembered of each survives being saved, by the name it was saved under
  const back = limits.restore(JSON.parse(JSON.stringify(memory)));
  assert.strictEqual(back['codex:session'].told, 95);
  assert.strictEqual(back.session.told, 80);
  // and when Codex's has reset, it is Codex's that is said to have
  const later = limits.check([], back, NOW + 3 * HOUR + MIN);
  assert.deepStrictEqual(later.list.map((a) => a.title), ['Codex 5-hour limit has reset']);
});

test('a limit that is a model\'s, or of a length with no name, goes by its label', () => {
  const memory = limits.createMemory();
  const r = limits.check([{ key: 'spark:weekly', id: 'codex:spark:weekly', label: 'Spark', percent: 81, resetsAt: NOW + HOUR, asOf: NOW }, { key: 'w720', id: 'codex:w720', label: '12h', percent: 97, resetsAt: NOW + HOUR, asOf: NOW }], memory, NOW);
  assert.deepStrictEqual(r.list.map((a) => a.title), ['Spark limit: 81% used', '12h limit: 97% used']);
});

test('an agent that is no longer followed is not said to have reset', () => {
  const memory = limits.createMemory();
  const list = [reading('session', 96, HOUR, { id: 'codex:session' }), reading('weekly', 96, HOUR)];
  limits.check(list, memory, NOW);
  // Codex turned off: its figures are no longer passed, and nor is it followed
  const r = limits.check([], memory, NOW + MIN, ['claude']);
  assert.strictEqual(r.next, NOW + HOUR);
  assert.deepStrictEqual(limits.check([], memory, NOW + HOUR + MIN, ['claude']).list.map((a) => a.key), ['weekly']);
  // and it is not saved up for when the agent is followed again
  assert.deepStrictEqual(limits.check([], memory, NOW + HOUR + 2 * MIN).list, []);
  // with nothing of a followed agent's due, there is nothing to wait for
  const only = limits.createMemory();
  limits.check([list[0]], only, NOW);
  assert.strictEqual(limits.check([], only, NOW + MIN, ['claude']).next, null);
});

test('a limit that is no more is not said to have reset', () => {
  const held = (list) => list.map((r) => r.id || r.key);
  const memory = limits.createMemory();
  const all = [reading('model', 96, HOUR), reading('weekly', 96, HOUR), reading('spark:weekly', 96, HOUR, { id: 'codex:spark:weekly', label: 'Spark' })];
  assert.strictEqual(limits.check(all, memory, NOW).list.length, 3);
  assert.strictEqual(limits.retire(memory, held(all)), false);
  // another plan: the endpoint's next answer has no limit for the model, and Codex's no Spark
  const left = [all[1]];
  assert.strictEqual(limits.retire(memory, held(left)), true);
  assert.strictEqual(limits.retire(memory, held(left)), false);
  // the week is still waited for, and it alone is told of
  let r = limits.check(left, memory, NOW + MIN);
  assert.strictEqual(r.next, NOW + HOUR);
  r = limits.check(left, memory, NOW + HOUR + MIN);
  assert.deepStrictEqual(r.list.map((a) => a.title), ['Weekly limit has reset']);
  // One gone for a moment and back in the same window is not warned of again,
  // and is said to have reset after all.
  const flap = limits.createMemory();
  const week = [reading('weekly', 96, HOUR, { id: 'codex:weekly' })];
  limits.check(week, flap, NOW);
  assert.strictEqual(limits.retire(flap, []), true);
  assert.deepStrictEqual(limits.check(week, flap, NOW + MIN).list, []);
  assert.deepStrictEqual(limits.check([], flap, NOW + HOUR + MIN).list.map((a) => a.kind), ['reset']);
  // (of an agent that is not followed nothing is held, and nothing is made of that here)
  const off = limits.createMemory();
  limits.check(week, off, NOW);
  assert.strictEqual(limits.retire(off, [], ['claude']), false);
  assert.strictEqual(off['codex:weekly'].peak, 96);
});

test('a reset time put back a little, read just after the old one passed, is not a reset', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('session', 95, HOUR)), memory, NOW);
  const at = NOW + HOUR + 1000;
  const revised = reading('session', 95, HOUR + 2 * MIN, { asOf: at });
  const r = limits.check(by(revised), memory, at);
  assert.deepStrictEqual(r.list, []);
  assert.strictEqual(r.next, revised.resetsAt);
  assert.deepStrictEqual(limits.check({}, memory, revised.resetsAt + 1000).list.map((a) => a.kind), ['reset']);
});

test('a limit with no reset time is warned of too, once until it has fallen back', () => {
  const memory = limits.createMemory();
  const spend = (percent, extra) => [Object.assign({ key: 'spend', label: 'Spend', percent, resetsAt: null, asOf: NOW }, extra)];
  let r = limits.check(spend(85), memory, NOW);
  assert.deepStrictEqual(r.list, [{ key: 'spend', kind: 'near', title: 'Spend limit: 85% used', body: '15% is left.' }]);
  assert.strictEqual(r.next, null);
  assert.deepStrictEqual(limits.check(spend(86), memory, NOW + MIN).list, []);
  assert.deepStrictEqual(limits.check(spend(100), memory, NOW + 2 * MIN).list.map((a) => [a.title, a.body]), [['Spend limit: 100% used', 'None of it is left.']]);
  // what was said survives a restart
  const back = limits.restore(JSON.parse(JSON.stringify(memory)));
  assert.deepStrictEqual(limits.check(spend(100), back, NOW + 3 * MIN).list, []);
  // a little less (the limit raised, say) is not a new start; back under the first mark is
  assert.deepStrictEqual(limits.check(spend(90), back, NOW + 4 * MIN).list, []);
  assert.deepStrictEqual(limits.check(spend(96), back, NOW + 5 * MIN).list, []);
  assert.deepStrictEqual(limits.check(spend(3), back, NOW + 6 * MIN).list, []);
  assert.deepStrictEqual(limits.check(spend(81), back, NOW + 7 * MIN).list.length, 1);
});

test('a limit that gains or loses its reset time does not say the same mark again', () => {
  const memory = limits.createMemory();
  const open = { key: 'spend', label: 'Spend', percent: 85, resetsAt: null, asOf: NOW };
  const dated = Object.assign({}, open, { resetsAt: NOW + HOUR });
  assert.strictEqual(limits.check([open], memory, NOW).list.length, 1);
  assert.deepStrictEqual(limits.check([dated], memory, NOW).list, []);
  assert.deepStrictEqual(limits.check([open], memory, NOW).list, []);
  assert.deepStrictEqual(limits.check([dated], memory, NOW).list, []);
});

test("that a used-up limit's line has been looked at is kept with its window, across a restart, and not into the next", () => {
  const memory = limits.createMemory();
  const ends = NOW + 2 * HOUR;
  limits.check(by(reading('session', 100, 2 * HOUR)), memory, NOW);
  assert.strictEqual(limits.looked(memory, 'session', ends), false);
  // looked at: news once
  assert.strictEqual(limits.look(memory, 'session', ends), true);
  assert.strictEqual(limits.look(memory, 'session', ends), false);
  assert.strictEqual(limits.looked(memory, 'session', ends), true);
  // (a reset time said a little differently is the same window)
  assert.strictEqual(limits.looked(memory, 'session', ends + 2 * MIN), true);
  // nothing read since, and a restart: still so, and nothing is said twice
  const back = limits.restore(JSON.parse(JSON.stringify(memory)));
  assert.deepStrictEqual(back, memory);
  assert.strictEqual(limits.looked(back, 'session', ends), true);
  assert.deepStrictEqual(limits.check({}, back, NOW + HOUR).list, []);
  assert.strictEqual(limits.looked(back, 'session', ends), true);
  // the window over, it is forgotten: the next one used up is news again
  limits.check({}, back, ends + 1000);
  assert.strictEqual(back.session, undefined);
  limits.check(by(reading('session', 100, 7 * HOUR, { asOf: ends + 2 * HOUR })), back, ends + 2 * HOUR);
  assert.strictEqual(limits.looked(back, 'session', NOW + 7 * HOUR), false);
  assert.strictEqual(limits.looked(back, 'session', ends), false);
});

test('a newer window read before the old one has passed is not one that was looked at', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('weekly', 100, 2 * HOUR)), memory, NOW);
  limits.look(memory, 'weekly', NOW + 2 * HOUR);
  // (main asks before it has taken the new reading in, and after)
  assert.strictEqual(limits.looked(memory, 'weekly', NOW + 170 * HOUR), false);
  limits.check(by(reading('weekly', 100, 170 * HOUR)), memory, NOW + MIN);
  assert.strictEqual(limits.looked(memory, 'weekly', NOW + 170 * HOUR), false);
});

test('a limit already used up when its figure was first read, and read long ago, can be looked at too', () => {
  const memory = limits.createMemory();
  const old = reading('weekly', 100, 50 * HOUR, { asOf: NOW - HOUR });
  // nothing is said of it: it is too old a figure to be news
  const first = limits.check(by(old), memory, NOW);
  assert.deepStrictEqual([first.list, first.next, first.changed], [[], null, true]);
  assert.strictEqual(limits.look(memory, 'weekly', NOW + 50 * HOUR), true);
  // nor is there anything more to write down at the next look
  assert.strictEqual(limits.check(by(old), memory, NOW + MIN).changed, false);
  const back = limits.restore(JSON.parse(JSON.stringify(memory)));
  limits.check(by(old), back, NOW + 2 * MIN);
  assert.strictEqual(limits.looked(back, 'weekly', NOW + 50 * HOUR), true);
  // read again lately, it is news as it would have been, and still looked at
  const again = limits.check(by(reading('weekly', 100, 50 * HOUR, { asOf: NOW + 3 * MIN })), back, NOW + 3 * MIN);
  assert.deepStrictEqual(again.list.map((n) => n.kind), ['near']);
  assert.strictEqual(limits.looked(back, 'weekly', NOW + 50 * HOUR), true);
  // one never read again says nothing when its window ends, and is forgotten
  const over = limits.check({}, memory, NOW + 50 * HOUR + 1000);
  assert.deepStrictEqual(over.list, []);
  assert.deepStrictEqual(memory, {});
  // an old figure that is not full, or whose window is over, or that has none, is as it was
  const none = limits.createMemory();
  limits.check([reading('session', 97, HOUR, { asOf: NOW - HOUR }), reading('weekly', 100, -HOUR, { asOf: NOW - 2 * HOUR }), reading('spend', 100, 0, { resetsAt: null, asOf: NOW - HOUR })], none, NOW);
  assert.deepStrictEqual(none, {});
});

test('a limit remembered with no reset time, and then read long ago as used up with one, can be looked at too', () => {
  const memory = limits.createMemory();
  const spend = (extra) => Object.assign({ key: 'spend', label: 'Spend', percent: 100, resetsAt: null, asOf: NOW }, extra);
  // warned of while it had no reset time
  assert.strictEqual(limits.check([spend()], memory, NOW).list.length, 1);
  assert.strictEqual(memory.spend.window, null);
  // a start much later: its figure has a reset time now, and is too old to be news
  const back = limits.restore(JSON.parse(JSON.stringify(memory)));
  const old = spend({ resetsAt: NOW + 50 * HOUR, asOf: NOW + HOUR });
  const first = limits.check([old], back, NOW + 2 * HOUR);
  assert.deepStrictEqual(first.list, []);
  // It was warned of as nearly used up, and now has a time to reset at: that
  // is when it is to be looked at again, from this very look, and not from
  // whichever comes next.
  assert.strictEqual(first.next, NOW + 50 * HOUR);
  assert.strictEqual(limits.look(back, 'spend', NOW + 50 * HOUR), true);
  assert.strictEqual(limits.looked(limits.restore(JSON.parse(JSON.stringify(back))), 'spend', NOW + 50 * HOUR), true);
  // what was said of it stands: nothing more to write down, and nothing said twice once it is read afresh
  assert.deepStrictEqual([back.spend.peak, back.spend.told], [100, 95]);
  assert.strictEqual(limits.check([old], back, NOW + 2 * HOUR + MIN).changed, false);
  assert.deepStrictEqual(limits.check([spend({ resetsAt: NOW + 50 * HOUR, asOf: NOW + 3 * HOUR })], back, NOW + 3 * HOUR).list, []);
  // and at that time it is said to have reset, with nothing read since
  assert.deepStrictEqual(limits.check([], back, NOW + 50 * HOUR).list.map((n) => n.kind), ['reset']);
  // (one that was never near being used up is given its window and no look to come)
  const low = limits.createMemory();
  limits.check([spend({ percent: 80 })], low, NOW);
  low.spend.peak = 80;
  assert.strictEqual(limits.check([old], low, NOW + 2 * HOUR).next, null);
});

test('an old figure that is full takes nothing from what is known of its window', () => {
  const memory = limits.createMemory();
  limits.check(by(reading('weekly', 100, 50 * HOUR)), memory, NOW);
  limits.look(memory, 'weekly', NOW + 50 * HOUR);
  const was = JSON.parse(JSON.stringify(memory));
  limits.check(by(reading('weekly', 100, 50 * HOUR)), memory, NOW + 2 * HOUR);
  assert.deepStrictEqual(memory, was);
});

test('a look is kept only with a window that is remembered, and each agent\'s apart', () => {
  const memory = limits.createMemory();
  assert.strictEqual(limits.look(memory, 'session', NOW + HOUR), false);
  assert.deepStrictEqual(memory, {});
  limits.check([reading('session', 100, HOUR), reading('session', 100, 3 * HOUR, { id: 'codex:session', who: 'Codex' })], memory, NOW);
  // not of another window, nor with no reset time, nor with nonsense for one
  assert.strictEqual(limits.look(memory, 'session', NOW + 4 * HOUR), false);
  assert.strictEqual(limits.look(memory, 'session', null), false);
  assert.strictEqual(limits.look(memory, 'session', NaN), false);
  assert.strictEqual(limits.look(memory, 'codex:session', NOW + 3 * HOUR), true);
  assert.strictEqual(limits.looked(memory, 'codex:session', NOW + 3 * HOUR), true);
  assert.strictEqual(limits.looked(memory, 'session', NOW + HOUR), false);
  // and nonsense on disk is not a look
  assert.strictEqual(limits.restore({ session: { name: 'x', window: 0, peak: 0, told: 0, looked: true } }).session, undefined);
  assert.strictEqual(limits.restore({ session: { name: 'x', window: 0, peak: 40, told: 0, looked: true } }).session.looked, undefined);
  assert.strictEqual(limits.restore({ session: { name: 'x', window: NOW, peak: 0, told: 0, looked: 'yes' } }).session.looked, undefined);
});
