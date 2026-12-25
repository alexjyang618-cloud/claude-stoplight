const { app, BaseWindow, BrowserWindow, Tray, Menu, Notification, globalShortcut, nativeImage, nativeTheme, screen, powerMonitor, dialog, shell, ipcMain } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const G = require('./renderer/geometry.js'); // the opened widget's shape, shared with the page
const { readJson, writeJson } = require('./lib/files');
const sessionLib = require('./lib/sessions');
const registry = require('./lib/registry');
const contextLib = require('./lib/context');
const alertsLib = require('./lib/alerts');
const { shortcutOf } = require('./lib/shortcut');
const desk = require('./lib/windows').open(); // the desktop's windows and processes
const usageLib = require('./lib/usage');
const activityLib = require('./lib/activity');
const dismissLib = require('./lib/dismiss');
const statusline = require('./lib/statusline');
const renewal = require('./lib/renew');

// Software rendering: drops the GPU process / shared textures, a big chunk of
// the app's memory footprint. Plenty for a tiny widget with CSS animations.
app.disableHardwareAcceleration();

// Windows shows a toast only for an app id it knows: the installer gives the
// Start Menu shortcut this one (build.appId in package.json).
const APP_ID = 'com.alexyang.claude-stoplight';
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath);

// CLAWD_DATA_DIR moves the widget's own files, for running a second copy
// under test. Claude Code keeps its files under CLAUDE_CONFIG_DIR when that is
// set, so the widget looks there too.
const DATA_DIR = process.env.CLAWD_DATA_DIR || path.join(os.homedir(), '.claude-stoplight');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const CLAUDE_SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
// Claude Code's own config file: beside the folder, or in it when the folder
// has been moved
const CLAUDE_CONFIG = process.env.CLAUDE_CONFIG_DIR ? path.join(CLAUDE_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');

// CLAWD_SMOKE=<folder>: play a scripted session at ourselves, save what the
// widget showed there, and exit (lib/smoke.js). For checking a build unattended.
const SMOKE = process.env.CLAWD_SMOKE || '';

const MARKER = 'claude-stoplight/event'; // identifies our hook entries inside settings.json
// The window has room for the opened panel and the plate beside it, and never
// resizes: resizes can't animate smoothly on Windows. At rest all of it but the
// lamp is fully transparent, and it lets the mouse through wherever the widget
// is not (letClicksPass), so it obstructs nothing.
const SIZE_MIN = 70; // widget scale, % (below this the panel's text is too small to read)
const SIZE_MAX = 150;

const DEFAULTS = {
  port: 47615,
  sizePct: 100, // widget scale, SIZE_MIN–SIZE_MAX (%)
  pruneHours: 6, // drop sessions silent this long (terminal killed without SessionEnd)
  dimIdle: false, // fade the widget when green / no sessions
  clickThroughIdle: false, // let clicks pass through the widget when green / no sessions
  notify: true, // a Windows notification when a session has waited on the user notifyAfterSec
  notifyAfterSec: 30,
  notifyDone: true, // one when a long turn finishes, or any turn ends in an error
  notifySound: false, // play the Windows notification sound with them
  snoozeUntil: 0, // no notifications before this
  answer: true, // let a permission prompt be allowed or denied from the panel
  shortcut: 'Control+Alt+J', // takes the user to the session that needs them; '' for none
  statusLine: true, // read plan usage from Claude Code's status line (see lib/statusline.js)
  usageRenew: true, // have Claude Code renew its sign-in when it has lapsed (see lib/renew.js)
};

// Hook events we subscribe to. The tool events take a tool matcher. The tool
// hooks fire on every tool call, so they run async: Claude doesn't wait for
// them (a hook that blocks costs about 80 ms on Windows, twice per tool call).
// The rest, a few per turn or per subagent, stay synchronous, so they reach us
// in order; lib/sessions.js allows for the async ones arriving late.
const HOOK_EVENTS = [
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
  { event: 'Stop' },
  { event: 'StopFailure' },
  { event: 'SessionEnd' },
];
// Session discovery and liveness. Hook payloads carry no process id, but
// Claude Code keeps a registry of its running processes in
// ~/.claude/sessions/<pid>.json (session id, cwd, process start time, and a
// coarse idle/busy status). syncSessions() reads it on a timer and whenever the
// folder changes, so a session that was already running (or idle) when the
// widget started shows up without waiting for its next hook event, every
// session gets its pid the moment it is first seen, and a session whose process
// is gone is dropped instead of lingering until pruned.
const CLAUDE_SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const LIVENESS_MS = 20 * 1000;
const SYNC_DEBOUNCE_MS = 400; // after a change in the sessions folder
const REAP_GUARD_MS = 2 * 60 * 1000; // events from a just-reaped id disable its pid tracking
// While the widget was down it may have missed SessionEnd, so on load a record
// with no process to verify is only restored if it was heard from recently; a
// live session comes back by itself on its next hook event or the first sync.
const RESTORE_UNVERIFIED_MS = 10 * 60 * 1000;
// Whether a process is alive is asked of Windows one at a time, which costs
// nothing. What that cannot tell is a process id that has been handed to
// another program, so the programs' names are listed too, but only this often,
// or when a process has turned up without a name.
const NAMES_AGE_MS = 10 * 60 * 1000;
const NAMES_SPACING_MS = 10 * 1000;
// How full a session's context is is read from the end of its transcript, at
// most this often while it works, and this much of the end to begin with.
const CONTEXT_SPACING_MS = 10 * 1000;
const TAIL_BYTES = 256 * 1024;
const TAIL_MAX_BYTES = 4 * 1024 * 1024;
// A permission prompt that can be answered from the panel is a hook that has
// not returned yet, and Claude Code shows its own prompt meanwhile. It is let
// go of after this long: a subagent's sooner, as Claude Code may refuse those
// itself rather than ask, and it should not be held up for an hour.
const ASK_HOOK_SEC = 3600;
const ASK_HOLD_MS = 55 * 60 * 1000;
const ASK_HOLD_AGENT_MS = 10 * 60 * 1000;
const DENIED = 'The user denied this from the Clawd panel. Do not try to do the same thing another way: carry on without it, or ask them.';
const SNOOZE_MS = 60 * 60 * 1000;
const JUMP_AGAIN_MS = 10 * 1000; // the shortcut pressed again this soon goes on to the next
// A widget edge this close to a work-area edge counts as docked to it, and
// follows that edge when the work area changes (taskbar hidden, resized...).
const DOCK_TOL = 12;
const DOCK_MIGRATE_TOL = 64; // once, for positions saved before docking existed

// Plan usage (the same numbers as Claude Code's /usage). Where the figures
// come from, and how seldom the endpoint is asked, is lib/usage.js.
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CLAUDE_CREDENTIALS = path.join(CLAUDE_DIR, '.credentials.json');
const USAGE_PATH = path.join(DATA_DIR, 'usage.json');
// Recent activity (tokens and sessions over a day, a week, 30 days), read
// from Claude Code's transcripts: lib/activity.js.
const CLAUDE_PROJECTS = path.join(CLAUDE_DIR, 'projects');
const ACTIVITY_PATH = path.join(DATA_DIR, 'activity.json');
const ACTIVITY_SPACING_MS = 20 * 1000; // between two looks at the transcripts
const ACTIVITY_START_MS = 4 * 1000; // the first, once the widget is up
const USAGE_TIMER_MS = 10 * 60 * 1000;
const USAGE_TIMEOUT_MS = 10 * 1000;
// Where Claude Code is run to renew its sign-in (lib/renew.js). A session
// whose folder this is, is that run, not one of the user's.
const RENEW_DIR = path.join(DATA_DIR, renewal.DIR);
// A status line from a session heard from this recently carries current figures.
const STATUS_FRESH_MS = 2 * 60 * 1000;

// Look for a new version when the widget starts, and then this often: it
// starts with Windows and may go on running for weeks.
const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000;

let win = null;
let ownerWin = null; // invisible owner window, see createWindow
let tray = null;
let server = null;
let settingsWin = null;
let config = Object.assign({}, DEFAULTS);
// session_id -> what it is doing and which process it is (lib/sessions.js: blank)
const sessions = new Map();
// session_id -> when syncSessions dropped it (guards against a wrong pid flapping)
const reaped = new Map();
// session_id -> when the user took it off the widget (lib/dismiss.js)
let dismissed = new Map();
// session_id -> the session as it was when it was, for taking that back
const removed = new Map();

// ---------------------------------------------------------------- config/state

function clampInt(v, lo, hi, dflt) {
  v = Math.round(Number(v));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
}

function loadConfig() {
  config = Object.assign({}, DEFAULTS, readJson(CONFIG_PATH) || {});
  config.port = clampInt(config.port, 1024, 65535, DEFAULTS.port);
  config.sizePct = clampInt(config.sizePct, SIZE_MIN, SIZE_MAX, DEFAULTS.sizePct);
  config.pruneHours = clampInt(config.pruneHours, 1, 168, DEFAULTS.pruneHours);
  config.notifyAfterSec = clampInt(config.notifyAfterSec, 0, 3600, DEFAULTS.notifyAfterSec);
  config.statusLine = config.statusLine !== false;
  config.usageRenew = config.usageRenew !== false;
  config.answer = config.answer !== false;
  config.snoozeUntil = Number.isFinite(config.snoozeUntil) ? Math.min(config.snoozeUntil, Date.now() + SNOOZE_MS) : 0;
  config.shortcut = shortcutOf(config.shortcut, DEFAULTS.shortcut);
}

function saveConfig() {
  try {
    writeJson(CONFIG_PATH, config);
  } catch {}
}

// design units (see renderer/geometry.js) to screen px
function scale() {
  return config.sizePct / 100;
}

// the window, in screen px
function winSize() {
  return { width: Math.round(G.WINDOW_W * scale()), height: Math.round(G.WINDOW_H * scale()) };
}

function loadSessions() {
  const saved = readJson(STATE_PATH);
  dismissed = dismissLib.restore(saved && saved.dismissed, Date.now());
  if (saved && Array.isArray(saved.sessions)) {
    const now = Date.now();
    for (const [id, r] of saved.sessions) {
      if (dismissed.has(id)) continue;
      const s = sessionLib.restore(r, now);
      if (!s || (!s.pid && now - s.lastEvent > RESTORE_UNVERIFIED_MS)) continue;
      sessions.set(id, s);
    }
    pruneSessions();
  }
}

let persistTimer = null;
function persistSessions() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const kept = [...sessions].map(([id, s]) => [id, sessionLib.serialize(s)]);
    try {
      writeJson(STATE_PATH, { sessions: kept, dismissed: [...dismissed] });
    } catch {}
  }, 400);
}

// ---------------------------------------------------------------- aggregation

const LAMP_LABELS = {
  off: 'No Claude sessions',
  ready: 'Claude is ready',
  working: 'Claude is working…',
  failed: 'Claude stopped on an error',
  permission: 'Claude needs you!',
};

function folderName(cwd) {
  return (cwd && path.basename(cwd)) || null;
}

