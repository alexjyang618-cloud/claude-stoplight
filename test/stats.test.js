const { test } = require('node:test');
const assert = require('node:assert');

const stats = require('../lib/stats');
const sessions = require('../lib/sessions');

const MIN = 60 * 1000;
// (in the computer's own time, as the days are)
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();

// a session taken through some hook events, noting each change as main.js does
function play(state, events, s = null) {
  for (const [when, event, payload] of events) {
    const before = stats.mark(s);
    const r = sessions.onEvent(s, event, Object.assign({ session_id: 'a' }, payload), when);
    if (!r) continue;
    s = r.session;
    stats.note(state, before, s, when);
  }
  return s;
}

test('a finished turn is one more turn, and as long as it ran', () => {
  const state = stats.createState();
  play(state, [
    [at(30, 9), 'UserPromptSubmit', { prompt: 'go' }],
    [at(30, 9, 1), 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } }],
    [at(30, 9, 4), 'Stop', { background_tasks: [] }],
  ]);
  assert.deepStrictEqual(stats.summary(state, at(30, 10)).today, { turns: 1, workMs: 4 * MIN, waits: 0, waitMs: 0, errors: 0 });
});

test('a turn that ends in an error is an error, not a turn', () => {
  const state = stats.createState();
  play(state, [
    [at(30, 9), 'UserPromptSubmit', { prompt: 'go' }],
    [at(30, 9, 2), 'StopFailure', { error: 'rate_limit' }],
  ]);
  assert.deepStrictEqual(stats.summary(state, at(30, 10)).today, { turns: 0, workMs: 0, waits: 0, waitMs: 0, errors: 1 });
});

