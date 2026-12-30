const { app, BaseWindow, BrowserWindow, Tray, Menu, Notification, globalShortcut, nativeImage, nativeTheme, screen, powerMonitor, dialog, shell, clipboard, ipcMain } = require('electron');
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
const hooksLib = require('./lib/hooks');
const gitLib = require('./lib/git');
const terminalLib = require('./lib/terminal');
const statsLib = require('./lib/stats');
const limitsLib = require('./lib/limits');
const pushLib = require('./lib/push');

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
  statusLineShow: false, // and print the figures there, when the user has no status line of their own
  usageRenew: true, // have Claude Code renew its sign-in when it has lapsed (see lib/renew.js)
  notifyUsage: true, // a notification when a limit is nearly used up, and when one that was has reset
  pushUrl: '', // an ntfy address the notifications are posted to as well; '' for none (lib/push.js)
  theme: 'system', // light or dark with Windows, or one of them always
  hideFullscreen: false, // keep out of the way of a full-screen app, unless Claude needs the user
  idleHours: 0, // put a session away once it has sat unused this long; 0 for never
};
const THEMES = ['system', 'light', 'dark'];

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
// itself rather than ask, and it should not be held up for an hour. (The hook
// itself gives up after lib/hooks.js: ASK_HOOK_SEC.)
const ASK_HOLD_MS = 55 * 60 * 1000;
const ASK_HOLD_AGENT_MS = 10 * 60 * 1000;
const DENIED = 'The user denied this from the Clawd panel. Do not try to do the same thing another way: carry on without it, or ask them.';
const SNOOZE_MAX_MS = 24 * 60 * 60 * 1000; // the longest notifications are held off for
const MORNING_HOUR = 8; // "until tomorrow" ends then
// Sessions that have ended are kept for a while, to be taken up again from the
// tray menu.
const ENDED_MAX = 12;
const ENDED_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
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
let quitting = false; // the app is on its way out: until then the widget's window stays
let ownerWin = null; // invisible owner window, see createWindow
let tray = null;
let server = null;
let settingsWin = null;
let config = Object.assign({}, DEFAULTS);
// session_id -> what it is doing and which process it is (lib/sessions.js: blank)
const sessions = new Map();
// session_id -> { at, pid }: when syncSessions dropped it, and which process it
// had found gone (guards against a wrong pid flapping)
const reaped = new Map();
// session_id -> a process the registry named for it that turned out not to be its own
const badPids = new Map();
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
  config.snoozeUntil = Number.isFinite(config.snoozeUntil) ? Math.min(config.snoozeUntil, Date.now() + SNOOZE_MAX_MS) : 0;
  config.notifyUsage = config.notifyUsage !== false;
  config.statusLineShow = config.statusLineShow === true;
  config.hideFullscreen = config.hideFullscreen === true;
  config.idleHours = clampInt(config.idleHours, 0, 168, DEFAULTS.idleHours);
  config.pushUrl = pushLib.addressOf(config.pushUrl) ? String(config.pushUrl).trim() : '';
  config.theme = THEMES.includes(config.theme) ? config.theme : DEFAULTS.theme;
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
  ended = restoreEnded(saved && saved.ended, Date.now());
  if (saved && Array.isArray(saved.sessions)) {
    const now = Date.now();
    for (const [id, r] of saved.sessions) {
      if (dismissed.has(id)) continue;
      const s = sessionLib.restore(r, now);
      if (!s || (!s.pid && now - s.lastEvent > RESTORE_UNVERIFIED_MS)) continue;
      if (r.used === true) s.used = true;
      sessions.set(id, s);
    }
    pruneSessions();
  }
}

// Sessions that have ended, newest first: [{ id, label, cwd, at }]. Kept so
// that one can be taken up again from the tray menu (claude --resume).
let ended = [];

function restoreEnded(saved, now) {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((e) => e && typeof e.id === 'string' && /^[\w-]{1,80}$/.test(e.id) && typeof e.label === 'string' && typeof e.cwd === 'string' && Number.isFinite(e.at))
    .filter((e) => e.at <= now && now - e.at < ENDED_KEEP_MS)
    .map((e) => ({ id: e.id, label: e.label.slice(0, 80), cwd: e.cwd.slice(0, 400), at: e.at }))
    .slice(0, ENDED_MAX);
}

// A session is over. Only one that was really used is worth going back to:
// it was heard from through its hooks, in a folder, and is not one of our own
// runs of Claude Code or a script's.
function noteEnded(id, s, label) {
  ended = ended.filter((e) => e.id !== id);
  if (!s || s.registryOnly || !s.cwd || !/^[\w-]{1,80}$/.test(id) || !s.used) return;
  ended.unshift({ id, label: String(label || folderName(s.cwd) || id.slice(0, 8)).slice(0, 80), cwd: s.cwd, at: Date.now() });
  ended = ended.slice(0, ENDED_MAX);
}

let persistTimer = null;
function persistSessions() {
  if (persistTimer) return;
  persistTimer = setTimeout(flushSessions, 400);
}

