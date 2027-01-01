// The hooks the widget registers with Claude Code and with Codex, and how they
// are put in and taken out again.
//
// Both keep their hooks in a JSON file of the same shape (Claude Code's
// settings.json, Codex's hooks.json): for each event, a list of groups, each
// with a list of hooks. The file is shared with the program itself and with the
// user's own hooks, so only what is ours is ever touched: a hook is ours when
// its command is, from end to end, a line the widget writes, and a group that
// holds one of ours beside one of the user's keeps the user's.
//
// What differs is what is asked of each:
//
//  - Claude Code tells of everything through its hooks, so there is one for
//    every event that says what a session is doing. Each is a one-line curl
//    call that posts the event to the widget and always exits 0.
//
//  - Codex writes down what a session does as it goes, and that file is read
//    instead (lib/codex-sessions.js). The one thing it does not write down is
//    that it is about to ask for permission, so that is the one hook. Codex
//    runs no hook until its user has said it may, and asks again whenever the
//    hook's line changes; so the line is kept the same for good, and what may
//    change (the port) is in a script of ours that the line runs.
//
// Nothing here reads or writes a file: main.js does, and this file decides, so
// all of it can be tested.

const { ROUTE, SLUG, LEGACY } = require('./app');

const MARKER = `${SLUG}/event`; // in the URL of every hook of ours in Claude Code's settings
const CODEX_ROUTE = `${ROUTE}/codex`; // where Codex's hook posts
const CODEX_SCRIPT = `${SLUG}-codex-hook.cmd`; // the script Codex's hook runs, in the widget's own folder

// A permission prompt that can be answered from the panel is a hook that has
// not returned yet: it is given this long.
const ASK_HOOK_SEC = 3600;

// The same for Codex, where it is another matter: Codex shows its own prompt
// only once the hook has returned, so the hook is held only while the user is
// somewhere else, and for seconds (main.js: CODEX_HOLD_MS). This is only the
// most Codex will wait for it. The figure is part of what the user is asked to
// trust, so it is not one to change.
const CODEX_HOOK_SEC = 660;
const CODEX_STATUS = 'Telltale is showing this in its panel';

// Hook events subscribed to in Claude Code. The tool events take a tool
// matcher. The tool hooks fire on every tool call, so they run async: Claude
// doesn't wait for them (a hook that blocks costs about 80 ms on Windows, twice
// per tool call). The rest, a few per turn or per subagent, stay synchronous,
// so they reach us in order; lib/sessions.js allows for the async ones arriving
// late.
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

const CODEX_EVENTS = [{ event: 'PermissionRequest' }];

// ------------------------------------------------------------- Claude Code

// opts: { port, answer }. `answer`: permission prompts may be answered from the
// panel, so that hook waits for what comes back and passes it on.
function command(event, { port, answer }) {
  // With the widget not running it still fails at once, and if the widget goes
  // away it ends with nothing said, which is no answer.
  if (event === 'PermissionRequest' && answer) {
    return (
      `curl.exe -s -f --connect-timeout 1 -m ${ASK_HOOK_SEC} -X POST --data-binary "@-" ` +
      `http://127.0.0.1:${port}${ROUTE}/event/${event}/ask ; exit 0`
    );
  }
  return `curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" http://127.0.0.1:${port}${ROUTE}/event/${event} ; exit 0`;
}

// The settings.json entry for one of EVENTS.
function entry({ event, matcher, async }, opts) {
  const waits = event === 'PermissionRequest' && Boolean(opts.answer);
  const hook = { type: 'command', command: command(event, opts), timeout: waits ? ASK_HOOK_SEC : 5 };
  if (async) hook.async = true;
  return matcher ? { matcher, hooks: [hook] } : { hooks: [hook] };
}

// What is asked of Claude Code: the events, and the entry for each.
function claude(opts) {
  return { events: EVENTS, entry: (spec) => entry(spec, opts) };
}

// ------------------------------------------------------------------- Codex