test('a wait is counted when it is over, with how long it was', () => {
  const state = stats.createState();
  const s = play(state, [
    [at(30, 9), 'UserPromptSubmit', { prompt: 'go' }],
    [at(30, 9, 1), 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm publish' } }],
  ]);
  assert.strictEqual(stats.summary(state, at(30, 9, 2)).today.waits, 0);
  play(state, [[at(30, 9, 3), 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm publish' } }]], s);
  const today = stats.summary(state, at(30, 10)).today;
  assert.strictEqual(today.waits, 1);
  assert.strictEqual(today.waitMs, 2 * MIN);
});

test('each request is a wait of its own, and the time two of them were up together is counted once', () => {
  const ask = (command, id) => ({ tool_name: 'Bash', tool_input: { command }, agent_id: id, agent_type: 'Explore' });
  // who is answered first makes no difference
  for (const [first, second] of [['q2', 'q1'], ['q1', 'q2']]) {
    const state = stats.createState();
    const s = play(state, [[at(30, 9), 'UserPromptSubmit', { prompt: 'go' }]]);
    sessions.onEvent(s, 'PermissionRequest', ask('one', 'a1'), at(30, 9, 1), 'q1');
    sessions.onEvent(s, 'PermissionRequest', ask('two', 'a2'), at(30, 9, 2), 'q2');
    for (const [id, when, waits] of [[first, at(30, 9, 4), 1], [second, at(30, 9, 11), 2]]) {
      const before = stats.mark(s);
      sessions.answered(s, id, when);
      assert.strictEqual(stats.note(state, before, s, when), true);
      assert.strictEqual(stats.summary(state, when).today.waits, waits);
    }
    assert.strictEqual(stats.summary(state, at(30, 10)).today.waitMs, 10 * MIN);
  }
  // and a session that goes takes all it was waiting for with it
  const state = stats.createState();
  const s = play(state, [[at(30, 9), 'UserPromptSubmit', { prompt: 'go' }]]);
  sessions.onEvent(s, 'PermissionRequest', ask('one', 'a1'), at(30, 9, 1), 'q1');
  sessions.onEvent(s, 'PermissionRequest', ask('two', 'a1'), at(30, 9, 2), 'q2');
  stats.note(state, stats.mark(s), null, at(30, 9, 5));
  const today = stats.summary(state, at(30, 10)).today;
  assert.deepStrictEqual([today.waits, today.waitMs], [2, 4 * MIN]);
});

test('nothing is counted for a change that is neither', () => {
  const state = stats.createState();
  const s = sessions.blank(at(30, 9));
  assert.strictEqual(stats.note(state, stats.mark(s), s, at(30, 9)), false);
  assert.strictEqual(stats.note(state, null, s, at(30, 9)), false);
  // a result from before a restart is not a turn that has just ended
  const old = Object.assign(sessions.blank(at(30, 9)), { unreadAt: at(30, 8) });
  assert.strictEqual(stats.note(state, null, old, at(30, 9)), false);
  assert.deepStrictEqual(state.days, {});
});

test('each day has its own figures, and the week is the seven that end today', () => {
  const state = stats.createState();
  for (const day of [22, 23, 24, 29, 30]) {
    play(state, [
      [at(day, 9), 'UserPromptSubmit', { prompt: 'go' }],
      [at(day, 9, 10), 'Stop', { background_tasks: [] }],
    ]);
  }
  const sum = stats.summary(state, at(30, 23));
  assert.strictEqual(sum.today.turns, 1);
  assert.strictEqual(sum.week.turns, 3); // the 24th, 29th and 30th
  assert.strictEqual(sum.week.workMs, 30 * MIN);
  assert.strictEqual(stats.summary(state, at(31, 1)).today.turns, 0);
});

test('a span no clock could mean is cut to a day', () => {
  const state = stats.createState();
  const s = Object.assign(sessions.blank(at(30, 9)), { unreadAt: at(30, 9), turnMs: 400 * 24 * 60 * MIN });
  stats.note(state, null, s, at(30, 9));
  assert.strictEqual(stats.summary(state, at(30, 9)).today.workMs, 24 * 60 * MIN);
});

test('the figures survive a restart; old days and nonsense do not', () => {
  const state = stats.createState();
  play(state, [
    [at(30, 9), 'UserPromptSubmit', { prompt: 'go' }],
    [at(30, 9, 4), 'Stop', { background_tasks: [] }],
  ]);
  state.days['2020-01-01'] = { turns: 9, workMs: 1, waits: 0, waitMs: 0, errors: 0 };
  const saved = JSON.parse(JSON.stringify(stats.serialize(state)));
  saved.days.nonsense = { turns: 1 };
  saved.days['2026-12-29'] = { turns: 'many', workMs: -5, waits: 2.4 };
  const back = stats.restore(saved, at(30, 12));
  assert.deepStrictEqual(Object.keys(back.days).sort(), ['2026-12-29', '2026-12-30']);
  assert.deepStrictEqual(back.days['2026-12-29'], { turns: 0, workMs: 0, waits: 2, waitMs: 0, errors: 0 });
  assert.strictEqual(back.days['2026-12-30'].turns, 1);
  assert.deepStrictEqual(stats.restore({ version: 99, days: saved.days }, at(30, 12)).days, {});
  assert.deepStrictEqual(stats.restore(null, at(30, 12)).days, {});
});

test('a turn that stopped on an error is one error, however its subagents end', () => {
  const state = stats.createState();
  play(state, [
    [at(30, 9), 'UserPromptSubmit', { prompt: 'go' }],
    [at(30, 9, 1), 'SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }],
    [at(30, 9, 2), 'PostToolUse', { tool_name: 'Agent', tool_response: { agentId: 'a1', status: 'async_launched', description: 'look' } }],
    [at(30, 9, 3), 'StopFailure', { error: 'rate_limit' }],
    [at(30, 9, 5), 'SubagentStop', { agent_id: 'a1', agent_type: 'Explore' }],
  ]);
  // (the last subagent has ended: main.js lets the time pass, and the turn is finished)
  const s = sessions.blank(at(30, 9));
  const before = stats.mark(Object.assign({}, s, { failure: 'rate limit', unreadAt: at(30, 9, 3) }));
  const after = Object.assign({}, s, { failure: 'rate limit', unreadAt: at(30, 9, 5) });
  stats.note(state, before, after, at(30, 9, 5));
  const today = stats.summary(state, at(30, 10)).today;
  assert.strictEqual(today.errors, 1);
  assert.strictEqual(today.turns, 0);
});
