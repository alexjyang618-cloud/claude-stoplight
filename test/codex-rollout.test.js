const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/codex-rollout');

// Every line here is made up, in the shape Codex writes them.
const AT = Date.UTC(2026, 11, 15, 9, 10, 4, 250);
const STAMP = new Date(AT).toISOString();
const ROOT = '01a27ae5-b097-77c3-a984-549bb0ce2cd2';
const CHILD = '01a27ae6-1111-7222-8333-444455556666';

const line = (type, payload) => JSON.stringify({ timestamp: STAMP, ordinal: 7, type, payload });
const event = (type, more) => line('event_msg', { type, ...more });
const item = (type, more) => line('response_item', { type, id: 'item_1', ...more });
const done = (it) => event('item_completed', { thread_id: ROOT, turn_id: 'turn-1', item: it, completed_at_ms: AT });
const meta = (more) => R.parse(line('session_meta', { session_id: ROOT, id: ROOT, timestamp: STAMP, cwd: 'C:\\dev\\app', originator: 'codex-tui', cli_version: '0.180.0', source: 'cli', ...more }));
const call = (name, args, more) => R.parse(item('function_call', { name, arguments: JSON.stringify(args), call_id: 'call_1', ...more }));
const code = (input) => R.parse(item('custom_tool_call', { status: 'completed', call_id: 'call_2', name: 'exec', input }));
const row = (r) => [r.tool, r.subject];

test("a session says who it is, and a user's own has no parent", () => {
  assert.deepEqual(meta({ thread_source: 'user' }), {
    kind: 'meta', at: AT, id: ROOT, session: ROOT, cwd: 'C:\\dev\\app', originator: 'codex-tui', source: 'cli', sub: null, version: '0.180.0',
  });
  assert.equal(meta({ session_id: undefined }).session, ROOT); // older files have the one id
  assert.equal(meta({ source: 'vscode' }).sub, null);
  // an app of someone else's is an object too, and still a user's own session
  const custom = meta({ source: { custom: 'some_app' } });
  assert.equal(custom.source, 'some_app');
  assert.equal(custom.sub, null);
  assert.equal(meta({ id: null }), null);
});

test('a thread started as a subagent with nobody above it is a session of its own', () => {
  // as T3 Code starts the Codex threads of the agents it runs
  const own = meta({ originator: 'T3 Code', source: 'vscode', thread_source: 'subagent' });
  assert.equal(own.sub, null);
  assert.equal(own.source, 'vscode');
  // one with a parent, said any way, is still that parent's
  assert.equal(meta({ source: 'vscode', thread_source: 'subagent', parent_thread_id: 'p' }).sub.parent, 'p');
  assert.equal(meta({ id: CHILD, source: 'vscode', thread_source: 'subagent' }).sub.parent, ROOT);
  // and a helper of Codex's own is nobody's, parent or no
  assert.equal(meta({ source: 'vscode', thread_source: 'guardian_review' }).sub.kind, 'guardian');
  assert.equal(meta({ source: { subagent: 'review' }, thread_source: 'subagent' }).sub.kind, 'review');
});

test('a subagent of each kind names its parent', () => {
  const sub = (more) => meta({ id: CHILD, ...more });
  const spawn = sub({ source: { subagent: { thread_spawn: { parent_thread_id: 'mid', depth: 2, agent_path: null, agent_nickname: 'Euler', agent_role: 'explorer' } } }, thread_source: 'subagent' });
  assert.equal(spawn.source, 'subagent');
  assert.equal(spawn.session, ROOT);
  assert.deepEqual(spawn.sub, { parent: 'mid', kind: 'spawn', role: 'explorer', name: 'Euler' });
  for (const [source, kind] of [
    [{ subagent: 'review' }, 'review'],
    [{ subagent: 'compact' }, 'compact'],
    [{ subagent: 'memory_consolidation' }, 'memory'],
    [{ subagent: { other: 'guardian' } }, 'guardian'],
    [{ subagent: { other: 'something_new' } }, 'other'],
    [{ internal: 'guardian' }, 'guardian'],
  ]) {
    assert.deepEqual(sub({ source }).sub, { parent: ROOT, kind, role: null, name: null }, JSON.stringify(source));
  }
  assert.equal(sub({ source: { subagent: { other: 'guardian' } }, parent_thread_id: 'p' }).sub.parent, 'p');
  // told by any one of the signs
  assert.deepEqual(meta({ thread_source: 'guardian_review' }).sub, { parent: null, kind: 'guardian', role: null, name: null });
  assert.equal(meta({ parent_thread_id: 'p' }).sub.parent, 'p');
  assert.equal(sub({}).sub.kind, 'other');
  assert.deepEqual(sub({ thread_source: 'subagent', agent_nickname: 'Ada', agent_role: 'worker' }).sub, { parent: ROOT, kind: 'spawn', role: 'worker', name: 'Ada' });
});

