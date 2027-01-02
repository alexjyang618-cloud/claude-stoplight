const { test } = require('node:test');
const assert = require('node:assert/strict');

const codex = require('../lib/codex-sessions');
const sessions = require('../lib/sessions');

const T = 1_800_000_000_000;
const SEC = 1000;
const MIN = 60 * SEC;

const meta = (extra) => Object.assign({ kind: 'meta', at: T, id: 'thread-1', session: 'thread-1', cwd: 'C:\\dev\\alpha', originator: 'codex-tui', source: 'cli', sub: null, version: '0.180.0' }, extra);
const start = (at, turn = 't1') => ({ kind: 'start', at, turn, window: 258400 });
const call = (at, id, tool, subject, extra) => Object.assign({ kind: 'call', at, call: id, tool, subject, full: null, question: null, waits: false }, extra);
const result = (at, id) => ({ kind: 'result', at, call: id });
const end = (at, extra) => Object.assign({ kind: 'end', at, turn: 't1', said: 'All done.', error: null, ms: 1000 }, extra);

// Plays records through a follower into a session, as main.js does.
function player(thread = 'thread-1') {
  const f = codex.follower(thread);
  const p = { f, s: null, reacts: [], facts: [] };
  p.apply = (events, at) => {
    for (const [name, payload] of events || []) {
      const r = sessions.onEvent(p.s, name, payload, at);
      if (!r) continue;
      p.s = r.session;
      if (r.react) p.reacts.push(r.react);
    }
  };
  p.take = (rec) => {
    const out = codex.take(f, rec);
    if (!out) return out;
    p.facts.push(out);
    p.apply(out.events, rec.at);
    return out;
  };
  p.view = () => sessions.view('thread-1', p.s, 'alpha');
  return p;
}

test('a turn is followed from its start to its end, with what it is doing on the way', () => {
  const p = player();
  p.take(meta());
  assert.equal(p.s, null);
  p.take(start(T));
  assert.equal(p.s.state, 'working');
  assert.equal(p.s.cwd, 'C:\\dev\\alpha');
  assert.deepEqual(p.take({ kind: 'prompt', at: T + 10, text: '  make it\n faster ', from: 'item' }).asked, 'make it faster');
  p.take(call(T + 2 * SEC, 'c1', 'Shell', 'npm test'));
  assert.deepEqual([p.view().tool, p.view().subject], ['Shell', 'npm test']);
  p.take(result(T + 9 * SEC, 'c1'));
  assert.equal(p.s.state, 'working');
  p.take(call(T + 10 * SEC, 'c2', 'Edit', 'main.js'));
  assert.deepEqual([p.view().tool, p.view().subject], ['Edit', 'main.js']);
  p.take(result(T + 11 * SEC, 'c2'));
  p.take(end(T + 2 * MIN));
  assert.equal(p.s.state, 'ready');
  assert.equal(p.s.said, 'All done.');
  assert.equal(p.view().unread, true);
  assert.deepEqual(p.reacts, ['done']);
  assert.equal(p.f.turn, null);
  assert.equal(p.f.endedAt, T + 2 * MIN);
});

test('the call it is on is there in full, and timed until its result, not until it is allowed', () => {
  const p = player();
  const long = `npm publish ${'x'.repeat(300)} --tag next`;
  p.take(meta());
  p.take(start(T));
  p.take(call(T + SEC, 'c1', 'Shell', `${long.slice(0, 199)}\u2026`, { full: long }));
  assert.deepEqual([p.view().full, p.view().toolSince], [long, T + SEC]);
  const got = codex.asked(p.f, { tool_name: 'Bash', tool_input: { command: long } });
  p.s = sessions.onEvent(p.s, got.event[0], got.event[1], T + 2 * SEC, 'q1').session;
  // allowed, it is only now running
  p.apply([codex.answered(p.f)], T + 20 * SEC);
  assert.deepEqual([p.s.state, p.view().full, p.view().toolSince], ['working', long, T + SEC]);
  p.take(result(T + 60 * SEC, 'c1'));
  assert.deepEqual([p.view().full, p.view().toolSince, p.view().tool], [null, null, 'Shell']);
  // one with nothing more to read of it
  p.take(call(T + 61 * SEC, 'c2', 'Plan', null));
  assert.deepEqual([p.view().full, p.view().toolSince], [null, T + 61 * SEC]);
  p.take(result(T + 62 * SEC, 'c2'));
  assert.equal(p.view().toolSince, null);
});

test('a turn that fails says why, and one cut short is neither finished nor failed', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  p.take(end(T + 5 * SEC, { said: null, error: 'usage limit' }));
  assert.equal(p.s.state, 'ready');
  assert.equal(p.s.failure, 'usage limit');
  assert.deepEqual(p.reacts, ['flinch']);

  p.take(start(T + MIN, 't2'));
  assert.equal(p.s.failure, null);
  p.take(call(T + MIN + SEC, 'c1', 'Shell', 'sleep 100'));
  p.take({ kind: 'abort', at: T + MIN + 5 * SEC, turn: 't2', reason: 'interrupted' });
  assert.equal(p.s.state, 'ready');
  assert.equal(p.view().unread, false);
  assert.equal(p.s.failure, null);
  assert.equal(p.s.tool, null);

  p.take(start(T + 2 * MIN, 't3'));
  p.take({ kind: 'abort', at: T + 2 * MIN + SEC, turn: 't3', reason: 'budget_limited' });
  assert.equal(p.s.failure, 'budget used up');
});

test('a question that holds the turn up is a wait for the user until it is answered', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  p.take(call(T + SEC, 'q1', 'Question', 'Which database?', { question: 'Which database?', waits: true }));
  assert.equal(p.s.state, 'permission');
  assert.deepEqual([p.view().wait.kind, p.view().wait.subject], ['question', 'Which database?']);
  p.take(result(T + 30 * SEC, 'q1'));
  assert.equal(p.s.state, 'working');
  // one that does not hold the turn up is only what it is doing
  p.take(call(T + 31 * SEC, 'q2', 'Question', 'Shall I go on?', { question: 'Shall I go on?' }));
  assert.equal(p.s.state, 'working');
  assert.equal(p.view().tool, 'Question');
});

test('asked for permission, it waits on the user until that call has its result', () => {
  const p = player();
  p.take(meta());
  p.take({ kind: 'turn', at: T, turn: 't1', model: 'gpt-6-luna', cwd: 'C:\\dev\\alpha', reviewer: 'user', policy: 'on-request', effort: 'high' });
  p.take(start(T));
  p.take(call(T + SEC, 'c1', 'Shell', 'npm publish'));
  const hook = { session_id: 'thread-1', tool_name: 'Bash', tool_input: { command: 'npm publish', description: 'Publishes the package' } };
  const got = codex.asked(p.f, hook);
  assert.equal(got.review, undefined);
  assert.equal(got.event[0], 'PermissionRequest');
  p.s = sessions.onEvent(p.s, got.event[0], got.event[1], T + 2 * SEC, 'q1').session;
  assert.equal(p.s.state, 'permission');
  const w = p.view().wait;
  assert.deepEqual([w.kind, w.tool, w.subject, w.full, w.ask, w.more], ['permission', 'Shell', 'npm publish', 'npm publish', 'q1', false]);
  // another call's result in the meantime is not its answer
  p.take(call(T + 3 * SEC, 'c0', 'Web', 'example.com'));
  p.take(result(T + 4 * SEC, 'c0'));
  assert.equal(p.s.state, 'permission');
  p.take(result(T + 40 * SEC, 'c1'));
  assert.equal(p.s.state, 'working');
  assert.equal(p.f.awaited, null);
});

test('answered from the panel, or seen to be running, the wait is over before the file says so', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  p.take(call(T + SEC, 'c1', 'Edit', 'main.js'));
  const patch = '*** Begin Patch\n*** Update File: src/main.js\n@@\n-a\n+b\n*** Add File: C:\\dev\\alpha\\notes.md\n+x\n*** End Patch';
  const got = codex.asked(p.f, { tool_name: 'apply_patch', tool_input: { command: patch } });
  p.s = sessions.onEvent(p.s, got.event[0], got.event[1], T + 2 * SEC, 'q7').session;
  assert.deepEqual([p.view().wait.tool, p.view().wait.subject], ['Edit', 'main.js +1 more']);
  assert.equal(p.view().wait.full, patch);
  const over = codex.answered(p.f);
  p.apply([over], T + 20 * SEC);
  assert.equal(p.s.state, 'working');
  assert.equal(codex.answered(p.f), null);
  // and the result, when it comes, changes nothing
  p.take(result(T + 21 * SEC, 'c1'));
  assert.equal(p.s.state, 'working');
});

