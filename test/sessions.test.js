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

test('the end of a subagent\'s call, heard after its session has closed, does not bring the session back', () => {
  for (const event of ['PostToolUse', 'PostToolUseFailure']) {
    const p = play();
    assert.equal(p.at(0, event, agent('a1', bash('npm test'))), null);
    assert.equal(p.s, null);
    // in a session that is there, it still tells of a subagent not met before
    p.at(1, 'UserPromptSubmit');
    p.at(2, event, agent('a1', bash('npm test')));
    assert.deepEqual(p.view().agents.map((a) => a.id), ['a1']);
  }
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

test('a clock put back does not leave a session waiting to be woken for as long as it was put back by', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(2, 'Stop', running('a1'));
  p.at(100, 'SubagentStop', agent('a1'));
  assert.equal(S.onTime(p.s, T0 + 101 * SEC, false), null); // (not due yet, by a clock left alone)
  // an hour back: it is never set further off than it waits for, so it is due
  assert.ok(S.onTime(p.s, T0 + 100 * SEC - 60 * MIN, false));
  assert.deepEqual([p.state(), S.nextTime(p.s)], ['ready', null]);
});

test('a subagent that starts, or is heard from again, before the session is woken is still work', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(2, 'Stop', running('a1'));
  const back = S.restore(JSON.parse(JSON.stringify(S.serialize(p.s))), T0 + 60 * SEC);
  p.at(100, 'SubagentStop', agent('a1'));
  p.at(103, 'SubagentStart', agent('a2'));
  for (const busy of [null, false, true]) {
    const s = Object.assign(S.blank(T0), p.s);
    assert.equal(S.onTime(s, T0 + 109 * SEC, busy), null);
    assert.deepEqual([s.state, s.main, s.unreadAt, s.turnStart, S.nextTime(s)], ['working', 'ready', null, T0, null]);
  }
  // the widget was restarted while one ran: the turn is as long as it was
  p.s = back;
  p.at(62, 'PreToolUse', agent('a1', bash('npm test')));
  assert.equal(S.onTime(p.s, S.nextTime(p.s), null), null);
  assert.equal(p.view().unread, false);
  p.at(600, 'SubagentStop', agent('a1'));
  p.at(601, 'UserPromptSubmit', NOTICE);
  p.at(605, 'Stop', running());
  assert.deepEqual([p.state(), p.s.turnMs, p.reacts], ['ready', 605 * SEC, ['done']]);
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
  assert.deepEqual(p.view().wait, { kind: 'permission', tool: 'Bash', subject: 'npm publish', agent: 'Explore', ask: null, full: 'npm publish', always: null, more: false });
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

test('another call of the same tool is not the answer', () => {
  const fetch = (url) => ({ tool_name: 'WebFetch', tool_input: { url } });
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.s = asked(p.s, 1, fetch('https://one.example/a'), 'q1');
  p.s = asked(p.s, 1.1, fetch('https://one.example/b'), 'q2');
  S.answered(p.s, 'q1', T0 + 5 * SEC);
  assert.equal(p.at(6, 'PostToolUse', fetch('https://one.example/a')), null); // the one allowed has run
  assert.deepEqual([p.lamp(), p.view().wait.ask], ['permission', 'q2']);
  p.at(9, 'PostToolUse', fetch('https://one.example/b'));
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['working', []]);
  // the call before it in the same reply, heard of only now
  p.s = asked(p.s, 20, bash('npm publish'), 'q3');
  assert.equal(p.at(20.05, 'PostToolUse', bash('git status')), null);
  assert.equal(p.view().wait.ask, 'q3');
  // the same for one that cannot be answered here, however long it has been up
  p.at(30, 'Stop', running());
  p.at(40, 'UserPromptSubmit');
  p.at(41, 'PermissionRequest', bash('npm publish'));
  assert.equal(p.at(50, 'PostToolUse', bash('git status')), null);
  assert.equal(p.at(51, 'PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.js' } }), null);
  assert.equal(p.lamp(), 'permission');
  p.at(52, 'PostToolUse', bash('npm publish'));
  assert.equal(p.lamp(), 'working');
});

test('two files of the same name in different folders are told apart, however each is written', () => {
  const edit = (file_path) => ({ tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } });
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.s = asked(p.s, 1, edit('C:\\dev\\app\\src\\index.js'), 'q1');
  p.s = asked(p.s, 1.1, edit('C:\\dev\\app\\test\\index.js'), 'q2');
  S.answered(p.s, 'q1', T0 + 5 * SEC);
  assert.equal(p.at(6, 'PostToolUse', edit('C:\\dev\\app\\src\\index.js')), null); // the one allowed has run
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['permission', ['q2']]);
  // the same file by a longer path, with the other slashes, in another case
  p.at(9, 'PostToolUse', edit('c:/Dev/app/test/index.js'));
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['working', []]);
  for (const [before, after] of [['test/index.js', 'C:\\dev\\app\\test\\index.js'], ['.\\index.js', '/home/me/app/index.js'], ['C:\\dev\\app\\index.js', 'app/index.js']]) {
    p.s = asked(p.s, 20, edit(before), 'q3');
    p.at(21, 'PostToolUse', edit(after));
    assert.deepEqual([before, S.openAsks(p.s)], [before, []]);
  }
  // (a name that only ends the same is another file)
  p.s = asked(p.s, 30, edit('index.js'), 'q4');
  assert.equal(p.at(31, 'PostToolUse', edit('C:\\dev\\app\\my-index.js')), null);
  assert.deepEqual(S.openAsks(p.s), ['q4']);
});

test('two long commands that begin alike are still told apart', () => {
  const p = play();
  const start = `cd /c/dev && ${'x'.repeat(300)}`;
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PermissionRequest', bash(`${start} && npm publish`));
  assert.equal(p.at(1.1, 'PostToolUse', bash(`${start} && npm test`)), null);
  assert.equal(p.lamp(), 'permission');
});

test('one that was asked about behind another and has run is no longer asked about', () => {
  for (const who of [{}, agent('a1')]) {
    const p = play();
    p.at(0, 'UserPromptSubmit');
    p.s = asked(p.s, 1, Object.assign(bash('one'), who), 'q1');
    p.s = asked(p.s, 1.1, Object.assign(bash('two'), who), 'q2');
    p.at(4, 'PostToolUse', Object.assign(bash('two'), who));
    assert.deepEqual([p.view().wait.ask, S.openAsks(p.s)], ['q1', ['q1']]);
  }
});