// What each session is called in the widget and in notifications: the name
// given with /rename if there is one, else the project folder. Two sessions in
// the same folder would read alike, so those show the registry's own names
// instead (e.g. alex-obsidian-e7 and alex-obsidian-ec).
function sessionLabels() {
  const base = new Map();
  for (const [id, s] of sessions) {
    const chosen = Boolean(s.name && s.nameSource && s.nameSource !== 'derived');
    base.set(id, { chosen, label: chosen ? s.name : folderName(s.cwd) || s.name || `session ${id.slice(0, 8)}` });
  }
  const count = new Map();
  for (const b of base.values()) count.set(b.label, (count.get(b.label) || 0) + 1);
  const labels = new Map();
  for (const [id, b] of base) {
    const s = sessions.get(id);
    let label = b.label;
    if (count.get(label) > 1 && !b.chosen) label = s.name && s.name !== label ? s.name : `${label} · ${id.slice(0, 4)}`;
    labels.set(id, label);
  }
  return labels;
}

function sessionList() {
  const labels = sessionLabels();
  return [...sessions]
    .map(([id, s]) => sessionLib.view(id, s, labels.get(id)))
    .sort((a, b) => a.rank - b.rank || a.since - b.since);
}

// One-shot Clawd reaction in the widget ('done' -> hop, 'flinch').
function react(type) {
  if (win && !win.isDestroyed()) win.webContents.send('react', { type });
}

function pushState() {
  const lamp = sessionLib.lamp(sessions.values());
  if (win && !win.isDestroyed()) {
    win.webContents.send('state', { lamp, sessions: sessionList() });
  }
  if (tray) {
    const n = sessions.size;
    const suffix = n ? ` (${n} session${n === 1 ? '' : 's'})` : '';
    const quiet = snoozed() ? `\nNotifications snoozed until ${clockTime(config.snoozeUntil)}` : '';
    tray.setToolTip(`Clawd — ${LAMP_LABELS[lamp]}${suffix}${quiet}`);
    showOnTray(lamp);
  }
  letClicksPass();
  sweepAsks();
  updateToasts();
  scheduleTimes();
}

// The window takes the mouse only while the pointer is on the widget. The rest
// of it is unseen and far larger, and lies over whatever the user is working
// in, which is to have its clicks and its wheel. Windows cannot be left to see
// to that by the window being transparent there: from Windows 11 22H2 Chromium
// draws a window in a way that has all of it take the mouse, and before that
// setIgnoreMouseEvents(false) has the same effect until it is next drawn.
//
// Clicks pass through an idle widget as well if the user wants that, but only
// while it is a lamp: an open panel takes them, or its buttons would be dead.
//
// (The mouse's moves are not asked to be forwarded meanwhile. watchHover does
// without, and it would have every move, anywhere on the computer, wait for
// this process.)
let clicksPass = false; // as the window was last told

function letClicksPass() {
  if (!win || win.isDestroyed()) return;
  const lamp = sessionLib.lamp(sessions.values());
  const idle = lamp === 'ready' || lamp === 'off';
  const pass = !hovered || Boolean(idle && config.clickThroughIdle && !live.open);
  if (pass === clicksPass) return;
  clicksPass = pass;
  win.setIgnoreMouseEvents(pass);
  // Either way it changes a style that, before 22H2, takes what is drawn with
  // it until the window is drawn again.
  win.webContents.invalidate();
}

// Some of what a session is doing changes only by time passing (its subagents
// are done and nothing has woken it): come back when the first of those is due.
let timesTimer = null;
function scheduleTimes() {
  clearTimeout(timesTimer);
  timesTimer = null;
  const due = [...sessions.values()].map(sessionLib.nextTime).filter(Boolean);
  if (!due.length) return;
  timesTimer = setTimeout(() => {
    const reg = readSessionRegistry();
    const now = Date.now();
    let changed = false;
    for (const [id, s] of sessions) if (passTime(id, s, reg.byId.get(id), now)) changed = true;
    if (changed) persistSessions();
    pushState();
  }, Math.max(50, Math.min(...due) - Date.now() + 50));
}

function passTime(id, s, rec, now) {
  const says = rec ? registry.stateOf(rec) : null;
  const r = sessionLib.onTime(s, now, says === null ? null : says === 'working');
  if (!r) return false;
  livenessLog(`time ${String(id).slice(0, 8)} -> ${s.state}`);
  if (r.react) react(r.react);
  return true;
}

// pruneHours is the fallback for sessions the liveness sync can't vouch for.
// An idle session sends no hooks, so judging a live process by its last event
// would drop it every pruneHours, only for the next sync to rediscover it.
function pruneSessions() {
  const cutoff = Date.now() - config.pruneHours * 60 * 60 * 1000;
  let changed = dismissLib.prune(dismissed, Date.now());
  for (const [id, s] of sessions) {
    if (s.pid) continue;
    if (!s.lastEvent || s.lastEvent < cutoff) {
      sessions.delete(id);
      changed = true;
    }
  }
  if (changed) {
    persistSessions();
    pushState();
  }
}

// ---------------------------------------------------------------- hook events

// ---- permission prompts that can be answered from the panel

const asks = new Map(); // which one -> { res, timer }
let askCount = 0;

// Only a session with someone at it: a run in a script (claude -p) would wait
// for an answer where it used to be refused at once, and hang. Nor a question
// or a plan, which want more of an answer than yes or no.
function canAsk(payload) {
  if (!config.answer || sessionLib.waitKindOf(payload.tool_name) !== 'permission') return false;
  const rec = registryNow().byId.get(payload.session_id);
  return Boolean(rec && rec.entrypoint && !/^sdk/.test(rec.entrypoint));
}

// Keep a hook's request open until there is an answer to give it.
function holdAsk(res, payload) {
  const ask = `q${(askCount += 1)}`;
  const timer = setTimeout(() => letGo(ask), payload.agent_id ? ASK_HOLD_AGENT_MS : ASK_HOLD_MS);
  asks.set(ask, { res, timer });
  // closed from the other end: it has been answered in the session's own window
  res.on('close', () => {
    if (!asks.has(ask)) return;
    clearTimeout(timer);
    asks.delete(ask);
    settleAsk(ask);
  });
  return ask;
}

function endAsk(ask, decision) {
  const held = asks.get(ask);
  if (!held) return false;
  clearTimeout(held.timer);
  asks.delete(ask);
  held.res.statusCode = decision ? 200 : 204;
  held.res.setHeader('Content-Type', 'application/json');
  held.res.end(decision ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }) : undefined);
  return true;
}

function settleAsk(ask) {
  const now = Date.now();
  let changed = false;
  for (const s of sessions.values()) if (sessionLib.answered(s, ask, now)) changed = true;
  if (!changed) return;
  persistSessions();
  pushState();
}

// It goes on waiting, in its own window only.
function letGo(ask) {
  if (!endAsk(ask, null)) return;
  for (const s of sessions.values()) sessionLib.unask(s, ask);
  pushState();
}

function answerAsk(ask, allow) {
  if (!endAsk(ask, allow ? { behavior: 'allow' } : { behavior: 'deny', message: DENIED })) return;
  livenessLog(`${allow ? 'allowed' : 'denied'} ${ask} from the panel`);
  settleAsk(ask);
}

// Those whose wait is over some other way (the turn ended, the session was
// taken off the widget) are not kept waiting.
function sweepAsks() {
  if (!asks.size) return;
  const open = new Set([...sessions.values()].flatMap(sessionLib.openAsks));
  for (const ask of [...asks.keys()]) if (!open.has(ask)) endAsk(ask, null);
}

function handleEvent(event, payload, ask) {
  // without a session id there is nothing to file the event under; a made-up
  // id would be a session no process backs, holding the light for pruneHours
  const id = payload && typeof payload.session_id === 'string' && payload.session_id;
  if (!id) return;
  // our own run of Claude Code (it loads no hooks; a version that did would land here)
  if (renewal.isRunDir(payload.cwd, RENEW_DIR, process.platform)) return;
  // a session the user took off the widget stays off until it is put to use
  if (dismissed.has(id)) {
    if (!dismissLib.wakes(event, payload, sessionLib.BLOCKED)) {
      if (event !== 'SessionEnd') return;
    }
    dismissed.delete(id);
    persistSessions();
  }
  if (event === 'SessionEnd') {
    if (!sessions.delete(id)) return;
    persistSessions();
    pushState();
    return;
  }
  const now = Date.now();
  const known = sessions.get(id) || null;
  const r = sessionLib.onEvent(known, event, payload, now, ask);
  if (!r) return;
  const s = r.session;
  if (!known) {
    sessions.set(id, s);
    if (reaped.has(id)) {
      // an id we just declared dead is still sending events: its recorded process
      // was wrong, so never track a pid for it again (pruneHours still applies)
      if (now - reaped.get(id) < REAP_GUARD_MS) s.noPid = true;
      reaped.delete(id);
    }
  }
  if (!s.pid && !s.noPid) identifySession(id);
  noteContext(id, s, event, payload);
  persistSessions();
  pushState();
  if (r.react) react(r.react);
  if (r.usage) refreshUsage('stop'); // the turn has moved the figures only the endpoint has
}

// ------------------------------------------------------------------- context

// How full a session's context is (lib/context.js). A terminal session's
// status line says; for any other, its transcript does.
const contextReads = new Map(); // session_id -> { file, at, busy, size }

function noteContext(id, s, event, payload) {
  const said = contextLib.fromHook(payload);
  const read = contextReads.get(id) || { file: null, at: 0, busy: false };
  contextReads.set(id, read);
  // (only ever one of Claude Code's own transcripts, whatever the event says)
  const file = typeof payload.transcript_path === 'string' ? path.resolve(payload.transcript_path) : null;
  if (file && file.endsWith('.jsonl') && file.startsWith(CLAUDE_PROJECTS + path.sep)) read.file = file;
  if (said) {
    const c = Object.assign({ model: null, percent: null, tokens: null, size: null }, s.context);
    if (said.size) c.size = said.size;
    if (said.model) c.model = said.model;
    if (!c.exact) c.percent = contextLib.percentOf(c.tokens, c.size);
    s.context = c;
  }
  if (event === 'Stop' || Date.now() - read.at >= CONTEXT_SPACING_MS) readContext(id);
}

async function readContext(id) {
  const read = contextReads.get(id);
  const s = sessions.get(id);
  if (!read || !s || read.busy || (s.context && s.context.exact)) return;
  read.busy = true;
  read.at = Date.now();
  try {
    if (!read.file) read.file = await findTranscript(id);
    const found = read.file && (await lastReply(read.file));
    if (!found || sessions.get(id) !== s || (s.context && s.context.exact)) return;
    const c = Object.assign({ model: null, size: null }, s.context, { tokens: found.tokens });
    if (found.model) c.model = found.model;
    c.percent = contextLib.percentOf(c.tokens, c.size);
    if (JSON.stringify(c) === JSON.stringify(s.context)) return;
    s.context = c;
    pushState();
  } catch (err) {
    // (one that is not there yet is written with the first reply)
    if (!err || err.code !== 'ENOENT') livenessLog(`context: ${String(id).slice(0, 8)} could not be read (${err && err.message})`);
  } finally {
    read.busy = false;
  }
}

