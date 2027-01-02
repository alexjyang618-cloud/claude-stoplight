const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const watch = require('../lib/codex-watch');
const codex = require('../lib/codex-sessions');

const NOW = Date.parse('2026-12-30T12:00:00Z');
const A = '01a27ae5-b097-77c3-a984-549bb0ce2cd2';
const B = '01a2cb01-dba0-7270-a274-39577580c04e';
const C = '01a2cb01-dba0-7270-a274-000000000003';
const D = '01a2cb02-dba0-7270-a274-000000000004'; // (begun after B, as its id says)

const iso = (ms) => new Date(ms).toISOString();
const line = (at, type, payload) => `${JSON.stringify({ timestamp: iso(at), type, payload })}\n`;
const meta = (id, extra, at = NOW) => line(at, 'session_meta', Object.assign({ id, session_id: id, cwd: 'C:\\dev\\alpha', originator: 'codex-tui', source: 'cli', cli_version: '0.180.0' }, extra));
const started = (at, turn = 't1') => line(at, 'event_msg', { type: 'task_started', turn_id: turn, started_at: Math.floor(at / 1000), model_context_window: 258400 });
const called = (at, id, command) => line(at, 'response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', command] }), call_id: id });
const output = (at, id, text = 'ok') => line(at, 'response_item', { type: 'function_call_output', call_id: id, output: text });
const complete = (at, turn = 't1') => line(at, 'event_msg', { type: 'task_complete', turn_id: turn, last_agent_message: 'Done.', completed_at: Math.floor(at / 1000) });

// A Codex home in a scratch folder, with a clock and locks of the test's own.
function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-codex-'));
  const h = { dir, held: new Set(), now: NOW, seen: [] };
  fs.mkdirSync(path.join(dir, 'thread-writer-locks'));
  h.file = (id, day = '30') => path.join(dir, 'sessions', '2026', '12', day, `rollout-2026-12-${day}T10-00-00-${id}.jsonl`);
  h.write = (id, text, day) => {
    fs.mkdirSync(path.dirname(h.file(id, day)), { recursive: true });
    fs.appendFileSync(h.file(id, day), text);
    // (written at the test's own time, whatever the day is)
    fs.utimesSync(h.file(id, day), h.now / 1000, h.now / 1000);
  };
  h.lock = (id, on = true) => {
    const file = path.join(dir, 'thread-writer-locks', `${id}.lock`);
    fs.writeFileSync(file, '');
    if (on) h.held.add(file);
    else h.held.delete(file);
  };
  h.touch = (id, at, day) => fs.utimesSync(h.file(id, day), at / 1000, at / 1000);
  h.w = watch.create({
    home: dir,
    held: (file) => h.held.has(file),
    now: () => h.now,
    on: {
      took: (t, out, rec, how) => h.seen.push(['took', t.thread, rec.kind, how.replay, ...(out.events || []).map((e) => e[0])]),
      found: (t) => h.seen.push(['found', t.thread]),
      gone: (t) => h.seen.push(['gone', t.thread]),
    },
  });
  h.take = () => h.seen.splice(0);
  return h;
}

test('a thread whose lock is held is followed, first as history and then as it is written', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW - 60000) + called(NOW - 50000, 'c1', 'npm test'));
  h.touch(A, NOW - 50000);
  h.lock(A);
  await h.w.sync();
  assert.deepEqual(h.take(), [
    ['took', A, 'start', true, 'UserPromptSubmit'],
    ['took', A, 'call', true, 'PreToolUse'],
    ['found', A],
  ]);
  assert.equal(h.w.thread(A).f.turn, 't1');
  assert.equal(h.w.busy(), true);

  await h.w.poll();
  assert.deepEqual(h.take(), []);
  h.write(A, output(NOW, 'c1') + complete(NOW + 1000));
  await h.w.poll();
  assert.deepEqual(h.take(), [
    ['took', A, 'result', false, 'PostToolUse'],
    ['took', A, 'end', false, 'Stop'],
  ]);
  // and once its lock is let go of, it is gone
  h.lock(A, false);
  await h.w.sync();
  assert.deepEqual(h.take(), [['gone', A]]);
  assert.equal(h.w.thread(A), null);
  assert.deepEqual(h.w.threads(), []);
});

