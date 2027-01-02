// Claude Code's process registry, and how far the widget takes its word.
//
// Claude Code keeps one small file per running process in its sessions folder
// (main.js reads them: readSessionRegistry; what is made of each is record,
// below). A record may carry a coarse
// status, one of busy, shell, idle and waiting, with the time it was written;
// shell is idle with a background command still running, and a waiting one also
// says what it is waiting for. It may also carry none: a
// process that has only just started has not written one yet, some helper
// processes exit before they ever do, and a Code-tab session of the Claude
// desktop app has been seen running without one.
//
// Hook events are the widget's first source for what a session is doing. The
// registry fills in for a session the widget has not heard from (one already
// open when the widget started, say), corrects a state that a missed hook
// left behind, and follows a dialog from the moment it opens to the moment it
// is answered, which no hook marks.
//
// Nothing here reads a file or keeps a timer: main.js does both, and this file
// decides, so all of it can be tested.
const { BG_UNNAMED, ANSWER_MARGIN_MS } = require('./sessions');

// A record with no status is left alone until it is this old, so that a helper
// process which starts and exits within a couple of seconds is never drawn as
// a session (the ones seen lived up to about 2 s). A real session does not
// wait for this: its SessionStart hook adds it at once.
const SETTLE_MS = 3000;

// Once a session has been heard from, a registry status corrects it only when
// it is this much newer than the last hook event.
const HOOK_MARGIN_MS = 1000;

// An idle status that came just after a hook event is believed once this long
// has gone by without another.
const IDLE_STANDS_MS = 3000;

// A menu the user opened themselves (/config, say) is recorded as waiting
// too, for this. It is not Claude waiting on them, and it says nothing about
// whether a turn is running underneath.
const OWN_DIALOG = 'dialog open';

// ------------------------------------------------------------- the records

// Windows FILETIME (100 ns ticks since 1601, as a decimal string) -> epoch ms
function filetimeToMs(v) {
  try {
    const t = BigInt(String(v));
    if (t <= 0n) return null;
    return Number(t / 10000n) - 11644473600000;
  } catch {
    return null;
  }
}

// One of Claude Code's files, as it was read (`j`), made into a record; null
// when it names no session or no process. A file can say anything: whatever
// is not of the kind it should be is null, as if it were not there.
function record(j, platform) {
  if (!j || typeof j.sessionId !== 'string' || !Number.isInteger(j.pid) || j.pid <= 0) return null;
  return {
    id: j.sessionId,
    pid: j.pid,
    cwd: typeof j.cwd === 'string' && j.cwd ? j.cwd : null,
    startedAt: typeof j.startedAt === 'number' ? j.startedAt : null,
    pstart: platform === 'win32' ? filetimeToMs(j.procStart) : null, // (another clock elsewhere)
    status: typeof j.status === 'string' ? j.status : null,
    statusAt: typeof j.statusUpdatedAt === 'number' ? j.statusUpdatedAt : null,
    entrypoint: typeof j.entrypoint === 'string' ? j.entrypoint : null, // what it was started from
    waitingFor: typeof j.waitingFor === 'string' ? j.waitingFor : null,
    name: typeof j.name === 'string' && j.name.trim() ? j.name.trim() : null,
    nameSource: typeof j.nameSource === 'string' ? j.nameSource : null,
  };
}

// The records, in the order they were read, by session and by process:
// { byId, byPid }.
function index(records) {
  const byId = new Map();
  const byPid = new Map();
  for (const rec of records) {
    // a process that ended without tidying up leaves its file behind, and the
    // session resumed since has another: the one started last is the session's
    const other = byId.get(rec.id);
    if (!other || (rec.startedAt || 0) >= (other.startedAt || 0)) byId.set(rec.id, rec);
    byPid.set(rec.pid, rec);
  }
  return { byId, byPid };
}

// ------------------------------------------------------- what is made of them

// A process that began this long before the computer was started, or longer,
// cannot be running: its id has outlived a restart, in the widget's own file
// or in a record its process never tidied away.
const BOOT_MARGIN_MS = 5000;

