const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/sessions');
const A = require('../lib/alerts');
const { shortcutOf } = require('../lib/shortcut');

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.UTC(2026, 11, 22, 9, 0, 0);
const CONFIG = { notify: true, notifyAfterSec: 30, notifyDone: true };

const play = (...events) => {
  let s = null;
  for (const [at, event, payload] of events) s = (S.onEvent(s, event, Object.assign({ cwd: 'C:\\dev\\api' }, payload), T0 + at) || { session: s }).session;
  return s;
};
const ask = { tool_name: 'Bash', tool_input: { command: 'npm publish' } };
const look = (s, now, extra) =>
  A.wanted([['x', s]], Object.assign({ names: new Map([['x', 'api']]), config: CONFIG, up: new Set(), now: T0 + now, snoozeUntil: 0 }, extra));

test('a wait is notified once it has lasted, and for as long as it does', () => {
  const s = play([0, 'UserPromptSubmit'], [10 * SEC, 'PermissionRequest', ask]);
  assert.deepEqual(look(s, 20 * SEC), { list: [], next: T0 + 40 * SEC });
  const [a] = look(s, 40 * SEC).list;
  assert.deepEqual([a.kind, a.title, a.body], ['wait', 'api needs you', 'Bash: npm publish']);
  assert.equal(look(s, 60 * MIN).list[0].key, a.key);
  assert.deepEqual(look(s, 60 * MIN, { config: Object.assign({}, CONFIG, { notify: false }) }).list, []);
  const answered = S.onEvent(s, 'PostToolUse', { tool_name: 'Bash' }, T0 + 61 * MIN).session;
  assert.deepEqual(look(answered, 61 * MIN).list, []);
});

test('a question and a plan in their own words', () => {
  const q = play([0, 'UserPromptSubmit'], [0, 'PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which port?' }] } }]);
  assert.deepEqual([look(q, MIN).list[0].title, look(q, MIN).list[0].body], ['api has a question', 'Which port?']);
  const p = play([0, 'UserPromptSubmit'], [0, 'PermissionRequest', { tool_name: 'ExitPlanMode' }]);
  assert.equal(look(p, MIN).list[0].body, 'A plan to review');
});

test('a long turn that finishes is notified with what it ended on; a short one is not', () => {
  const long = play([0, 'UserPromptSubmit'], [5 * MIN, 'Stop', { background_tasks: [], last_assistant_message: '**Done.** All 12 tests pass.' }]);
  const [a] = look(long, 5 * MIN).list;
  assert.deepEqual([a.kind, a.title, a.body], ['done', 'api finished', 'Done. All 12 tests pass.']);
  assert.deepEqual(look(play([0, 'UserPromptSubmit'], [20 * SEC, 'Stop', { background_tasks: [] }]), 20 * SEC).list, []);
  assert.deepEqual(look(long, 5 * MIN, { config: Object.assign({}, CONFIG, { notifyDone: false }) }).list, []);
  // it stays up until it is looked at
  assert.equal(look(long, 50 * MIN, { up: new Set([a.key]) }).list.length, 1);
  long.unreadAt = null;
  assert.deepEqual(look(long, 5 * MIN, { up: new Set([a.key]) }).list, []);
});

test('a notification of a wait is told from one of a result by its key', () => {
  // (main.js leaves those of waits up while a request from before a restart is still to be found)
  const waiting = play([0, 'UserPromptSubmit'], [10 * SEC, 'PermissionRequest', ask]);
  const done = play([0, 'UserPromptSubmit'], [5 * MIN, 'Stop', { background_tasks: [] }]);
  assert.equal(A.isWait(look(waiting, 40 * SEC).list[0].key), true);
  assert.equal(A.isWait(look(done, 5 * MIN).list[0].key), false);
});

test('a turn is not finished while its subagents are at work', () => {
  const s = play([0, 'UserPromptSubmit'], [5 * MIN, 'Stop', { background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', agent_type: 'Explore' }] }]);
  assert.deepEqual(look(s, 5 * MIN).list, []);
});

test('any turn that ends in an error is notified', () => {
  const s = play([0, 'UserPromptSubmit'], [3 * SEC, 'StopFailure', { error: 'rate_limit' }]);
  assert.deepEqual([look(s, 3 * SEC).list[0].title, look(s, 3 * SEC).list[0].body], ['api stopped', 'The turn ended in an error: rate limit.']);
});

test('while snoozed nothing is up; after it a wait still counts, and an old result does not', () => {
  const wait = play([0, 'UserPromptSubmit'], [0, 'PermissionRequest', ask]);
  const done = play([0, 'UserPromptSubmit'], [5 * MIN, 'Stop', { background_tasks: [] }]);
  const snoozeUntil = T0 + 60 * MIN;
  assert.deepEqual(look(wait, 10 * MIN, { snoozeUntil }), { list: [], next: snoozeUntil });
  assert.equal(look(wait, 60 * MIN, { snoozeUntil }).list.length, 1);
  assert.deepEqual(look(done, 60 * MIN, { snoozeUntil }).list, []);
});

test('the shortcut goes to the longest wait, then what stopped, then what finished, and round again', () => {
  const list = [
    ['ready', play([0, 'SessionStart', { source: 'startup' }])],
    ['done', play([0, 'UserPromptSubmit'], [10, 'Stop', { background_tasks: [] }])],
    ['stopped', play([0, 'UserPromptSubmit'], [20, 'StopFailure', { error: 'server_error' }])],
    ['late', play([0, 'UserPromptSubmit'], [50, 'PermissionRequest', ask])],
    ['early', play([0, 'UserPromptSubmit'], [40, 'PermissionRequest', ask])],
    ['busy', play([0, 'UserPromptSubmit'])],
  ];
  const visited = [];
  for (let last = null; visited.length < 5; ) visited.push((last = S.nextToVisit(list, last)).id);
  assert.deepEqual(visited, ['early', 'late', 'stopped', 'done', 'early']);
  assert.equal(S.nextToVisit([list[0], list[5]], null), null);
});

test('one that going to it has marked as seen does not start the round over', () => {
  const waiting = (id, since) => [id, Object.assign(S.blank(since), { state: 'permission', since })];
  const done = (id, unreadAt) => [id, Object.assign(S.blank(unreadAt), { unreadAt })];
  const list = [waiting('first', 1000), waiting('second', 2000), done('older', 100), done('newer', 500)];
  const visited = [];
  for (let last = null; visited.length < 6; ) {
    last = S.nextToVisit(list, last);
    visited.push(last.id);
    // as main.js does once its window is in front
    for (const [id, s] of list) if (id === last.id) s.unreadAt = null;
  }
  assert.deepEqual(visited, ['first', 'second', 'older', 'newer', 'first', 'second']);
});

test('a shortcut must hold a key down, and be one Electron knows', () => {
  for (const ok of ['Control+Alt+J', 'Super+F12', 'Control+Shift+Space', 'Alt+PageUp', '']) assert.equal(shortcutOf(ok, 'x'), ok);
  for (const bad of ['J', 'Shift+J', 'Control+', 'Control+Control+J', 'Control+j', 'Control+Escape', null, 7, 'Control+Alt']) assert.equal(shortcutOf(bad, 'x'), 'x', String(bad));
});
