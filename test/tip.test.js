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