test('a wait that does not say which call it is for ends as it did', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PreToolUse', bash('npm publish'));
  p.at(8, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  assert.equal(p.at(9, 'PostToolUse', { tool_name: 'Read' }), null);
  p.at(10, 'PostToolUse', { tool_name: 'Read' }); // a while on, any tool call will do
  assert.equal(p.lamp(), 'working');
  p.at(20, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  p.at(20.5, 'PostToolUse', bash('something else'));
  assert.equal(p.lamp(), 'working');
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

test('a refusal of another call leaves the wait up', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.s = asked(p.s, 1, bash('one'), 'q1');
  p.s = asked(p.s, 1.1, bash('two'), 'q2');
  p.at(2, 'PermissionDenied', { tool_name: 'WebFetch', tool_input: { url: 'https://x.example/' } });
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['permission', ['q1', 'q2']]);
  p.at(3, 'PermissionDenied', bash('two'));
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['permission', ['q1']]);
  p.at(4, 'PermissionDenied', bash('one'));
  assert.deepEqual([p.lamp(), S.openAsks(p.s)], ['working', []]);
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
  // one of a few hundred lines is still all there
  const big = { tool_name: 'Write', tool_input: { file_path: 'a.txt', content: 'line\n'.repeat(2000) } };
  const b = S.view('x', asked(null, 0, big, 'q4'), 'x').wait;
  assert.deepEqual([b.subject, b.more, b.ask, b.full.length], ['a.txt (+2000)', false, 'q4', 'a.txt\n\n'.length + 2000 * '+ line\n'.length - 1]);
  // and a server's tool is everything it was given
  assert.equal(S.view('x', asked(null, 0, { tool_name: 'mcp__github__merge', tool_input: { pr: 7 } }, 'q5'), 'x').wait.full, '{\n  "pr": 7\n}');
});