function flushSessions() {
  if (!persistTimer) return;
  clearTimeout(persistTimer);
  persistTimer = null;
  const kept = [...sessions].map(([id, s]) => [id, Object.assign(sessionLib.serialize(s), { used: s.used === true })]);
  try {
    writeJson(STATE_PATH, { sessions: kept, dismissed: [...dismissed], ended });
  } catch {}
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

// What is known of a session beyond what its hooks say: what its status line
// gave as its cost and the lines it has changed (a terminal session's only).
const extras = new Map(); // session_id -> { cost, added, removed }
// (looked for in the background: the list is sent again when one is found)
let branchTimer = null;
const branchOf = gitLib.watcher({
  changed: () => {
    clearTimeout(branchTimer);
    branchTimer = setTimeout(pushState, 100);
  },
});
// The tokens each has used, from the activity books: looked up again when the
// books have been read, a session has come or gone, or a while has passed.
const TOTALS_AGE_MS = 20 * 1000;
let sessionTotals = null; // { at, count, map }

function totalsNow() {
  const now = Date.now();
  if (!sessionTotals || sessionTotals.count !== sessions.size || Math.abs(now - sessionTotals.at) > TOTALS_AGE_MS) {
    sessionTotals = { at: now, count: sessions.size, map: activityLib.sessionTotals(activityState, sessions.keys()) };
  }
  return sessionTotals.map;
}

function sessionList() {
  const labels = sessionLabels();
  const totals = totalsNow();
  return [...sessions]
    .map(([id, s]) => {
      const total = totals.get(id);
      return Object.assign(sessionLib.view(id, s, labels.get(id)), extras.get(id), {
        branch: branchOf(s.cwd),
        tokens: total ? total.tokens : null,
        replies: total ? total.replies : null,
      });
    })
    .sort((a, b) => a.rank - b.rank || a.since - b.since);
}

// One-shot Clawd reaction in the widget ('done' -> hop, 'flinch').
function react(type) {
  if (win && !win.isDestroyed()) win.webContents.send('react', { type });
}

function pushState() {
  const lamp = sessionLib.lamp(sessions.values());
  if (win && !win.isDestroyed()) {
    // (whatever a hook may have put in a session, the rest of this still runs)
    try {
      win.webContents.send('state', { lamp, sessions: sessionList() });
    } catch (err) {
      livenessLog(`state: could not be sent (${err && err.message})`);
    }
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
  // (hidden behind a full-screen app, it is wanted back the moment Claude needs the user)
  if (hiddenForFullscreen) checkFullscreen();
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
  const before = statsLib.mark(s);
  const r = sessionLib.onTime(s, now, says === null ? null : says === 'working');
  if (r) noteStats(before, s, now);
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
  putAwayIdle();
}

// A session in the Claude app goes on reading Ready for as long as the app
// keeps it open, however long ago its user was done with it. If they have said
// how long is long enough, one that has sat unused that long is taken off the
// widget as if by hand: it is back the moment it is put to use (lib/dismiss.js).
// Never one with something still to show: a result not looked at, commands in
// the background.
function putAwayIdle() {
  const idle = dismissLib.idle(sessions, config.idleHours, Date.now());
  if (idle.length) removeSessions(idle);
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
  for (const s of sessions.values()) {
    const before = statsLib.mark(s);
    if (!sessionLib.answered(s, ask, now)) continue;
    noteStats(before, s, now);
    changed = true;
  }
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

// `always`: a yes that is to hold from now on, with the rule Claude Code itself
// suggested for it (lib/sessions.js: alwaysOf). Without one to give, it is not
// a yes at all: nothing is allowed that was not asked for.
function answerAsk(ask, allow, always) {
  let decision = allow ? { behavior: 'allow' } : { behavior: 'deny', message: DENIED };
  if (allow && always) {
    let update = null;
    for (const s of sessions.values()) update = update || sessionLib.alwaysFor(s, ask);
    if (!update) return;
    decision = { behavior: 'allow', updatedPermissions: [update] };
  }
  if (!endAsk(ask, decision)) return;
  livenessLog(`${allow ? (always ? 'allowed from now on' : 'allowed') : 'denied'} ${ask} from the panel`);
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
    const gone = sessions.get(id);
    if (!gone) return;
    // (a conversation cleared or swapped for another is not one to go back to
    // by that name: /clear starts a new one, and a resumed one comes back)
    if (payload.reason !== 'clear') noteEnded(id, gone, sessionLabels().get(id));
    sessions.delete(id);
    contextReads.delete(id);
    extras.delete(id);
    persistSessions();
    pushState();
    return;
  }
  const now = Date.now();
  const known = sessions.get(id) || null;
  const before = statsLib.mark(known);
  const r = sessionLib.onEvent(known, event, payload, now, ask);
  if (!r) return;
  const s = r.session;
  // someone has typed something into it: it is a session worth remembering
  if (event === 'UserPromptSubmit' && s.asked) s.used = true;
  noteStats(before, s, now);
  // taken up again: no longer one that has ended, and still one worth going back to
  if (ended.some((e) => e.id === id)) {
    ended = ended.filter((e) => e.id !== id);
    s.used = true;
  }
  if (!known) {
    sessions.set(id, s);
    if (reaped.has(id)) {
      // An id we just declared dead is still sending events: the process on
      // record was not its own, or it has been resumed in a new one. That
      // process is never taken for its own again (pruneHours still applies
      // while it has none); any other the registry comes to name is tracked
      // like any session's.
      const was = reaped.get(id);
      if (now - was.at < REAP_GUARD_MS) {
        badPids.set(id, was.pid);
        while (badPids.size > 200) badPids.delete(badPids.keys().next().value);
      }
      reaped.delete(id);
    }
  }
  if (!s.pid) identifySession(id);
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
    const shown = url === statusline.SHOWN; // what is sent back is shown as the status line
    const fromStatusLine = shown || url === statusline.ROUTE;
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
        // the status line command prints whatever comes back: nothing, unless
        // the figures are wanted there
        let context = null;
        try {
          if (payload && typeof payload === 'object' && !Array.isArray(payload)) context = handleStatusLine(payload);
        } catch {}
        const text = shown && config.statusLineShow ? statusLineText(context) : '';
        if (text) {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(text);
        } else {
          res.statusCode = 204;
          res.end();
        }
        return;
      }
      // (an array is an object too, and no payload)
      const whole = Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload);
      if (!whole) payload = salvagePayload(body);
      // one too big to keep whole is not all there to be read, so it is not
      // one to answer from here
      const ask = whole && match[2] && canAsk(payload) ? holdAsk(res, payload) : null;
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
    // a process that ended without tidying up leaves its file behind, and the
    // session resumed since has another: the one started last is the session's
    const other = byId.get(rec.id);
    if (!other || (rec.startedAt || 0) >= (other.startedAt || 0)) byId.set(rec.id, rec);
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

// May this record's process be taken for the session's own?
function attachable(id, s, rec) {
  return Boolean(rec) && !s.pid && !s.noPid && badPids.get(id) !== rec.pid;
}

function identifySession(id) {
  const s = sessions.get(id);
  if (!s) return;
  const rec = registryNow().byId.get(id);
  if (attachable(id, s, rec)) attachProcess(id, s, rec);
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
    if (attachable(id, s, rec)) {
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
        noteEnded(id, s, sessionLabels().get(id));
        sessions.delete(id);
        extras.delete(id);
        reaped.set(id, { at: now, pid: s.pid });
        while (reaped.size > 200) reaped.delete(reaped.keys().next().value);
        contextReads.delete(id);
        changed = true;
        continue;
      }
    }
    if (!rec) continue;
    if (applyRegistryName(s, rec)) changed = true;
    const fix = registry.dialog(s, rec) || registry.drift(s, rec, now);
    if (fix) {
      const was = s.state;
      const before = statsLib.mark(s);
      sessionLib.correct(s, fix, now);
      livenessLog(`drift ${short} ${was} -> ${s.state} (registry ${rec.status}${rec.waitingFor ? `: ${rec.waitingFor}` : ''})`);
      // (as of when Claude Code wrote it down, which may be from before the widget was started)
      noteStats(before, s, Math.min(now, fix.since || now));
      changed = true;
    }
    if (passTime(id, s, rec, now)) changed = true;
  }
  let holdFor = 0; // until the first of the records held back below is old enough
  for (const rec of reg.byId.values()) {
    if (sessions.has(rec.id) || !alive(rec.pid, null, rec.pstart)) continue;
    // (the record of a process just found gone; the same id under another
    // process is the session resumed)
    const was = reaped.get(rec.id);
    if ((was && was.pid === rec.pid && now - was.at < REAP_GUARD_MS) || badPids.get(rec.id) === rec.pid) continue;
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
    // (one found that has been idle too long already is not left up for a minute)
    putAwayIdle();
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

function hookOptions() {
  return { port: config.port, answer: config.answer };
}

function hooksInstalled() {
  return hooksLib.installed(readJson(CLAUDE_SETTINGS));
}

// true when every event we subscribe to carries exactly the hook installHooks
// writes now (an older install may predate some events, the async tool hooks,
// or a port change; or one of ours may share a group with a hook of the user's)
function hooksComplete() {
  return hooksLib.complete(readJson(CLAUDE_SETTINGS), hookOptions());
}

// a timestamped copy beside settings.json, before each change we make to it;
// the newest few are kept
const BACKUPS_KEPT = 10;
function backupClaudeSettings() {
  const tag = `${path.basename(CLAUDE_SETTINGS)}.backup-stoplight-`;
  try {
    fs.copyFileSync(CLAUDE_SETTINGS, `${CLAUDE_SETTINGS}.backup-stoplight-${Date.now()}`);
    const old = fs
      .readdirSync(CLAUDE_DIR)
      .filter((name) => name.startsWith(tag) && /^\d+$/.test(name.slice(tag.length)))
      .sort((a, b) => Number(b.slice(tag.length)) - Number(a.slice(tag.length)))
      .slice(BACKUPS_KEPT);
    for (const name of old) fs.unlinkSync(path.join(CLAUDE_DIR, name));
  } catch {}
}

function installHooks(interactive) {
  let settings = {};
  if (fs.existsSync(CLAUDE_SETTINGS)) {
    settings = readJson(CLAUDE_SETTINGS);
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      dialog.showErrorBox(
        'Clawd',
        `${CLAUDE_SETTINGS} could not be parsed as JSON, so hooks were NOT installed. ` +
          `Fix the file and use "Install Claude Code hooks" in the tray menu.`
      );
      return false;
    }
    backupClaudeSettings();
  }
  // (only what is ours is replaced: lib/hooks.js)
  hooksLib.install(settings, hookOptions());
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
  if (!settings || !hooksLib.installed(settings)) return;
  backupClaudeSettings();
  hooksLib.remove(settings);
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
  // Alt+F4 with the keyboard on the panel would close the widget's one window
  // for good: it shuts the panel instead, and only quitting closes the window.
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.webContents.send('shut');
  });
  win.on('closed', () => {
    win = null;
  });
  // The page is all there is to see. If its process dies, it is loaded again.
  win.webContents.on('render-process-gone', (_e, details) => {
    livenessLog(`the page's process is gone (${details && details.reason}); loading it again`);
    if (quitting || !win || win.isDestroyed() || (details && details.reason === 'clean-exit')) return;
    setTimeout(() => {
      if (win && !win.isDestroyed()) win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    }, 1000);
  });
  clicksPass = false;
  letClicksPass();
  // (at some display scales a window is first made a pixel or two larger than
  // asked: placed again, it is the size it should be)
  win.setBounds(Object.assign({ x: pos.x, y: pos.y }, winSize()));
}