// projects/<project>/<session id>.jsonl, for a session no hook has named one for
async function findTranscript(id) {
  if (!/^[\w-]+$/.test(id)) return null;
  for (const dir of await fs.promises.readdir(CLAUDE_PROJECTS).catch(() => [])) {
    const file = path.join(CLAUDE_PROJECTS, dir, `${id}.jsonl`);
    if (await fs.promises.stat(file).then(() => true, () => false)) return file;
  }
  return null;
}

async function lastReply(file) {
  const f = await fs.promises.open(file, 'r');
  try {
    const { size } = await f.stat();
    // one enormous tool result may be all that the first look takes in
    for (let want = TAIL_BYTES; ; want *= 4) {
      const take = Math.min(size, want);
      const buf = Buffer.alloc(take);
      const { bytesRead } = await f.read(buf, 0, take, size - take);
      const found = contextLib.fromTranscript(buf.toString('utf8', 0, bytesRead));
      if (found || take === size || want >= TAIL_MAX_BYTES) return found;
    }
  } finally {
    await f.close();
  }
}

const MAX_BODY = 1024 * 1024;

// Hooks post with curl, which sends no Origin header and names 127.0.0.1 as
// the host. A browser always sends Origin on a cross-site POST, and a
// DNS-rebinding page arrives under its own host name, so refusing both keeps
// web pages from feeding the widget fake sessions.
function fromHook(req) {
  const host = String(req.headers.host || '').toLowerCase();
  return (
    req.headers.origin === undefined &&
    (host === `127.0.0.1:${config.port}` || host === `localhost:${config.port}`)
  );
}

// Claude Code puts these fields at the start of every hook payload, ahead of
// the tool input and output, so they can still be read from a payload too big
// to keep whole (a Write of a large file, say).
const HEAD_FIELDS = ['session_id', 'cwd', 'agent_id', 'agent_type', 'tool_name', 'notification_type', 'source', 'error'];

function salvagePayload(text) {
  const head = text.slice(0, 64 * 1024);
  const payload = {};
  for (const key of HEAD_FIELDS) {
    const m = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(head);
    if (!m) continue;
    try {
      payload[key] = JSON.parse(m[1]);
    } catch {}
  }
  return payload;
}

function startServer() {
  server = http.createServer((req, res) => {
    const url = req.url || '';
    // (/ask: the hook is prepared to wait for an answer)
    const match = /^\/claude-stoplight\/event\/([A-Za-z]+)(\/ask)?$/.exec(url);
    const fromStatusLine = url === statusline.ROUTE;
    if ((!match && !fromStatusLine) || req.method !== 'POST') {
      res.statusCode = 404;
      res.end();
      return;
    }
    if (!fromHook(req)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    req.setEncoding('utf8');
    let body = '';
    let truncated = false;
    req.on('data', (chunk) => {
      if (body.length < MAX_BODY) body += chunk;
      else truncated = true;
    });
    req.on('end', () => {
      let payload = null;
      if (!truncated) {
        try {
          payload = JSON.parse(body);
        } catch {}
      }
      if (fromStatusLine) {
        // the status line command prints whatever comes back, so nothing does
        try {
          if (payload && typeof payload === 'object') handleStatusLine(payload);
        } catch {}
        res.statusCode = 204;
        res.end();
        return;
      }
      if (!payload || typeof payload !== 'object') payload = salvagePayload(body);
      const ask = match[2] && canAsk(payload) ? holdAsk(res, payload) : null;
      try {
        handleEvent(match[1], payload, ask);
      } catch (err) {
        livenessLog(`event ${match[1]}: ${err && err.message}`);
      }
      if (ask) {
        sweepAsks(); // in case nothing came of it
        return;
      }
      // what a hook that waits prints is read as its answer: it gets nothing
      res.statusCode = match[2] ? 204 : 200;
      res.end(match[2] ? undefined : 'ok');
    });
    req.on('error', () => {});
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      dialog.showErrorBox(
        'Clawd',
        `Port ${config.port} is already in use, so hook events can't be received.\n` +
          `Pick a different port in Settings (tray menu) and hooks will be reinstalled automatically.`
      );
    } else {
      livenessLog(`server error: ${err && err.message}`);
    }
  });
  server.listen(config.port, '127.0.0.1');
}

function restartServer() {
  try {
    if (server) server.close();
  } catch {}
  startServer();
}

// ---------------------------------------------------------------- liveness

// Small diagnostic trail for the session machinery (each discovery, pid
// attach and drop), since none of it is visible from the widget itself.
const LIVENESS_LOG = path.join(DATA_DIR, 'liveness.log');
function livenessLog(msg) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    try {
      if (fs.statSync(LIVENESS_LOG).size > 256 * 1024) fs.unlinkSync(LIVENESS_LOG);
    } catch {}
    fs.appendFileSync(LIVENESS_LOG, `${new Date().toISOString()} ${msg}\n`);
  } catch {}
}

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

// Claude Code's process registry: ~/.claude/sessions/<pid>.json, one file per
// running process, rewritten when its session id or idle/busy status changes
// and removed when the process exits normally.
function readSessionRegistry() {
  const byId = new Map();
  const byPid = new Map();
  let names = [];
  try {
    names = fs.readdirSync(CLAUDE_SESSIONS_DIR);
  } catch {
    return { byId, byPid };
  }
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    const j = readJson(path.join(CLAUDE_SESSIONS_DIR, name));
    if (!j || typeof j.sessionId !== 'string' || !Number.isInteger(j.pid) || j.pid <= 0) continue;
    const rec = {
      id: j.sessionId,
      pid: j.pid,
      cwd: typeof j.cwd === 'string' && j.cwd ? j.cwd : null,
      startedAt: typeof j.startedAt === 'number' ? j.startedAt : null,
      pstart: process.platform === 'win32' ? filetimeToMs(j.procStart) : null, // (another clock elsewhere)
      status: typeof j.status === 'string' ? j.status : null,
      statusAt: typeof j.statusUpdatedAt === 'number' ? j.statusUpdatedAt : null,
      entrypoint: typeof j.entrypoint === 'string' ? j.entrypoint : null, // what it was started from
      waitingFor: typeof j.waitingFor === 'string' ? j.waitingFor : null,
      name: typeof j.name === 'string' && j.name.trim() ? j.name.trim() : null,
      nameSource: typeof j.nameSource === 'string' ? j.nameSource : null,
    };
    byId.set(rec.id, rec);
    byPid.set(rec.pid, rec);
  }
  return { byId, byPid };
}

function attachProcess(id, s, rec) {
  s.pid = rec.pid;
  s.pstart = rec.pstart;
  s.pname = names.get(rec.pid) || null;
  if (!s.cwd && rec.cwd) s.cwd = rec.cwd;
  applyRegistryName(s, rec);
  livenessLog(`attach ${String(id).slice(0, 8)} pid=${rec.pid}`);
}

// The session's name in the registry: derived from the folder at first, then
// whatever /rename sets. Returns true when it changed.
function applyRegistryName(s, rec) {
  if (!rec.name || (s.name === rec.name && s.nameSource === rec.nameSource)) return false;
  s.name = rec.name;
  s.nameSource = rec.nameSource;
  return true;
}

// Attach the registry's process to a session we just heard from. Hooks can
// arrive several times a second, so the registry read is cached briefly.
let registryCache = null; // { at, reg }
function registryNow() {
  const now = Date.now();
  if (!registryCache || now - registryCache.at > 1000) {
    registryCache = { at: now, reg: readSessionRegistry() };
  }
  return registryCache.reg;
}

function identifySession(id) {
  const s = sessions.get(id);
  if (!s || s.pid || s.noPid) return;
  const rec = registryNow().byId.get(id);
  if (rec) attachProcess(id, s, rec);
}

// Is there a process with this id? Signal 0 is only the question.
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // there, and not ours to signal
  }
}

let names = new Map(); // pid -> the program's name, when last listed
let namesAt = 0;

// The names are listed when the list has grown old, or a session's process is
// not on it (see NAMES_AGE_MS).
function refreshNames() {
  const age = Date.now() - namesAt;
  const pids = [...sessions.values()].map((s) => s.pid).filter(Boolean);
  if (!desk.available || !pids.length || age < NAMES_SPACING_MS) return false;
  if (age < NAMES_AGE_MS && pids.every((pid) => names.has(pid))) return false;
  namesAt = Date.now();
  names = new Map([...desk.processes()].map(([pid, p]) => [pid, p.name]));
  return true;
}

// Reconcile our sessions with the registry and the processes behind it:
//  - drop a session whose process is gone (the same pid under a different image
//    name means the pid was recycled; a process that started before the current
//    boot cannot be alive — its pid survived in state.json across a reboot) or
//    whose process has moved on to another session id (/clear, /resume);
//  - add live registry sessions we have never heard from (already running, or
//    sitting idle, when the widget started), in the state the registry gives;
//  - attach pids to sessions that still lack one;
//  - correct what a missed hook left behind, and follow dialogs: Claude Code
//    marks a session `waiting` while a permission prompt or a question is up
//    and flips it back the moment it is answered, so the lamp turns from red
//    as soon as a prompt is approved instead of at the next hook event (which,
//    for a long command, is only when it finishes). lib/registry.js decides.
let settleTimer = null; // a sync for records too new to judge
function syncSessions() {
  try {
    reconcileSessions();
    if (refreshNames()) reconcileSessions();
  } catch (err) {
    livenessLog(`sync failed: ${err && err.message}`);
  }
}

