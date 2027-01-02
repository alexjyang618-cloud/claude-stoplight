const test = require('node:test');
const assert = require('node:assert/strict');
const registry = require('../lib/registry');
const sessions = require('../lib/sessions');

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.UTC(2026, 10, 24, 9, 0, 0);

// a record as main.js's readSessionRegistry builds it
const record = (extra) =>
  Object.assign(
    { id: 'b00822a4-0000-4000-8000-000000000000', pid: 29424, cwd: 'C:\\work', startedAt: T0 - 10 * MIN, pstart: T0 - 10 * MIN - 400, status: null, statusAt: null, waitingFor: null, name: null, nameSource: null },
    extra
  );

// a session as a hook event leaves it
const heard = (main, at) => Object.assign(sessions.blank(at), { main, state: main, turnStart: main === 'working' ? at : null });
const blocked = (at, extra) => {
  const s = heard('working', at - MIN);
  Object.assign(s, { wait: Object.assign({ kind: 'permission', tool: 'Bash', subject: 'npm publish', since: at }, extra), lastEvent: at });
  sessions.settle(s, at);
  return s;
};
// one found through the registry, as main.js makes it
const found = (rec, now) => Object.assign(sessions.blank(now), registry.discover(rec, now));
const state = (s) => [s.state, s.since];

// one of Claude Code's files, as it is read
const FILETIME = String((BigInt(T0) + 11644473600000n) * 10000n); // T0, as Windows counts
const file = (extra) => Object.assign({ pid: 29424, sessionId: 'b00822a4-0000-4000-8000-000000000000', cwd: 'C:\\work', startedAt: T0, procStart: FILETIME }, extra);

test("one of Claude Code's files is made into a record, and what is missing from it is null", () => {
  assert.deepEqual(registry.record(file(), 'win32'), {
    id: 'b00822a4-0000-4000-8000-000000000000',
    pid: 29424,
    cwd: 'C:\\work',
    startedAt: T0,
    pstart: T0,
    status: null,
    statusAt: null,
    entrypoint: null,
    waitingFor: null,
    name: null,
    nameSource: null,
  });
  const full = registry.record(file({ status: 'waiting', statusUpdatedAt: T0 + SEC, waitingFor: 'approve Bash', entrypoint: 'cli', name: '  api-e7 ', nameSource: 'derived' }), 'win32');
  assert.deepEqual([full.status, full.statusAt, full.waitingFor, full.entrypoint, full.name, full.nameSource], ['waiting', T0 + SEC, 'approve Bash', 'cli', 'api-e7', 'derived']);
  // what is of the wrong kind is as good as not there
  const odd = registry.record(file({ cwd: '', startedAt: '9', status: 7, statusUpdatedAt: 'now', entrypoint: {}, waitingFor: [], name: '   ', nameSource: 3 }), 'win32');
  assert.deepEqual([odd.cwd, odd.startedAt, odd.status, odd.statusAt, odd.entrypoint, odd.waitingFor, odd.name, odd.nameSource], [null, null, null, null, null, null, null, null]);
});

test('a file that names no session, or no process, is no record', () => {
  for (const j of [null, undefined, 7, 'text', [], {}, file({ sessionId: 42 }), file({ sessionId: undefined }), file({ pid: '29424' }), file({ pid: 1.5 }), file({ pid: 0 }), file({ pid: -4 })]) {
    assert.equal(registry.record(j, 'win32'), null, JSON.stringify(j));
  }
});

test('when its process began is read only where Windows wrote it, and only when it is a time', () => {
  assert.equal(registry.filetimeToMs(FILETIME), T0);
  assert.equal(registry.filetimeToMs(BigInt(FILETIME)), T0);
  for (const v of [undefined, null, '', 'soon', '0', '-5', '1.5', {}]) assert.equal(registry.filetimeToMs(v), null, String(v));
  // (another clock elsewhere)
  for (const platform of ['darwin', 'linux']) assert.equal(registry.record(file(), platform).pstart, null);
  assert.equal(registry.record(file({ procStart: 'soon' }), 'win32').pstart, null);
});

