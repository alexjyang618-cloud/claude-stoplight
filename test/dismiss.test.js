const test = require('node:test');
const assert = require('node:assert/strict');
const dismiss = require('../lib/dismiss');

const BLOCKED = new Set(['permission_prompt', 'agent_needs_input']);
const NOW = Date.UTC(2026, 10, 29, 12);
const DAY = 24 * 60 * 60 * 1000;

test('a removed session comes back when it is put to use', () => {
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest']) {
    assert.equal(dismiss.wakes(event, {}, BLOCKED), true, event);
  }
  // Claude waiting on the user is worth showing whatever was removed
  assert.equal(dismiss.wakes('Notification', { notification_type: 'permission_prompt' }, BLOCKED), true);
});

test('and stays off through the tail of what it was doing', () => {
  for (const event of ['Stop', 'PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'SessionEnd', 'SomethingNew']) {
    assert.equal(dismiss.wakes(event, {}, BLOCKED), false, event);
  }
  // the idle notice arrives a minute after a turn ends
  assert.equal(dismiss.wakes('Notification', { notification_type: 'idle_prompt' }, BLOCKED), false);
  assert.equal(dismiss.wakes('Notification', null, BLOCKED), false);
});

test("Claude Code's record of it: only work taken up after the removal", () => {
  assert.equal(dismiss.activeSince({ status: 'idle', statusAt: NOW + 5 }, NOW), false);
  assert.equal(dismiss.activeSince({ status: 'busy', statusAt: NOW - 5 }, NOW), false); // as it was when removed
  assert.equal(dismiss.activeSince({ status: 'busy', statusAt: NOW + 5 }, NOW), true);
  assert.equal(dismiss.activeSince({ status: 'waiting', statusAt: NOW + 5 }, NOW), true);
  assert.equal(dismiss.activeSince({ status: 'waiting', waitingFor: 'approve Bash', statusAt: NOW + 5 }, NOW), true);
  // its turn ending with a command left running is the tail of what it was doing
  assert.equal(dismiss.activeSince({ status: 'shell', statusAt: NOW + 5 }, NOW), false);
  // and a menu the user opened themselves is not Claude at work, or waiting on them
  assert.equal(dismiss.activeSince({ status: 'waiting', waitingFor: 'dialog open', statusAt: NOW + 5 }, NOW), false);
  assert.equal(dismiss.activeSince({ status: null, statusAt: null }, NOW), false);
  assert.equal(dismiss.activeSince(undefined, NOW), false);
});

test('the list survives a restart, without what is old or malformed', () => {
  const saved = [
    ['a', NOW - 1000],
    ['old', NOW - 31 * DAY],
    ['future', NOW + DAY],
    ['', NOW],
    ['bad', 'yesterday'],
    'nonsense',
    [42, NOW],
  ];
  const map = dismiss.restore(saved, NOW);
  assert.deepEqual([...map], [['a', NOW - 1000], ['future', NOW]]);
  assert.deepEqual([...dismiss.restore(null, NOW)], []);
  assert.equal(dismiss.prune(map, NOW + 31 * DAY), true);
  assert.equal(map.size, 0);
  assert.equal(dismiss.prune(map, NOW), false);
});

test('a removed session stays off while its subagents finish, unless one needs the user', () => {
  const blocked = new Set(['permission_prompt']);
  const from = { agent_id: 'a1', agent_type: 'Explore' };
  assert.equal(dismiss.wakes('PreToolUse', from, blocked), false);
  assert.equal(dismiss.wakes('SubagentStart', from, blocked), false);
  assert.equal(dismiss.wakes('UserPromptSubmit', { prompt: '<task-notification>\n<task-id>a1' }, blocked), false);
  assert.equal(dismiss.wakes('PermissionRequest', from, blocked), true);
  assert.equal(dismiss.wakes('UserPromptSubmit', { prompt: 'go on' }, blocked), true);
});

test('a session that has sat unused long enough is put away; one with something to show never is', () => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const s = (extra) => Object.assign({ state: 'ready', since: now - 5 * HOUR, lastEvent: now - 5 * HOUR, unreadAt: null, bg: null, registryOnly: false }, extra);
  const all = new Map([
    ['idle', s()],
    ['used lately', s({ lastEvent: now - 10 * 60 * 1000 })],
    ['working', s({ state: 'working' })],
    ['waiting', s({ state: 'permission' })],
    ['not looked at', s({ unreadAt: now - 5 * HOUR })],
    ['a server running', s({ bg: ['npm run dev'] })],
    // found a minute ago, in Claude Code's list as idle since yesterday
    ['found idle', s({ registryOnly: true, since: now - 30 * HOUR, lastEvent: now - 60 * 1000 })],
    ['found fresh', s({ registryOnly: true, since: now - 60 * 1000, lastEvent: now - 60 * 1000 })],
  ]);
  assert.deepEqual(dismiss.idle(all, 4, now), ['idle', 'found idle']);
  assert.deepEqual(dismiss.idle(all, 6, now), ['found idle']);
  // never, unless asked
  assert.deepEqual(dismiss.idle(all, 0, now), []);
  assert.deepEqual(dismiss.idle(all, undefined, now), []);
  assert.deepEqual(dismiss.idle(new Map(), 4, now), []);
});