function reconcileSessions() {
  const reg = readSessionRegistry();
  const now = Date.now();
  registryCache = { at: now, reg };
  const bootTime = now - os.uptime() * 1000;
  let changed = false;
  const alive = (pid, pname, pstart) =>
    running(pid) && !(pname && names.has(pid) && names.get(pid) !== pname) && !(pstart && pstart < bootTime - 5000);
  for (const [id, s] of [...sessions]) {
    const rec = reg.byId.get(id);
    const short = String(id).slice(0, 8);
    if (!s.pid && !s.noPid && rec) {
      attachProcess(id, s, rec);
      changed = true;
    }
    if (s.pid) {
      if (!s.pname && names.has(s.pid)) {
        s.pname = names.get(s.pid);
        changed = true;
      }
      const other = reg.byPid.get(s.pid);
      const replaced = Boolean(other && other.id !== id);
      if (replaced || !alive(s.pid, s.pname, s.pstart)) {
        livenessLog(
          `drop ${short} pid=${s.pid} was=${s.pname || '?'}` + (replaced ? ` (process moved on to ${other.id.slice(0, 8)})` : '')
        );
        sessions.delete(id);
        reaped.set(id, now);
        changed = true;
        continue;
      }
    }
    if (!rec) continue;
    if (applyRegistryName(s, rec)) changed = true;
    const fix = registry.dialog(s, rec) || registry.drift(s, rec, now);
    if (fix) {
      const was = s.state;
      sessionLib.correct(s, fix, now);
      livenessLog(`drift ${short} ${was} -> ${s.state} (registry ${rec.status}${rec.waitingFor ? `: ${rec.waitingFor}` : ''})`);
      changed = true;
    }
    if (passTime(id, s, rec, now)) changed = true;
  }
  let holdFor = 0; // until the first of the records held back below is old enough
  for (const rec of reg.byId.values()) {
    if (sessions.has(rec.id) || !alive(rec.pid, null, rec.pstart)) continue;
    if (reaped.has(rec.id) && now - reaped.get(rec.id) < REAP_GUARD_MS) continue;
    // one the user took off the widget is not found again for being alive,
    // only for having been put back to work
    if (dismissed.has(rec.id)) {
      if (!dismissLib.activeSince(rec, dismissed.get(rec.id))) continue;
      dismissed.delete(rec.id);
    }
    // Claude Code being run to renew its sign-in is in the registry for the
    // second it takes, like any other; it is not a session
    if (renewal.isRunDir(rec.cwd, RENEW_DIR, process.platform)) continue;
    const found = registry.discover(rec, now);
    if (found.hold) {
      holdFor = holdFor ? Math.min(holdFor, found.hold) : found.hold;
      continue;
    }
    sessions.set(
      rec.id,
      Object.assign(sessionLib.blank(now), found, {
        cwd: rec.cwd,
        name: rec.name,
        nameSource: rec.nameSource,
        pid: rec.pid,
        pname: names.get(rec.pid) || null,
        pstart: rec.pstart,
      })
    );
    livenessLog(`discover ${rec.id.slice(0, 8)} pid=${rec.pid} status=${rec.status || '?'}`);
    contextReads.set(rec.id, { file: null, at: 0, busy: false });
    readContext(rec.id);
    changed = true;
  }
  // A record held back gets no second look from the folder watcher unless its
  // file changes again, so come back for it instead of leaving it to the timer.
  clearTimeout(settleTimer);
  if (holdFor) settleTimer = setTimeout(syncSessions, holdFor);
  if (changed) {
    persistSessions();
    pushState();
  }
}

// Sync soon after the registry folder changes (a session starts, ends, or
// flips between idle and busy), so the light follows within a second.
let watchTimer = null;
function watchSessionsDir() {
  try {
    fs.mkdirSync(CLAUDE_SESSIONS_DIR, { recursive: true });
    const w = fs.watch(CLAUDE_SESSIONS_DIR, { persistent: false }, () => {
      clearTimeout(watchTimer);
      watchTimer = setTimeout(syncSessions, SYNC_DEBOUNCE_MS);
    });
    w.on('error', (err) => livenessLog(`watch error: ${err && err.message}`));
  } catch (err) {
    livenessLog(`watch failed: ${err && err.message}`);
  }
}

// ---------------------------------------------------------------- hooks install

function hookCommand(event) {
  // This one may be answered from the panel, so what comes back is passed on,
  // and it waits for it. With the widget not running it still fails at once,
  // and if the widget goes away it ends with nothing said, which is no answer.
  if (event === 'PermissionRequest' && config.answer) {
    return (
      `curl.exe -s -f --connect-timeout 1 -m ${ASK_HOOK_SEC} -X POST --data-binary "@-" ` +
      `http://127.0.0.1:${config.port}/claude-stoplight/event/${event}/ask ; exit 0`
    );
  }
  return (
    `curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" ` +
    `http://127.0.0.1:${config.port}/claude-stoplight/event/${event} ; exit 0`
  );
}

// The settings.json entry for one of HOOK_EVENTS.
function hookEntry({ event, matcher, async }) {
  const waits = event === 'PermissionRequest' && config.answer;
  const hook = { type: 'command', command: hookCommand(event), timeout: waits ? ASK_HOOK_SEC : 5 };
  if (async) hook.async = true;
  return matcher ? { matcher, hooks: [hook] } : { hooks: [hook] };
}

function isOurs(group) {
  return (group.hooks || []).some(
    (h) => typeof h.command === 'string' && h.command.includes(MARKER)
  );
}

// Field by field rather than as text: Claude Code may reorder the keys when it
// rewrites settings.json.
function isCurrentEntry(group, spec) {
  const want = hookEntry(spec);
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

function hooksInstalled() {
  const settings = readJson(CLAUDE_SETTINGS);
  if (!settings || !settings.hooks) return false;
  return Object.values(settings.hooks).some(
    (groups) => Array.isArray(groups) && groups.some(isOurs)
  );
}

// true when every event we subscribe to carries exactly the hook installHooks
// writes now (an older install may predate some events, the async tool hooks,
// or a port change)
function hooksComplete() {
  const settings = readJson(CLAUDE_SETTINGS);
  if (!settings || !settings.hooks) return false;
  return HOOK_EVENTS.every((spec) => {
    const groups = settings.hooks[spec.event];
    const ours = Array.isArray(groups) ? groups.filter(isOurs) : [];
    return ours.length === 1 && isCurrentEntry(ours[0], spec);
  });
}

// a timestamped copy beside settings.json, before each change we make to it
function backupClaudeSettings() {
  try {
    fs.copyFileSync(CLAUDE_SETTINGS, `${CLAUDE_SETTINGS}.backup-stoplight-${Date.now()}`);
  } catch {}
}

function installHooks(interactive) {
  let settings = {};
  if (fs.existsSync(CLAUDE_SETTINGS)) {
    settings = readJson(CLAUDE_SETTINGS);
    if (settings === null) {
      dialog.showErrorBox(
        'Clawd',
        `${CLAUDE_SETTINGS} could not be parsed as JSON, so hooks were NOT installed. ` +
          `Fix the file and use "Install Claude Code hooks" in the tray menu.`
      );
      return false;
    }
    backupClaudeSettings();
  }
  settings.hooks = settings.hooks || {};
  for (const spec of HOOK_EVENTS) {
    const groups = settings.hooks[spec.event] || [];
    // drop any stale entries of ours (e.g. old port), then add the current one
    settings.hooks[spec.event] = groups.filter((g) => !isOurs(g)).concat(hookEntry(spec));
  }
  try {
    writeJson(CLAUDE_SETTINGS, settings);
  } catch (err) {
    dialog.showErrorBox('Clawd', `Could not write ${CLAUDE_SETTINGS}: ${err.message}`);
    return false;
  }
  if (interactive) {
    dialog.showMessageBox({
      type: 'info',
      title: 'Clawd',
      message: 'Claude Code hooks installed.',
      detail:
        'Claude Code sessions will now report their status to the widget. ' +
        'Sessions already running normally pick the new hooks up by themselves; restart one if it does not.',
    });
  }
  return true;
}

function removeHooks(interactive) {
  const settings = readJson(CLAUDE_SETTINGS);
  if (!settings || !settings.hooks) return;
  backupClaudeSettings();
  for (const event of Object.keys(settings.hooks)) {
    if (!Array.isArray(settings.hooks[event])) continue;
    settings.hooks[event] = settings.hooks[event].filter((g) => !isOurs(g));
    if (settings.hooks[event].length === 0) delete settings.hooks[event];
  }
  try {
    writeJson(CLAUDE_SETTINGS, settings);
  } catch (err) {
    dialog.showErrorBox('Clawd', `Could not write ${CLAUDE_SETTINGS}: ${err.message}`);
    return;
  }
  if (interactive) {
    dialog.showMessageBox({
      type: 'info',
      title: 'Clawd',
      message: 'Claude Code hooks removed.',
      detail: 'Claude Code will no longer report anything to the widget.',
    });
  }
}

// ---------------------------------------------------------------- window/tray

// Multi-size ICO: on Windows Electron loads the frame matching the size it is
// asked for (tray = small icon, window = large icon), so the pixel art stays
// crisp at every DPI instead of being resampled from one bitmap.
function iconImage() {
  return nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.ico'));
}

// On the tray, the lamp itself: its colour, and a shape for each state so that
// it does not rest on colour alone (scripts/make-icon.js draws them).
const trayImages = new Map();
let trayShows = '';

function showOnTray(lamp) {
  if (lamp === trayShows) return;
  trayShows = lamp;
  if (!trayImages.has(lamp)) trayImages.set(lamp, nativeImage.createFromPath(path.join(__dirname, 'build', `tray-${lamp}.ico`)));
  tray.setImage(trayImages.get(lamp));
}

// The lamp sits in whichever corner of the window is nearest the screen's, and
// the panel opens away from that corner. What is remembered is the lamp, not
// the window: config.lamp is its centre on screen, config.corner is which
// quarter of its display it is in ('br', 'bl', 'tr', 'tl': the window's corner
// that holds it), and config.dock records which screen edges the window was
// left against, so it keeps hugging them when the work area changes (taskbar
// set to auto-hide, resized, moved...).
let corner = 'br';

// the lamp's centre, from the window's top-left
function lampOffset(c) {
  const { width, height } = winSize();
  const inset = Math.round(G.LAMP_INSET * scale());
  return { x: c[1] === 'l' ? inset : width - inset, y: c[0] === 't' ? inset : height - inset };
}

function windowAt(lamp, c) {
  const o = lampOffset(c);
  return { x: Math.round(lamp.x - o.x), y: Math.round(lamp.y - o.y) };
}

function lampAt(pos, c) {
  const o = lampOffset(c);
  return { x: pos.x + o.x, y: pos.y + o.y };
}

function workAreaAt(point) {
  return screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea;
}

// Which quarter of its display the lamp is in. A docked edge decides its own
// axis, so a window against the right edge always opens to the left.
function cornerFor(lamp, dock) {
  const a = workAreaAt(lamp);
  const d = dock || {};
  const v = Boolean(d.top) !== Boolean(d.bottom) ? (d.top ? 't' : 'b') : lamp.y < a.y + a.height / 2 ? 't' : 'b';
  const h = Boolean(d.left) !== Boolean(d.right) ? (d.left ? 'l' : 'r') : lamp.x < a.x + a.width / 2 ? 'l' : 'r';
  return v + h;
}

// keep the whole window inside a work area
function clampTo(a, p, c) {
  const { width, height } = winSize();
  // (on a display smaller than the window, the lamp's corner is the one kept)
  const fit = (v, from, room, size, far) => (size > room ? (far ? from + room - size : from) : Math.min(Math.max(v, from), from + room - size));
  return {
    x: Math.round(fit(p.x, a.x, a.width, width, c[1] === 'r')),
    y: Math.round(fit(p.y, a.y, a.height, height, c[0] === 'b')),
  };
}

// Which work-area edges a rectangle touches.
function dockOf(a, r, tol) {
  return {
    left: Math.abs(r.x - a.x) <= tol,
    right: Math.abs(r.x + r.width - (a.x + a.width)) <= tol,
    top: Math.abs(r.y - a.y) <= tol,
    bottom: Math.abs(r.y + r.height - (a.y + a.height)) <= tol,
  };
}

// Which edges the window is docked to. Only the two beside the lamp count:
// on a small display the window's far edge can reach the opposite side of
// the work area, and a dock recorded there would carry the lamp across the
// screen the next time the window is placed.
function dockFor(a, p, tol, c) {
  return lampSide(dockOf(a, Object.assign({ x: p.x, y: p.y }, winSize()), tol), c);
}

function lampSide(dock, c) {
  return {
    left: Boolean(dock.left) && c[1] === 'l',
    right: Boolean(dock.right) && c[1] === 'r',
    top: Boolean(dock.top) && c[0] === 't',
    bottom: Boolean(dock.bottom) && c[0] === 'b',
  };
}

// Snap the docked edges to the work area, then clamp.
function applyDock(a, p, dock, c) {
  const { width, height } = winSize();
  let { x, y } = p;
  if (dock) {
    if (dock.left) x = a.x;
    if (dock.right) x = a.x + a.width - width;
    if (dock.top) y = a.y;
    if (dock.bottom) y = a.y + a.height - height;
  }
  return clampTo(a, { x, y }, c);
}

// Where the window goes for a lamp at this point.
function place(lamp, dock) {
  const a = workAreaAt(lamp);
  const c = cornerFor(lamp, dock);
  return { pos: applyDock(a, windowAt(lamp, c), dock, c), corner: c };
}

function defaultLamp() {
  const a = screen.getPrimaryDisplay().workArea;
  const { width, height } = winSize();
  config.dock = { left: false, right: true, top: false, bottom: true };
  return lampAt({ x: a.x + a.width - width, y: a.y + a.height - height }, 'br');
}

// Versions up to 1.3 stored config.x/y: the top-left of a 264 x 124 widget
// drawn at 70%. The lamp goes to the corner of that rectangle nearest the
// screen's, so the widget stays where it was put.
function migrateLamp() {
  const { x, y } = config;
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  const k = 0.7 * scale();
  const old = { x, y, width: Math.round(264 * k), height: Math.round(124 * k) };
  const centre = { x: old.x + old.width / 2, y: old.y + old.height / 2 };
  // a position saved before docking existed: a widget left near an edge was
  // meant to sit on it (typically on top of a taskbar that has since been hidden)
  if (!config.dock) config.dock = dockOf(workAreaAt(centre), old, DOCK_MIGRATE_TOL);
  const c = cornerFor(centre, config.dock);
  config.dock = lampSide(config.dock, c);
  const { width, height } = winSize();
  const pos = { x: c[1] === 'l' ? old.x : old.x + old.width - width, y: c[0] === 't' ? old.y : old.y + old.height - height };
  delete config.x;
  delete config.y;
  return lampAt(pos, c);
}

function validPoint(p) {
  return Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y));
}