// When the computer was started, by the clock: `now` less how long it has been
// up. `was` is what that came to before (null the first time), and the earlier
// of the two stands. Worked out afresh each time, a clock put forward in
// between (one that was hours behind when the computer started, say) would put
// the start after every process begun before the change, and each would be
// dropped as older than it.
function bootedAt(now, upMs, was) {
  const at = now - upMs;
  return typeof was === 'number' && was < at ? was : at;
}

// Did a process that began at `pstart` begin before the computer did? (One
// whose beginning is not known is not said to have.)
function beforeBoot(pstart, boot) {
  return Boolean(pstart) && pstart < boot - BOOT_MARGIN_MS;
}

// Does a list of the programs running, made at `listedAt`, say what a process
// that began at `pstart` is? Not one begun since: its id was then another
// program's, or nobody's, and a session given that program's name is dropped
// as soon as the list is made again and says otherwise. (The list is made
// seldom, and not at all while no session of Claude Code's is open.) Where it
// is not known when the process began, the list is gone by; and where that is
// later than the clock, which has been put back since.
function onList(pstart, listedAt, now) {
  return !(pstart && pstart >= listedAt && pstart <= now);
}

// What a record's status says the session is doing: 'working', 'ready',
// 'permission' (blocked on a dialog only the user can answer), or null when it
// does not say.
function stateOf(rec) {
  if (!rec.status) return null;
  // (a background command is not work: see lib/sessions.js)
  if (rec.status === 'idle' || rec.status === 'shell') return 'ready';
  if (rec.status !== 'waiting') return 'working'; // busy, or one not seen yet
  return rec.waitingFor === OWN_DIALOG ? null : 'permission';
}

// Which kind of wait a waiting record is: for leave to do something, or for
// an answer.
function waitKind(rec) {
  return /permission|sandbox|worker/i.test(rec.waitingFor || '') ? 'permission' : 'question';
}

// What to make of the record of a live process the widget has no session for.
// Returns { hold }, the milliseconds until the record is old enough to judge,
// or the parts of a new session (lib/sessions.js) that say what it is doing.
//
// Only a status that says so makes the session working, or waiting on the
// user. With none it is ready: a session that really is working posts a hook
// within seconds, which turns it yellow, but an idle one posts nothing, so a
// wrong "working" would stay up until its next prompt.
//
// One found already waiting is red at once, with the wait counted from when
// it began, like a wait restored from before a restart of the widget: however
// long ago the dialog opened, it is still the user it is waiting for.
function discover(rec, now) {
  if (!rec.status) {
    const born = rec.startedAt || rec.pstart;
    const age = born ? now - born : SETTLE_MS;
    if (age >= 0 && age < SETTLE_MS) return { hold: SETTLE_MS - age };
  }
  const state = stateOf(rec) || 'ready';
  const since = rec.statusAt || rec.startedAt || now;
  return {
    state,
    since,
    lastEvent: now,
    main: state === 'ready' ? 'ready' : 'working',
    mainSince: since,
    wait: state === 'permission' ? waitOf(rec) : null,
    bg: rec.status === 'shell' ? [BG_UNNAMED] : null,
    bgSince: rec.status === 'shell' ? since : null,
    turnStart: state === 'ready' ? null : since,
    // all that is known of it comes from the registry, until its first hook event
    registryOnly: true,
  };
}

// The record of the process a session has gone on in, when the one it was in
// has gone or moved on to another session: one resumed before the widget looked
// again, say. `rec` is the record the registry has for the session now, `alive`
// asks whether a record's process is there, and `bad` is a process found once
// not to be the session's own. Null when it has not gone on anywhere.
function successor(s, rec, alive, bad) {
  return rec && rec.pid !== s.pid && rec.pid !== bad && alive(rec) ? rec : null;
}

function waitOf(rec) {
  return { kind: waitKind(rec), tool: null, subject: null, since: rec.statusAt };
}

// A run in a script (claude -p, or a program using the Agent SDK): nobody sits
// at it, to be asked anything or to take it up again.
const isScript = (rec) => Boolean(rec && rec.entrypoint && /^sdk/.test(rec.entrypoint));