test('of two records of one session the one started last is the session\'s, and each process has its own', () => {
  const rec = (extra) => registry.record(file(extra), 'win32');
  const old = rec({ pid: 100, startedAt: T0 - MIN });
  const now = rec({ pid: 200, startedAt: T0 });
  const other = rec({ pid: 300, sessionId: 'c1' });
  // a process that ended without tidying up left the older one behind, whichever is read first
  for (const list of [[old, now, other], [now, old, other]]) {
    const reg = registry.index(list);
    assert.deepEqual([reg.byId.get(old.id), reg.byId.get('c1'), reg.byId.size], [now, other, 2]);
    assert.deepEqual([reg.byPid.get(100), reg.byPid.get(200), reg.byPid.get(300), reg.byPid.size], [old, now, other, 3]);
  }
  // started at the same moment, or at none that is known: the one read last
  const twin = rec({ pid: 201, startedAt: T0 });
  assert.equal(registry.index([now, twin]).byId.get(now.id), twin);
  assert.equal(registry.index([twin, now]).byId.get(now.id), now);
  const undated = rec({ pid: 202, startedAt: null });
  assert.equal(registry.index([undated, rec({ pid: 203, startedAt: undefined })]).byId.get(now.id).pid, 203);
  assert.equal(registry.index([now, undated]).byId.get(now.id), now);
  // one process id in two files (it cannot be, but a file can say anything): the one read last
  const again = rec({ pid: 100, sessionId: 'c2' });
  assert.equal(registry.index([old, again]).byPid.get(100), again);
  assert.deepEqual([registry.index([]).byId.size, registry.index([]).byPid.size], [0, 0]);
});

test('a process begun before the clock was put forward is not taken for one from before the computer started', () => {
  const HOUR = 60 * MIN;
  // up for two hours, with a session begun ten minutes ago
  const boot = registry.bootedAt(T0, 2 * HOUR, null);
  const pstart = T0 - 10 * MIN;
  assert.deepEqual([boot, registry.beforeBoot(pstart, boot)], [T0 - 2 * HOUR, false]);
  // the next sync, twenty seconds on: as it was
  assert.equal(registry.bootedAt(T0 + 20 * SEC, 2 * HOUR + 20 * SEC, boot), boot);
  // the clock is put forward three hours: the session began when it began
  const later = registry.bootedAt(T0 + 3 * HOUR + 40 * SEC, 2 * HOUR + 40 * SEC, boot);
  assert.deepEqual([later, registry.beforeBoot(pstart, later)], [boot, false]);
  // put back, the start is as early as that makes it, and nothing running began before it
  const back = registry.bootedAt(T0 - HOUR + MIN, 2 * HOUR + MIN, later);
  assert.deepEqual([back, registry.beforeBoot(pstart, back)], [T0 - 3 * HOUR, false]);
  // a process id kept from before a restart is still told by when it began
  assert.equal(registry.beforeBoot(T0 - 5 * HOUR, boot), true);
  assert.equal(registry.beforeBoot(boot - 2 * SEC, boot), false); // (the two clocks are not read at one instant)
  assert.equal(registry.beforeBoot(null, boot), false);
});

test('a list of the programs running says nothing of a process begun after it was made', () => {
  const HOUR = 60 * MIN;
  // Listed hours ago (only Codex has been in use since), when the process id
  // a Claude session has just been started under was another program's.
  const listedAt = T0 - 5 * HOUR;
  assert.equal(registry.onList(T0 - 2 * SEC, listedAt, T0), false);
  // one that was running when the list was made is what the list says it is
  assert.equal(registry.onList(T0 - 6 * HOUR, listedAt, T0), true);
  // and so is every one, once the list has been made again
  assert.equal(registry.onList(T0 - 2 * SEC, T0, T0 + SEC), true);
  // (begun in the instant the list was being made, it may not be on it)
  assert.equal(registry.onList(T0, T0, T0 + SEC), false);
  // Where it is not known when the process began, the list is gone by, as it
  // always was; and so where it began later than the clock, which has been put
  // back since: no list would be gone by until the clock had caught up.
  assert.equal(registry.onList(null, listedAt, T0), true);
  assert.equal(registry.onList(T0 + HOUR, listedAt, T0), true);
});