test('a turn says the model and who approves', () => {
  const t = { turn_id: 'turn-1', cwd: '/dev/app', approval_policy: 'on-request', approvals_reviewer: 'auto_review', model: 'gpt-6-luna', effort: 'high' };
  assert.deepEqual(R.parse(line('turn_context', t)), { kind: 'turn', at: AT, turn: 'turn-1', model: 'gpt-6-luna', cwd: '/dev/app', reviewer: 'auto_review', policy: 'on-request', effort: 'high' });
  assert.equal(R.parse(line('turn_context', { ...t, approval_policy: { granular: { rules: true } } })).policy, 'granular');
  assert.equal(R.parse(line('turn_context', {})).model, null);
});

test('a turn begins, by either name of the event', () => {
  for (const type of ['task_started', 'turn_started']) {
    assert.deepEqual(R.parse(event(type, { turn_id: 'turn-1', started_at: 1797000000, model_context_window: 258400 })), { kind: 'start', at: 1797000000000, turn: 'turn-1', window: 258400 });
  }
  assert.deepEqual(R.parse(event('task_started', { turn_id: 'turn-1', model_context_window: null })), { kind: 'start', at: AT, turn: 'turn-1', window: null });
});

test('what the user typed, from either form of the message', () => {
  assert.deepEqual(R.parse(done({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text: 'fix the build' }, { type: 'local_image', path: 'a.png' }] })), { kind: 'prompt', at: AT, text: 'fix the build', from: 'item' });
  assert.deepEqual(R.parse(item('message', { role: 'user', content: [{ type: 'input_text', text: 'fix the build' }] })), { kind: 'prompt', at: AT, text: 'fix the build', from: 'message' });
  assert.equal(R.parse(done({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text: 'x'.repeat(5000) }] })).text.length, 2000);
  assert.equal(R.parse(done({ type: 'UserMessage', id: 'u', content: [{ type: 'image', image_url: 'data:' }] })).text, '');
});

test("what Codex says in the user's name is not a prompt", () => {
  const user = (texts, kinds) =>
    R.parse(item('message', { role: 'user', content: texts.map((text) => ({ type: 'input_text', text })), ...(kinds && { internal_chat_message_metadata_passthrough: { content_item_kinds: kinds } }) }));
  assert.equal(user(['<environment_context>\n  <cwd>/dev</cwd>\n</environment_context>']), null);
  assert.equal(user(['# AGENTS.md instructions for /dev\n\n<INSTRUCTIONS>\nbe kind\n</INSTRUCTIONS>', '<user_instructions>x</user_instructions>']), null);
  assert.equal(user(['<skill>\n<name>x</name>\n</skill>']), null);
  assert.equal(user(['<turn_aborted>\nstopped\n</turn_aborted>', 'go on']).text, 'go on');
  assert.equal(user(['look', '<image name="a.png">', '</image>']).text, 'look');
  // a newer file says what each part is
  assert.equal(user(['the date is today', 'go on'], ['environments.current_time', 'user.text']).text, 'go on');
  assert.equal(user(['the date is today'], ['environments.current_time']), null);
  // something pasted is still the user's
  assert.equal(user(['<div>why is this off</div>']).text, '<div>why is this off</div>');
  assert.equal(user(['<environment_context> is what?']).text, '<environment_context> is what?');
  for (const role of ['developer', 'system']) assert.equal(R.parse(item('message', { role, content: [{ type: 'input_text', text: 'rules' }] })), null);
});

