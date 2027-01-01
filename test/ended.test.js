const test = require('node:test');
const assert = require('node:assert/strict');
const ended = require('../lib/ended');
const sessions = require('../lib/sessions');

const SEC = 1000;
const NOW = Date.UTC(2026, 11, 31, 12);
const closed = { at: NOW, pid: 4242, closed: true };

test('a tool call heard just after its session closed does not bring it back', () => {
  for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) assert.equal(ended.late(event, closed, NOW + 2 * SEC), true, event);
  // one heard long after is from a session taken up again
  assert.equal(ended.late('PreToolUse', closed, NOW + ended.LATE_MS), false);
  // and one never heard of may have been at work since before the widget was started
  assert.equal(ended.late('PreToolUse', undefined, NOW), false);
  // one that only could not be found has not said that it is over
  assert.equal(ended.late('PreToolUse', { at: NOW, pid: 4242 }, NOW + SEC), false);
  // (the clock put back an hour since: not for the whole of that hour)
  assert.equal(ended.late('PreToolUse', closed, NOW - 3600 * SEC), false);
});

test('a start, a prompt or a request does bring it back, however soon', () => {
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PermissionRequest']) assert.equal(ended.late(event, closed, NOW + 1), false, event);
});

test('the process a session has just gone from is not the session come back, and another is', () => {
  assert.equal(ended.leaving({ pid: 4242 }, closed, NOW + SEC), true);
  assert.equal(ended.leaving({ pid: 77 }, closed, NOW + SEC), false);
  assert.equal(ended.leaving({ pid: 4242 }, closed, NOW + ended.GUARD_MS), false);
  assert.equal(ended.leaving({ pid: 4242 }, undefined, NOW), false);
  assert.equal(ended.leaving({ pid: 4242 }, closed, NOW - 3600 * SEC), false); // (the clock put back an hour since)
});

const used = { used: true, cwd: 'C:\\dev\\api', provider: 'claude' };
const ids = (list) => list.map((e) => e.id);

test('a session that was used is noted when it ends, the newest first, and once', () => {
  let list = ended.note([], 'a', used, 'api', NOW, 2);
  assert.deepEqual(list, [{ id: 'a', label: 'api', cwd: 'C:\\dev\\api', at: NOW, provider: 'claude' }]);
  list = ended.note(list, 'b', Object.assign({}, used, { provider: 'codex' }), 'b', NOW + 1, 2);
  list = ended.note(list, 'a', used, 'api', NOW + 2, 2);
  assert.deepEqual(ids(list), ['a', 'b']);
  assert.deepEqual(ids(ended.note(list, 'c', used, 'c', NOW + 3, 2)), ['c', 'a']);
  // one nobody typed into, one in no folder, and one with no id to resume it by are not
  for (const [id, s] of [['d', { cwd: 'C:\\dev' }], ['d', { used: true }], ['d e', used]]) assert.deepEqual(ids(ended.note(list, id, s, 'd', NOW + 3, 2)), ['a', 'b']);
  // and a script's run of one takes nothing away
  assert.equal(ended.note(list, 'a', Object.assign({ script: true }, used), 'api', NOW + 3, 2), list);
});

test('one noted before stays in the list when all that was seen of it since is its process', () => {
  const list = ended.note(ended.note([], 'a', used, 'api', NOW, 12), 'b', used, 'b', NOW + 1, 12);
  const found = { registryOnly: true, cwd: 'C:\\dev\\api' };
  const after = ended.note(list, 'a', found, 'other', NOW + 5, 12);
  assert.deepEqual(after.map((e) => [e.id, e.label, e.at]), [['a', 'api', NOW + 5], ['b', 'b', NOW + 1]]);
  // one that never was noted is still not
  assert.deepEqual(ids(ended.note(list, 'c', found, 'c', NOW + 5, 12)), ['b', 'a']);
  // and the widget having been restarted meanwhile makes it no more than that
  const back = sessions.restore(JSON.parse(JSON.stringify(sessions.serialize(Object.assign(sessions.blank(NOW), found)))), NOW + 3);
  assert.deepEqual(ids(ended.note(list, 'a', back, 'other', NOW + 5, 12)), ['a', 'b']);
});
