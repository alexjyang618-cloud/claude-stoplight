const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/sessions');

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.UTC(2026, 11, 22, 9, 0, 0);

// One session, fed events at given seconds; keeps what each one did.
function play() {
  let s = null;
  const p = {
    get s() {
      return s;
    },
    set s(v) {
      s = v;
    },
    reacts: [],
    at(sec, event, payload = {}) {
      const r = S.onEvent(s, event, Object.assign({ session_id: 'x', cwd: 'C:\\dev\\api-server' }, payload), T0 + sec * SEC);
      if (r) {
        s = r.session;
        if (r.react) p.reacts.push(r.react);
      }
      return r;
    },
    state: () => s.state,
    lamp: () => S.lamp([s]),
    view: () => S.view('x', s, 'api-server'),
  };
  return p;
}

const agent = (id, extra) => Object.assign({ agent_id: id, agent_type: 'Explore' }, extra);
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const launch = (description, extra) => ({ tool_name: 'Agent', tool_input: Object.assign({ description, subagent_type: 'Explore', prompt: '...' }, extra) });
const running = (...ids) => ({ background_tasks: ids.map((id) => ({ id, type: 'subagent', status: 'running', description: `task ${id}`, agent_type: 'Explore' })) });
const NOTICE = { prompt: '<task-notification>\n<task-id>a1</task-id>' };

test('a turn: working from the prompt to the Stop, then finished until it is looked at', () => {
  const p = play();
  p.at(0, 'SessionStart', { source: 'startup' });
  assert.equal(p.lamp(), 'ready');
  assert.equal(p.view().unread, false);
  p.at(1, 'UserPromptSubmit', { prompt: 'hi' });
  p.at(2, 'PreToolUse', bash('npm test'));
  assert.equal(p.lamp(), 'working');
  assert.deepEqual([p.view().tool, p.view().subject], ['Bash', 'npm test']);
  p.at(5, 'Stop', { background_tasks: [] });
  assert.equal(p.lamp(), 'ready');
  assert.equal(p.view().unread, true);
  assert.deepEqual(p.reacts, []); // too short a turn for a hop
});

// As Claude Code 2.1.354 really posts it (a background subagent, captured).
test('one background subagent is one turn, working from beginning to end', () => {
  const p = play();
  const seen = [];
  const step = (sec, event, payload) => {
    p.at(sec, event, payload);
    seen.push(p.lamp());
  };
  p.at(0, 'SessionStart', { source: 'startup' });
  step(0.07, 'UserPromptSubmit', { prompt: 'Use the Agent tool' });
  step(1.03, 'PreToolUse', { tool_name: 'Agent', tool_input: { description: 'count lines', subagent_type: 'general-purpose', run_in_background: true } });
  step(1.07, 'SubagentStart', { agent_id: 'a1', agent_type: 'general-purpose' });
  step(1.07, 'PostToolUse', { tool_name: 'Agent', tool_response: { status: 'async_launched', agentId: 'a1', description: 'count lines' } });
  step(1.61, 'Stop', { background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', description: 'count lines', agent_type: 'general-purpose' }] });
  // it has stopped, and it is not finished
  assert.equal(p.view().stopped, true);
  assert.equal(p.view().unread, false);
  assert.deepEqual(p.view().agents.map((a) => [a.type, a.what]), [['general-purpose', 'count lines']]);
  step(2.4, 'PreToolUse', { agent_id: 'a1', agent_type: 'general-purpose', ...bash('sleep 6; wc -l a.txt') });
  // the subagent's command is the subagent's, not the session's
  assert.equal(p.view().subject, null);
  assert.deepEqual([p.view().agents[0].tool, p.view().agents[0].subject], ['Bash', 'sleep 6; wc -l a.txt']);
  step(8.45, 'PostToolUse', { agent_id: 'a1', agent_type: 'general-purpose', tool_name: 'Bash' });
  // (it is still in its own list as it stops)
  step(9.13, 'SubagentStop', { agent_id: 'a1', agent_type: 'general-purpose', background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', agent_type: 'general-purpose' }] });
  assert.equal(p.view().agents.length, 0);
  step(9.18, 'UserPromptSubmit', NOTICE);
  assert.deepEqual([...new Set(seen)], ['working']); // never once anything else
  assert.equal(p.s.since, T0 + 70); // and the clock never started again
  p.at(9.85, 'Stop', { background_tasks: [] });
  assert.equal(p.lamp(), 'ready');
  assert.equal(p.view().unread, true);
});

test('with several, the session works until the last is done', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit', { prompt: 'go' });
  for (const id of ['a1', 'a2', 'a3']) p.at(1, 'SubagentStart', agent(id));
  p.at(2, 'Stop', running('a1', 'a2', 'a3'));
  assert.deepEqual(p.view().agents.map((a) => a.what), ['task a1', 'task a2', 'task a3']);
  p.at(10, 'SubagentStop', agent('a2'));
  p.at(10.1, 'UserPromptSubmit', NOTICE);
  p.at(11, 'Stop', running('a1', 'a3'));
  assert.deepEqual([p.lamp(), p.view().agents.map((a) => a.id)], ['working', ['a1', 'a3']]);
  p.at(20, 'SubagentStop', agent('a1'));
  p.at(90, 'SubagentStop', agent('a3'));
  p.at(90.1, 'UserPromptSubmit', NOTICE);
  p.at(95, 'Stop', running());
  assert.equal(p.lamp(), 'ready');
  assert.deepEqual(p.reacts, ['done']); // one long turn, one hop
});

test('the last events of a subagent do not bring it back', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(5, 'SubagentStop', agent('a1'));
  assert.equal(p.at(5.3, 'PostToolUse', agent('a1', { tool_name: 'Read' })), null);
  assert.equal(p.view().agents.length, 0);
  // but one that is resumed is back
  p.at(5.5, 'SubagentStart', agent('a1'));
  assert.equal(p.view().agents.length, 1);
});

test("Claude Code's own helpers, which carry no type, are not shown and change nothing", () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'Stop', running());
  const was = p.view();
  assert.equal(p.at(10, 'SubagentStart', { agent_id: 'h1', agent_type: '' }), null);
  assert.equal(p.at(11, 'PreToolUse', { agent_id: 'h1', agent_type: '', ...bash('ls') }), null);
  assert.equal(p.at(12, 'SubagentStop', { agent_id: 'h1', agent_type: '' }), null);
  assert.deepEqual(p.view(), was);
});