// ---------------------------------------------------------------- settings window

const SETTINGS_W = 640;
const SETTINGS_H = 440; // until the page has said how tall it is

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = new BrowserWindow({
    parent: ownerWin,
    width: SETTINGS_W,
    height: SETTINGS_H,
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

// Light or dark with Windows, or one of them always: for the widget, its
// settings and its menus alike.
function applyTheme() {
  nativeTheme.themeSource = config.theme;
}

function applySettings(next) {
  const was = Object.assign({}, config);
  const flag = (key, dflt) => (typeof next[key] === 'boolean' ? next[key] : dflt);
  config.port = clampInt(next.port, 1024, 65535, was.port);
  config.sizePct = clampInt(next.sizePct, SIZE_MIN, SIZE_MAX, was.sizePct);
  config.pruneHours = clampInt(next.pruneHours, 1, 168, was.pruneHours);
  config.idleHours = clampInt(next.idleHours, 0, 168, was.idleHours);
  config.notifyAfterSec = clampInt(next.notifyAfterSec, 0, 3600, was.notifyAfterSec);
  for (const key of ['statusLine', 'statusLineShow', 'usageRenew', 'dimIdle', 'clickThroughIdle', 'hideFullscreen', 'notify', 'notifySound', 'notifyDone', 'notifyUsage', 'answer']) {
    config[key] = flag(key, Boolean(was[key]));
  }
  if (THEMES.includes(next.theme)) config.theme = next.theme;
  if (typeof next.pushUrl === 'string') {
    const url = next.pushUrl.trim();
    if (!url || pushLib.addressOf(url)) config.pushUrl = url;
  }
  config.shortcut = shortcutOf(next.shortcut, was.shortcut);
  saveConfig();
  if (config.theme !== was.theme) applyTheme();
  if (config.shortcut !== was.shortcut) setShortcut();
  const portChanged = config.port !== was.port;
  if (portChanged) restartServer();
  if (!config.answer) for (const ask of [...asks.keys()]) letGo(ask);
  // hooks embed the port in their URL, and one of them whether it waits
  if ((portChanged || config.answer !== was.answer) && hooksInstalled()) installHooks(false);
  // so does the status line command, and whether what comes back is shown
  if (!config.statusLine && was.statusLine) removeStatusLine();
  else if (config.statusLine && hooksInstalled() && (portChanged || !was.statusLine || config.statusLineShow !== was.statusLineShow)) installStatusLine();
  if (config.sizePct !== was.sizePct) applyWidgetSize();
  if (typeof next.autostart === 'boolean' && next.autostart !== autostartEnabled()) setAutostart(next.autostart);
  if (config.hideFullscreen !== was.hideFullscreen) watchFullscreen();
  sendConfigToWidget();
  pushState();
}

// What the settings page shows.
function settingsForPage() {
  return {
    port: config.port,
    sizePct: config.sizePct,
    pruneHours: config.pruneHours,
    idleHours: config.idleHours,
    dimIdle: !!config.dimIdle,
    clickThroughIdle: !!config.clickThroughIdle,
    hideFullscreen: !!config.hideFullscreen,
    theme: config.theme,
    notify: !!config.notify,
    notifyAfterSec: config.notifyAfterSec,
    notifySound: !!config.notifySound,
    notifyDone: !!config.notifyDone,
    notifyUsage: !!config.notifyUsage,
    pushUrl: config.pushUrl,
    answer: !!config.answer,
    shortcut: config.shortcut,
    shortcutTaken,
    statusLine: !!config.statusLine,
    statusLineShow: !!config.statusLineShow,
    usageRenew: !!config.usageRenew,
    // how the status line stands: 'plain' or 'wrap' when ours is in place,
    // 'kept' when the user's own was left alone, otherwise not installed
    statusLineState: statusLineInstalled() ? config.statusLineState || 'plain' : config.statusLineState === 'kept' ? 'kept' : 'off',
    autostart: autostartEnabled(),
    hooksInstalled: hooksInstalled(),
    updateReady,
    sizeMin: SIZE_MIN,
    sizeMax: SIZE_MAX,
    version: app.getVersion(),
  };
}

function refreshSettingsPage() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings', settingsForPage());
}

// The buttons on the settings page. Each resolves to { note }: a sentence for
// the page to show beside the button, or none.
async function settingsAction(name) {
  switch (name) {
    case 'check-updates':
      return { note: await checkForUpdatesQuietly() };
    case 'install-update':
      if (updateReady && updater) installUpdate();
      return { note: updateReady ? '' : 'There is no update waiting.' };
    case 'open-data':
      shell.openPath(DATA_DIR);
      return {};
    case 'open-log':
      if (!fs.existsSync(LIVENESS_LOG)) return { note: 'Nothing has been logged yet.' };
      shell.openPath(LIVENESS_LOG);
      return {};
    case 'open-claude':
      if (fs.existsSync(CLAUDE_SETTINGS)) shell.showItemInFolder(CLAUDE_SETTINGS);
      else shell.openPath(CLAUDE_DIR);
      return {};
    case 'test-push': {
      const why = await sendToPhone({ title: 'Clawd', body: 'This is what a notification from Clawd looks like.' });
      return { note: why || 'Sent. It should be on your phone in a moment.' };
    }
    case 'reset-sessions':
      resetSessions();
      return { note: 'The list has been cleared.' };
    case 'toggle-hooks':
      return { note: toggleHooks(false) };
    default:
      return {};
  }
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
  } else if (win && !win.isDestroyed()) {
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
  sendToPhone({ title: a.title, body: a.body, urgent: a.kind === 'wait' });
}

// The same notification, posted to the user's phone if they have given an
// address for that (lib/push.js). Resolves to null when it went, or to why it
// did not; nothing is made of a failure but a line in the log.
const PUSH_TIMEOUT_MS = 8000;

async function sendToPhone(what, address = config.pushUrl) {
  const req = pushLib.request(address, what);
  if (!req) return address ? 'That is not an ntfy address.' : 'No address has been given.';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), PUSH_TIMEOUT_MS);
  try {
    const res = await fetch(req.url, Object.assign({ signal: ctl.signal }, req.options));
    if (res.ok) return null;
    livenessLog(`phone: the server answered ${res.status}`);
    return `The server answered ${res.status}.`;
  } catch (err) {
    const why = err && err.name === 'AbortError' ? 'it did not answer in time' : (err && err.cause && err.cause.code) || (err && err.message) || 'the request failed';
    livenessLog(`phone: not sent (${why})`);
    return `It could not be reached (${why}).`;
  } finally {
    clearTimeout(timer);
  }
}