test('with a reviewer of its own, a request is not the user\'s to answer at once; a script is never asked', () => {
  const p = player();
  p.take(meta());
  p.take({ kind: 'turn', at: T, turn: 't1', model: null, cwd: null, reviewer: 'auto_review', policy: 'on-request', effort: null });
  p.take(start(T));
  const got = codex.asked(p.f, { tool_name: 'Bash', tool_input: { command: 'git push' } });
  assert.equal(got.review, true);
  assert.equal(got.event[0], 'PermissionRequest');

  const script = codex.follower('thread-2');
  codex.take(script, meta({ id: 'thread-2', session: 'thread-2', source: 'exec', originator: 'codex_exec' }));
  assert.deepEqual(codex.asked(script, { tool_name: 'Bash', tool_input: { command: 'git push' } }), { skip: true });
  assert.equal(codex.isScript(script), true);
});

test('what Codex asks leave for is named as its own calls are', () => {
  assert.deepEqual(codex.requestOf({ tool_name: 'Bash', tool_input: { command: 'curl example.com', description: 'network-access example.com' } }).tool_name, 'Network');
  assert.equal(codex.requestOf({ tool_name: 'write_stdin', tool_input: { chars: 'y\n' } }).tool_subject, 'input to a running command');
  assert.equal(codex.requestOf({ tool_name: 'request_permissions', tool_input: { reason: 'To write outside the workspace' } }).tool_subject, 'To write outside the workspace');
  const mcp = codex.requestOf({ tool_name: 'mcp__github__create_issue', tool_input: { title: 'x' } });
  assert.equal(mcp.tool_name, 'mcp__github__create_issue');
  assert.equal(Object.hasOwn(mcp, 'tool_subject'), false);
  assert.equal(codex.requestOf({ tool_name: 'Bash', tool_input: 'nonsense' }).tool_input, null);
  assert.equal(codex.requestOf(null).tool_name, 'Tool');
});

test('the figures in a file are passed on: how full the context is, the limits, the model', () => {
  const p = player();
  p.take(meta());
  assert.deepEqual(p.take({ kind: 'turn', at: T, turn: 't1', model: 'gpt-6-luna', cwd: null, reviewer: 'user', policy: 'never', effort: null }), { model: 'gpt-6-luna' });
  const limits = { primary: { used_percent: 12, window_minutes: 300, resets_at: 1 } };
  const out = p.take({ kind: 'tokens', at: T + SEC, context: { tokens: 51000, window: 258400, percent: 16 }, limits });
  assert.deepEqual(out, { context: { tokens: 51000, window: 258400, percent: 16 }, limits });
  assert.equal(p.take({ kind: 'tokens', at: T + SEC, context: null, limits: null }), null);
  assert.equal(p.take({ kind: 'usage', at: T + SEC }), null);
  assert.equal(p.take(null), null);
  assert.equal(p.f.lastAt, T + SEC);
  // a session that asks for nothing says so
  p.take(start(T + 2 * SEC));
  assert.equal(p.s.mode, 'bypassPermissions');
});

test('a subagent\'s file is its parent\'s subagent, and Codex\'s own helpers are nobody\'s', () => {
  const parent = player();
  parent.take(meta());
  parent.take(start(T));
  parent.take(call(T + SEC, 'c1', 'Agent', 'look at the tests'));

  const child = codex.follower('thread-9');
  assert.equal(codex.take(child, meta({ id: 'thread-9', session: 'thread-1', source: 'subagent', sub: { parent: 'thread-1', kind: 'spawn', role: 'explorer', name: 'Ada' } })), null);
  assert.equal(codex.isAgent(child), true);
  assert.equal(codex.isSession(child), false);
  assert.equal(codex.sessionOf(child), 'thread-1');
  parent.apply(codex.take(child, start(T + 2 * SEC)).events, T + 2 * SEC);
  parent.apply(codex.take(child, call(T + 3 * SEC, 'k1', 'Shell', 'npm test')).events, T + 3 * SEC);
  let v = parent.view();
  assert.equal(v.agents.length, 1);
  assert.deepEqual([v.agents[0].id, v.agents[0].type, v.agents[0].tool, v.agents[0].subject], ['thread-9', 'explorer', 'Shell', 'npm test']);
  // the parent's own call is still what the parent is doing
  assert.equal(v.tool, 'Agent');
  parent.apply(codex.take(child, end(T + 20 * SEC)).events, T + 20 * SEC);
  v = parent.view();
  assert.equal(v.agents.length, 0);
  assert.equal(parent.s.state, 'working');

  // one that it launches in turn is the same session's, and not its own
  const leaf = codex.follower('thread-10');
  codex.take(leaf, meta({ id: 'thread-10', session: 'thread-1', source: 'subagent', sub: { parent: 'thread-9', kind: 'spawn', role: null, name: null } }));
  assert.equal(codex.sessionOf(leaf), 'thread-1');
  // (an older file says only who launched it)
  const older = codex.follower('thread-11');
  codex.take(older, meta({ id: 'thread-11', session: 'thread-11', source: 'subagent', sub: { parent: 'thread-9', kind: 'spawn', role: null, name: null } }));
  assert.equal(codex.sessionOf(older), 'thread-9');

  const helper = codex.follower('thread-8');
  codex.take(helper, meta({ id: 'thread-8', session: 'thread-1', source: 'subagent', sub: { parent: 'thread-1', kind: 'guardian', role: null, name: null } }));
  assert.equal(codex.isAgent(helper), false);
  assert.equal(codex.isSession(helper), false);
});

test('only the calls still open are remembered, and a new turn forgets them', () => {
  const f = codex.follower('thread-1');
  codex.take(f, meta());
  codex.take(f, start(T));
  for (let i = 0; i < 100; i++) codex.take(f, call(T + i, `c${i}`, 'Shell', `echo ${i}`));
  assert.equal(f.calls.size, 64);
  assert.equal(f.calls.has('c99'), true);
  codex.asked(f, { tool_name: 'Bash', tool_input: { command: 'echo 99' } });
  assert.deepEqual([...f.awaited.calls], ['c99']);
  codex.take(f, start(T + MIN, 't2'));
  assert.equal(f.calls.size, 0);
  assert.equal(f.awaited, null);
  // asked with no call on record: any result is taken for its answer
  codex.asked(f, { tool_name: 'Bash', tool_input: { command: 'x' } });
  assert.equal(f.awaited.calls.size, 0);
  assert.equal(codex.take(f, result(T + MIN + SEC, 'unknown')).events.length, 1);
});

// A session in the middle of a turn, with these calls made together, and asked about one of them.
function asking(calls, hook, ask = 'q1') {
  const p = player();
  p.take(meta());
  p.take(start(T));
  calls.forEach((c, i) => p.take(call(T + SEC + i, ...c)));
  const got = codex.asked(p.f, hook);
  p.s = sessions.onEvent(p.s, got.event[0], got.event[1], T + 2 * SEC, ask).session;
  return p;
}
const bash = (command, description) => ({ tool_name: 'Bash', tool_input: description ? { command, description } : { command } });

test('the result of another call made alongside is not the answer to what was asked', () => {
  const p = asking([['a', 'Shell', 'npm publish'], ['b', 'Shell', 'git status']], bash('npm publish'));
  p.take(result(T + 3 * SEC, 'b'));
  assert.equal(p.s.state, 'permission');
  assert.deepEqual(sessions.openAsks(p.s), ['q1']);
  p.take(result(T + 9 * SEC, 'a'));
  assert.equal(p.s.state, 'working');
  assert.deepEqual(sessions.openAsks(p.s), []);
});

test('nor is a call that is written down while Codex asks in its own window', () => {
  const p = asking([['a', 'Shell', 'npm publish']], bash('npm publish'), null);
  // (made with the one asked about, and written down some seconds after it)
  p.take(call(T + 8 * SEC, 'b', 'Shell', 'git status'));
  p.take(result(T + 9 * SEC, 'b'));
  assert.equal(p.s.state, 'permission');
  p.take(result(T + 20 * SEC, 'a'));
  assert.equal(p.s.state, 'working');
});