// The window's position from config; sets `corner` to match.
function restorePosition() {
  if (!validPoint(config.lamp)) {
    config.lamp = migrateLamp() || defaultLamp();
    saveConfig();
  }
  const p = place(config.lamp, config.dock);
  corner = p.corner;
  return p.pos;
}

let suppressMoveSave = false;

function moveWindow(pos) {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const size = winSize();
  if (pos.x === b.x && pos.y === b.y && b.width === size.width && b.height === size.height) return;
  suppressMoveSave = true;
  win.setBounds(Object.assign({ x: pos.x, y: pos.y }, size));
  setTimeout(() => {
    suppressMoveSave = false;
  }, 250);
}

// Re-place the window from config (used when displays or work areas change).
// config.lamp is left as it is: a display that was unplugged may come back.
let placeTimer = null;
function replaceWindow() {
  clearTimeout(placeTimer);
  placeTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    const was = corner;
    moveWindow(restorePosition());
    if (corner !== was) sendConfigToWidget();
  }, 150);
}

// The window has been dragged somewhere. What the user moved is the lamp, so
// where it was let go decides which quarter of the display it is in, and with
// it which way the panel opens; then the window is brought back on screen round
// it. (The window is much taller than the lamp: dragged to the top of the
// screen from the bottom, most of it hangs off the top, and Windows may push it
// back down as it is let go. `dragged` is where it was before that.)
let dragged = null;
function settleWindow() {
  if (!win || win.isDestroyed()) return;
  const lamp = lampAt(dragged || win.getBounds(), corner);
  dragged = null;
  const a = workAreaAt(lamp);
  corner = cornerFor(lamp, null);
  const pos = clampTo(a, windowAt(lamp, corner), corner);
  config.lamp = lampAt(pos, corner);
  config.corner = corner;
  config.dock = dockFor(a, pos, DOCK_TOL, corner);
  saveConfig();
  moveWindow(pos);
  sendConfigToWidget();
}

function sendConfigToWidget() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('config', {
      scale: scale(),
      dimIdle: !!config.dimIdle,
      clickThroughIdle: !!config.clickThroughIdle,
      corner,
    });
  }
}

// The size setting changed: the lamp stays where it is (docked edges stay
// docked) and the window is resized around it.
function applyWidgetSize() {
  if (!win || win.isDestroyed()) return;
  const p = place(config.lamp, config.dock);
  corner = p.corner;
  config.lamp = lampAt(p.pos, corner);
  config.corner = corner;
  saveConfig();
  moveWindow(p.pos);
}

// A page is always drawn at its own size. Electron gives an app that sets no
// menu one of its own, and its shortcuts work with the menu out of sight: Ctrl
// and minus zoomed the widget's page out, and Chromium keeps a page's zoom in
// the profile, through restarts and new installs. The lamp was then drawn away
// from its corner, and the pointer looked for where it should have been. There
// is no such menu now (see whenReady), and this undoes a zoom already kept.
function neverZoomed(w) {
  w.webContents.on('did-finish-load', () => w.webContents.setZoomLevel(0));
}