test('a subagent met mid-way (the widget has just started) is taken in', () => {
  const p = play();
  p.at(0, 'PreToolUse', agent('a1', bash('npm test')));
  assert.deepEqual([p.lamp(), p.view().stopped, p.view().agents.length], ['working', true, 1]);
});

test('a launch and its subagent are matched whichever is heard first', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PreToolUse', launch('find the bug'));
  p.at(1.1, 'SubagentStart', agent('a1'));
  p.at(2, 'SubagentStart', agent('a2'));
  p.at(2.1, 'PreToolUse', launch('write the test'));
  p.at(3, 'PreToolUse', launch('plan it', { subagent_type: 'Plan' }));
  p.at(3.1, 'SubagentStart', agent('a3', { agent_type: 'Plan' }));
  assert.deepEqual(p.view().agents.map((a) => a.what), ['find the bug', 'write the test', 'plan it']);
});

test('the list Stop carries is the last word on what is running', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1')); // its SubagentStop is never heard
  p.at(60, 'Stop', running('a2')); // and this one's start never was
  assert.deepEqual(p.view().agents.map((a) => a.id), ['a2']);
  // without a list, only a subagent known to be in the background outlives the turn
  const q = play();
  q.at(0, 'UserPromptSubmit');
  q.at(1, 'SubagentStart', agent('fore'));
  q.at(1, 'SubagentStart', agent('back'));
  q.at(1.2, 'PostToolUse', { tool_name: 'Agent', tool_response: { status: 'async_launched', agentId: 'back' } });
  q.at(9, 'Stop');
  assert.deepEqual(q.view().agents.map((a) => a.id), ['back']);
});

test('a background command is not work: the session is ready, with the command beside it', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(3, 'Stop', { background_tasks: [{ id: 't1', type: 'shell', status: 'running', command: 'npm run dev' }, { id: 't2', type: 'shell', status: 'completed', command: 'ls' }] });
  assert.deepEqual([p.lamp(), p.view().bg, p.view().unread], ['ready', ['npm run dev'], true]);
});