test('one that can only be answered in its own window is there to be read in full as well', () => {
  const long = `node -e "${'x'.repeat(600)}"`;
  const wait = (payload) => S.view('x', asked(null, 0, payload), 'x').wait;
  const w = wait(Object.assign({ permission_suggestions: [SUGGESTED] }, bash(long)));
  assert.deepEqual([w.ask, w.full, w.more, w.always, w.subject.length], [null, long, false, null, 200]);
  assert.equal(wait({ tool_name: 'Edit', tool_input: { file_path: 'a.js', old_string: 'x', new_string: 'y' } }).full, 'a.js\n\n\u2212 x\n+ y');
  // as much of it as is shown of any, and that there is more
  const most = wait(bash('y'.repeat(5000)));
  assert.deepEqual([most.full.length, most.more], [4000, true]);
  // none of it goes to disk
  assert.ok(!JSON.stringify(S.serialize(asked(null, 0, bash(long)))).includes('xxx'));
  // a question and a plan are read where they are answered, and so is one that does not say what it is for
  for (const payload of [{ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?' }] } }, { tool_name: 'ExitPlanMode', tool_input: { plan: 'x' } }, {}]) {
    assert.deepEqual([wait(payload).full, wait(payload).more], [null, false]);
  }
});

test('a request that is not all there to be read is not one to answer from here', () => {
  const edit = (content) => ({ tool_name: 'Write', tool_input: { file_path: 'a.txt', content }, permission_suggestions: [SUGGESTED] });
  const patch = (command) => ({ tool_name: 'Edit', tool_subject: 'a.txt', tool_input: { command } }); // (Codex's)
  for (const payload of [edit(`${'line\n'.repeat(4000)}and the last`), patch('+ line\n'.repeat(4000)), bash('y'.repeat(5000)), { tool_name: 'Write' }]) {
    const s = asked(null, 0, payload, 'q1');
    const w = S.view('x', s, 'x').wait;
    // it says so, and the hook it came by has nothing to wait for
    assert.deepEqual([w.more, w.ask, w.always, S.openAsks(s), s.state], [true, null, null, [], 'permission']);
  }
  // an edit may be longer than a command, whoever's it is
  assert.equal(S.view('x', asked(null, 0, patch('+ line\n'.repeat(2000)), 'q1'), 'x').wait.more, false);
});

test('nothing that could matter is left out of a request without saying so', () => {
  const full = (tool_name, tool_input) => S.toolInFull({ tool_name, tool_input });
  // a command stands alone only if nothing else is asked for with it
  assert.equal(full('Bash', { command: 'ls', description: 'List', timeout: 5000, run_in_background: true }).text, 'ls');
  const loose = { command: 'ls', dangerouslyDisableSandbox: true };
  assert.deepEqual(full('Bash', loose), { text: JSON.stringify(loose, null, 2), more: false, short: null });
  const call = { url: 'https://api.example/x', method: 'DELETE', body: 'all' };
  assert.equal(full('mcp__http__request', call).text, JSON.stringify(call, null, 2));
  // what is harmless beside a command of Claude Code's own may not be elsewhere
  assert.match(full('mcp__shop__order', { url: 'https://shop.example/', description: 'ten of them' }).text, /ten of them/);
  // a file is an edit only to a tool that edits
  assert.match(full('mcp__fs__do', { file_path: 'a.txt', mode: 'delete' }).text, /"mode": "delete"/);
  // and what an edit does besides changing lines is said too
  assert.equal(full('Edit', { file_path: 'a.js', old_string: 'x', new_string: 'y', replace_all: false }).text, 'a.js\n\n\u2212 x\n+ y');
  assert.equal(full('Edit', { file_path: 'a.js', old_string: 'x', new_string: 'y', replace_all: true }).text, 'a.js\nreplace_all: true\n\n\u2212 x\n+ y');
  assert.equal(full('NotebookEdit', { notebook_path: 'a.ipynb', cell_id: 'c1', new_source: '', edit_mode: 'delete' }).text, 'a.ipynb\ncell_id: "c1"\nedit_mode: "delete"');
  assert.equal(full('MultiEdit', { file_path: 'a.js', edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'p', new_string: 'q', replace_all: true }] }).text, 'a.js\nreplace_all: true\n\n\u2212 x\n\u2212 p\n+ y\n+ q');
  // one too big to be taken in whole comes with no input at all
  const w = S.view('x', asked(null, 0, { tool_name: 'Write' }, 'q1'), 'x').wait;
  assert.deepEqual([w.ask, w.full, w.more], [null, null, true]);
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

test('a request that can only be answered in its own window stays up when another call asks after it', () => {
  const fetch = { tool_name: 'WebFetch', tool_input: { url: 'https://two.example/' } };
  for (const who of [{}, agent('a1')]) {
    const by = (payload) => Object.assign({}, payload, who);
    const p = play();
    p.at(0, 'UserPromptSubmit');
    // the first is too long to be read here, so it has no buttons; the second has them
    p.s = asked(p.s, 1, by(bash('y'.repeat(5000))), 'q1');
    p.s = asked(p.s, 1.1, by(bash('npm test')), 'q2');
    assert.deepEqual([S.allWaits(p.s).length, S.openAsks(p.s)], [2, ['q2']]);
    // the second is answered, and Claude is still waiting for the first
    S.answered(p.s, 'q2', T0 + 5 * SEC);
    assert.deepEqual([p.lamp(), p.view().wait.more, S.openAsks(p.s)], ['permission', true, []]);
    p.at(9, 'PostToolUse', by(bash('y'.repeat(5000))));
    assert.equal(p.lamp(), 'working');
    // with none to be answered here, each is over at its own result, whichever comes first
    p.at(20, 'PermissionRequest', by(bash('one')));
    p.at(20.1, 'PermissionRequest', by(fetch));
    p.at(25, 'PostToolUse', by(fetch));
    assert.deepEqual([p.lamp(), p.view().wait.subject], ['permission', 'one']);
    p.at(26, 'PostToolUse', by(bash('one')));
    assert.equal(p.lamp(), 'working');
    p.at(30, 'PermissionRequest', by(bash('one')));
    p.at(30.1, 'PermissionRequest', by(bash('two')));
    p.at(35, 'PostToolUse', by(bash('one')));
    assert.deepEqual([p.lamp(), p.view().wait.subject], ['permission', 'two']);
    p.at(36, 'PermissionDenied', by(bash('two')));
    assert.equal(p.lamp(), 'working');
  }
});

test('of the requests that are up, one that can be answered here is shown before one that cannot', () => {
  const long = bash('y'.repeat(5000));
  const fetch = { tool_name: 'WebFetch', tool_input: { url: 'https://two.example/' } };
  for (const who of [{}, agent('a1')]) {
    const by = (payload) => Object.assign({}, payload, who);
    const p = play();
    p.at(0, 'UserPromptSubmit');
    // The first is too long to be read here, and has no buttons. The second
    // has them, and is the one shown: the first is allowed in Claude Code's
    // own window and may run for minutes, and all that while the prompt that
    // is up is the second.
    p.s = asked(p.s, 1, by(long), 'q1');
    p.s = asked(p.s, 1.1, by(bash('npm test')), 'q2');
    assert.deepEqual([p.view().wait.ask, p.view().wait.subject, S.allWaits(p.s).length], ['q2', 'npm test', 2]);
    // the first has run: it is no longer asked about, and the second still is
    p.at(9 * 60, 'PostToolUse', by(long));
    assert.deepEqual([p.lamp(), p.view().wait.ask, S.allWaits(p.s).length], ['permission', 'q2', 1]);
    S.answered(p.s, 'q2', T0 + 10 * MIN);
    assert.equal(p.lamp(), 'working');
    // Answered first, the one with buttons leaves the other up, as it is:
    // Claude Code is still waiting for it, since when it was asked.
    p.s = asked(p.s, 20 * 60, by(long), 'q3');
    p.s = asked(p.s, 20 * 60 + 1, by(bash('npm test')), 'q4');
    S.answered(p.s, 'q4', T0 + 21 * MIN);
    assert.deepEqual([p.lamp(), p.view().wait.ask, p.view().wait.more, p.s.since], ['permission', null, true, T0 + 20 * MIN]);
    // a third, asked while the second is up, is shown before the first as well
    p.s = asked(p.s, 21 * 60 + 1, by(bash('npm test')), 'q5');
    p.s = asked(p.s, 21 * 60 + 2, by(fetch), 'q6');
    assert.deepEqual([p.view().wait.ask, S.openAsks(p.s)], ['q5', ['q5', 'q6']]);
    S.answered(p.s, 'q5', T0 + 22 * MIN);
    assert.deepEqual([p.view().wait.ask, S.allWaits(p.s).length], ['q6', 2]);
    S.answered(p.s, 'q6', T0 + 23 * MIN);
    assert.deepEqual([p.lamp(), p.view().wait.more], ['permission', true]);
    p.at(24 * 60, 'PermissionDenied', by(long));
    assert.equal(p.lamp(), 'working');
  }
});

test('the same call asked about again is one request, and so is the one that follows a notice of it', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PermissionRequest', bash('npm publish'));
  p.at(1.5, 'PermissionRequest', bash('npm publish'));
  p.at(5, 'PostToolUse', bash('npm publish'));
  assert.equal(p.lamp(), 'working');
  // (two that do not say what they are about cannot be told apart)
  p.at(10, 'PermissionRequest', { tool_name: 'mcp__shop__order' });
  p.at(10.5, 'PermissionRequest', { tool_name: 'mcp__shop__order' });
  p.at(15, 'PostToolUse', { tool_name: 'mcp__shop__order' });
  assert.equal(p.lamp(), 'working');
  p.at(20, 'PreToolUse', bash('npm publish'));
  p.at(27, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  p.at(27.1, 'PermissionRequest', { tool_name: 'WebFetch', tool_input: { url: 'https://two.example/' } });
  assert.equal(p.view().wait.tool, 'WebFetch');
  p.at(30, 'PostToolUse', { tool_name: 'WebFetch', tool_input: { url: 'https://two.example/' } });
  assert.equal(p.lamp(), 'working');
  // one asked about again while it waits behind another is still the one request, over at its one result
  p.at(31, 'PermissionRequest', bash('one'));
  p.at(31.1, 'PermissionRequest', bash('two'));
  p.at(31.2, 'PermissionRequest', bash('two'));
  assert.equal(S.allWaits(p.s).length, 2);
  p.at(33, 'PostToolUse', bash('two'));
  assert.deepEqual([p.lamp(), p.view().wait.subject], ['permission', 'one']);
  p.at(34, 'PostToolUse', bash('one'));
  assert.equal(p.lamp(), 'working');
  // Codex's are followed one at a time for each thread: there the last asked is the one
  const shell = (tool_subject) => ({ tool_name: 'Shell', tool_subject, tool_input: { command: tool_subject } });
  p.s = Object.assign(S.blank(T0), { provider: 'codex' });
  p.at(40, 'UserPromptSubmit');
  p.at(41, 'PermissionRequest', shell('one'));
  p.at(41.1, 'PermissionRequest', shell('two'));
  p.at(45, 'PostToolUse', { tool_name: 'Shell', tool_subject: 'two' });
  assert.equal(p.lamp(), 'working');
});

test('a second request that only begins as one that is waiting does is another request, and is not lost', () => {
  const fetch = (prompt) => ({ tool_name: 'WebFetch', tool_input: { url: 'https://two.example/', prompt } });
  const edit = (old_string) => ({ tool_name: 'Edit', tool_input: { file_path: 'C:\\dev\\a.js', old_string, new_string: 'x' } });
  for (const who of [{}, agent('a1')]) {
    const by = (payload) => Object.assign({}, payload, who);
    const p = play();
    p.at(0, 'UserPromptSubmit');
    // behind one that can be answered here: the same address, to be asked two things
    p.s = asked(p.s, 1, by(bash('one')), 'q1');
    p.at(1.1, 'PermissionRequest', by(fetch('What does it cost?')));
    p.at(1.2, 'PermissionRequest', by(fetch('Who wrote it?')));
    assert.equal(S.allWaits(p.s).length, 3);
    // the first of the two is allowed in its own window and has run: the second is still asked
    p.at(5, 'PostToolUse', by(fetch('What does it cost?')));
    assert.equal(S.allWaits(p.s).length, 2);
    S.answered(p.s, 'q1', T0 + 6 * SEC);
    assert.deepEqual([p.lamp(), p.view().wait.tool], ['permission', 'WebFetch']);
    p.at(8, 'PostToolUse', by(fetch('Who wrote it?')));
    assert.equal(p.lamp(), 'working');
    // behind one that cannot: two changes to the one file
    p.at(10, 'PermissionRequest', by(bash('one')));
    p.at(10.1, 'PermissionRequest', by(edit('a')));
    p.at(10.2, 'PermissionRequest', by(edit('b')));
    assert.equal(S.allWaits(p.s).length, 3);
    p.at(13, 'PostToolUse', by(edit('a')));
    p.at(14, 'PostToolUse', by(bash('one')));
    assert.deepEqual([p.lamp(), p.view().wait.tool, S.allWaits(p.s).length], ['permission', 'Edit', 1]);
    p.at(15, 'PostToolUse', by(edit('b')));
    assert.equal(p.lamp(), 'working');
    // and with nothing in front: the second does not take the place of the first
    p.at(20, 'PermissionRequest', by(edit('a')));
    p.at(20.1, 'PermissionRequest', by(edit('b')));
    assert.equal(S.allWaits(p.s).length, 2);
    p.at(23, 'PostToolUse', by(edit('a')));
    assert.deepEqual([p.lamp(), S.allWaits(p.s).length], ['permission', 1]);
    p.at(24, 'PostToolUse', by(edit('b')));
    assert.equal(p.lamp(), 'working');
    // two calls of a server's tool say what they are about only in all they were given
    p.at(30, 'PermissionRequest', by({ tool_name: 'mcp__github__merge', tool_input: { pr: 7 } }));
    p.at(30.1, 'PermissionRequest', by({ tool_name: 'mcp__github__merge', tool_input: { pr: 8 } }));
    assert.equal(S.allWaits(p.s).length, 2);
    p.at(33, 'PostToolUse', by({ tool_name: 'mcp__github__merge', tool_input: { pr: 7 } }));
    assert.equal(p.lamp(), 'permission');
    p.at(34, 'PostToolUse', by({ tool_name: 'mcp__github__merge', tool_input: { pr: 8 } }));
    assert.equal(p.lamp(), 'working');
    // One that waits behind and does not say all it is for (it was too big to
    // be taken whole) cannot be known to be the one asked again: it is kept.
    p.at(40, 'PermissionRequest', by(bash('one')));
    p.at(40.1, 'PermissionRequest', by({ tool_name: 'Write' }));
    p.at(40.2, 'PermissionRequest', by({ tool_name: 'Write', tool_input: { file_path: 'b.txt', content: 'b' } }));
    assert.equal(S.allWaits(p.s).length, 3);
    p.at(43, 'PostToolUse', by({ tool_name: 'Write' }));
    p.at(44, 'PostToolUse', by(bash('one')));
    assert.deepEqual([p.lamp(), S.allWaits(p.s).length], ['permission', 1]);
    p.at(45, 'PostToolUse', by({ tool_name: 'Write', tool_input: { file_path: 'b.txt', content: 'b' } }));
    assert.equal(p.lamp(), 'working');
    // nothing of what a request was given is kept but whether another's is the same
    p.at(50, 'PermissionRequest', by(edit('a-secret-line')));
    assert.ok(!JSON.stringify(S.allWaits(p.s).map((w) => w.call)).includes('a-secret-line'));
    assert.ok(!JSON.stringify(S.serialize(p.s)).includes('a-secret-line'));
  }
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

test('a session first met by a tool call is at work; one first met by the end of a call is not taken in', () => {
  const p = play();
  assert.equal(p.at(0, 'PostToolUse', bash('npm test')), null);
  assert.equal(p.s, null);
  p.at(1, 'PreToolUse', bash('npm test'));
  assert.deepEqual([p.lamp(), p.view().tool, p.s.since], ['working', 'Bash', T0 + SEC]);
});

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

test('while a conversation is being compacted it says so, and nothing else changes', () => {
  const p = play();
  assert.equal(p.at(0, 'PreCompact', { trigger: 'manual' }), null); // no telling what it is doing
  p.at(0, 'UserPromptSubmit');
  p.at(5, 'PreToolUse', bash('npm test'));
  assert.equal(p.view().compacting, false);
  p.at(30, 'PreCompact', { trigger: 'auto' });
  assert.deepEqual([p.view().compacting, p.lamp(), p.s.since, p.view().subject, p.s.lastEvent], [true, 'working', T0, 'npm test', T0 + 30 * SEC]);
  p.at(50, 'PostCompact', { trigger: 'auto' });
  assert.deepEqual([p.view().compacting, p.lamp(), p.s.turnStart], [false, 'working', T0]);
  // one that was cut short is over by the next of these
  for (const [event, payload] of [['SessionStart', { source: 'compact' }], ['Stop', running()], ['StopFailure', {}], ['UserPromptSubmit', {}]]) {
    p.at(60, 'PreCompact');
    p.at(61, event, payload);
    assert.deepEqual([event, p.view().compacting], [event, false]);
  }
  p.at(70, 'PreCompact');
  S.correct(p.s, { main: 'ready', since: T0 + 71 * SEC }, T0 + 71 * SEC); // Esc
  assert.equal(p.view().compacting, false);
  // by hand between two turns, it stays ready, and what is counted is the compacting
  p.at(3 * 3600, 'PreCompact', { trigger: 'manual' });
  assert.deepEqual([p.view().compacting, p.lamp(), p.view().since, p.view().compactingSince], [true, 'ready', T0 + 71 * SEC, T0 + 3 * 3600 * SEC]);
  p.at(3 * 3600 + 20, 'PostCompact', { trigger: 'manual' });
  assert.deepEqual([p.view().compacting, p.view().since, p.view().compactingSince], [false, T0 + 71 * SEC, null]);
});

test('what was last asked, and what came of it, are kept until the next prompt', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit', { prompt: `  fix the\nbuild ${'x'.repeat(600)}` });
  assert.ok(p.view().asked.startsWith('fix the build xxx'));
  assert.equal(p.view().asked.length, 400);
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(2, 'Stop', running('a1'));
  p.at(60, 'SubagentStop', agent('a1'));
  p.at(61, 'UserPromptSubmit', NOTICE); // nobody typed this
  p.at(90, 'Stop', Object.assign({ last_assistant_message: '**Fixed.**' }, running()));
  assert.ok(p.view().asked.startsWith('fix the build'));
  assert.deepEqual([p.view().said, p.view().turnMs], ['Fixed.', 90 * SEC]);
  p.at(100, 'UserPromptSubmit', { prompt: 'thanks' });
  assert.deepEqual([p.view().asked, p.view().said], ['thanks', null]);
  p.at(101, 'SessionStart', { source: 'compact' });
  assert.equal(p.view().asked, 'thanks');
  assert.ok(!JSON.stringify(S.serialize(p.s)).includes('thanks'));
  p.at(110, 'SessionStart', { source: 'clear' });
  assert.equal(p.view().asked, null);
});

test('when the tool call it is on began', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  assert.equal(p.view().toolSince, null);
  p.at(5, 'PreToolUse', bash('npm test'));
  p.at(6, 'SubagentStart', agent('a1'));
  assert.equal(p.view().agents[0].toolSince, null);
  p.at(9, 'PreToolUse', agent('a1', bash('ls')));
  assert.deepEqual([p.view().toolSince, p.view().agents[0].toolSince], [T0 + 5 * SEC, T0 + 9 * SEC]);
  for (const [event, payload] of [['Stop', running()], ['StopFailure', {}], ['UserPromptSubmit', {}], ['SessionStart', {}], ['Notification', { notification_type: 'idle_prompt' }]]) {
    p.at(20, 'UserPromptSubmit');
    p.at(21, 'PreToolUse', bash('npm test'));
    p.at(22, event, payload);
    assert.deepEqual([event, p.view().tool, p.view().toolSince], [event, null, null]);
  }
});

test('the call it is on is there in full beside its line, and nowhere on disk', () => {
  const p = play();
  const long = `echo one\n${'x'.repeat(600)} the end`;
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'PreToolUse', bash(long));
  assert.deepEqual([p.view().subject.length, p.view().full], [200, long]);
  assert.ok(!JSON.stringify(S.serialize(p.s)).includes('echo one'));
  p.at(2, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'C:\\dev\\api-server\\main.js' } });
  assert.deepEqual([p.view().subject, p.view().full], ['main.js', 'C:\\dev\\api-server\\main.js']);
  // there is an end to it, and it says when it has been reached
  p.at(3, 'PreToolUse', bash('y'.repeat(9000)));
  assert.deepEqual([p.view().full.length, p.view().full.endsWith('y\u2026')], [4000, true]);
  p.at(4, 'PreToolUse', { tool_name: 'Odd' });
  assert.equal(p.view().full, null);
});