test('a record with no status is discovered as ready, with no turn running', () => {
  const s = found(record(), T0);
  assert.deepEqual([...state(s), s.turnStart, s.lastEvent], ['ready', T0 - 10 * MIN, null, T0]); // since it started
});

test('an idle record is discovered as ready, since it went idle', () => {
  assert.deepEqual(state(found(record({ status: 'idle', statusAt: T0 - 3 * MIN }), T0)), ['ready', T0 - 3 * MIN]);
});

test('only a status that says so is discovered as working', () => {
  for (const status of ['busy', 'something-new']) {
    const s = found(record({ status, statusAt: T0 - 20 * SEC }), T0);
    assert.deepEqual([status, ...state(s), s.turnStart], [status, 'working', T0 - 20 * SEC, T0 - 20 * SEC]);
  }
  // a status with no time of its own counts from when the session started
  assert.deepEqual(state(found(record({ status: 'busy' }), T0)), ['working', T0 - 10 * MIN]);
});

test('a background command left running is not work: the session is ready', () => {
  const shell = (at) => record({ status: 'shell', statusAt: at });
  assert.equal(registry.stateOf(shell(T0)), 'ready');
  // the widget has just started
  assert.deepEqual(state(found(shell(T0 - 20 * MIN), T0)), ['ready', T0 - 20 * MIN]);
  // the status comes a while after the Stop, held up by another hook
  assert.equal(registry.drift(heard('ready', T0), shell(T0 + 3 * SEC), T0 + 4 * SEC), null);
  // cut short with Esc, with the command still running
  const s = heard('working', T0);
  sessions.correct(s, registry.drift(s, shell(T0 + 30 * SEC), T0 + 31 * SEC), T0 + 31 * SEC);
  assert.deepEqual(state(s), ['ready', T0 + 30 * SEC]);
  // and at a permission prompt
  const b = blocked(T0);
  const fix = registry.dialog(b, shell(T0 + 5 * SEC));
  assert.deepEqual(fix, { answered: true, main: 'ready', since: T0 + 5 * SEC });
  sessions.correct(b, fix, T0 + 6 * SEC);
  assert.deepEqual(state(b), ['ready', T0 + 5 * SEC]);
});

test('a record with no status is left alone until it is a few seconds old', () => {
  const started = (ago) => record({ startedAt: T0 - ago, pstart: T0 - ago - 400 });
  assert.deepEqual(registry.discover(started(0), T0), { hold: registry.SETTLE_MS });
  assert.deepEqual(registry.discover(started(1200), T0), { hold: registry.SETTLE_MS - 1200 });
  assert.equal(registry.discover(started(registry.SETTLE_MS), T0).state, 'ready');
  // the helpers seen in the log were gone within about 2 s
  assert.ok(registry.SETTLE_MS > 2 * SEC);
  // one that has a status is never held back
  assert.equal(registry.discover(record({ startedAt: T0 - 200, pstart: T0 - 600, status: 'busy', statusAt: T0 - 100 }), T0).state, 'working');
});

test("with no start time in the record, its age is the process's; with neither, it is not held back", () => {
  assert.deepEqual(registry.discover(record({ startedAt: null, pstart: T0 - 500 }), T0), { hold: registry.SETTLE_MS - 500 });
  assert.deepEqual(state(found(record({ startedAt: null, pstart: null }), T0)), ['ready', T0]);
  // nor is one whose clock reading is ahead of ours: it would never come of age
  assert.equal(registry.discover(record({ startedAt: T0 + 5 * MIN, pstart: null }), T0).state, 'ready');
});

test('a session known only from the registry follows it as it stands', () => {
  const rec = record({ startedAt: T0 - registry.SETTLE_MS, pstart: null });
  const s = found(rec, T0);
  assert.equal(registry.drift(s, rec, T0), null); // nothing to go by yet
  // its first status, well inside the margin a session heard from by hook would need
  const busy = record({ status: 'busy', statusAt: T0 + 300 });
  sessions.correct(s, registry.drift(s, busy, T0 + 400), T0 + 400);
  assert.deepEqual(state(s), ['working', T0 + 300]);
  assert.equal(registry.drift(s, busy, T0 + 500), null);
  const idle = record({ status: 'idle', statusAt: T0 + 900 });
  sessions.correct(s, registry.drift(s, idle, T0 + 950), T0 + 950);
  assert.deepEqual(state(s), ['ready', T0 + 900]);
});

