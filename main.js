const { app, BaseWindow, BrowserWindow, Tray, Menu, Notification, globalShortcut, nativeImage, nativeTheme, screen, powerMonitor, dialog, shell, clipboard, ipcMain } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const G = require('./renderer/geometry.js'); // the opened widget's shape, shared with the page
const Pace = require('./renderer/pace.js'); // what a limit is called, and which one the lamp's ring may be set to
const { readJson, readKept, setAside, writeFile, writeChanged, writeJson, changeJson, bringOver } = require('./lib/files');
const { takeOver, insist, missing } = require('./lib/listen');
const sessionLib = require('./lib/sessions');
const registry = require('./lib/registry');
const contextLib = require('./lib/context');
const alertsLib = require('./lib/alerts');
const windowsLib = require('./lib/windows');
const desk = windowsLib.open(); // the desktop's windows and processes
const usageLib = require('./lib/usage');
const updateLib = require('./lib/update');
const activityLib = require('./lib/activity');
const dismissLib = require('./lib/dismiss');
const endedLib = require('./lib/ended');
const savedLib = require('./lib/saved');
const settingsLib = require('./lib/settings');
const placeLib = require('./lib/place');
const statusline = require('./lib/statusline');
const renewal = require('./lib/renew');
const hooksLib = require('./lib/hooks');
const gitLib = require('./lib/git');
const terminalLib = require('./lib/terminal');
const statsLib = require('./lib/stats');
const limitsLib = require('./lib/limits');
const pushLib = require('./lib/push');
const { NAME, SLUG, ROUTE, LEGACY } = require('./lib/app');
const codexLib = require('./lib/codex-sessions');
const codexWatchLib = require('./lib/codex-watch');
const codexUsageLib = require('./lib/codex-usage');
const codexApp = require('./lib/codex-app');
const codexTrust = require('./lib/codex-trust');
const tipLib = require('./lib/tip');
const cloudLib = require('./lib/cloud');
const cloudWatchLib = require('./lib/cloud-watch');
const cloudClaude = require('./lib/cloud-claude');
const cloudCodex = require('./lib/cloud-codex');

// Software rendering: drops the GPU process / shared textures, a big chunk of
// the app's memory footprint. Plenty for a tiny widget with CSS animations.
app.disableHardwareAcceleration();

// Windows shows a toast only for an app id it knows: the installer gives the
// Start Menu shortcut this one (build.appId in package.json). It is also what
// the installer knows an earlier copy by, and what "Start with Windows" is
// filed under, so it has stayed as it was when the widget took its present name.
const APP_ID = 'com.alexyang.claude-stoplight';
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? APP_ID : process.execPath);

// TELLTALE_SMOKE=<folder>: play a scripted session at ourselves, save what the
// widget showed there, and exit (lib/smoke.js). For checking a build unattended.
const SMOKE = process.env.TELLTALE_SMOKE ? path.resolve(process.env.TELLTALE_SMOKE) : '';
// (a run that ends early leaves no report, so one an earlier run left in the
// folder must not be there to be read in its place: scripts/check-smoke.js)
if (SMOKE) fs.rmSync(path.join(SMOKE, 'report.json'), { force: true });

// TELLTALE_DATA_DIR moves the widget's own files, for running a second copy
// under test. Claude Code keeps its files under CLAUDE_CONFIG_DIR when that is
// set, and Codex under CODEX_HOME, so the widget looks there too.
//
// A scripted run writes to all three, so it goes by none of these: each is a
// folder of its own beside what it saves. Whatever it was started with, it can
// never be the user's settings it rewrites. (The programs it starts are told
// the same.)
const own = (name, set, usual) => (SMOKE ? path.join(SMOKE, name) : set || usual);
const DATA_DIR = own('data', process.env.TELLTALE_DATA_DIR, path.join(os.homedir(), `.${SLUG}`));
// Where it kept them under its old name: what is there is brought over, once.
const OLD_DATA_DIR = process.env.TELLTALE_DATA_DIR || SMOKE ? null : path.join(os.homedir(), LEGACY.dataDir);
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const CLAUDE_DIR = own('claude', process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude'));
const CLAUDE_SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
// Claude Code's own config file: beside the folder, or in it when the folder
// has been moved
const CLAUDE_CONFIG = process.env.CLAUDE_CONFIG_DIR || SMOKE ? path.join(CLAUDE_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');
// Codex's folder: its hooks, the trust its user has given them, whether it is
// signed in (the file is looked for, and read only to ask after its cloud
// sessions, when its user has asked for those), its sessions as it writes
// them, and the names it has given them.
const CODEX_DIR = own('codex', process.env.CODEX_HOME, path.join(os.homedir(), '.codex'));
const CODEX_HOOKS = path.join(CODEX_DIR, 'hooks.json');
const CODEX_CONFIG = path.join(CODEX_DIR, 'config.toml');
const CODEX_AUTH = path.join(CODEX_DIR, 'auth.json');
const CODEX_SESSIONS = path.join(CODEX_DIR, 'sessions');
const CODEX_ARCHIVED = path.join(CODEX_DIR, 'archived_sessions');
const CODEX_INDEX = path.join(CODEX_DIR, 'session_index.jsonl');
// the script its one hook runs (lib/hooks.js)
const CODEX_SCRIPT = path.join(DATA_DIR, hooksLib.CODEX_SCRIPT);
if (SMOKE) Object.assign(process.env, { TELLTALE_DATA_DIR: DATA_DIR, CLAUDE_CONFIG_DIR: CLAUDE_DIR, CODEX_HOME: CODEX_DIR });

// Electron keeps a profile of its own, and lets only one copy of the program
// run against each (the lock asked for at the end of this file). A copy with
// files of its own keeps its profile with them, so that it runs beside the
// installed one, unless it has been given a profile on the command line.
if ((SMOKE || process.env.TELLTALE_DATA_DIR) && !app.commandLine.hasSwitch('user-data-dir')) {
  const profile = SMOKE ? path.join(SMOKE, 'profile') : path.resolve(DATA_DIR, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
}

const AGENTS = ['claude', 'codex'];
const AGENT_NAMES = { claude: 'Claude', codex: 'Codex' };
const PROGRAM_NAMES = { claude: 'Claude Code', codex: 'Codex' };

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
// most this often while it works (and how much of the end: lib/context.js).
const CONTEXT_SPACING_MS = 10 * 1000;
// A permission prompt that can be answered from the panel is a hook that has
// not returned yet, and Claude Code shows its own prompt meanwhile. It is let
// go of after this long: a subagent's sooner, as Claude Code may refuse those
// itself rather than ask, and it should not be held up for an hour. (The hook
// itself gives up after lib/hooks.js: ASK_HOOK_SEC.)
const ASK_HOLD_MS = 55 * 60 * 1000;
const ASK_HOLD_AGENT_MS = 10 * 60 * 1000;
const DENIED = `The user denied this from the ${NAME} panel. Do not try to do the same thing another way: carry on without it, or ask them.`;
// A Codex request is held for the panel only while its user is somewhere
// else, since Codex shows its own prompt only once the hook has returned; and
// only this long. Codex gives a command half a minute before it hands the turn
// back to the model with the command "still running", and that clock runs on
// while a hook is held (it stops for Codex's own prompt): held longer, the
// model is left to wait on a command nobody has been asked about, and ends its
// turn without it. Seen with Codex 0.180.
const CODEX_HOLD_MS = 20 * 1000;
const CODEX_FRONT_MS = 300; // how often the window in front is looked at meanwhile
// A session with a reviewer of Codex's own gets most requests answered in
// seconds, by that. One still open after this long is taken to be the user's.
const CODEX_REVIEW_MS = 30 * 1000;
// A request the user answers in Codex's own window is answered where the
// widget cannot see. A command that has been running under it this long since
// is taken for the answer (see watchCodexWaits).
const CODEX_RUNNING_MS = 1500;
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
const UPDATE_START_MS = 10 * 1000; // the first, once the widget is up

let win = null;
let quitting = false; // the app is on its way out: until then the widget's window stays
let ownerWin = null; // invisible owner window, see createWindow
let tray = null;
let server = null;
let settingsWin = null;
let config = settingsLib.clean({});
// session_id -> what it is doing and which process it is (lib/sessions.js: blank)
const sessions = new Map();
// session_id -> { at, pid, closed }: when it went, and which process it had:
// one syncSessions found gone (guards against a wrong pid flapping), or, with
// `closed`, one that said itself that it was over (lib/ended.js)
const reaped = new Map();
// session_id -> a process the registry named for it that turned out not to be its own
const badPids = new Map();
// session_id -> when the user took it off the widget (lib/dismiss.js)
let dismissed = new Map();
// session_id -> a session the user has hidden, while it is still open. It is
// shown nowhere, but kept up to date: taking the hiding back shows it as it is
// by then, and when it ends it is noted like any other.
const removed = new Map();
// whose sessions have been looked at since the widget started: Claude Code's
// in its list of processes, Codex's at its locks and files (lib/dismiss.js: idle)
const looked = { claude: false, codex: false };

// ---------------------------------------------------------------- config/state

// (a scripted run with no settings of its own keeps off the port a widget in
// use on the same computer would be listening on)
const SMOKE_PORT = 47716;

// The settings are there and could not be read, and are not copied aside yet.
let configUnread = false;

function loadConfig() {
  const { there, value: saved } = readKept(CONFIG_PATH);
  // (what may be in the file, and what is made of it: lib/settings.js)
  config = settingsLib.clean(saved || (SMOKE ? { port: SMOKE_PORT } : {}));
  if (there && !saved) {
    // The usual ones are used instead, but this is no first start: what one
    // does once (the hooks, "Start with Windows") the user may have undone.
    Object.assign(config, { setupDone: true, codexSetupDone: true, autostartDone: true });
    configUnread = true;
    livenessLog('the settings could not be read, so the usual ones are used');
    try {
      keepUnread();
    } catch (err) {
      livenessLog(`nor could they be copied (${err.message}): nothing is saved until they can be`);
    }
  }
}

// The widget's own files from when it was Clawd, in the folder it had then.
// What is there is copied over the first time there is nothing here: the
// settings (where the lamp is, among them), the sessions, the figures and the
// books. The old folder is left as it is: a copy of the old widget may still
// be running out of it.
const BROUGHT_OVER = ['config.json', 'state.json', 'usage.json', 'activity.json', 'stats.json'];

function moveIn() {
  try {
    // (config.json is what says it has been done: lib/files.js)
    if (bringOver(OLD_DATA_DIR, DATA_DIR, BROUGHT_OVER)) livenessLog(`brought the settings and the books over from ${OLD_DATA_DIR}`);
  } catch (err) {
    livenessLog(`could not bring the old files over (${err && err.message})`);
  }
}

// Is this agent on this computer, and is it to be followed?
const agentDir = (agent) => (agent === 'codex' ? CODEX_DIR : CLAUDE_DIR);
const presence = new Map(); // agent -> { at, there }: asked many times a second, looked up now and then
function agentPresent(agent) {
  const now = Date.now();
  const had = presence.get(agent);
  if (had && Math.abs(now - had.at) < 30 * 1000) return had.there;
  const there = fs.existsSync(agentDir(agent));
  presence.set(agent, { at: now, there });
  return there;
}
const agentOn = (agent) => config[agent] !== false && agentPresent(agent);
const agentsOn = () => AGENTS.filter(agentOn);

// Nothing is written over settings that could not be read before there is a copy
// of them, for the user to take what they want from. Throws where there is none.
function keepUnread() {
  const copy = setAside(CONFIG_PATH);
  configUnread = false;
  if (copy) livenessLog(`what was there is kept in ${copy}`);
}

// Says whether it was written, for what must not go ahead otherwise.
function saveConfig() {
  try {
    if (configUnread) keepUnread();
    writeJson(CONFIG_PATH, config);
    return true;
  } catch (err) {
    livenessLog(`the settings could not be saved (${err.message})`);
    return false;
  }
}

// design units (see renderer/geometry.js) to screen px
function scale() {
  return config.sizePct / 100;
}

// The window, in screen px.
//
// It has room for the opened panel and the plate beside it, and never
// resizes: resizes can't animate smoothly on Windows. At rest all of it but the
// lamp is fully transparent, and it lets the mouse through wherever the widget
// is not (letClicksPass), so it obstructs nothing.
function winSize() {
  return { width: Math.round(G.WINDOW_W * scale()), height: Math.round(G.WINDOW_H * scale()) };
}

function loadSessions() {
  const saved = readJson(STATE_PATH);
  dismissed = dismissLib.restore(saved && saved.dismissed, Date.now());
  ended = restoreEnded(saved && saved.ended, Date.now());
  codexWaits = codexLib.waitsKept(saved && saved.codexWaits);
  if (saved && Array.isArray(saved.sessions)) {
    const now = Date.now();
    const back = (rows) => sessionLib.restoreAll(rows, now).filter(([, s]) => s.pid || now - s.lastEvent <= RESTORE_UNVERIFIED_MS);
    for (const [id, s] of back(saved.hidden)) if (dismissed.has(id)) removed.set(id, s);
    for (const [id, s] of back(saved.sessions)) if (!dismissed.has(id)) sessions.set(id, s);
    pruneSessions();
  }
}

// Sessions that have ended, newest first: [{ id, label, cwd, at, provider }].
// Kept so that one can be taken up again from the tray menu (claude --resume,
// codex resume).
let ended = [];

function restoreEnded(saved, now) {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((e) => e && typeof e.id === 'string' && /^[\w-]{1,80}$/.test(e.id) && typeof e.label === 'string' && typeof e.cwd === 'string' && Number.isFinite(e.at))
    .filter((e) => e.at <= now && now - e.at < ENDED_KEEP_MS)
    .map((e) => ({ id: e.id, label: e.label.slice(0, 80), cwd: e.cwd.slice(0, 400), at: e.at, provider: e.provider === 'codex' ? 'codex' : 'claude' }))
    .slice(0, ENDED_MAX);
}

// A session is over: noted, if it is one worth going back to (lib/ended.js).
function noteEnded(id, s, label) {
  ended = endedLib.note(ended, id, s, label || folderName(s.cwd) || id.slice(0, 8), Date.now(), ENDED_MAX);
}

// And it is remembered for a while that it has gone, and from which process.
function noteGone(id, gone) {
  reaped.delete(id); // (so that the one longest gone is the first to be forgotten)
  reaped.set(id, gone);
  while (reaped.size > 200) reaped.delete(reaped.keys().next().value);
}

// Nothing more is kept of a session: on the widget, or hidden from it.
function forget(id) {
  sessions.delete(id);
  removed.delete(id);
  contextReads.delete(id);
  extras.delete(id);
  codexRestored.delete(id);
  codexHistory.delete(id);
  codexWaits.delete(id);
  codexLeft.delete(id);
}

// A session is over, whether it was on the widget or hidden from it: noted, to
// be taken up again (unless `note` is false), and let go of. One that has ended
// has nothing left to be held off. Returns whether there was one.
function endSession(id, note = true) {
  const s = sessions.get(id) || removed.get(id);
  if (s && note) noteEnded(id, s, sessions.has(id) ? sessionLabels().get(id) : sessionLib.ownLabel(id, s, os.homedir()).label);
  forget(id);
  dismissed.delete(id);
  return Boolean(s);
}

// A hidden session goes back on the widget, as the copy kept of it has it now.
function bringBack(id) {
  const s = removed.get(id);
  removed.delete(id);
  dismissed.delete(id);
  if (!s || sessions.has(id)) return;
  // what it was asking was let go of when it was taken off (sweepAsks): it is
  // still up in its own window, and can only be answered there now
  for (const ask of sessionLib.openAsks(s)) if (!asks.has(ask)) sessionLib.unask(s, ask);
  sessions.set(id, s);
  if (hereCodex(s)) aboutCodex(id, s);
}

// What a hidden session goes on to do, short of being put to use, is taken into
// the copy kept of it. Nothing of it is shown or counted.
function keepHidden(id, event, payload, at, ask) {
  const s = removed.get(id);
  if (!s || !sessionLib.onEvent(s, event, payload, at, ask)) return;
  if (s.provider === 'codex' && event === 'UserPromptSubmit') s.used = true;
  persistSessions();
}

// What changes is written down within PERSIST_MS: a session begun, ended or
// taken off, a request, a turn that ended, a result looked at. Should the
// widget die before then it is lost. When each session was last heard from is
// another matter: that moves with every tool call, a write (which the main
// process stands still for) would come of each, and what goes by it goes by
// minutes. With nothing else changed it is written at most this often.
const PERSIST_MS = 400;
const PERSIST_TIMES_MS = 10 * 1000;
let persistTimer = null;
let persistTimesTimer = null;
let persisted = ''; // how things stood when they were last written (lib/sessions.js: standing)

function persistSessions() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const state = stateNow();
    if (sessionLib.standing(state) !== persisted) writeState(state);
    else if (!persistTimesTimer) persistTimesTimer = setTimeout(flushSessions, PERSIST_TIMES_MS);
  }, PERSIST_MS);
}

function flushSessions() {
  if (persistTimer || persistTimesTimer) writeState(stateNow());
}

function stateNow() {
  // (a cloud session is not kept here: what was last known of it is in the books of its service)
  const rows = (map) => [...map].filter(([, s]) => !s.cloud).map(([id, s]) => [id, sessionLib.serialize(s)]);
  return { sessions: rows(sessions), hidden: rows(removed), dismissed: [...dismissed], ended, codexWaits: codexWaitsNow() };
}

function writeState(state) {
  clearTimeout(persistTimer);
  clearTimeout(persistTimesTimer);
  persistTimer = null;
  persistTimesTimer = null;
  try {
    writeJson(STATE_PATH, state);
    persisted = sessionLib.standing(state);
  } catch {
    persisted = '';
  }
}

// What was waiting a moment to be written is written now: the widget is being
// shut, or Windows is.
function flushAll() {
  flushSessions();
  flushUsage();
  flushStats();
  flushCloud();
}

// ---------------------------------------------------------------- aggregation

const LAMP_LABELS = {
  off: 'No sessions',
  ready: 'Ready',
  working: 'Working',
  failed: 'Stopped on an error',
  permission: 'Needs you',
};

function folderName(cwd) {
  return (cwd && path.basename(cwd)) || null;
}

// What each session is called in the widget (`marked`) and in notifications
// (lib/sessions.js: labels).
const sessionLabels = (marked = false) => sessionLib.labels(sessions, { home: os.homedir(), names: AGENT_NAMES, marked });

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
let sessionTotals = null; // { at, ids, map }

function totalsNow() {
  const now = Date.now();
  // (by who is there and not how many: one may have taken another's place)
  const ids = [...sessions.keys()].join();
  if (!sessionTotals || sessionTotals.ids !== ids || Math.abs(now - sessionTotals.at) > TOTALS_AGE_MS) {
    sessionTotals = { at: now, ids, map: activityLib.sessionTotals(activityState, sessions.keys()) };
  }
  return sessionTotals.map;
}