test('a request is found among the calls by its command, in whatever way the call has it', () => {
  const full = (text) => ({ full: text });
  // one of several in a program, its quotes written as the program writes them
  const many = asking([['a', 'Shell', '2 calls', full('await tools.exec_command({cmd:"echo \\"hi\\""}); await tools.exec_command({cmd:"ls"})')], ['b', 'Shell', 'git status', full('git status')]], bash('echo "hi"'));
  assert.deepEqual([...many.f.awaited.calls], ['a']);
  // one that wants the network, which is asked under another name
  const net = asking([['a', 'Shell', 'curl example.com', full('curl example.com')], ['b', 'Shell', 'git status', full('git status')]], bash('curl example.com', 'network-access example.com'));
  assert.deepEqual([...net.f.awaited.calls], ['a']);
  // a server's tool, by what it was given
  const input = { title: 'x' };
  const mcp = asking([['a', 'github: create_issue', 'x', full(JSON.stringify(input, null, 2))], ['b', 'github: create_issue', 'y', full('{\n  "title": "y"\n}')]], { tool_name: 'mcp__github__create_issue', tool_input: input });
  assert.deepEqual([...mcp.f.awaited.calls], ['a']);
  // a command that only begins as another does is not that other
  const like = asking([['a', 'Shell', 'npm test -- --watch', full('npm test -- --watch')], ['b', 'Code', null, full('tools.exec_command({cmd})')]], bash('npm test'));
  assert.equal(like.f.awaited.calls.size, 0);
});

test('a request that cannot be told from the calls alongside waits until none of them is open', () => {
  const p = asking([['a', 'Shell', null, { full: 'tools.exec_command({cmd:`npm ${what}`})' }], ['b', 'Shell', 'git status']], bash('npm publish'));
  p.take(result(T + 3 * SEC, 'b'));
  assert.equal(p.s.state, 'permission');
  p.take(result(T + 9 * SEC, 'a'));
  assert.equal(p.s.state, 'working');
  // and so does one of two calls for the very same thing
  const twins = asking([['a', 'Shell', 'npm publish'], ['b', 'Shell', 'npm publish']], bash('npm publish'));
  twins.take(result(T + 3 * SEC, 'a'));
  assert.equal(twins.s.state, 'permission');
  twins.take(result(T + 9 * SEC, 'b'));
  assert.equal(twins.s.state, 'working');
});

test('asked before the file has the call, it is matched to the call once that is written', () => {
  const p = asking([], bash('npm publish'));
  p.take(call(T + 3 * SEC, 'b', 'Shell', 'git status'));
  p.take(call(T + 3 * SEC, 'a', 'Shell', 'npm publish'));
  p.take(result(T + 4 * SEC, 'b'));
  assert.equal(p.s.state, 'permission');
  p.take(result(T + 9 * SEC, 'a'));
  assert.equal(p.s.state, 'working');
});

test('only a request the user could answer from the panel is one to offer there', () => {
  const p = asking([['a', 'Shell', 'npm publish']], bash('npm publish'));
  assert.equal(codex.canOffer(p.f, bash('npm publish')), true);
  // one too long to be read whole has no buttons, and would only keep Codex from asking
  assert.equal(codex.canOffer(p.f, bash(`echo ${'x'.repeat(20000)}`)), false);
  assert.equal(codex.canOffer(p.f, { tool_name: 'Bash', tool_input: 'nonsense' }), false);
  // nor one that a reviewer of Codex's own is asked about, or nobody
  p.take({ kind: 'turn', at: T, turn: 't1', model: null, cwd: null, reviewer: 'auto_review', policy: 'on-request', effort: null });
  assert.equal(codex.canOffer(p.f, bash('npm publish')), false);
  const script = codex.follower('thread-2');
  codex.take(script, meta({ id: 'thread-2', session: 'thread-2', source: 'exec' }));
  assert.equal(codex.canOffer(script, bash('npm publish')), false);
});

test('a request answered while its file was still being read is not shown as waiting', () => {
  const came = T + 2 * SEC;
  const reading = () => {
    const p = player();
    p.take(meta());
    p.take(start(T));
    return p;
  };
  // it has run since the request came
  const p = reading();
  p.take(call(T + SEC, 'a', 'Shell', 'npm publish'));
  p.take(result(came + 3 * SEC, 'a'));
  assert.deepEqual(codex.asked(p.f, bash('npm publish'), came), { over: true });
  assert.equal(p.f.awaited, null);
  // the same command run before is not it, and nor is another run since
  const q = reading();
  q.take(call(T, 'a', 'Shell', 'npm publish'));
  q.take(result(T + SEC, 'a'));
  q.take(call(T + SEC, 'b', 'Shell', 'git status'));
  q.take(result(came + SEC, 'b'));
  assert.equal(codex.asked(q.f, bash('npm publish'), came).event[0], 'PermissionRequest');
  // nor is one of two alike, with the other still open
  const two = reading();
  for (const id of ['a', 'b']) two.take(call(T + SEC, id, 'Shell', 'npm publish'));
  two.take(result(came + SEC, 'a'));
  assert.equal(codex.asked(two.f, bash('npm publish'), came).event[0], 'PermissionRequest');
  // and its turn may have ended
  const r = reading();
  r.take(end(came + SEC));
  assert.deepEqual(codex.asked(r.f, Object.assign({ turn_id: 't1' }, bash('npm publish')), came), { over: true });
});

const left = (at, id, process, extra) => Object.assign(result(at, id), { running: true, left: [process] }, extra);

test('a command left running when the turn ends is in the background until it is over', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  p.take(call(T + SEC, 'c1', 'Shell', 'npm run dev'));
  // the call is over, and what it started is not
  p.take(left(T + 11 * SEC, 'c1', '4'));
  assert.equal(p.f.calls.size, 0);
  p.take(call(T + 12 * SEC, 'c2', 'Shell', 'npm test'));
  p.take({ kind: 'ran', at: T + 20 * SEC, process: '5' });
  p.take(result(T + 20 * SEC, 'c2'));
  p.take(end(T + 30 * SEC));
  assert.equal(p.s.state, 'ready');
  assert.deepEqual(p.s.bg, ['npm run dev']);
  // it runs on through another turn, and is looked at in that by its own name
  p.take(start(T + MIN, 't2'));
  p.take(call(T + MIN + SEC, 'c3', 'Shell', 'input to a running command', { process: '4' }));
  p.take(left(T + MIN + 2 * SEC, 'c3', '4'));
  p.take(end(T + MIN + 3 * SEC));
  assert.deepEqual(p.s.bg, ['npm run dev']);
  // and its end is said whenever it comes, with what is still running then
  assert.deepEqual(p.take({ kind: 'ran', at: T + 2 * MIN, process: '4' }), { background: [] });
  p.take(start(T + 3 * MIN, 't3'));
  p.take(end(T + 3 * MIN + SEC));
  assert.equal(p.s.bg, null);
});

test('a command is not said to be running that had ended, or that ran in an earlier run of Codex', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  // a program says at its end what it was given at its beginning
  p.take(call(T + SEC, 'c1', 'Shell', '2 calls'));
  p.take({ kind: 'ran', at: T + 5 * SEC, process: '4' });
  p.take(left(T + 9 * SEC, 'c1', '4'));
  assert.equal(p.f.running.size, 0);
  // one that cannot be named is still said to be there
  p.take(call(T + 10 * SEC, 'c2', 'Shell', '2 calls'));
  p.take(left(T + 11 * SEC, 'c2', '6'));
  p.take(end(T + 12 * SEC));
  assert.deepEqual(p.s.bg, ['a command']);

  // what one Codex started is gone with it: the thread has been opened since
  const q = player();
  q.f.openedAt = T + MIN;
  q.take(meta());
  q.take(start(T));
  q.take(call(T + SEC, 'c1', 'Shell', 'npm run dev'));
  q.take(left(T + 2 * SEC, 'c1', '4'));
  q.take(end(T + 3 * SEC));
  assert.equal(q.s.bg, null);
});

test('in an older file, which does not say when a command ends, only what this turn left running is said', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  p.take(call(T + SEC, 'c1', 'Shell', 'npm run dev'));
  p.take(left(T + 2 * SEC, 'c1', '4'));
  // (waiting for it may say so, though)
  p.take(call(T + 3 * SEC, 'c2', 'Shell', 'npm run watch'));
  p.take(left(T + 4 * SEC, 'c2', '5'));
  p.take(call(T + 5 * SEC, 'c3', 'Shell', 'input to a running command', { process: '5' }));
  assert.deepEqual(p.take(Object.assign(result(T + 6 * SEC, 'c3'), { exited: true })).background, ['npm run dev']);
  p.take(end(T + 7 * SEC));
  assert.deepEqual(p.s.bg, ['npm run dev']);
  p.take(start(T + MIN, 't2'));
  p.take(end(T + MIN + SEC));
  assert.equal(p.s.bg, null);
  // a newer one is known by the form of its messages
  p.take({ kind: 'said', at: T + 2 * MIN, text: 'x', final: true, from: 'item' });
  p.take(start(T + 2 * MIN, 't3'));
  p.take(call(T + 2 * MIN, 'c4', 'Shell', 'npm run dev'));
  p.take(left(T + 2 * MIN + SEC, 'c4', '7'));
  p.take(start(T + 3 * MIN, 't4'));
  p.take(end(T + 3 * MIN + SEC));
  assert.deepEqual(p.s.bg, ['npm run dev']);
});