test('a lock that is not held is no session, however its file looks', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW));
  h.lock(A, false);
  fs.writeFileSync(path.join(h.dir, 'thread-writer-locks', '.coordination.lock'), '');
  fs.writeFileSync(path.join(h.dir, 'thread-writer-locks', 'not-a-thread.lock'), '');
  await h.w.sync();
  assert.deepEqual(h.take(), []);
  assert.equal(h.w.thread(A), null);
});

test('a line still being written is waited for, whole', async () => {
  const h = home();
  h.write(A, meta(A));
  h.lock(A);
  await h.w.sync();
  assert.deepEqual(h.take(), [['found', A]]);
  const whole = started(NOW) + called(NOW + 1000, 'c1', 'echo "héllo ✓"');
  const bytes = Buffer.from(whole, 'utf8');
  // cut in the middle of a line, and of a character
  const cut = bytes.indexOf(Buffer.from('é', 'utf8')) + 1;
  fs.appendFileSync(h.file(A), bytes.subarray(0, cut));
  await h.w.poll();
  assert.deepEqual(h.take(), [['took', A, 'start', false, 'UserPromptSubmit']]);
  fs.appendFileSync(h.file(A), bytes.subarray(cut));
  await h.w.poll();
  assert.deepEqual(h.take(), [['took', A, 'call', false, 'PreToolUse']]);
  assert.equal([...h.w.thread(A).f.calls.values()][0].subject, 'echo "héllo ✓"');
});

test('a thread left open that last did anything long ago is no session until it does something again', async () => {
  const h = home();
  h.write(A, meta(A, {}, NOW - 30 * 86400000) + started(NOW - 30 * 86400000) + complete(NOW - 30 * 86400000 + 5000));
  h.lock(A);
  await h.w.sync();
  assert.deepEqual(h.take(), []);
  assert.equal(h.w.thread(A), null);
  // the app writes a line to a thread as it opens it: that is not the thread doing anything
  h.write(A, line(NOW, 'event_msg', { type: 'thread_settings_applied', thread_id: A }));
  await h.w.poll();
  assert.deepEqual(h.take(), []);
  h.write(A, started(NOW, 't2'));
  await h.w.poll();
  assert.deepEqual(h.take(), [
    ['found', A],
    ['took', A, 'start', false, 'UserPromptSubmit'],
  ]);
  assert.equal(h.w.thread(A).f.turn, 't2');
});

test('a thread found in the middle of a long file is read from near its end', async () => {
  const h = home();
  let text = meta(A);
  for (let i = 0; i < 40; i++) text += started(NOW - 4000000 + i * 1000, `old${i}`) + called(NOW - 3999000 + i * 1000, `o${i}`, 'x'.repeat(40 * 1024)) + complete(NOW - 3998000 + i * 1000, `old${i}`);
  text += started(NOW - 5000, 'last') + called(NOW - 4000, 'c9', 'npm run build');
  h.write(A, text);
  h.lock(A);
  await h.w.sync();
  const seen = h.take();
  assert.deepEqual(seen[seen.length - 1], ['found', A]);
  assert.ok(seen.length < 60, `only the end is read (${seen.length} records)`);
  const t = h.w.thread(A);
  assert.equal(t.f.turn, 'last');
  assert.equal(t.f.meta.cwd, 'C:\\dev\\alpha');
  assert.equal([...t.f.calls.keys()].pop(), 'c9');
});

test("a subagent's thread is followed for its parent, and Codex's own helpers are left alone", async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW));
  h.write(B, meta(B, { session_id: A, source: { subagent: { thread_spawn: { parent_thread_id: A, depth: 1, agent_role: 'explorer' } } }, thread_source: 'subagent' }) + started(NOW + 1000, 's1'));
  h.write(C, meta(C, { session_id: A, source: { subagent: { other: 'guardian' } }, thread_source: 'guardian_review' }) + started(NOW + 2000, 'g1'));
  for (const id of [A, B, C]) h.lock(id);
  await h.w.sync();
  const seen = h.take();
  assert.deepEqual(seen.filter((e) => e[0] === 'found').map((e) => e[1]).sort(), [A, B].sort());
  assert.deepEqual(seen.find((e) => e[1] === B && e[2] === 'start'), ['took', B, 'start', true, 'SubagentStart']);
  assert.equal(seen.some((e) => e[1] === C), false);
  assert.deepEqual(h.w.agents(A).map((t) => t.thread), [B]);
  h.write(C, complete(NOW + 3000, 'g1'));
  h.write(B, complete(NOW + 4000, 's1'));
  await h.w.poll();
  assert.deepEqual(h.take(), [['took', B, 'end', false, 'SubagentStop']]);
  assert.deepEqual(h.w.agents(A), []);
});