// Hold notifications off: for so many minutes, until tomorrow morning
// ('morning'), or no longer (0).
function snooze(how) {
  const now = Date.now();
  if (how === 'morning') {
    const d = new Date(now);
    // (before the morning hour, "tomorrow morning" is this coming one)
    if (d.getHours() >= MORNING_HOUR) d.setDate(d.getDate() + 1);
    d.setHours(MORNING_HOUR, 0, 0, 0);
    config.snoozeUntil = Math.min(d.getTime(), now + SNOOZE_MAX_MS);
  } else {
    config.snoozeUntil = how > 0 ? now + Math.min(how * 60 * 1000, SNOOZE_MAX_MS) : 0;
  }
  saveConfig();
  pushState();
  checkLimits();
}

// ------------------------------------------------------- news of the limits

// A limit is nearly used up, or one that was has reset (lib/limits.js). Each is
// said once, as a notification of its own that stays until it is dismissed.
let limitsMemory = limitsLib.createMemory();
let limitsTimer = null;
const limitsSaid = []; // the titles of the last few, for the scripted run to read
const limitToasts = new Set();

function checkLimits() {
  clearTimeout(limitsTimer);
  limitsTimer = null;
  const now = Date.now();
  const { list, next, changed } = limitsLib.check(usageState.readings, limitsMemory, now);
  if (changed) saveUsage();
  // (what comes up while notifications are held off, or turned off, is not
  // saved up for later: by then it is old news)
  if (config.notifyUsage && !snoozed() && Notification.isSupported()) {
    for (const a of list) {
      const toast = new Notification({ title: a.title, body: a.body, icon: iconImage(), silent: !config.notifySound });
      toast.on('click', openPanel);
      toast.on('failed', (_e, err) => livenessLog(`notification failed: ${err}`));
      // kept while it is up, so that a click on it is still heard
      limitToasts.add(toast);
      while (limitToasts.size > 12) limitToasts.delete(limitToasts.values().next().value);
      toast.on('close', () => limitToasts.delete(toast));
      toast.show();
      sendToPhone({ title: a.title, body: a.body });
      limitsSaid.push(a.title);
      while (limitsSaid.length > 20) limitsSaid.shift();
      livenessLog(`usage: said "${a.title}"`);
    }
  }
  // (a timer cannot be set further off than 24.8 days: a week is far enough)
  if (next) limitsTimer = setTimeout(checkLimits, Math.min(Math.max(1000, next - now + 1000), 7 * 24 * 60 * 60 * 1000));
}