test('a command that comes back as still running has been allowed', () => {
  const p = asking([['a', 'Shell', 'npm run dev']], bash('npm run dev'));
  p.take(left(T + 12 * SEC, 'a', '4'));
  assert.equal(p.s.state, 'working');
  assert.equal(p.f.awaited, null);
});

test('a program waited on is told from another by the cell it runs in', () => {
  const p = asking([['a', 'Shell', 'npm publish'], ['b', 'Shell', 'npm run build']], bash('npm publish'));
  p.take(Object.assign(result(T + 32 * SEC, 'a'), { running: true, cell: '1' }));
  p.take(Object.assign(result(T + 32 * SEC, 'b'), { running: true, cell: '2' }));
  p.take(call(T + 33 * SEC, 'w1', 'Wait', null, { cell: '2' }));
  p.take(result(T + 40 * SEC, 'w1'));
  assert.equal(p.s.state, 'permission');
  p.take(call(T + 41 * SEC, 'w2', 'Wait', null, { cell: '1' }));
  p.take(result(T + 50 * SEC, 'w2'));
  assert.equal(p.s.state, 'working');
  assert.equal(p.f.calls.size, 0);
});

test('a call that gives something back while its command waits to be allowed has not been answered', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  p.take(call(T + SEC, 'c1', 'Shell', 'npm publish'));
  const got = codex.asked(p.f, { tool_name: 'Bash', tool_input: { command: 'npm publish' } });
  p.s = sessions.onEvent(p.s, got.event[0], got.event[1], T + 2 * SEC, 'q1').session;
  // half a minute on, the program the command is in reports that it is still running
  assert.deepEqual(p.take(Object.assign(result(T + 32 * SEC, 'c1'), { running: true })), { running: true, yielded: true });
  assert.equal(p.s.state, 'permission');
  assert.equal(p.view().wait.ask, 'q1');
  // and the model waits on it, which is not a new thing for it to be doing
  assert.equal(p.take(call(T + 33 * SEC, 'w1', 'Wait', null)), null);
  assert.deepEqual(p.take(Object.assign(result(T + 34 * SEC, 'w1'), { running: true })), { running: true, yielded: true });
  assert.deepEqual([p.view().wait.tool, p.view().wait.subject], ['Shell', 'npm publish']);
  // allowed at last, it runs, and the wait that sees it finish is the answer
  p.take(call(T + 60 * SEC, 'w2', 'Wait', null));
  p.take(result(T + 61 * SEC, 'w2'));
  assert.equal(p.s.state, 'working');
  assert.deepEqual([p.view().tool, p.view().subject], ['Shell', 'npm publish']);
});

test('a remembered session whose history is read again is as it was left, unless a turn has ended since', () => {
  const ended = T + 60 * SEC;
  // looked at before the widget was shut, and nothing since: still looked at
  assert.equal(codex.markAfterHistory(ended, { unreadAt: null, lastEvent: ended }), null);
  // not looked at: still to look at, from when it was
  assert.equal(codex.markAfterHistory(ended, { unreadAt: ended, lastEvent: ended }), ended);
  // something was heard of it after the turn ended (it was named, say): the same
  assert.equal(codex.markAfterHistory(ended, { unreadAt: null, lastEvent: ended + 5 * SEC }), null);
  // a turn ended while the widget was shut: that is news
  assert.equal(codex.markAfterHistory(ended + 300 * SEC, { unreadAt: null, lastEvent: ended }), ended + 300 * SEC);
  // in the middle of a turn there is nothing to mark, whatever was remembered
  assert.equal(codex.markAfterHistory(null, { unreadAt: ended, lastEvent: ended }), null);
  // and one that was not remembered at all keeps what its history left it
  assert.equal(codex.markAfterHistory(ended, null), ended);
});

// A wait for permission is known only from the hook, which is not run again:
// what is kept of it over a restart says whether it is still up once the
// thread's history has been read again.
function shutWhileAsked(calls, hook, then = []) {
  const p = asking(calls, hook, null);
  const kept = codex.waitsKept([['thread-1', codex.waitKept(p.f, T + 2 * SEC)]]).get('thread-1');
  // the widget is shut, and started again: the session as it was saved, and the file read over
  const q = player();
  q.s = sessions.restore(JSON.parse(JSON.stringify(sessions.serialize(p.s))), T + 5 * MIN);
  q.take(meta());
  q.take(start(T));
  calls.forEach((c, i) => q.take(call(T + SEC + i, ...c)));
  then.forEach((rec) => q.take(rec));
  return { q, kept };
}

test('a request still unanswered when the widget is started again is still waited for', () => {
  const { q, kept } = shutWhileAsked([['a', 'Shell', 'npm publish', { full: 'npm publish --tag next' }], ['b', 'Shell', 'git status']], bash('npm publish'));
  // (nothing of what it was for is kept: the file says that again)
  assert.deepEqual(kept, { turn: 't1', calls: ['a'], open: ['a', 'b'], tool: 'Shell', since: T + 2 * SEC });
  // read over, the history alone says only that it is at work
  assert.equal(q.s.state, 'working');
  const still = codex.askedStill(q.f, kept);
  q.apply([still], kept.since);
  assert.equal(q.s.state, 'permission');
  const w = q.view().wait;
  assert.deepEqual([w.kind, w.tool, w.subject, w.full, w.ask, w.more], ['permission', 'Shell', 'npm publish', 'npm publish --tag next', null, false]);
  assert.equal(q.s.since, T + 2 * SEC);
  // and it is over as it would have been: at that call's result, and no other's
  q.take(result(T + 6 * MIN, 'b'));
  assert.equal(q.s.state, 'permission');
  q.take(result(T + 7 * MIN, 'a'));
  assert.equal(q.s.state, 'working');
  assert.equal(q.f.awaited, null);
});

test('one answered while the widget was shut is not put back', () => {
  // the call has its result, and the turn has gone on to another
  const ran = shutWhileAsked([['a', 'Shell', 'npm publish']], bash('npm publish'), [result(T + MIN, 'a'), call(T + 2 * MIN, 'c', 'Shell', 'npm run build')]);
  assert.equal(codex.askedStill(ran.q.f, ran.kept), null);
  assert.equal(ran.q.f.awaited, null);
  // the turn has ended, or another has begun
  const ended = shutWhileAsked([['a', 'Shell', 'npm publish']], bash('npm publish'), [end(T + MIN)]);
  assert.equal(codex.askedStill(ended.q.f, ended.kept), null);
  const next = shutWhileAsked([['a', 'Shell', 'npm publish']], bash('npm publish'), [start(T + MIN, 't2'), call(T + MIN, 'a', 'Shell', 'npm publish')]);
  assert.equal(codex.askedStill(next.q.f, next.kept), null);
  // and nothing was kept, or what was kept cannot be read
  assert.equal(codex.askedStill(ran.q.f, undefined), null);
  assert.equal(codex.waitKept(ran.q.f, T), null);
  assert.deepEqual([...codex.waitsKept([['thread-1', { turn: 't1' }], ['thread-2', null], 'x', ['thread-3', { turn: 't1', calls: ['a', 7], open: [], tool: 'Shell', since: T }]])], [['thread-3', { turn: 't1', calls: ['a'], open: [], tool: 'Shell', since: T }]]);
  assert.equal(codex.waitsKept(null).size, 0);
});

test('where it was not known which call was asked about, it is waited for while one that was open then still is', () => {
  const calls = [['a', 'Shell', null, { full: 'tools.exec_command({cmd:`npm ${what}`})' }], ['b', 'Shell', 'git status']];
  const { q, kept } = shutWhileAsked(calls, bash('npm publish'), [result(T + MIN, 'b')]);
  assert.deepEqual([kept.calls, kept.open], [[], ['a', 'b']]);
  q.apply([codex.askedStill(q.f, kept)], kept.since);
  // (the one of them still open is what there is to read of it)
  assert.deepEqual([q.s.state, q.view().wait.tool, q.view().wait.full, q.f.awaited.calls.size], ['permission', 'Shell', 'tools.exec_command({cmd:`npm ${what}`})', 0]);
  q.take(result(T + 6 * MIN, 'a'));
  assert.equal(q.s.state, 'working');
  // with every one of them come back, it was answered
  const done = shutWhileAsked(calls, bash('npm publish'), [result(T + MIN, 'b'), result(T + MIN, 'a'), call(T + 2 * MIN, 'c', 'Shell', 'npm test')]);
  assert.equal(codex.askedStill(done.q.f, done.kept), null);
});