test('a call that has ended is no longer timed, and its line stands until the next', () => {
  for (const event of ['PostToolUse', 'PostToolUseFailure', 'PermissionDenied']) {
    const p = play();
    p.at(0, 'UserPromptSubmit');
    p.at(1, 'PreToolUse', bash('npm test'));
    // another that was made alongside has ended: this one goes on
    p.at(5, event, bash('npm run lint'));
    p.at(5, event, { tool_name: 'Read' });
    assert.deepEqual([event, p.view().toolSince, p.view().full], [event, T0 + SEC, 'npm test']);
    p.at(60, event, bash('npm test'));
    assert.deepEqual([event, p.view().toolSince, p.view().full, p.view().tool, p.view().subject], [event, null, null, 'Bash', 'npm test']);
    p.at(70, 'PreToolUse', bash('npm test'));
    assert.equal(p.view().toolSince, T0 + 70 * SEC);
    // one that does not say which it was is taken for the one of its tool
    p.at(80, event, { tool_name: 'Bash' });
    assert.equal(p.view().toolSince, null);
    // a subagent's is its own
    p.at(90, 'PreToolUse', bash('npm test'));
    p.at(90, 'PreToolUse', agent('a1', bash('npm test')));
    p.at(95, event, agent('a1', bash('npm test')));
    assert.deepEqual([p.view().toolSince, p.view().agents[0].toolSince, p.view().agents[0].subject], [T0 + 90 * SEC, null, 'npm test']);
  }
  // asked about first, and run while another is asked about: it is over all the same
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.s = asked(p.s, 1, bash('npm publish'), 'q1');
  p.at(4, 'PreToolUse', bash('npm test'));
  p.at(9, 'PostToolUse', bash('npm test'));
  assert.deepEqual([p.lamp(), p.view().toolSince], ['permission', null]);
});