function sessionList() {
  const labels = sessionLabels(true);
  const totals = totalsNow();
  return [...sessions]
    .map(([id, s]) => {
      const total = totals.get(id);
      return Object.assign(sessionLib.view(id, s, labels.get(id)), extras.get(id), {
        branch: branchOf(s.cwd),
        tokens: total ? total.tokens : null,
      });
    })
    .sort((a, b) => a.rank - b.rank || a.since - b.since);
}

// Something for the lamp to mark, once: 'done' (a long turn has finished) or
// 'flinch' (one was refused, or failed).
function react(type) {
  if (win && !win.isDestroyed()) win.webContents.send('react', { type });
}

function pushState() {
  const lamp = sessionLib.lamp(sessions.values());
  if (win && !win.isDestroyed()) {
    // (whatever a hook may have put in a session, the rest of this still runs)
    try {
      win.webContents.send('state', { lamp, sessions: sessionList(), agents: agentsOn(), found: AGENTS.filter(agentPresent) });
    } catch (err) {
      livenessLog(`state: could not be sent (${err && err.message})`);
    }
  }
  if (tray) {
    showTip(lamp);
    showOnTray(lamp);
  }
  letClicksPass();
  sweepAsks();
  updateToasts();
  scheduleTimes();
  // (hidden behind a full-screen app, it is wanted back the moment Claude needs the user)
  if (hiddenForFullscreen) checkFullscreen();
}

// What the icon by the clock says under the pointer: the state, and each
// agent's usage (lib/tip.js).
let tipShown = '';
let tipTimer = null; // for the reset, or the figure growing old, that will change it with nothing else happening