function createWindow() {
  // Never-shown owner window: owned windows are excluded from Alt-Tab by
  // Windows itself, which holds even where the toolwindow style alone is
  // ignored (as on some Windows 11 builds). It has no page, and so no process.
  ownerWin = new BaseWindow({
    show: false,
    width: 1,
    height: 1,
    frame: false,
    skipTaskbar: true,
    focusable: false,
  });
  const pos = restorePosition();
  win = new BrowserWindow({
    parent: ownerWin,
    ...winSize(),
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    roundedCorners: false, // the corners are the page's business
    skipTaskbar: true,
    type: 'toolbar', // WS_EX_TOOLWINDOW: hidden from the taskbar and Alt-Tab
    title: 'Clawd',
    icon: iconImage(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setMenuBarVisibility(false);
  win.setSkipTaskbar(true);
  win.on('show', () => win.setSkipTaskbar(true)); // skipTaskbar can reset on show
  neverZoomed(win);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    sendConfigToWidget();
    pushState();
    pushUsage();
    pushActivity();
  });
  let moveTimer = null;
  win.on('will-move', (_e, to) => {
    dragged = { x: to.x, y: to.y };
  });
  win.on('moved', () => {
    if (suppressMoveSave) return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(settleWindow, 300);
  });
  // The page's own right-click, and the system menu Windows would otherwise
  // show for a right-click on the parts the widget is dragged by.
  win.webContents.on('context-menu', () => {
    // (a right-click on a session asks for its own menu, below)
    if (Date.now() - sessionMenuAt < 500) return;
    popUp(buildMenu());
  });
  win.on('system-context-menu', (event) => {
    event.preventDefault();
    popUp(buildMenu());
  });
  win.on('closed', () => {
    win = null;
  });
  clicksPass = false;
  letClicksPass();
}

// ---------------------------------------------------------------- settings window

const SETTINGS_W = 440;

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = new BrowserWindow({
    parent: ownerWin,
    width: SETTINGS_W,
    height: 640,
    useContentSize: true,
    show: false, // until the page has said how tall it is
    // the page's own background (tokens.css follows the system appearance), so
    // the window never flashes white before the page paints
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1e' : '#e8e8e5',
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    type: 'toolbar',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    title: 'Clawd Settings',
    icon: iconImage(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.setSkipTaskbar(true);
  neverZoomed(settingsWin);
  settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWin.on('closed', () => {
    settingsWin = null;
    setShortcut(); // in case it was closed while choosing one
  });
}

function applySettings(next) {
  const prevPort = config.port;
  const prevPct = config.sizePct;
  config.port = clampInt(next.port, 1024, 65535, DEFAULTS.port);
  const prevStatusLine = config.statusLine;
  config.sizePct = clampInt(next.sizePct, SIZE_MIN, SIZE_MAX, DEFAULTS.sizePct);
  config.pruneHours = clampInt(next.pruneHours, 1, 168, DEFAULTS.pruneHours);
  config.statusLine = next.statusLine !== false;
  config.usageRenew = next.usageRenew !== false;
  config.dimIdle = !!next.dimIdle;
  config.clickThroughIdle = !!next.clickThroughIdle;
  config.notify = !!next.notify;
  config.notifyAfterSec = clampInt(next.notifyAfterSec, 0, 3600, DEFAULTS.notifyAfterSec);
  config.notifySound = !!next.notifySound;
  config.notifyDone = !!next.notifyDone;
  const prevAnswer = config.answer;
  config.answer = next.answer !== false;
  const prevShortcut = config.shortcut;
  config.shortcut = shortcutOf(next.shortcut, prevShortcut);
  saveConfig();
  if (config.shortcut !== prevShortcut) setShortcut();
  const portChanged = config.port !== prevPort;
  if (portChanged) restartServer();
  if (!config.answer) for (const ask of [...asks.keys()]) letGo(ask);
  // hooks embed the port in their URL, and one of them whether it waits
  if ((portChanged || config.answer !== prevAnswer) && hooksInstalled()) installHooks(false);
  // so does the status line command
  if (!config.statusLine && prevStatusLine) removeStatusLine();
  else if (config.statusLine && hooksInstalled() && (portChanged || !prevStatusLine)) installStatusLine();
  if (config.sizePct !== prevPct) applyWidgetSize();
  sendConfigToWidget();
  pushState();
}

// ---------------------------------------------------------------- going to a session

// Bring a session's window to the front (lib/windows.js), and count what it
// had to show as looked at. Says so on the panel when there is no window to be
// found, rather than doing nothing.
const whereabouts = (s) => ({ pid: s.pid, folder: folderName(s.cwd) });

function goToSession(id) {
  const s = sessions.get(id);
  if (!s) return;
  let found = false;
  try {
    found = desk.focus(whereabouts(s));
  } catch (err) {
    livenessLog(`window: ${err && err.message}`);
  }
  livenessLog(`window: ${String(id).slice(0, 8)} pid=${s.pid || '?'} ${found ? 'brought forward' : 'not found'}`);
  if (found) {
    markSeen([id]);
  } else {
    if (!live.open) openPanel();
    win.webContents.send('note', { id, text: 'Its window could not be found' });
  }
}

// The shortcut: to whoever needs the user most, and pressed again, to the next.
// With nobody waiting it opens the panel instead.
let jumped = { id: null, at: 0 };

function jump() {
  const now = Date.now();
  const id = sessionLib.nextToVisit(sessions, now - jumped.at < JUMP_AGAIN_MS ? jumped.id : null);
  jumped = { id, at: now };
  if (id) goToSession(id);
  else openPanel();
}

let shortcutTaken = false; // another program has the one that is set

function setShortcut() {
  globalShortcut.unregisterAll();
  shortcutTaken = false;
  if (!config.shortcut) return;
  try {
    shortcutTaken = !globalShortcut.register(config.shortcut, jump);
  } catch {
    shortcutTaken = true;
  }
  if (shortcutTaken) livenessLog(`shortcut: ${config.shortcut} is in use by another program`);
}

// ---------------------------------------------------------------- notifications

// The Windows notifications that lib/alerts.js wants up, and no others: each is
// shown once, and withdrawn as soon as what it says is no longer so. Clicking
// one goes to its session.
const toasts = new Map(); // key -> the notification, or null for one not worth showing
let toastTimer = null;

const snoozed = () => Date.now() < config.snoozeUntil;
const clockTime = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function updateToasts() {
  clearTimeout(toastTimer);
  toastTimer = null;
  if (!Notification.isSupported()) return;
  const now = Date.now();
  const { list, next } = alertsLib.wanted(sessions, {
    names: sessionLabels(),
    config,
    up: toasts,
    now,
    snoozeUntil: config.snoozeUntil,
  });
  const keys = new Set(list.map((a) => a.key));
  for (const [key, toast] of toasts) {
    if (keys.has(key)) continue;
    toasts.delete(key);
    try {
      if (toast) toast.close();
    } catch {}
  }
  for (const a of list) if (!toasts.has(a.key)) showToast(a);
  if (next) toastTimer = setTimeout(pushState, Math.max(50, next - now + 50));
}

function showToast(a) {
  const s = sessions.get(a.id);
  // a result in the window the user is looking at is no news to them
  let watched = false;
  try {
    watched = a.kind === 'done' && desk.inFront(whereabouts(s));
  } catch {}
  if (watched) {
    toasts.set(a.key, null);
    return;
  }
  const toast = new Notification({ title: a.title, body: a.body, icon: iconImage(), silent: !config.notifySound });
  toast.on('click', () => goToSession(a.id));
  toast.on('failed', (_e, err) => livenessLog(`notification failed: ${err}`));
  // kept until it is withdrawn, so the click handler outlives the popup
  toasts.set(a.key, toast);
  toast.show();
}

function snooze(on) {
  config.snoozeUntil = on ? Date.now() + SNOOZE_MS : 0;
  saveConfig();
  pushState();
}

// ---------------------------------------------------------- recent activity

// Tokens and sessions over the last day, week and 30 days, for the plate beside
// the usage figures. lib/activity.js reads Claude Code's transcripts and keeps
// the books; they are looked at when the widget starts and each time the plate
// opens, and only what has been added since the last look is read.
let activityState = activityLib.createState();
let activityBusy = false;
let activityAt = 0;

function loadActivity() {
  activityState = activityLib.restore(readJson(ACTIVITY_PATH), Date.now());
}

function pushActivity() {
  if (win && !win.isDestroyed()) win.webContents.send('activity', activityLib.summary(activityState, Date.now()));
}

async function refreshActivity(reason) {
  if (activityBusy) return;
  // the windows move on even when nothing new was written
  if (reason !== 'startup' && Date.now() - activityAt < ACTIVITY_SPACING_MS) {
    pushActivity();
    return;
  }
  activityBusy = true;
  const started = Date.now();
  try {
    const r = await activityLib.refresh(activityState, { root: CLAUDE_PROJECTS, now: started });
    if (reason === 'startup') {
      livenessLog(`activity: ${r.files} transcript(s) on the books, ${Math.round(r.read / 1024)} KB read in ${Date.now() - started} ms`);
    }
    // (a line per reply: written as it is, not laid out for reading)
    if (r.changed) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
      await fs.promises.writeFile(ACTIVITY_PATH, JSON.stringify(activityLib.serialize(activityState)));
    }
  } catch (err) {
    livenessLog(`activity: could not be read (${err && err.message})`);
  } finally {
    activityAt = Date.now();
    activityBusy = false;
    pushActivity();
  }
}

// ---------------------------------------------------------------- plan usage

// The figures and the bookkeeping of when the endpoint may be asked again;
// lib/usage.js explains the two sources and makes every decision.
let usageState = usageLib.createState();
let usageBusy = false;
let usageSaveTimer = null;

function loadUsage() {
  usageState = usageLib.restore(readJson(USAGE_PATH), Date.now());
}

function saveUsage() {
  clearTimeout(usageSaveTimer);
  usageSaveTimer = setTimeout(() => {
    try {
      writeJson(USAGE_PATH, usageLib.serialize(usageState));
    } catch {}
  }, 500);
}

function pushUsage() {
  if (win && !win.isDestroyed()) win.webContents.send('usage', usageLib.snapshot(usageState, Date.now()));
}

// Claude Code's status line has run: the session data it was handed, with the
// 5-hour and weekly figures in it once the API has reported them.
function handleStatusLine(payload) {
  if (typeof payload.clawd_selftest === 'string') {
    const seen = wrapperTrials.get(payload.clawd_selftest);
    if (seen) seen();
    return;
  }
  // an idle session's status line still carries the figures of its last
  // reply, however long ago that was (see applyStatusLine)
  const now = Date.now();
  const s = typeof payload.session_id === 'string' ? sessions.get(payload.session_id) : null;
  const fresh = !s || s.state !== 'ready' || now - s.lastEvent <= STATUS_FRESH_MS;
  const context = contextLib.fromStatusLine(payload);
  if (s && context) {
    s.context = Object.assign({}, s.context, context, { tokens: null, exact: true });
    pushState();
  }
  const readings = usageLib.fromStatusLine(payload, now);
  if (usageLib.applyStatusLine(usageState, readings, { now, fresh, activeAt: s ? s.lastEvent : now })) {
    saveUsage();
    pushUsage();
  }
}

// Claude Code keeps the endpoint's last answer to it in its own config file
// (lib/usage.js: fromCache). Looked at when the answer held here is old enough
// that a newer one would be worth having, and read only if the file has
// changed since: Claude Code rewrites it often, and it can be large.
let configSeen = '';

function takeSavedUsage(now) {
  if (now - usageState.lastOkAt < usageLib.LIVE_AGE_MS) return;
  let stamp;
  try {
    const st = fs.statSync(CLAUDE_CONFIG);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {
    return;
  }
  if (stamp === configSeen) return;
  const json = readJson(CLAUDE_CONFIG);
  if (json === null) return; // caught half-written: the next look reads it again
  configSeen = stamp;
  const saved = usageLib.fromCache(json, now);
  if (!usageLib.applyCached(usageState, saved)) return;
  livenessLog(`usage: took the figures Claude Code was given ${Math.round((now - saved.at) / 60000)} min ago`);
  saveUsage();
  pushUsage();
}

// The sign-in token has expired and a figure is wanted: have Claude Code
// renew it, by running its /usage command out of sight (lib/renew.js). When
// that leaves a good token, the question that brought us here is asked again:
// the figures Claude Code was given are in its config file by then, and
// failing that the endpoint can now be asked.
let renewing = false;

function renewSignIn(reason) {
  if (renewing || !config.usageRenew) return;
  const started = Date.now();
  const found = renewal.find(process.env, process.platform);
  if (!found) {
    const wait = usageLib.onRenewResult(usageState, started, false);
    livenessLog(`usage: the sign-in has expired and Claude Code was not found to renew it; next look in ${Math.round(wait / 60000)} min`);
    saveUsage();
    return;
  }
  renewing = true;
  usageLib.onRenewStart(usageState, started);
  saveUsage();
  renewal.run(found, { cwd: RENEW_DIR, env: process.env }).then((how) => {
    renewing = false;
    const now = Date.now();
    const cred = usageLib.credentials(readJson(CLAUDE_CREDENTIALS), now);
    const ok = Boolean(cred.token && !cred.expired);
    const wait = usageLib.onRenewResult(usageState, now, ok);
    livenessLog(
      ok
        ? `usage: Claude Code renewed its sign-in (${how}, ${now - started} ms)`
        : `usage: Claude Code was run to renew its sign-in and left it expired (${how}); next try in ${Math.round(wait / 60000)} min`
    );
    saveUsage();
    if (ok) refreshUsage(reason);
  });
}

// Ask the endpoint, if lib/usage.js agrees that now is a time to. A failure
// is not shown: the last figures stay up, and the widget marks them once they
// are old. It goes in the log instead.
function refreshUsage(reason) {
  if (usageBusy) return;
  const now = Date.now();
  takeSavedUsage(now);
  const cred = usageLib.credentials(readJson(CLAUDE_CREDENTIALS), now);
  const decision = usageLib.decide(usageState, {
    now,
    reason,
    token: cred.token,
    expired: cred.expired,
    active: sessions.size > 0,
  });
  if (decision.renew) renewSignIn(reason);
  if (!decision.fetch) return;
  usageBusy = true;
  usageLib.onAttempt(usageState, now);
  const failed = (what, failure) => {
    const wait = usageLib.onFailure(usageState, Date.now(), failure);
    livenessLog(`usage: ${what}; next try in ${Math.round(wait / 60000)} min`);
  };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), USAGE_TIMEOUT_MS);
  fetch(USAGE_URL, {
    signal: ctl.signal,
    headers: {
      Authorization: `Bearer ${cred.token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'User-Agent': `claude-stoplight/${app.getVersion()}`,
    },
  })
    .then(async (res) => {
      if (!res.ok) {
        failed(`the endpoint answered ${res.status}`, {
          status: res.status,
          retryAfter: usageLib.retryAfterMs(res.headers.get('retry-after'), Date.now()),
        });
        return;
      }
      const readings = usageLib.fromApi(await res.json(), Date.now());
      if (readings.length) usageLib.onSuccess(usageState, Date.now(), readings);
      else failed('the endpoint reported no limits', { status: res.status });
    })
    .catch((err) => {
      failed(err && err.name === 'AbortError' ? 'the request timed out' : `the request failed (${(err && err.message) || err})`, {});
    })
    .finally(() => {
      clearTimeout(timer);
      usageBusy = false;
      saveUsage();
      pushUsage();
    });
}

// ---------------------------------------------------------------- status line

// Claude Code's status line is where the 5-hour and weekly figures come from
// (lib/statusline.js). With no status line of the user's own, ours is a bare
// curl call. With one, theirs is kept behind a wrapper, and the wrapper is
// tried here, on a stand-in for Claude Code's data, before settings.json is
// pointed at it: if it does not run cleanly, print something and reach us,
// their status line is left exactly as it was.
const wrapperTrials = new Map(); // nonce -> called when the wrapper's forward arrives
let statusLineBusy = false;
let statusLineSettled = Promise.resolve(); // the install in flight, for a scripted run to wait on

function savedStatusLine() {
  return statusline.isCommand(config.statusLineOriginal) ? config.statusLineOriginal : null;
}

function writeWrapperFiles(original) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const file of statusline.wrapperFiles(original, config.port)) {
    fs.writeFileSync(path.join(DATA_DIR, file.name), statusline.encode(file));
  }
  // the shell it found last time may not be the one it runs under now
  try {
    fs.unlinkSync(path.join(DATA_DIR, statusline.FILES.shell));
  } catch {}
}

function removeWrapperFiles() {
  for (const name of Object.values(statusline.FILES)) {
    try {
      fs.unlinkSync(path.join(DATA_DIR, name));
    } catch {}
  }
}

function tryWrapper() {
  return new Promise((resolve) => {
    const nonce = crypto.randomBytes(8).toString('hex');
    let heard = false;
    let printed = 0;
    let done = false;
    let timer = null;
    let child = null;
    const finish = (ok, why) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      wrapperTrials.delete(nonce);
      livenessLog(ok ? 'status line: the wrapper works' : `status line: the wrapper was not used (${why})`);
      resolve(ok);
    };
    wrapperTrials.set(nonce, () => {
      heard = true;
    });
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(DATA_DIR, statusline.FILES.wrapper)],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: os.homedir() }
      );
    } catch (err) {
      finish(false, err.message);
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(false, 'it did not finish in 20 s');
    }, 20000);
    child.stdout.on('data', (chunk) => {
      printed += chunk.length;
    });
    child.stdin.on('error', () => {});
    child.on('error', (err) => finish(false, err.message));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(false, `exit code ${code}`);
        return;
      }
      // a status line that shows nothing through the wrapper is not one to risk
      if (!printed) {
        finish(false, 'the status line printed nothing through it');
        return;
      }
      // the wrapper does not wait for its forward: give that a moment to land
      const until = Date.now() + 3000;
      const check = () => {
        if (heard) finish(true);
        else if (Date.now() > until) finish(false, 'its forward never arrived');
        else setTimeout(check, 100);
      };
      check();
    });
    child.stdin.end(JSON.stringify(statusline.samplePayload(nonce, os.homedir())));
  });
}

function statusLineInstalled() {
  const settings = readJson(CLAUDE_SETTINGS);
  return Boolean(settings && statusline.isOurs(settings.statusLine));
}

// Make settings.json's statusLine ours, if it is not already. Quiet: there is
// nothing here the user needs to answer.
async function installStatusLine() {
  // the commands are Windows ones, and so is everything they are run through
  if (statusLineBusy || process.platform !== 'win32') return;
  statusLineBusy = true;
  try {
    const read = () => (fs.existsSync(CLAUDE_SETTINGS) ? readJson(CLAUDE_SETTINGS) : {});
    const ctx = () => ({ port: config.port, dir: DATA_DIR, saved: savedStatusLine() });
    const settings = read();
    if (settings === null) return; // unparseable: installHooks has already said so
    const plan = statusline.plan(settings, ctx());
    if (plan.kind === 'skip') return;
    if (plan.kind === 'wrap') {
      // ours already, but what it wraps is not on record: nothing to rebuild it from
      if (!plan.original) return;
      writeWrapperFiles(plan.original);
      if (plan.current) return;
      if (!(await tryWrapper())) {
        removeWrapperFiles();
        config.statusLineState = 'kept';
        saveConfig();
        return;
      }
      // turned off while the wrapper was being tried
      if (!config.statusLine) {
        removeWrapperFiles();
        return;
      }
    } else if (plan.current) {
      return;
    }
    // settings.json may have been rewritten while the wrapper was being tried
    const fresh = read();
    if (fresh === null) return;
    const again = statusline.plan(fresh, ctx());
    if (again.kind !== plan.kind || JSON.stringify(again.original) !== JSON.stringify(plan.original)) return;
    if (fs.existsSync(CLAUDE_SETTINGS)) backupClaudeSettings();
    if (plan.kind === 'wrap') config.statusLineOriginal = plan.original;
    else delete config.statusLineOriginal;
    config.statusLineState = plan.kind;
    saveConfig();
    fresh.statusLine = again.statusLine;
    writeJson(CLAUDE_SETTINGS, fresh);
    livenessLog(`status line: installed (${plan.kind})`);
  } catch (err) {
    livenessLog(`status line: install failed (${err && err.message})`);
  } finally {
    statusLineBusy = false;
    // asked to remove it while this was under way
    if (!config.statusLine && statusLineInstalled()) removeStatusLine();
  }
}

// Take ours out again, putting back the status line it wrapped. The saved
// original and the wrapper's files are the only way back to the user's own
// status line, so they are let go of only once settings.json no longer points
// at the wrapper. If it cannot be read or written now, everything stays as it
// is and the next launch tries again. Returns true when ours is out.
function removeStatusLine() {
  // an install in flight finishes first, then takes itself out (see its end)
  if (statusLineBusy) return false;
  try {
    const settings = fs.existsSync(CLAUDE_SETTINGS) ? readJson(CLAUDE_SETTINGS) : {};
    if (settings === null) {
      livenessLog('status line: not removed, settings.json could not be read');
      return false;
    }
    if (statusline.remove(settings, savedStatusLine())) {
      backupClaudeSettings();
      writeJson(CLAUDE_SETTINGS, settings);
      livenessLog('status line: removed');
    }
  } catch (err) {
    livenessLog(`status line: removal failed (${err && err.message})`);
    return false;
  }
  delete config.statusLineOriginal;
  config.statusLineState = 'off';
  saveConfig();
  removeWrapperFiles();
  return true;
}

// ---------------------------------------------------------------- hover watch

// Hover is decided here, geometrically, by polling the cursor against the parts
// of the window that are the widget right now. Renderer mouseenter/mouseleave
// can't be trusted: the window lets the mouse through until the cursor is known
// to be on the widget (letClicksPass), and the parts it is dragged by never see
// it at all. So the page is told where the cursor is while it is on the opened
// widget, and works out what it is on.
let hovered = false;
// from the page: whether the panel is open, whether the user opened it
// themselves (from the tray icon) rather than by hovering, whether the plate
// beside it shows the usage, and the rectangles to hit-test, in window px
let live = { open: false, pinned: false, usage: false, rects: [] };
let hoverPaused = false; // a scripted run moves the pointer itself
let pointerAt = '';
const HOVER_IDLE_MS = 120; // watching for the cursor to arrive
const HOVER_LIVE_MS = 40; // following it over the panel, or on its way to an open one

function pollHover() {
  if (!win || win.isDestroyed() || hoverPaused) return;
  const p = screen.getCursorScreenPoint();
  const b = win.getBounds();
  pointer(p.x - b.x, p.y - b.y);
}

function pointer(x, y) {
  if (menuUp) return; // it has to leave the panel to reach a menu beside it
  // opened, the gap to the plate and to the screen's edge count as the widget
  const inside = G.hit(live.rects, x, y, live.open ? G.MARGIN * scale() : 3);
  if (inside !== hovered) {
    hovered = inside;
    letClicksPass();
    win.webContents.send('hover', hovered);
    // the panel is about to show the usage figures: worth a look at their age
    if (hovered) refreshUsage('hover');
  }
  const at = hovered && live.open ? `${x},${y}` : '';
  if (at === pointerAt) return;
  pointerAt = at;
  if (at) win.webContents.send('pointer', { x, y });
}

// the cursor is looked for at a walk, and followed closely once it is here
function watchHover() {
  try {
    pollHover();
  } finally {
    setTimeout(watchHover, hovered || live.open ? HOVER_LIVE_MS : HOVER_IDLE_MS);
  }
}

// ---------------------------------------------------------------- auto-update

let updater = null;
let manualCheck = false; // asked for from the menu, so the answer is worth a dialog
let updateReady = null; // the version downloaded and waiting to be installed

function sayUpdate(options) {
  if (!manualCheck) return;
  manualCheck = false;
  dialog.showMessageBox(Object.assign({ type: 'info', title: 'Clawd' }, options));
}

function initAutoUpdate() {
  if (!app.isPackaged) return;
  try {
    updater = require('electron-updater').autoUpdater;
  } catch {
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('error', (err) =>
    sayUpdate({ type: 'error', message: 'Update check failed.', detail: String((err && err.message) || err) })
  );
  updater.on('update-not-available', () => sayUpdate({ message: `You're up to date (v${app.getVersion()}).` }));
  updater.on('update-available', (info) =>
    sayUpdate({ message: `Version ${info.version} is downloading.`, detail: 'It will be offered in the tray menu when it is ready.' })
  );
  // A dialog here would take the keyboard from whoever is typing at the time.
  // The tray menu offers the restart from now on, a notification says so once,
  // and quitting installs it in any case.
  updater.on('update-downloaded', (info) => {
    if (updateReady === info.version) return;
    updateReady = info.version;
    if (!Notification.isSupported()) return;
    new Notification({
      title: `Clawd ${info.version} is ready`,
      body: 'Restart it from the tray menu, or it installs the next time Clawd quits.',
      icon: iconImage(),
      silent: true,
    }).show();
  });
  const check = () => updater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, UPDATE_EVERY_MS);
}

function checkForUpdatesManually() {
  manualCheck = true;
  if (!updater) {
    sayUpdate({ message: 'Updates are only available in the installed app.' });
    return;
  }
  updater.checkForUpdates().catch(() => {});
}

// ---------------------------------------------------------------- autostart/menu

// In dev the registered command must be "electron.exe <app dir>", not bare electron.exe.
function loginItemOptions() {
  return app.isPackaged ? {} : { path: process.execPath, args: [app.getAppPath()] };
}

function autostartEnabled() {
  return app.getLoginItemSettings(loginItemOptions()).openAtLogin;
}

function setAutostart(enabled) {
  app.setLoginItemSettings(Object.assign({ openAtLogin: enabled }, loginItemOptions()));
}

// Take sessions off the widget at the user's word. They stay off until they
// are put to use again (lib/dismiss.js), or the user takes it back.
function removeSessions(ids) {
  const now = Date.now();
  const labels = sessionLabels();
  let changed = false;
  for (const id of ids) {
    const s = sessions.get(id);
    if (!s) continue;
    sessions.delete(id);
    dismissed.set(id, now);
    removed.set(id, s);
    while (removed.size > 50) removed.delete(removed.keys().next().value);
    // the page leaves something in its place while the panel is open
    if (win && !win.isDestroyed()) win.webContents.send('removed', { id, label: labels.get(id) });
    livenessLog(`removed ${String(id).slice(0, 8)} by hand`);
    changed = true;
  }
  if (!changed) return;
  persistSessions();
  pushState();
}

function restoreSession(id) {
  const s = removed.get(id);
  removed.delete(id);
  dismissed.delete(id);
  if (s && !sessions.has(id)) sessions.set(id, s);
  persistSessions();
  pushState();
  syncSessions(); // it may have moved on, or ended, meanwhile
}

// A menu over the widget. While it is up the panel stays as it is.
let menuUp = null;

function popUp(menu) {
  // (a right-click on a part the widget is dragged by is reported twice, and a
  // menu asked for while another is up shuts that one and does not appear)
  if (!win || win.isDestroyed() || menuUp) return;
  menuUp = menu;
  win.webContents.send('hold', true);
  menu.popup({
    window: win,
    callback: () => {
      menuUp = null;
      if (win && !win.isDestroyed()) win.webContents.send('hold', false);
    },
  });
}

let sessionMenuAt = 0; // when a session's own menu was last asked for

// A right-click on a session: what can be done with that session, and nothing
// else, so it is all within reach of the pointer.
function buildSessionMenu(id) {
  return Menu.buildFromTemplate([
    { label: 'Go to its window', click: () => goToSession(id) },
    { label: 'Remove from the list', click: () => removeSessions([id]) },
  ]);
}

// The menu of the tray icon, and for a right-click anywhere else on the widget.
function buildMenu() {
  const installed = hooksInstalled();
  return Menu.buildFromTemplate([
    { label: `Clawd v${app.getVersion()}`, enabled: false },
    { type: 'separator' },
    { label: 'Settings…', click: openSettings },
    snoozed()
      ? { label: `End snooze (until ${clockTime(config.snoozeUntil)})`, click: () => snooze(false) }
      : { label: 'Snooze notifications for an hour', click: () => snooze(true) },
    {
      // and bring back any that were removed by hand, if they are still running
      label: 'Reset sessions (clear the lamp)',
      click: () => {
        sessions.clear();
        dismissed.clear();
        removed.clear();
        persistSessions();
        pushState();
      },
    },
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: autostartEnabled(),
      click: (item) => setAutostart(item.checked),
    },
    {
      // the status line goes with them: it is one more thing Claude Code runs for us
      label: installed ? 'Remove Claude Code hooks' : 'Install Claude Code hooks',
      click: () => {
        if (installed) {
          // the status line is put back to how it was first; with the hooks
          // gone, nothing would take it out later
          if (statusLineInstalled() && !removeStatusLine()) {
            dialog.showErrorBox(
              'Clawd',
              `The status line command could not be removed from ${CLAUDE_SETTINGS}, so the hooks were left in place too. ` +
                'Check that the file is valid JSON and try again.'
            );
            return;
          }
          removeHooks(true);
        } else if (installHooks(true) && config.statusLine) {
          installStatusLine();
        }
      },
    },
    {
      label: 'Open Claude settings folder',
      click: () => shell.showItemInFolder(CLAUDE_SETTINGS),
    },
    { type: 'separator' },
    updateReady
      ? { label: `Restart to install v${updateReady}`, click: () => updater.quitAndInstall() }
      : { label: 'Check for updates…', click: checkForUpdatesManually },
    { label: 'Quit', click: () => app.quit() },
  ]);
}

// Opens the panel and leaves it open, with the keyboard on it, until the user
// presses Esc or goes elsewhere; asked again, it closes. The way in for the
// keyboard, and for a widget set to let clicks through.
function openPanel() {
  if (!win || win.isDestroyed()) return;
  win.show();
  win.focus();
  win.webContents.send('toggle');
}

function createTray() {
  tray = new Tray(iconImage());
  tray.setToolTip('Clawd');
  tray.on('click', openPanel);
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu()));
}