test('when nothing wakes a session whose subagents are done, it is finished after a while', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(2, 'Stop', running('a1'));
  p.at(70, 'SubagentStop', agent('a1'));
  assert.equal(p.lamp(), 'working');
  const by = S.nextTime(p.s);
  assert.equal(by, T0 + 70 * SEC + S.WAKE_MS);
  assert.equal(S.onTime(p.s, by - 1, null), null);
  assert.deepEqual(S.onTime(p.s, by, false), { react: 'done' });
  assert.deepEqual([p.lamp(), p.view().unread, S.nextTime(p.s)], ['ready', true, null]);
  // unless Claude Code says it is at work after all
  p.at(100, 'UserPromptSubmit');
  p.at(101, 'SubagentStart', agent('a2'));
  p.at(102, 'Stop', running('a2'));
  p.at(103, 'SubagentStop', agent('a2'));
  S.onTime(p.s, S.nextTime(p.s), true);
  assert.equal(p.lamp(), 'working');
});

test('a subagent that has gone quiet is dropped only while Claude Code says the session is idle', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(2, 'Stop', running('a1'));
  const later = T0 + 1 * SEC + S.AGENT_QUIET_MS;
  assert.equal(S.onTime(p.s, later, true), null);
  assert.equal(S.onTime(p.s, later, null), null);
  assert.ok(S.onTime(p.s, later, false));
  assert.equal(p.lamp(), 'ready');
});

// ------------------------------------------------------------ waiting on you

test("a subagent's permission prompt is the session's, and only its own answer ends it", () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(1, 'SubagentStart', agent('a2'));
  p.at(2, 'Stop', running('a1', 'a2'));
  p.at(10, 'PreToolUse', agent('a1', bash('npm publish')));
  p.at(10.1, 'PermissionRequest', agent('a1', bash('npm publish')));
  assert.equal(p.lamp(), 'permission');
  assert.deepEqual(p.view().wait, { kind: 'permission', tool: 'Bash', subject: 'npm publish', agent: 'Explore', ask: null, full: null, more: false });
  // the other one goes on working, which is no answer
  p.at(20, 'PreToolUse', agent('a2', { tool_name: 'Read', tool_input: { file_path: 'C:\\a\\b.js' } }));
  assert.equal(p.lamp(), 'permission');
  assert.equal(p.s.since, T0 + 10.1 * SEC);
  // the notification that follows says nothing new
  p.at(16, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  assert.equal(p.view().wait.subject, 'npm publish');
  p.at(30, 'PostToolUse', agent('a1', { tool_name: 'Bash' }));
  assert.equal(p.lamp(), 'working');
});

test('a tool event that set out before the prompt does not end the wait; its answer does, however quick', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(5, 'PermissionRequest', bash('npm publish'));
  assert.equal(p.at(5.2, 'PreToolUse', bash('npm publish')), null);
  assert.equal(p.at(5.3, 'PostToolUse', { tool_name: 'Read' }), null); // another call of the same reply
  assert.equal(p.lamp(), 'permission');
  p.at(6, 'PostToolUse', { tool_name: 'Bash' }); // allowed within the second
  assert.equal(p.lamp(), 'working');
  // and the turn's last tool event may land after its Stop
  p.at(10, 'Stop', running());
  assert.equal(p.at(10.4, 'PostToolUse', { tool_name: 'Bash' }), null);
  assert.equal(p.lamp(), 'ready');
});

test('a question and a plan are told from a permission prompt', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which port?' }] } });
  assert.deepEqual([p.view().wait.kind, p.view().wait.subject], ['question', 'Which port?']);
  p.at(5, 'PostToolUse', { tool_name: 'AskUserQuestion' });
  p.at(9, 'PermissionRequest', { tool_name: 'ExitPlanMode', tool_input: { plan: '# long' } });
  assert.deepEqual([p.view().wait.kind, p.view().wait.subject], ['plan', null]);
  p.at(15, 'PostToolUse', { tool_name: 'ExitPlanMode' });
  // a server's own question comes only as a notification, in its own words
  p.at(20, 'Notification', { notification_type: 'elicitation_dialog', message: 'Which account?' });
  assert.deepEqual([p.lamp(), p.view().wait.kind, p.view().wait.subject], ['permission', 'question', 'Which account?']);
});

test('a refusal makes him flinch, and the turn goes on', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PermissionRequest', bash('rm -rf x'));
  p.at(4, 'PermissionDenied', bash('rm -rf x'));
  assert.deepEqual([p.lamp(), p.reacts], ['working', ['flinch']]);
});

// -------------------------------------------------- answering from the panel