const spawned = (parent, more) => Object.assign({ source: { subagent: { thread_spawn: { parent_thread_id: parent } } }, thread_source: 'subagent' }, more);

test("a subagent's own subagent belongs to the session at the top, and holds its turn open", async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW));
  h.write(B, meta(B, spawned(A, { session_id: A })) + started(NOW + 1000, 's1') + complete(NOW + 2000, 's1'));
  h.write(D, meta(D, spawned(B, { session_id: A })) + started(NOW + 1500, 'l1'));
  for (const id of [A, B, D]) h.lock(id);
  await h.w.sync();
  assert.deepEqual(h.w.threads().map((t) => [t.thread, t.session]), [[A, A], [B, A], [D, A]]);
  assert.deepEqual(h.w.agents(A).map((t) => t.thread), [D]);
  assert.deepEqual(h.w.agents(B), []);

  // a file that names only its parent: the top is found by way of that one,
  // and is not forgotten when it has closed
  const g = home();
  g.write(A, meta(A) + started(NOW));
  g.write(B, meta(B, spawned(A, { session_id: undefined })) + started(NOW + 1000, 's1'));
  g.write(D, meta(D, spawned(B, { session_id: undefined })) + started(NOW + 1500, 'l1'));
  for (const id of [A, B, D]) g.lock(id);
  await g.w.sync();
  assert.equal(g.w.thread(D).session, A);
  g.lock(B, false);
  await g.w.sync();
  assert.deepEqual(g.w.agents(A).map((t) => t.thread), [D]);
});

test('a thread whose file is not there yet is found at a later look, and one written anew is read again', async () => {
  const h = home();
  h.lock(A);
  await h.w.sync();
  assert.deepEqual(h.take(), []);
  h.write(A, meta(A) + started(NOW));
  h.now += 5000;
  await h.w.sync();
  assert.deepEqual(h.take().pop(), ['found', A]);
  // put back to an earlier point: the file is shorter than what was read
  fs.writeFileSync(h.file(A), meta(A));
  await h.w.poll();
  assert.equal(h.w.thread(A).f.turn, null);
  // and a file something has pointed at is believed only if it is one of Codex's
  // (a rollout to all appearances, and one that would be followed if it were believed)
  const outside = path.join(h.dir, `rollout-2026-12-30T10-00-00-${B}.jsonl`);
  fs.writeFileSync(outside, meta(B) + started(NOW));
  h.w.know(B, outside);
  h.lock(B);
  await h.w.sync();
  assert.equal(h.w.thread(B), null);
  // while the same file under Codex's own sessions is
  h.now += 5000;
  const inside = path.join(h.dir, 'sessions', `rollout-2026-12-30T10-00-00-${B}.jsonl`);
  fs.copyFileSync(outside, inside);
  h.w.know(B, inside);
  await h.w.sync();
  assert.equal(h.w.thread(B).file, inside);
});

test('what a thread left running is its own only since it was opened', async () => {
  const text = meta(A) + started(NOW - 60000) + called(NOW - 50000, 'c1', 'npm run dev') + output(NOW - 40000, 'c1', 'Process running with session ID 4') + complete(NOW - 30000);
  for (const [opened, running] of [
    [NOW - 90000, ['npm run dev']],
    [NOW - 10000, []],
  ]) {
    const h = home();
    h.write(A, text);
    h.lock(A);
    fs.utimesSync(path.join(h.dir, 'thread-writer-locks', `${A}.lock`), opened / 1000, opened / 1000);
    await h.w.sync();
    assert.deepEqual([...h.w.thread(A).f.running.values()], running);
    // (and read anew, as it was)
    fs.writeFileSync(h.file(A), text.slice(0, text.lastIndexOf('{')));
    await h.w.poll();
    assert.deepEqual([...h.w.thread(A).f.running.values()], running);
  }
});