// ------------------------------------------------------------- the day's work

// Turns finished, how long Claude worked on them, and how often it waited for
// the user: lib/stats.js keeps the count from the changes main.js tells it of.
const STATS_PATH = path.join(DATA_DIR, 'stats.json');
let statsState = statsLib.createState();
let statsSaveTimer = null;

function loadStats() {
  statsState = statsLib.restore(readJson(STATS_PATH), Date.now());
}

function flushStats() {
  if (!statsSaveTimer) return;
  clearTimeout(statsSaveTimer);
  statsSaveTimer = null;
  try {
    writeJson(STATS_PATH, statsLib.serialize(statsState));
  } catch {}
}

// A session has just changed (`before`: lib/stats.js's mark of it as it was).
function noteStats(before, s, now) {
  if (!statsLib.note(statsState, before, s, now)) return;
  statsLib.prune(statsState, now);
  if (!statsSaveTimer) statsSaveTimer = setTimeout(flushStats, 2000);
  pushActivity();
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

// What the plates show beyond the sessions and the limits: the activity
// figures, and the day's work with them. Asked for often (each turn that ends),
// and adding up the books takes a moment, so they are added up at most this
// often.
const ACTIVITY_SUM_MS = 5000;
let activitySum = null; // { at, summary }

function activityNow() {
  const now = Date.now();
  if (!activitySum || Math.abs(now - activitySum.at) > ACTIVITY_SUM_MS) activitySum = { at: now, summary: activityLib.summary(activityState, now) };
  return activitySum.summary;
}

function pushActivity() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('activity', Object.assign({}, activityNow(), { work: statsLib.summary(statsState, Date.now()) }));
}