const asked = (s, at, payload, id) => S.onEvent(s, 'PermissionRequest', Object.assign({ session_id: 'x', cwd: 'C:\\dev' }, payload), T0 + at * SEC, id).session;

test('a request that can be answered here carries which it is and all of what it is for', () => {
  const long = `node -e "${'x'.repeat(600)}"`;
  const s = asked(null, 0, bash(long), 'q1');
  const w = S.view('x', s, 'x').wait;
  assert.deepEqual([w.ask, w.full, w.more, w.subject.length], ['q1', long, false, 200]);
  assert.deepEqual(S.openAsks(s), ['q1']);
  // one too long to be read here says so
  assert.equal(S.view('x', asked(null, 0, bash('y'.repeat(5000)), 'q2'), 'x').wait.more, true);
  // an edit is its file and what changes in it
  const edit = { tool_name: 'Edit', tool_input: { file_path: 'C:\\dev\\main.js', old_string: 'a\nb', new_string: 'c\n' } };
  const e = S.view('x', asked(null, 0, edit, 'q3'), 'x').wait;
  assert.equal(e.subject, 'main.js (+1 \u22122)');
  assert.equal(e.full, 'C:\\dev\\main.js\n\n\u2212 a\n\u2212 b\n+ c');
  const big = { tool_name: 'Write', tool_input: { file_path: 'a.txt', content: 'line\n'.repeat(3000) } };
  const b = S.view('x', asked(null, 0, big, 'q4'), 'x').wait;
  assert.deepEqual([b.subject, b.more, b.full.length], ['a.txt (+3000)', false, 4001]);
  // and a server's tool is everything it was given
  assert.equal(S.view('x', asked(null, 0, { tool_name: 'mcp__github__merge', tool_input: { pr: 7 } }, 'q5'), 'x').wait.full, '{\n  "pr": 7\n}');
});

test('answered, the session goes back to work; answered again, nothing happens', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.s = asked(p.s, 5, bash('npm publish'), 'q1');
  assert.equal(p.lamp(), 'permission');
  assert.equal(S.answered(p.s, 'q1', T0 + 6 * SEC), true);
  assert.deepEqual([p.lamp(), p.s.since, S.openAsks(p.s)], ['working', T0, []]);
  assert.equal(S.answered(p.s, 'q1', T0 + 7 * SEC), false);
});

test('requests made together are shown one after the other, the first first', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.s = asked(p.s, 1, bash('one'), 'q1');
  p.s = asked(p.s, 1.1, { tool_name: 'WebFetch', tool_input: { url: 'https://two.example/' } }, 'q2');
  assert.deepEqual([p.view().wait.ask, S.openAsks(p.s)], ['q1', ['q1', 'q2']]);
  // another call made alongside has run: neither has been answered
  assert.equal(p.at(9, 'PostToolUse', { tool_name: 'Read' }), null);
  assert.equal(p.view().wait.ask, 'q1');
  S.answered(p.s, 'q1', T0 + 10 * SEC);
  assert.deepEqual([p.lamp(), p.view().wait.ask, p.view().wait.full], ['permission', 'q2', 'https://two.example/']);
  // answered in the session's own window: its tool runs
  p.at(12, 'PostToolUse', { tool_name: 'WebFetch' });
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['working', []]);
});

test("a subagent's request and the session's own are answered each on its own", () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.s = asked(p.s, 2, agent('a1', bash('theirs')), 'qa');
  p.s = asked(p.s, 3, bash('ours'), 'qm');
  assert.deepEqual([p.view().wait.ask, p.view().wait.agent], ['qa', 'Explore']);
  S.answered(p.s, 'qa', T0 + 4 * SEC);
  assert.deepEqual([p.view().wait.ask, p.view().wait.agent], ['qm', null]);
  p.at(5, 'Stop', running());
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['ready', []]); // the turn is over, and so is all it asked
});

test('one let go of is still waiting, but not to be answered here', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.s = asked(p.s, 1, bash('x'), 'q1');
  S.unask(p.s, 'q1');
  assert.deepEqual([p.lamp(), p.view().wait.ask, S.openAsks(p.s)], ['permission', null, []]);
});

// ------------------------------------------------- what used to fool the lamp