// A thread (A) that asks leave for a command in Codex's own window, with the
// programs of its process looked at as main.js looks at them: what was seen
// is let go of while the thread is not alone there (lib/codex-sessions.js:
// worksAlone). `look` is one look more, and says whether the command allowed
// has been told; `open` opens another thread of the same process at a time.
const RUNNING = 1500;
const oneProcess = () => 100; // (all in one process, as the threads of the desktop app are)

async function asking() {
  const h = home();
  h.write(A, meta(A) + started(NOW - 60000) + called(NOW - 50000, 'c1', 'npm publish'));
  h.lock(A);
  await h.w.sync();
  const waiting = h.w.thread(A);
  codex.asked(waiting.f, { tool_name: 'Bash', tool_input: { command: 'npm publish' } }, NOW - 40000, [7]);
  h.alone = () => codex.worksAlone(waiting, h.w.threads(), oneProcess);
  h.look = (now, children) => {
    const w = waiting.f.awaited;
    if (h.alone()) return codex.runsSince(w, children, now, RUNNING);
    Object.assign(w, { before: null, since: null });
    return false;
  };
  h.open = (id, at) => {
    h.lock(id);
    fs.utimesSync(path.join(h.dir, 'thread-writer-locks', `${id}.lock`), at / 1000, at / 1000);
    h.now += 5000; // (the folders are looked through again for its file)
  };
  assert.equal(h.look(NOW, [7]), false);
  return h;
}

test("a turn that ended before its thread was opened has not ended since a request's programs were looked at", async () => {
  // (the thread is opened six tenths into a second, and a turn's end is written in whole seconds)
  const OPENED = NOW - 4400;
  for (const [ended, here] of [
    [OPENED - 10 * 60000, false], // ten minutes before the thread was opened
    [OPENED - 2000, false], // two seconds before
    [OPENED + 2000, true], // after it was opened, and before it was found
    [OPENED - 300, true], // in the second it was opened in: before or after, nothing says
  ]) {
    const h = await asking();
    // The user says yes, and clicks another thread of the app's: its history
    // is read, and the end of its last turn with it.
    h.write(B, meta(B, {}, ended - 60000) + started(ended - 30000, 'x1') + complete(ended, 'x1'));
    h.open(B, OPENED);
    await h.w.sync();
    assert.equal(h.w.thread(B).f.over, 'x1');
    assert.equal(h.alone(), !here, `ended ${ended - OPENED} ms from the opening`);
    // An old end leaves the request to be told by the command that was
    // allowed (13). One since the opening may have left a program of its own,
    // and the command is then among what is there at the next look.
    assert.equal(h.look(NOW + 700, [7, 13]), false);
    assert.equal(h.look(NOW + 1400, [7, 13]), false);
    assert.equal(h.look(NOW + 2300, [7, 13]), !here, `ended ${ended - OPENED} ms from the opening`);
  }
});

test('nor has one whose thread is read over again, or is a session only once it does something', async () => {
  const OPENED = NOW - 4400;
  const DAY = 86400000;
  // A thread that last did anything a month ago is opened: no session yet,
  // but its history is read. Then it writes something that is no turn.
  const h = await asking();
  h.write(B, meta(B, {}, NOW - 30 * DAY) + started(NOW - 30 * DAY, 'x1') + complete(NOW - 30 * DAY + 5000, 'x1'));
  h.open(B, OPENED);
  await h.w.sync();
  assert.equal(h.w.thread(B), null);
  h.write(B, line(NOW, 'event_msg', { type: 'token_count', rate_limits: { primary: { used_percent: 10 } } }));
  await h.w.poll();
  assert.deepEqual([h.w.thread(B).f.turn, h.w.thread(B).f.over], [null, 'x1']);
  assert.equal(h.alone(), true);
  // (a turn it then has is one that ended here)
  h.write(B, started(NOW + 1000, 'x2') + complete(NOW + 2000, 'x2'));
  await h.w.poll();
  assert.equal(h.alone(), false);

  // A thread followed since it was opened is put back to an earlier point
  // hours after it last did anything: its file is read over, and the end of
  // the turn it is put back to is an old one still.
  const g = await asking();
  const first = meta(B, {}, NOW - 50 * 60000) + started(NOW - 40 * 60000, 'x1') + complete(NOW - 30 * 60000, 'x1');
  g.write(B, first + started(NOW - 20 * 60000, 'x2') + complete(NOW - 10 * 60000, 'x2'));
  g.open(B, OPENED);
  await g.w.sync();
  assert.equal(g.w.thread(B).f.over, 'x2');
  g.now += 7 * 60 * 60000;
  assert.equal(g.look(g.now, [7]), false);
  fs.writeFileSync(g.file(B), first);
  await g.w.poll();
  assert.equal(g.w.thread(B).f.over, 'x1');
  assert.equal(g.alone(), true);

  // (An end with no time to go by is not known to be an old one, and counts;
  // and so does any where nothing says when the thread was opened.)
  const undated = `${JSON.stringify({ timestamp: '', type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'x1', reason: 'interrupted' } })}\n`;
  for (const [text, opened] of [
    [meta(B, {}, NOW - 60000) + started(NOW - 50000, 'x1') + undated, OPENED],
    [meta(B, {}, NOW - 50 * 60000) + started(NOW - 40 * 60000, 'x1') + complete(NOW - 30 * 60000, 'x1'), 0],
  ]) {
    const k = await asking();
    k.write(B, text);
    k.open(B, opened);
    await k.w.sync();
    assert.deepEqual([k.w.thread(B).f.over, k.w.thread(B).f.openedAt], ['x1', opened]);
    assert.equal(k.alone(), false);
  }
});

