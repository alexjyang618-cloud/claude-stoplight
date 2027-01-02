const test = require('node:test');
const assert = require('node:assert/strict');
const { MOST, text, nextChange } = require('../lib/tip');

const bar = (label, percent) => ({ label, percent });
const claude = { name: 'Claude', bars: [bar('5h', 42), bar('Week', 61.4), bar('Fable', 20)] };
const codex = { name: 'Codex', bars: [bar('5h', 12), bar('Week', 33)] };

test('the state in a line, then a line of figures for each agent', () => {
  assert.equal(text({ name: 'Telltale', state: 'No sessions' }), 'Telltale: No sessions');
  assert.equal(text({ name: 'Telltale', state: 'Working', sessions: 1 }), 'Telltale: Working (1 session)');
  assert.equal(
    text({ name: 'Telltale', state: 'Needs you', sessions: 3, providers: [claude, codex] }),
    'Telltale: Needs you (3 sessions)\nClaude: 5h 42%, Week 61%, Fable 20%\nCodex: 5h 12%, Week 33%',
  );
});

test('an agent with no figures has no line, and a figure that is not a number is left out', () => {
  const none = { name: 'Codex', bars: [] };
  const odd = { name: 'Claude', bars: [bar('5h', null), bar('Week', 9)] };
  assert.equal(text({ name: 'Telltale', state: 'Ready', sessions: 2, providers: [none, odd] }), 'Telltale: Ready (2 sessions)\nClaude: Week 9%');
});

test('a note comes last', () => {
  assert.equal(text({ name: 'Telltale', state: 'Ready', providers: [codex], note: 'Notifications snoozed until 3:40 PM' }), 'Telltale: Ready\nCodex: 5h 12%, Week 33%\nNotifications snoozed until 3:40 PM');
});

test('it is never longer than Windows shows: the later figures go first, and then the note', () => {
  const many = (name) => ({ name, bars: [bar('5h', 100), bar('Week', 100), bar('Fable', 100), bar('Spend', 100)] });
  const note = 'Notifications snoozed until 12:40 PM';
  const full = text({ name: 'Telltale', state: 'Stopped on an error', sessions: 12, providers: [many('Claude'), many('Codex')], note });
  assert.ok(full.length <= MOST, full);
  assert.equal(full, 'Telltale: Stopped on an error (12 sessions)\nClaude: 5h 100%\nCodex: 5h 100%\nNotifications snoozed until 12:40 PM');
  const some = text({ name: 'Telltale', state: 'Working', sessions: 3, providers: [many('Claude'), many('Codex')], note });
  assert.equal(some, 'Telltale: Working (3 sessions)\nClaude: 5h 100%, Week 100%\nCodex: 5h 100%, Week 100%\nNotifications snoozed until 12:40 PM');
  const long = text({ name: 'Telltale', state: 'Stopped on an error', sessions: 12, providers: [many('Claude'), many('Codex')], note: note + ', and a good deal more that will not fit' });
  assert.ok(long.length <= MOST, long);
  assert.ok(!long.includes('snoozed'));
  assert.equal(long, 'Telltale: Stopped on an error (12 sessions)\nClaude: 5h 100%, Week 100%\nCodex: 5h 100%, Week 100%');
});

test('a window that has reset since it was read is nothing used, as on the panel', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const week = { label: 'Week', percent: 96, resetsAt: now + 60000 };
  const providers = [{ name: 'Claude', bars: [{ label: '5h', percent: 42, resetsAt: null }, week] }];
  const at = (t) => text({ name: 'Telltale', state: 'Ready', providers, now: t });
  assert.equal(at(now), 'Telltale: Ready\nClaude: 5h 42%, Week 96%');
  assert.equal(at(now + 60000), 'Telltale: Ready\nClaude: 5h 42%, Week 0%');
});

test('the next time the words change by the clock alone is the next reset', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const providers = [
    { name: 'Claude', bars: [{ resetsAt: now - 1 }, { resetsAt: now + 5000 }, { resetsAt: null }] },
    { name: 'Codex', bars: [{ resetsAt: now + 3000 }] },
  ];
  assert.equal(nextChange(providers, now), now + 3000);
  assert.equal(nextChange(providers, now + 10000), null);
  assert.equal(nextChange([], now), null);
});