function showTip(lamp, usage = usageNow()) {
  if (!tray) return;
  const now = Date.now();
  const note = snoozed() ? `Notifications snoozed until ${clockTime(config.snoozeUntil)}` : '';
  const tip = tipLib.text({ name: NAME, state: LAMP_LABELS[lamp], sessions: sessions.size, providers: usage.providers, note, now });
  clearTimeout(tipTimer);
  const next = tipLib.nextChange(usage.providers, now);
  // (a timer cannot be set further off than 24.8 days: a week is far enough)
  if (next) tipTimer = setTimeout(() => showTip(sessionLib.lamp(sessions.values())), Math.min(next - now + 1000, 7 * 24 * 60 * 60 * 1000));
  if (tip === tipShown) return;
  tipShown = tip;
  tray.setToolTip(tip);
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
  for (const [id, s] of [...sessions, ...removed]) {
    // (a copy is only of a session that is still held off)
    if (!removed.has(id) || dismissed.has(id)) {
      // (a Codex session is vouched for by its lock, for as long as that is held,
      // and one in the cloud by its service's list)
      if (s.pid || s.cloud || (s.provider === 'codex' && codexWatch.thread(id))) continue;
      if (s.lastEvent && s.lastEvent >= cutoff) continue;
    }
    forget(id);
    changed = true;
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
  const idle = dismissLib.idle(sessions, config.idleHours, Date.now(), looked);
  if (idle.length) removeSessions(idle);
}

// ---------------------------------------------------------------- hook events

// ---- permission prompts that can be answered from the panel

const asks = new Map(); // which one -> { res, timer, codex }: `codex` is the thread it is of, for one of Codex's
let askCount = 0;

// Only a session with someone at it: a run in a script (claude -p) would wait
// for an answer where it used to be refused at once, and hang. Nor a question
// or a plan, which want more of an answer than yes or no.
function canAsk(payload) {
  if (!config.answer || sessionLib.waitKindOf(payload.tool_name) !== 'permission') return false;
  const rec = registryNow().byId.get(payload.session_id);
  return Boolean(rec && rec.entrypoint && !registry.isScript(rec));
}

// Keep a hook's request open until there is an answer to give it. `codex`: the
// thread it is of, when it is Codex's, and the request: { t, w, hwnd, until }.
function holdAsk(res, payload, codex = null) {
  const ask = `q${(askCount += 1)}`;
  const timer = setTimeout(() => letGo(ask), codex ? Math.max(0, codex.until - Date.now()) : payload.agent_id ? ASK_HOLD_AGENT_MS : ASK_HOLD_MS);
  asks.set(ask, { res, timer, codex });
  res.on('close', () => {
    if (!asks.has(ask)) return;
    clearTimeout(timer);
    asks.delete(ask);
    // Closed from the other end. For Claude Code that is the prompt answered in
    // the session's own window. For Codex it is the hook given up on (the turn
    // was stopped, or it ran out of time): what comes of the request is in its
    // file, as for one that was never held.
    if (codex) {
      codexAsksThere(codex);
      livenessLog(`codex: ${ask} was given up on from Codex's end`);
      for (const s of sessions.values()) sessionLib.unask(s, ask);
      pushState();
      // (if Codex asks in its own window after all, what is answered there is
      // not seen here: watched for, as for one that is let go of)
      watchCodexWaits();
    } else settleAsk(ask);
  });
  if (codex) watchCodexFront();
  return ask;
}

function endAsk(ask, decision) {
  const held = asks.get(ask);
  if (!held) return false;
  clearTimeout(held.timer);
  asks.delete(ask);
  // (given no answer, Codex asks in its own window: looked at before it is told)
  if (held.codex && !decision) codexAsksThere(held.codex);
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
  const held = asks.get(ask);
  if (!endAsk(ask, null)) return;
  for (const s of sessions.values()) sessionLib.unask(s, ask);
  pushState();
  // (Codex asks there now, and what is answered there is not seen here: see watchCodexWaits)
  if (held && held.codex) watchCodexWaits();
}

// `always`: a yes that is to hold from now on, with the rule Claude Code itself
// suggested for it (lib/sessions.js: alwaysOf). Without one to give, it is not
// a yes at all: nothing is allowed that was not asked for.
function answerAsk(ask, allow, always) {
  let decision = allow ? { behavior: 'allow' } : { behavior: 'deny', message: DENIED };
  const held = asks.get(ask);
  if (allow && always) {
    let update = null;
    for (const s of sessions.values()) update = update || sessionLib.alwaysFor(s, ask);
    if (!update) return;
    decision = { behavior: 'allow', updatedPermissions: [update] };
  }
  if (!endAsk(ask, decision)) return;
  livenessLog(`${allow ? (always ? 'allowed from now on' : 'allowed') : 'denied'} ${ask} from the panel`);
  // (Codex's file says so only when the call has run: it is over now)
  if (held && held.codex) codexLib.answered(held.codex.t.f);
  settleAsk(ask);
}

// Those whose wait is over some other way (the turn ended, the session was
// taken off the widget) are not kept waiting.
function sweepAsks() {
  if (!asks.size) return;
  const open = new Set([...sessions.values()].flatMap(sessionLib.openAsks));
  let ended = false;
  for (const ask of [...asks.keys()]) if (!open.has(ask)) ended = endAsk(ask, null) || ended;
  // (one of Codex's may still be up in its own window: watched for, as for one that is let go of)
  if (ended) watchCodexWaits();
}

function handleEvent(event, payload, ask) {
  // without a session id there is nothing to file the event under; a made-up
  // id would be a session no process backs, holding the light for pruneHours
  const id = payload && typeof payload.session_id === 'string' && payload.session_id;
  if (!id || !agentOn('claude')) return;
  // our own run of Claude Code (it loads no hooks; a version that did would land here)
  if (renewal.isRunDir(payload.cwd, RENEW_DIR, process.platform)) return;
  const now = Date.now();
  // a session the user took off the widget stays off until it is put to use
  if (dismissed.has(id)) {
    const what = dismissLib.hidden(event, payload, sessionLib.BLOCKED);
    if (what === 'keep') {
      keepHidden(id, event, payload, now, ask);
      return;
    }
    if (what === 'wake') bringBack(id);
    persistSessions();
  }
  if (event === 'SessionEnd') {
    // (a run too short for the sync to have met it is still in Claude Code's list)
    const ending = sessions.get(id) || removed.get(id);
    const rec = registryNow().byId.get(id);
    if (ending && registry.isScript(rec)) ending.script = true;
    noteGone(id, { at: now, pid: (ending && ending.pid) || (rec && rec.pid) || null, closed: true });
    // (a conversation cleared or swapped for another is not one to go back to
    // by that name: /clear starts a new one, and a resumed one comes back)
    if (!endSession(id, payload.reason !== 'clear')) return;
    persistSessions();
    pushState();
    return;
  }
  const known = sessions.get(id) || null;
  if (!known && endedLib.late(event, reaped.get(id), now)) return;
  const before = statsLib.mark(known);
  const r = sessionLib.onEvent(known, event, payload, now, ask);
  if (!r) return;
  const s = r.session;
  // someone has typed something into it: it is a session worth remembering
  if (event === 'UserPromptSubmit' && s.asked) s.used = true;
  noteStats(before, s, now);
  if (!known) {
    sessions.set(id, s);
    if (reaped.has(id)) {
      // An id we just declared dead is still sending events: the process on
      // record was not its own, or it has been resumed in a new one. That
      // process is never taken for its own again (pruneHours still applies
      // while it has none); any other the registry comes to name is tracked
      // like any session's. (One that said itself that it was over has been
      // taken up again, and may be in the same process.)
      const was = reaped.get(id);
      if (!was.closed && now - was.at < endedLib.GUARD_MS) {
        badPids.set(id, was.pid);
        while (badPids.size > 200) badPids.delete(badPids.keys().next().value);
      }
      reaped.delete(id);
    }
  }
  if (!s.pid) identifySession(id);
  // taken up again: no longer one that has ended, and still one worth going back to
  if (!s.script && ended.some((e) => e.id === id)) {
    ended = ended.filter((e) => e.id !== id);
    s.used = true;
  }
  noteContext(id, s, event, payload);
  persistSessions();
  pushState();
  if (r.react) react(r.react);
  if (r.usage) refreshUsage('stop'); // the turn has moved the figures only the endpoint has
}

// --------------------------------------------------------------------- Codex

// A Codex session is followed from the file Codex keeps of it
// (lib/codex-watch.js finds the ones that are open and reads them;
// lib/codex-sessions.js puts what is read into the same events as Claude
// Code's hooks). What comes of those events is decided where Claude's are.
//
// (A scripted run has no Codex to hold a lock, so there a lock counts as held
// when a file beside it says so.)
const codexWatch = codexWatchLib.create({
  home: CODEX_DIR,
  held: SMOKE ? (file) => fs.existsSync(`${file}.held`) : codexWatchLib.isHeld,
  log: livenessLog,
  on: { took: codexTook, found: codexFound, gone: codexGone, looked: reconcileCodex },
});
// A session of Codex's that runs on this computer: one with a file and a lock
// to go by. (Its cloud sessions are Codex's too, and have neither.)
const hereCodex = (s) => s.provider === 'codex' && !s.cloud;
// sessions first met in what was read as history: what ended then is not news
const codexHistory = new Set();
const codexRestored = new Map(); // session id -> { unreadAt, lastEvent } as it was remembered, while its history is read
// session id -> when it was last heard from before any of its history was read
// (0 for one first met there), and whether a subagent's history is news, by
// its follower: see codexTook
const codexLeft = new Map();
const codexTells = new WeakMap();
// thread id -> what was kept of a request for permission it had up when the
// widget was last shut (lib/codex-sessions.js: waitKept), until it is found
let codexWaits = new Map();
let codexPushTimer = null;

// The requests that are up now, to be kept over a restart: those kept from the
// last one whose threads have not been found yet (once the locks have been
// looked at, a thread not found is not open), and those of the threads being
// followed that their sessions show as waiting. (One that Codex's own reviewer
// is still looking at is not shown, and not kept.)
function codexWaitsNow() {
  const list = looked.codex ? [] : [...codexWaits];
  for (const t of codexWatch.threads()) {
    const s = sessions.get(t.session) || removed.get(t.session);
    const who = s && codexLib.isAgent(t.f) ? s.agents.get(t.thread) : s;
    const kept = who && who.wait ? codexLib.waitKept(t.f, who.wait.since) : null;
    if (kept) list.push([t.thread, kept]);
  }
  return list;
}

// Is a request kept from before the widget was last shut still to be found,
// as far as is known? Only until the locks have been looked at once, which
// is a second or two; and never for longer than a session is given to be
// found in, should that look not come about.
const codexOwed = () => agentOn('codex') && !looked.codex && codexWaits.size > 0 && process.uptime() * 1000 < CODEX_GRACE_MS;

// A thread has been found whose request was up when the widget was last shut.
// Codex's hook does not say so again: if its history shows the request still
// unanswered, it is waited for as it was, to be answered in Codex's own window.
function codexAskedStill(t) {
  const kept = codexWaits.get(t.thread);
  if (!codexWaits.delete(t.thread)) return;
  const still = codexLib.askedStill(t.f, kept);
  if (!still) return;
  const known = sessions.get(t.session) || removed.get(t.session);
  const last = known ? known.lastEvent : 0;
  livenessLog(`codex: ${t.thread.slice(0, 8)} is still asking leave for ${still[1].tool_name}, as it was when the widget was shut`);
  applyCodex(t.session, still[0], still[1], Math.min(kept.since, Date.now()), null, true);
  // (it has been waiting since it asked, and was last heard from when it was)
  const s = sessions.get(t.session) || removed.get(t.session);
  if (s) s.lastEvent = Math.max(s.lastEvent, last);
  watchCodexWaits();
}

// (a file is read many lines at a time: the page is told once)
function codexChanged() {
  persistSessions();
  if (codexPushTimer) return;
  codexPushTimer = setTimeout(() => {
    codexPushTimer = null;
    pushState();
  }, 30);
}

// Take one event of a Codex session, as handleEvent takes one of Claude's.
// `replay`: it was written before the session was being followed.
function applyCodex(id, event, payload, now, ask, replay) {
  if (dismissed.has(id)) {
    // One the user took off the widget stays off until it is put to use: by
    // something written after it was taken off. That is asked of a line read
    // as it is written as much as of one read over: the file is looked at
    // every second or so, and a call written a moment before the row was
    // removed is read a moment after. (Unless the clock has been put back
    // since it was taken off, and no line can be weighed: lib/dismiss.js.)
    const removedAt = dismissed.get(id);
    if (dismissLib.hidden(event, payload, sessionLib.BLOCKED, { replay: dismissLib.weighed(removedAt, Date.now(), replay), at: codexLib.writtenBy(event, now), removedAt }) !== 'wake') {
      keepHidden(id, event, payload, now, ask);
      return null;
    }
    bringBack(id);
  }
  const known = sessions.get(id) || null;
  const before = replay ? null : statsLib.mark(known);
  const r = sessionLib.onEvent(known, event, payload, now, ask);
  if (!r) return null;
  const s = r.session;
  if (!known) {
    s.provider = 'codex';
    sessions.set(id, s);
    if (replay) codexHistory.add(id);
    aboutCodex(id, s);
  }
  // a turn of its own: it is a session worth going back to
  if (event === 'UserPromptSubmit') s.used = true;
  if (ended.some((e) => e.id === id)) {
    ended = ended.filter((e) => e.id !== id);
    s.used = true;
  }
  if (!replay) {
    noteStats(before, s, now);
    if (r.react) react(r.react);
  }
  codexChanged();
  return s;
}

// A thread's file has moved on. If a request of its is being held for the
// panel and the call it is about has come back as still running, Codex has
// stopped waiting for it: it is let go of, so that Codex asks in its own
// window, which is what stops its clock. (Another call made alongside, come
// back as still running, says nothing of the one that is asked about.)
function codexMoved(t, out) {
  if (!out.yielded) return;
  for (const [ask, a] of [...asks]) {
    if (!a.codex || a.codex.t !== t) continue;
    livenessLog(`codex: ${ask} is let go of, Codex has stopped waiting for it`);
    letGo(ask);
    watchCodexWaits();
  }
}

// What a record of a thread's file came to (lib/codex-sessions.js: take).
function codexTook(t, out, rec, { replay }) {
  if (!agentOn('codex')) return;
  codexMoved(t, out);
  // (a call written after the hook that asked about it: the request is
  // written down again with it, or a restart would not find it by anything)
  if (out.kept) persistSessions();
  const now = Date.now();
  const at = Math.min(rec.at || now, now);
  if (out.limits) takeCodexLimits(out.limits, at);
  const id = t.session;
  const own = codexLib.isSession(t.f);
  // (one remembered from before the widget was last shut: what its own history
  // says over again is not news of it. codexFound puts it back.)
  if (replay && own && (out.events || []).length && !codexHistory.has(id) && !codexRestored.has(id)) {
    const known = sessions.get(id) || removed.get(id);
    if (known) codexRestored.set(id, { unreadAt: known.unreadAt, lastEvent: known.lastEvent });
  }
  // A subagent's history, read over, is news only while it is still at work,
  // or where its end is the first that is heard of its session's turn being
  // over (lib/codex-sessions.js: agentTells). That is told by when the session
  // was last heard from before any history of its was read, and is decided
  // once for all of a thread's history.
  const had = sessions.get(id) || removed.get(id) || null;
  const last = had ? had.lastEvent : 0;
  if (replay && (!had || !codexLeft.has(id))) codexLeft.set(id, last);
  if (replay && !own && !codexTells.has(t.f)) {
    const above = codexWatch.thread(id);
    codexTells.set(t.f, codexLib.agentTells(t.f, above && above.f, { left: codexLeft.get(id), lastEvent: last }));
  }
  const events = replay && !own && !codexTells.get(t.f) ? [] : out.events || [];
  for (const [event, payload] of events) {
    // its subagents that are still at work when its turn ends, as Claude Code
    // lists them, with the commands it left running
    if (event === 'Stop' && own) {
      const agents = codexWatch.agents(id).map((a) => ({ id: a.thread, type: 'subagent', status: 'running', agent_type: (a.f.meta.sub && (a.f.meta.sub.role || a.f.meta.sub.name)) || 'agent' }));
      payload.background_tasks = [...agents, ...(payload.background_tasks || [])];
    }
    applyCodex(id, event, payload, at, null, replay);
    if (event === 'Stop' && own && !replay) {
      refreshCodexNames();
      checkLimits();
    }
  }
  const s = sessions.get(id) || removed.get(id);
  if (!s) return;
  if (!own) {
    // (what a subagent did before it was followed is not when its session was last heard from)
    if (replay && s.lastEvent < last) s.lastEvent = last;
    // what a subagent was told to do is its task
    const a = out.asked ? s.agents.get(t.thread) : null;
    if (a && !a.what) {
      a.what = sessionLib.clip(out.asked);
      codexChanged();
    }
    return;
  }
  // one it had left running has ended (Claude Code says so only with its next turn)
  if (out.background && s.bg) {
    s.bg = out.background.length ? out.background.slice(0, 20) : null;
    if (!s.bg) s.bgSince = null;
    codexChanged();
  }
  if (out.asked) Object.assign(s, { asked: out.asked, used: true });
  // (the model may have been named before the session was here to be told)
  const model = out.model || (!(s.context && s.context.model) && t.f.model) || null;
  if (model || out.context) {
    const c = Object.assign({ model: null, percent: null, tokens: null, size: null }, s.context);
    if (model) c.model = contextLib.modelName(model);
    if (out.context) Object.assign(c, { percent: out.context.percent, tokens: out.context.tokens, size: out.context.window, exact: out.context.percent !== null });
    s.context = c;
  }
  if (out.asked || model || out.context) codexChanged();
}

// A thread is being followed from here on.
function codexFound(t) {
  livenessLog(`codex: following ${t.thread.slice(0, 8)}${codexLib.isAgent(t.f) ? ' (a subagent)' : ''}`);
  codexAskedStill(t);
  if (!codexLib.isSession(t.f)) return;
  const s = sessions.get(t.thread) || removed.get(t.thread);
  if (!s) return;
  // What it finished before anyone was following it is not marked as new. And
  // one that was remembered is as it was left, looked at or not: its history
  // says over again that its last turn ended, and that is news only if the
  // turn ended after the last that was known of it.
  const was = codexRestored.get(t.thread);
  codexRestored.delete(t.thread);
  if (codexHistory.delete(t.thread)) s.unreadAt = null;
  else s.unreadAt = codexLib.markAfterHistory(s.unreadAt, was);
  if (t.f.lastAt) s.lastEvent = Math.min(t.f.lastAt, Date.now());
  aboutCodex(t.thread, s);
  codexChanged();
  putAwayIdle();
}

// Its lock has been let go of: the session is over, or (a subagent) its work is.
function codexGone(t) {
  if (codexLib.isAgent(t.f)) {
    if (t.f.turn) applyCodex(t.session, 'SubagentStop', { agent_id: t.thread, agent_type: 'agent' }, Date.now(), null, false);
    return;
  }
  dropCodex(t.thread, 'its lock was let go of');
}

function dropCodex(id, why) {
  const gone = sessions.get(id) || removed.get(id);
  if (!gone || !hereCodex(gone)) return;
  livenessLog(`codex: drop ${id.slice(0, 8)} (${why})`);
  // One the user hid stays hidden. Codex has no word for "started again": a
  // lock held once more means only that the app has opened its threads, and
  // it is a prompt written since that brings a hidden one back (lib/dismiss.js).
  const heldOff = removed.has(id) ? dismissed.get(id) : null;
  endSession(id);
  if (heldOff) dismissed.set(id, heldOff);
  persistSessions();
  pushState();
}

// What Codex calls its threads (the names in its own list of them), by id.
let codexNames = { stamp: '', map: new Map() };

function refreshCodexNames() {
  let stamp;
  try {
    const st = fs.statSync(CODEX_INDEX);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {
    return;
  }
  if (stamp === codexNames.stamp) return;
  const map = new Map();
  try {
    // (a line is added for each change: the last for a thread is its name now)
    for (const line of fs.readFileSync(CODEX_INDEX, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (o && typeof o.id === 'string' && typeof o.thread_name === 'string' && o.thread_name.trim()) map.set(o.id.toLowerCase(), o.thread_name.trim().replace(/\s+/g, ' ').slice(0, 60));
    }
  } catch {
    return;
  }
  codexNames = { stamp, map };
  let changed = false;
  for (const [id, s] of [...sessions, ...removed]) if (hereCodex(s) && nameCodex(id, s)) changed = true;
  if (changed) codexChanged();
}

// A thread of the desktop app is known there by the name the app gave it, and
// is often in a folder made for it, which says nothing. Anywhere else a
// session is known by its folder, as Claude's are.
function nameCodex(id, s) {
  const t = codexWatch.thread(id);
  const inApp = Boolean(t && t.f.meta && /desktop|vscode/i.test(`${t.f.meta.originator} ${t.f.meta.source}`));
  const name = codexNames.map.get(id) || null;
  const source = name ? (inApp ? 'codex' : 'derived') : null;
  if (s.name === name && s.nameSource === source) return false;
  s.name = name;
  s.nameSource = source;
  return true;
}

// What is known of a Codex session beyond its file: its name, and the process
// it is open in, which is whoever holds its lock.
const codexHosted = new WeakSet(); // the threads whose lock's holder has been asked for and found, since each was found open

function aboutCodex(id, s) {
  refreshCodexNames();
  nameCodex(id, s);
  const t = codexWatch.thread(id);
  if (t && codexLib.isScript(t.f)) s.script = true;
  // Asked once for each time a thread is found open. The process remembered
  // from before the widget was last shut may still be running and no longer
  // be the one the thread is open in: closed in the desktop app, say, and
  // taken up again in a terminal meanwhile.
  if (!t || (codexHosted.has(t) && s.pid && running(s.pid))) return;
  let list = [];
  try {
    list = desk.holders(t.lock);
  } catch (err) {
    livenessLog(`codex: ${id.slice(0, 8)} could not be asked whose it is (${err && err.message})`);
  }
  const host = list.find((p) => /^codex/.test(p.name)) || list[0];
  if (!host) return;
  codexHosted.add(t);
  if (s.pid === host.pid && s.pname === (host.name || null)) return;
  s.pid = host.pid;
  s.pname = host.name || null;
  s.pstart = null;
  livenessLog(`codex: ${id.slice(0, 8)} is open in ${host.name} pid=${host.pid}`);
}

// After a look at the locks: a Codex session with no thread behind it has
// ended. (One the hook has only just told of may not have been found yet.)
const CODEX_GRACE_MS = 30 * 1000;

function reconcileCodex() {
  const now = Date.now();
  for (const [id, s] of [...sessions, ...removed]) {
    if (!hereCodex(s) || codexWatch.thread(id) || Math.abs(now - s.lastEvent) < CODEX_GRACE_MS) continue;
    dropCodex(id, 'no thread of it is open');
  }
  // (a thread given another name while it sits idle starts nothing and ends
  // nothing: the list of names is looked at here too, which is one look at
  // its date unless it has changed)
  if ([...sessions.values(), ...removed.values()].some(hereCodex)) refreshCodexNames();
  // (every thread that is open has had its file read by now)
  if (!looked.codex) {
    // (a notification left up for a request that was not found again comes down: updateToasts)
    const owed = codexOwed();
    looked.codex = true;
    putAwayIdle();
    if (owed) pushState();
  }
}

let codexStarted = false;

// Follow Codex, or stop following it, as it stands now.
function followCodex() {
  const on = agentOn('codex');
  const theirs = () => [...sessions, ...removed].filter(([, s]) => s.provider === 'codex').map(([id]) => id);
  if (on === codexStarted) {
    // (not followed, and not since the start: the sessions remembered from
    // before are nobody's to keep up to date, and are not shown)
    if (!on && theirs().length) {
      theirs().forEach(forget);
      persistSessions();
      pushState();
    }
    return;
  }
  codexStarted = on;
  if (on) {
    // (one that was asking for leave when the widget was shut may have been
    // asking ever since: it is looked at again however long ago that was)
    codexWatch.expect([...codexWaits.keys(), ...theirs().filter((id) => (sessions.get(id) || removed.get(id)).state === 'permission')]);
    codexWatch.start();
    return;
  }
  codexWatch.stop();
  codexWatch.clear();
  looked.codex = false;
  theirs().forEach(forget);
  persistSessions();
  pushState();
}

// ---- asked for permission (the one thing Codex tells through a hook)

// The hook has posted: Codex is about to ask leave for something. It waits
// for what this answers, and shows its own prompt only if that is nothing. So
// it is answered at once, with nothing, unless the request is one to offer on
// the panel: the user is being asked (not a reviewer of Codex's own, and not a
// script), answering from the panel is wanted, and they are not at the
// session's window, where the prompt would otherwise be waiting for them.
//
// Its user is shown nothing anywhere until then, so the time it may be held
// runs from when it came, the reading of its file included; that file alone is
// read; and a request that is known not to be for the panel waits for no
// reading at all.
async function codexHook(event, payload, res) {
  const came = Date.now();
  const nothing = () => {
    if (res.writableEnded) return;
    res.statusCode = 204;
    res.end();
  };
  const late = setTimeout(nothing, CODEX_HOLD_MS);
  try {
    const id = payload && typeof payload.session_id === 'string' ? payload.session_id.toLowerCase() : null;
    if (event !== 'PermissionRequest' || !id || !agentOn('codex')) return nothing();
    noteCodexHeard();
    const thread = typeof payload.agent_id === 'string' && payload.agent_id ? payload.agent_id.toLowerCase() : id;
    if (thread === id) codexWatch.know(id, payload.transcript_path);
    const known = codexWatch.thread(thread);
    // What its process is running, looked at before Codex is told anything:
    // answered at once, it may ask its user and be allowed before anything
    // else here has been looked at, and the command is then one that was not
    // there (see watchCodexWaits).
    const before = codexPrograms(id);
    const seen = codexLib.endsSeen(); // (and which turns had ended by then: see worksAlone)
    if (!config.answer || (known && !codexOffer(known, payload))) nothing();
    // the call it is about is the last thing in the file: read up to it
    const t = await codexWatch.find(thread);
    if (!t) {
      livenessLog(`codex: a request from ${thread.slice(0, 8)}, which is not being followed`);
      return nothing();
    }
    // (a subagent's is shown with its session, which may not have been come to yet)
    if (!codexWatch.thread(t.session)) await codexWatch.find(t.session);
    // (with another thread at work there, what was running says nothing of this one)
    const alone = codexLib.worksAlone(t, codexWatch.threads(), (session) => (sessions.get(session) || {}).pid);
    const got = codexLib.asked(t.f, payload, came, alone ? before : null, seen);
    if (got.skip || got.over) return nothing();
    const session = t.session;
    const now = Date.now();
    if (got.review) {
      // Codex's own reviewer answers most of these in seconds
      const awaited = t.f.awaited;
      setTimeout(() => {
        if (t.f.awaited !== awaited || codexWatch.thread(thread) !== t) return;
        applyCodex(session, got.event[0], got.event[1], Date.now(), null, false);
        watchCodexWaits();
      }, CODEX_REVIEW_MS);
      nothing();
      // (watched from now: a command the reviewer lets through is running long
      // before the half minute is up, and is then no request to show)
      watchCodexWaits();
      return;
    }
    const hwnd = res.writableEnded || res.destroyed ? 0 : codexOffer(t, payload);
    const ask = hwnd ? holdAsk(res, payload, { t, w: t.f.awaited, hwnd, until: came + CODEX_HOLD_MS }) : null;
    livenessLog(`codex: ${session.slice(0, 8)} asks leave for ${got.event[1].tool_name}${ask ? `, held for the panel as ${ask}` : ', answered in its own window'}`);
    applyCodex(session, got.event[0], got.event[1], now, ask, false);
    // (let go of at once if nothing came of it, or it is too long to be read on the panel)
    if (ask) sweepAsks();
    else nothing();
    if (!asks.has(ask)) watchCodexWaits();
  } catch (err) {
    livenessLog(`codex: the hook's request could not be taken (${err && err.message})`);
    nothing();
  } finally {
    clearTimeout(late);
  }
}

// The window to hold a request of this thread's for the panel against, or 0
// when it is not to be held, as far as is known now.
function codexOffer(t, payload) {
  return config.answer && codexLib.canOffer(t.f, payload) ? codexWindowAway(sessions.get(t.session)) : 0;
}

// The window a session is in, when there is one and the user is not at it; 0
// when there is none to be found (then nothing is held: a prompt nobody can
// see would be worse than one answered where it always was).
function codexWindowAway(s) {
  if (!s || !s.pid || !desk.available) return 0;
  try {
    const hwnd = desk.find(whereabouts(s));
    return hwnd && !desk.atWindow(hwnd) ? hwnd : 0;
  } catch {
    return 0;
  }
}

// While a request of Codex's is held for the panel, the window in front is
// watched: the moment the user is at the session's own, it is let go of, and
// Codex asks them there.
let codexFrontTimer = null;

function watchCodexFront() {
  if (codexFrontTimer) return;
  codexFrontTimer = setInterval(() => {
    const held = [...asks].filter(([, a]) => a.codex);
    if (!held.length) {
      clearInterval(codexFrontTimer);
      codexFrontTimer = null;
      return;
    }
    for (const [ask, a] of held) {
      let there = false;
      try {
        there = desk.atWindow(a.codex.hwnd);
      } catch {}
      if (!there) continue;
      livenessLog(`codex: ${ask} is let go of, its window is in front`);
      letGo(ask);
      watchCodexWaits();
    }
  }, CODEX_FRONT_MS);
}

// A request that Codex is asking about in its own window is answered where
// the widget cannot see, and the file says so only when the call has run,
// which for a long command is minutes later. But a command that has been
// allowed is a program started by the session's process: one that was not
// there when the request came, and is still there a moment later, is taken
// for the answer (lib/codex-sessions.js: runsSince; what was there when it
// came is looked at as its hook is taken, before Codex can have asked anyone:
// see codexHook). Only where that process has one thread at work: with two,
// a session's own subagents among them, there is no telling whose command it
// is (lib/codex-sessions.js: worksAlone), and the file is waited for.
let codexWaitTimer = null;

// The programs a session's process has running now: their ids, or null when
// there is no telling.
function codexPrograms(id) {
  const s = sessions.get(id);
  if (!s || !s.pid || !desk.available) return null;
  try {
    return windowsLib.childrenOf(desk.processes(), s.pid);
  } catch {
    return null;
  }
}

function codexWaiting() {
  return codexWatch.threads().filter((t) => t.f.awaited && ![...asks.values()].some((a) => a.codex && a.codex.t === t));
}

// A request that was held for the panel is held no longer, however that came
// about (its time is up, its window is in front, its call has come back as
// still running, its session was taken off the widget, Codex gave the hook
// up), and is still unanswered. Nobody looked at the process while it was
// held, and what was seen as its hook came is up to twenty seconds old: a
// program begun since would pass for the command allowed. So the programs are
// looked at again now, before Codex is told to ask in its own window
// (lib/codex-sessions.js: askedThere). `held`: the thread, and the request.
function codexAsksThere({ t, w }) {
  if (!w || t.f.awaited !== w) return;
  const alone = codexLib.worksAlone(t, codexWatch.threads(), (session) => (sessions.get(session) || {}).pid);
  codexLib.askedThere(w, alone ? codexPrograms(t.session) : null);
}

let codexWaitDue = 0; // when the next look is
function watchCodexWaits() {
  const waiting = desk.available ? codexWaiting() : [];
  if (!waiting.length) return;
  // (one that has just been asked about does not wait for a look put off for
  // the others; and one that cannot be told by its process as things stand,
  // with no process on record or another thread at work there, is not what
  // the rest are looked at often for: see lookAtCodexWaits)
  const now = Date.now();
  const pidOf = (session) => (sessions.get(session) || {}).pid;
  const judged = new Set(waiting.filter((t) => pidOf(t.session) && codexLib.worksAlone(t, codexWatch.threads(), pidOf)).map((t) => t.f.awaited));
  const due = now + codexLib.lookAgainIn(waiting.map((t) => t.f.awaited), now, (w) => judged.has(w));
  if (codexWaitTimer && codexWaitDue <= due) return;
  clearTimeout(codexWaitTimer);
  codexWaitDue = due;
  codexWaitTimer = setTimeout(() => {
    codexWaitTimer = null;
    try {
      lookAtCodexWaits();
    } finally {
      watchCodexWaits();
    }
  }, due - now);
}

function lookAtCodexWaits() {
  let procs = null;
  for (const t of codexWaiting()) {
    const id = t.session;
    const s = sessions.get(id);
    const w = t.f.awaited;
    if (!s || !s.pid) continue;
    if (!codexLib.worksAlone(t, codexWatch.threads(), (session) => (sessions.get(session) || {}).pid)) {
      // (what was seen of its programs is let go of: one another thread
      // started meanwhile would pass for its own once that thread is done)
      w.before = null;
      w.since = null;
      continue;
    }
    try {
      procs = procs || desk.processes();
    } catch {
      return;
    }
    const now = Date.now();
    if (!codexLib.runsSince(w, windowsLib.childrenOf(procs, s.pid), now, CODEX_RUNNING_MS)) continue;
    const over = codexLib.answered(t.f);
    livenessLog(`codex: ${id.slice(0, 8)} is running what it asked about`);
    if (over) applyCodex(id, over[0], over[1], now, null, false);
  }
}

// ------------------------------------------------------------ cloud sessions

// A session that runs on its maker's servers tells nothing to this computer:
// the service is asked for the list of them, seldom (lib/cloud.js says when,
// and lib/cloud-watch.js does the asking). Each row of the answer is a session
// here like any other, under an id of its own kind, with a page in place of a
// window. What was last known of them is kept in a file of its own, with the
// books that say when the service may next be asked, and which of their
// finished turns have been looked at here.
const CLOUD_PATH = path.join(DATA_DIR, 'cloud.json');
let cloudSaved = {}; // agent -> its books, as they are on disk

function loadCloud() {
  const saved = readJson(CLOUD_PATH);
  cloudSaved = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  // A file that is there and cannot be read says nothing of what was owed, and
  // is not taken for a first start: each service is left alone a while.
  if (!saved && fs.existsSync(CLOUD_PATH)) {
    livenessLog('cloud: the books could not be read; each service is left alone for a while');
    for (const agent of Object.keys(CLOUDS)) cloudSaved[agent] = cloudLib.unread(Date.now());
  }
}

// (written at once: a request about to go out is on record before it goes, so
// that quitting in the middle of one is no way round the wait between two.
// Says whether they were written: a request that cannot be put on record does
// not go.)
function saveCloud(agent, books) {
  cloudSaved[agent] = books;
  try {
    writeJson(CLOUD_PATH, cloudSaved);
    return true;
  } catch (err) {
    livenessLog(`cloud: the books could not be written (${err && err.message})`);
    return false;
  }
}

function flushCloud() {
  for (const [agent, watch] of cloudWatches) cloudSaved[agent] = cloudLib.serialize(watch.state());
  try {
    writeJson(CLOUD_PATH, cloudSaved);
  } catch {}
}

// A scripted run has no service to ask: it is given answers by the script, and
// a clock the script moves (lib/smoke.js).
const smokeCloud = { answers: {}, skew: 0, opened: [] };
const cloudNow = () => Date.now() + (SMOKE ? smokeCloud.skew : 0);

function cloudFetch(agent) {
  if (!SMOKE) return (url, options) => fetch(url, options);
  return async () => {
    const a = smokeCloud.answers[agent];
    if (!a) throw new Error('there is no service in a scripted run');
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status || 200, headers: a.headers || {} });
  };
}

// How each agent's service is asked, and its answer read.
const CLOUDS = {
  claude: () => ({
    // Claude Code's own sign-in, as the usage figures are asked for with
    credentials() {
      if (SMOKE) return smokeCloud.answers.claude ? { token: 'scripted', expired: false } : null;
      const json = readJson(CLAUDE_CREDENTIALS);
      const c = usageLib.credentials(json, Date.now());
      const org = cloudClaude.orgOf(json);
      // (the organisation is whose the list is: signed in to another, it is another list)
      return c.token ? Object.assign(c, { org, who: org }) : null;
    },
    request: (c) => cloudClaude.request({ token: c.token, org: c.org, version: app.getVersion() }),
    read: cloudClaude.rows,
    hosts: ['api.anthropic.com'],
    // its sign-in has lapsed with a session at work: Claude Code renews it, as for the usage figures
    renew() {
      if (Date.now() >= usageState.renewAt) renewSignIn('timer');
    },
  }),
  // Codex's sign-in, read here and nowhere else in the widget, and only while
  // its user has asked for its cloud sessions (lib/cloud-codex.js says why).
  // Codex renews it when it runs; the widget never does.
  codex: () => ({
    credentials() {
      if (SMOKE) return smokeCloud.answers.codex ? { token: 'scripted', account: 'scripted', expired: false } : null;
      const c = cloudCodex.credentials(readJson(CODEX_AUTH), Date.now());
      // (the account the request is made for is whose the list is)
      return c && Object.assign(c, { who: c.account });
    },
    request: (c) => cloudCodex.request({ token: c.token, account: c.account, version: app.getVersion() }),
    read: cloudCodex.rows,
    hosts: [cloudCodex.HOST],
    renew() {},
  }),
};
const cloudWatches = new Map(); // agent -> the watch kept on its service

const cloudOn = (agent) => Object.hasOwn(CLOUDS, agent) && agentOn(agent) && config[`${agent}Cloud`] === true;

// Follow each agent's cloud sessions, or stop following them, as it stands now.
function followCloud() {
  for (const agent of Object.keys(CLOUDS)) {
    const on = cloudOn(agent);
    let watch = cloudWatches.get(agent);
    if (on === Boolean(watch && watch.running())) continue;
    if (on) {
      if (!watch) {
        const how = CLOUDS[agent]();
        watch = cloudWatchLib.create({
          name: `${agent} cloud`,
          credentials: how.credentials,
          request: how.request,
          read: how.read,
          hosts: how.hosts,
          saved: cloudSaved[agent],
          save: (books) => saveCloud(agent, books),
          on: { rows: (rows, opts) => cloudRows(agent, rows, opts), renew: how.renew },
          fetch: cloudFetch(agent),
          now: cloudNow,
          log: livenessLog,
        });
        cloudWatches.set(agent, watch);
      }
      livenessLog(`${agent} cloud: followed`);
      watch.start();
      continue;
    }
    watch.stop();
    // turned off, what was known of them is not kept for a later day. (An
    // agent that is only not there just now may be back.)
    if (config[`${agent}Cloud`] !== true || config[agent] === false) watch.forget();
    livenessLog(`${agent} cloud: no longer followed`);
    let changed = false;
    for (const map of [sessions, removed]) {
      for (const [id, s] of [...map]) {
        if (!s.cloud || s.provider !== agent) continue;
        forget(id);
        changed = true;
      }
    }
    if (changed) pushState();
  }
}

// Something has prompted a look: the panel was opened, the computer woke.
// (Whether the service is asked is the books' to say.)
function lookAtCloud(reason) {
  for (const watch of cloudWatches.values()) if (watch.running()) watch.look(reason);
}

// The cloud sessions of one agent, as its service last listed them. Each is
// taken into the session shown for it; one no longer listed, or with nothing
// happening in it for too long to be shown, is over. One the user took off
// the widget is kept up to date out of sight, and is back when it is put to
// use: work begun, or a question asked, since they did.
function cloudRows(agent, rows, { news }) {
  if (!cloudOn(agent)) return;
  const now = Date.now();
  const listed = new Set();
  let changed = false;
  for (const r of rows) {
    const id = cloudLib.idOf(agent, r.id);
    listed.add(id);
    // (one that is hidden: lib/cloud.js says what its row comes to)
    const what = dismissed.has(id) ? cloudLib.hidden(r, removed.get(id)) : null;
    if (what === 'wake') {
      sessions.set(id, removed.get(id));
      removed.delete(id);
      dismissed.delete(id);
      changed = true;
    }
    const hidden = dismissed.has(id);
    // (not how it stands: no copy is brought to it, and none is made of it)
    if (what === 'pass') continue;
    const map = hidden ? removed : sessions;
    const known = map.get(id) || null;
    const before = hidden ? null : statsLib.mark(known);
    const out = cloudLib.take(known, r, { provider: agent, now, news: news && !hidden, modelName: contextLib.modelName });
    map.set(id, out.session);
    if (hidden || !out.changed) continue;
    // (What an answer that is not news says of a session not met before is
    // how it stood: a turn it shows as ended, ended before, and may have been
    // counted before a restart. The rows shown at a start are such an answer.)
    if (known || news) noteStats(before, out.session, now);
    if (out.react) react(out.react);
    changed = true;
  }
  for (const map of [sessions, removed]) {
    for (const [id, s] of [...map]) {
      if (!s.cloud || s.provider !== agent || listed.has(id)) continue;
      // The copy of one still held off the widget is kept for as long as it
      // is held off: it is what the session's next row is compared with, and
      // without it work begun in a session that had gone quiet for a day
      // would be taken for how it stands, and run unseen. (It goes when the
      // removal is forgotten: pruneSessions.)
      if (map === removed && dismissed.has(id)) continue;
      forget(id);
      changed = true;
    }
  }
  if (!changed) return;
  persistSessions();
  pushState();
}

// A click on a cloud session opens its page, which is where it is answered and
// read; and what is done there is what changes it, so it is looked at sooner
// for a while.
function goToCloud(id, s) {
  const url = s.cloud.url;
  if (!url || !/^https:\/\//i.test(url)) {
    if (win && !win.isDestroyed()) win.webContents.send('note', { id, text: 'It has no page to open' });
    return;
  }
  // Gone to, it has been looked at, and is looked at sooner for a while. Not
  // where its page could not be opened (there is no browser to open it, say):
  // nothing of it was seen, and that it was would be written in its service's
  // books for good.
  //
  // What has been looked at is the turn it had to show as it was clicked, if
  // it had one. Windows may take seconds to start the browser, and an answer
  // from the service in that time may have the session finished anew, or
  // stopped: that is not what was gone to.
  const turn = sessionLib.seeable(s, false) ? s.unreadAt : null;
  const went = () => {
    livenessLog(`cloud: ${String(id).slice(0, 24)} opened in the browser`);
    if (turn !== null) markSeen([{ id, at: turn }]);
    const watch = cloudWatches.get(s.provider);
    if (watch) watch.visit();
  };
  // (a scripted run opens nothing: it notes what would have been)
  if (SMOKE) {
    smokeCloud.opened.push(url);
    went();
    return;
  }
  shell.openExternal(url).then(went, (err) => {
    livenessLog(`cloud: its page could not be opened (${err && err.message})`);
    if (win && !win.isDestroyed()) win.webContents.send('note', { id, text: 'Its page could not be opened' });
  });
}

// ------------------------------------------------------------------- context

// How full a session's context is (lib/context.js). A terminal session's
// status line says; for any other, its transcript does.
const contextReads = new Map(); // session_id -> { file, at, busy, last: { file, reply } }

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
    // (an event may name another file while this one is being read)
    const file = read.file;
    if (!file) return;
    const last = await lastReply(file, read.last && read.last.file === file ? read.last.reply : null);
    read.last = { file, reply: last };
    const found = last.found;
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

// The status line has been taken out, so a figure it gave will not be given
// again: each session's transcript is read from here on, and now.
function unpinContexts() {
  for (const s of removed.values()) s.context = contextLib.unpinned(s.context);
  for (const [id, s] of sessions) {
    // (a Codex session's figures are its own file's, and stay)
    if (s.provider === 'codex' || !s.context || !s.context.exact) continue;
    s.context = contextLib.unpinned(s.context);
    if (!contextReads.has(id)) contextReads.set(id, { file: null, at: 0, busy: false });
    readContext(id);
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

async function lastReply(file, last) {
  const f = await fs.promises.open(file, 'r');
  try {
    return await contextLib.lastReply(f, last);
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

// what hears the hooks, not yet listening
function hookServer() {
  return http.createServer((req, res) => {
    const url = req.url || '';
    // What was registered under the widget's old name is still heard: a session
    // that started before the hooks were rewritten goes on posting there.
    const at = url.startsWith(`${LEGACY.route}/`) ? `${ROUTE}${url.slice(LEGACY.route.length)}` : url;
    // (/ask: the hook is prepared to wait for an answer)
    const match = at.startsWith(`${ROUTE}/event/`) ? /^\/event\/([A-Za-z]+)(\/ask)?$/.exec(at.slice(ROUTE.length)) : null;
    // Codex's one hook, which always waits for what comes back
    const codex = at.startsWith(`${hooksLib.CODEX_ROUTE}/`) ? /^\/([A-Za-z]+)$/.exec(at.slice(hooksLib.CODEX_ROUTE.length)) : null;
    const shown = at === statusline.SHOWN; // what is sent back is shown as the status line
    const fromStatusLine = shown || at === statusline.ROUTE;
    if ((!match && !codex && !fromStatusLine) || req.method !== 'POST') {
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
      if (codex) {
        // (one too big to keep whole is not all there to be read: Codex asks, as it would have)
        codexHook(codex[1], whole ? payload : null, res);
        return;
      }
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
        // in case nothing came of it, or it is too long to be read on the
        // panel: then it has no buttons there, and its hook returns at once
        sweepAsks();
        return;
      }
      // what a hook that waits prints is read as its answer: it gets nothing
      res.statusCode = match[2] ? 204 : 200;
      res.end(match[2] ? undefined : 'ok');
    });
    req.on('error', () => {});
  });
}

// (a port that is had goes on being listened on; until then there is no server)
const LISTEN_AGAIN_MS = 30 * 1000;
let stopTrying = () => {};
let unheard = ''; // that the port could not be had, and is being tried for: for the settings page
let unheardToast = null;

// Said once, as a notification, and on the settings page for as long as it is
// so. A dialog would hold the whole program up until somebody pressed OK, the
// next try with it, and at a start there may be nobody there to.
function sayUnheard(err, port) {
  const said = missing(err, port, { name: NAME, before: LEGACY.name });
  unheard = `${said.title}. ${said.body}`;
  if (!Notification.isSupported()) return;
  const toast = new Notification({ title: said.title, body: said.body, icon: iconImage(), silent: true });
  toast.on('click', openSettings);
  toast.on('failed', (_e, why) => livenessLog(`notification failed: ${why}`));
  toast.show();
  unheardToast = toast; // (kept, so that a click on it is still heard, and it can be taken down)
}

// A port has been had: what was said of the one that was not is no longer so.
function heardAgain() {
  const was = unheard;
  unheard = '';
  if (unheardToast) unheardToast.close();
  unheardToast = null;
  if (was) refreshSettingsPage();
}

function listeningOn(next) {
  next.on('error', (err) => livenessLog(`server error: ${err && err.message}`));
  server = next;
}

function startServer() {
  const { port } = config;
  const failed = (err) => {
    // (a scripted run has nobody to read a dialog: it says so in the log, and ends)
    if (err.code === 'EADDRINUSE' && SMOKE) {
      livenessLog(`port ${port} is in use: the run cannot go on`);
      console.error(`Port ${port} is in use, so the scripted run cannot go on. Put another in config.json in ${DATA_DIR}.`);
      app.exit(3);
      return;
    }
    livenessLog(`port ${port} could not be opened (${err.code || err.message}): trying again every half minute`);
    if (!SMOKE) sayUnheard(err, port);
  };
  let late = false;
  stopTrying = insist(hookServer, port, {
    every: LISTEN_AGAIN_MS,
    had: (next) => {
      listeningOn(next);
      heardAgain();
      if (!late) return;
      livenessLog(`port ${port} is free now, and listened on`);
      // The wrapper of the user's own status line was tried at the start, when
      // its forward could not be heard, and their status line was kept as it
      // was for that: it is tried again now that it can be. (One that is in
      // already is found so, and left.)
      if (statusLineWanted()) installStatusLine();
    },
    failed: (err) => {
      late = true;
      failed(err);
    },
  });
}

// Move to another port, as asked in the settings. `keep` writes the change down,
// and says whether it could. Resolves to null once it is made, or to why it is
// not: then the one in use goes on being listened on (lib/listen.js).
async function takePort(port, keep) {
  const next = hookServer();
  const had = server;
  const err = await takeOver(had, next, port, keep);
  if (err) {
    livenessLog(`port ${port} could not be opened (${err.code || err.message}); still on ${config.port}`);
    return err;
  }
  // (one that could not be had at the start is not wanted any more, and is let
  // go of if it was had while this one was being opened)
  stopTrying();
  if (server && server !== had) server.close();
  listeningOn(next);
  heardAgain();
  return null;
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

// Claude Code's process registry: ~/.claude/sessions/<pid>.json, one file per
// running process, rewritten when its session id or idle/busy status changes
// and removed when the process exits normally. What is made of each file, and
// which record is a session's, is lib/registry.js's (record, index).
function readSessionRegistry() {
  const records = [];
  let names = [];
  try {
    names = fs.readdirSync(CLAUDE_SESSIONS_DIR);
  } catch {}
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    const rec = registry.record(readJson(path.join(CLAUDE_SESSIONS_DIR, name)), process.platform);
    if (rec) records.push(rec);
  }
  return registry.index(records);
}

function attachProcess(id, s, rec) {
  s.pid = rec.pid;
  s.pstart = rec.pstart;
  s.pname = nameOf(rec.pid, rec.pstart);
  s.script = registry.isScript(rec);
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
  return Boolean(rec) && !s.pid && badPids.get(id) !== rec.pid;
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

// What the list says a process is: its program's name, or null when it is not
// on it, or began after the list was made, when its id was another program's
// or nobody's (lib/registry.js: onList). It is asked again once the list has
// been made anew, which refreshNames sees to.
const nameOf = (pid, pstart) => (registry.onList(pstart, namesAt, Date.now()) && names.get(pid)) || null;

// The names are listed when the list has grown old, or a session's process is
// not on it, or began after it was made (see NAMES_AGE_MS).
function refreshNames() {
  const age = Math.abs(Date.now() - namesAt); // (either way: the clock may have been put back)
  // (only Claude Code's are told by them: a Codex session's program is the
  // holder of its lock, and named when that is found)
  const theirs = [...sessions.values()].filter((s) => s.provider !== 'codex' && s.pid);
  if (!desk.available || !theirs.length || age < NAMES_SPACING_MS) return false;
  if (age < NAMES_AGE_MS && theirs.every((s) => names.has(s.pid) && registry.onList(s.pstart, namesAt, Date.now()))) return false;
  namesAt = Date.now();
  names = new Map([...desk.processes()].map(([pid, p]) => [pid, p.name]));
  return true;
}

// Reconcile our sessions with the registry and the processes behind it:
//  - drop a session whose process is gone (the same pid under a different image
//    name means the pid was recycled; a process that started before the current
//    boot cannot be alive — its pid survived in state.json across a reboot) or
//    whose process has moved on to another session id (/clear, /resume), unless
//    it has already been taken up in another process;
//  - add live registry sessions we have never heard from (already running, or
//    sitting idle, when the widget started), in the state the registry gives;
//  - attach pids to sessions that still lack one;
//  - correct what a missed hook left behind, and follow dialogs: Claude Code
//    marks a session `waiting` while a permission prompt or a question is up
//    and flips it back the moment it is answered, so the lamp turns from red
//    as soon as a prompt is approved instead of at the next hook event (which,
//    for a long command, is only when it finishes). lib/registry.js decides.
let settleTimer = null; // a sync for records too new to judge
let bootTime = null; // when the computer was started (lib/registry.js: bootedAt)
function syncSessions() {
  watchSessionsDir(); // (does nothing while the watch holds)
  try {
    // (with Claude Code not followed, its list is not looked at. Read once for
    // both passes: the second is the first again, with the names it asked for)
    const reg = agentOn('claude') ? readSessionRegistry() : { byId: new Map(), byPid: new Map() };
    reconcileSessions(reg);
    if (refreshNames()) reconcileSessions(reg);
  } catch (err) {
    livenessLog(`sync failed: ${err && err.message}`);
  }
}

function reconcileSessions(reg) {
  const now = Date.now();
  registryCache = { at: now, reg };
  // (as it was first worked out, whatever the clock has been put forward to since)
  bootTime = registry.bootedAt(now, os.uptime() * 1000, bootTime);
  let changed = false;
  const alive = (pid, pname, pstart) =>
    running(pid) && !(pname && names.has(pid) && names.get(pid) !== pname) && !registry.beforeBoot(pstart, bootTime);
  // a hidden one that Claude Code's record shows at work again is hidden no longer
  for (const id of [...removed.keys()]) {
    const rec = reg.byId.get(id);
    if (!rec || !alive(rec.pid, null, rec.pstart) || !dismissLib.activeSince(rec, dismissed.get(id))) continue;
    bringBack(id);
    changed = true;
  }
  // (a hidden one's process is watched too: it ends like any other)
  for (const [id, s] of [...sessions, ...removed]) {
    // (Codex's are kept in line with its locks: reconcileCodex; and one in the
    // cloud, whoever's, with its service's list: cloudRows)
    if (s.provider === 'codex' || s.cloud) {
      if (!removed.has(id) && passTime(id, s, null, now)) changed = true;
      continue;
    }
    const rec = reg.byId.get(id);
    const short = String(id).slice(0, 8);
    if (attachable(id, s, rec)) {
      attachProcess(id, s, rec);
      changed = true;
    }
    if (s.pid) {
      if (!s.pname && nameOf(s.pid, s.pstart)) {
        s.pname = nameOf(s.pid, s.pstart);
        changed = true;
      }
      const other = reg.byPid.get(s.pid);
      const replaced = Boolean(other && other.id !== id);
      if (replaced || !alive(s.pid, s.pname, s.pstart)) {
        // resumed since: the same session, with what has been heard of it from
        // its new process
        const next = registry.successor(s, rec, (r) => alive(r.pid, null, r.pstart), badPids.get(id));
        if (next) {
          attachProcess(id, s, next);
          changed = true;
        } else {
          livenessLog(
            `drop ${short} pid=${s.pid} was=${s.pname || '?'}` + (replaced ? ` (process moved on to ${other.id.slice(0, 8)})` : '')
          );
          endSession(id);
          noteGone(id, { at: now, pid: s.pid });
          changed = true;
          continue;
        }
      }
    }
    if (!rec) continue;
    if (applyRegistryName(s, rec)) changed = true;
    const command = registry.background(s, rec);
    if (command) {
      Object.assign(s, command);
      changed = true;
    }
    // (what a hidden one is doing is put right when it is back)
    if (removed.has(id)) continue;
    // one brought back from before a restart has its transcript read now, as one
    // just found has, and not only at its next hook
    if (!contextReads.has(id)) {
      contextReads.set(id, { file: null, at: 0, busy: false });
      readContext(id);
    }
    const fix = registry.dialog(s, rec, now) || registry.drift(s, rec, now);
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
    // (the record of a process just found gone, or of one still on its way out)
    if (endedLib.leaving(rec, reaped.get(rec.id), now) || badPids.get(rec.id) === rec.pid) continue;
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
        pname: nameOf(rec.pid, rec.pstart),
        pstart: rec.pstart,
        script: registry.isScript(rec),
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
  const first = !looked.claude;
  looked.claude = true;
  if (changed) {
    persistSessions();
    pushState();
  }
  // (one found that has been idle too long already is not left up for a minute)
  if (changed || first) putAwayIdle();
}

// Sync soon after the registry folder changes (a session starts, ends, or
// flips between idle and busy), so the light follows within a second. The
// folder may not be there when the watching starts, and a watch may fail or
// lose its folder: it is set again at the next sync, as Codex's is
// (lib/codex-watch.js: watchLocks).
let watchTimer = null;
let sessionsWatch = null; // the watch, while it holds
let watchMade = false; // the folder has been made for it, which is done once
let watchFailure = null; // why it could not be set, so that it is said once

function unwatchSessionsDir(w, why) {
  livenessLog(`watch let go of: ${why}`);
  try {
    w.close();
  } catch {}
  if (sessionsWatch === w) sessionsWatch = null;
}

function watchSessionsDir() {
  // (not where there is no Claude Code: making its folder would be taken for it later)
  if (sessionsWatch || !agentPresent('claude')) return;
  try {
    // The folder is made the first time, so that it is watched before Claude
    // Code has run. One that has gone since was deleted, and is not made again
    // from here: Claude Code makes its own when it next starts a session.
    if (!watchMade) fs.mkdirSync(CLAUDE_SESSIONS_DIR, { recursive: true });
    else if (!fs.existsSync(CLAUDE_SESSIONS_DIR)) return;
    watchMade = true;
    const w = fs.watch(CLAUDE_SESSIONS_DIR, { persistent: false }, (event) => {
      // The folder itself has been deleted. Windows gives no error for that: it
      // says "rename" of the folder without end, and for as long as the watch
      // is held nothing can be made under that name again (seen with Electron
      // 45). So the watch is let go of at the first.
      if (event === 'rename' && !fs.existsSync(CLAUDE_SESSIONS_DIR)) {
        unwatchSessionsDir(w, 'its folder has gone');
        return;
      }
      clearTimeout(watchTimer);
      watchTimer = setTimeout(syncSessions, SYNC_DEBOUNCE_MS);
    });
    w.on('error', (err) => unwatchSessionsDir(w, err && err.message));
    sessionsWatch = w;
    watchFailure = null;
  } catch (err) {
    const why = String(err && err.message);
    if (why !== watchFailure) livenessLog(`watch failed: ${why}`);
    watchFailure = why;
  }
}

// ---------------------------------------------------------------- hooks install

// What is asked of each (lib/hooks.js).
const claudeKit = () => hooksLib.claude({ port: config.port, answer: config.answer });
// (Windows' own programs are named in full in the hook's line: lib/hooks.js)
const SYSTEM32 = process.platform === 'win32' && (process.env.SystemRoot || process.env.windir) ? path.win32.join(process.env.SystemRoot || process.env.windir, 'System32') : '';
const codexOpts = () => ({ script: CODEX_SCRIPT, port: config.port, system: SYSTEM32 });
const codexKit = () => hooksLib.codex(codexOpts());

function hooksInstalled() {
  return hooksLib.installed(readJson(CLAUDE_SETTINGS));
}

// true when every event we subscribe to carries exactly the hook installHooks
// writes now (an older install may predate some events, the async tool hooks,
// a port change or the widget's present name; or one of ours may share a group
// with a hook of the user's)
function hooksComplete() {
  return hooksLib.complete(readJson(CLAUDE_SETTINGS), claudeKit());
}

// (`quiet`: a try that has been made before, and failed, and been told of)
function installHooks(interactive, quiet) {
  let settings = {};
  if (fs.existsSync(CLAUDE_SETTINGS)) {
    settings = readJson(CLAUDE_SETTINGS);
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      if (!quiet) {
        dialog.showErrorBox(
          NAME,
          `${CLAUDE_SETTINGS} could not be parsed as JSON, so hooks were NOT installed. ` +
            `Fix the file and use "Install Claude Code hooks" in the tray menu.`
        );
      }
      return false;
    }
  }
  // (only what is ours is replaced: lib/hooks.js)
  hooksLib.install(settings, claudeKit());
  try {
    // (no backup, no change: lib/files.js)
    changeJson(CLAUDE_SETTINGS, settings);
  } catch (err) {
    if (!quiet) {
      livenessLog(`hooks: not installed (${err.message})`);
      dialog.showErrorBox(NAME, `${CLAUDE_SETTINGS} could not be changed, so it was left as it was: ${err.message}\n\nUntil it can be, Claude Code's hooks are as they were before. ${NAME} tries again by itself.`);
    }
    return false;
  }
  hooksLib.settle(config, 'claude');
  saveConfig();
  if (interactive) {
    dialog.showMessageBox({
      type: 'info',
      title: NAME,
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
  hooksLib.remove(settings);
  try {
    changeJson(CLAUDE_SETTINGS, settings);
  } catch (err) {
    livenessLog(`hooks: not removed (${err.message})`);
    dialog.showErrorBox(NAME, `${CLAUDE_SETTINGS} could not be changed, so it was left as it was: ${err.message}`);
    return;
  }
  hooksLib.settle(config, 'claude');
  saveConfig();
  if (interactive) {
    dialog.showMessageBox({
      type: 'info',
      title: NAME,
      message: 'Claude Code hooks removed.',
      detail: 'Claude Code will no longer report anything to the widget.',
    });
  }
}

// ---- Codex's one hook

function codexHookInstalled() {
  return hooksLib.installed(readJson(CODEX_HOOKS));
}

function codexHookComplete() {
  return hooksLib.complete(readJson(CODEX_HOOKS), codexKit());
}

// The script the hook runs. It has the port in it, which the hook's own line
// has not, so it is written afresh at every start and whenever the port
// changes; the line in Codex's file stays as its user agreed to it. Says
// whether the script is there as it should be.
function writeCodexScript() {
  try {
    writeChanged(CODEX_SCRIPT, hooksLib.codexScript(config.port));
    return true;
  } catch (err) {
    livenessLog(`codex: the hook's script could not be written (${err && err.message})`);
    return false;
  }
}

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

// A call from the hook has come in: it has run, so its user has agreed to it,
// which lib/codex-trust.js cannot always tell from the config.
function noteCodexHeard() {
  const heard = codexTrust.witness({ text: readText(CODEX_CONFIG), file: CODEX_HOOKS, places: hooksLib.places(readJson(CODEX_HOOKS)) });
  if (heard === config.codexHeard) return;
  config.codexHeard = heard;
  saveConfig();
  refreshSettingsPage();
}

// Codex runs a hook only once its user has agreed to it, and what they agreed
// to is that hook as it then stood. Whether they have is in Codex's config
// (lib/codex-trust.js): 'none' (no hook of ours is there), 'untrusted',
// 'trusted', or 'disabled' (they have turned it off).
function codexTrustNow() {
  const places = hooksLib.places(readJson(CODEX_HOOKS));
  if (!places.length) return 'none';
  return codexTrust.status({ text: readText(CODEX_CONFIG), file: CODEX_HOOKS, places, stale: config.codexStale, heard: config.codexHeard });
}

function installCodexHook(interactive, quiet) {
  let settings = { hooks: {} };
  let outdated = null; // the approvals of a hook of ours that is about to change
  const say = (message) => {
    if (quiet) return;
    livenessLog(`codex: ${message}`);
    if (interactive) dialog.showErrorBox(NAME, message);
  };
  if (fs.existsSync(CODEX_HOOKS)) {
    settings = readJson(CODEX_HOOKS);
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      say(`${CODEX_HOOKS} could not be parsed as JSON, so the hook was not installed. Fix the file and try again.`);
      return false;
    }
    // What was agreed to for a hook of ours that is about to change no longer
    // holds: it is remembered as out of date, so that it is not taken for
    // agreement to the new one.
    if (hooksLib.installed(settings) && !hooksLib.complete(settings, codexKit())) {
      outdated = codexTrust.hashes({ text: readText(CODEX_CONFIG), file: CODEX_HOOKS, places: hooksLib.places(settings) });
    }
  }
  // no hook is put in that has nothing to run
  if (!writeCodexScript()) {
    say(`${CODEX_SCRIPT} could not be written, so the hook was not installed.`);
    return false;
  }
  hooksLib.install(settings, codexKit());
  try {
    changeJson(CODEX_HOOKS, settings);
  } catch (err) {
    say(`${CODEX_HOOKS} could not be changed, so it was left as it was: ${err.message}`);
    return false;
  }
  livenessLog('codex: the hook is installed');
  // (only now that it has changed: a write that failed leaves the old one, and
  // its approval, good)
  if (outdated) {
    config.codexStale = [...new Set([...config.codexStale, ...outdated])].slice(-20);
    config.codexHeard = '';
  }
  hooksLib.settle(config, 'codex');
  saveConfig();
  if (interactive) {
    dialog.showMessageBox({
      type: 'info',
      title: NAME,
      message: 'The Codex hook is installed.',
      detail:
        'Codex runs a hook only once you have agreed to it. It asks the next time it starts ' +
        '(choose "Trust all and continue"), and in the Codex app it is under Settings, Hooks. ' +
        'Until then the widget still follows Codex, but cannot tell when it is waiting for your permission.',
    });
  }
  return true;
}

function removeCodexHook(interactive) {
  const settings = readJson(CODEX_HOOKS);
  if (!settings || !hooksLib.installed(settings)) return;
  hooksLib.remove(settings);
  try {
    changeJson(CODEX_HOOKS, settings);
  } catch (err) {
    livenessLog(`codex: the hook is not removed (${err.message})`);
    dialog.showErrorBox(NAME, `${CODEX_HOOKS} could not be changed, so it was left as it was: ${err.message}`);
    return;
  }
  config.codexHeard = '';
  hooksLib.settle(config, 'codex');
  saveConfig();
  try {
    fs.unlinkSync(CODEX_SCRIPT);
  } catch {}
  // any request of its that is held goes back to Codex
  for (const [ask, a] of [...asks]) if (a.codex) letGo(ask);
  livenessLog('codex: the hook is removed');
  if (interactive) {
    dialog.showMessageBox({
      type: 'info',
      title: NAME,
      message: 'The Codex hook is removed.',
      detail: 'The widget still follows Codex, but can no longer tell when it is waiting for your permission.',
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

// The window as it is at the size set, for lib/place.js, which works out where
// it goes.
const frame = () => Object.assign(winSize(), { inset: Math.round(G.LAMP_INSET * scale()) });

function workAreaAt(point) {
  return screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea;
}

// Where the window goes for a lamp at this point.
const place = (lamp, dock) => placeLib.place(frame(), workAreaAt(lamp), lamp, dock);

function defaultLamp() {
  const a = screen.getPrimaryDisplay().workArea;
  const { width, height } = winSize();
  config.dock = { left: false, right: true, top: false, bottom: true };
  return placeLib.lampAt(frame(), { x: a.x + a.width - width, y: a.y + a.height - height }, 'br');
}

// Versions up to 1.3 stored config.x/y: the top-left of a 264 x 124 widget
// drawn at 70%. The lamp goes to the corner of that rectangle nearest the
// screen's, so the widget stays where it was put.
function migrateLamp() {
  const { x, y } = config;
  if (!savedLib.point({ x, y })) return null;
  const k = 0.7 * scale();
  const old = { x, y, width: Math.round(264 * k), height: Math.round(124 * k) };
  const centre = { x: old.x + old.width / 2, y: old.y + old.height / 2 };
  // a position saved before docking existed: a widget left near an edge was
  // meant to sit on it (typically on top of a taskbar that has since been hidden)
  if (!config.dock) config.dock = placeLib.dockOf(workAreaAt(centre), old, DOCK_MIGRATE_TOL);
  const c = placeLib.cornerFor(workAreaAt(centre), centre, config.dock);
  config.dock = placeLib.lampSide(config.dock, c);
  const { width, height } = winSize();
  const pos = { x: c[1] === 'l' ? old.x : old.x + old.width - width, y: c[0] === 't' ? old.y : old.y + old.height - height };
  delete config.x;
  delete config.y;
  return placeLib.lampAt(frame(), pos, c);
}

// The window's position from config; sets `corner` to match.
function restorePosition() {
  if (!savedLib.point(config.lamp)) {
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
    fitSettings();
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
  const lamp = placeLib.lampAt(frame(), dragged || win.getBounds(), corner);
  dragged = null;
  const to = placeLib.settle(frame(), workAreaAt(lamp), lamp, DOCK_TOL);
  corner = to.corner;
  Object.assign(config, { lamp: to.lamp, corner, dock: to.dock });
  saveConfig();
  moveWindow(to.pos);
  sendConfigToWidget();
}

function sendConfigToWidget() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('config', {
      scale: scale(),
      dimIdle: !!config.dimIdle,
      corner,
      dial: Pace.isChoice(config.dial) ? config.dial : Pace.AUTO,
      // (a path in it is written ~ on the page)
      home: os.homedir(),
    });
  }
}

// The size setting changed: the lamp stays where it is (docked edges stay
// docked) and the window is resized around it. Where the lamp belongs on a
// display that is not there now, that is not written over with where it is
// meanwhile: the display may come back (as in replaceWindow).
function applyWidgetSize() {
  if (!win || win.isDestroyed()) return;
  const p = place(config.lamp, config.dock);
  corner = p.corner;
  if (savedLib.onDisplay(config.lamp, screen.getAllDisplays().map((d) => d.bounds))) {
    config.lamp = placeLib.lampAt(frame(), p.pos, corner);
    config.corner = corner;
    saveConfig();
  }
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
    title: NAME,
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
  // (the page shuts the panel at it, and says only that it is shut)
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') escapedAt = Date.now();
  });
  // Alt+F4 with the keyboard on the panel would close the widget's one window
  // for good: it shuts the panel instead, and only quitting closes the window.
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.webContents.send('shut');
  });
  // (Windows is shutting down, or its user is signing out. The app is not told
  // of it in any other way: it does not quit, it is ended.)
  win.on('session-end', flushAll);
  win.on('closed', () => {
    win = null;
  });
  // The page is all there is to see. If its process dies, it is loaded again.
  win.webContents.on('render-process-gone', (_e, details) => {
    livenessLog(`the page's process is gone (${details && details.reason}); loading it again`);
    if (quitting || !win || win.isDestroyed() || (details && details.reason === 'clean-exit')) return;
    // (the new page knows of no pointer, and is told only when it comes or
    // goes: with nothing there to be on, one that has stayed where it was comes
    // afresh once the page has said where the lamp is)
    live = NOT_THERE;
    hovered = false;
    pointerAt = '';
    letClicksPass();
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

let settingsAsked = SETTINGS_H; // how tall the page has said it is

// (the page says it once: the display is looked at again when the window has
// been moved to another, or the display itself has changed)
function fitSettings() {
  if (!settingsWin || settingsWin.isDestroyed()) return;
  const bounds = settingsWin.getBounds();
  const [width, inside] = settingsWin.getContentSize();
  const to = windowsLib.fitTo(screen.getDisplayMatching(bounds).workArea, bounds, inside, settingsAsked);
  if (to.height !== inside || width !== SETTINGS_W) settingsWin.setContentSize(SETTINGS_W, to.height);
  if (to.y !== bounds.y) settingsWin.setPosition(bounds.x, to.y);
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  portNote = '';
  saveNote = '';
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
    title: `${NAME} Settings`,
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
  // (gone to sign in to Codex and come back, its user looks here at once)
  settingsWin.on('focus', offerAgents);
  settingsWin.on('moved', fitSettings);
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

// One change from the settings page at a time. A new port is listened on before
// anything is made of it: nothing is saved, and no hook rewritten, for one that
// cannot be had. And nothing comes of a change before it is on disk: one that
// could not be written would be gone at the next start, with the hooks, say,
// left on a port nobody listens on.
let settingsTurn = Promise.resolve();
let portNote = ''; // why the last port asked for was not taken, for the page
let saveNote = ''; // and that the last change could not be saved

function saveSettings(next) {
  const turn = settingsTurn.then(async () => {
    const port = settingsLib.within('port', next.port, config.port);
    let was = null; // the settings before the change, once it is kept
    let asked = next;
    const keep = () => Boolean((was = keepSettings(asked)));
    if (port === config.port) keep();
    else {
      const err = await takePort(port, keep);
      portNote = !err || err.code === 'NOTKEPT' ? '' : `Port ${port} could not be opened (another program may be using it), so ${NAME} is still set to ${config.port}.`;
      if (portNote) {
        asked = Object.assign({}, next, { port: config.port });
        keep();
      }
    }
    saveNote = was ? '' : 'The change could not be saved, so nothing was changed. The log says why.';
    if (was) applySettings(asked, was);
    return settingsForPage();
  });
  settingsTurn = turn.catch(() => {});
  return turn;
}

// What was asked for on the page, made fit to keep, and kept. Returns the
// settings as they were before; or null where they could not be written, and
// then they are still as they were.
function keepSettings(next) {
  const was = Object.assign({}, config);
  Object.assign(config, settingsLib.changed(was, next));
  if (saveConfig()) return was;
  Object.assign(config, was);
  return null;
}

// What comes of the settings having changed from what they `was`.
// (a port that differs is already being listened on)
function applySettings(next, was) {
  if (config.theme !== was.theme) applyTheme();
  if (config.shortcut !== was.shortcut) setShortcut();
  const portChanged = config.port !== was.port;
  if (!config.answer) for (const ask of [...asks.keys()]) letGo(ask);
  // hooks embed the port in their URL, and one of them whether it waits
  if ((portChanged || config.answer !== was.answer) && agentOn('claude') && hooksInstalled()) installHooks(false);
  // Codex's has it in its script, so the line Codex's user agreed to stands
  if (portChanged && agentOn('codex') && codexHookInstalled()) {
    if (!writeCodexScript()) dialog.showErrorBox(NAME, `${CODEX_SCRIPT} could not be written, so Codex's hook still calls port ${was.port}. ${NAME} tries again by itself.`);
    else if (!codexHookComplete()) installCodexHook(false);
  }
  for (const agent of AGENTS) if (config[agent] !== was[agent]) switchAgent(agent);
  // so does the status line command, and whether what comes back is shown
  if (!config.statusLine && was.statusLine) removeStatusLine();
  else if (config.statusLine && agentOn('claude') && hooksInstalled() && (portChanged || !was.statusLine || config.statusLineShow !== was.statusLineShow)) installStatusLine();
  if (config.sizePct !== was.sizePct) applyWidgetSize();
  if (typeof next.autostart === 'boolean' && next.autostart !== autostartEnabled()) setAutostart(next.autostart);
  if (config.hideFullscreen !== was.hideFullscreen) watchFullscreen();
  if (config.claudeCloud !== was.claudeCloud || config.codexCloud !== was.codexCloud) followCloud();
  sendConfigToWidget();
  pushState();
}

// An agent has been turned on or off in the settings. Off, nothing of ours is
// left in its files and nothing of its is shown; on, it is set up as on a
// first start.
function switchAgent(agent) {
  const on = agentOn(agent);
  livenessLog(`${PROGRAM_NAMES[agent]} is ${on ? 'followed' : 'no longer followed'}`);
  if (agent === 'claude') {
    if (on) {
      hooksLib.unsettle(config, setupTried, agent);
      setupPace.delete(agent);
      const first = hooksLib.firstSetup(config, agent, setupTried, (quiet) => installHooks(false, quiet));
      if (first.ok && config.statusLine) installStatusLine();
      syncSessions();
    } else {
      if (statusLineInstalled()) removeStatusLine();
      removeHooks(false);
      // (and what was kept beside each: how full it was, what it had cost)
      for (const [id, s] of [...sessions]) if (s.provider !== 'codex') forget(id);
      // (as they stood: letting go of the first lets go of every other whose
      // session has gone with it, and those are no longer there to be asked of)
      for (const [ask, held] of [...asks]) if (!held.codex) letGo(ask);
    }
    followCloud();
  } else {
    if (on) {
      hooksLib.unsettle(config, setupTried, agent);
      setupPace.delete(agent);
      hooksLib.firstSetup(config, agent, setupTried, (quiet) => installCodexHook(false, quiet));
    } else removeCodexHook(false);
    followCodex();
    followCloud();
  }
  saveConfig();
  persistSessions();
  pushState();
  pushUsage();
  // (its files are added to the books, or taken off them)
  refreshActivity('open');
  if (on) refreshUsage('startup');
}

// The limits there are to choose the lamp's ring from, and the list the
// settings page was last given.
const dialChoices = (usage) => Pace.choices({ agents: agentsOn().map((id) => ({ id, name: AGENT_NAMES[id] })), providers: usage.providers, chosen: config.dial });
let dialChoicesGiven = '';

// Which agents are on this computer and whether Codex is signed in, by which
// the page says what can be turned on; and how that stood when it was last told.
// (Codex keeps its sign-in in a file only when it is signed in with ChatGPT in
// the usual way. It is only looked for here, and not read.)
const agentsHere = () => ({ claude: agentPresent('claude'), codex: agentPresent('codex'), signedIn: agentPresent('codex') && fs.existsSync(CODEX_AUTH) });
let agentsHereGiven = '';

// What the settings page shows.
function settingsForPage() {
  const offered = dialChoices(usageNow());
  dialChoicesGiven = JSON.stringify(offered);
  const here = agentsHere();
  agentsHereGiven = JSON.stringify(here);
  return {
    // each agent: whether it is on this computer; and whether it is followed
    agents: AGENTS.map((agent) => ({ id: agent, present: here[agent] })),
    claude: config.claude !== false,
    codex: config.codex !== false,
    // Codex's hook: there or not, and whether its user has agreed to it
    // ('none', 'untrusted', 'trusted', 'disabled')
    codexHook: agentPresent('codex') && codexHookInstalled(),
    codexTrust: agentPresent('codex') ? codexTrustNow() : 'none',
    // the sessions that run in the cloud: shown or not
    claudeCloud: config.claudeCloud !== false,
    codexCloud: config.codexCloud === true,
    codexSignedIn: here.signedIn,
    port: config.port,
    // (and, whatever came of the last one asked for, that the one it is set to
    // cannot be had, for as long as that is so)
    portNote: [portNote, unheard].filter(Boolean).join(' '),
    saveNote,
    sizePct: config.sizePct,
    pruneHours: config.pruneHours,
    idleHours: config.idleHours,
    dimIdle: !!config.dimIdle,
    clickThroughIdle: !!config.clickThroughIdle,
    hideFullscreen: !!config.hideFullscreen,
    // which limit the lamp's ring shows, and what there is to choose from
    dial: Pace.isChoice(config.dial) ? config.dial : Pace.AUTO,
    dialChoices: offered,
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
    hooksInstalled: agentPresent('claude') && hooksInstalled(),
    updateReady,
    sizeMin: settingsLib.RANGES.sizePct[0],
    sizeMax: settingsLib.RANGES.sizePct[1],
    version: app.getVersion(),
  };
}

function refreshSettingsPage() {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings', settingsForPage());
}

// New figures may bring a limit the open page does not offer yet (or take one
// away). Only then is it told: figures arrive often.
function offerNewLimits(usage) {
  if (settingsWin && !settingsWin.isDestroyed() && JSON.stringify(dialChoices(usage)) !== dialChoicesGiven) refreshSettingsPage();
}

// The same for an agent put on this computer or taken off it while the page is
// open, and for Codex signed in or out: nothing tells the widget of either.
function offerAgents() {
  if (settingsWin && !settingsWin.isDestroyed() && JSON.stringify(agentsHere()) !== agentsHereGiven) refreshSettingsPage();
}

// The buttons on the settings page. Each resolves to { note }: a sentence for
// the page to show beside the button, or none.
async function settingsAction(name) {
  switch (name) {
    case 'check-updates':
      return { note: await checkForUpdatesQuietly() };
    case 'install-update':
      return { note: updateReady ? installUpdate(false) : 'There is no update waiting.' };
    case 'open-data':
      shell.openPath(DATA_DIR);
      return {};
    case 'open-log':
      if (!fs.existsSync(LIVENESS_LOG)) return { note: 'Nothing has been logged yet.' };
      shell.openPath(LIVENESS_LOG);
      return {};
    case 'open-claude':
      if (fs.existsSync(CLAUDE_SETTINGS)) shell.showItemInFolder(CLAUDE_SETTINGS);
      else if (fs.existsSync(CLAUDE_DIR)) shell.openPath(CLAUDE_DIR);
      else return { note: 'Claude Code has no folder on this computer.' };
      return {};
    case 'test-push': {
      const why = await sendToPhone({ title: NAME, body: `This is what a notification from ${NAME} looks like.` });
      return { note: why || 'Sent. It should be on your phone in a moment.' };
    }
    case 'reset-sessions':
      resetSessions();
      return { note: 'The list has been cleared.' };
    case 'toggle-hooks':
      return { note: toggleHooks(false) };
    case 'toggle-codex-hook':
      return { note: toggleCodexHook(false) };
    case 'open-codex':
      if (fs.existsSync(CODEX_HOOKS)) shell.showItemInFolder(CODEX_HOOKS);
      else if (fs.existsSync(CODEX_DIR)) shell.openPath(CODEX_DIR);
      else return { note: 'Codex has no folder on this computer.' };
      return {};
    default:
      return {};
  }
}

// ---------------------------------------------------------------- going to a session

// Bring a session's window to the front (lib/windows.js), and once it is there
// count what it had to show as looked at. Says so on the panel when there is no
// window to be found, or Windows would not bring it, rather than doing nothing.
const whereabouts = (s) => ({ pid: s.pid, folder: folderName(s.cwd) });

function goToSession(id) {
  const s = sessions.get(id);
  if (!s) return;
  if (s.cloud) {
    goToCloud(id, s);
    return;
  }
  let at = null;
  try {
    at = desk.bring(whereabouts(s));
  } catch (err) {
    livenessLog(`window: ${err && err.message}`);
  }
  const log = (how) => livenessLog(`window: ${String(id).slice(0, 8)} pid=${s.pid || '?'} ${how}`);
  const say = (text) => {
    if (!win || win.isDestroyed()) return;
    if (!live.open) openPanel();
    win.webContents.send('note', { id, text });
  };
  if (!at) {
    log('not found');
    say('Its window could not be found');
    return;
  }
  windowsLib.cameForward(() => desk.reached(at.hwnd)).then((came) => {
    log(`${came ? 'brought forward' : 'found, and did not come forward'}${at.sure ? '' : ', by its title'}`);
    if (!came) say('Windows would not bring its window forward');
    // (one found by nothing but a folder's name in its title may be anything's:
    // what the session had to show has not been seen for sure)
    else if (at.sure) markSeen([id]);
  });
}

// The shortcut: to whoever needs the user most, and pressed again, to the next.
// With nothing to go to it opens the panel instead.
let jumped = { place: null, at: 0 };

function jump() {
  const now = Date.now();
  const place = sessionLib.nextToVisit(sessions, now - jumped.at < JUMP_AGAIN_MS ? jumped.place : null);
  jumped = { place, at: now };
  if (place) goToSession(place.id);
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
  // At a start, a request of Codex's that was up before is put back as its
  // thread is found, and a subagent's thread is found after its session's,
  // whose history has said meanwhile that the session is at work. Until every
  // open thread has been read, a notification of a wait is left up: withdrawn
  // in between, it would be sent a second time, to the phone as well.
  const owed = codexOwed();
  for (const [key, toast] of toasts) {
    if (keys.has(key) || (owed && alertsLib.isWait(key))) continue;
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
    if (res.ok && (!res.redirected || pushLib.isReceipt(await res.text(), req))) return null;
    if (res.ok) {
      livenessLog('phone: not sent (the server passed it on to another address, and it was lost on the way)');
      return `It was passed on to ${new URL(res.url).origin} and lost on the way. Try the address there.`;
    }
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
    config.snoozeUntil = Math.min(d.getTime(), now + settingsLib.SNOOZE_MAX_MS);
  } else {
    config.snoozeUntil = how > 0 ? now + Math.min(how * 60 * 1000, settingsLib.SNOOZE_MAX_MS) : 0;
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

// What a figure is remembered under: Codex's under a name of their own.
const limitId = (agent, key) => (agent === 'codex' ? `codex:${key}` : key);

// The figures of every agent followed. Codex's are remembered under a name of
// their own, and with both there, each says whose it is.
function limitReadings() {
  const claude = agentOn('claude') ? Object.values(usageState.readings) : [];
  const codex = agentOn('codex') ? Object.values(codexUsage.readings) : [];
  const both = claude.length > 0 && codex.length > 0;
  return [
    ...claude.map((r) => (both ? Object.assign({}, r, { who: AGENT_NAMES.claude }) : r)),
    ...codex.map((r) => Object.assign({}, r, { id: limitId('codex', r.key) }, both ? { who: AGENT_NAMES.codex } : null)),
  ];
}
const limitsSaid = []; // the titles of the last few, for the scripted run to read
const limitToasts = new Set();

function checkLimits() {
  clearTimeout(limitsTimer);
  limitsTimer = null;
  const now = Date.now();
  const readings = limitReadings();
  // (a limit there is no figure of any more has no reset to be told of)
  const retired = limitsLib.retire(limitsMemory, readings.map((r) => r.id || r.key), agentsOn());
  const { list, next, changed } = limitsLib.check(readings, limitsMemory, now, agentsOn());
  if (changed || retired) saveUsage();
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
// the usage figures. lib/activity.js reads Claude Code's transcripts and
// Codex's session files and keeps the books; they are looked at when the widget
// starts and each time the plate opens, and only what has been added since the
// last look is read.
let activityState = activityLib.createState();

// Where each agent that is followed keeps what it writes down. (All of them
// every time: what is under a folder left out is taken off the books.)
function activityRoots() {
  const roots = [];
  if (agentOn('claude')) roots.push({ dir: CLAUDE_PROJECTS, provider: 'claude' });
  if (agentOn('codex')) roots.push({ dir: CODEX_SESSIONS, provider: 'codex' }, { dir: CODEX_ARCHIVED, provider: 'codex' });
  return roots;
}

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

// Looked at one reading at a time, and not too often (lib/activity.js: reader).
const activityReader = activityLib.reader({
  state: () => activityState,
  roots: activityRoots,
  spacing: ACTIVITY_SPACING_MS,
  // (a line per reply: written as it is, not laid out for reading, and in one
  // step, so that quitting part way through leaves the books as they were)
  keep: (saved) => writeFile(ACTIVITY_PATH, JSON.stringify(saved)),
  told: (read) => {
    if (read) {
      activitySum = null;
      sessionTotals = null;
    }
    pushActivity();
    // (the plates show each session's tokens and branch: they are looked up again)
    pushState();
  },
  failed: (err) => livenessLog(`activity: could not be read or kept (${err && err.message})`),
});

async function refreshActivity(reason) {
  const started = Date.now();
  const r = await activityReader.look();
  if (reason === 'startup' && r) livenessLog(`activity: ${r.files} transcript(s) on the books, ${Math.round(r.read / 1024)} KB read in ${Date.now() - started} ms`);
}

// ---------------------------------------------------------------- plan usage

// The figures and the bookkeeping of when the endpoint may be asked again;
// lib/usage.js explains the two sources and makes every decision.
let usageState = usageLib.createState();
let usageBusy = false;
let usageSaveTimer = null;
// Codex's, which come another way (lib/codex-usage.js)
let codexUsage = codexUsageLib.createState();
let codexAsking = false;

function loadUsage() {
  const saved = readJson(USAGE_PATH);
  usageState = usageLib.restore(saved, Date.now());
  codexUsage = codexUsageLib.restore(saved && saved.codex, Date.now());
  limitsMemory = limitsLib.restore(saved && saved.limits);
}

function saveUsage() {
  if (usageSaveTimer) return;
  usageSaveTimer = setTimeout(flushUsage, 500);
}

// For what a restart must not get round (that something has just been asked):
// written before it is acted on, not a moment later.
function saveUsageNow() {
  saveUsage();
  flushUsage();
}

function flushUsage() {
  if (!usageSaveTimer) return;
  clearTimeout(usageSaveTimer);
  usageSaveTimer = null;
  try {
    writeJson(USAGE_PATH, Object.assign(usageLib.serialize(usageState), { limits: limitsMemory, codex: codexUsageLib.serialize(codexUsage) }));
  } catch {}
}

// The plan Claude Code is signed in to, as its sign-in names it: "Max", or
// "Max 20x" when the tier says how much of one.
let claudePlan = null;

function planOf(json) {
  const o = json && json.claudeAiOauth;
  const type = o && typeof o.subscriptionType === 'string' ? o.subscriptionType.trim() : '';
  if (!/^[a-z][a-z0-9_ -]{1,20}$/i.test(type)) return null;
  const name = type[0].toUpperCase() + type.slice(1).toLowerCase().replace(/[_-]+/g, ' ');
  const times = /max_(\d{1,3})x/i.exec(String((o && o.rateLimitTier) || ''));
  return times && /^max$/i.test(type) ? `${name} ${times[1]}x` : name;
}

// What the panel draws: for each agent that is followed and has any, its
// figures and its plan. (And of a figure, that the line which says for how
// long it is used up has been looked at, so that a page loaded since then
// does not say it again: lib/limits.js.)
function usageNow() {
  const now = Date.now();
  const providers = [];
  const known = (agent, bars) => bars.map((b) => (limitsLib.looked(limitsMemory, limitId(agent, b.key), b.resetsAt) ? Object.assign(b, { looked: true }) : b));
  if (agentOn('claude')) {
    const { bars } = usageLib.snapshot(usageState, now);
    if (bars.length) providers.push({ id: 'claude', name: AGENT_NAMES.claude, plan: claudePlan, bars: known('claude', bars) });
  }
  if (agentOn('codex')) {
    const { bars, plan } = codexUsageLib.snapshot(codexUsage, now);
    if (bars.length) providers.push({ id: 'codex', name: AGENT_NAMES.codex, plan, bars: known('codex', bars) });
  }
  return { providers };
}

function pushUsage() {
  const usage = usageNow();
  if (win && !win.isDestroyed()) win.webContents.send('usage', usage);
  showTip(sessionLib.lamp(sessions.values()), usage);
  checkLimits();
  offerNewLimits(usage);
}

// (a file read as history may say the same many times over)
let usagePushTimer = null;
function pushUsageSoon() {
  if (usagePushTimer) return;
  usagePushTimer = setTimeout(() => {
    usagePushTimer = null;
    pushUsage();
  }, 50);
}

// The limits as a reply of Codex's had them, read from a session's file.
function takeCodexLimits(limits, at) {
  if (!codexUsageLib.apply(codexUsage, codexUsageLib.fromLimits(limits, at))) return;
  saveUsage();
  pushUsageSoon();
}

// Ask Codex itself, if lib/codex-usage.js agrees that now is a time to: its
// app-server is run for the one question (lib/codex-app.js), with Codex's own
// sign-in. A failure is not shown; it goes in the log.
function refreshCodexUsage(reason) {
  if (codexAsking || !agentOn('codex')) return;
  const now = Date.now();
  if (codexUsageLib.settleClock(codexUsage, now)) saveUsage();
  const active = [...sessions.values()].some(hereCodex);
  // (a turn that has just ended has left the figures in its file)
  const decision = codexUsageLib.decide(codexUsage, { now, reason: reason === 'stop' ? 'timer' : reason, signedIn: fs.existsSync(CODEX_AUTH), active });
  if (!decision.ask) return;
  codexUsageLib.onAttempt(codexUsage, now);
  saveUsageNow();
  // Codex as it is on PATH; failing that, the one a session is open in
  let found = codexApp.find(process.env, process.platform);
  if (!found) {
    const images = [...sessions.values()].filter((s) => s.provider === 'codex' && s.pid).map((s) => {
      try {
        return desk.imageOf(s.pid);
      } catch {
        return null;
      }
    });
    // (a session's process is whoever holds its lock, which is Codex or the
    // program Codex runs in: only Codex itself is started as Codex)
    found = codexApp.find(process.env, process.platform, undefined, images.filter((file) => typeof file === 'string' && /^codex(\.exe)?$/i.test(path.win32.basename(file))));
  }
  if (!found) {
    const wait = codexUsageLib.onFailure(codexUsage, now);
    livenessLog(`codex usage: Codex was not found to ask; next look in ${Math.round(wait / 60000)} min`);
    saveUsage();
    return;
  }
  // (the folder Codex is run in. Where it cannot be made Codex is not run, which
  // is a failure like another: waited out, and no reason never to ask again)
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (err) {
    const wait = codexUsageLib.onFailure(codexUsage, now);
    livenessLog(`codex usage: the folder to run Codex in could not be made (${(err && err.code) || err}); next try in ${Math.round(wait / 60000)} min`);
    saveUsage();
    return;
  }
  codexAsking = true;
  codexApp.ask(found, { spawn, env: process.env, cwd: DATA_DIR, version: app.getVersion() }).then((r) => {
    codexAsking = false;
    const at = Date.now();
    if (r.ok) {
      const got = codexUsageLib.fromLimits(r.result, at);
      codexUsageLib.onSuccess(codexUsage, at, got);
      livenessLog(`codex usage: Codex answered in ${at - now} ms, with ${got.readings.length} figure(s)`);
    } else {
      const wait = codexUsageLib.onFailure(codexUsage, at);
      livenessLog(`codex usage: ${r.why}; next try in ${Math.round(wait / 60000)} min`);
    }
    saveUsage();
    pushUsage();
  });
}

// Claude Code's status line has run: the session data it was handed, with the
// 5-hour and weekly figures in it once the API has reported them.
function handleStatusLine(payload) {
  if (typeof payload.telltale_selftest === 'string') {
    const seen = wrapperTrials.get(payload.telltale_selftest);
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
  let news = false; // (most of its runs say what the last one did)
  if (s && cost) {
    const extra = { cost: figure(cost.total_cost_usd), added: figure(cost.total_lines_added), removed: figure(cost.total_lines_removed) };
    if (JSON.stringify(extra) !== JSON.stringify(extras.get(payload.session_id))) {
      extras.set(payload.session_id, extra);
      news = true;
    }
  }
  if (s && context) {
    const had = s.context;
    s.context = contextLib.withStatusLine(had, context);
    if (s.context !== had) news = true;
  }
  if (news) pushState();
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
  saveUsageNow();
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
    if (ok) {
      refreshUsage(reason);
      lookAtCloud('wake');
    }
  });
}

// Bring the figures up to date, each agent's its own way. `reason` is what
// prompted it: 'startup', 'hover' (the panel was opened), 'stop' (a turn ended)
// or 'timer'.
function refreshUsage(reason) {
  if (agentOn('claude')) refreshClaudeUsage(reason);
  refreshCodexUsage(reason);
}

// Ask the endpoint, if lib/usage.js agrees that now is a time to. A failure
// is not shown: the last figures stay up, and the widget marks them once they
// are old. It goes in the log instead.
function refreshClaudeUsage(reason) {
  if (usageBusy) return;
  const now = Date.now();
  if (usageLib.settleClock(usageState, now)) saveUsage();
  takeSavedUsage(now);
  const credentials = readJson(CLAUDE_CREDENTIALS);
  const plan = planOf(credentials);
  if (plan !== claudePlan) {
    claudePlan = plan;
    pushUsageSoon();
  }
  const cred = usageLib.credentials(credentials, now);
  const decision = usageLib.decide(usageState, {
    now,
    reason,
    token: cred.token,
    expired: cred.expired,
    // (one that runs in the cloud is no reason to ask unprompted: the service
    // asked is the one that refuses for hours what asks often)
    active: [...sessions.values()].some((s) => s.provider !== 'codex' && !s.cloud),
  });
  if (decision.renew) renewSignIn(reason);
  if (!decision.fetch) return;
  usageBusy = true;
  usageLib.onAttempt(usageState, now);
  saveUsageNow();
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
      'User-Agent': `${SLUG}/${app.getVersion()}`,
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
let statusLineSettled = Promise.resolve(); // the install in flight, or the last, for a scripted run to wait on

function savedStatusLine() {
  return statusline.isCommand(config.statusLineOriginal) ? config.statusLineOriginal : null;
}

// What the wrapper behind `entry` (settings.json's statusLine) is wrapping: as
// the widget's settings record it, or failing that as the wrapper's own copy
// has it.
function wrappedStatusLine(entry) {
  const saved = savedStatusLine();
  const script = statusline.wrapperPath(entry);
  if (saved || !script) return saved;
  try {
    return statusline.fromCopy(entry, fs.readFileSync(path.join(path.dirname(script), statusline.FILES.originalSh), 'utf8'));
  } catch {
    return null;
  }
}

// The wrapper is settings.json's status line and the script is not there.
function wrapperGone(entry) {
  const script = statusline.wrapperPath(entry);
  return Boolean(script) && !fs.existsSync(script);
}

// (Claude Code may be running them as they are written, after any reply: each is
// there whole, before and after, and one that is right already is left alone)
function writeWrapperFiles(original) {
  for (const file of statusline.wrapperFiles(original, config.port)) {
    writeChanged(path.join(DATA_DIR, file.name), statusline.encode(file));
  }
  // the shell it found last time may not be the one it runs under now
  try {
    fs.unlinkSync(path.join(DATA_DIR, statusline.FILES.shell));
  } catch {}
}

function removeWrapperFiles() {
  for (const name of [...Object.values(statusline.FILES), ...statusline.OLD_FILES]) {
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
    const finish = (ok, why, after) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      wrapperTrials.delete(nonce);
      livenessLog(ok ? 'status line: the wrapper works' : `status line: the wrapper was not used (${why})`);
      resolve(after ? after.then(() => ok) : ok);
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
    // (the user's own command is what hangs, two processes further down, and
    // ending the wrapper alone would leave it there: lib/renew.js)
    timer = setTimeout(() => finish(false, 'it did not finish in 20 s', renewal.endTree(child)), 20000);
    child.stdout.on('data', (chunk) => {
      printed += chunk.length;
    });
    child.stdin.on('error', () => {});
    child.on('error', (err) => finish(false, err.message));
    child.on('close', (code) => {
      // (the 20 s were for the wrapper to run in: it has, and what is waited
      // for below has its own three)
      clearTimeout(timer);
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
  return Boolean(config.statusLine) && agentOn('claude') && hooksInstalled();
}

// Make settings.json's statusLine ours, if it is not already. Quiet: there is
// nothing here the user needs to answer. Asked while an install is under way,
// it starts no other, and what it returns is done when that one is.
function installStatusLine() {
  // the commands are Windows ones, and so is everything they are run through
  if (!statusLineBusy && process.platform === 'win32') statusLineSettled = putStatusLine();
  return statusLineSettled;
}

async function putStatusLine() {
  statusLineBusy = true;
  let retry = false;
  try {
    const read = () => (fs.existsSync(CLAUDE_SETTINGS) ? readJson(CLAUDE_SETTINGS) : {});
    const ctx = (now) => ({ port: config.port, dir: DATA_DIR, saved: wrappedStatusLine(now.statusLine), show: config.statusLineShow });
    const settings = read();
    if (settings === null) return; // unparseable: installHooks has already said so
    const plan = statusline.plan(settings, ctx(settings));
    // (files that settings.json already runs are not taken from under it)
    const dropFiles = () => {
      if (!statusline.isWrapper(settings.statusLine)) removeWrapperFiles();
    };
    if (plan.kind === 'skip') return;
    if (plan.kind === 'wrap') {
      // ours already, but what it wraps is not on record: nothing to rebuild it from
      if (!plan.original) return;
      const tried = config.port;
      writeWrapperFiles(plan.original);
      if (plan.current) return;
      const worked = await tryWrapper();
      // the port may have changed, or the status line been turned off or the
      // hooks taken out, while the wrapper was being tried
      const next = statusline.afterTrial({ worked, wanted: statusLineWanted(), tried, port: config.port });
      if (next === 'again') {
        retry = true;
        return;
      }
      if (next !== 'install') {
        dropFiles();
        if (next === 'keep') {
          config.statusLineState = 'kept';
          saveConfig();
        }
        return;
      }
    } else if (plan.current) {
      return;
    }
    // settings.json may have been rewritten while the wrapper was being tried
    const fresh = read();
    if (fresh === null) return;
    const again = statusline.plan(fresh, ctx(fresh));
    if (again.kind !== plan.kind || JSON.stringify(again.original) !== JSON.stringify(plan.original)) return;
    const had = { statusLineOriginal: config.statusLineOriginal, statusLineState: config.statusLineState };
    if (plan.kind === 'wrap') config.statusLineOriginal = plan.original;
    else delete config.statusLineOriginal;
    config.statusLineState = plan.kind;
    // theirs is not replaced before a record of it is on disk
    if (!saveConfig() && plan.kind === 'wrap') {
      Object.assign(config, had);
      dropFiles();
      livenessLog('status line: not installed, the command it would replace could not be saved');
      return;
    }
    fresh.statusLine = again.statusLine;
    changeJson(CLAUDE_SETTINGS, fresh);
    livenessLog(`status line: installed (${plan.kind})`);
  } catch (err) {
    livenessLog(`status line: install failed (${err && err.message})`);
  } finally {
    statusLineBusy = false;
    // asked to remove it while this was under way
    if (!statusLineWanted() && statusLineInstalled()) removeStatusLine();
    // (a call made while this one was busy started nothing: this is its turn.
    // Here, since the returns above go no further than this block.)
    if (retry) await installStatusLine();
    refreshSettingsPage(); // (it says how the status line stands)
  }
}

// Take ours out again, putting back the status line it wrapped. The saved
// original and the wrapper's files are the only way back to the user's own
// status line, so they are let go of only once settings.json no longer points
// at the wrapper. If it cannot be read or written now, or there is no record of
// what to put back, everything stays as it is and the next launch tries again.
// Returns true when ours is out.
function removeStatusLine() {
  // an install in flight finishes first, then takes itself out (see its end)
  if (statusLineBusy) return false;
  try {
    const settings = fs.existsSync(CLAUDE_SETTINGS) ? readJson(CLAUDE_SETTINGS) : {};
    if (settings === null) {
      livenessLog('status line: not removed, settings.json could not be read');
      return false;
    }
    if (statusline.remove(settings, wrappedStatusLine(settings.statusLine), wrapperGone(settings.statusLine))) {
      changeJson(CLAUDE_SETTINGS, settings);
      livenessLog('status line: removed');
    } else if (statusline.isOurs(settings.statusLine)) {
      livenessLog('status line: not removed, there is no record of the command the wrapper would put back');
      return false;
    }
  } catch (err) {
    livenessLog(`status line: removal failed (${err && err.message})`);
    return false;
  }
  delete config.statusLineOriginal;
  config.statusLineState = 'off';
  saveConfig();
  // (a command of the user's own that runs the wrapper still needs its files)
  if (!statusline.runsWrapper((readJson(CLAUDE_SETTINGS) || {}).statusLine, DATA_DIR)) removeWrapperFiles();
  unpinContexts();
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
// beside it shows the usage, and the rectangles to hit-test, in window px; and
// while a plate stands taller than the panel, the corner between the two (a
// triangle: geometry.js, bridge)
const NOT_THERE = { open: false, pinned: false, usage: false, rects: [], bridge: null };
let live = NOT_THERE;
let hoverPaused = false; // a scripted run moves the pointer itself
let pointerAt = '';
const HOVER_IDLE_MS = 120; // watching for the cursor to arrive
const HOVER_LIVE_MS = 40; // following it over the panel, or on its way to an open one
const HOVER_LOCKED_MS = 2000; // with the screen locked, where nobody can point at it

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
  // opened, the gap to the plate and to the screen's edge count as the widget,
  // and so does the corner the pointer cuts on its way to a plate taller than
  // the panel
  const inside = G.hit(live.rects, x, y, live.open ? G.MARGIN * scale() : 3) || Boolean(live.open && live.bridge && G.inTriangle(live.bridge, x, y));
  if (inside !== hovered) {
    hovered = inside;
    if (inside) screenLocked = false; // (somebody is there, whatever was last said of the lock)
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
let hoverTimer = null;
let screenLocked = false;
function watchHover() {
  clearTimeout(hoverTimer);
  try {
    pollHover();
  } finally {
    hoverTimer = setTimeout(watchHover, screenLocked ? HOVER_LOCKED_MS : hovered || live.open ? HOVER_LIVE_MS : HOVER_IDLE_MS);
  }
}

// (looked for still, if seldom: should the word that it is unlocked again not
// come, the lamp is slow to answer once and not dead: see pointer.)
function lockScreen(locked) {
  if (locked === screenLocked) return;
  screenLocked = locked;
  if (!locked) watchHover();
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
  if (config.hideFullscreen && windowsLib.mayHide({ needed, menu: Boolean(menuUp), pinned: live.pinned })) {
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
  dialog.showMessageBox(Object.assign({ type: 'info', title: NAME }, options));
}

// The updater, or null where there is none: updates are for the installed app.
// It is loaded when it is first wanted. Loading it holds everything else up for
// a good part of a second, which at the start would be time the lamp is not
// there yet.
function theUpdater() {
  if (updater || !app.isPackaged || SMOKE) return updater;
  try {
    updater = require('electron-updater').autoUpdater;
  } catch {
    return null;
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
      title: `${NAME} ${info.version} is ready`,
      body: `Restart it from the tray menu, or it installs the next time ${NAME} quits.`,
      icon: iconImage(),
      silent: true,
    }).show();
  });
  return updater;
}

function lookForUpdates() {
  if (quitting) return; // (a look that falls due on the way out is not begun)
  const u = theUpdater();
  if (u) u.checkForUpdates().catch(() => {});
}

function checkForUpdatesManually() {
  manualCheck = true;
  if (!theUpdater()) {
    sayUpdate({ message: 'Updates are only available in the installed app.' });
    return;
  }
  lookForUpdates();
}

// The same, asked from the settings page: the answer is a sentence for it to
// show, with no dialog.
async function checkForUpdatesQuietly() {
  if (!theUpdater()) return 'Updates are only looked for in the installed app.';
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

// Returns a sentence saying why it was not installed, or '' when it is being;
// `interactive` says so in a dialog as well. It is still installed when the app
// next quits (autoInstallOnAppQuit).
function installUpdate(interactive) {
  if (!updater || !updateReady) return '';
  // (nothing is said here of quitting. The updater quits by app.quit(), which
  // says so, in before-quit, ahead of closing any window; and one that cannot
  // run the installer does not quit at all)
  // What was waiting a moment to be written is written first. The installer is
  // started before the app is asked to quit, and ends one that is slow to go:
  // the writing at will-quit may then never come about.
  try {
    flushAll();
  } catch {}
  const why = updateLib.install(updater);
  if (!why) return '';
  livenessLog(`update: ${updateReady} was not installed (${why})`);
  const again = `${NAME} tries again the next time it quits.`;
  if (interactive) dialog.showMessageBox({ type: 'error', title: NAME, message: `Version ${updateReady} could not be installed.`, detail: `${why}\n\n${again}` });
  return `It could not be installed (${why}). ${again}`;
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
  bringBack(id);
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
async function resumeSession(id, cwd, provider = 'claude') {
  let where = os.homedir();
  try {
    if (cwd && fs.statSync(cwd).isDirectory()) where = cwd;
  } catch {}
  const how = await terminalLib.open(id, where, spawn, process.env, provider);
  livenessLog(`${id === null ? `start ${provider}` : `resume ${String(id).slice(0, 8)}`}: ${how ? `opened with ${how}` : 'no terminal could be opened'}`);
  if (!how) dialog.showErrorBox(NAME, `No terminal could be opened. To do it yourself, open one in ${where} and run:\n\n${(id !== null && terminalLib.resumeCommand(id, provider)) || terminalLib.startCommand(provider)}`);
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
  // one in the cloud has a page, and no window, folder or command of its own
  if (s && s.cloud) {
    const url = s.cloud.url;
    return Menu.buildFromTemplate([
      { label: 'Open it in the browser', enabled: Boolean(url), click: () => goToSession(id) },
      { label: 'Copy its link', enabled: Boolean(url), click: () => clipboard.writeText(url) },
      { type: 'separator' },
      { label: 'Remove from the list', click: () => removeSessions([id]) },
    ]);
  }
  // (a folder, and nothing else that could be opened by that name)
  let cwd = null;
  try {
    if (s && s.cwd && fs.statSync(s.cwd).isDirectory()) cwd = s.cwd;
  } catch {}
  const resume = terminalLib.resumeCommand(id, s ? s.provider : 'claude');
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

// The folders lately worked in, likeliest first: those of the sessions
// running, of those that have ended, and of the week's work. Only ones that
// are still there, on this computer.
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
  contextReads.clear();
  persistSessions();
  pushState();
  // those still running come back at once
  syncSessions();
  for (const watch of cloudWatches.values()) if (watch.running()) watch.show();
  if (codexStarted) {
    codexWatch.clear();
    codexWatch.sync().then(() => codexWatch.poll());
  }
}

// Put the hooks in, or take them out, whichever they are not. The status line
// goes with them: it is one more thing Claude Code runs for us. Returns a
// sentence saying what came of it; `interactive` says so in a dialog as well.
function toggleHooks(interactive) {
  if (hooksInstalled()) {
    // the status line is put back to how it was first; with the hooks gone,
    // nothing would take it out later
    if (statusLineInstalled() && !removeStatusLine()) {
      const why = `The status line command could not be removed from ${CLAUDE_SETTINGS}, so the hooks were left in place too. Check that the file is valid JSON and try again. If it is, there is no record of the status line command ${NAME} wrapped: put your own back as "statusLine" in that file, then try again.`;
      if (interactive) dialog.showErrorBox(NAME, why);
      return 'They could not be removed: the status line could not be put back.';
    }
    removeHooks(interactive);
    return hooksInstalled() ? 'They could not be removed.' : 'Removed. Claude Code no longer reports to the widget.';
  }
  if (!installHooks(interactive)) return 'They could not be installed: settings.json could not be read or written.';
  if (config.statusLine) installStatusLine();
  return 'Installed. Sessions already running pick them up by themselves.';
}

// The same for Codex's one hook.
function toggleCodexHook(interactive) {
  if (codexHookInstalled()) {
    removeCodexHook(interactive);
    return codexHookInstalled() ? 'It could not be removed.' : 'Removed. Codex is still followed, but not when it asks for permission.';
  }
  if (!installCodexHook(interactive)) return 'It could not be installed: hooks.json, or the script the hook runs, could not be read or written.';
  return 'Installed. Codex asks you to trust it the next time it starts.';
}

// Either of them chosen in the menu: what came of it is said in a dialog, and
// an open settings page is brought up to date.
function fromMenu(toggle) {
  toggle(true);
  refreshSettingsPage();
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
  const on = agentsOn();
  const recent = ended
    .filter((e) => !sessions.has(e.id) && on.includes(e.provider))
    .map((e) => ({ label: `${menuText(e.label)} · ${ago(e.at)}`, click: () => resumeSession(e.id, e.cwd, e.provider) }));
  // a new session in one of the folders lately worked in: with both agents
  // followed, a list of them for each
  const startIn = (agent) => folders.map((cwd) => ({ label: menuText(folderName(cwd) || cwd), click: () => resumeSession(null, cwd, agent) }));
  const starts = !folders.length ? [] : on.length > 1 ? on.map((agent) => ({ label: `Start ${PROGRAM_NAMES[agent]} in`, submenu: startIn(agent) })) : on.map((agent) => ({ label: 'Start a session in', submenu: startIn(agent) }));
  return Menu.buildFromTemplate([
    { label: `${NAME} v${app.getVersion()}`, enabled: false },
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
    ...starts,
    { type: 'separator' },
    // and bring back any that were removed by hand, if they are still running
    { label: 'Reset sessions (clear the lamp)', click: resetSessions },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: autostartEnabled(),
      // (an open settings page sends all it shows with its next change: it is to show this)
      click: (item) => {
        setAutostart(item.checked);
        refreshSettingsPage();
      },
    },
    // (and its buttons are to say what there is left to do)
    ...(agentOn('claude') ? [{ label: hooksInstalled() ? 'Remove Claude Code hooks' : 'Install Claude Code hooks', click: () => fromMenu(toggleHooks) }] : []),
    ...(agentOn('codex') ? [{ label: codexHookInstalled() ? 'Remove the Codex hook' : 'Install the Codex hook', click: () => fromMenu(toggleCodexHook) }] : []),
    { type: 'separator' },
    updateReady
      ? { label: `Restart to install v${updateReady}`, click: () => installUpdate(true) }
      : { label: 'Check for updates…', click: checkForUpdatesManually },
    { label: 'Quit', click: () => app.quit() },
  ]);
}

let openedOver = 0; // the window that had the keyboard when the panel took it
let escapedAt = 0; // when Esc was last pressed on the page, until something has come of it

// Opens the panel and leaves it open, with the keyboard on it, until the user
// presses Esc or goes elsewhere; asked again, it closes. The way in for the
// keyboard, and for a widget set to let clicks through.
function openPanel() {
  if (!win || win.isDestroyed()) return;
  try {
    if (!win.isFocused()) openedOver = desk.front();
  } catch {}
  hiddenForFullscreen = false; // asked for, it is shown whatever is in front
  win.show();
  win.focus();
  win.webContents.send('toggle');
  // Clicked to shut a panel that was open, the tray icon has taken the keyboard
  // off it, and so shut it, by the time of the click: the page then has nothing
  // to report, and nothing to do with the keyboard it has just been given. (It
  // is asked something first, to know that it has heard.)
  setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    win.webContents
      .executeJavaScript('0')
      .then(() => {
        if (!live.open) giveKeyboardBack();
      })
      .catch(() => {});
  }, 200);
}

function createTray() {
  tray = new Tray(iconImage());
  tray.setToolTip(NAME);
  tray.on('click', openPanel);
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu()));
}

// ---------------------------------------------------------------- ipc

ipcMain.on('widget:live', (_e, region) => {
  const r = region && typeof region === 'object' ? region : {};
  // (the plate with the activity figures on it: the usage, or the day's work)
  const usage = Boolean(r.open && r.usage);
  const was = live;
  const wasOpen = was.open;
  live = {
    open: Boolean(r.open),
    pinned: Boolean(r.open && r.pinned),
    usage,
    rects: (Array.isArray(r.rects) ? r.rects : []).filter((q) => q && [q.x, q.y, q.w, q.h].every(Number.isFinite)),
    // (every corner of it there: a gap in the list is passed over by `every`)
    bridge: r.open && Array.isArray(r.bridge) && r.bridge.length === 3 && Array.from(r.bridge).every((q) => q && Number.isFinite(q.x) && Number.isFinite(q.y)) ? r.bridge.map((q) => ({ x: q.x, y: q.y })) : null,
  };
  if (live.open !== wasOpen) letClicksPass();
  // A panel has been shut from the keyboard (Esc, or the shortcut again): what is
  // typed next is for the window it was opened over, or the one behind it.
  const keyboard = windowsLib.keyboardAfter(was, live, Date.now() - escapedAt < 500);
  if (keyboard === 'give') giveKeyboardBack();
  else if (keyboard === 'forget') openedOver = 0;
  if (!live.open) escapedAt = 0;
  // The panel has opened, however it was opened: what it shows is worth
  // bringing up to date. (Both are spaced out by those who do them.)
  if (live.open && !wasOpen) {
    lookAtCloud('open');
    refreshUsage('hover');
    refreshActivity('open');
  }
});
function giveKeyboardBack() {
  const to = openedOver;
  openedOver = 0;
  try {
    if (win && !win.isDestroyed()) desk.giveBack(win.getNativeWindowHandle(), to);
  } catch (err) {
    livenessLog(`window: ${err && err.message}`);
  }
}
// finished turns the user has looked at: those the panel was opened on, said
// as it opens, and those that have since been in front of them for a moment
// (renderer/page.js: seenOnOpening, look)
// (`opened`: it is the opening that saw them, which sees no turn that stopped)
//
// `turns`: each { id, at }, a session and which turn of it was seen, by when
// it ended as the page was told. Only that turn is marked: the session may
// have finished another by the time this is heard (lib/sessions.js: seeable).
// A bare id, or one with no time, is whichever turn the session has now.
ipcMain.on('widget:seen', (_e, turns, opened) => markSeen(Array.isArray(turns) ? turns : [], opened === true));
function markSeen(turns, opened = false) {
  let changed = false;
  const inCloud = new Map(); // agent -> those of them that run in its cloud, by its service's ids, each with the turn
  for (const one of turns) {
    const said = one && typeof one === 'object' ? one : { id: one };
    if (typeof said.id !== 'string') continue;
    const id = said.id;
    const at = typeof said.at === 'number' ? said.at : null;
    const s = sessions.get(id);
    if (!s || !sessionLib.seeable(s, opened, at)) continue;
    s.unreadAt = null;
    // (which turn it is in its service's books: the row's time as the session
    // has it, which is that turn's, since the session still shows it)
    if (s.cloud) inCloud.set(s.provider, (inCloud.get(s.provider) || []).concat([at === null ? cloudLib.ownId(s.provider, id) : [cloudLib.ownId(s.provider, id), s.cloud.at]]));
    changed = true;
  }
  if (!changed) return;
  // (A cloud session is kept nowhere but in its service's books, and its
  // service goes on calling the turn new until its page is opened: so it is
  // written there that it was looked at here. lib/cloud.js: see.)
  for (const [agent, own] of inCloud) if (cloudWatches.has(agent)) cloudWatches.get(agent).seen(own);
  persistSessions();
  pushState();
}
// the line that says for how long a limit is used up has been looked at
ipcMain.on('widget:looked', (_e, limit) => {
  const l = limit && typeof limit === 'object' ? limit : {};
  // (as the page sends it, or not at all: not everything can be made a string of)
  if (typeof l.agent !== 'string' || typeof l.key !== 'string' || typeof l.resetsAt !== 'number') return;
  if (limitsLib.look(limitsMemory, limitId(String(l.agent), String(l.key)), Number(l.resetsAt))) saveUsage();
});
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
  settingsAsked = savedLib.number(height, 200, 10000, SETTINGS_H);
  fitSettings();
  if (!settingsWin.isVisible()) {
    settingsWin.center();
    settingsWin.show();
  }
});
ipcMain.on('settings:choosing', (_e, on) => {
  if (on) globalShortcut.unregisterAll();
  else setShortcut();
});
ipcMain.handle('settings:save', (_e, s) => saveSettings(s && typeof s === 'object' ? s : {}));

// ------------------------------------------------------------- first things

// An agent that is on this computer and has not been set up yet gets its hooks:
// at the first start, and whenever one is found that was not there before.
// Done once for each (lib/hooks.js: firstSetup); after that its hooks are the
// user's to remove and put back.
const setupTried = new Set();
// what could not be done, and when it may be tried again (lib/hooks.js: due)
const setupPace = new Map();

function setUpAgents() {
  // (looked up afresh: an answer kept from just before one was installed would
  // leave it another whole minute, and the README says within one)
  presence.clear();
  const now = Date.now();
  // (what fails is tried again less and less often: each try reads the agent's
  // settings and makes a copy of them)
  const paced = (key, install) => (quiet) => {
    const ok = install(quiet);
    hooksLib.paced(setupPace, key, ok, now);
    return ok;
  };
  const owed = (key) => hooksLib.due(setupPace, key, now);
  const claude = agentOn('claude') && owed('claude') && hooksLib.firstSetup(config, 'claude', setupTried, paced('claude', (quiet) => installHooks(false, quiet)));
  if (claude && (claude.ok || !claude.again)) {
    if (config.statusLine && hooksInstalled()) installStatusLine();
    watchSessionsDir();
    syncSessions();
    refreshSettingsPage();
  }
  const codex = agentOn('codex') && owed('codex') && hooksLib.firstSetup(config, 'codex', setupTried, paced('codex', (quiet) => installCodexHook(false, quiet)));
  if (codex) {
    if (codex.ok) {
      tellAboutCodex();
      refreshSettingsPage();
    }
    if (!codex.again) refreshUsage('startup');
  }
  // Hooks that are in and not as they should be: a change (of the port, say)
  // that could not be written when it was made. They are put right when they
  // can be, and until then they go on calling where they did. (Each file is
  // read once, and only when there is a try to be made.)
  if (agentOn('claude') && config.setupDone && owed('claude again')) {
    const settings = readJson(CLAUDE_SETTINGS);
    if (hooksLib.installed(settings) && !hooksLib.complete(settings, claudeKit()) && paced('claude again', () => installHooks(false, true))()) {
      livenessLog('hooks: put right');
      if (config.statusLine) installStatusLine();
      refreshSettingsPage();
    }
  }
  if (agentOn('codex') && config.codexSetupDone && owed('codex again')) {
    const amiss = hooksLib.codexAmiss(readJson(CODEX_HOOKS), codexOpts(), readText(CODEX_SCRIPT));
    if (amiss && paced('codex again', () => (amiss === 'hook' ? installCodexHook(false, setupPace.has('codex again')) : writeCodexScript()))()) {
      livenessLog('codex: the hook is put right');
      refreshSettingsPage();
    }
  }
  // (whether or not it was set up just now: Codex may be put on this computer,
  // or taken off it, while the widget runs)
  followCodex();
  followCloud();
  offerAgents();
}

// Codex will not run the hook until its user has agreed to it, and nothing on
// the widget would otherwise say so.
function tellAboutCodex() {
  if (SMOKE || !Notification.isSupported() || codexTrustNow() === 'trusted') return;
  const toast = new Notification({
    title: `${NAME} follows Codex too`,
    body: 'To see when Codex is waiting for your permission, trust the hook it asks you about the next time it starts.',
    icon: iconImage(),
    silent: true,
  });
  toast.on('click', openSettings);
  limitToasts.add(toast); // (kept while it is up, so that a click on it is still heard)
  toast.on('close', () => limitToasts.delete(toast));
  toast.show();
}

// Until 3.0 the widget was Clawd. The installer replaces the program and its
// shortcuts; what it cannot know about is put right here, once, by the copy
// that was installed: "Start with Windows" pointing at a program that is gone,
// and what the old name left behind that nothing reads any more.
function cleanUpAfterRename() {
  if (SMOKE || !app.isPackaged || config.renamed) return;
  const dir = path.dirname(process.execPath);
  // (only the installed copy: one built and run where it was built is somebody's test)
  if (!fs.existsSync(path.join(dir, `Uninstall ${NAME}.exe`))) return;
  try {
    for (const old of [path.join(dir, `${LEGACY.name}.exe`), path.join(os.homedir(), LEGACY.dataDir, 'build', 'win-unpacked', `${LEGACY.name}.exe`)]) {
      const item = app.getLoginItemSettings({ path: old }).launchItems.find((i) => i.scope === 'user' && i.name === APP_ID);
      // (as it was: turned off in Task Manager, it stays off)
      if (item) app.setLoginItemSettings({ openAtLogin: true, enabled: item.enabled });
    }
    // left by the name before that one
    app.setLoginItemSettings({ openAtLogin: false, name: 'electron.app.Claude Stoplight' });
  } catch (err) {
    livenessLog(`rename: the login item could not be looked at (${err && err.message})`);
  }
  config.renamed = true;
  saveConfig();
  // Later, and not at once: the installer that started this copy may still be
  // running out of the first of these.
  setTimeout(() => {
    const gone = (what) => (err) => {
      if (!err) livenessLog(`rename: removed ${what}`);
    };
    // installers that updates had downloaded, under the old name
    if (process.env.LOCALAPPDATA) {
      const cache = path.join(process.env.LOCALAPPDATA, LEGACY.updaterCache);
      if (fs.existsSync(cache)) fs.rm(cache, { recursive: true, force: true, maxRetries: 5, retryDelay: 2000 }, gone(cache));
    }
    // and the old name's browser profile, which held nothing of the user's
    // (where the old widget kept its files, so it is its profile and not that
    // of some other program of the same name)
    const profile = path.join(app.getPath('appData'), LEGACY.name);
    if (fs.existsSync(path.join(os.homedir(), LEGACY.dataDir, 'config.json')) && fs.existsSync(path.join(profile, 'Local State'))) fs.rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 }, gone(profile));
  }, 60 * 1000);
}

// ---------------------------------------------------------------- scripted run

// What an earlier run left in the folder (its settings, its stand-ins for the
// agents' folders) would be taken for how things stand, so a folder one has
// been in is started afresh. Only such a folder, which the mark says: before
// the first run there may be settings put in it for the run. The port stays,
// since changing it is how a run that found its port taken is put right.
function startAfresh() {
  const mark = path.join(SMOKE, 'scripted-run');
  if (fs.existsSync(mark)) {
    const { port } = readJson(CONFIG_PATH) || {};
    for (const dir of [DATA_DIR, CLAUDE_DIR, CODEX_DIR]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    if (port) writeJson(CONFIG_PATH, { port });
  }
  fs.mkdirSync(SMOKE, { recursive: true });
  fs.writeFileSync(mark, 'A scripted run of Telltale has been here. The next one starts this folder afresh.\n');
}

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
      // (Windows gives the keyboard only to a program the user has just used)
      focused: win.isFocused(),
      lamp: config.lamp,
      dock: config.dock,
      dial: config.dial,
      bounds: win.getBounds(),
      size: winSize(),
      scale: scale(),
      usage: usageLib.snapshot(usageState, Date.now()),
      activity: activityLib.summary(activityState, Date.now()),
      work: statsLib.summary(statsState, Date.now()),
      // how many finished turns have not been looked at, as main has it
      unread: [...sessions.values()].filter((s) => s.state === 'ready' && s.unreadAt).length,
    }),
    // sessions that have ended and can be taken up again, by name, and what would be typed for each
    resumable: () => ended.map((e) => e.label),
    resumeCommands: () => ended.map((e) => terminalLib.resumeCommand(e.id, e.provider)),
    // the cloud sessions: the answers a service would give, a clock to move,
    // and the pages a click would have opened
    cloud: {
      answer(agent, body, status = 200, headers = {}) {
        smokeCloud.answers[agent] = body === null ? null : { body, status, headers };
      },
      pass(ms) {
        smokeCloud.skew += ms;
      },
      look: (reason) => Promise.all([...cloudWatches.values()].filter((watch) => watch.running()).map((watch) => watch.look(reason))),
      opened: () => smokeCloud.opened.slice(),
      books: (agent) => (cloudWatches.has(agent) ? cloudLib.serialize(cloudWatches.get(agent).state()) : null),
      set(agent, on) {
        config[`${agent}Cloud`] = on;
        followCloud();
      },
      // As if the widget had died and been started again, as far as an
      // agent's cloud sessions go: what is held of them is let go of, and
      // they are begun with again from the books as they are on the disk
      // (nothing is written first, as nothing would have been).
      async again(agent) {
        const watch = cloudWatches.get(agent);
        if (!watch) return;
        watch.stop();
        cloudWatches.delete(agent);
        for (const map of [sessions, removed]) {
          for (const [id, s] of [...map]) if (s.cloud && s.provider === agent) forget(id);
        }
        loadCloud();
        followCloud();
        await cloudWatches.get(agent).look('startup');
      },
    },
    // Codex, which the run brings in part way through: its folder, and what
    // the widget has made of it
    codex: {
      home: CODEX_DIR,
      // it has just been installed: seen at once, and set up as on a first start
      appear: () => {
        fs.mkdirSync(CODEX_DIR, { recursive: true });
        presence.clear();
        setUpAgents();
        followCodex();
        pushState();
      },
      // a look at its locks, and at what has been written since
      look: async () => {
        await codexWatch.sync();
        await codexWatch.poll();
      },
      hook: () => readJson(CODEX_HOOKS),
      trust: () => codexTrustNow(),
    },
    // the news of the limits that has been given, by its title
    limitsSaid: () => limitsSaid.slice(),
    // the usage figures in Claude Code's own status line, or not
    showUsage: (on) => {
      config.statusLineShow = on;
    },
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
    readActivity: () => activityReader.look(true),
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

  // (with the lock held, no other run has these folders)
  if (SMOKE) startAfresh();

  // (nor Ctrl+R, Ctrl+W and the rest: neverZoomed)
  Menu.setApplicationMenu(null);

  app.whenReady().then(() => {
    // (a scripted run is given an empty folder for Claude Code's files, which
    // stands for Claude Code being there)
    if (SMOKE) fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    moveIn();
    loadConfig();
    applyTheme();
    loadSessions();
    loadUsage();
    loadActivity();
    loadStats();
    loadCloud();
    startServer();
    createWindow();
    createTray();
    setInterval(pruneSessions, 60 * 1000);
    setInterval(setUpAgents, 60 * 1000); // (one may be installed while the widget runs)
    setInterval(syncSessions, LIVENESS_MS);
    syncSessions(); // pick up sessions already running, drop ones that died while we were away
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
    setTimeout(lookForUpdates, UPDATE_START_MS);
    setInterval(lookForUpdates, UPDATE_EVERY_MS);
    powerMonitor.on('lock-screen', () => lockScreen(true));
    powerMonitor.on('unlock-screen', () => lockScreen(false));
    // (asleep, its timers stand still: look again on waking)
    powerMonitor.on('resume', () => {
      syncSessions();
      if (codexStarted) codexWatch.sync();
      checkLimits();
      showTip(sessionLib.lamp(sessions.values()));
      refreshUsage('timer');
      lookAtCloud('wake');
    });

    // First-run setup: install each agent's hooks once; enable autostart on the
    // first packaged run (tracked separately so a prior dev run doesn't skip
    // it). All stay user-toggleable from the tray afterwards.
    setUpAgents();
    watchSessionsDir();
    if (agentOn('claude')) {
      // an update added hook events, or gave the widget another name: keep the install current
      if (hooksInstalled() && !hooksComplete()) installHooks(false);
      // the status line goes wherever the hooks are, unless it has been turned
      // off (and if taking it out failed last time, this is the next try)
      if (config.statusLine && hooksInstalled()) installStatusLine();
      else if (!config.statusLine && statusLineInstalled()) removeStatusLine();
    }
    // Until 3.3 a call heard from Codex's hook was written down as a time. It
    // is now written down as the hook it was heard from: the one that is
    // there, if it is as it should be.
    if (config.codexHeardAt) {
      if (!config.codexHeard && agentOn('codex') && codexHookInstalled() && codexHookComplete()) noteCodexHeard();
      delete config.codexHeardAt;
      saveConfig();
    }
    cleanUpAfterRename();
    if (app.isPackaged && !config.autostartDone && !SMOKE) {
      setAutostart(true);
      config.autostartDone = true;
      saveConfig();
    }
    if (SMOKE) {
      // (a run that cannot begin must not leave the app up with nobody to shut it)
      try {
        runSmoke();
      } catch (err) {
        console.error((err && err.stack) || err);
        app.exit(1);
      }
    }
  });

  app.on('before-quit', () => {
    quitting = true;
    // (a port that is still being tried for is not taken on the way out)
    stopTrying();
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    flushAll();
  });
  app.on('window-all-closed', () => app.quit());
}