test('a real lock is told from a file that merely exists', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-lock-'));
  const file = path.join(dir, 'x.lock');
  fs.writeFileSync(file, '');
  assert.equal(watch.isHeld(file), false);
  assert.equal(watch.isHeld(path.join(dir, 'missing.lock')), false);
});

test('a look at the files in the middle of a first reading waits for it, and reads nothing twice', async () => {
  const h = home();
  let text = meta(A);
  for (let i = 0; i < 400; i++) text += started(NOW - 400000 + i * 1000, `t${i}`) + called(NOW - 400000 + i * 1000 + 100, `c${i}`, 'x'.repeat(400)) + complete(NOW - 400000 + i * 1000 + 500, `t${i}`);
  h.write(A, text + started(NOW - 1000, 'last'));
  h.lock(A);
  const looking = h.w.sync();
  const polling = (async () => {
    for (let i = 0; i < 40; i++) await h.w.poll();
  })();
  await Promise.all([looking, polling]);
  const seen = h.take();
  // all of it history, none of it news, and each record told once
  assert.ok(seen.length > 0);
  assert.deepEqual(seen.filter((e) => e[0] === 'took' && e[3] === false), []);
  assert.equal(seen.filter((e) => e[0] === 'found').length, 1);
  assert.equal(seen.filter((e) => e[0] === 'took' && e[2] === 'start').length <= 401, true);
  assert.equal(h.w.thread(A).f.turn, 'last');
  // and what is written after it is news, once
  h.write(A, complete(NOW, 'last'));
  await h.w.poll();
  assert.deepEqual(h.take(), [['took', A, 'end', false, 'Stop']]);
});

test('a thread that goes on in a later file is followed there: when it is opened again, and when a hook says so', async () => {
  const h = home();
  const later = path.join(path.dirname(h.file(A)), `rollout-2026-12-30T11-00-00-${A}.jsonl`);
  h.write(A, meta(A) + started(NOW - 5000, 'old'));
  h.lock(A);
  await h.w.sync();
  assert.equal(h.w.thread(A).f.turn, 'old');
  // closed, and opened again after it was put back to an earlier point
  h.lock(A, false);
  await h.w.sync();
  fs.writeFileSync(later, meta(A) + started(NOW, 'new'));
  h.now += 5000;
  h.lock(A);
  await h.w.sync();
  assert.equal(h.w.thread(A).file, later);
  assert.equal(h.w.thread(A).f.turn, 'new');

  // while it is open: nothing says so but the hook, which names the file
  const g = home();
  const next = path.join(path.dirname(g.file(B)), `rollout-2026-12-30T11-00-00-${B}.jsonl`);
  g.write(B, meta(B) + started(NOW - 5000, 'old'));
  g.lock(B);
  await g.w.sync();
  fs.writeFileSync(next, meta(B) + started(NOW, 'new') + called(NOW, 'c1', 'npm test'));
  g.w.know(B, next);
  await g.w.poll();
  assert.equal(g.w.thread(B).file, next);
  assert.equal(g.w.thread(B).f.turn, 'new');
  // and from there on it is read as it grows
  g.take();
  fs.appendFileSync(next, complete(NOW + 1000, 'new'));
  await g.w.poll();
  assert.deepEqual(g.take(), [['took', B, 'end', false, 'Stop']]);
});

