// Sessions that have just ended, and the list of those to take up again.
//
// A session says that it is closing (SessionEnd) before all of it has gone. Its
// tool hooks run async, so one may still land after that, and its process is in
// Claude Code's list until it has exited. Neither is the session come back:
// taken for that, it would be on the widget again with nothing behind it.
//
// main.js remembers what has gone (id -> { at, pid, closed }: when, which
// process it had, and whether it said so itself) and keeps the list; what is
// made of them is decided here, so it can be tested.

// For this long after a session has gone, the process it had is not taken for
// a session come back.
const GUARD_MS = 2 * 60 * 1000;
// A tool hook is given 5 s (lib/hooks.js), so one heard later than this after
// its session closed is from a session that has been taken up again.
const LATE_MS = 10 * 1000;

const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

// Is this event, of a session that is not on the widget, only the last of one
// that has closed? A start or a prompt never is: those say it has begun again.
// (Within that long either way, here and below: a clock put back since is not
// waited out.)
function late(event, was, now) {
  return Boolean(was && was.closed) && TOOL_EVENTS.has(event) && Math.abs(now - was.at) < LATE_MS;
}

// Is this record in Claude Code's list only the process a session has just
// gone from? The same session under another process is one taken up again.
function leaving(rec, was, now) {
  return Boolean(was) && was.pid === rec.pid && Math.abs(now - was.at) < GUARD_MS;
}

// The list, newest first, now that this session is over: [{ id, label, cwd, at,
// provider }], `max` of them. Only one that was really used is worth going back
// to: heard from through its hooks, in a folder, and not a script's run (which
// leaves what was noted of the conversation before). One known only from Claude
// Code's list says nothing of whether it was used; if it was noted before, it
// still was.
function note(list, id, s, label, now, max) {
  if (s.script) return list;
  const had = list.find((e) => e.id === id);
  const rest = list.filter((e) => e.id !== id);
  if (s.registryOnly) return had ? [Object.assign({}, had, { at: now }), ...rest] : list;
  if (!s.cwd || !/^[\w-]{1,80}$/.test(id) || !s.used) return rest;
  return [{ id, label: String(label).slice(0, 80), cwd: s.cwd, at: now, provider: s.provider === 'codex' ? 'codex' : 'claude' }, ...rest].slice(0, max);
}

module.exports = { GUARD_MS, LATE_MS, late, leaving, note };