test('a request asked before its call was written is kept anew once the call is, and found by it after a restart', () => {
  const since = T + 2 * SEC;
  const p = asking([], bash('npm publish'), null);
  // as it is written down when the hook comes: no call to know it by
  const first = codex.waitKept(p.f, since);
  assert.deepEqual(first, { turn: 't1', calls: [], open: [], tool: 'Shell', since });
  // A call made with it, and then its own, are written after the hook. Neither
  // is news of the session, but each changes what is to be kept of the request.
  assert.deepEqual(p.take(call(T + 3 * SEC, 'b', 'Shell', 'git status')), { kept: true });
  assert.deepEqual(p.take(call(T + 3 * SEC, 'a', 'Shell', 'npm publish')), { kept: true });
  assert.equal(p.s.state, 'permission');
  const kept = codex.waitsKept([['thread-1', codex.waitKept(p.f, since)]]).get('thread-1');
  assert.deepEqual([kept.calls, kept.open], [['a'], ['b', 'a']]);
  // the widget is shut and started again, and the file read over
  const again = () => {
    const q = player();
    for (const rec of [meta(), start(T), call(T + 3 * SEC, 'b', 'Shell', 'git status'), call(T + 3 * SEC, 'a', 'Shell', 'npm publish'), result(T + 4 * SEC, 'b')]) q.take(rec);
    return q;
  };
  const q = again();
  q.apply([codex.askedStill(q.f, kept)], since);
  assert.deepEqual([q.s.state, q.view().wait.subject], ['permission', 'npm publish']);
  // a call with nothing to know it by changes nothing that is kept
  assert.equal(p.take(call(T + 5 * SEC, undefined, 'Search', 'node releases')), null);
});

test('a request whose call was written after the widget was shut is still waited for, and named only where one call can be the one', () => {
  const since = T + 3 * SEC;
  const replay = (recs) => {
    const q = player();
    for (const rec of [meta(), start(T), ...recs]) q.take(rec);
    return q;
  };
  const gitStatus = call(T + SEC, 'a', 'Shell', 'git status');
  const publish = call(T + 4 * SEC, 'b', 'Shell', 'npm publish', { full: 'npm publish --tag next' });
  const notes = call(T + 5 * SEC, 'c', 'Edit', 'release-notes.md');
  const keptOf = (calls) => codex.waitsKept([['thread-1', codex.waitKept(asking(calls, bash('npm publish'), null).f, since)]]).get('thread-1');
  const wait = (q) => [q.s.state, q.view().wait.tool, q.view().wait.subject, q.view().wait.full];

  // Nothing was open as the hook came, and the widget was shut before the call
  // was written. It is the one call open now: if Codex is still asking, it is
  // asking about that.
  const none = keptOf([]);
  assert.deepEqual([none.calls, none.open], [[], []]);
  let q = replay([publish]);
  q.apply([codex.askedStill(q.f, none)], since);
  assert.deepEqual(wait(q), ['permission', 'Shell', 'npm publish', 'npm publish --tag next']);
  q.take(result(T + MIN, 'b'));
  assert.equal(q.s.state, 'working');

  // git status was running as the hook came, and has finished since; the
  // request's own call, written after, has not
  const one = keptOf([['a', 'Shell', 'git status']]);
  assert.deepEqual([one.calls, one.open], [[], ['a']]);
  q = replay([gitStatus, publish, result(T + 6 * SEC, 'a')]);
  q.apply([codex.askedStill(q.f, one)], since);
  assert.deepEqual(wait(q), ['permission', 'Shell', 'npm publish', 'npm publish --tag next']);

  // More than one is open, and nothing kept says which: it is waited for, and
  // said to be for none of them. Not for the one the session made last.
  for (const recs of [[gitStatus, publish, notes], [publish, notes], [gitStatus, publish, notes, result(T + 6 * SEC, 'a')]]) {
    q = replay(recs);
    q.apply([codex.askedStill(q.f, recs[0] === gitStatus ? one : none)], since);
    assert.deepEqual(wait(q), ['permission', 'Shell', null, null]);
    assert.deepEqual([q.view().tool, q.view().subject], ['Edit', 'release-notes.md']);
    // it is over once none of them is open, as it would have been
    for (const id of ['a', 'b']) q.take(result(T + MIN, id));
    assert.equal(q.s.state, 'permission');
    q.take(result(T + 2 * MIN, 'c'));
    assert.equal(q.s.state, 'working');
  }

  // Answered while the widget was shut: its call has run, and for a moment since
  // the hook nothing was open. What the turn has gone on to is not asked about.
  q = replay([publish, result(T + 30 * SEC, 'b'), notes]);
  assert.equal(codex.askedStill(q.f, none), null);
  q = replay([gitStatus, publish, result(T + 6 * SEC, 'a'), result(T + 30 * SEC, 'b'), notes]);
  assert.equal(codex.askedStill(q.f, one), null);
  // (a moment with nothing open before the hook came says nothing of it)
  q = replay([gitStatus, result(T + 2 * SEC, 'a'), publish]);
  q.apply([codex.askedStill(q.f, none)], since);
  assert.equal(q.view().wait.subject, 'npm publish');
  // and with nothing open now, there is nothing it can be asking about
  assert.equal(codex.askedStill(replay([]).f, none), null);
});

test('a request put back is not said to be for a call that was open before it, where its own has been made since', () => {
  const since = T + 3 * SEC;
  // git status is running as the hook asks about npm publish, whose call is not written yet
  const p = asking([['a', 'Shell', 'git status']], bash('npm publish'), null);
  const kept = codex.waitsKept([['thread-1', codex.waitKept(p.f, since)]]).get('thread-1');
  assert.deepEqual([kept.calls, kept.open], [[], ['a']]);
  // the widget is shut there, and the file read over at the next start: both are open
  const q = player();
  for (const rec of [meta(), start(T), call(T + SEC, 'a', 'Shell', 'git status'), call(T + 4 * SEC, 'b', 'Shell', 'npm publish')]) q.take(rec);
  q.apply([codex.askedStill(q.f, kept)], since);
  // it is up again, and no call is taken for it: nothing kept says which of
  // the two it is, and it is not said to be for either
  assert.equal(q.f.awaited.subject, null);
  assert.deepEqual([q.s.state, q.view().wait.tool, q.view().wait.subject], ['permission', 'Shell', null]);
  // with nothing made since, the one that was open then is still taken for it
  const r = player();
  for (const rec of [meta(), start(T), call(T + SEC, 'a', 'Shell', 'git status')]) r.take(rec);
  r.apply([codex.askedStill(r.f, kept)], since);
  assert.equal(r.view().wait.subject, 'git status');
});