test('a thread that goes on in a later file while it is open is found there, with nothing to say so', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW - 60000, 'old'));
  h.lock(A);
  await h.w.sync();
  h.take();
  // the last of the old file, not read yet, and then the new one, in the next day's folder
  h.write(A, complete(NOW - 1000, 'old'));
  h.write(A, meta(A) + started(NOW, 'new'), '31');
  h.now += 25000;
  await h.w.sync();
  assert.equal(h.w.thread(A).file, h.file(A, '31'));
  assert.equal(h.w.thread(A).f.turn, 'new');
  assert.deepEqual(h.take(), [
    ['took', A, 'end', false, 'Stop'],
    ['took', A, 'start', true, 'UserPromptSubmit'],
    ['found', A],
  ]);
  h.write(A, complete(NOW + 1000, 'new'), '31');
  await h.w.poll();
  assert.deepEqual(h.take(), [['took', A, 'end', false, 'Stop']]);

  // one that has only been made, with nothing in it yet, is left until it says whose it is
  const g = home();
  g.write(A, meta(A) + started(NOW, 'old'));
  g.lock(A);
  await g.w.sync();
  g.write(A, '', '31');
  await g.w.sync();
  assert.equal(g.w.thread(A).file, g.file(A));
  assert.equal(g.w.thread(A).f.turn, 'old');
  g.write(A, meta(A) + started(NOW, 'new'), '31');
  await g.w.sync();
  assert.equal(g.w.thread(A).f.turn, 'new');
});

test('one thread is found and read by itself, whatever the reading of the others is held up by', async () => {
  const h = home();
  for (const id of [A, B]) {
    h.write(id, meta(id) + started(NOW));
    h.lock(id);
  }
  await h.w.sync();
  h.take();
  h.write(A, called(NOW + 1000, 'c1', 'npm publish'));
  // B's file is not to be had for as long as this test likes
  const stat = fs.promises.stat;
  let letIn;
  const shut = new Promise((resolve) => (letIn = resolve));
  fs.promises.stat = async (file, ...rest) => {
    if (file === h.file(B)) await shut;
    return stat(file, ...rest);
  };
  try {
    const all = h.w.poll();
    const t = await h.w.find(A);
    assert.equal(t.thread, A);
    assert.deepEqual([...t.f.calls.keys()], ['c1']);
    // and so is one not come to yet, while a look at the locks waits for the other
    h.w.clear();
    const looking = h.w.sync();
    assert.equal((await h.w.find(A)).f.turn, 't1');
    letIn();
    await Promise.all([all, looking]);
  } finally {
    letIn();
    fs.promises.stat = stat;
  }
  // come to by both at once, it is still told of once
  assert.equal(h.take().filter((e) => e[0] === 'found' && e[1] === A).length, 1);
  assert.equal(h.w.threads().length, 2);
  // one that is not open is not found
  assert.equal(await h.w.find(C), null);
  h.lock(A, false);
  h.w.clear();
  assert.equal(await h.w.find(A), null);
});

test('a thread closed and opened again at once is followed in the file it then has', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW - 5000, 'old'));
  h.lock(A);
  await h.w.sync();
  h.lock(A, false);
  await h.w.sync();
  h.write(A, meta(A) + started(NOW, 'new'), '31');
  h.now += 900;
  h.lock(A);
  await h.w.sync();
  assert.equal(h.w.thread(A).file, h.file(A, '31'));
});

