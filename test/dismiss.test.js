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