test('a figure too old to go by is said with when it was read, as on the panel', () => {
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const when = (t) => `${Math.round((now - t) / MIN)}m back`;
  const say = (providers, more) => text(Object.assign({ name: 'Telltale', state: 'Ready', providers, now, when }, more));
  const five = { label: '5h', percent: 42, asOf: now - 2 * MIN, resetsAt: now + HOUR };
  const week = { label: 'Week', percent: 92, asOf: now - 2 * HOUR, resetsAt: now + 50 * HOUR };
  assert.equal(say([{ name: 'Claude', bars: [five] }]), 'Telltale: Ready\nClaude: 5h 42%');
  assert.equal(say([{ name: 'Claude', bars: [five, week] }]), 'Telltale: Ready\nClaude: 5h 42%, Week 92% (as of 120m back)');
  // by the oldest of them, and each agent's by its own
  const older = Object.assign({}, five, { asOf: now - 3 * HOUR });
  assert.equal(say([{ name: 'Claude', bars: [older, week] }, { name: 'Codex', bars: [five] }]), 'Telltale: Ready\nClaude: 5h 42%, Week 92% (as of 180m back)\nCodex: 5h 42%');
  // one that is full is as it was read until its window resets; with no reset to wait for, it is old
  const full = { label: 'Week', percent: 100, asOf: now - 2 * HOUR, resetsAt: now + 50 * HOUR };
  const cap = { label: 'Spend', percent: 100, asOf: now - 2 * HOUR, resetsAt: null };
  assert.equal(say([{ name: 'Codex', bars: [full] }]), 'Telltale: Ready\nCodex: Week 100%');
  assert.equal(say([{ name: 'Codex', bars: [cap] }]), 'Telltale: Ready\nCodex: Spend 100% (as of 120m back)');
  // one that has reset since is nothing used, and that is not an old figure
  assert.equal(say([{ name: 'Claude', bars: [Object.assign({}, week, { resetsAt: now - MIN })] }]), 'Telltale: Ready\nClaude: Week 0%');
  // only what is said counts: cut to each agent's first, a later figure's age is not told
  const long = say([{ name: 'Claude', bars: [five, week] }, { name: 'Codex', bars: [five, week] }], { state: 'Stopped on an error', sessions: 12, note: 'Notifications snoozed until 12:40 PM' });
  assert.equal(long, 'Telltale: Stopped on an error (12 sessions)\nClaude: 5h 42%\nCodex: 5h 42%\nNotifications snoozed until 12:40 PM');
  // and it still fits
  const all = say([{ name: 'Claude', bars: [older, week, week, week] }, { name: 'Codex', bars: [older, week, week, week] }], { state: 'Stopped on an error', sessions: 12, note: 'Notifications snoozed until 12:40 PM' });
  assert.ok(all.length <= MOST, all);
  assert.match(all, /Claude: 5h 42% \(as of 180m back\)/);
  // said as the panel says it: a time of day today, a day of the week otherwise
  const at = new Date(now - 2 * HOUR);
  const today = text({ name: 'Telltale', state: 'Ready', providers: [{ name: 'Claude', bars: [week] }], now });
  assert.equal(today, `Telltale: Ready\nClaude: Week 92% (as of ${at.toDateString() === new Date(now).toDateString() ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleDateString([], { weekday: 'short' })})`);
});

test('the words also change by the clock alone when a figure grows too old', () => {
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const bars = (...list) => [{ name: 'Claude', bars: list }];
  // read ten minutes ago: old in five, which is before its reset
  assert.equal(nextChange(bars({ percent: 40, asOf: now - 10 * MIN, resetsAt: now + HOUR }), now), now + 5 * MIN);
  // one that resets before it is old changes then; one already old, at its reset
  assert.equal(nextChange(bars({ percent: 40, asOf: now - 10 * MIN, resetsAt: now + 2 * MIN }), now), now + 2 * MIN);
  assert.equal(nextChange(bars({ percent: 40, asOf: now - HOUR, resetsAt: now + HOUR }), now), now + HOUR);
  // one that is full waits for its reset, and does not grow old before it
  assert.equal(nextChange(bars({ percent: 100, asOf: now - 10 * MIN, resetsAt: now + HOUR }), now), now + HOUR);
  // one with no reset grows old all the same
  assert.equal(nextChange(bars({ percent: 100, asOf: now - 10 * MIN, resetsAt: null }), now), now + 5 * MIN);
  assert.equal(nextChange(bars({ percent: 100, asOf: now - HOUR, resetsAt: null }), now), null);
});