// A path that reads the same to both of the shells Codex may run a hook
// through. Inside double quotes PowerShell makes something else of $ and `,
// and the console of %; and the console, handed a line by PowerShell with the
// quotes taken off a path that has no space in it, would end the command at
// an & and start another with what follows, which it would look for in the
// session's own folder. So nothing either shell gives a meaning to is let by.
// (@ is one the console will not keep the quotes for, and PowerShell takes a
// curly double quote for a straight one.)
const plainPath = (p) => typeof p === 'string' && p.length > 0 && !/["$`%\r\n&^()|<>;,=!@\u201c\u201d\u201e]/.test(p);

// A program of Windows' own by its full path, where that path needs no
// quoting (it nearly always is C:\WINDOWS\System32): by its bare name the
// console would look for it in the session's working folder first, and that
// folder is someone's repository.
const SIMPLE = /^[A-Za-z]:(?:\\[\w.-]+)+$/;
const program = (name, system) => (typeof system === 'string' && SIMPLE.test(system) ? `${system}\\${name}` : name);

// The line Codex runs. On Windows it goes through PowerShell, or through the
// console when it has no shell of its own to use, and this reads the same to
// both: the console is started, to run the script. Where the script's path
// could not be written so, curl is called outright; that is PowerShell's way
// of writing it only, and it has the port in it.
// opts: { script, port, system }: the script's full path, and Windows' own
// System32 folder.
function codexCommand(event, { script, port, system }) {
  if (plainPath(script)) return `${program('cmd.exe', system)} /d /c "${script}" ${event}`;
  return (
    `${program('curl.exe', system)} -s -m ${CODEX_HOOK_SEC} --connect-timeout 1 -H "Content-Type: application/json" --data-binary "@-" ` +
    `http://127.0.0.1:${port}${CODEX_ROUTE}/${event}; exit 0`
  );
}

// The script: the event is posted, what comes back is printed for Codex to
// read (an answer given in the panel, or nothing), and it always exits 0, so
// with the widget not running Codex is told nothing and asks as usual. Windows'
// own curl, by its full path: by its bare name it would be looked for in the
// session's working folder first, and that folder is someone's repository.
function codexScript(port) {
  return [
    '@echo off',
    "rem Telltale's hook for Codex. The widget writes this file whenever it starts,",
    'rem so edits here do not last.',
    'rem',
    'rem Codex runs it when it is about to ask for permission, with the request on',
    'rem stdin. That is passed to the widget, and what the widget answers (an allow',
    'rem or a deny given in its panel, or nothing) is printed for Codex to read. With',
    'rem the widget not running the call fails at once and nothing is printed: Codex',
    'rem then asks, as it would have.',
    `"%SystemRoot%\\System32\\curl.exe" -s -m ${CODEX_HOOK_SEC} --connect-timeout 1 -H "Content-Type: application/json" --data-binary "@-" http://127.0.0.1:${port}${CODEX_ROUTE}/%~1`,
    'exit /b 0',
    '',
  ].join('\r\n');
}

function codexEntry({ event }, opts) {
  return { hooks: [{ type: 'command', command: codexCommand(event, opts), timeout: CODEX_HOOK_SEC, statusMessage: CODEX_STATUS }] };
}

// What is asked of Codex.
function codex(opts) {
  return { events: CODEX_EVENTS, entry: (spec) => codexEntry(spec, opts) };
}

// What there is to put right of a hook of ours that is in Codex's file: the
// 'hook' itself (and the script with it), the 'script' alone, or null for
// nothing. `opts`: as for codex(); `script`: what the script says now. The line
// says nothing of the port, so it can be right while the script, which could not
// be written when the port was changed, still calls the one before.
function codexAmiss(settings, opts, script) {
  if (!installed(settings)) return null;
  if (!complete(settings, codex(opts))) return 'hook';
  return script === codexScript(opts.port) ? null : 'script';
}

// ------------------------------------------------------------- the first time

// Each agent is given its hooks once. That is recorded as done in the widget's
// settings only when they are in, or when the user has had their say about
// them: a first try that failed (a file held, or not readable) is tried again,
// and what is wrong is said the first time only.
const SET_UP = { claude: 'setupDone', codex: 'codexSetupDone' };

const settle = (config, agent) => {
  config[SET_UP[agent]] = true;
};

// to be set up as on a first start
function unsettle(config, tried, agent) {
  config[SET_UP[agent]] = false;
  tried.delete(agent);
}

// Something that could not be done (a file of someone else's that could not be
// changed) is tried again, less and less often: every try reads that file and
// makes a copy of it. `pace`: what has failed, by name -> { at, wait }.
const RETRY_MS = 60 * 1000;
const RETRY_MAX_MS = 60 * 60 * 1000;

function due(pace, key, now) {
  const p = pace.get(key);
  // (a time still to come is a clock put back, and no reason to wait)
  return !p || now < p.at || now - p.at >= p.wait;
}

function paced(pace, key, ok, now) {
  const p = pace.get(key);
  if (ok) pace.delete(key);
  else pace.set(key, { at: now, wait: p ? Math.min(RETRY_MAX_MS, p.wait * 2) : RETRY_MS });
}

// `tried`: the agents tried already in this run. `install(quiet)` puts the hooks
// in and says whether it could. Returns null where nothing was owed, else
// { ok, again }.
function firstSetup(config, agent, tried, install) {
  if (config[SET_UP[agent]]) return null;
  const again = tried.has(agent);
  tried.add(agent);
  const ok = Boolean(install(again));
  if (ok) settle(config, agent);
  return { ok, again };
}

// --------------------------------------------------------------- the file

// The lines command() and codexCommand() write, whole, with any port and any
// wait, and Claude Code's under the widget's old name too. The script's name or
// the route somewhere in a command is not enough: a hook of the user's may well
// mention either, and it is theirs. (A change to a line written above is a
// change here, and the old shape stays here so that it is still replaced.)
const ANY_NAME = `(?:${SLUG}|${LEGACY.slug})`;
const TO_US = 'http://127\\.0\\.0\\.1:\\d+';
const IN_SYSTEM = '(?:[A-Za-z]:(?:\\\\[\\w.-]+)+\\\\)?';
const OUR_LINES = [
  // Claude Code: said and gone, or waiting for an answer
  `curl\\.exe -s -o NUL -m 1 -X POST --data-binary "@-" ${TO_US}/${ANY_NAME}/event/[A-Za-z]+ ; exit 0`,
  `curl\\.exe -s -f --connect-timeout 1 -m \\d+ -X POST --data-binary "@-" ${TO_US}/${ANY_NAME}/event/[A-Za-z]+/ask ; exit 0`,
  // Codex: the script run, or curl called outright
  `${IN_SYSTEM}cmd\\.exe /d /c "[^"]*\\\\${CODEX_SCRIPT.replace(/\./g, '\\.')}" [A-Za-z]+`,
  `${IN_SYSTEM}curl\\.exe -s -m \\d+ --connect-timeout 1 -H "Content-Type: application/json" --data-binary "@-" ${TO_US}${CODEX_ROUTE}/[A-Za-z]+; exit 0`,
].map((line) => new RegExp(`^${line}$`));

const isOurHook = (h) => Boolean(h) && typeof h === 'object' && typeof h.command === 'string' && OUR_LINES.some((line) => line.test(h.command));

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

// Field by field rather than as text: the program whose file it is may reorder
// the keys when it rewrites it.
function isCurrent(group, want) {
  const hooks = group.hooks || [];
  const h = hooks[0] || {};
  const w = want.hooks[0];
  return (
    hooks.length === 1 &&
    (group.matcher || undefined) === want.matcher &&
    h.type === w.type &&
    h.command === w.command &&
    h.timeout === w.timeout &&
    Boolean(h.async) === Boolean(w.async) &&
    (h.statusMessage || undefined) === w.statusMessage
  );
}

const groupsOf = (settings, event) => (settings && settings.hooks && Array.isArray(settings.hooks[event]) ? settings.hooks[event] : []);

// Is any hook of ours in these settings?
function installed(settings) {
  if (!settings || !settings.hooks || typeof settings.hooks !== 'object') return false;
  return Object.values(settings.hooks).some((groups) => Array.isArray(groups) && groups.some(isOurs));
}

// true when every event asked for carries exactly the hook install() writes
// now (an older install may predate some events, the async tool hooks, a port
// change or the widget's present name), and no other event carries one of ours
function complete(settings, kit) {
  if (!installed(settings)) return false;
  const wanted = new Set(kit.events.map((spec) => spec.event));
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!wanted.has(event) && Array.isArray(groups) && groups.some(isOurs)) return false;
  }
  return kit.events.every((spec) => {
    const ours = groupsOf(settings, spec.event).filter(isOurs);
    return ours.length === 1 && isCurrent(ours[0], kit.entry(spec));
  });
}