test('only the newest folders are gone through for a later file', async () => {
  const h = home();
  const put = (day, id) => {
    const dir = path.join(h.dir, 'sessions', ...day.split('-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `rollout-${day}T10-00-00-${id}.jsonl`), '');
  };
  put('2026-12-29', A);
  put('2026-12-31', B);
  put('2027-01-01', C);
  const root = path.join(h.dir, 'sessions');
  assert.deepEqual([...(await watch.indexOf(root)).keys()].sort(), [A, B, C].sort());
  // (over midnight and over the new year, the day before is still among them)
  const newest = await watch.indexOf(root, 1);
  assert.deepEqual([...newest.keys()], [C]);
  put('2026-12-30', D);
  assert.deepEqual([...(await watch.indexOf(root, 2)).keys()].sort(), [B, C, D].sort());
});

test('a look at the locks that fails says nothing of who has ended', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW));
  h.lock(A);
  await h.w.sync();
  h.take();
  const readdir = fs.promises.readdir;
  const locks = path.join(h.dir, 'thread-writer-locks');
  const failing = async (code) => {
    fs.promises.readdir = async (dir, ...rest) => {
      if (dir === locks) throw Object.assign(new Error('no'), { code });
      return readdir(dir, ...rest);
    };
    try {
      await h.w.sync();
    } finally {
      fs.promises.readdir = readdir;
    }
  };
  await failing('EBUSY');
  assert.deepEqual(h.take(), []);
  assert.equal(h.w.thread(A).f.turn, 't1');
  // and the next one that succeeds does
  h.lock(A, false);
  await h.w.sync();
  assert.deepEqual(h.take(), [['gone', A]]);
  // a folder that is not there is a Codex with nothing open
  h.lock(A);
  await h.w.sync();
  h.take();
  await failing('ENOENT');
  assert.deepEqual(h.take(), [['gone', A]]);
});

test('a held lock with no file to follow is looked for again, less and less often', async () => {
  const h = home();
  h.lock(A);
  await h.w.sync();
  assert.equal(h.w.thread(A), null);
  // its file is written a moment later: not looked for at once, and found when it is due
  h.write(A, meta(A) + started(NOW));
  h.now += 500;
  await h.w.sync();
  assert.equal(h.w.thread(A), null);
  h.now += 2000;
  await h.w.sync();
  assert.equal(h.w.thread(A).f.turn, 't1');

  // looked for and not found a second time, it is left for twice as long
  const g = home();
  g.lock(B);
  await g.w.sync();
  g.now += 2500;
  await g.w.sync();
  g.write(B, meta(B) + started(NOW));
  g.now += 2500;
  await g.w.sync();
  assert.equal(g.w.thread(B), null);
  g.now += 1600;
  await g.w.sync();
  assert.equal(g.w.thread(B).f.turn, 't1');
  // unless a hook has said where its file is, which is gone by at once
  const k = home();
  k.lock(C);
  await k.w.sync();
  k.write(C, meta(C) + started(NOW));
  k.w.know(C, k.file(C));
  await k.w.sync();
  assert.equal(k.w.thread(C).f.turn, 't1');
});

test('told to let go of everything in the middle of a look, it tells nothing more of what it was reading', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW - 1000) + called(NOW - 500, 'c1', 'npm test'));
  h.lock(A);
  const looking = h.w.sync();
  h.w.clear();
  await looking;
  assert.deepEqual(h.take().filter((e) => e[0] !== 'looked'), []);
  assert.equal(h.w.thread(A), null);
});

test('a thread being followed is followed again after a reset, however long it has been quiet', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW - 60000) + complete(NOW - 50000));
  h.touch(A, NOW - 50000);
  h.lock(A);
  await h.w.sync();
  assert.ok(h.w.thread(A));
  h.take();
  h.now = NOW + 7 * 60 * 60 * 1000;
  h.w.clear();
  await h.w.sync();
  assert.ok(h.w.thread(A));
  assert.deepEqual(h.take().at(-1), ['found', A]);
  // one closed meanwhile is a thread like any other when it is next opened
  h.w.clear();
  h.lock(A, false);
  await h.w.sync();
  h.lock(A);
  await h.w.sync();
  assert.equal(h.w.thread(A), null);
});

test('a thread that is expected is followed however long it has been quiet', async () => {
  const h = home();
  const long = NOW - 30 * 86400000;
  for (const id of [A, B]) {
    h.write(id, meta(id, {}, long) + started(long) + called(long + 1000, 'c1', 'npm publish'));
    h.lock(id);
  }
  // (as one is that was asking for leave when the widget was last shut)
  h.w.expect([A.toUpperCase(), 7]);
  await h.w.sync();
  assert.deepEqual(h.take().filter((e) => e[0] === 'found'), [['found', A]]);
  assert.equal(h.w.thread(A).f.turn, 't1');
  assert.equal(h.w.thread(B), null);
  // and only the once: closed, and opened again, it is a thread like any other
  h.lock(A, false);
  await h.w.sync();
  h.lock(A);
  await h.w.sync();
  assert.equal(h.w.thread(A), null);
});