// ---------------------------------------------------------------- ipc

ipcMain.on('widget:live', (_e, region) => {
  const r = region && typeof region === 'object' ? region : {};
  const usage = Boolean(r.open && r.usage);
  // the activity figures are about to be shown: worth bringing up to date
  if (usage && !live.usage) refreshActivity('open');
  const wasOpen = live.open;
  live = {
    open: Boolean(r.open),
    pinned: Boolean(r.open && r.pinned),
    usage,
    rects: (Array.isArray(r.rects) ? r.rects : []).filter((q) => q && [q.x, q.y, q.w, q.h].every(Number.isFinite)),
  };
  if (live.open !== wasOpen) letClicksPass();
});
// finished turns the user has had in front of them for a moment
ipcMain.on('widget:seen', (_e, ids) => markSeen(Array.isArray(ids) ? ids : []));
function markSeen(ids) {
  let changed = false;
  for (const id of ids) {
    const s = sessions.get(String(id));
    if (!s || !s.unreadAt || s.state !== 'ready') continue;
    s.unreadAt = null;
    changed = true;
  }
  if (!changed) return;
  persistSessions();
  pushState();
}
ipcMain.on('widget:session-menu', (_e, id) => {
  sessionMenuAt = Date.now();
  if (sessions.has(String(id))) popUp(buildSessionMenu(String(id)));
});
ipcMain.on('widget:answer', (_e, ask, allow) => answerAsk(String(ask), allow === true));
ipcMain.on('widget:remove', (_e, id) => removeSessions([String(id)]));
ipcMain.on('widget:restore', (_e, id) => restoreSession(String(id)));
ipcMain.on('widget:focus-session', (_e, id) => goToSession(String(id || '')));
ipcMain.handle('settings:get', () => ({
  port: config.port,
  sizePct: config.sizePct,
  pruneHours: config.pruneHours,
  dimIdle: !!config.dimIdle,
  clickThroughIdle: !!config.clickThroughIdle,
  notify: !!config.notify,
  notifyAfterSec: config.notifyAfterSec,
  notifySound: !!config.notifySound,
  notifyDone: !!config.notifyDone,
  answer: !!config.answer,
  shortcut: config.shortcut,
  shortcutTaken,
  statusLine: !!config.statusLine,
  usageRenew: !!config.usageRenew,
  // how the status line stands: 'plain' or 'wrap' when ours is in place,
  // 'kept' when the user's own was left alone, otherwise not installed
  statusLineState: statusLineInstalled() ? config.statusLineState || 'plain' : config.statusLineState === 'kept' ? 'kept' : 'off',
  sizeMin: SIZE_MIN,
  sizeMax: SIZE_MAX,
  version: app.getVersion(),
}));
// The page's own height: the window is as tall as that, or as the display
// allows, and then the page scrolls.
ipcMain.on('settings:height', (_e, height) => {
  if (!settingsWin || settingsWin.isDestroyed()) return;
  const area = screen.getDisplayMatching(settingsWin.getBounds()).workArea;
  settingsWin.setContentSize(SETTINGS_W, clampInt(height, 200, Math.max(200, area.height - 60), 640));
  if (!settingsWin.isVisible()) {
    settingsWin.center();
    settingsWin.show();
  }
});
ipcMain.on('settings:choosing', (_e, on) => {
  if (on) globalShortcut.unregisterAll();
  else setShortcut();
});
ipcMain.handle('settings:save', (_e, s) => {
  applySettings(s || {});
  return { shortcut: config.shortcut, shortcutTaken };
});