test('a request put back is said to be for the one call open only where that call can be what was asked about', () => {
  const since = T + 3 * SEC;
  const replay = (recs) => {
    const q = player();
    for (const rec of [meta(), start(T), ...recs]) q.take(rec);
    return q;
  };
  const publish = call(T + 4 * SEC, 'b', 'Shell', 'npm publish', { full: 'npm publish --tag next' });
  const notes = call(T + 5 * SEC, 'c', 'Edit', 'notes.md', { full: '*** Update File: notes.md' });
  const wait = (q) => [q.s.state, q.view().wait.tool, q.view().wait.subject, q.view().wait.full];
  // the hook asks for Shell with nothing open, and the widget is shut before any call is written
  const none = codex.waitsKept([['thread-1', codex.waitKept(asking([], bash('npm publish'), null).f, since)]]).get('thread-1');
  assert.deepEqual([none.calls, none.open, none.tool], [[], [], 'Shell']);

  // While it is shut the command is allowed and runs, beside an edit that is
  // still open. There was no moment with nothing open, so it is put back: but
  // an edit is not what leave for Shell was asked for, and is not said to be.
  let q = replay([publish, notes, result(T + 6 * SEC, 'b')]);
  const still = codex.askedStill(q.f, none);
  assert.deepEqual([still[1].tool_name, still[1].tool_subject, still[1].tool_input], ['Shell', null, {}]);
  q.apply([still], since);
  assert.deepEqual(wait(q), ['permission', 'Shell', null, null]);
  assert.equal(q.f.awaited.subject, null);
  assert.equal(JSON.stringify(q.view().wait).includes('notes.md'), false);
  // (it is over as it would have been: once nothing is open)
  q.take(result(T + MIN, 'c'));
  assert.equal(q.s.state, 'working');

  // One call open of the tool that was asked for, and no id kept: it is that one.
  q = replay([publish]);
  q.apply([codex.askedStill(q.f, none)], since);
  assert.deepEqual(wait(q), ['permission', 'Shell', 'npm publish', 'npm publish --tag next']);
  // And so is a program that calls its tools, which a command may be one of.
  const program = 'await tools.exec_command({cmd:"npm publish --tag next"})';
  q = replay([call(T + 4 * SEC, 'b', 'Code', null, { full: program })]);
  q.apply([codex.askedStill(q.f, none)], since);
  assert.deepEqual(wait(q), ['permission', 'Shell', null, program]);
  // (a program that calls none is no more a command than an edit is)
  q = replay([call(T + 4 * SEC, 'b', 'Code', null, { full: 'text("done")' })]);
  q.apply([codex.askedStill(q.f, none)], since);
  assert.deepEqual(wait(q), ['permission', 'Shell', null, null]);

  // Two open, and nothing kept to say which: the tool alone, as before.
  q = replay([publish, notes]);
  q.apply([codex.askedStill(q.f, none)], since);
  assert.deepEqual(wait(q), ['permission', 'Shell', null, null]);

  // Its own call open with its id kept: it is known by the id, whatever else
  // is open, and under whatever name it was asked for (a command that wants
  // the network is a Shell call in the file).
  const own = shutWhileAsked([['a', 'Shell', 'npm publish', { full: 'npm publish --tag next' }], ['c', 'Edit', 'notes.md']], bash('npm publish'));
  assert.deepEqual(own.kept.calls, ['a']);
  own.q.apply([codex.askedStill(own.q.f, own.kept)], since);
  assert.deepEqual(wait(own.q), ['permission', 'Shell', 'npm publish', 'npm publish --tag next']);
  const net = shutWhileAsked([['a', 'Shell', 'curl example.com', { full: 'curl example.com' }]], bash('curl example.com', 'network-access example.com'));
  assert.deepEqual([net.kept.calls, net.kept.tool], [['a'], 'Network']);
  net.q.apply([codex.askedStill(net.q.f, net.kept)], since);
  assert.deepEqual(wait(net.q), ['permission', 'Network', 'curl example.com', 'curl example.com']);
});

test("a subagent's request is put back as its own, and one that has yielded lets the turn's other calls be told", () => {
  const f = codex.follower('thread-9');
  const child = meta({ id: 'thread-9', session: 'thread-1', source: 'subagent', sub: { parent: 'thread-1', kind: 'spawn', role: 'explorer', name: 'Ada' } });
  for (const rec of [child, start(T, 's1'), call(T + SEC, 'k1', 'Shell', 'npm publish')]) codex.take(f, rec);
  codex.asked(f, bash('npm publish'));
  codex.take(f, Object.assign(result(T + 30 * SEC, 'k1'), { running: true, cell: '1' }));
  const kept = codex.waitKept(f, T + 2 * SEC);
  const g = codex.follower('thread-9');
  for (const rec of [child, start(T, 's1'), call(T + SEC, 'k1', 'Shell', 'npm publish'), Object.assign(result(T + 30 * SEC, 'k1'), { running: true, cell: '1' })]) codex.take(g, rec);
  const [name, payload] = codex.askedStill(g, kept);
  assert.deepEqual([name, payload.agent_id, payload.agent_type, payload.tool_name], ['PermissionRequest', 'thread-9', 'explorer', 'Shell']);
  assert.equal(g.awaited.yielded, true);
  assert.equal(codex.take(g, call(T + MIN, 'k2', 'Shell', 'git status')).events[0][0], 'PreToolUse');
});

test('a request is judged by what its process starts only while no other thread is at work there', () => {
  const thread = (id, session, turn) => {
    const f = codex.follower(id);
    if (turn) codex.take(f, start(T, turn));
    return { thread: id, session, f };
  };
  const pids = new Map([['A', 100], ['X', 100], ['Y', 200]]);
  const pidOf = (session) => pids.get(session) || null;
  const waiting = thread('b', 'A', 's1');
  // by itself, and beside threads that are not in a turn or are in another process
  assert.equal(codex.worksAlone(waiting, [waiting], pidOf), true);
  assert.equal(codex.worksAlone(waiting, [waiting, thread('A', 'A', null), thread('Y', 'Y', 'y1'), thread('Z', 'Z', 'z1')], pidOf), true);
  // another session in the same process starts programs there too
  assert.equal(codex.worksAlone(waiting, [waiting, thread('X', 'X', 'x1')], pidOf), false);
  // and so does a subagent of the same session, and the thread that launched them both
  assert.equal(codex.worksAlone(waiting, [waiting, thread('c', 'A', 's2')], pidOf), false);
  assert.equal(codex.worksAlone(waiting, [thread('A', 'A', 't1'), waiting], pidOf), false);
});

test("another thread's turn that began and ended between two looks at the programs is not missed", () => {
  const RUNNING = 1500;
  const pidOf = () => 100; // (all in one process, as the threads of the desktop app are)
  const p = player('b');
  p.take(meta({ id: 'b', session: 'b' }));
  p.take(start(T));
  p.take(call(T + SEC, 'a', 'Shell', 'npm publish'));
  const waiting = { thread: 'b', session: 'b', f: p.f };
  const other = { thread: 'X', session: 'X', f: codex.follower('X') };
  const threads = [waiting, other];
  // as main.js looks: what was seen is let go of while the thread is not alone
  const look = (now, children) => {
    const w = p.f.awaited;
    if (codex.worksAlone(waiting, threads, pidOf)) return codex.runsSince(w, children, now, RUNNING);
    Object.assign(w, { before: null, since: null });
    return false;
  };
  codex.asked(p.f, bash('npm publish'), T + 2 * SEC, [7]);
  // Long unanswered, it is looked at every five seconds. Between two looks the
  // other thread has a whole turn, and leaves a program (12) running.
  assert.equal(look(T + 10 * MIN, [7]), false);
  codex.take(other.f, start(T + 10 * MIN + SEC, 'x1'));
  codex.take(other.f, end(T + 10 * MIN + 3 * SEC, { turn: 'x1' }));
  assert.equal(other.f.turn, null);
  assert.equal(look(T + 10 * MIN + 5 * SEC, [7, 12]), false);
  assert.equal(p.f.awaited.before, null);
  // so its program is among what was there, and never passes for the command allowed
  assert.equal(look(T + 10 * MIN + 10 * SEC, [7, 12]), false);
  assert.equal(look(T + 10 * MIN + 15 * SEC, [7, 12]), false);
  assert.equal(look(T + 20 * MIN, [7, 12]), false);
  // and the command that is allowed after that still does
  assert.equal(look(T + 20 * MIN + 5 * SEC, [7, 12, 13]), false);
  assert.equal(look(T + 20 * MIN + 5 * SEC + 700, [7, 12, 13]), false);
  assert.equal(look(T + 20 * MIN + 5 * SEC + 2100, [7, 12, 13]), true);
  // (it is when an end is read that counts: one dated just before the last look, and read after it)
  const q = codex.follower('b');
  for (const rec of [meta({ id: 'b', session: 'b' }), start(T), call(T + SEC, 'a', 'Shell', 'npm publish')]) codex.take(q, rec);
  codex.asked(q, bash('npm publish'), T + 2 * SEC, [7]);
  const again = { thread: 'b', session: 'b', f: q };
  codex.runsSince(q.awaited, [7], T + 30 * MIN + 500, RUNNING);
  codex.take(other.f, start(T + 30 * MIN, 'x2'));
  codex.take(other.f, end(T + 30 * MIN, { turn: 'x2' }));
  assert.equal(codex.worksAlone(again, [again, other], pidOf), false);
  // one that ended well before the last look is no matter, nor one in another process
  codex.runsSince(q.awaited, [7], T + 40 * MIN, RUNNING);
  assert.equal(codex.worksAlone(again, [again, other], pidOf), true);
  codex.take(other.f, start(T + 40 * MIN + SEC, 'x3'));
  codex.take(other.f, end(T + 40 * MIN + 2 * SEC, { turn: 'x3' }));
  assert.equal(codex.worksAlone(again, [again, other], (session) => (session === 'X' ? 200 : 100)), true);
  assert.equal(codex.worksAlone(again, [again, other], pidOf), false);
});