// A command left running, as the record tells it: 'shell' says there is one,
// and 'idle' that there is none. Returns what to change of the session, or
// null. What the command is only a Stop says, so one known from here goes by
// a word for it, and only such a one is taken away again from here, by a
// record written after the session was last heard from.
function background(s, rec) {
  if (rec.status === 'shell') return s.bg ? null : { bg: [BG_UNNAMED], bgSince: rec.statusAt || s.since };
  const newer = rec.statusAt && (s.registryOnly || rec.statusAt > s.lastEvent + HOOK_MARGIN_MS);
  const unnamed = Boolean(s.bg && s.bg.length === 1 && s.bg[0] === BG_UNNAMED);
  return rec.status === 'idle' && newer && unnamed ? { bg: null, bgSince: null } : null;
}

// Follow a dialog through the registry: Claude Code marks a session waiting
// while a permission prompt or a question is up, and writes a newer status
// the moment it is answered. Returns a correction for sessions.correct, or
// null.
//
// A status from within a moment of the wait's beginning is not its answer, but
// an Esc pressed as the prompt comes up leaves just that: an idle one, and no
// hook. So in the middle of a turn an idle one is believed when it is newer
// than the wait at all, once it has stood for a few seconds (`stood`).
function dialog(s, rec, now) {
  if (!rec.status || !rec.statusAt) return null;
  if (s.state === 'permission') {
    if (rec.status === 'waiting') return null;
    const main = stateOf(rec) === 'ready' ? 'ready' : null;
    if (rec.statusAt > s.since + ANSWER_MARGIN_MS) return { answered: true, main, since: rec.statusAt };
    const stood = main === 'ready' && s.main === 'working' && rec.statusAt > s.since && now - rec.statusAt > IDLE_STANDS_MS;
    return stood ? { answered: true, main, since: rec.statusAt, stood } : null;
  }
  // a dialog that opened after the last hook event (a question, say, which
  // has no hook of its own; a permission prompt usually gets here by its hook
  // first). One written before the user's last answer from the panel is the
  // wait that answer ended.
  if (stateOf(rec) !== 'permission' || rec.statusAt <= Math.max(s.lastEvent, s.answeredAt)) return null;
  return { wait: waitOf(rec), since: rec.statusAt };
}

// The correction that brings the main conversation back in line with the
// registry's status, or null when there is nothing to correct. A session
// blocked on a dialog is dialog()'s to move, and a menu of the user's own
// moves nothing: taken for work, it would turn an idle session yellow.
//
// A session that has posted hooks is corrected by a status clearly newer than
// the last of them: a prompt the widget missed, or a turn the user cut short
// with Esc, which posts no Stop. An Esc pressed within a moment of a hook
// leaves a status only just newer, so an idle one is also believed once it has
// stood for a few seconds with nothing heard since. One known only from the
// registry has no hook to weigh the status against, so it follows the
// registry as it stands.
//
// While subagents are running the conversation is stopped and working at
// once, and the registry's one word for both corrects nothing.
function drift(s, rec, now) {
  if (!rec.status || !rec.statusAt || s.state === 'permission') return null;
  const says = stateOf(rec);
  const newer = s.registryOnly || rec.statusAt > s.lastEvent + HOOK_MARGIN_MS;
  if (says === 'ready' && s.main === 'working') {
    const stood = rec.statusAt > s.lastEvent - ANSWER_MARGIN_MS && now - s.lastEvent > IDLE_STANDS_MS;
    return newer || stood ? { main: 'ready', since: rec.statusAt } : null;
  }
  if (says === 'working' && s.main === 'ready' && !s.agents.size && newer) {
    return { main: 'working', since: rec.statusAt };
  }
  return null;
}

module.exports = { SETTLE_MS, HOOK_MARGIN_MS, ANSWER_MARGIN_MS, IDLE_STANDS_MS, filetimeToMs, record, index, bootedAt, beforeBoot, onList, stateOf, waitKind, discover, successor, isScript, background, dialog, drift };