test('a prompt is without what the app puts around it', () => {
  const typed = (text) => R.parse(done({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text }] })).text;
  assert.equal(typed('# Files mentioned by the user:\n\n## a.txt\n\n## My request for Codex:\nread it\n'), 'read it');
  const reply = (body) => `<send_user_message_question_reply>\n${body}\n</send_user_message_question_reply>`;
  assert.equal(typed(reply('[{"questionItemId":"q","question":"Which?","answer":"The first"},{"question":"And?","answer":"No"}]')), 'The first\nNo');
  assert.equal(typed(reply('not json')), reply('not json'));
});

test('what the assistant says, on the way and at the end', () => {
  const said = (more) => R.parse(done({ type: 'AgentMessage', id: 'm', content: [{ type: 'Text', text: 'Done.' }], ...more }));
  assert.deepEqual(said({ phase: 'final_answer' }), { kind: 'said', at: AT, text: 'Done.', final: true, from: 'item' });
  assert.equal(said({ phase: 'commentary' }).final, false);
  assert.equal(said({}).final, true); // not every model says
  assert.equal(said({ phase: 'final_answer', delivery: 'async', questions: [{ title: 'Which?' }] }).final, false); // a question in passing
  assert.deepEqual(R.parse(item('message', { role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Looking.' }] })), { kind: 'said', at: AT, text: 'Looking.', final: false, from: 'message' });
  assert.equal(said({ content: [] }), null);
});

test('a command, however the shell was called', () => {
  assert.deepEqual(call('exec_command', { cmd: 'npm  test\n', workdir: '/dev' }), { kind: 'call', at: AT, call: 'call_1', tool: 'Shell', subject: 'npm test', full: 'npm  test', question: null, waits: false });
  for (const [name, command, subject] of [
    ['shell', ['bash', '-lc', 'npm test'], 'npm test'],
    ['shell', ['C:\\Windows\\powershell.exe', '-NoProfile', '-Command', 'Get-Date'], 'Get-Date'],
    ['container.exec', ['cmd.exe', '/c', 'dir'], 'dir'],
    ['shell', ['git', 'commit', '-c', 'x'], 'git commit -c x'],
    ['shell_command', 'ls', 'ls'],
    ['shell', [], null],
  ]) {
    assert.deepEqual(row(call(name, { command })), ['Shell', subject], subject);
  }
  const local = R.parse(item('local_shell_call', { call_id: null, status: 'completed', action: { type: 'exec', command: ['ls', '-la'] } }));
  assert.deepEqual([local.call, local.tool, local.subject], [null, 'Shell', 'ls -la']);
  assert.equal(call('exec_command', { cmd: 'x '.repeat(3000) }).subject.length, 200);
  assert.equal(call('exec_command', { cmd: 'x'.repeat(9000) }).full.length, 4000);
  assert.deepEqual(row(call('write_stdin', { session_id: 1, chars: '' })), ['Shell', 'input to a running command']);
});

const PATCH = '*** Begin Patch\n*** Update File: src/main.js\n@@\n-a "b"\n+c\n*** Add File: C:\\dev\\new.js\n+x\n*** Delete File: old.js\n*** End Patch';

test('an edit is the files it touches', () => {
  for (const r of [call('apply_patch', { input: PATCH }), R.parse(item('custom_tool_call', { call_id: 'c', name: 'apply_patch', input: PATCH }))]) {
    assert.deepEqual([...row(r), r.full], ['Edit', 'main.js +2 more', PATCH]);
  }
  assert.deepEqual(row(call('apply_patch', { input: '*** Begin Patch\n*** Add File: a/b.js\n+x\n*** End Patch' })), ['Edit', 'b.js']);
  assert.deepEqual(row(call('apply_patch', {})), ['Edit', null]);
});

test("a server's tool, and the rest of them, by a short name", () => {
  assert.deepEqual(row(call('mcp__github__create_issue', { query: 'a bug' })), ['github: create_issue', 'a bug']);
  assert.deepEqual(row(call('create_issue', { url: 'https://example.com/a/b' }, { namespace: 'mcp__github' })), ['github: create_issue', 'example.com']);
  assert.deepEqual(row(call('open', { file_path: '/a/b.txt' }, { namespace: 'mcp__files__' })), ['files: open', 'b.txt']);
  assert.deepEqual(row(call('wait', { cell_id: '1' })), ['Wait', null]);
  assert.deepEqual(row(call('view_image', { path: 'C:\\a\\b.png' })), ['View', 'b.png']);
  assert.deepEqual(row(call('update_plan', { plan: [{ step: 'one', status: 'pending' }] })), ['Plan', null]);
  assert.deepEqual(row(call('spawn_agent', { message: 'Look into it', task_name: 'look' }, { namespace: 'collaboration' })), ['Agent', 'Look into it']);
  const secret = call('spawn_agent', { message: 'gAAAAABsecret', task_name: 'look' }, { encrypted_function_args: ['message'] });
  assert.equal(secret.subject, 'look');
  assert.ok(!secret.full.includes('gAAAA'));
  assert.deepEqual(row(call('list_agents', {})), ['list_agents', null]);
  assert.deepEqual(row(R.parse(item('tool_search_call', { call_id: 'c', execution: 'client', arguments: { query: 'calendar' } }))), ['tool_search', 'calendar']);
  const broken = R.parse(item('function_call', { name: 'exec_command', arguments: '{"cmd":', call_id: 'c' }));
  assert.deepEqual(row(broken), ['Shell', null]);
});

test('a web search, and a page opened', () => {
  const web = (action) => row(R.parse(item('web_search_call', { status: 'completed', action })));
  assert.deepEqual(web({ type: 'search', query: 'node streams' }), ['Web', 'node streams']);
  assert.deepEqual(web({ type: 'search', queries: ['one', 'two'] }), ['Web', 'one']);
  assert.deepEqual(web({ type: 'open_page', url: 'https://nodejs.org/api' }), ['Web', 'nodejs.org']);
  assert.deepEqual(web(undefined), ['Web', null]);
  assert.deepEqual(row(code('text(await tools.web__run({search_query:[{q:"node streams"},{q:"b"}]}))')), ['Web', 'node streams']);
  assert.deepEqual(row(code('text(await tools.web__run({open:[{ref_id:"https://nodejs.org/api",lineno:3}]}))')), ['Web', 'nodejs.org']);
  assert.deepEqual(row(code('text(await tools.web__run({open:[{ref_id:"turn0search1"}]}))')), ['Web', null]);
});

test('a question is one whether or not the turn waits for the answer', () => {
  const waits = call('request_user_input', { questions: [{ id: 'a', header: 'DB', question: 'Which database?', options: [{ label: 'SQLite', description: 'small' }] }] });
  assert.deepEqual([waits.tool, waits.question, waits.subject, waits.waits], ['Question', 'Which database?', 'Which database?', true]);
  const passing = call('request_user_input_async', { questions: [{ title: 'Which one?', options: ['This', 'That'] }, { title: 'And when?' }] });
  assert.deepEqual([passing.tool, passing.question, passing.waits], ['Question', 'Which one?', false]);
  assert.equal(passing.full, 'Which one?\n- This\n- That\n\nAnd when?');
  assert.equal(call('request_user_input', { questions: 'none' }).question, null);
});

test('one call in a program is known by its tool', () => {
  const js = '// @exec: {"yield_time_ms": 1000}\nconst r = await tools.exec_command({cmd:"rg -n \\"foo\\" src\\nls", workdir:"/dev", max_output_tokens: 4_000});\ntext(r.output);';
  assert.deepEqual(code(js), { kind: 'call', at: AT, call: 'call_2', tool: 'Shell', subject: 'rg -n "foo" src ls', full: js, question: null, waits: false });
  for (const [js, tool, subject] of [
    ["tools.exec_command({'cmd': 'it\\'s \\u0041\\x42\\u{43}'})", 'Shell', "it's ABC"],
    ['tools.exec_command({cmd:`npm test`})', 'Shell', 'npm test'],
    ['tools.exec_command({cmd:`npm ${what}`})', 'Shell', null],
    ['tools.exec_command({cmd:"npm " + what, workdir:"/dev"})', 'Shell', null],
    ['tools.exec_command({cmd:["a","b"].join(" ")})', 'Shell', null],
    ['tools.exec_command({cmd})', 'Shell', null],
    ['tools.exec_command({...base, workdir: f("}"), /* the command */ cmd: "ls",})', 'Shell', 'ls'],
    ['tools["exec_command"]({cmd:"ls"})', 'Shell', 'ls'],
    ['text(`out: ${(await tools.exec_command({cmd:"ls"})).output}`)', 'Shell', 'ls'],
    ['text(s.replace(/["\'(]/g, "")); tools.view_image({path:"/a/b.png"})', 'View', 'b.png'],
    ['tools.write_stdin({session_id:1,chars:"y\\n"})', 'Shell', 'input to a running command'],
    ['tools.mcp__node_repl__js({title:"Read the page",code:"let a = 1"})', 'node_repl: js', 'Read the page'],
    ['tools.mcp__files__open({path:"C:\\\\a\\\\b.txt"})', 'files: open', 'b.txt'],
    ['tools.image_gen__imagegen({prompt:"a cat"})', 'Image', 'a cat'],
    ['tools.update_goal({status:"complete"})', 'Plan', null],
    ['tools.exec_command(', 'Shell', null],
    ['tools.exec_command({cmd:"ls', 'Shell', null],
  ]) {
    assert.deepEqual(row(code(js)), [tool, subject], js);
  }
});

test('a patch in a program is read out of it', () => {
  for (const js of [`text(await tools.apply_patch(${JSON.stringify(PATCH)}))`, `const p = ${JSON.stringify(PATCH)};\nawait tools.apply_patch(p)`]) {
    const r = code(js);
    assert.deepEqual([...row(r), r.full], ['Edit', 'main.js +2 more', PATCH]);
  }
});

test('several calls in a program are counted', () => {
  const js = 'const [a, b] = await Promise.allSettled([tools.exec_command({cmd:"ls"}), tools.mcp__x__y({}), ...tools.exec_command({cmd:"pwd"})]);';
  assert.deepEqual([...row(code(js)), code(js).full], ['Shell', '3 calls', js]);
});

test('a program that calls nothing is only code', () => {
  for (const js of ['text(1 + 1)', '// tools.exec_command({cmd:"ls"})', 'text("tools.exec_command(1)")', 'my.tools.exec_command({cmd:"ls"})', 'mytools.exec_command({})', '']) {
    assert.deepEqual(row(code(js)), ['Code', null], js);
  }
});

test('a call ends with an output of any kind', () => {
  for (const type of ['function_call_output', 'custom_tool_call_output', 'local_shell_call_output', 'tool_search_output']) {
    assert.deepEqual(R.parse(item(type, { call_id: 'call_1', output: 'ok' })), { kind: 'result', at: AT, call: 'call_1', running: false });
  }
  // an id that is only quoted in the output is not the id
  assert.equal(R.parse(item('function_call_output', { output: 'it says {"call_id":"other"}', call_id: 'call_1' })).call, 'call_1');
  assert.equal(R.parse(item('function_call_output', { output: 'ok' })).call, null);
});

test('how full the context is, as Codex shows it, and the limits as they are', () => {
  const tokens = (total, window, limits = null) => R.parse(event('token_count', { info: { total_token_usage: { total_tokens: 9e6 }, last_token_usage: { total_tokens: total }, model_context_window: window }, rate_limits: limits }));
  const limits = { limit_id: 'codex', primary: { used_percent: 12, window_minutes: 300, resets_at: 1797000000 }, secondary: null };
  assert.deepEqual(tokens(62000, 112000, limits), { kind: 'tokens', at: AT, context: { tokens: 62000, window: 112000, percent: 50 }, limits });
  assert.equal(tokens(5000, 112000).context.percent, 0);
  assert.equal(tokens(500000, 112000).context.percent, 100);
  assert.equal(tokens(500, 12000).context.percent, 100);
  assert.equal(tokens(500, null).context.percent, null);
  assert.deepEqual(R.parse(event('token_count', { info: null, rate_limits: null })), { kind: 'tokens', at: AT, context: null, limits: null });
});

test('the tokens of a reply, each counted once', () => {
  const p = { thread_id: CHILD, turn_id: 'turn-1', session_id: ROOT, root_turn_id: 'turn-0', response_id: 'resp_1', model: 'gpt-6-luna', usage: { input_tokens: 1000, cached_input_tokens: 700, cache_write_input_tokens: 100, output_tokens: 50, reasoning_output_tokens: 20, total_tokens: 1050 } };
  assert.deepEqual(R.parse(line('token_usage_record', p)), { kind: 'usage', at: AT, key: 'resp_1', session: ROOT, thread: CHILD, model: 'gpt-6-luna', input: 200, cached: 700, cacheWrite: 100, output: 50 });
  const bare = R.parse(line('token_usage_record', { ...p, response_id: undefined, model: undefined, usage: { input_tokens: 5, cached_input_tokens: 9 } }));
  assert.deepEqual([bare.key, bare.model, bare.input, bare.output], [`${CHILD}:turn-1:${STAMP}`, '', 0, 0]);
});

test('a turn ends with the last thing said', () => {
  for (const type of ['task_complete', 'turn_complete']) {
    assert.deepEqual(R.parse(event(type, { turn_id: 'turn-1', last_agent_message: 'Done.', completed_at: 1797000060, duration_ms: 60000 })), { kind: 'end', at: 1797000060000, turn: 'turn-1', said: 'Done.', error: null, ms: 60000 });
  }
  assert.deepEqual(R.parse(event('task_complete', { turn_id: 'turn-1', last_agent_message: null })), { kind: 'end', at: AT, turn: 'turn-1', said: null, error: null, ms: null });
});

test('a turn that ends in an error says why', () => {
  const why = (codex_error_info) => R.parse(event('task_complete', { turn_id: 't', last_agent_message: null, error: { message: 'No.', codex_error_info } })).error;
  for (const [info, words] of [
    ['usage_limit_exceeded', 'usage limit'],
    ['project_spend_limit_exceeded', 'spending limit'],
    ['rate_limit_exceeded', 'rate limit'],
    [{ response_too_many_failed_attempts: { http_status_code: 429 } }, 'rate limit'],
    [{ response_too_many_failed_attempts: { http_status_code: 500 } }, 'API error'],
    ['server_overloaded', 'API overloaded'],
    ['unauthorized', 'sign-in failed'],
    ['context_window_exceeded', 'context full'],
    ['model_not_found', 'model not available'],
    ['sandbox_error', 'sandbox error'],
    ['internal_server_error', 'API error'],
    [{ http_connection_failed: { http_status_code: null } }, 'API error'],
    [{ response_stream_connection_failed: { http_status_code: 502 } }, 'API error'],
    [{ response_stream_disconnected: { http_status_code: null } }, 'API error'],
    ['bad_request', 'request rejected'],
    ['invalid_prompt', 'request rejected'],
    ['other', 'error'],
    ['constructor', 'error'],
    [{}, 'error'],
    [null, 'error'],
  ]) {
    assert.equal(why(info), words, JSON.stringify(info));
  }
});

test('a turn cut short says how', () => {
  assert.deepEqual(R.parse(event('turn_aborted', { turn_id: 'turn-1', reason: 'interrupted' })), { kind: 'abort', at: AT, turn: 'turn-1', reason: 'interrupted' });
  assert.equal(R.parse(event('turn_aborted', {})).reason, null);
});

test('a compaction, in any of its forms', () => {
  for (const l of [line('compacted', { message: '', replacement_history: [] }), item('compaction', { encrypted_content: 'x' }), item('context_compaction', {})]) {
    assert.deepEqual(R.parse(l), { kind: 'compact', at: AT });
  }
});

test('a line with nothing for the widget is passed over', () => {
  for (const l of [
    line('world_state', { full: true, state: {} }),
    line('something_new', { type: 'message' }),
    line('constructor', {}),
    item('reasoning', { summary: [] }),
    item('additional_tools', { tools: [] }),
    event('thread_settings_applied', { thread_settings: {} }),
    done({ type: 'CommandExecution', id: 'x', aggregated_output: '"item":{"type":"UserMessage"}' }),
    done({ type: 'Reasoning', id: 'x' }),
  ]) {
    assert.equal(R.parse(l), null, l);
  }
});

test('nothing it is given makes it throw', () => {
  const inner = ['message', 'function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call', 'tool_search_call', 'item_completed', 'token_count', 'task_complete', 'task_started', 'turn_aborted', 'function_call_output', '__proto__'];
  const odd = [null, 1, 'x', [], [null], {}, { a: null }];
  for (const v of [undefined, null, 5, {}, [], '', '\r', 'half a line"}', '[]', '{}', 'null', '{"type":"event_msg"', ...odd.map((payload) => line('event_msg', payload)), ...odd.map((payload) => line('session_meta', payload))]) {
    assert.equal(R.parse(v), null, JSON.stringify(v));
  }
  for (const top of ['event_msg', 'response_item', 'session_meta', 'turn_context', 'token_usage_record']) {
    for (const type of inner) {
      for (const v of odd) {
        R.parse(line(top, { type, id: v, name: v, role: v, content: v, arguments: v, input: v, action: v, item: v, info: v, error: v, usage: v, source: v, call_id: v }));
        R.parse(line(top, { type, id: 'x', name: 'exec', role: 'user', content: [v], arguments: JSON.stringify(v), item: { type: 'UserMessage', content: [v] } }));
      }
    }
  }
  code('`${'.repeat(100000));
  code('tools.x({a:'.repeat(100000));
  assert.equal(R.parse('{"type":"turn_context","payload":{"model":"m"}}').at, null);
});

test('an output of megabytes is not read through', () => {
  const big = item('function_call_output', { call_id: 'call_9', output: 'a "quoted" line\n'.repeat(200000) });
  assert.ok(big.length > 3e6);
  const began = process.hrtime.bigint();
  assert.deepEqual(R.parse(big), { kind: 'result', at: AT, call: 'call_9', running: false });
  assert.ok(Number(process.hrtime.bigint() - began) / 1e6 < 50);
  assert.deepEqual(R.parse(item('function_call_output', { output: 'x'.repeat(3e6), call_id: 'call_9' })), { kind: 'result', at: AT, call: null, running: false });
});

test('a line may end as Windows ends them, and have its keys in another order', () => {
  assert.equal(R.parse(`${event('turn_aborted', { reason: 'replaced' })}\r`).reason, 'replaced');
  assert.equal(R.parse(JSON.stringify({ payload: { reason: 'replaced', type: 'turn_aborted' }, type: 'event_msg', timestamp: STAMP })).at, AT);
  assert.equal(R.parse(JSON.stringify({ timestamp: STAMP, type: 'response_item', payload: { output: 'x', call_id: 'c', type: 'function_call_output' } })).call, 'c');
});

test('a piece of a file is its whole lines and the start of the next', () => {
  assert.deepEqual(R.lines('a\r\nb\nc'), { lines: ['a', 'b'], rest: 'c' });
  assert.deepEqual(R.lines('a\n'), { lines: ['a'], rest: '' });
  assert.deepEqual(R.lines('a\r'), { lines: [], rest: 'a\r' });
  assert.deepEqual(R.lines(''), { lines: [], rest: '' });
});

test('the thread is in the name of the file', () => {
  const name = `rollout-2026-12-15T10-10-04-${ROOT}`;
  for (const f of [`${name}.jsonl`, `${name}.jsonl.zst`, `${name}_${CHILD}.jsonl`, `C:\\a\\${name}.jsonl`, `/a/b/${name}_${CHILD}.jsonl.zst`]) assert.equal(R.threadOf(f), ROOT, f);
  for (const f of [`${name}.json`, `${name}.jsonl.tmp`, `x${name}.jsonl`, 'rollout-2026-12-15T10-10-04-nope.jsonl', '', null]) assert.equal(R.threadOf(f), null, String(f));
});

test('a model by its name', () => {
  for (const [id, name] of [
    ['gpt-6-luna', 'GPT-6 Luna'],
    ['gpt-6.3-astra', 'GPT-6.3 Astra'],
    ['gpt-5.1-codex-max', 'GPT-5.1 Codex Max'],
    ['gpt-5-2025-08-07', 'GPT-5'],
    ['o4-mini', 'o4-mini'],
    ['codex-mini-latest', 'Codex Mini'],
    [' some-other-model ', 'some-other-model'],
    ['y'.repeat(50), 'y'.repeat(32)],
    ['', null],
    [undefined, null],
  ]) {
    assert.equal(R.modelName(id), name, String(id));
  }
});

test('a command that has ended is said to have, by the number it ran under', () => {
  const ran = (more) => R.parse(done({ type: 'CommandExecution', id: 'call_1', process_id: '87924', command: ['bash', '-lc', 'npm run dev'], cwd: 'C:\\dev', parsed_cmd: [], source: 'unified_exec_startup', status: 'completed', aggregated_output: 'x'.repeat(5000), exit_code: 0, ...more }));
  assert.deepEqual(ran(), { kind: 'ran', at: AT, process: '87924' });
  assert.equal(ran({ process_id: null }), null);
  // asked after, it may say so itself
  const poll = R.parse(item('function_call', { name: 'write_stdin', arguments: JSON.stringify({ session_id: 87924, chars: '' }), call_id: 'call_3' }));
  assert.equal(poll.process, '87924');
  assert.equal(R.parse(item('function_call_output', { call_id: 'call_3', output: 'Chunk ID: 3f2a1c\nWall time: 1.0 seconds\nProcess exited with code 0\nOutput:\n' })).exited, true);
});

test('an output that says the call is still going on is marked so', () => {
  // a program in code mode that has run longer than it was given, as Codex words it
  const yielded = R.parse(item('custom_tool_call_output', { call_id: 'call_1', output: [{ type: 'input_text', text: 'Script running with cell ID 1\nWall time 31.0 seconds\nOutput:\n' }] }));
  assert.deepEqual(yielded, { kind: 'result', at: AT, call: 'call_1', running: true, cell: '1' });
  // (which cell, to tell what is waited on later from another)
  const cell = (r) => r.cell;
  assert.equal(cell(R.parse(item('custom_tool_call_output', { call_id: 'call_1', output: [{ type: 'input_text', text: 'Script running with cell ID g12:3\nWall time 31.0 seconds\nOutput:\n' }] }))), 'g12:3');
  assert.equal(cell(call('wait', { cell_id: 'g12:3', yield_time_ms: 1000 })), 'g12:3');
  assert.equal(cell(call('wait', {})), undefined);
  // and a command left running, by the number it is known by from then on
  const direct = R.parse(item('function_call_output', { call_id: 'call_2', output: 'Chunk ID: 3f2a1c\nWall time: 10.0021 seconds\nProcess running with session ID 4\nOriginal token count: 12\nOutput:\nready' }));
  assert.deepEqual(direct, { kind: 'result', at: AT, call: 'call_2', running: true, left: ['4'] });
  assert.deepEqual(R.parse(item('function_call_output', { call_id: 'call_2', output: 'Process running with session ID 4\nWall time 10 seconds' })).left, ['4']);
  // in code mode the program is over, and has printed what it was given
  const printed = JSON.stringify({ chunk_id: '3f2a1c', wall_time_seconds: 1.5, session_id: 87924, original_token_count: 3, output: 'ready' });
  const over = R.parse(item('custom_tool_call_output', { call_id: 'call_1', output: [{ type: 'input_text', text: 'Script completed\nWall time 2.0 seconds\nOutput:\n' }, { type: 'input_text', text: printed }] }));
  assert.deepEqual(over, { kind: 'result', at: AT, call: 'call_1', running: false, left: ['87924'] });
  assert.equal(R.parse(item('function_call_output', { call_id: 'call_2', output: 'Chunk ID: 3f2a1c\nWall time: 1.0 seconds\nProcess exited with code 0\nOutput:\nProcess running with session ID 4' })).left, undefined);
  assert.equal(R.parse(item('function_call_output', { call_id: 'call_3', output: 'Script completed\nWall time 2 seconds\nOutput:\nScript running with cell ID 9 was what it printed' })).running, false);
});