test('nothing is put away before what it is doing has been looked at', () => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  // as they were left when the widget was shut, three hours ago
  const s = (provider) => ({ provider, state: 'ready', since: now - 3 * HOUR, lastEvent: now - 3 * HOUR, unreadAt: null, bg: null, registryOnly: false });
  const all = new Map([
    ['a', s('claude')],
    ['b', s('codex')],
  ]);
  assert.deepEqual(dismiss.idle(all, 1, now, {}), []);
  assert.deepEqual(dismiss.idle(all, 1, now, { claude: true }), ['a']);
  assert.deepEqual(dismiss.idle(all, 1, now, { codex: true }), ['b']);
});

test('an event of a hidden session ends it, brings it back, or is only taken into the copy kept of it', () => {
  const at = (event, when) => dismiss.hidden(event, {}, BLOCKED, when);
  assert.equal(at('SessionEnd'), 'end');
  assert.equal(at('UserPromptSubmit'), 'wake');
  assert.equal(at('Stop'), 'keep');
  assert.equal(at('PostToolUse'), 'keep');
  // read from a Codex file after the fact: put to use only if that was after it was hidden
  assert.equal(at('UserPromptSubmit', { replay: true, at: NOW - 1, removedAt: NOW }), 'keep');
  assert.equal(at('UserPromptSubmit', { replay: true, at: NOW + 1, removedAt: NOW }), 'wake');
  assert.equal(at('Stop', { replay: true, at: NOW + 1, removedAt: NOW }), 'keep');
  // one read as it is written is news, whatever the line says of when
  assert.equal(at('PreToolUse', { replay: false, at: NOW - 1, removedAt: NOW }), 'wake');
});

test('a session hidden before the clock was put back is still put to use by what is written after', () => {
  const HOUR = 60 * 60 * 1000;
  // (as main.js asks of a line of a hidden Codex session: `history`, it is read over; else it is read as it is written)
  const comes = (event, at, removedAt, now, history) => dismiss.hidden(event, {}, BLOCKED, { replay: dismiss.weighed(removedAt, now, history), at, removedAt });
  // Hidden at noon, and the clock then put back an hour: a prompt typed ten
  // minutes on is dated 11:10, and so is every line of the next hour.
  const now = NOW - HOUR + 10 * 60 * 1000;
  assert.equal(comes('UserPromptSubmit', now - 500, NOW, now, false), 'wake');
  assert.equal(comes('PermissionRequest', now, NOW, now, false), 'wake');
  assert.equal(comes('PostToolUse', now, NOW, now, false), 'keep');
  // what is read over as history is not known to be later, and the session stays as it was left
  assert.equal(comes('UserPromptSubmit', now - 500, NOW, now, true), 'keep');
  // with the clock as it was, a line is weighed by when it was written, however it is read
  assert.equal(comes('PreToolUse', NOW + 900, NOW + 1000, NOW + 2000, false), 'keep');
  assert.equal(comes('PreToolUse', NOW + 1100, NOW + 1000, NOW + 2000, false), 'wake');
  assert.equal(comes('PreToolUse', NOW + 1100, NOW + 1000, NOW + 2000, true), 'wake');
});