test("a turn another thread ended before the clock was put back does not keep a request from being told by its programs", () => {
  const RUNNING = 1500;
  const pidOf = () => 100;
  const other = { thread: 'X', session: 'X', f: codex.follower('X') };
  codex.take(other.f, start(T, 'x1'));
  codex.take(other.f, end(T + 10 * MIN, { turn: 'x1' }));
  // the clock is put back an hour, and a request comes in another thread
  const BACK = T + 15 * MIN - 60 * MIN;
  const p = player('b');
  p.take(meta({ id: 'b', session: 'b' }));
  p.take(start(BACK));
  p.take(call(BACK + SEC, 'a', 'Shell', 'npm publish'));
  const waiting = { thread: 'b', session: 'b', f: p.f };
  const threads = [waiting, other];
  // as main.js takes the hook and then looks
  const look = (now, children) => {
    const w = p.f.awaited;
    if (codex.worksAlone(waiting, threads, pidOf)) return codex.runsSince(w, children, now, RUNNING);
    Object.assign(w, { before: null, since: null });
    return false;
  };
  const came = BACK + 2 * SEC;
  codex.asked(p.f, bash('npm publish'), came, codex.worksAlone(waiting, threads, pidOf) ? [7] : null);
  assert.deepEqual([...p.f.awaited.before], [7]);
  // allowed in Codex's own window, the command is told once it has run a moment
  assert.equal(look(came + 700, [7, 13]), false);
  assert.equal(look(came + 1400, [7, 13]), false);
  assert.equal(look(came + 2300, [7, 13]), true);
  // (a turn that ends after that is weighed as ever)
  codex.take(other.f, start(came + 3 * SEC, 'x2'));
  codex.take(other.f, end(came + 4 * SEC, { turn: 'x2' }));
  assert.equal(codex.worksAlone(waiting, threads, pidOf), false);
  // And one whose end is read while the hook is being taken, after the
  // programs were looked at for it and before the request is made of it: what
  // it started is not among them.
  const q = player('c');
  for (const rec of [meta({ id: 'c', session: 'c' }), start(BACK), call(BACK + SEC, 'a', 'Shell', 'npm publish')]) q.take(rec);
  const asking = { thread: 'c', session: 'c', f: q.f };
  const seen = codex.endsSeen();
  codex.take(other.f, start(came + 5 * SEC, 'x3'));
  codex.take(other.f, end(came + 6 * SEC, { turn: 'x3' }));
  codex.asked(q.f, bash('npm publish'), came + 6 * SEC, [7], seen);
  assert.equal(codex.worksAlone(asking, [asking, other], pidOf), false);
});

test("another thread's turn between two looks is not missed when the clock is put back, before it or after", () => {
  const RUNNING = 1500;
  const HOUR = 60 * MIN;
  const pidOf = () => 100;
  // `back`: how far the clock is put back; `first`: whether that is before the other thread's turn
  for (const [back, first] of [[HOUR, false], [HOUR, true], [3 * SEC, false], [3 * SEC, true]]) {
    const p = player('b');
    p.take(meta({ id: 'b', session: 'b' }));
    p.take(start(T));
    p.take(call(T + SEC, 'a', 'Shell', 'npm publish'));
    const waiting = { thread: 'b', session: 'b', f: p.f };
    const other = { thread: 'X', session: 'X', f: codex.follower('X') };
    const threads = [waiting, other];
    // as main.js looks: what was seen is let go of while the thread is not alone
    const look = (now, children) => {
      const w = p.f.awaited;
      if (codex.worksAlone(waiting, threads, pidOf)) return codex.runsSince(w, children, now, RUNNING);
      Object.assign(w, { before: null, since: null });
      return false;
    };
    codex.asked(p.f, bash('npm publish'), T + 2 * SEC, [7]);
    assert.equal(look(T + 10 * MIN, [7]), false);
    // Between two looks the other thread has a whole turn, and leaves a
    // program (12) running; the clock is put back before the next look.
    const by = first ? back : 0;
    codex.take(other.f, start(T + 10 * MIN + SEC - by, 'x1'));
    codex.take(other.f, end(T + 10 * MIN + 2 * SEC - by, { turn: 'x1' }));
    const NOW = T + 10 * MIN + 5 * SEC - back;
    // its program is not taken for the command allowed, at this look or any after
    assert.equal(look(NOW, [7, 12]), false);
    assert.equal(p.f.awaited.before, null, `${back} ${first}`);
    assert.equal(look(NOW + 700, [7, 12]), false);
    assert.equal(look(NOW + 1400, [7, 12]), false);
    assert.equal(look(NOW + 2800, [7, 12]), false);
    assert.equal(look(NOW + MIN, [7, 12]), false);
    // and the request is still there to be told by the command that is allowed
    assert.equal(look(NOW + MIN + 700, [7, 12, 13]), false);
    assert.equal(look(NOW + MIN + 1400, [7, 12, 13]), false);
    assert.equal(look(NOW + MIN + 2300, [7, 12, 13]), true);
  }
});

test('a call that comes back as still running says whether it is the one that was asked about', () => {
  const p = asking([['a', 'Shell', 'npm publish'], ['b', 'Shell', 'npm run build']], bash('npm publish'));
  // another, made alongside: Codex is still waiting for the answer, and it can still be given from the panel
  assert.deepEqual(p.take(Object.assign(result(T + 32 * SEC, 'b'), { running: true, cell: '2' })), { running: true });
  assert.equal(p.f.awaited.yielded, false);
  assert.equal(p.view().wait.ask, 'q1');
  // the one asked about: Codex has stopped waiting for it
  assert.deepEqual(p.take(Object.assign(result(T + 33 * SEC, 'a'), { running: true, cell: '1' })), { running: true, yielded: true });
  assert.equal(p.f.awaited.yielded, true);
  // and where it is not known which was asked about, any of them may be it
  const q = asking([['a', 'Shell', null, { full: 'tools.exec_command({cmd:`npm ${what}`})' }], ['b', 'Shell', 'git status']], bash('npm publish'));
  assert.deepEqual(q.take(Object.assign(result(T + 32 * SEC, 'b'), { running: true, cell: '2' })), { running: true, yielded: true });
});

test('a command allowed before the first look at the programs is still one that was not there when it was asked', () => {
  const RUNNING = 1500;
  const ask = (before) => {
    const p = player();
    p.take(meta());
    p.take(start(T));
    p.take(call(T + SEC, 'a', 'Shell', 'npm run build'));
    codex.asked(p.f, bash('npm run build'), T + 2 * SEC, before);
    return p.f.awaited;
  };
  // The hook's caller saw what was running as the request came: its own shell
  // (11) and a server (7). Allowed at once, the command (12) is there at the
  // first look, and is new.
  const w = ask([7, 11]);
  assert.equal(codex.runsSince(w, [7, 12], T + 2700, RUNNING), false);
  assert.equal(codex.runsSince(w, [7, 12], T + 3400, RUNNING), false);
  assert.equal(codex.runsSince(w, [7, 12], T + 4200, RUNNING), true);
  // one that comes and goes within the moment is no answer (a hook's shell, say)
  const brief = ask([7]);
  assert.equal(codex.runsSince(brief, [7, 13], T + 2700, RUNNING), false);
  assert.equal(codex.runsSince(brief, [7], T + 3400, RUNNING), false);
  assert.equal(codex.runsSince(brief, [7, 14], T + 4900, RUNNING), false);
  assert.equal(codex.runsSince(brief, [7, 14], T + 6400, RUNNING), true);
  // With nothing seen as it came, what is there at the first look is taken
  // for what was there then, and only what comes after is new.
  const late = ask(null);
  assert.equal(codex.runsSince(late, [7, 12], T + 2700, RUNNING), false);
  assert.equal(codex.runsSince(late, [7, 12], T + 9000, RUNNING), false);
  assert.equal(codex.runsSince(late, [7, 12, 15], T + 9700, RUNNING), false);
  assert.equal(codex.runsSince(late, [7, 12, 15], T + 11200, RUNNING), true);
});