// Put our hooks into a settings object. One that is there already is replaced
// where it stands, and a new one goes after whatever the event has: Codex
// remembers which hooks its user has agreed to by their place in the list, so
// a hook of ours put in ahead of someone else's would have theirs asked about
// again. Any of ours under an event no longer asked for is taken out.
function install(settings, kit) {
  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) settings.hooks = {};
  const wanted = new Set(kit.events.map((spec) => spec.event));
  for (const event of Object.keys(settings.hooks)) {
    const groups = settings.hooks[event];
    if (wanted.has(event) || !Array.isArray(groups) || !groups.some(isOurs)) continue;
    const rest = withoutOurs(groups);
    if (rest.length) settings.hooks[event] = rest;
    else delete settings.hooks[event];
  }
  for (const spec of kit.events) {
    const want = kit.entry(spec);
    let placed = false;
    const next = [];
    for (const g of groupsOf(settings, spec.event)) {
      if (!isOurs(g)) {
        next.push(g);
        continue;
      }
      const theirs = g.hooks.filter((h) => !isOurHook(h));
      // sharing a group with a hook of the user's: theirs stays where it is
      if (theirs.length) next.push(Object.assign({}, g, { hooks: theirs }));
      else if (!placed) {
        next.push(want);
        placed = true;
      }
    }
    if (!placed) next.push(want);
    settings.hooks[spec.event] = next;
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

// Where each of ours stands: [{ event, group, hook }], counted as Codex counts
// them (lib/codex-trust.js names a hook by its place).
function places(settings) {
  const list = [];
  if (!settings || !settings.hooks || typeof settings.hooks !== 'object') return list;
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    groups.forEach((g, group) => {
      if (!g || !Array.isArray(g.hooks)) return;
      g.hooks.forEach((h, hook) => {
        if (isOurHook(h)) list.push({ event, group, hook });
      });
    });
  }
  return list;
}

module.exports = {
  MARKER,
  CODEX_ROUTE,
  CODEX_SCRIPT,
  ASK_HOOK_SEC,
  CODEX_HOOK_SEC,
  CODEX_STATUS,
  EVENTS,
  CODEX_EVENTS,
  command,
  entry,
  claude,
  codex,
  codexCommand,
  codexScript,
  codexEntry,
  codexAmiss,
  firstSetup,
  RETRY_MS,
  RETRY_MAX_MS,
  due,
  paced,
  settle,
  unsettle,
  isOurs,
  withoutOurs,
  installed,
  complete,
  install,
  remove,
  places,
};