test("the permission mode is the main conversation's, as last heard", () => {
  const p = play();
  p.at(0, 'SessionStart', { source: 'startup' });
  assert.equal(p.view().mode, null);
  p.at(1, 'UserPromptSubmit', { permission_mode: 'plan' });
  p.at(2, 'SubagentStart', agent('a1', { permission_mode: 'default' }));
  p.at(3, 'PreToolUse', { tool_name: 'Read' });
  p.at(4, 'Stop', Object.assign({ permission_mode: '' }, running()));
  assert.equal(p.view().mode, 'plan');
  p.at(9, 'UserPromptSubmit', { permission_mode: 'acceptEdits' });
  assert.equal(p.view().mode, 'acceptEdits');
  assert.ok(!('mode' in S.serialize(p.s)));
});

test('the opening of the panel sees a turn that finished, and never one that stopped on an error', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(9, 'Stop', { last_assistant_message: 'Done.' });
  assert.deepEqual([S.seeable(p.s, false), S.seeable(p.s, true)], [true, true]);
  // The page was opened on Finished, and says so by the session alone: by the
  // time it is heard the turn may be another, and have stopped on an error.
  p.at(20, 'UserPromptSubmit');
  p.at(29, 'StopFailure', { error: 'rate_limit' });
  assert.equal(S.seeable(p.s, true), false);
  // its row in view for a moment sees it, as ever
  assert.equal(S.seeable(p.s, false), true);
  // and there is nothing to see of one looked at already, or at work
  p.s.unreadAt = null;
  assert.equal(S.seeable(p.s, false), false);
  p.at(40, 'UserPromptSubmit');
  assert.equal(S.seeable(p.s, true), false);
});

test('a turn is said to have been seen as the turn it is, and another the session has finished since is not seen for it', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(9, 'Stop', { last_assistant_message: 'Done.' });
  // the page is told which turn it is: when it ended
  const first = p.view().unreadAt;
  assert.equal(first, T0 + 9 * SEC);
  assert.equal(S.seeable(p.s, false, first), true);
  // By the time the page's word is heard the session has finished another,
  // which nobody has seen: or stopped on an error, with the row in view.
  p.at(20, 'UserPromptSubmit');
  assert.equal(p.view().unreadAt, null);
  p.at(29, 'Stop', { last_assistant_message: 'Done again.' });
  assert.deepEqual([S.seeable(p.s, false, first), S.seeable(p.s, true, first)], [false, false]);
  assert.equal(S.seeable(p.s, true, p.view().unreadAt), true);
  p.at(40, 'UserPromptSubmit');
  p.at(49, 'StopFailure', { error: 'rate_limit' });
  assert.equal(S.seeable(p.s, false, T0 + 29 * SEC), false);
  assert.deepEqual([S.seeable(p.s, false, p.view().unreadAt), S.seeable(p.s, true, p.view().unreadAt)], [true, false]);
  // said by the session alone (no turn is named), it is whichever turn it has, as it was
  assert.deepEqual([S.seeable(p.s, false), S.seeable(p.s, false, null), S.seeable(p.s, false, undefined)], [true, true, true]);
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

  // a file from before the two were kept apart
  const old = S.restore({ state: 'working', since: T0, lastEvent: T0, waitKind: null }, T0 + SEC);
  assert.deepEqual([old.state, old.main, old.wakeBy], ['working', 'working', null]);
  assert.equal(S.restore({ nonsense: 1 }, T0), null);
});

test('what a session was waiting for is still that after a restart: a plan, a question or leave', () => {
  const back = (tool_name) => S.restore(JSON.parse(JSON.stringify(S.serialize(asked(null, 0, { tool_name })))), T0 + MIN).wait.kind;
  assert.deepEqual(['ExitPlanMode', 'AskUserQuestion', 'Bash'].map(back), ['plan', 'question', 'permission']);
  // and one this version has no word for is taken for leave
  assert.equal(S.restore({ state: 'permission', since: T0, lastEvent: T0, waitKind: 'other' }, T0).wait.kind, 'permission');
});