test('once a session has posted a hook, a prompt it missed is told by a clearly newer status', () => {
  const s = heard('ready', T0);
  const busyAt = (statusAt) => registry.drift(s, record({ status: 'busy', statusAt }), T0 + MIN);
  assert.equal(busyAt(T0 - 50), null); // the status the hook came with
  assert.equal(busyAt(T0 + registry.HOOK_MARGIN_MS), null);
  assert.deepEqual(busyAt(T0 + registry.HOOK_MARGIN_MS + 1), { main: 'working', since: T0 + registry.HOOK_MARGIN_MS + 1 });
});

test('a turn cut short with Esc posts no Stop: the registry says so, and it is not marked finished', () => {
  const s = heard('working', T0);
  const idle = record({ status: 'idle', statusAt: T0 + 2 * MIN });
  sessions.correct(s, registry.drift(s, idle, T0 + 2 * MIN + 400), T0 + 2 * MIN + 400);
  assert.deepEqual([...state(s), s.turnStart, s.unreadAt], ['ready', T0 + 2 * MIN, null, null]);
});

test('Esc ends the subagents a turn was waiting for, and leaves those in the background', () => {
  const s = heard('working', T0);
  for (const [id, background] of [['fore', false], ['back', true]]) s.agents.set(id, { id, type: 'Explore', since: T0, heard: T0, wait: null, background });
  const idle = record({ status: 'idle', statusAt: T0 + MIN });
  sessions.correct(s, registry.drift(s, idle, T0 + MIN), T0 + MIN);
  assert.deepEqual([[...s.agents.keys()], s.state], [['back'], 'working']);
});

test('an Esc within a moment of the last hook is caught too, once the status has stood', () => {
  const s = heard('working', T0);
  const idle = record({ status: 'idle', statusAt: T0 + 300 });
  assert.equal(registry.drift(s, idle, T0 + 700), null); // the hook may yet be followed by more
  assert.deepEqual(registry.drift(s, idle, T0 + registry.IDLE_STANDS_MS + 1), { main: 'ready', since: T0 + 300 });
  // an idle from before the prompt is only a status not yet rewritten
  assert.equal(registry.drift(s, record({ status: 'idle', statusAt: T0 - 5 * SEC }), T0 + MIN), null);
});

test('a status that agrees with the session, or is missing, changes nothing', () => {
  const later = T0 + 5 * MIN;
  const now = later + SEC;
  assert.equal(registry.drift(heard('working', T0), record({ status: 'busy', statusAt: later }), now), null);
  assert.equal(registry.drift(heard('ready', T0), record({ status: 'idle', statusAt: later }), now), null);
  assert.equal(registry.drift(heard('ready', T0), record(), now), null);
  assert.equal(registry.drift(heard('working', T0), record(), now), null);
  // a status without its time cannot be placed against the last hook event
  assert.equal(registry.drift(heard('ready', T0), record({ status: 'busy' }), now), null);
  // a session waiting on the user is not this function's to move
  assert.equal(registry.drift(blocked(T0), record({ status: 'idle', statusAt: later }), now), null);
});

test('while subagents run, neither word of the registry turns the session green or starts its clock again', () => {
  const s = heard('ready', T0);
  s.agents.set('a1', { id: 'a1', type: 'Explore', since: T0, heard: T0, wait: null, background: true });
  s.turnStart = T0 - MIN;
  sessions.settle(s, T0);
  const was = state(s);
  assert.equal(was[0], 'working');
  for (const status of ['idle', 'busy']) {
    const fix = registry.drift(s, record({ status, statusAt: T0 + MIN }), T0 + MIN);
    if (fix) sessions.correct(s, fix, T0 + MIN);
    assert.deepEqual([status, ...state(s)], [status, ...was]);
  }
});

// ---- waiting: a dialog only the user can answer, or a menu of their own

const waitingFor = (what, statusAt) => record({ status: 'waiting', statusAt, waitingFor: what });
const MENU = 'dialog open';

