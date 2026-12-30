// The hooks Clawd registers in Claude Code's settings.json, and how they are
// put in and taken out again.
//
// Each is a one-line curl call that posts the event to the widget and always
// exits 0. They live in a file the user shares with Claude Code and with their
// own hooks, so only what is ours is ever touched: a hook is ours when its
// command carries MARKER, and a group that holds one of ours beside one of the
// user's keeps the user's.
//
// Nothing here reads or writes a file: main.js does, and this file decides, so
// all of it can be tested.

const MARKER = 'claude-stoplight/event'; // identifies our hook entries inside settings.json

// A permission prompt that can be answered from the panel is a hook that has
// not returned yet: it is given this long.
const ASK_HOOK_SEC = 3600;

// Hook events we subscribe to. The tool events take a tool matcher. The tool
// hooks fire on every tool call, so they run async: Claude doesn't wait for
// them (a hook that blocks costs about 80 ms on Windows, twice per tool call).
// The rest, a few per turn or per subagent, stay synchronous, so they reach us
// in order; lib/sessions.js allows for the async ones arriving late.
const EVENTS = [
  { event: 'SessionStart' },
  { event: 'UserPromptSubmit' },
  { event: 'PreToolUse', matcher: '*', async: true },
  { event: 'PostToolUse', matcher: '*', async: true },
  { event: 'PostToolUseFailure', matcher: '*', async: true },
  { event: 'PermissionRequest', matcher: '*' },
  { event: 'PermissionDenied' },
  { event: 'Notification' },
  { event: 'SubagentStart' },
  { event: 'SubagentStop' },
  { event: 'PreCompact' },
  { event: 'PostCompact' },
  { event: 'Stop' },
  { event: 'StopFailure' },
  { event: 'SessionEnd' },
];

// opts: { port, answer }. `answer`: permission prompts may be answered from the
// panel, so that hook waits for what comes back and passes it on.
function command(event, { port, answer }) {
  // With the widget not running it still fails at once, and if the widget goes
  // away it ends with nothing said, which is no answer.
  if (event === 'PermissionRequest' && answer) {
    return (
      `curl.exe -s -f --connect-timeout 1 -m ${ASK_HOOK_SEC} -X POST --data-binary "@-" ` +
      `http://127.0.0.1:${port}/claude-stoplight/event/${event}/ask ; exit 0`
    );
  }
  return `curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" http://127.0.0.1:${port}/claude-stoplight/event/${event} ; exit 0`;
}

// The settings.json entry for one of EVENTS.
function entry({ event, matcher, async }, opts) {
  const waits = event === 'PermissionRequest' && Boolean(opts.answer);
  const hook = { type: 'command', command: command(event, opts), timeout: waits ? ASK_HOOK_SEC : 5 };
  if (async) hook.async = true;
  return matcher ? { matcher, hooks: [hook] } : { hooks: [hook] };
}

const isOurHook = (h) => Boolean(h) && typeof h === 'object' && typeof h.command === 'string' && h.command.includes(MARKER);

function isOurs(group) {
  return Boolean(group) && typeof group === 'object' && Array.isArray(group.hooks) && group.hooks.some(isOurHook);
}

// An event's groups with our hooks taken out. A group that held only ours goes
// with them; one that also holds a hook of the user's keeps that.
function withoutOurs(groups) {
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((g) => {
    if (!isOurs(g)) return [g];
    const hooks = g.hooks.filter((h) => !isOurHook(h));
    return hooks.length ? [Object.assign({}, g, { hooks })] : [];
  });
}

// Field by field rather than as text: Claude Code may reorder the keys when it
// rewrites settings.json.
function isCurrent(group, spec, opts) {
  const want = entry(spec, opts);
  const hooks = group.hooks || [];
  const h = hooks[0] || {};
  const w = want.hooks[0];
  return (
    hooks.length === 1 &&
    (group.matcher || undefined) === want.matcher &&
    h.type === w.type &&
    h.command === w.command &&
    h.timeout === w.timeout &&
    Boolean(h.async) === Boolean(w.async)
  );
}

const groupsOf = (settings, event) => (settings && settings.hooks && Array.isArray(settings.hooks[event]) ? settings.hooks[event] : []);

// Is any hook of ours in these settings?
function installed(settings) {
  if (!settings || !settings.hooks || typeof settings.hooks !== 'object') return false;
  return Object.values(settings.hooks).some((groups) => Array.isArray(groups) && groups.some(isOurs));
}

// true when every event we subscribe to carries exactly the hook install()
// writes now (an older install may predate some events, the async tool hooks,
// or a port change), and no other event carries one of ours
function complete(settings, opts) {
  if (!installed(settings)) return false;
  const wanted = new Set(EVENTS.map((spec) => spec.event));
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!wanted.has(event) && Array.isArray(groups) && groups.some(isOurs)) return false;
  }
  return EVENTS.every((spec) => {
    const ours = groupsOf(settings, spec.event).filter(isOurs);
    return ours.length === 1 && isCurrent(ours[0], spec, opts);
  });
}

// Put our hooks into a settings object: any stale ones of ours go (an old
// port, an event no longer subscribed to), and the current one is added.
function install(settings, opts) {
  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) settings.hooks = {};
  remove(settings);
  settings.hooks = settings.hooks || {};
  for (const spec of EVENTS) {
    settings.hooks[spec.event] = groupsOf(settings, spec.event).concat(entry(spec, opts));
  }
  return settings;
}

// Take ours out of a settings object. Returns true when it changed.
function remove(settings) {
  if (!settings || !settings.hooks || typeof settings.hooks !== 'object') return false;
  let changed = false;
  for (const event of Object.keys(settings.hooks)) {
    const groups = settings.hooks[event];
    if (!Array.isArray(groups) || !groups.some(isOurs)) continue;
    const rest = withoutOurs(groups);
    if (rest.length) settings.hooks[event] = rest;
    else delete settings.hooks[event];
    changed = true;
  }
  return changed;
}

module.exports = { MARKER, ASK_HOOK_SEC, EVENTS, command, entry, isOurs, withoutOurs, installed, complete, install, remove };