test('compacting in the middle of a turn changes nothing', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(30, 'PreToolUse', bash('npm test'));
  p.at(40, 'SessionStart', { source: 'compact' });
  assert.deepEqual([p.lamp(), p.s.since, p.view().agents.length], ['working', T0, 1]);
  // and is no reason to pass over the tool call that follows
  assert.ok(p.at(40.5, 'PreToolUse', bash('npm run build')));
  assert.equal(p.view().subject, 'npm run build');
  // compacted by hand while idle, it stays idle
  p.at(50, 'Stop', running());
  p.at(80, 'SessionStart', { source: 'compact' });
  assert.equal(p.lamp(), 'ready');
  // a new conversation in the same session does start afresh
  p.at(90, 'UserPromptSubmit');
  p.at(95, 'SessionStart', { source: 'clear' });
  assert.deepEqual([p.lamp(), p.view().unread], ['ready', false]);
});

test('a turn that ends in an error says so, and the lamp is red until it is seen', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(9, 'StopFailure', { error: 'rate_limit', last_assistant_message: 'API Error: Rate limit reached' });
  assert.deepEqual([p.state(), p.lamp(), p.view().failure, p.view().unread], ['ready', 'failed', 'rate limit', true]);
  p.s.unreadAt = null; // looked at
  assert.equal(p.lamp(), 'ready');
  assert.equal(p.view().failure, 'rate limit');
  p.at(60, 'UserPromptSubmit');
  assert.equal(p.view().failure, null);
  p.at(61, 'StopFailure', { error: 'something_new' });
  assert.equal(p.view().failure, 'API error');
});

test('the lamp shows the most urgent of all sessions', () => {
  const make = (...events) => {
    const p = play();
    events.forEach(([event, payload], i) => p.at(i * 10, event, payload));
    return p.s;
  };
  const ready = make(['SessionStart']);
  const working = make(['UserPromptSubmit']);
  const failed = make(['UserPromptSubmit'], ['StopFailure', { error: 'server_error' }]);
  const waiting = make(['UserPromptSubmit'], ['PermissionRequest', bash('x')]);
  assert.equal(S.lamp([]), 'off');
  assert.equal(S.lamp([ready]), 'ready');
  assert.equal(S.lamp([ready, working]), 'working');
  assert.equal(S.lamp([ready, working, failed]), 'failed');
  assert.equal(S.lamp([failed, waiting, working]), 'permission');
});

// ------------------------------------------------------------ the tool call

test('what a tool call is about', () => {
  const about = (tool_name, tool_input) => S.toolSubject({ tool_name, tool_input });
  assert.equal(about('Edit', { file_path: 'C:\\dev\\app\\main.js', old_string: 'x' }), 'main.js');
  assert.equal(about('Read', { file_path: '/home/me/app/main.js' }), 'main.js');
  assert.equal(about('WebFetch', { url: 'https://example.com/a/b', prompt: 'x' }), 'example.com');
  assert.equal(about('Bash', { command: 'a\n  b' }), 'a b');
  assert.equal(about('Bash', { command: 'x'.repeat(500) }).length, 200);
  assert.equal(about('Odd', {}), null);
  assert.equal(S.toolLabel('mcp__github__create_issue'), 'github: create_issue');
  assert.equal(S.toolLabel('Bash'), 'Bash');
});

// ------------------------------------------------------------------- on disk

test('a session comes back from disk without what it was running', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PermissionRequest', bash('curl -H "Authorization: secret"'));
  const saved = JSON.parse(JSON.stringify(S.serialize(p.s)));
  assert.ok(!JSON.stringify(saved).includes('secret'));
  const back = S.restore(saved, T0 + MIN);
  assert.deepEqual([back.state, back.main, back.wait.kind, back.since, back.cwd], ['permission', 'working', 'permission', T0 + SEC, 'C:\\dev\\api-server']);
  // stopped with subagents out: working until they are heard from, or not
  p.at(5, 'PostToolUse', { tool_name: 'Bash' });
  p.at(6, 'SubagentStart', agent('a1'));
  p.at(7, 'Stop', running('a1'));
  const again = S.restore(JSON.parse(JSON.stringify(S.serialize(p.s))), T0 + MIN);
  assert.equal(again.state, 'working');
  S.onTime(again, S.nextTime(again), false);
  assert.equal(again.state, 'ready');
  // a file from before the two were kept apart
  const old = S.restore({ state: 'working', since: T0, lastEvent: T0, waitKind: null }, T0 + SEC);
  assert.deepEqual([old.state, old.main, old.wakeBy], ['working', 'working', null]);
  assert.equal(S.restore({ nonsense: 1 }, T0), null);
});