test('what a status says: working, ready, waiting on the user, or nothing', () => {
  const says = (extra) => registry.stateOf(record(extra));
  assert.equal(says({}), null);
  assert.equal(says({ status: 'idle' }), 'ready');
  assert.equal(says({ status: 'busy' }), 'working');
  assert.equal(says({ status: 'something-new' }), 'working');
  assert.equal(says({ status: 'waiting', waitingFor: 'permission prompt' }), 'permission');
  assert.equal(says({ status: 'waiting' }), 'permission'); // not said for what: still a wait
  // a menu the user opened is neither work nor a wait on them
  assert.equal(says({ status: 'waiting', waitingFor: MENU }), null);
});

test('a wait is for permission or for an answer, by what the record says it is for', () => {
  for (const what of ['permission prompt', 'sandbox request', 'worker request']) {
    assert.equal(registry.waitKind(record({ waitingFor: what })), 'permission', what);
  }
  for (const what of ['input needed', 'an answer', null]) {
    assert.equal(registry.waitKind(record({ waitingFor: what })), 'question', String(what));
  }
});

test('a record already waiting on the user is red at once, since the wait began', () => {
  const began = T0 - 10 * MIN; // long before the widget looked
  const s = found(waitingFor('permission prompt', began), T0);
  assert.deepEqual([...state(s), s.wait.kind, s.registryOnly], ['permission', began, 'permission', true]);
  assert.equal(found(waitingFor('input needed', T0 - 5 * SEC), T0).wait.kind, 'question');
});

test('it is followed until the dialog is answered, and on to the end of the turn', () => {
  const rec = waitingFor('permission prompt', T0 - 2 * MIN);
  const s = found(rec, T0);
  assert.equal(registry.dialog(s, rec), null);
  assert.equal(registry.drift(s, rec, T0), null);
  const busy = record({ status: 'busy', statusAt: T0 + 4 * SEC });
  sessions.correct(s, registry.dialog(s, busy), T0 + 5 * SEC);
  assert.equal(s.state, 'working');
  assert.equal(registry.dialog(s, busy), null);
  const idle = record({ status: 'idle', statusAt: T0 + 9 * SEC });
  assert.equal(registry.dialog(s, idle), null);
  sessions.correct(s, registry.drift(s, idle, T0 + 10 * SEC), T0 + 10 * SEC);
  assert.deepEqual(state(s), ['ready', T0 + 9 * SEC]);
});

test('a menu opened in an idle session, or during a turn, moves nothing', () => {
  const s = heard('ready', T0);
  const open = waitingFor(MENU, T0 + 5 * MIN);
  const now = T0 + 6 * MIN;
  assert.equal(registry.dialog(s, open), null);
  assert.equal(registry.drift(s, open, now), null);
  // closed again: idle, as the session already is, so no turn has ended
  assert.equal(registry.drift(s, record({ status: 'idle', statusAt: now }), now), null);
  const busy = heard('working', T0);
  assert.equal(registry.dialog(busy, open), null);
  assert.equal(registry.drift(busy, open, now), null);
  assert.equal(found(record({ startedAt: T0 - 500, status: 'waiting', statusAt: T0 - 100, waitingFor: MENU }), T0).state, 'ready');
});

test('a dialog that opens after the last hook event turns the session red', () => {
  const s = heard('working', T0);
  const fix = registry.dialog(s, waitingFor('input needed', T0 + 3 * SEC));
  sessions.correct(s, fix, T0 + 4 * SEC);
  assert.deepEqual([...state(s), s.wait.kind], ['permission', T0 + 3 * SEC, 'question']);
  // one the hooks have already accounted for, or with no time of its own, does not
  const t = heard('working', T0);
  assert.equal(registry.dialog(t, waitingFor('input needed', T0)), null);
  assert.equal(registry.dialog(t, record({ status: 'waiting', waitingFor: 'input needed' })), null);
  assert.equal(registry.dialog(t, record({ status: 'busy', statusAt: T0 + MIN })), null);
});

