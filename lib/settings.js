// The widget's settings: what each is when its user has said nothing, what may
// be made of one that is read from the file, and what of a change asked for on
// the settings page. config.json can hold anything (edited by hand, written by
// another version), and the page's message is no more to be trusted.
//
// The same file holds more than settings (where the lamp is, what has been set
// up), which is left as it is here. main.js reads and writes it, and sees to
// what comes of a change.
const Pace = require('../renderer/pace.js'); // which limit the lamp's ring may be set to
const { addressOf } = require('./push');
const { number } = require('./saved');
const { shortcutOf } = require('./shortcut');

const DEFAULTS = {
  port: 47615,
  sizePct: 100, // widget scale, %
  pruneHours: 6, // drop sessions silent this long (terminal killed without SessionEnd)
  dimIdle: false, // fade the widget when green / no sessions
  dial: Pace.AUTO, // which limit the lamp's ring shows: the one that binds first, or one by name ("claude:weekly")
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
  claude: true, // follow Claude Code, where it is installed
  codex: true, // and Codex
  claudeCloud: true, // and the sessions of Claude Code's that run in the cloud (lib/cloud.js)
  codexCloud: false, // and Codex's: only at its user's word, since it takes Codex's sign-in (lib/cloud-codex.js)
};
const THEMES = ['system', 'light', 'dark'];

// The settings that are numbers, and how low and how high each may be.
const RANGES = {
  port: [1024, 65535],
  sizePct: [70, 150], // (below this the panel's text is too small to read)
  pruneHours: [1, 168],
  idleHours: [0, 168],
  notifyAfterSec: [0, 3600],
};
const SNOOZE_MAX_MS = 24 * 60 * 60 * 1000; // the longest notifications are held off for

// The settings that are on or off. Of those in the file, some are taken for
// what they usually are unless they say otherwise in so many words; the rest
// are kept as they are, and are on for anything that is not nothing.
const FLAGS = Object.keys(DEFAULTS).filter((key) => typeof DEFAULTS[key] === 'boolean');
const AS_WRITTEN = new Set(['dimIdle', 'clickThroughIdle', 'notify', 'notifyDone', 'notifySound']);

const within = (key, v, usual) => number(v, RANGES[key][0], RANGES[key][1], usual);

// What was read from the file, with everything in it that is a setting made fit
// to go by, and everything it does not say as it usually is.
function clean(saved, now = Date.now()) {
  const c = Object.assign({}, DEFAULTS, saved);
  for (const key of Object.keys(RANGES)) c[key] = within(key, c[key], DEFAULTS[key]);
  for (const key of FLAGS) if (!AS_WRITTEN.has(key)) c[key] = DEFAULTS[key] ? c[key] !== false : c[key] === true;
  c.snoozeUntil = Number.isFinite(c.snoozeUntil) ? Math.min(c.snoozeUntil, now + SNOOZE_MAX_MS) : 0;
  c.pushUrl = addressOf(c.pushUrl) ? c.pushUrl.trim() : '';
  c.theme = THEMES.includes(c.theme) ? c.theme : DEFAULTS.theme;
  c.shortcut = shortcutOf(c.shortcut, DEFAULTS.shortcut);
  // (agreements to a Codex hook that has changed since: lib/codex-trust.js)
  c.codexStale = Array.isArray(c.codexStale) ? c.codexStale.filter((h) => typeof h === 'string').slice(-20) : [];
  return c;
}

// The settings as they `was`, with what the page asks for. What it does not
// say, or what cannot be had, stays as it was.
function changed(was, next) {
  const c = Object.assign({}, was);
  for (const key of Object.keys(RANGES)) c[key] = within(key, next[key], was[key]);
  for (const key of FLAGS) c[key] = typeof next[key] === 'boolean' ? next[key] : Boolean(was[key]);
  if (THEMES.includes(next.theme)) c.theme = next.theme;
  if (Pace.isChoice(next.dial)) c.dial = next.dial;
  if (typeof next.pushUrl === 'string') {
    const url = next.pushUrl.trim();
    if (!url || addressOf(url)) c.pushUrl = url;
  }
  c.shortcut = shortcutOf(next.shortcut, was.shortcut);
  return c;
}

module.exports = { DEFAULTS, RANGES, SNOOZE_MAX_MS, within, clean, changed };