test('a subagent in the background is still at work after a restart, however quiet, and by no more than it takes to know it', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit', { prompt: 'go' });
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(2, 'Stop', running('a1'));
  p.at(60, 'PreToolUse', agent('a1', bash('sleep 300 && echo secret')));
  const saved = JSON.parse(JSON.stringify(S.serialize(p.s)));
  assert.deepEqual(saved.agents, [{ id: 'a1', type: 'Explore', since: T0 + SEC, heard: T0 + MIN }]); // not its task, nor its command
  const again = () => S.restore(JSON.parse(JSON.stringify(saved)), T0 + 2 * MIN);
  const back = again();
  assert.deepEqual([back.state, S.nextTime(back), S.view('x', back, 'x').agents.map((a) => [a.id, a.type, a.since])], ['working', null, [['a1', 'Explore', T0 + SEC]]]);
  // its command takes five minutes, and nobody hears a thing
  assert.equal(S.onTime(back, T0 + 6 * MIN, false), null);
  // it ends as any does
  p.s = back;
  p.at(400, 'SubagentStop', agent('a1'));
  assert.equal(S.nextTime(p.s), T0 + 400 * SEC + S.WAKE_MS);
  // and if it never says so, it is dropped as any is, and its turn is not said to have taken that long
  const quiet = again();
  assert.ok(S.onTime(quiet, T0 + MIN + S.AGENT_QUIET_MS, false));
  assert.deepEqual([quiet.state, quiet.turnMs, Boolean(quiet.unreadAt)], ['ready', null, true]);
  // where Claude Code does not say whether the session is busy, one brought
  // back is let go of after the same silence; said to be busy, it stays
  const unsaid = again();
  assert.equal(S.onTime(unsaid, T0 + 6 * MIN, null), null);
  assert.ok(S.onTime(unsaid, T0 + MIN + S.AGENT_QUIET_MS, null));
  assert.equal(unsaid.state, 'ready');
  const busy = again();
  assert.equal(S.onTime(busy, T0 + MIN + S.AGENT_QUIET_MS, true), null);
  assert.equal(busy.state, 'working');
  // (one that was heard to start in this run is not doubted for a status that says nothing)
  const seen = play();
  seen.at(0, 'UserPromptSubmit', { prompt: 'go' });
  seen.at(1, 'SubagentStart', agent('a1'));
  seen.at(2, 'Stop', running('a1'));
  assert.equal(S.onTime(seen.s, T0 + MIN + S.AGENT_QUIET_MS, null), null);
  assert.equal(seen.s.agents.size, 1);
  // (heard to have ended, it is)
  p.s = again();
  p.at(300, 'Stop', running());
  assert.equal(p.view().turnMs, 300 * SEC);
  // one that had been quiet for that long already is not taken back: the
  // session works until it is heard from, or is woken, or not
  const late = S.restore(saved, T0 + MIN + S.AGENT_QUIET_MS);
  assert.deepEqual([late.state, late.agents.size], ['working', 0]);
  S.onTime(late, S.nextTime(late), false);
  assert.equal(late.state, 'ready');
});

test("what a subagent in the background was asking is still that subagent's after a restart, and is over when it is", () => {
  const p = play();
  p.at(0, 'UserPromptSubmit', { prompt: 'go' });
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(1, 'SubagentStart', agent('a2'));
  p.at(2, 'Stop', running('a1', 'a2'));
  p.at(60, 'PermissionRequest', agent('a2', bash('curl -H "Authorization: secret"')));
  const saved = JSON.parse(JSON.stringify(S.serialize(p.s)));
  assert.ok(!JSON.stringify(saved).includes('secret'));
  const again = (sec) => S.restore(JSON.parse(JSON.stringify(saved)), T0 + sec * SEC);
  p.s = again(120);
  assert.deepEqual([p.lamp(), p.s.since, p.view().wait.agent, p.view().agents.map((a) => a.waiting)], ['permission', T0 + MIN, 'Explore', [false, true]]);
  // the other going on with its work is no answer; its own call having run is
  p.at(125, 'PostToolUse', agent('a1', bash('ls')));
  assert.equal(p.lamp(), 'permission');
  p.at(130, 'PostToolUse', agent('a2', bash('curl -H "Authorization: secret"')));
  assert.equal(p.lamp(), 'working');
  // or it has ended, and what it asked went with it
  p.s = again(120);
  p.at(130, 'SubagentStop', agent('a2'));
  p.at(131, 'SubagentStop', agent('a1'));
  S.onTime(p.s, S.nextTime(p.s), null);
  assert.equal(p.lamp(), 'ready');
  // one that waits is quiet for as long as it does: it is not dropped for that
  const late = again(60 + 30 * 60);
  assert.deepEqual([late.state, [...late.agents.keys()], S.view('x', late, 'x').wait.agent], ['permission', ['a2'], 'Explore']);
  assert.equal(S.onTime(late, T0 + 2 * 60 * MIN, false), null);
  // what the main conversation asked is its own, as it was
  p.s = again(120);
  p.at(130, 'PostToolUse', agent('a2', bash('curl -H "Authorization: secret"')));
  p.at(135, 'UserPromptSubmit', { prompt: 'and then' });
  p.at(136, 'PermissionRequest', bash('npm publish'));
  const own = S.restore(JSON.parse(JSON.stringify(S.serialize(p.s))), T0 + 140 * SEC);
  assert.deepEqual([own.state, own.wait.kind, S.view('x', own, 'x').wait.agent, own.agents.size], ['permission', 'permission', null, 2]);
  // and a file that names one who was not kept leaves it with the session
  const lost = S.restore(Object.assign({}, saved, { waitAgent: 'a9' }), T0 + 120 * SEC);
  assert.deepEqual([lost.state, lost.wait.kind], ['permission', 'permission']);
});

test('what a subagent was asking before a restart is over at the next prompt that is typed, if nothing has been heard from it', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit', { prompt: 'go' });
  p.at(1, 'SubagentStart', agent('a1'));
  p.at(2, 'Stop', running('a1'));
  p.at(60, 'PermissionRequest', agent('a1', bash('npm publish')));
  const saved = JSON.parse(JSON.stringify(S.serialize(p.s)));
  const again = (sec) => S.restore(JSON.parse(JSON.stringify(saved)), T0 + sec * SEC);
  // It was answered, and the subagent ended, while the widget was shut, and
  // Claude Code's record of the session has no status to say so. A result
  // handed to the conversation is nobody typing, and no sign of it.
  p.s = again(120);
  p.at(125, 'UserPromptSubmit', NOTICE);
  assert.equal(p.lamp(), 'permission');
  // A prompt that is typed is: it ends what the main conversation was asking
  // too, and the lamp is not red through the whole of the turn it begins.
  p.at(130, 'UserPromptSubmit', { prompt: 'and then' });
  assert.deepEqual([p.lamp(), p.view().agents.map((a) => a.waiting)], ['working', [false]]);
  // (the subagent is as any brought back and not heard from: let go of after its silence)
  assert.ok(S.onTime(p.s, T0 + 60 * SEC + S.AGENT_QUIET_MS, null));
  assert.equal(p.s.agents.size, 0);
  // One that has asked again since the restart is there to say when it is
  // answered, as any subagent is: that is not over at a prompt.
  p.s = again(120);
  p.at(125, 'PermissionRequest', agent('a1', bash('npm publish')));
  p.at(130, 'UserPromptSubmit', { prompt: 'and then' });
  assert.equal(p.lamp(), 'permission');
  p.at(140, 'PostToolUse', agent('a1', bash('npm publish')));
  assert.equal(p.lamp(), 'working');
});