test('a prompt put away with Esc as soon as it came is over too, once the status has stood', () => {
  const s = blocked(T0);
  const idle = record({ status: 'idle', statusAt: T0 + 300 });
  assert.equal(registry.dialog(s, idle, T0 + 700), null); // it may yet be written again
  const now = T0 + 300 + registry.IDLE_STANDS_MS + 1;
  sessions.correct(s, registry.dialog(s, idle, now), now);
  assert.deepEqual([...state(s), s.turnStart, s.unreadAt], ['ready', T0 + 300, null, null]);
  // an idle from before the prompt is only a status not yet rewritten, and a busy one is no cancelling
  assert.equal(registry.dialog(blocked(T0), record({ status: 'idle', statusAt: T0 - 300 }), T0 + MIN), null);
  assert.equal(registry.dialog(blocked(T0), record({ status: 'busy', statusAt: T0 + 300 }), T0 + MIN), null);
  // a subagent in the background asks while the conversation is idle: that it is idle is no answer
  const b = heard('ready', T0 - SEC);
  b.agents.set('a1', { id: 'a1', type: 'Explore', since: T0, heard: T0, background: true, wait: { kind: 'permission', tool: 'Bash', subject: 'x', since: T0 }, later: [] });
  sessions.settle(b, T0);
  assert.equal(registry.dialog(b, idle, T0 + MIN), null);
});

test('a wait answered from the panel is not begun again by a status written before the answer', () => {
  const s = heard('working', T0 - MIN);
  sessions.onEvent(s, 'PermissionRequest', { session_id: 'x', tool_name: 'Bash', tool_input: { command: 'npm publish' } }, T0, 'q1');
  sessions.answered(s, 'q1', T0 + 5 * SEC);
  // the list still has it as it was while the prompt was up
  assert.equal(registry.dialog(s, waitingFor('permission prompt', T0 + 200), T0 + 5300), null);
  assert.equal(s.state, 'working');
  // what is asked after the answer is another
  const fix = registry.dialog(s, waitingFor('input needed', T0 + 6 * SEC), T0 + 7 * SEC);
  sessions.correct(s, fix, T0 + 7 * SEC);
  assert.deepEqual([...state(s), s.wait.kind], ['permission', T0 + 6 * SEC, 'question']);
});

test('a status ends only the waits that began before it was written', () => {
  const ask = (s, at, ask, extra) => sessions.onEvent(s, 'PermissionRequest', Object.assign({ session_id: 'x', tool_name: 'Bash', tool_input: { command: ask } }, extra), at, ask).session;
  const agent = { agent_id: 'a1', agent_type: 'Explore' };
  // a question is answered at 3.9 s, a subagent asks at 4 s, and the list is read after that
  const s = blocked(T0);
  ask(s, T0 + 4 * SEC, 'q2', agent);
  const busy = record({ status: 'busy', statusAt: T0 + 3900 });
  sessions.correct(s, registry.dialog(s, busy), T0 + 4200);
  assert.deepEqual([...state(s), sessions.openAsks(s)], ['permission', T0 + 4 * SEC, ['q2']]);
  assert.equal(registry.dialog(s, busy), null); // and it has nothing more to say
  // the same for one of the session's own, asked for behind the one that was up
  const own = ask(heard('working', T0 - MIN), T0, 'q1');
  ask(own, T0 + 4 * SEC, 'q2');
  sessions.correct(own, registry.dialog(own, busy), T0 + 4200);
  assert.deepEqual([...state(own), sessions.openAsks(own)], ['permission', T0 + 4 * SEC, ['q2']]);
  // one asked for since an idle was written says that the turn is not over,
  // for the session and for a subagent it waits for
  const idle = record({ status: 'idle', statusAt: T0 + 3900 });
  for (const extra of [{}, agent]) {
    const t = ask(heard('working', T0 - MIN), T0, 'q1');
    ask(t, T0 + 4 * SEC, 'q2', extra);
    sessions.correct(t, registry.dialog(t, idle), T0 + 4200);
    assert.deepEqual([...state(t), t.main, sessions.openAsks(t)], ['permission', T0 + 4 * SEC, 'working', ['q2']]);
  }
});