test('what its process started while a request was held for the panel is no answer to it once it is let go of', () => {
  const RUNNING = 1500;
  const ask = () => {
    const p = player();
    p.take(meta());
    p.take(start(T));
    p.take(call(T + SEC, 'a', 'Shell', 'npm publish'));
    p.take(call(T + SEC, 'b', 'Shell', 'npm test'));
    // as the hook came: a server (7) and the hook's own shell (11)
    codex.asked(p.f, bash('npm publish'), T + 2 * SEC, [7, 11]);
    return p.f.awaited;
  };
  // Held for the panel, nobody looks for twenty seconds, and the call made
  // alongside, which needs no leave, starts its program (12) meanwhile. Let go
  // of, Codex asks in its own window, having asked nobody until then: what is
  // running as it is let go of is what was there.
  const w = ask();
  codex.askedThere(w, [7, 12]);
  assert.equal(codex.runsSince(w, [7, 12], T + 22700, RUNNING), false);
  assert.equal(codex.runsSince(w, [7, 12], T + 24800, RUNNING), false);
  assert.equal(codex.runsSince(w, [7, 12], T + 10 * MIN, RUNNING), false);
  // and what it starts after that is the answer, as for one that was never held
  assert.equal(codex.runsSince(w, [7, 12, 13], T + 10 * MIN + 700, RUNNING), false);
  assert.equal(codex.runsSince(w, [7, 12, 13], T + 10 * MIN + 2800, RUNNING), true);
  // Where there is no telling what is running as it is let go of (another
  // thread is at work in the process, or it has none on record), what was
  // seen as the hook came is not gone by either: the first look says.
  const blind = ask();
  codex.askedThere(blind, null);
  assert.equal(blind.before, null);
  assert.equal(codex.runsSince(blind, [7, 12], T + 22700, RUNNING), false);
  assert.equal(codex.runsSince(blind, [7, 12], T + 24800, RUNNING), false);
  // (and a program seen new before it was let go of is forgotten with the rest)
  const seen = ask();
  codex.runsSince(seen, [7, 11, 12], T + 2700, RUNNING);
  codex.askedThere(seen, [7, 12]);
  assert.equal(seen.since, null);
  assert.equal(codex.runsSince(seen, [7, 12], T + 30 * SEC, RUNNING), false);
});

test('a request that has stood a while is looked at less often, until there is something to see', () => {
  const MIN = 60 * SEC;
  const p = player();
  p.take(meta());
  p.take(start(T));
  p.take(call(T + SEC, 'a', 'Shell', 'npm run build'));
  codex.asked(p.f, bash('npm run build'), T, [7]);
  const w = p.f.awaited;
  assert.equal(codex.lookAgainIn([w], T + SEC), codex.LOOK_MS);
  assert.equal(codex.lookAgainIn([w], T + 2 * MIN - 1), codex.LOOK_MS);
  assert.equal(codex.lookAgainIn([w], T + 2 * MIN), codex.LOOK_LATER_MS);
  assert.equal(codex.lookAgainIn([w], T + 9 * 60 * MIN), codex.LOOK_LATER_MS);
  // another that has only just been asked about sets the pace for both
  assert.equal(codex.lookAgainIn([w, { at: T + 5 * MIN, before: new Set([7]), since: null }], T + 5 * MIN), codex.LOOK_MS);
  // a program that has just turned up is looked at again at once: it may be the answer
  codex.runsSince(w, [7, 12], T + 10 * MIN, 1500);
  assert.equal(codex.lookAgainIn([w], T + 10 * MIN), codex.LOOK_MS);
  codex.runsSince(w, [7], T + 10 * MIN + 700, 1500);
  assert.equal(codex.lookAgainIn([w], T + 10 * MIN + 700), codex.LOOK_LATER_MS);
  // and while what was there when it came is not known, the sooner that is the better
  w.before = null;
  assert.equal(codex.lookAgainIn([w], T + 11 * MIN), codex.LOOK_MS);
});

test('a request that cannot be judged by its process is not what the others are looked at often for', () => {
  // A subagent's, say: the thread that launched it has its turn open for as
  // long as the subagent works, so nothing seen of the programs is ever kept
  // for it. Beside it, one of another session, alone in another process.
  const blind = { at: T, before: null, since: null };
  const other = { at: T, before: new Set([7]), since: null };
  const judged = (w) => w !== blind;
  // lately asked, it is looked at often like any other: it may be alone in a moment
  assert.equal(codex.lookAgainIn([blind, other], T + MIN, judged), codex.LOOK_MS);
  // after that it does not set the pace, all night, with every process listed each time for the other
  assert.equal(codex.lookAgainIn([blind, other], T + 10 * MIN, judged), codex.LOOK_LATER_MS);
  assert.equal(codex.lookAgainIn([blind], T + 10 * MIN, judged), codex.LOOK_LATER_MS);
  // nor does a program seen to be new before it could no longer be judged (its session taken off the widget, say)
  const hidden = { at: T, before: new Set([7]), since: new Map([[12, T + 9 * MIN]]) };
  assert.equal(codex.lookAgainIn([hidden, other], T + 10 * MIN, (w) => w === other), codex.LOOK_LATER_MS);
  // once it can be judged again, what is running is looked at soon
  assert.equal(codex.lookAgainIn([blind, other], T + 10 * MIN, () => true), codex.LOOK_MS);
  assert.equal(codex.lookAgainIn([blind, other], T + 10 * MIN), codex.LOOK_MS);
});

test("a subagent whose work was over before its thread was found says nothing that is news", () => {
  const sub = { id: 'thread-9', session: 'thread-1', source: 'subagent', sub: { parent: 'thread-1', kind: 'spawn', role: 'explorer', name: 'Ada' } };
  const history = (...recs) => {
    const f = codex.follower('thread-9');
    const events = [meta(sub), ...recs].flatMap((rec) => (codex.take(f, rec) || {}).events || []);
    return { f, events };
  };
  // The session's own history: a turn that ended five minutes in, and was looked at.
  const parent = player();
  for (const rec of [meta(), start(T), end(T + 300 * SEC)]) parent.take(rec);
  parent.s.unreadAt = null;
  const known = { left: T + 300 * SEC, lastEvent: T + 300 * SEC };
  // Its subagent began and ended within that turn. Taken as news, that would
  // put the session back to work, and then mark its old result as new.
  const child = history(start(T + 200 * SEC, 's1'), end(T + 210 * SEC, { turn: 's1' }));
  assert.equal(codex.agentTells(child.f, parent.f, known), false);
  const replayed = sessions.restore(JSON.parse(JSON.stringify(sessions.serialize(parent.s))), T + 400 * SEC);
  for (const [name, payload] of child.events) sessions.onEvent(replayed, name, payload, T + 210 * SEC);
  sessions.onTime(replayed, T + 400 * SEC, null);
  assert.equal(Boolean(replayed.unreadAt), true);

  // one still at work is the session's subagent, as ever
  assert.equal(codex.agentTells(history(start(T + 200 * SEC, 's1')).f, parent.f, known), true);
  // One that ended after all that was known of the session, whose own turn
  // was over by then: that turn, which waited for it, ended while nobody was looking.
  const late = history(start(T + 200 * SEC, 's1'), end(T + 500 * SEC, { turn: 's1' }));
  assert.equal(codex.agentTells(late.f, parent.f, known), true);
  // unless the widget knew of it (it was followed to its end, and its thread is only found again),
  assert.equal(codex.agentTells(late.f, parent.f, { left: T + 300 * SEC, lastEvent: T + 500 * SEC }), false);
  // or the session was first met in its history, where nothing is news,
  assert.equal(codex.agentTells(late.f, parent.f, { left: 0, lastEvent: T + 300 * SEC }), false);
  // or has a turn of its own running now, or is not followed itself
  parent.take(start(T + 600 * SEC, 't2'));
  assert.equal(codex.agentTells(late.f, parent.f, known), false);
  assert.equal(codex.agentTells(late.f, null, known), false);
});

test('a line written before a session was taken off the widget is no use of it, whenever it is read', () => {
  const dismiss = require('../lib/dismiss');
  const removedAt = T + 10400;
  // (as main.js asks of every line of a hidden session's, read over or read as it is written)
  const comes = (event, at) => dismiss.hidden(event, {}, sessions.BLOCKED, { replay: true, at: codex.writtenBy(event, at), removedAt });
  // a call written a moment before the row was removed, and read a moment after
  assert.equal(comes('PreToolUse', T + 10300), 'keep');
  assert.equal(comes('PreToolUse', T + 10500), 'wake');
  assert.equal(comes('PermissionRequest', T + 10500), 'wake');
  // when a turn began is written in whole seconds: one begun in the second it was removed in may be new
  assert.equal(comes('UserPromptSubmit', T + 10000), 'wake');
  assert.equal(comes('UserPromptSubmit', T + 9000), 'keep');
  assert.equal(comes('UserPromptSubmit', T + 11000), 'wake');
});

test('a call written down when it is already over is what the session last did, and not what it is doing', () => {
  const p = player();
  p.take(meta());
  p.take(start(T));
  // (a web search by the provider's own tool has no id, and no result follows it)
  p.take(call(T + SEC, null, 'Web', 'weather in Oslo', { full: 'weather in Oslo' }));
  assert.deepEqual([p.s.state, p.view().tool, p.view().subject, p.view().toolSince, p.view().full], ['working', 'Web', 'weather in Oslo', null, null]);
  assert.equal(p.f.calls.size, 0);
  // one with an id is timed until its result, as ever
  p.take(call(T + 2 * SEC, 'c1', 'Shell', 'npm test'));
  assert.equal(p.view().toolSince, T + 2 * SEC);
});