// ---------------------------------------------------------------- scripted run

function runSmoke() {
  require('./lib/smoke')({
    dir: SMOKE,
    win,
    port: config.port,
    // the pointer, moved by the script instead of the user: to a point in the
    // window, or off the widget
    setPointer(at) {
      hoverPaused = true;
      if (at) pointer(at.x, at.y);
      else pointer(-1000, -1000);
    },
    toggle: () => win.webContents.send('toggle'),
    // as if the window had been dragged there and let go
    moveTo(pos) {
      suppressMoveSave = true;
      win.setBounds(Object.assign({ x: pos.x, y: pos.y }, winSize()));
      suppressMoveSave = false;
      settleWindow();
    },
    workArea: () => screen.getPrimaryDisplay().workArea,
    state: () => ({
      corner,
      live,
      lamp: config.lamp,
      dock: config.dock,
      bounds: win.getBounds(),
      scale: scale(),
      usage: usageLib.snapshot(usageState, Date.now()),
      activity: activityLib.summary(activityState, Date.now()),
    }),
    // what the menus would offer
    menuLabels: (id) => (id ? buildSessionMenu(id) : buildMenu()).items.map((item) => item.label),
    openMenu: (id) => popUp(buildSessionMenu(id)),
    closeMenu: () => menuUp && menuUp.closePopup(win),
    menuItems: () => (menuUp ? menuUp.items.map((item) => item.label) : null),
    // Claude Code's list of running sessions, for the run to put one in
    registry: CLAUDE_SESSIONS_DIR,
    // the cursor itself, in place of the run's own pointer
    followCursor: (on) => {
      hoverPaused = !on;
    },
    clickThrough: (on) => {
      config.clickThroughIdle = on;
      letClicksPass();
    },
    jump,
    desk,
    canNotify: Notification.isSupported(),
    trayShows: () => trayShows,
    toasts: () => [...toasts.keys()].map((key) => key.replace(/:\d+$/, '')),
    // where Claude Code keeps its transcripts (the run writes one)
    projects: CLAUDE_PROJECTS,
    // as the widget would look at them when the tile opens
    readActivity: async () => {
      while (activityBusy) await new Promise((resolve) => setTimeout(resolve, 50));
      activityAt = 0;
      await refreshActivity('open');
    },
    openSettings: async () => {
      openSettings();
      if (settingsWin.webContents.isLoading()) await new Promise((resolve) => settingsWin.webContents.once('did-finish-load', resolve));
      return settingsWin;
    },
    settled: () => statusLineSettled,
    extra: () => ({
      platform: process.platform,
      hooksInstalled: hooksInstalled(),
      statusLine: (readJson(CLAUDE_SETTINGS) || {}).statusLine || null,
      statusLineState: config.statusLineState || null,
    }),
    quit: (code) => app.exit(code),
  });
}

// ---------------------------------------------------------------- lifecycle

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', openPanel);

  // (nor Ctrl+R, Ctrl+W and the rest: neverZoomed)
  Menu.setApplicationMenu(null);

  app.whenReady().then(() => {
    loadConfig();
    loadSessions();
    loadUsage();
    loadActivity();
    startServer();
    createWindow();
    createTray();
    setInterval(pruneSessions, 60 * 1000);
    setInterval(syncSessions, LIVENESS_MS);
    syncSessions(); // pick up sessions already running, drop ones that died while we were away
    watchSessionsDir();
    setInterval(() => refreshUsage('timer'), USAGE_TIMER_MS);
    refreshUsage('startup');
    setTimeout(() => refreshActivity('startup'), ACTIVITY_START_MS);
    setTimeout(watchHover, HOVER_IDLE_MS);
    if (desk.error) livenessLog(`windows: ${desk.error}`);
    setShortcut();
    // a docked widget follows its screen edge when the work area changes
    // (taskbar hidden/shown/resized, display added/removed, DPI change)
    screen.on('display-metrics-changed', replaceWindow);
    screen.on('display-added', replaceWindow);
    screen.on('display-removed', replaceWindow);
    if (!SMOKE) initAutoUpdate();
    // (asleep, its timers stand still: look again on waking)
    powerMonitor.on('resume', syncSessions);

    // First-run setup: install hooks once; enable autostart on the first packaged
    // run (tracked separately so a prior dev run doesn't skip it). Both stay
    // user-toggleable from the tray afterwards.
    if (!config.setupDone) {
      installHooks(false);
      config.setupDone = true;
      saveConfig();
    } else if (hooksInstalled() && !hooksComplete()) {
      installHooks(false); // an update added hook events; keep the install current
    }
    // the status line goes wherever the hooks are, unless it has been turned
    // off (and if taking it out failed last time, this is the next try)
    if (config.statusLine && hooksInstalled()) statusLineSettled = installStatusLine();
    else if (!config.statusLine && statusLineInstalled()) removeStatusLine();
    if (app.isPackaged && !config.autostartDone && !SMOKE) {
      setAutostart(true);
      config.autostartDone = true;
      saveConfig();
    }
    if (SMOKE) runSmoke();
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