async function refreshActivity(reason) {
  if (activityBusy) return;
  // the windows move on even when nothing new was written
  // (a clock put back since must not hold it up: hence either way round)
  if (reason !== 'startup' && Math.abs(Date.now() - activityAt) < ACTIVITY_SPACING_MS) {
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
    activitySum = null;
    sessionTotals = null;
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
  const saved = readJson(USAGE_PATH);
  usageState = usageLib.restore(saved, Date.now());
  limitsMemory = limitsLib.restore(saved && saved.limits);
}

function saveUsage() {
  if (usageSaveTimer) return;
  usageSaveTimer = setTimeout(flushUsage, 500);
}

function flushUsage() {
  if (!usageSaveTimer) return;
  clearTimeout(usageSaveTimer);
  usageSaveTimer = null;
  try {
    writeJson(USAGE_PATH, Object.assign(usageLib.serialize(usageState), { limits: limitsMemory }));
  } catch {}
}

function pushUsage() {
  if (win && !win.isDestroyed()) win.webContents.send('usage', usageLib.snapshot(usageState, Date.now()));
  checkLimits();
}

// Claude Code's status line has run: the session data it was handed, with the
// 5-hour and weekly figures in it once the API has reported them.
function handleStatusLine(payload) {
  if (typeof payload.clawd_selftest === 'string') {
    const seen = wrapperTrials.get(payload.clawd_selftest);
    if (seen) seen();
    return null;
  }
  // an idle session's status line still carries the figures of its last
  // reply, however long ago that was (see applyStatusLine)
  const now = Date.now();
  const s = typeof payload.session_id === 'string' ? sessions.get(payload.session_id) : null;
  // Only a session whose hooks have just been heard is known to have just
  // replied. One that is not on the widget, one known only from the registry,
  // and one that has sat at a prompt or in a long command, may all be passing
  // on figures hours old.
  const heard = Boolean(s && !s.registryOnly);
  const fresh = heard && now - s.lastEvent <= STATUS_FRESH_MS;
  const context = contextLib.fromStatusLine(payload);
  // what the session has cost, and the lines it has changed, by Claude Code's
  // own count
  const cost = payload.cost && typeof payload.cost === 'object' ? payload.cost : null;
  const figure = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  if (s && cost) {
    const extra = { cost: figure(cost.total_cost_usd), added: figure(cost.total_lines_added), removed: figure(cost.total_lines_removed) };
    if (JSON.stringify(extra) !== JSON.stringify(extras.get(payload.session_id))) {
      extras.set(payload.session_id, extra);
      if (!context) pushState();
    }
  }
  if (s && context) {
    s.context = Object.assign({}, s.context, context, { tokens: null, exact: true });
    pushState();
  }
  const readings = usageLib.fromStatusLine(payload, now);
  if (usageLib.applyStatusLine(usageState, readings, { now, fresh, activeAt: heard ? s.lastEvent : 0 })) {
    saveUsage();
    pushUsage();
  }
  return context ? context.percent : null;
}

// What Claude Code is to show as its status line, when the user has asked for
// the figures there: `context` is this session's, as its own status line gave
// it.
function statusLineText(context) {
  const now = Date.now();
  return statusline.line({ bars: usageLib.snapshot(usageState, now).bars.filter((b) => now - b.asOf < usageLib.KEEP_MS / 8), context, now });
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
  if (usageLib.settleClock(usageState, now)) saveUsage();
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

// The status line goes wherever the hooks are, unless it has been turned off:
// with the hooks gone, nothing would take it out later.
function statusLineWanted() {
  return Boolean(config.statusLine) && hooksInstalled();
}

// Make settings.json's statusLine ours, if it is not already. Quiet: there is
// nothing here the user needs to answer.
async function installStatusLine() {
  // the commands are Windows ones, and so is everything they are run through
  if (statusLineBusy || process.platform !== 'win32') return;
  statusLineBusy = true;
  try {
    const read = () => (fs.existsSync(CLAUDE_SETTINGS) ? readJson(CLAUDE_SETTINGS) : {});
    const ctx = () => ({ port: config.port, dir: DATA_DIR, saved: savedStatusLine(), show: config.statusLineShow });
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
      // turned off, or the hooks taken out, while the wrapper was being tried
      if (!statusLineWanted()) {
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
    if (!statusLineWanted() && statusLineInstalled()) removeStatusLine();
    refreshSettingsPage(); // (it says how the status line stands)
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
  // out of sight behind a full-screen app, it is not there to be pointed at
  if (hiddenForFullscreen) {
    pointer(-1000, -1000);
    return;
  }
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

// ------------------------------------------------------------ full-screen apps

// The widget stays above every window, a film's or a game's too. If the user
// would rather it did not, it is hidden while a full-screen window is in front
// on its display, and comes back when that window goes, or sooner if Claude
// needs them: that is what it is for.
const FULLSCREEN_MS = 1500;
let fullscreenTimer = null;
let hiddenForFullscreen = false;

function checkFullscreen() {
  if (!win || win.isDestroyed()) return;
  const lamp = sessionLib.lamp(sessions.values());
  const needed = lamp === 'permission' || lamp === 'failed';
  let covered = false;
  if (config.hideFullscreen && !needed && !live.open && !menuUp) {
    try {
      covered = desk.fullscreenOver(win.getNativeWindowHandle());
    } catch (err) {
      livenessLog(`full screen: ${err && err.message}`);
    }
  }
  if (covered === hiddenForFullscreen) return;
  hiddenForFullscreen = covered;
  if (covered) win.hide();
  else win.showInactive();
}

function watchFullscreen() {
  clearInterval(fullscreenTimer);
  fullscreenTimer = config.hideFullscreen && desk.available ? setInterval(checkFullscreen, FULLSCREEN_MS) : null;
  checkFullscreen();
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
    refreshSettingsPage();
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

// The same, asked from the settings page: the answer is a sentence for it to
// show, with no dialog.
async function checkForUpdatesQuietly() {
  if (!updater) return 'Updates are only looked for in the installed app.';
  if (updateReady) return `Version ${updateReady} is ready to install.`;
  try {
    const r = await updater.checkForUpdates();
    const latest = r && r.updateInfo && r.updateInfo.version;
    const newer = r && typeof r.isUpdateAvailable === 'boolean' ? r.isUpdateAvailable : Boolean(latest && latest !== app.getVersion());
    return newer ? `Version ${latest} is downloading.` : `This is the latest (${app.getVersion()}).`;
  } catch (err) {
    return `It could not be looked for (${(err && err.message ? String(err.message).split('\n')[0] : 'no answer').slice(0, 80)}).`;
  }
}

function installUpdate() {
  if (!updater || !updateReady) return;
  // (it closes the windows itself, before the app says it is quitting)
  quitting = true;
  updater.quitAndInstall();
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
  if (s && !sessions.has(id)) {
    // what it was asking was let go of when it was taken off (sweepAsks): it is
    // still up in its own window, and can only be answered there now
    for (const ask of sessionLib.openAsks(s)) if (!asks.has(ask)) sessionLib.unask(s, ask);
    sessions.set(id, s);
  }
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

// Take up a session that has ended where it left off: a terminal in its folder,
// with Claude Code resuming it (lib/terminal.js). With no id, a new session in
// that folder.
async function resumeSession(id, cwd) {
  let where = os.homedir();
  try {
    if (cwd && fs.statSync(cwd).isDirectory()) where = cwd;
  } catch {}
  const how = await terminalLib.open(id, where, spawn);
  livenessLog(`${id === null ? 'start' : `resume ${String(id).slice(0, 8)}`}: ${how ? `opened with ${how}` : 'no terminal could be opened'}`);
  if (!how) dialog.showErrorBox('Clawd', `No terminal could be opened. To do it yourself, open one in ${where} and run:\n\n${id === null ? 'claude' : terminalLib.resumeCommand(id) || 'claude --resume'}`);
}

// "5m ago", "3h ago", "2d ago"
function ago(at) {
  const m = Math.max(0, Math.floor((Date.now() - at) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  return m < 48 * 60 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}

// (a name with an ampersand in it would have Windows underline its next letter)
const menuText = (s) => String(s).replace(/&/g, '&&');

// A right-click on a session: what can be done with that session, and nothing
// else, so it is all within reach of the pointer.
function buildSessionMenu(id) {
  const s = sessions.get(id);
  // (a folder, and nothing else that could be opened by that name)
  let cwd = null;
  try {
    if (s && s.cwd && fs.statSync(s.cwd).isDirectory()) cwd = s.cwd;
  } catch {}
  const resume = terminalLib.resumeCommand(id);
  return Menu.buildFromTemplate([
    { label: 'Go to its window', click: () => goToSession(id) },
    { label: 'Open its folder', enabled: Boolean(cwd), click: () => shell.openPath(cwd) },
    { label: "Copy its folder's path", enabled: Boolean(s && s.cwd), click: () => clipboard.writeText(s.cwd) },
    { label: 'Copy the command to resume it', enabled: Boolean(resume), click: () => clipboard.writeText(resume) },
    { type: 'separator' },
    { label: 'Remove from the list', click: () => removeSessions([id]) },
  ]);
}

const MENU_SESSIONS = 8; // as many as the tray menu lists
const MENU_FOLDERS = 8; // and as many folders to start a session in

// The folders Claude Code has lately been used in, likeliest first: those of
// the sessions running, of those that have ended, and of the week's work.
// Only ones that are still there, on this computer.
function recentFolders() {
  const seen = new Set();
  const list = [];
  const all = [...[...sessions.values()].map((s) => s.cwd), ...ended.map((e) => e.cwd), ...((activitySum && activitySum.summary.projects) || []).map((p) => p.cwd)];
  for (const cwd of all) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || /^[\\/]{2}/.test(cwd) || renewal.isRunDir(cwd, RENEW_DIR, process.platform)) continue;
    const key = path.resolve(cwd).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (!fs.statSync(cwd).isDirectory()) continue;
    } catch {
      continue;
    }
    list.push(cwd);
    if (list.length >= MENU_FOLDERS) break;
  }
  return list;
}

// what a session is doing, in a word, for a menu
function stateWord(v) {
  if (v.wait) return v.wait.kind === 'question' ? 'has a question' : v.wait.kind === 'plan' ? 'has a plan to review' : 'needs you';
  if (v.failure && v.unread) return 'stopped';
  if (v.state === 'working') return 'working';
  return v.unread ? 'finished' : 'ready';
}

function resetSessions() {
  sessions.clear();
  dismissed.clear();
  removed.clear();
  extras.clear();
  persistSessions();
  pushState();
  syncSessions(); // those still running come back at once
}

// Put the hooks in, or take them out, whichever they are not. The status line
// goes with them: it is one more thing Claude Code runs for us. Returns a
// sentence saying what came of it; `interactive` says so in a dialog as well.
function toggleHooks(interactive) {
  if (hooksInstalled()) {
    // the status line is put back to how it was first; with the hooks gone,
    // nothing would take it out later
    if (statusLineInstalled() && !removeStatusLine()) {
      const why = `The status line command could not be removed from ${CLAUDE_SETTINGS}, so the hooks were left in place too. Check that the file is valid JSON and try again.`;
      if (interactive) dialog.showErrorBox('Clawd', why);
      return 'They could not be removed: settings.json could not be read.';
    }
    removeHooks(interactive);
    return hooksInstalled() ? 'They could not be removed.' : 'Removed. Claude Code no longer reports to the widget.';
  }
  if (!installHooks(interactive)) return 'They could not be installed: settings.json could not be read or written.';
  if (config.statusLine) installStatusLine();
  return 'Installed. Sessions already running pick them up by themselves.';
}

// The menu of the tray icon, and for a right-click anywhere else on the widget.
function buildMenu() {
  const list = sessionList();
  const running = list.slice(0, MENU_SESSIONS).map((v) => ({
    label: `${menuText(v.label)} · ${stateWord(v)}`,
    click: () => goToSession(v.id),
  }));
  if (list.length > MENU_SESSIONS) running.push({ label: `and ${list.length - MENU_SESSIONS} more`, enabled: false });
  const folders = recentFolders();
  const recent = ended
    .filter((e) => !sessions.has(e.id))
    .map((e) => ({ label: `${menuText(e.label)} · ${ago(e.at)}`, click: () => resumeSession(e.id, e.cwd) }));
  return Menu.buildFromTemplate([
    { label: `Clawd v${app.getVersion()}`, enabled: false },
    { type: 'separator' },
    ...running,
    ...(running.length ? [{ type: 'separator' }] : []),
    { label: 'Settings…', click: openSettings },
    snoozed()
      ? { label: `End snooze (until ${clockTime(config.snoozeUntil)})`, click: () => snooze(0) }
      : {
          label: 'Snooze notifications',
          submenu: [
            { label: 'For 30 minutes', click: () => snooze(30) },
            { label: 'For an hour', click: () => snooze(60) },
            { label: 'For 4 hours', click: () => snooze(240) },
            { label: 'Until tomorrow morning', click: () => snooze('morning') },
          ],
        },
    // sessions that have ended, to be taken up again where they left off
    ...(recent.length ? [{ label: 'Resume a session', submenu: recent }] : []),
    // and a new one, in a folder Claude Code has lately been used in
    ...(folders.length ? [{ label: 'Start a session in', submenu: folders.map((cwd) => ({ label: menuText(folderName(cwd) || cwd), click: () => resumeSession(null, cwd) })) }] : []),
    { type: 'separator' },
    // and bring back any that were removed by hand, if they are still running
    { label: 'Reset sessions (clear the lamp)', click: resetSessions },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: autostartEnabled(),
      click: (item) => setAutostart(item.checked),
    },
    { label: hooksInstalled() ? 'Remove Claude Code hooks' : 'Install Claude Code hooks', click: () => toggleHooks(true) },
    {
      label: 'Open Claude settings folder',
      click: () => (fs.existsSync(CLAUDE_SETTINGS) ? shell.showItemInFolder(CLAUDE_SETTINGS) : shell.openPath(CLAUDE_DIR)),
    },
    { type: 'separator' },
    updateReady
      ? { label: `Restart to install v${updateReady}`, click: installUpdate }
      : { label: 'Check for updates…', click: checkForUpdatesManually },
    { label: 'Quit', click: () => app.quit() },
  ]);
}

// Opens the panel and leaves it open, with the keyboard on it, until the user
// presses Esc or goes elsewhere; asked again, it closes. The way in for the
// keyboard, and for a widget set to let clicks through.
function openPanel() {
  if (!win || win.isDestroyed()) return;
  hiddenForFullscreen = false; // asked for, it is shown whatever is in front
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
  // (the plate with the activity figures on it: the usage, or the day's work)
  const usage = Boolean(r.open && r.usage);
  const wasOpen = live.open;
  live = {
    open: Boolean(r.open),
    pinned: Boolean(r.open && r.pinned),
    usage,
    rects: (Array.isArray(r.rects) ? r.rects : []).filter((q) => q && [q.x, q.y, q.w, q.h].every(Number.isFinite)),
  };
  if (live.open !== wasOpen) letClicksPass();
  // The panel has opened, however it was opened: what it shows is worth
  // bringing up to date. (Both are spaced out by those who do them.)
  if (live.open && !wasOpen) {
    refreshUsage('hover');
    refreshActivity('open');
  }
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
ipcMain.on('widget:answer', (_e, ask, allow, always) => answerAsk(String(ask), allow === true, always === true));
ipcMain.on('widget:remove', (_e, id) => removeSessions([String(id)]));
ipcMain.on('widget:restore', (_e, id) => restoreSession(String(id)));
ipcMain.on('widget:focus-session', (_e, id) => goToSession(String(id || '')));
ipcMain.handle('settings:get', () => settingsForPage());
ipcMain.handle('settings:action', async (_e, name) => {
  try {
    const result = (await settingsAction(String(name))) || {};
    refreshSettingsPage();
    return result;
  } catch (err) {
    livenessLog(`settings: ${name} failed (${err && err.message})`);
    return { note: 'That did not work. The log says why.' };
  }
});
// The page's own height: the window is as tall as that, or as the display
// allows, and then the page scrolls.
ipcMain.on('settings:height', (_e, height) => {
  if (!settingsWin || settingsWin.isDestroyed()) return;
  const area = screen.getDisplayMatching(settingsWin.getBounds()).workArea;
  settingsWin.setContentSize(SETTINGS_W, clampInt(height, 200, Math.max(200, area.height - 60), SETTINGS_H));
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
  applySettings(s && typeof s === 'object' ? s : {});
  return settingsForPage();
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
      size: winSize(),
      scale: scale(),
      usage: usageLib.snapshot(usageState, Date.now()),
      activity: activityLib.summary(activityState, Date.now()),
      work: statsLib.summary(statsState, Date.now()),
    }),
    // sessions that have ended and can be taken up again, by name
    resumable: () => ended.map((e) => e.label),
    // the news of the limits that has been given, by its title
    limitsSaid: () => limitsSaid.slice(),
    // the usage figures in Claude Code's own status line, or not
    showUsage: (on) => {
      config.statusLineShow = on;
    },
    hideFullscreen: (on) => {
      config.hideFullscreen = on;
      watchFullscreen();
    },
    visible: () => win.isVisible(),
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
    applyTheme();
    loadSessions();
    loadUsage();
    loadActivity();
    loadStats();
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
    watchFullscreen();
    checkLimits();
    // a docked widget follows its screen edge when the work area changes
    // (taskbar hidden/shown/resized, display added/removed, DPI change)
    screen.on('display-metrics-changed', replaceWindow);
    screen.on('display-added', replaceWindow);
    screen.on('display-removed', replaceWindow);
    if (!SMOKE) initAutoUpdate();
    // (asleep, its timers stand still: look again on waking)
    powerMonitor.on('resume', () => {
      syncSessions();
      checkLimits();
      refreshUsage('timer');
    });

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

  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    // what was waiting a moment to be written is written now
    flushSessions();
    flushUsage();
    flushStats();
  });
  app.on('window-all-closed', () => app.quit());
}