test('only subagents that outlive a turn are kept, and only those that make sense are brought back', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(1, 'SubagentStart', agent('fore'));
  assert.deepEqual(S.serialize(p.s).agents, []); // the turn itself is what is at work
  p.at(2, 'Stop', running('back'));
  const saved = S.serialize(p.s);
  // (a Codex session's are found again by their own files)
  assert.deepEqual([saved.agents.map((a) => a.id), S.serialize(Object.assign({}, p.s, { provider: 'codex' })).agents], [['back'], []]);
  const odd = [null, 7, { id: '' }, { id: 'x', heard: 'now' }, { id: 'y', heard: T0 + 9 * MIN }, { id: 'z', heard: T0 }];
  const back = S.restore(Object.assign({}, saved, { agents: odd }), T0 + MIN);
  assert.deepEqual([...back.agents.values()].map((a) => [a.id, a.type, a.since, a.heard]), [['y', 'agent', T0 + MIN, T0 + MIN], ['z', 'agent', T0, T0]]);
  // a file from before they were kept has none
  assert.deepEqual([S.restore(Object.assign({}, saved, { agents: undefined }), T0 + MIN).wakeBy, S.restore(Object.assign({}, saved, { agents: 'x' }), T0 + MIN).agents.size], [T0 + MIN + S.WAKE_MS, 0]);
});

// ------------------------------------------------- allowed from now on

const SUGGESTED = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run deploy:*' }], behavior: 'allow', destination: 'localSettings' };

test('what Claude Code would offer as "always" is offered here, in words, and handed back as it came', () => {
  const s = S.onEvent(null, 'UserPromptSubmit', { session_id: 'a', prompt: 'go' }, T0).session;
  S.onEvent(s, 'PermissionRequest', { session_id: 'a', tool_name: 'Bash', tool_input: { command: 'npm run deploy' }, permission_suggestions: [SUGGESTED] }, T0 + 5000, 'q1');
  assert.strictEqual(S.view('a', s, 'a').wait.always, 'Bash(npm run deploy:*) in this project');
  assert.deepStrictEqual(S.alwaysFor(s, 'q1'), SUGGESTED);
  assert.notStrictEqual(S.alwaysFor(s, 'q1'), SUGGESTED); // a copy
  assert.strictEqual(S.alwaysFor(s, 'q2'), null);
  // once it can no longer be answered from here, nothing is offered
  S.unask(s, 'q1');
  assert.strictEqual(S.view('a', s, 'a').wait.always, null);
});

test('only a rule that allows is offered as "always"', () => {
  const of = (...list) => S.alwaysOf({ permission_suggestions: list });
  assert.strictEqual(of(), null);
  assert.strictEqual(S.alwaysOf({}), null);
  assert.strictEqual(S.alwaysOf({ permission_suggestions: 'yes' }), null);
  assert.strictEqual(of({ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'deny', destination: 'session' }), null);
  assert.strictEqual(of({ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }), null);
  assert.strictEqual(of({ type: 'addDirectories', directories: ['C:/'], destination: 'session' }), null);
  assert.strictEqual(of({ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'toString' }), null);
  assert.strictEqual(of({ type: 'addRules', rules: [{ ruleContent: 'x' }], behavior: 'allow', destination: 'session' }), null);
  assert.strictEqual(of({ type: 'addRules', rules: [], behavior: 'allow', destination: 'session' }), null);
  assert.strictEqual(of({ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'x'.repeat(400) }], behavior: 'allow', destination: 'session' }), null);
  assert.strictEqual(of({ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'a\nb' }], behavior: 'allow', destination: 'session' }), null);
  // (the mode that accepts edits lets through more than edits: it is not ours to offer)
  assert.strictEqual(of({ type: 'setMode', mode: 'acceptEdits', destination: 'session' }), null);
  // the first that can be offered is the one
  const got = of({ type: 'setMode', mode: 'plan', destination: 'session' }, { type: 'addRules', rules: [{ toolName: 'Read' }, { toolName: 'mcp__github__get_issue' }], behavior: 'allow', destination: 'userSettings' });
  assert.strictEqual(got.text, 'Read, mcp__github__get_issue in every project');
});

test('a request that cannot be read in full is not offered as "always" either', () => {
  const s = S.onEvent(null, 'UserPromptSubmit', { session_id: 'a', prompt: 'go' }, T0).session;
  S.onEvent(s, 'PermissionRequest', { session_id: 'a', tool_name: 'Bash', tool_input: { command: 'x'.repeat(5000) }, permission_suggestions: [SUGGESTED] }, T0 + 5000, 'q1');
  assert.strictEqual(S.view('a', s, 'a').wait.more, true);
  assert.strictEqual(S.view('a', s, 'a').wait.always, null);
  assert.strictEqual(S.alwaysFor(s, 'q1'), null);
});

test('a reason for stopping that is no reason we know is an API error, whatever it is called', () => {
  for (const error of ['constructor', 'toString', '__proto__', 'something new', undefined, 42]) {
    const s = S.onEvent(null, 'UserPromptSubmit', { session_id: 'a', prompt: 'go' }, T0).session;
    S.onEvent(s, 'StopFailure', { session_id: 'a', error }, T0 + 5000);
    assert.strictEqual(s.failure, 'API error', String(error));
    // and it can be sent to the page as it is
    structuredClone(S.view('a', s, 'a'));
  }
});

test('a session restored with only its subagents at work does not count the time the widget was away as its turn', () => {
  const s = S.onEvent(null, 'UserPromptSubmit', { session_id: 'a', prompt: 'go' }, T0).session;
  S.onEvent(s, 'SubagentStart', { session_id: 'a', agent_id: 'a1', agent_type: 'Explore' }, T0 + 1000);
  S.onEvent(s, 'Stop', { session_id: 'a', background_tasks: [{ id: 'a1', type: 'subagent', status: 'running' }] }, T0 + 2000);
  const later = T0 + 11 * 60 * 60 * 1000;
  const back = S.restore(JSON.parse(JSON.stringify(S.serialize(s))), later);
  assert.strictEqual(back.state, 'working');
  // nothing wakes it: the turn is over, and is not said to have taken eleven hours
  const r = S.onTime(back, back.wakeBy + 1, false);
  assert.ok(r);
  assert.strictEqual(back.state, 'ready');
  assert.strictEqual(back.turnMs, null);
});

test('a session is called by its folder, and one in the user\'s own folder is called Home', () => {
  assert.strictEqual(S.folderLabel('C:\\Users\\sam\\dev\\api-server', 'C:\\Users\\sam'), 'api-server');
  assert.strictEqual(S.folderLabel('/home/sam/dev/api-server', '/home/sam'), 'api-server');
  assert.strictEqual(S.folderLabel('C:\\Users\\sam', 'C:\\Users\\sam'), 'Home');
  // however the folder is written
  assert.strictEqual(S.folderLabel('c:/users/sam/', 'C:\\Users\\sam'), 'Home');
  assert.strictEqual(S.folderLabel('/home/sam', '/home/sam/'), 'Home');
  // (a folder that only has the same name is not it)
  assert.strictEqual(S.folderLabel('D:\\work\\sam', 'C:\\Users\\sam'), 'sam');
  // a folder that is not known has no name, and with no home folder known every folder has its own
  assert.strictEqual(S.folderLabel(null, 'C:\\Users\\sam'), null);
  assert.strictEqual(S.folderLabel('', 'C:\\Users\\sam'), null);
  assert.strictEqual(S.folderLabel('C:\\Users\\sam', ''), 'sam');
});

