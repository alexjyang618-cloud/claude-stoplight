// Sessions taken off the widget by hand (right-click a session, Remove).
//
// A session in the Claude app goes on running, and reads as ready, long after
// its user is done with it, and nothing Claude Code reports says so. Removing
// one takes it off the widget and keeps it off: the liveness sync would find
// its process again within seconds, and its last hooks (the idle notice a
// minute after a turn ends, a tool call that finished late) would bring it
// back. It returns when it is put to use again: a new prompt, a tool call, a
// session start, or Claude waiting on the user.
//
// main.js keeps the list (id -> when it was removed) and saves it with the
// sessions; what counts as being put to use is decided here, so it can be
// tested.
const { stateOf } = require('./registry');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_MS = 30 * DAY; // a removal this old has nothing left to hold off
const MAX = 500;

// Does this hook event show a removed session in use again? `blocked` is the
// set of notification types that mean Claude is waiting on the user.
function wakes(event, payload, blocked) {
  // a subagent still at work is the tail of what the session was doing, and so
  // is Claude Code handing it that subagent's result; it wanting leave to do
  // something is not
  if (payload && payload.agent_id) return event === 'PermissionRequest';
  switch (event) {
    case 'SessionStart':
    case 'PreToolUse':
    case 'PermissionRequest':
      return true;
    case 'UserPromptSubmit':
      return !/^\s*<task-notification>/.test(String((payload && payload.prompt) || ''));
    case 'Notification':
      return Boolean(payload && blocked.has(payload.notification_type));
    default:
      // a turn ending, a tool finishing, the idle notice: the tail of what it
      // was doing when it was removed
      return false;
  }
}

// What an event of a hidden session comes to:
//   'end'   the session is over
//   'wake'  it is put to use: back on the widget
//   'keep'  the tail of what it was doing: taken into the copy kept of it (so
//           that taking the hiding back shows it as it now is), shown nowhere
// `replay`: a Codex session's line, written before it was being followed. That
// was a use of it only if it was written (`at`) after the removal.
function hidden(event, payload, blocked, { replay = false, at = 0, removedAt = 0 } = {}) {
  if (event === 'SessionEnd') return 'end';
  return wakes(event, payload, blocked) && (!replay || at > removedAt) ? 'wake' : 'keep';
}

// And does Claude Code's own record of the session (its registry entry)?
// Only one that says it is at work, or waiting on the user, and has said so
// since the removal. Its turn ending with a command left running is the tail
// of what it was doing, and a menu the user opened themselves is no use of it
// at all: what a record says is read as it is everywhere else
// (lib/registry.js: stateOf).
function activeSince(rec, removedAt) {
  if (!rec || !rec.statusAt || !(rec.statusAt > removedAt)) return false;
  const says = stateOf(rec);
  return says === 'working' || says === 'permission';
}

// Which sessions have sat unused for `hours`, and are to be put away as if by
// hand (0 hours: none ever are). `sessions`: iterable of [id, session]. Never
// one with something still to show: a result not looked at, commands in the
// background. One known only from Claude Code's list has been idle since that
// says it has, however lately the widget found it.
//
// `looked`: which agents' sessions have been looked at since the widget
// started, { claude, codex }. Until then one brought back from before is only
// as it was left, and may be waiting on the user by now: put away at that
// point, what it is waiting for would be hidden, as older than the removal.
function idle(sessions, hours, now, looked) {
  if (!(hours > 0)) return [];
  const before = now - hours * 60 * 60 * 1000;
  const last = (s) => (s.registryOnly ? s.since || 0 : Math.max(s.lastEvent || 0, s.since || 0));
  const seen = (s) => !looked || Boolean(looked[s.provider === 'codex' ? 'codex' : 'claude']);
  return [...sessions].filter(([, s]) => seen(s) && s.state === 'ready' && !s.unreadAt && !s.bg && last(s) < before).map(([id]) => id);
}

function prune(map, now) {
  let changed = false;
  for (const [id, at] of map) {
    if (now - at > KEEP_MS) {
      map.delete(id);
      changed = true;
    }
  }
  // the oldest go first, should there ever be this many
  while (map.size > MAX) {
    map.delete(map.keys().next().value);
    changed = true;
  }
  return changed;
}

function restore(saved, now) {
  const map = new Map();
  if (!Array.isArray(saved)) return map;
  for (const pair of saved) {
    if (!Array.isArray(pair)) continue;
    const [id, at] = pair;
    if (typeof id !== 'string' || !id || typeof at !== 'number' || !Number.isFinite(at) || at <= 0) continue;
    map.set(id, Math.min(at, now));
  }
  prune(map, now);
  return map;
}

module.exports = { KEEP_MS, wakes, hidden, activeSince, idle, prune, restore };