test('a file a hook pointed at that is not there is not looked for in place of the one that is', async () => {
  // The hook of a thread that was closed before it could be followed. Its file
  // is put away since, and the thread is taken up again in a later one.
  const h = home();
  h.write(A, meta(A) + started(NOW, 'old'));
  h.w.know(A, h.file(A));
  h.lock(A, false);
  await h.w.sync();
  assert.equal(h.w.thread(A), null);
  fs.unlinkSync(h.file(A));
  h.write(A, meta(A) + started(NOW, 'new'), '31');
  h.lock(A);
  h.now += 5000;
  await h.w.sync();
  assert.equal(h.w.thread(A).file, h.file(A, '31'));
  assert.equal(h.w.thread(A).f.turn, 'new');

  // And one whose thread is open all the while: the file it named has gone,
  // and the thread is found by the folders, as any other is.
  const g = home();
  g.lock(B);
  g.w.know(B, g.file(B));
  await g.w.sync();
  assert.equal(g.w.thread(B), null);
  g.write(B, meta(B) + started(NOW, 'new'), '31');
  g.now += 2500;
  await g.w.sync();
  assert.equal(g.w.thread(B).file, g.file(B, '31'));
});

test('a thread found while a look at the locks is under way is not let go of by that look', async () => {
  const h = home();
  h.write(A, meta(A) + started(NOW));
  h.lock(A);
  // The look lists the locks, and is then held up reading A's file.
  const { stat, readdir } = fs.promises;
  const locks = path.join(h.dir, 'thread-writer-locks');
  let letIn;
  let listed;
  const shut = new Promise((resolve) => (letIn = resolve));
  const listing = new Promise((resolve) => (listed = resolve));
  fs.promises.stat = async (file, ...rest) => {
    if (file === h.file(A)) await shut;
    return stat(file, ...rest);
  };
  fs.promises.readdir = async (dir, ...rest) => {
    const list = await readdir(dir, ...rest);
    if (dir === locks) listed();
    return list;
  };
  try {
    const looking = h.w.sync();
    await listing;
    // B is opened meanwhile, and asks for permission: its hook has it found
    h.write(B, meta(B) + started(NOW) + called(NOW, 'c1', 'npm publish'));
    h.lock(B);
    h.w.know(B, h.file(B));
    assert.equal((await h.w.find(B)).thread, B);
    letIn();
    await looking;
  } finally {
    letIn();
    Object.assign(fs.promises, { stat, readdir });
  }
  // the look did not see B's lock, and that is no sign that it has been let go of
  assert.deepEqual(h.take().filter((e) => e[0] === 'gone'), []);
  assert.equal(h.w.thread(B).f.turn, 't1');
  assert.equal(h.w.threads().length, 2);
  // and once it has been, the next look says so
  h.lock(B, false);
  await h.w.sync();
  assert.deepEqual(h.take().filter((e) => e[0] === 'gone'), [['gone', B]]);
});

test('the watch on the locks is let go of when their folder has gone, and set again once it is back', async () => {
  const h = home();
  const locks = path.join(h.dir, 'thread-writer-locks');
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // (a watch of the test's own: what it is told, and whether it is closed)
  const watch = fs.watch;
  const made = [];
  fs.watch = (dir, opts, listener) => {
    const w = { dir, listener, closed: false, on() {}, close() { w.closed = true; } };
    made.push(w);
    return w;
  };
  try {
    await h.w.start();
    assert.deepEqual(made.map((w) => [w.dir, w.closed]), [[locks, false]]);
    // a lock made or removed is a change in the folder, and the watch holds
    made[0].listener('rename', `${A}.lock`);
    assert.equal(made[0].closed, false);
    // The folder itself deleted: Windows gives no error for that, only this
    // same event without end for as long as the watch is held.
    fs.rmSync(locks, { recursive: true });
    made[0].listener('rename', 'thread-writer-locks');
    assert.equal(made[0].closed, true);
    // it is not watched while it is away, and is again at the first look after it is back
    await wait(450);
    assert.equal(made.length, 1);
    fs.mkdirSync(locks);
    h.w.soon();
    await wait(450);
    assert.deepEqual(made.map((w) => w.closed), [true, false]);
  } finally {
    h.w.stop();
    fs.watch = watch;
  }
});