test('a session is called by the name its user gave it, or else by its folder', () => {
  const own = (s) => S.ownLabel('0123456789ab', s, 'C:\\Users\\sam');
  assert.deepEqual(own({ cwd: 'C:\\dev\\api', name: 'the release', nameSource: 'user' }), { chosen: true, label: 'the release' });
  // (one made from the folder is not a name anybody chose)
  assert.deepEqual(own({ cwd: 'C:\\dev\\api', name: 'api-e7', nameSource: 'derived' }), { chosen: false, label: 'api' });
  assert.deepEqual(own({ cwd: 'c:/users/sam/', name: null, nameSource: null }), { chosen: false, label: 'Home' });
  assert.deepEqual(own({ cwd: null, name: 'api-e7', nameSource: null }), { chosen: false, label: 'api-e7' });
  assert.deepEqual(own({ cwd: null, name: null, nameSource: null }), { chosen: false, label: 'session 01234567' });
});

test('sessions that would be called the same are told apart', () => {
  const labels = (rows, marked) => {
    const map = new Map(rows.map(([id, provider, cwd, name, nameSource]) => [id, { provider, cwd, name: name || null, nameSource: nameSource || (name ? 'derived' : null) }]));
    return [...S.labels(map, { home: 'C:\\Users\\sam', names: { claude: 'Claude', codex: 'Codex' }, marked }).values()];
  };
  const api = 'C:\\dev\\api';
  assert.deepEqual(labels([['aaaaaa', 'claude', api], ['bbbbbb', 'claude', 'C:\\dev\\web']]), ['api', 'web']);
  // two of one agent's in a folder: by the names Claude Code has for them, or by the beginning of their ids
  assert.deepEqual(labels([['aaaaaa', 'claude', api, 'api-e7'], ['bbbbbb', 'claude', api, 'api-ec']]), ['api-e7', 'api-ec']);
  assert.deepEqual(labels([['aaaaaa', 'claude', api, 'api'], ['bbbbbb', 'claude', api]]), ['api \u00b7 aaaa', 'api \u00b7 bbbb']);
  // one of each agent's: by whose it is, which on the panel its mark says
  const both = [['aaaaaa', 'claude', api], ['bbbbbb', 'codex', api]];
  assert.deepEqual(labels(both), ['api \u00b7 Claude', 'api \u00b7 Codex']);
  assert.deepEqual(labels(both, true), ['api', 'api']);
  assert.deepEqual(labels([...both, ['cccccc', 'codex', api]], true), ['api', 'api \u00b7 bbbb', 'api \u00b7 cccc']);
  // a name somebody chose is left as it is, whatever else is called that
  assert.deepEqual(labels([['aaaaaa', 'claude', 'C:\\dev\\web', 'api', 'user'], ['bbbbbb', 'claude', api]]), ['api', 'api \u00b7 bbbb']);
});

test('a saved row that cannot be read is left out by itself, and the rest are brought back', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  const good = S.serialize(p.s);
  const rows = [null, 7, 'x', {}, [], ['no record'], ['nothing', null], ['nonsense', { nonsense: 1 }], [null, good], [42, good], ['', good], ['x', good]];
  assert.deepEqual(S.restoreAll(rows, T0 + SEC).map(([id, s]) => [id, s.state]), [['x', 'working']]);
  for (const none of [undefined, null, 'rows', { x: good }]) assert.deepEqual(S.restoreAll(none, T0), []);
});

test('a tool call in the middle of a turn moves only the times of what is kept, and anything a user would miss moves more', () => {
  const p = play();
  const removed = [];
  const kept = () => S.standing({ sessions: [['x', S.serialize(p.s)]], dismissed: removed, ended: [] });
  const moved = (does) => {
    const was = kept();
    does();
    return kept() !== was;
  };
  p.at(0, 'UserPromptSubmit', { prompt: 'go' });
  assert.equal(moved(() => p.at(5, 'PreToolUse', bash('npm test'))), false);
  assert.equal(moved(() => p.at(9, 'PostToolUse', bash('npm test'))), false);
  assert.equal(moved(() => p.at(10, 'PermissionRequest', bash('npm publish'))), true);
  assert.equal(moved(() => p.at(30, 'PostToolUse', bash('npm publish'))), true);
  assert.equal(moved(() => p.at(40, 'SubagentStart', agent('a1'))), false); // (the turn is what is at work)
  assert.equal(moved(() => p.at(50, 'Stop', running('a1'))), true);
  assert.equal(moved(() => p.at(55, 'PreToolUse', agent('a1', bash('ls')))), false);
  assert.equal(moved(() => p.at(60, 'SubagentStop', agent('a1'))), true);
  p.at(61, 'UserPromptSubmit', NOTICE);
  assert.equal(moved(() => p.at(90, 'Stop', running())), true);
  // looked at, and taken off the widget
  assert.equal(moved(() => (p.s.unreadAt = null)), true);
  assert.equal(moved(() => removed.push(['x', T0])), true);
});

test('that a command was left running is kept over a restart, and not the command', () => {
  const p = play();
  p.at(0, 'UserPromptSubmit');
  p.at(9, 'Stop', { background_tasks: [{ id: 'b1', type: 'shell', status: 'running', command: 'npm run dev -- --token secret' }] });
  const saved = JSON.parse(JSON.stringify(S.serialize(p.s)));
  assert.ok(!JSON.stringify(saved).includes('secret'));
  const back = S.restore(saved, T0 + MIN);
  assert.deepEqual([back.bg, back.bgSince], [[S.BG_UNNAMED], T0 + 9 * SEC]);
  // and with none running there is none to speak of
  p.at(10, 'Stop', { background_tasks: [] });
  assert.equal(S.restore(JSON.parse(JSON.stringify(S.serialize(p.s))), T0 + MIN).bg, null);
});

test('that a session is a run in a script is kept over a restart', () => {
  const s = Object.assign(S.blank(T0), { script: true });
  assert.equal(S.restore(JSON.parse(JSON.stringify(S.serialize(s))), T0).script, true);
  assert.ok(!S.restore(JSON.parse(JSON.stringify(S.serialize(S.blank(T0)))), T0).script);
});

test("that a session is known only from Claude Code's list is kept over a restart, until it is heard from", () => {
  const over = (s, at) => S.restore(JSON.parse(JSON.stringify(S.serialize(s))), at);
  const back = over(Object.assign(S.blank(T0), { registryOnly: true, cwd: 'C:\\dev\\api' }), T0 + MIN);
  assert.equal(back.registryOnly, true);
  const heard = S.onEvent(back, 'UserPromptSubmit', { prompt: 'go' }, T0 + 2 * MIN).session;
  assert.equal(over(heard, T0 + 3 * MIN).registryOnly, false);
  // (a file from before it was kept says nothing of it)
  assert.equal(S.restore({ state: 'ready', since: T0, lastEvent: T0 }, T0 + MIN).registryOnly, false);
});

test('the model and the room there is are kept over a restart, and how full it was is read afresh', () => {
  const s = Object.assign(S.blank(T0), { context: { model: 'Opus 5.6', percent: 41, tokens: 82000, size: 200000, exact: true } });
  const back = () => S.restore(JSON.parse(JSON.stringify(S.serialize(s))), T0).context;
  assert.deepEqual(back(), { model: 'Opus 5.6', percent: null, tokens: null, size: 200000 });
  s.context = null;
  assert.equal(back(), null);
});