test('a newer status that is not a wait means the dialog was answered, whoever asked', () => {
  // still up; a status from the instant the wait began is not its answer
  assert.equal(registry.dialog(blocked(T0), waitingFor('permission prompt', T0 + 10 * SEC)), null);
  assert.equal(registry.dialog(blocked(T0), record({ status: 'busy', statusAt: T0 + registry.ANSWER_MARGIN_MS })), null);
  // approved: back to work, and the turn has been running all along
  const yes = blocked(T0);
  sessions.correct(yes, registry.dialog(yes, record({ status: 'busy', statusAt: T0 + 2 * SEC })), T0 + 3 * SEC);
  assert.deepEqual(state(yes), ['working', T0 - MIN]);
  // refused, and the turn over with it
  const no = blocked(T0);
  sessions.correct(no, registry.dialog(no, record({ status: 'idle', statusAt: T0 + 20 * SEC })), T0 + 21 * SEC);
  assert.deepEqual([...state(no), no.unreadAt], ['ready', T0 + 20 * SEC, null]);
  // a subagent's prompt is answered the same way
  const s = heard('ready', T0 - MIN);
  s.agents.set('a1', { id: 'a1', type: 'Explore', since: T0, heard: T0, wait: { kind: 'permission', tool: 'Bash', subject: 'x', since: T0 }, later: [] });
  sessions.settle(s, T0);
  assert.equal(s.state, 'permission');
  sessions.correct(s, registry.dialog(s, record({ status: 'busy', statusAt: T0 + 2 * SEC })), T0 + 2 * SEC);
  assert.equal(s.state, 'working');
});

test('a session resumed before the widget looked again is found in its new process, not ended', () => {
  const s = Object.assign(heard('working', T0), { pid: 100 });
  const rec = record({ pid: 200 });
  const alive = (r) => r.pid === 200;
  assert.equal(registry.successor(s, rec, alive), rec);
  // there is no other: its own record left behind, or none
  assert.equal(registry.successor(s, record({ pid: 100 }), () => true), null);
  assert.equal(registry.successor(s, undefined, alive), null);
  // one whose process has gone too, or that was once found not to be the session's
  assert.equal(registry.successor(s, rec, () => false), null);
  assert.equal(registry.successor(s, rec, alive, 200), null);
});

test('a command left running is known from the record too: found with one, and told when it ends', () => {
  const shell = record({ status: 'shell', statusAt: T0 - MIN });
  const s = found(shell, T0);
  assert.deepEqual([s.bg, s.bgSince], [[sessions.BG_UNNAMED], T0 - MIN]);
  assert.equal(found(record({ status: 'idle', statusAt: T0 - MIN }), T0).bg, null);
  assert.deepEqual(registry.background(heard('ready', T0), record({ status: 'shell', statusAt: T0 + SEC })), { bg: [sessions.BG_UNNAMED], bgSince: T0 + SEC });
  // already known of, with or without its name
  assert.equal(registry.background(s, shell), null);
  assert.equal(registry.background(Object.assign(heard('ready', T0), { bg: ['npm run dev'] }), shell), null);
  // it has ended
  assert.deepEqual(registry.background(s, record({ status: 'idle', statusAt: T0 + SEC })), { bg: null, bgSince: null });
  // one brought back from before a restart: idle since before it was last heard from says nothing
  const back = Object.assign(heard('ready', T0), { bg: [sessions.BG_UNNAMED] });
  assert.equal(registry.background(back, record({ status: 'idle', statusAt: T0 - SEC })), null);
  assert.deepEqual(registry.background(back, record({ status: 'idle', statusAt: T0 + 5 * SEC })), { bg: null, bgSince: null });
  // one a Stop named is the next Stop's to take away, and a record with no status says nothing
  assert.equal(registry.background(Object.assign(heard('ready', T0), { bg: ['npm run dev'] }), record({ status: 'idle', statusAt: T0 + 5 * SEC })), null);
  assert.equal(registry.background(back, record()), null);
});

test('a run in a script is told by what it was started from', () => {
  for (const entrypoint of ['sdk-cli', 'sdk-ts', 'sdk-py']) assert.equal(registry.isScript(record({ entrypoint })), true, entrypoint);
  for (const entrypoint of ['cli', 'claude-desktop', null, undefined]) assert.equal(registry.isScript(record({ entrypoint })), false, String(entrypoint));
  assert.equal(registry.isScript(undefined), false);
});
