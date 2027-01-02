const G = window.WidgetGeometry; // the widget's measurements, shared with main.js
const Pace = window.WidgetPace; // how a usage figure stands against an even pace
const Chart = window.WidgetChart; // the arithmetic of what the plates draw
const Page = window.WidgetPage; // what the page works out apart from drawing

const URGENT_MS = 5 * 60 * 1000; // red this long, the housing turns red too
// A background command says nothing until it ends. One that has been running
// this long (a dev server) is no longer worth a word on its session's row.
const BG_STALE_MS = 60 * 60 * 1000;
// The panel opens once the pointer has rested on the lamp this long, so it
// stays shut when the pointer merely crosses it, and shuts a moment after the
// pointer leaves, so a grazing exit doesn't flicker.
const OPEN_DELAY_MS = 90;
const CLOSE_DELAY_MS = 180;
// The plate waits a little before it first appears, then follows the pointer
// from one thing to the next at once, like a menu's submenus (unless the
// pointer is on its way to the plate: see onItsWay).
const PLATE_OPEN_MS = 160;
const PLATE_CLOSE_MS = 160;
const NOTE_MS = 4000;
// An answer is taken only from a button that has been in sight this long, so a
// click already on its way to something else does not allow anything; and for a
// moment after one, clicks go nowhere, since the rows have just moved up.
const ARM_MS = 600;
const SETTLE_MS = 450;
const FULL_PERCENT = 80; // a context this full is said on the session's row
const TOGGLE_GUARD_MS = 400; // see onToggle
const BLINK_MS = 700;

// How long it is since something happened in the page is counted by this, and
// not by the clock, which may be put back: a button would then wait for it to
// catch up. (Date.now is for the times main sends.)
const ticks = () => performance.now();

const $ = (id) => document.getElementById(id);
const root = $('root');
const panel = $('panel');
const usageEl = $('usage');
const usageNone = $('usage-none');
const listEl = $('list');
const listNone = $('list-none');
const thumbEl = $('thumb');
const footEl = $('foot');
const plate = $('plate');
const restEl = $('rest');
const wordEl = $('word');
const timerEl = $('timer');
const lampEl = $('lamp');

const LAMP_LABEL = {
  off: 'No sessions',
  ready: 'Ready',
  working: 'Working',
  failed: 'Stopped on an error',
  permission: 'Needs you',
};

// from main: { lamp, sessions, agents }: the sessions (lib/sessions.js: view),
// most urgent first, and which agents are followed ('claude', 'codex')
let data = { lamp: 'off', sessions: [], agents: [] };
// plan usage: { providers: [{ id, name, plan, bars: [{ key, label, percent, resetsAt, asOf }] }] }
let usage = { providers: [] };
// recent activity: { ready, windows: [{ key, tokens, sessions, ... }], providers: { <agent>: the same of its own } }
let activity = { ready: false, windows: [] };
let cfg = { scale: 1, dimIdle: false, clickThroughIdle: false, corner: 'br', dial: 'auto', home: '' };

// ------------------------------------------------------------------- wording

const MIN = 60 * 1000;

// minutes as two units at most, and the second only when it is something:
// "42m", "2h 5m", "2h", "5d 3h", "5d"
function twoUnits(m) {
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const [big, small] = h < 24 ? [`${h}h`, m % 60 ? `${m % 60}m` : ''] : [`${Math.floor(h / 24)}d`, h % 24 ? `${h % 24}h` : ''];
  return small ? `${big} ${small}` : big;
}

function fmtDur(ms) {
  const m = Math.floor(ms / MIN);
  return m < 1 ? '<1m' : twoUnits(m);
}

// the same, counting the first minute in seconds: where a wait that has just
// begun should be seen to be running
function fmtClock(ms) {
  return ms < MIN ? `${Math.max(0, Math.floor(ms / 1000))}s` : fmtDur(ms);
}

// "3h 20m" / "2d 4h" until an instant
function fmtUntil(t, now) {
  const m = Math.ceil((t - now) / MIN);
  return m > 0 ? twoUnits(m) : 'now';
}

// A time or a day as the computer writes one. Finding out how it does takes
// fifty times as long as writing by it, and an open panel with five limits on
// it asks some twenty times a second. So each way of writing is kept once it
// is found, for as long as the computer's language and time zone are what
// they were, which is looked at again once a minute.
const TIME = { hour: 'numeric', minute: '2-digit' }; // "14:20", "2:20 PM"
const WEEKDAY = { weekday: 'short' }; // "Thu"
const DAY = { day: 'numeric', month: 'short' }; // "12 Dec"
const DAY_AND_TIME = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }; // "Jan 14, 9:00 AM"
const writers = new Map(); // one of those -> what writes by it
let writersFor = { minute: -1, as: '' }; // when that was last looked at, and what it was

function written(t, how) {
  const minute = Math.floor(Date.now() / MIN);
  if (minute !== writersFor.minute) {
    const o = new Intl.DateTimeFormat([], TIME).resolvedOptions();
    const as = [o.locale, o.timeZone, o.hourCycle, o.calendar, o.numberingSystem].join();
    if (as !== writersFor.as) writers.clear();
    writersFor = { minute, as };
  }
  if (!writers.has(how)) writers.set(how, new Intl.DateTimeFormat([], how));
  return writers.get(how).format(t);
}

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

// "14:20" today and "Thu" on another day: when a figure was read, in the
// little room beside it
function fmtAsOf(t, now) {
  return written(t, sameDay(t, now) ? TIME : WEEKDAY);
}

// "14:20" today, "Thu 9:00" on another day, as the computer writes the time
function fmtAt(t, now) {
  const time = written(t, TIME);
  return sameDay(t, now) ? time : `${written(t, WEEKDAY)} ${time}`;
}

// 62M, 453M, 2B: three figures at most, and a decimal only below ten
function fmtTokens(n) {
  if (!(n >= 999.5)) return String(Math.max(0, Math.round(n || 0)));
  const [unit, size] = n >= 999.5e6 ? ['B', 1e9] : n >= 999.5e3 ? ['M', 1e6] : ['K', 1e3];
  const v = n / size;
  return `${v >= 9.95 ? Math.round(v) : Math.round(v * 10) / 10}${unit}`;
}

// A folder as it is said, the user's own written ~ (renderer/page.js)
const tildePath = (cwd) => Page.tildePath(cwd, cfg.home);

// a command is broken between its words, not in the middle of --a-flag
const unbroken = (text) => text.replace(/-/g, '-\u2060');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// as it is said in the middle of a sentence, and at the start of one
const lower = (text) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
const upper = (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
// "Bash: npm test", "Read", or nothing
const call = (tool, subject) => [tool, subject].filter(Boolean).join(': ');

// the background commands still keeping a ready session busy, if any
function activeBg(s) {
  return s.state === 'ready' && s.bg && Date.now() - (s.bgSince || 0) < BG_STALE_MS ? s.bg : null;
}

// What a session is about, for the middle of its row: the call it is on while
// it works, else the start of what it was last asked, which is what tells one
// session from the next; and what it is asking for, if it is. (How it stands,
// and since when, is at the row's end: stateSaid.)
function words(s) {
  if (s.wait) {
    const who = s.wait.agent ? ` (${s.wait.agent} subagent)` : '';
    if (s.wait.kind === 'plan') return { doing: `Plan to review${who}` };
    if (s.wait.kind === 'question') return { doing: `Question${who}`, ask: s.wait.subject };
    return { doing: `${s.wait.tool ? `Allow ${s.wait.tool}?` : 'Needs your permission'}${who}`, ask: s.wait.subject };
  }
  // one in the cloud has no call or prompt to show (renderer/page.js)
  if (s.cloud) return { doing: Page.cloudAbout(s) };
  // (in the middle of a turn, or asked for between two)
  if (s.compacting) return { doing: 'Compacting the conversation' };
  // (one line of it, and nothing when it is not known: the plate has the rest)
  const asked = String(s.asked || '').replace(/\s+/g, ' ').trim();
  if (s.state === 'working') {
    const n = s.agents.length;
    // stopped, or held up in the call that launched them
    // (its own, which are called subagents: an agent here is Claude or Codex)
    if (n && (s.stopped || s.tool === 'Agent' || s.tool === 'Task')) return { doing: `${plural(n, 'subagent')} at work` };
    // (with no call yet, it is still on what it was asked)
    return { doing: call(s.tool, s.subject) || asked, count: n ? plural(n, 'subagent') : '' };
  }
  // why it stopped ("Rate limit"): that it did is at the row's end
  if (s.failure) return { doing: upper(String(s.failure)) };
  const bg = activeBg(s);
  if (bg) return { doing: `Still running ${bg[0]}`, count: bg.length > 1 ? `+${bg.length - 1}` : '' };
  return { doing: asked };
}

// How a session stands and since when, for the end of its row: "Ready 4m",
// "Working 40s", "Finished 12m ago"; and of one that is asking, who it is that
// is waited for: "Needs you 1m". Seconds are counted only while something is
// happening; what is over is "just now" for its first minute.
function stateSaid(s, now) {
  const ms = Math.max(0, now - s.since);
  if (s.wait || s.state === 'permission') return `Needs you ${fmtClock(ms)}`;
  if (s.state === 'working') return `Working ${fmtClock(ms)}`;
  // (asked for between two turns, it is counted by itself: the session has been ready for longer)
  if (s.compacting) return `Working ${fmtClock(Math.max(0, now - s.compactingSince))}`;
  const word = s.failure ? 'Stopped' : s.unread ? 'Finished' : 'Ready';
  if (ms < MIN) return `${word} just now`;
  return word === 'Ready' ? `Ready ${fmtDur(ms)}` : `${word} ${fmtDur(ms)} ago`;
}

// "$1.24", "$0.03", "$12": what a session's agent says it has cost
function fmtUsd(v) {
  return `$${v >= 100 ? Math.round(v) : v.toFixed(2)}`;
}

// "12 Dec": a day, as the computer writes one
function fmtDay(t) {
  return written(t, DAY);
}

// The permission modes, by Claude Code's names for them (Codex's are put in
// the same: lib/codex-sessions.js), in words; null for the usual one
const MODES = { plan: 'Plan', acceptEdits: 'Accepts edits', auto: 'Auto', dontAsk: 'Refuses instead of asking', bypassPermissions: 'Allows everything' };

// Since when the lamp has been as it is: the oldest wait, the longest turn
// still running, or when anything last changed. null with no sessions.
function summary() {
  const of = (state) => data.sessions.filter((s) => s.state === state);
  const first = (list) => (list.length ? Math.min(...list.map((s) => s.since)) : null);
  const last = (list) => (list.length ? Math.max(...list.map((s) => s.since)) : null);
  if (data.lamp === 'permission') return { since: first(of('permission')) };
  if (data.lamp === 'failed') return { since: last(data.sessions.filter((s) => s.failure && s.unread)) };
  if (data.lamp === 'working') return { since: first(of('working')) };
  if (data.lamp === 'ready') return { since: last(data.sessions) };
  return { since: null };
}

// And as it is named beside the lamp: with whose it is first, when two agents
// are followed ("Claude week"). A model's name says whose it is by itself.
function limitSaid(lim) {
  return (data.agents || []).length > 1 && lim.key !== 'model' ? `${lim.agent} ${limitSpoken(lim)}` : limitSpoken(lim);
}

// the turns that have finished and not yet been looked at
const unreadNow = () => data.sessions.filter((s) => s.unread).length;

// The word beside the resting lamp, the first of these that there is: how long
// the user has been waited for; that a turn stopped on an error; that turns
// have finished and not yet been looked at; and, of the limit that is at red
// (the most pressing of them: reddestNow), when it will be full, or once it
// is, for how long it is used up. That need not be the limit the dial shows,
// which is the one that binds first, at red or not. (`about`: which of them it
// is, as page.js has it: restAbout.)
function restWord(about, now, held, lim) {
  if (about === 'asked') return `Needs you ${fmtClock(held)}`;
  if (about === 'stopped') return 'Stopped';
  if (about === 'finished') return unreadNow() > 1 ? `${unreadNow()} finished` : 'Finished';
  if (!about) return '';
  // (it begins the line)
  const name = upper(limitSaid(lim));
  if (about === 'wait') return `${name} used up for ${fmtUntil(lim.resetsAt, now)}`;
  if (lim.percent >= 100) return `${name} used up`;
  // (nearly full in a window's first moments, there is no saying when yet)
  return lim.pace && lim.pace.runsOutAt ? `${name} full in ${fmtUntil(lim.pace.runsOutAt, now)}` : `${name} at ${lim.percent}%`;
}

// ----------------------------------------------------------------------- DOM

// The panel is redrawn every second while it is open. Its parts are kept and
// edited in place rather than rebuilt, so nothing under the pointer or the
// keyboard is ever pulled away.
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function setText(e, text) {
  if (e.textContent !== text) e.textContent = text;
}

function setClass(e, cls) {
  if (e.className !== cls) e.className = cls;
}

const classes = (...list) => list.filter(Boolean).join(' ');

// Makes what is in `old` the same as `fresh`, nodes made anew to be in it, by
// changing only what differs: a word, an attribute, a node that is no longer of
// the same kind. What has not changed stays the node it was, and so does what
// holds it: a plate that is being scrolled is never taken out of the page, its
// scrollbar with it, for a figure on it that has changed.
function remake(old, fresh) {
  const was = [...old.childNodes];
  fresh.forEach((node, i) => {
    const at = was[i];
    if (!at) old.append(node);
    else if (at.isEqualNode(node)) return; // (as most of a plate is, from one second to the next)
    else if (at.nodeName !== node.nodeName) at.replaceWith(node);
    else if (at.nodeType !== Node.ELEMENT_NODE) at.data = node.data;
    else {
      for (const { name } of [...at.attributes]) if (!node.hasAttribute(name)) at.removeAttribute(name);
      for (const { name, value } of node.attributes) setAttr(at, name, value);
      remake(at, [...node.childNodes]);
    }
  });
  for (const left of was.slice(fresh.length)) left.remove();
}

// What is measured in the page's own type (how wide a name is) is measured
// again once the type has come: this counts up then.
let typeSet = 0;
document.fonts.ready.then(() => {
  typeSet++;
  render();
});

// --------------------------------------------------------------------- usage

// A bar for each limit, with a tick where an even pace would be.
const Meter = window.WidgetMeter;
const AGENTS = { claude: 'Claude', codex: 'Codex' };
const agentName = (id) => (Object.hasOwn(AGENTS, id) ? AGENTS[id] : AGENTS.claude);
const isSquare = (id) => id === 'codex';
const SVG = 'http://www.w3.org/2000/svg';
// As many of one agent's limits as the panel has room for. The plate beside
// them has them all.
const LIMITS_MAX = 4;

const limitsEl = $('limits');
const provs = new Map(); // agent -> its part of the usage, and the pieces of it

function makeProv(id) {
  const v = { id, el: el('div', 'prov'), name: el('span', 'pname'), plan: el('span', 'plan'), limits: [] };
  v.el.dataset.id = id;
  v.el.setAttribute('role', 'group');
  v.el.tabIndex = 0; // (its plate is for the keyboard too)
  const who = el('div', 'who');
  const agent = el('div', 'agent');
  const used = el('span', 'h-used', 'Used');
  const pace = el('span', 'h-pace', 'At this pace');
  const left = el('span', 'h-left', 'Resets in');
  for (const head of [used, pace, left]) head.setAttribute('aria-hidden', 'true');
  agent.append(v.name, v.plan);
  who.append(agent, used, pace, left);
  v.el.append(who);
  return v;
}

function makeLimit() {
  const g = { row: el('div', 'limit'), label: el('span', 'label'), of: el('span', 'of'), window: el('span', 'window'), track: el('span', 'track'), fill: el('span', 'fill'), tick: el('span', 'tick'), val: el('span', 'val'), pace: el('span', 'pace'), rest: el('span', 'rest') };
  g.row.setAttribute('role', 'meter');
  g.row.setAttribute('aria-valuemin', '0');
  g.row.setAttribute('aria-valuemax', '100');
  g.track.setAttribute('aria-hidden', 'true');
  g.track.append(g.fill, g.tick);
  g.label.append(g.of, g.window);
  g.row.append(g.label, g.track, g.val, g.pace, g.rest);
  return g;
}

// what a limit is called (pace.js, which the settings' list of them shares)
const { limitName, limitSpoken } = Pace;

// Each figure of one agent as it stands now, for the panel, the plate and the
// lamp's ring.
function readings(bars, now) {
  // which of them wait for another that is reached (pace.js: holders)
  const by = Pace.holders(bars, now);
  const names = Pace.limitNames(bars);
  return (bars || []).map((b, i) => {
    // (by its name, as it is said in the middle of a sentence: "week")
    const held = by[i] >= 0 ? lower(limitName(bars[by[i]])) : '';
    // a window that has reset since it was read starts again from nothing
    const rolled = Boolean(b.resetsAt && now >= b.resetsAt);
    const pace = rolled ? null : Pace.of(b, now);
    const percent = rolled ? 0 : b.percent;
    const spent = !rolled && Number.isFinite(b.usedUsd) && Number.isFinite(b.limitUsd) ? `${fmtUsd(b.usedUsd)} of ${fmtUsd(b.limitUsd)}` : '';
    return {
      key: b.key,
      label: b.label,
      name: names[i],
      // (a further limit's name may be followed by its window, which the
      // panel's column keeps in sight when the name is cut short)
      window: names[i] === limitName(b) ? '' : names[i].slice(limitName(b).length),
      title: b.title || limitName(b), // (in full, where there is room for it)
      percent,
      resetsAt: rolled ? null : b.resetsAt,
      asOf: b.asOf || 0,
      // (an agent at its limit stops replying, and its figures stop coming:
      // one that is full stays as it is, undimmed, until its window resets.
      // One that is full with no reset to wait for grows old like any other:
      // pace.js, stale)
      stale: Pace.stale(b, now),
      // its reset has passed since it was read, and nothing newer has come
      rolled,
      // (a spend limit says what has been spent, and of how much)
      spent,
      pace,
      // how much of its window has passed; null when there is no telling
      elapsed: pace ? pace.elapsed : null,
      // how long its window is, in ms; 0 when there is no telling
      span: Pace.span(b),
      // main says the line that it is used up was looked at, in this window
      looked: !rolled && Boolean(b.looked),
      // The limit that holds it, if one does: "week". It cannot run out or be
      // used until that one resets, so it wants no attention of its own, and
      // nothing is said of where it leads.
      held,
      // how much attention it wants: 'red', 'amber' or none (pace.js)
      tone: held ? '' : Pace.tone(percent, pace),
      // (a window with nothing used and no end is one that has yet to start)
      begun: Boolean(percent || spent || (!rolled && b.resetsAt)),
    };
  });
}

// Where a limit is heading, in the few words there is room for beside it,
// under the heading "At this pace": { text, cls, paced }, cls being its tone,
// and paced whether the words are of where this pace leads (they are not when
// there is nothing to say of that). It speaks in the unit of the column before
// it: what will have been used by the reset when the limit lasts ("Reaches
// 83%"); and how long until it is full when it does not (in the same units as
// the time to its reset, so the two can be told apart at a look).
function forecast(r, now) {
  const { pace } = r;
  if (r.held) return { text: `Waits for the ${r.held}`, cls: '' };
  if (r.rolled) return { text: 'Has reset', cls: '' };
  if (!r.begun) return { text: 'Not started', cls: '' };
  if (r.percent >= 100) return { text: 'Limit reached', cls: r.tone };
  // (a limit with no window has no pace: what has been spent of it, if it says)
  if (!pace) return { text: r.spent || '\u2013', cls: r.tone };
  if (!pace.settled) return { text: 'Too soon to say', cls: r.tone };
  if (pace.runsOutAt) return { text: `Full in ${fmtUntil(pace.runsOutAt, now)}`, cls: r.tone, paced: true };
  // (a point or two either side of an even pace leads nowhere that can be said)
  if (pace.state === 'even') return { text: 'Just lasts', cls: r.tone, paced: true };
  return { text: `Reaches ${Math.min(pace.projected, 99)}%`, cls: r.tone, paced: true };
}

// What the forecast is measured against, for the plate and for a screen
// reader: where an even pace would be by now; and when the limit runs out
// first, at what time, which the panel says only as how long. "" when there is
// no telling.
function forecastSaid(r, now) {
  const { pace } = r;
  if (!pace || r.held || r.percent >= 100) return '';
  const even = `Even pace is ${Math.round(pace.expected)}% now`;
  return pace.settled && pace.runsOutAt ? `${even}, full at ${fmtAt(pace.runsOutAt, now)}` : even;
}

// The limit the lamp's ring shows, with whose it is: the one chosen in the
// settings, while it has a figure; otherwise, of every agent's, the one that
// binds first (pace.js: chosen, tightest). null when no figure is known.
// (`all`, here and below: every agent's limits as limitsNow has them, from
// whoever has worked them out for this moment already. render has, and each
// redraw works them out once.)
function tightestNow(now, all = limitsNow(now)) {
  return Pace.chosen(all, cfg.dial) || Pace.tightest(all.filter((r) => r.begun));
}

// The limit to say aloud beside the resting lamp: of every agent's, the most
// pressing of those at red (pace.js: reddest), or null when none is. (Not a
// figure too old to trust: on the panel that one is drawn dim, and not in red.)
// The one whose line the panel has been opened on is that one until the panel
// has shut, and only then gives way to the line of another that is used up: see
// restTimed.
function reddestNow(now, all = limitsNow(now)) {
  const looked = (r) => Page.lookedAt(r, lookedAt.get(limitId(r))) && !(expanded && limitId(r) === openedOn);
  return Pace.reddest(all.filter((r) => r.begun && !r.stale), looked);
}

// every agent's limits in one list, each with whose it is (`figures`: the
// agents with theirs, as usageNow has them, when that is worked out already)
function limitsNow(now, figures = usageNow(now)) {
  return figures.flatMap((p) => p.list.map((r) => Object.assign({ agent: p.name, provider: p.id }, r)));
}

// The agents that have figures, each with them: [{ id, name, plan, list }].
function usageNow(now) {
  return (usage.providers || []).map((p) => ({ id: p.id, name: p.name || agentName(p.id), plan: p.plan || '', list: readings(p.bars, now) })).filter((p) => p.list.length);
}

// What would bring figures, when there are none: only a terminal session of
// Claude Code reports its usage (lib/usage.js), so the hint must not promise
// any from a reply in the Claude app. Codex writes its down with every reply.
function usageHint() {
  const on = data.agents || [];
  if (on.length > 1) return 'Usage appears with the next reply';
  if (on[0] === 'codex') return 'Usage appears when Codex next replies';
  return on.length ? 'Usage appears when Claude replies in a terminal' : '';
}

function renderUsage(now, all = usageNow(now)) {
  setText(usageNone, usageHint());
  usageNone.hidden = all.length > 0 || !usageNone.textContent;
  limitsEl.hidden = !all.length;
  usageEl.hidden = !all.length && usageNone.hidden;
  // If the first agent has gone, leave the next one in place so it keeps
  // the keyboard. Its heading now has the column heads. (When the one that
  // went had the keyboard itself, that is said to render, which gives it to
  // what is next to where the figures were.)
  let lost = false;
  for (const [id, v] of provs) {
    if (all.some((p) => p.id === id)) continue;
    if (expanded && v.el.contains(document.activeElement)) lost = true;
    v.el.remove();
    provs.delete(id);
  }
  all.forEach((p, i) => {
    let v = provs.get(p.id);
    if (!v) provs.set(p.id, (v = makeProv(p.id)));
    if (limitsEl.children[i] !== v.el) limitsEl.insertBefore(v.el, limitsEl.children[i] || null);
    const list = p.list.slice(0, LIMITS_MAX);
    setClass(v.el, classes('prov', hot && hot.usage === p.id && 'hot'));
    setText(v.name, p.name);
    // How old its figures are, once, after the plan, when any of them could
    // not be refreshed: "Max 5x, as of 2:14 PM", with a dot between the two.
    // (The oldest of those, which is how new they all are at the least.)
    const old = p.list.filter((r) => r.stale && r.asOf).map((r) => r.asOf);
    const plan = [p.plan, old.length && `as of ${fmtAsOf(Math.min(...old), now)}`].filter(Boolean).join(' \u00b7 ');
    setText(v.plan, plan);
    v.el.setAttribute('aria-label', `${p.name} usage${p.plan ? `, ${p.plan}` : ''}`);
    while (v.limits.length > list.length) v.limits.pop().row.remove();
    while (v.limits.length < list.length) {
      const limit = makeLimit();
      v.limits.push(limit);
      v.el.append(limit.row);
    }
    list.forEach((r, j) => {
      const g = v.limits[j];
      const w = forecast(r, now);
      setClass(g.row, classes('limit', r.stale && 'stale', !r.begun && 'inactive', r.held && 'held', r.percent >= 100 && !r.held && 'reached'));
      setText(g.of, r.name.slice(0, r.name.length - r.window.length));
      setText(g.window, r.window);
      setText(g.val, `${r.percent}%`);
      setText(g.pace, w.text);
      setClass(g.pace, classes('pace', w.cls));
      setText(g.rest, r.resetsAt ? fmtUntil(r.resetsAt, now) : '\u2013');

      const { fill, tick } = Meter.measure(r.percent, r.elapsed);
      setClass(g.fill, classes('fill', r.tone));
      // (the fill is the whole bar, cut off where what is used ends: style.css)
      const cut = `inset(0 ${Meter.WIDTH - fill}px 0 0)`;
      if (g.cut !== cut) g.fill.style.clipPath = g.cut = cut;
      g.tick.hidden = tick === null;
      if (tick !== null) g.tick.style.left = `${tick}px`;

      // In words: what is used, where that leads, what it is measured
      // against, and when it resets. "71%, at this pace reaches 83%, even
      // pace is 85% now, resets Fri 12:00 PM"
      const said = [`${r.percent}%`];
      if (w.paced) said.push(`at this pace ${lower(w.text)}`);
      else if (w.text !== '\u2013' && w.text !== r.spent) said.push(lower(w.text));
      said.push(lower(forecastSaid(r, now)), r.spent);
      if (r.stale && r.asOf) said.push(`as of ${fmtAt(r.asOf, now)}`);
      if (r.resetsAt) said.push(`resets ${fmtAt(r.resetsAt, now)}`);
      g.row.setAttribute('aria-label', `${p.name} ${r.title} usage`);
      g.row.setAttribute('aria-valuenow', String(r.percent));
      g.row.setAttribute('aria-valuetext', said.filter(Boolean).join(', '));
    });
  });
  return lost;
}

// ------------------------------------------------------------------ sessions

const rows = new Map(); // session id -> its row and the pieces of it
let order = [];

const deckEl = $('deck');

function setAttr(e, name, value) {
  if (e.getAttribute(name) !== value) e.setAttribute(name, value);
}

// A session is one row across the list: its mark, its name, what it is about,
// a count (which is the first to give way: style.css), and at the end how it
// stands and since when. Under the pointer or the keyboard that end reads
// "Hide" instead, which takes the session off the list. One that is asking has
// what it asks under all that, and the buttons that answer it; and no "Hide",
// which would be right over them (style.css; the Delete key still hides it).
function makeRow(id) {
  const r = { row: el('div', 'row'), dot: el('span', 'dot'), name: el('span', 'name'), mid: el('span', 'mid'), doing: el('span', 'doing'), count: el('span', 'count'), end: el('span', 'end'), time: el('span', 'time'), drop: el('span', 'drop', 'Hide'), ask: el('span', 'ask') };
  r.made = ticks(); // (its "Hide" has been in sight no longer than it has: see hotRow)
  r.row.dataset.id = id;
  r.row.tabIndex = 0;
  r.row.setAttribute('role', 'button');
  r.row.setAttribute('aria-keyshortcuts', 'Delete');
  r.drop.setAttribute('aria-hidden', 'true'); // (the Delete key does the same)
  r.acts = el('div', 'acts');
  r.yes = el('button', 'act yes', 'Allow');
  r.ever = el('button', 'act ever', 'Always allow');
  r.no = el('button', 'act no', 'Deny');
  r.acts.append(r.yes, r.ever, r.no);
  r.mid.append(r.doing, r.count);
  r.end.append(r.time, r.drop);
  r.row.append(r.dot, r.name, r.mid, r.end, r.ask, r.acts);
  r.row.addEventListener('click', (e) => {
    const now = ticks();
    if (now < quietUntil) return;
    if (e.target === r.yes || e.target === r.no || e.target === r.ever) {
      // `up` is the request the buttons were drawn for, and since when
      if (!r.up || now - r.up.since < ARM_MS) return;
      quietUntil = now + SETTLE_MS;
      window.telltale.answer(r.up.ask, e.target !== r.no, e.target === r.ever);
      return;
    }
    if (gone.has(id)) {
      gone.delete(id);
      window.telltale.restore(id);
    } else if (e.target === r.drop) {
      // (like the buttons, only once it has been in sight for a moment)
      if (hotRow.id === id && now - Math.max(hotRow.since, r.made) >= ARM_MS) window.telltale.remove(id);
    } else window.telltale.focusSession(id);
  });
  r.row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!gone.has(id)) window.telltale.sessionMenu(id);
  });
  return r;
}

let quietUntil = 0; // see SETTLE_MS

// The panel opens out of the lamp, and until it has, its buttons are still
// partly covered: one is in sight from when the panel is fully open, and no
// sooner. This is the earliest that a button drawn or moved now counts as in
// sight from (see ARM_MS). (Where nothing may move, the panel is open at once.)
let openAt = 0; // when the panel last was, or will be, fully open
const armFrom = () => Math.max(ticks(), openAt);

// Which session is under the pointer or the keyboard, and since when. Its
// "Hide" takes a click only once that is ARM_MS: on its way out of the lamp's
// corner the pointer crosses the ends of the rows, and a click meant for
// something else must not hide one. (Seen on the rows themselves, where every
// way of coming to be on one ends up. A row that went and was made again under
// a pointer that had not moved is hot before it is in the list, which is not
// seen here: so its "Hide" counts from when the row was made, if that is
// later.)
let hotRow = { id: null, since: 0 };
new MutationObserver(() => {
  const row = listEl.querySelector('.row.hot');
  const id = row ? row.dataset.id : null;
  if (id !== hotRow.id) hotRow = { id, since: ticks() };
}).observe(listEl, { attributes: true, attributeFilter: ['class'], subtree: true });

// Sessions taken off while the panel is open: id -> its name. Each leaves its
// row behind, saying so, until the panel shuts.
const gone = new Map();
window.telltale.onRemoved(({ id, label }) => {
  if (expanded) gone.set(id, label);
});

// Something to say on a session's row for a few seconds.
const notes = new Map(); // session id -> { text, until }
window.telltale.onNote(({ id, text }) => {
  notes.set(id, { text, until: ticks() + NOTE_MS });
  render();
});

// The list at the lamp's end, where the most urgent is: where it opens, and
// where it goes back to when the panel shuts. (From a bottom corner the rows
// run upwards, and their scrolling is counted from that end: in every corner
// the lamp's end is where nothing has been scrolled.)
function toLampEnd() {
  listEl.scrollTop = 0;
}

// The names stand in one column, as wide as the widest of them, so that what
// each session is about starts at one place. A name is measured once, in the
// type it is set in (heavy when it is unread or asking: style.css), with no
// layout, and remembered.
const nameWidths = new Map(); // weight and name -> px
let nameType = -1; // (see typeSet)
let pen = null;

function nameWidth(name, heavy) {
  if (nameType !== typeSet || nameWidths.size > 400) nameWidths.clear();
  nameType = typeSet;
  const key = `${heavy ? 650 : 400} ${name}`;
  if (!nameWidths.has(key)) {
    pen = pen || document.createElement('canvas').getContext('2d');
    pen.font = `${heavy ? 650 : 400} 13px ${getComputedStyle(listEl).fontFamily}`;
    nameWidths.set(key, Math.ceil(pen.measureText(name).width));
  }
  return nameWidths.get(key);
}

function renderList(now) {
  const byId = new Map(Page.rowOrder(sessionsShown(), seenHere).map((s) => [s.id, s]));
  for (const [id, label] of gone) {
    if (byId.has(id)) gone.delete(id); // put to use again
    else byId.set(id, { id, label, gone: true });
  }
  for (const [id, note] of notes) if (ticks() >= note.until) notes.delete(id);
  // Most urgent first, but not while the pointer or the keyboard is on the
  // list: a session must not change places as it is about to be clicked. A new
  // one goes to the far end till then.
  // (one moved in the list would also drop the keyboard it has)
  // (And the pointer is asked for where it is, not only for what it is taken
  // to be on: on its way to a plate it crosses rows while the plate's own
  // subject is still the one that is lit, and a click may land on one.)
  const over = Boolean(expanded && pointer && G.hit([listEl.getBoundingClientRect()].map((b) => ({ x: b.x, y: b.y, w: b.width, h: b.height })), pointer.x, pointer.y, 0));
  if ((hot && hot.id) || over || gone.size || listEl.contains(document.activeElement)) order = order.filter((id) => byId.has(id)).concat([...byId.keys()].filter((id) => !order.includes(id)));
  else order = [...byId.keys()];

  // The rows of sessions that have gone are taken out first, so that those
  // that stay are already in their places and none has to be moved: a row that
  // is moved drops the keyboard it has. And when the row that went had the
  // keyboard itself, its neighbour has it from now: the next one out from the
  // lamp, else the one before; with no session left, the lamp.
  let heir = null;
  for (const [id, r] of rows) {
    if (byId.has(id)) continue;
    if (expanded && r.row.contains(document.activeElement)) {
      const stays = (e) => e && byId.has(e.dataset.id);
      let next = r.row.nextElementSibling;
      while (next && !stays(next)) next = next.nextElementSibling;
      let before = r.row.previousElementSibling;
      while (before && !stays(before)) before = before.previousElementSibling;
      heir = next || before || footEl;
    }
    r.row.remove();
    rows.delete(id);
  }

  let wide = 0; // the widest name
  order.forEach((id, i) => {
    const s = byId.get(id);
    let r = rows.get(id);
    if (!r) rows.set(id, (r = makeRow(id)));
    wide = Math.max(wide, nameWidth(String(s.label), !s.gone && Boolean(s.unread || s.wait || s.state === 'permission')));
    if (s.gone) {
      setClass(r.row, classes('row', 'gone', isHot(id) && 'hot'));
      setClass(r.dot, 'dot');
      setText(r.name, s.label);
      setText(r.time, '');
      setText(r.doing, 'Hidden until used again. Click to undo');
      setText(r.count, '');
      setAttr(r.row, 'aria-label', `${s.label}, hidden until used again. Click to undo`);
      r.row.removeAttribute('aria-description');
      // (hidden by the Delete key from one of its buttons, which go with it:
      // the keyboard stays on the session, whose row is what takes it back)
      if (r.acts.contains(document.activeElement) && document.activeElement.matches(':focus-visible')) r.row.focus({ preventScroll: true });
      r.ask.hidden = r.acts.hidden = true;
      r.up = null;
      if (listEl.children[i] !== r.row) listEl.insertBefore(r.row, listEl.children[i] || null);
      return;
    }
    const w = words(s);
    if (notes.has(id)) Object.assign(w, { doing: notes.get(id).text, count: '' });
    const ask = w.ask ? unbroken(w.ask) : '';
    const state = s.wait ? 'permission' : s.failure && s.unread ? 'failed' : s.state;
    // one that is waiting on the user has what it asks under it
    setClass(r.row, classes('row', `is-${state}`, s.wait && 'asks', s.unread && 'unread', isHot(id) && 'hot'));
    setAttr(r.row, 'aria-description', 'Delete hides it from the list');
    setClass(r.dot, classes('dot', isSquare(s.provider) && 'sq', s.cloud && 'cloud'));
    // (whose it is and where, which is the mark's shape and whether it is hollow, in words:
    // with one agent followed there is nothing to tell apart by shape)
    const whose = Page.whoseSpoken(agentName(s.provider), s, (data.agents || []).length > 1);
    if (whose) {
      r.dot.setAttribute('role', 'img');
      r.dot.setAttribute('aria-label', whose);
    } else {
      r.dot.removeAttribute('role');
      r.dot.removeAttribute('aria-label');
    }
    setText(r.name, s.label);
    setText(r.time, stateSaid(s, now));
    setText(r.doing, w.doing);
    // a context nearly full is worth a word before it is compacted
    setText(r.count, w.count || (s.context && s.context.percent >= FULL_PERCENT ? `Context ${s.context.percent}%` : ''));
    // In words, all of it, always: under the pointer or the keyboard the end of
    // the row gives way to "Hide", and what it said must not go with it.
    const stands = r.time.textContent;
    setAttr(r.row, 'aria-label', [s.label, Page.cloudSpoken(s, r.doing.textContent), `${stands.charAt(0).toLowerCase()}${stands.slice(1)}`, r.doing.textContent, w.ask, r.count.textContent].filter(Boolean).join(', '));
    r.ask.hidden = !ask;
    setText(r.ask, ask);
    // it can be answered here, if all of it can be read here
    const open = s.wait && s.wait.ask && !s.wait.more ? s.wait.ask : null;
    if (!open || !expanded) r.up = null;
    else if (!r.up || r.up.ask !== open) r.up = { ask: open, since: armFrom() };
    // (answered from the keyboard, the keyboard stays on the session)
    // (only from the keyboard: after a click the pointer has it, and it moves on)
    if (!open && r.acts.contains(document.activeElement) && document.activeElement.matches(':focus-visible')) r.row.focus({ preventScroll: true });
    r.acts.hidden = !open;
    // the yes that holds from now on, when its agent has a rule to offer for it
    r.ever.hidden = !(open && s.wait.always);
    if (open && s.wait.always) r.ever.setAttribute('aria-description', String(s.wait.always.text || s.wait.always));
    else r.ever.removeAttribute('aria-description');
    if (listEl.children[i] !== r.row) listEl.insertBefore(r.row, listEl.children[i] || null);
  });
  const name = `${Math.min(G.NAME_MOST, wide)}px`;
  if (listEl.style.getPropertyValue('--name-w') !== name) listEl.style.setProperty('--name-w', name);
  listEl.hidden = !order.length;
  listNone.hidden = order.length > 0;
  fitList();
  if (heir) {
    heir.focus({ preventScroll: true });
    if (listEl.contains(heir)) revealRow(heir);
  }
  // A button that has moved since it was last drawn (a session before it has
  // gone, or changed its size) is one the pointer did not go to: it has to be
  // in sight, where it now is, for a moment before it takes an answer.
  for (const r of rows.values()) {
    if (!r.up) continue;
    const box = r.yes.getBoundingClientRect();
    const at = `${Math.round(box.left)},${Math.round(box.top)}`;
    if (r.up.at !== undefined && r.up.at !== at) r.up.since = armFrom();
    r.up.at = at;
  }
  // shut, it goes back to the lamp's end, so it always opens on the most urgent
  if (!expanded) toLampEnd();
  drawThumb();
}

// As many whole rows of sessions as the panel has room for; the rest are
// scrolled to. The rows are counted from the lamp's end.
function fitList() {
  if (listEl.hidden) return;
  // (what the panel has left for them: all but the usage, and what the deck
  // has around the list, which is its rule and the margins of #sessions)
  const room = G.PANEL_H - (usageEl.hidden ? 0 : usageEl.offsetHeight) - (deckEl.offsetHeight - listEl.offsetHeight);
  const up = cfg.corner[0] === 'b';
  // (measured as the list stands, never by letting it out to its full height
  // first: that would put it back at its start, wherever it had been scrolled to)
  const box = listEl.clientHeight;
  let all = 0;
  let fits = 0;
  for (const row of listEl.children) {
    // how far this one's far edge is from the lamp's end of the list
    const far = up ? box - row.offsetTop : row.offsetTop + row.offsetHeight;
    if (far > all) all = far;
    if (far <= room && far > fits) fits = far;
  }
  const most = all <= room ? '' : `${Math.max(G.CELL, fits)}px`;
  if (listEl.style.maxHeight !== most) listEl.style.maxHeight = most;
  // (in a top corner the far end is the bottom, and may want a little space
  // after it to be a place the list can rest: page.js, endSpace. In a bottom
  // corner it is the top of the list, where a row begins as it is.)
  const space = most && !up ? `${Page.endSpace(laidRows(), Math.max(G.CELL, fits))}px` : '';
  if (listEl.style.paddingBottom !== space) listEl.style.paddingBottom = space;
}

const laidRows = () => [...listEl.children].map((row) => ({ top: row.offsetTop, height: row.offsetHeight }));

// A row that has the keyboard is brought into sight, whole.
function revealRow(row) {
  const to = Page.reveal(laidRows(), [...listEl.children].indexOf(row), listEl.scrollTop, listEl.clientHeight);
  if (to !== null) listEl.scrollTop = to;
}

// Where in the list the panel is, when there is more of it than shows. Drawn
// over the edge of the sessions rather than beside them, so they keep their
// width.
function drawThumb() {
  const { scrollHeight: all, clientHeight: part, scrollTop } = listEl;
  thumbEl.hidden = listEl.hidden || all <= part + 1;
  if (thumbEl.hidden) return;
  // (a list that runs upwards counts its scrolling down from nothing)
  const past = cfg.corner[0] === 'b' ? all - part + scrollTop : scrollTop;
  thumbEl.style.top = `${listEl.offsetTop + 2 + (past / all) * (part - 4)}px`;
  thumbEl.style.height = `${(part / all) * (part - 4)}px`;
}

// A turn that finishes while the panel is open is marked until its row has
// been in view for a moment, which is said as soon as it is so
// (renderer/page.js: look). One scrolled out of sight before then has not been
// seen, however long the panel was open.
//
// The turns that had finished before it was opened are seen by its opening,
// when it was opened on the word that says so (lookAtFinished, below).
const inView = new Map(); // session id -> since when, which turn, and whether it has been said
const seenHere = new Map(); // said since the panel opened: id -> how it stood (page.js: rowOrder, asOpened)

// The sessions as the panel shows them: as main has them, but for the turns
// its opening counted as seen, which stay as they stood until it shuts.
const sessionsShown = () => Page.asOpened(data.sessions, seenHere);

function watchSeen() {
  const box = listEl.getBoundingClientRect();
  // (one that has left the list, hidden say, is not in view: should it come
  // back, it is seen from then, and not from before it went)
  for (const id of inView.keys()) if (!data.sessions.some((s) => s.id === id)) inView.delete(id);
  const shown = new Map(); // (each with the turn its row shows: page.js, look)
  for (const s of data.sessions) {
    const r = rows.get(s.id);
    const at = expanded && s.unread && r ? r.row.getBoundingClientRect() : null;
    if (at && at.height > 0 && at.top >= box.top - 2 && at.bottom <= box.bottom + 2) shown.set(s.id, s.unreadAt);
  }
  sayseen(Page.look(inView, shown, ticks()));
}

// `turns`: [{ id, at }], each session and which turn of it was seen.
// (`opened`: it is the opening of the panel that saw them. One said already is
// kept as it was first said. And only the turn the session still shows is
// kept as seen here: main takes no other.)
function sayseen(turns, opened = false) {
  if (!turns.length) return;
  for (const s of data.sessions) {
    const said = seenHere.get(s.id);
    if (turns.some((t) => t.id === s.id && t.at === s.unreadAt) && !(said && said.since === s.since)) seenHere.set(s.id, { rank: s.rank, since: s.since, opened });
  }
  window.telltale.seen(turns, opened);
}

// "Finished" beside the resting lamp is said until it has been looked at:
// until the panel has been opened on it, by the pointer, the tray icon or the
// shortcut. Every turn it counted is seen then (page.js: seenOnOpening), its
// row in view or not, and the panel open for however short a time: when the
// housing is back, the word is not.
//
// Main is told as the panel opens and not as it shuts. It has then answered
// long before the housing is drawn again, so the word cannot show there for
// a moment and go; and a panel that never shuts in the ordinary way (the page
// loaded afresh, the widget quit) has still said it. The rows, which main's
// answer would change under the user's eyes, are held as they stood for as
// long as the panel is open (sessionsShown), and so is the word, in a housing
// that is still fading as the panel opens.
let restSeen = []; // the turns the word beside the resting lamp counts, when that is what it is about
let wordHeld = null; // that word, while the panel that was opened on it is open

// (`unasked`: the panel has opened of itself, to say that a session could not
// be gone to (main.js: sayOnRow). Nobody opened it on the word, and the turns
// it counts are seen as any others are, by their rows being in view.)
function lookAtFinished(unasked) {
  wordHeld = null;
  if (unasked || !restSeen.length) return;
  wordHeld = wordEl.textContent;
  sayseen(restSeen, true);
}
listEl.addEventListener('scroll', () => {
  watchSeen();
  drawThumb();
  // another session is under the pointer now, and the buttons have moved with theirs
  for (const r of rows.values()) if (r.up) Object.assign(r.up, { since: armFrom(), at: undefined });
  if (pointer) pointAt(pointer.x, pointer.y, true);
  if (shown) renderPlate(Date.now());
});

// The panel is shutting: nothing is in view any more, and what had been long
// enough is said. Nothing is held as it stood from here on.
function reportSeen() {
  sayseen(Page.look(inView, new Map(), ticks()));
  seenHere.clear();
  wordHeld = null;
}

// ----------------------------------------------------------------- the plate

// What the pointer (or the keyboard) is on: { id } for a session, { usage } for
// an agent's usage figures (which agent's), { foot: true } for the state at the
// lamp's end, or null.
let hot = null;
let shown = null; // what the plate is showing, the same way
let plateTimer = null;

const isHot = (id) => Boolean(hot && hot.id === id);
const same = (a, b) => (a && b ? a.id === b.id && a.usage === b.usage && a.foot === b.foot : a === b);

function setHot(next) {
  if (same(hot, next)) return;
  hot = next;
  for (const [id, r] of rows) r.row.classList.toggle('hot', isHot(id));
  for (const [id, v] of provs) v.el.classList.toggle('hot', Boolean(hot && hot.usage === id));
  footEl.classList.toggle('hot', Boolean(hot && hot.foot));
  clearTimeout(plateTimer);
  if (hot && shown) show(hot);
  else plateTimer = setTimeout(() => show(hot), hot ? PLATE_OPEN_MS : PLATE_CLOSE_MS);
}

function show(what) {
  clearTimeout(plateTimer);
  const was = shown;
  shown = what && expanded ? what : null;
  // (what the last one was scrolled to, and the day read on it, say nothing of this one)
  const other = !same(was, shown);
  if (other) dayRead = null;
  renderPlate(Date.now());
  if (other && plate.firstElementChild) plate.firstElementChild.scrollTop = 0;
}

// Where the plate goes: beside the panel, its top level with the top of what it
// describes, as far as the window has room (geometry.js: plateY). A session
// partly scrolled out of the list is level with the edge it went out at.
function placePlate() {
  const about = shown.id ? rows.get(shown.id).row : shown.usage ? provs.get(shown.usage).el : footEl;
  let at = about.getBoundingClientRect().top;
  if (shown.id) {
    const list = listEl.getBoundingClientRect();
    at = Math.max(list.top, Math.min(list.bottom, at));
  }
  const y = `${G.plateY(at / cfg.scale, plate.offsetHeight, cfg.corner[0] === 'b')}px`;
  if (root.style.getPropertyValue('--plate-y') !== y) root.style.setProperty('--plate-y', y);
}

function item(top, right, sub, cls) {
  const e = el('div', classes('item', cls));
  const t = el('div', 'top');
  t.append(el('span', '', top));
  if (right) t.append(el('span', '', right));
  e.append(t);
  for (const line of [].concat(sub || [])) e.append(el('div', 'sub', line));
  return e;
}

// The plate is one column, in parts, each a matter of its own. (One with
// nothing in it is no part.)
function part(...children) {
  const list = children.filter(Boolean);
  if (!list.length) return null;
  const p = el('div', 'part');
  p.append(...list);
  return p;
}

// a line that says what the lines under it are, with a figure at its far end
function head(text, right, cls) {
  const e = el('div', classes('head', cls));
  e.append(el('span', '', text));
  if (right) e.append(el('span', '', right));
  return e;
}

// a table of these rows, each a list of cells: text, or an element to go in one
function table(cls, list) {
  const t = el('table', cls);
  const body = el('tbody');
  for (const [name, ...cells] of list) {
    const tr = el('tr');
    tr.append(el('th', '', name));
    for (const cell of cells) {
      const td = el('td');
      td.append(cell);
      tr.append(td);
    }
    body.append(tr);
  }
  t.append(body);
  return t;
}

// a share of something as a bar: `full` px long would be all of it
function gauge(some, all, full) {
  const bar = el('div', 'gauge');
  const fill = el('i');
  fill.style.width = `${Chart.length(some, all, full)}px`;
  bar.append(fill);
  bar.setAttribute('aria-hidden', 'true'); // (its figure is beside it)
  return bar;
}

// What the week's tokens went to, one to a row ([{ name, tokens }]): each with
// its share of them all, as a bar and as a figure.
const SHARE_W = 60;
function shares(list, all) {
  return table('shares', list.map((x) => [x.name, gauge(x.tokens, all, SHARE_W), fmtTokens(x.tokens), Chart.share(x.tokens, all)]));
}

// A session's folder, in two lines at most. It is broken between folders and
// not in the middle of a name, where it can be.
const FOLDER_MOST = 76;
function folderLine(cwd) {
  const path = tildePath(cwd);
  return path === '~' ? 'Your home folder' : Chart.fold(path, FOLDER_MOST).replace(/[\\/](?=[^\\/])/g, '$&\u200b');
}

// Over a session: whose it is and where; what it is asking, or was asked and
// said; what it and its subagents are doing; and the session in figures.
const CONTEXT_W = G.PLATE_W - 2 * G.EDGE; // as wide as the plate's text
function sessionPlate(s, now) {
  const c = s.context;
  const list = [
    part(
      // (its name and its branch are what tell it from the next: both are
      // read to their end, on a second line when one is not enough)
      head(s.label, stateSaid(s, now), 'strong wraps'),
      el('div', 'note one', [Page.whoseSaid(agentName(s.provider), s), c && c.model].filter(Boolean).join(' \u00b7 ')),
      s.cwd && el('div', 'note two', folderLine(s.cwd)),
      s.branch && el('div', 'note two', `Branch ${s.branch}`),
      // one in the cloud works on a repository and a branch there, and in no folder here
      s.cloud && s.cloud.repo && el('div', 'note two', s.cloud.repo.replace(/\//g, '/\u200b')),
      s.cloud && s.cloud.branch && el('div', 'note two', `Branch ${s.cloud.branch}`)
    ),
  ];
  if (s.wait) {
    // What the yes that holds from now on would add: first, and all of it, so
    // that it is in sight, to its last word, whenever its button is.
    if (s.wait.always && !s.wait.more) list.push(part(head('Always allow would add this rule'), el('div', 'whole', unbroken(s.wait.always))));
    // what it is asking for: which tool and whose, when its row had no room
    // for all of that, and then all of it
    const full = s.wait.full || s.wait.subject;
    list.push(
      part(
        head(words(s).doing),
        // (there are no buttons for one in the cloud: where to answer it comes first)
        s.cloud && el('div', 'note', Page.cloudOpens(s)),
        // (why a request has no buttons comes first: the rest may run to pages)
        s.wait.more && el('div', 'note', 'Too long to show in full. Answer it in its own window.'),
        !s.cloud && !s.wait.ask && !s.wait.more && s.wait.kind === 'permission' && s.provider === 'codex' && el('div', 'note', 'Codex is asking in its own window.'),
        full && el('div', 'whole', unbroken(full))
      )
    );
  }
  // what it was asked, and how it answered: what tells one session from the
  // next (and one that is asking was asked something too)
  if (s.asked) list.push(part(head('You asked'), el('div', 'full', s.asked)));
  // (one in the cloud that stopped may still have said what it came to)
  if (!s.wait && s.said && s.state === 'ready' && (!s.failure || s.cloud)) list.push(part(head(`${agentName(s.provider)} said`, s.turnMs >= MIN ? `after ${fmtDur(s.turnMs)}` : ''), el('div', 'full', s.said)));
  // Why it stopped, as a sentence. (That it did, and when, is at the top.)
  // (in the cloud no reason is given, only that it stopped, which the top has)
  if (!s.wait && s.failure && !(s.cloud && s.failure === 'stopped')) list.push(part(el('div', 'full', `${upper(String(s.failure))}${/[.!?]$/.test(s.failure) ? '' : '.'}`)));
  // the call it is on, in full, and how long that has taken (one that has ended is not running)
  if (!s.wait && s.state === 'working' && !s.compacting && s.tool && s.toolSince && !(s.stopped && s.agents.length)) {
    list.push(part(head('Running now', fmtDur(now - s.toolSince)), el('div', 'whole', unbroken(call(s.tool, s.full || s.subject)))));
  }
  if (s.agents.length) {
    const most = 5;
    const agents = s.agents.slice(0, most).map((a) => {
      const what = a.waiting ? 'Needs you' : call(a.tool, a.subject) || 'Thinking';
      return item(a.what || a.type, fmtDur(now - a.since), a.what && !a.waiting ? `${a.type} \u00b7 ${what}` : what, a.waiting ? 'waiting' : '');
    });
    if (s.agents.length > most) agents.push(el('div', 'item note', `and ${s.agents.length - most} more`));
    list.push(part(head(plural(s.agents.length, 'subagent')), ...agents));
  }
  if (s.bg) list.push(part(head('In the background'), ...s.bg.slice(0, 4).map((b) => el('div', 'full', unbroken(b)))));
  // the session in figures: what there are any of
  if (c && Number.isFinite(c.percent)) list.push(part(head('Context', `${c.percent}% used`), gauge(c.percent, 100, CONTEXT_W)));
  else if (c && c.tokens) list.push(part(head('Context', `${fmtTokens(c.tokens)} tokens`)));
  const about = [];
  if (s.mode && Object.hasOwn(MODES, s.mode)) about.push(['Mode', MODES[s.mode]]);
  if (s.tokens) about.push(['Tokens', fmtTokens(s.tokens)]);
  if (Number.isFinite(s.cost) && s.cost > 0) about.push(['Cost', fmtUsd(s.cost)]);
  if (s.added || s.removed) about.push(['Lines', `+${s.added || 0} \u2212${s.removed || 0}`]);
  if (about.length) list.push(part(table('about', about)));
  if (s.cloud && !s.wait) list.push(part(el('div', 'note', Page.cloudOpens(s))));
  return list;
}

const SPANS = { '24h': '24 hours', '7d': '7 days', '30d': '30 days' };

// The tokens of each of the last days as a row of bars, today's at the far end.
// They are drawn to the tallest of them, which is named; with the pointer on
// one, that day is read in its place. (Which day is read is kept here and not
// in the bars, which are drawn anew whenever a figure on the plate changes.)
const BARS_H = 40;
let dayRead = null; // the start of that day, or null

function dayChart(days) {
  const chart = Chart.days(days, BARS_H);
  if (!chart) return null;
  const today = days[days.length - 1].at;
  const { peak, bars } = chart;
  const read = bars.find((d) => d.at === dayRead);
  const weekday = (t) => written(t, WEEKDAY);
  // (a weekday says which day it was for a week, and no longer)
  const when = peak.at === today ? 'today' : bars.slice(-7).some((d) => d.at === peak.at) ? weekday(peak.at) : fmtDay(peak.at);
  const said = read ? `${read.at === today ? 'Today' : `${weekday(read.at)} ${fmtDay(read.at)}`} \u00b7 ${fmtTokens(read.tokens)}` : `Peak ${fmtTokens(peak.tokens)}, ${when}`;
  const row = el('div', 'bars');
  row.setAttribute('role', 'img');
  // (in words, every day of it: the bars say no more than that)
  const each = bars.map((d) => `${d.at === today ? 'today' : `${weekday(d.at)} ${fmtDay(d.at)}`} ${fmtTokens(d.tokens)}`);
  row.setAttribute('aria-label', `Tokens used on each of the last ${bars.length} days: ${each.join(', ')}`);
  for (const d of bars) {
    // (the day being read is the one in the first ink; today, while none is)
    const bar = el('span', d === (read || bars[bars.length - 1]) ? 'now' : '');
    bar.dataset.at = d.at;
    bar.style.height = `${d.h}px`;
    row.append(bar);
  }
  const axis = el('div', 'axis');
  axis.append(el('span', '', fmtDay(bars[0].at)), el('span', '', 'Today'));
  return part(head('Tokens per day', said, read && 'read'), row, axis);
}

// The day the pointer is on in the chart (its bars, and how far across the
// window), or none: from pointAt.
function readDay(chart, x) {
  let day = null;
  if (chart) {
    const bars = [...chart.children];
    const middles = bars.map((b) => {
      const r = b.getBoundingClientRect();
      return r.left + r.width / 2;
    });
    day = Number(bars[Chart.nearest(x, middles)].dataset.at);
  }
  if (day === dayRead) return;
  dayRead = day;
  if (shown) renderPlate(Date.now());
}

// When a limit resets: the time, with the weekday when that is not today; and
// past a week off, when a weekday would no longer say which, with the date
// ("Jan 14, 9:00 AM", as the computer writes them).
const fmtReset = (t, now) => (t - now > 7 * 24 * 60 * MIN ? written(t, DAY_AND_TIME) : fmtAt(t, now));

// Over an agent's figures: of each limit what the panel does not say, what its
// sessions have used, and the last days one by one.
function usagePlate(now, id, figures = usageNow(now)) {
  const p = figures.find((x) => x.id === id);
  if (!p) return [];
  // its own tokens and sessions; with one agent followed, those are all there are
  const mine = (activity.ready && activity.providers && activity.providers[id]) || ((data.agents || []).length > 1 ? {} : activity);
  // How old the figures are, once, at the top; and again by one that is stale,
  // when it is older than that.
  const newest = Math.max(...p.list.map((r) => r.asOf));
  const age = (t) => `s of ${fmtAt(t, now)}`;
  const limits = p.list.map((r) => {
    const ends = r.rolled ? 'Has reset' : !r.begun ? 'Not started' : r.resetsAt ? `Resets ${fmtReset(r.resetsAt, now)}` : '';
    return item(r.name, ends, [r.held ? forecast(r, now).text : forecastSaid(r, now), r.spent, r.stale && age(r.asOf) !== age(newest) && `A${age(r.asOf)}`].filter(Boolean), 'limit-said');
  });
  const spans = Object.entries(SPANS).map(([key, name]) => {
    const w = activity.ready ? (mine.windows || []).find((x) => x.key === key) : null;
    return [name, w ? fmtTokens(w.tokens) : '\u2013', w ? String(w.sessions) : '\u2013'];
  });
  const used = table('spans', spans);
  const names = el('tr');
  names.append(...['Last', 'Tokens', 'Sessions'].map((t) => el('th', '', t)));
  used.createTHead().append(names);
  // which models the week's tokens went to, when it was more than one
  const models = (activity.ready && mine.models) || [];
  const all = models.reduce((sum, m) => sum + m.tokens, 0);
  return [
    part(head(p.name, [p.plan, newest && `as of ${fmtAt(newest, now)}`].filter(Boolean).join(' \u00b7 '), 'strong')),
    part(...limits),
    part(used),
    models.length > 1 && part(head('By model, 7 days'), shares(models, all)),
    activity.ready && Array.isArray(mine.days) && dayChart(mine.days),
  ];
}

// What the ring round the lamp's lights shows, in a line, since nothing on it
// says so: "The ring on the lamp shows Claude's week, 71% used."
function dialSaid(now, figures) {
  const r = tightestNow(now, limitsNow(now, figures));
  return r ? `The ring on the lamp shows ${r.agent}\u2019s ${limitSpoken(r)}, ${r.percent}% used.` : '';
}

// The day's work, over the lamp: first what the lamp's ring shows, since the
// lamp is what the pointer is on; then the turns finished, how long they took,
// how often the user was waited for; the week; and where the week's tokens
// went.
function todayPlate(now, figures) {
  const work = activity.work || { today: {}, week: {} };
  const rowsOf = (d, tokens) => {
    const list = [
      ['Turns finished', String(d.turns || 0)],
      ['Time worked', d.workMs >= MIN ? fmtDur(d.workMs) : d.workMs ? '<1m' : '\u2013'],
    ];
    if (d.waits) list.push(['Waited for you', d.waits > 1 ? `${d.waits} times, ${fmtClock(d.waitMs)} in all` : `Once, ${fmtClock(d.waitMs)}`]);
    if (d.errors) list.push(['Stopped on an error', String(d.errors)]);
    if (tokens !== null) list.push(['Tokens', fmtTokens(tokens)]);
    return list;
  };
  const week = (activity.ready && (activity.windows || []).find((x) => x.key === '7d')) || null;
  // whose the week's tokens were, when they were more than one agent's
  const whose = Object.entries((activity.ready && activity.providers) || {})
    .map(([id, a]) => ({ name: agentName(id), tokens: ((a.windows || []).find((x) => x.key === '7d') || {}).tokens || 0 }))
    .filter((x) => x.tokens > 0);
  // (a session in the user's own folder is called Home, and so is what was done there)
  const projects = ((activity.ready && activity.projects) || []).map((p) => ({ name: tildePath(p.cwd) === '~' ? 'Home' : p.name, tokens: p.tokens }));
  const sum = (list) => list.reduce((n, x) => n + x.tokens, 0);
  const dial = dialSaid(now, figures);
  return [
    part(head('Today', '', 'strong'), dial && el('div', 'note', dial), table('figures', rowsOf(work.today || {}, activity.ready && activity.today ? activity.today.tokens : null))),
    part(head('Last 7 days'), table('figures', rowsOf(work.week || {}, week ? week.tokens : null))),
    whose.length > 1 && part(head('By agent, 7 days'), shares(whose, sum(whose))),
    // (only the largest are listed, so their shares are of the whole week's and not of what is listed)
    projects.length > 0 && part(head('By project, 7 days'), shares(projects, Math.max(week ? week.tokens : 0, sum(projects)))),
  ];
}

// Draws the plate and puts it in its place, and tells main where that is.
// (`figures`: the usage as usageNow has it, when render has worked it out.)
function renderPlate(now, figures) {
  // (as its row has it: a turn the panel was opened on is still the one that finished)
  const s = shown && shown.id ? sessionsShown().find((x) => x.id === shown.id) : null;
  // (a session that has gone, or an agent whose figures have, has nothing to show)
  if (!shown || (shown.id && !(s && rows.has(s.id))) || (shown.usage && !provs.has(shown.usage))) {
    if (!shown || !gone.has(shown.id)) shown = null;
    plate.hidden = true;
    reportLive();
    return;
  }
  const parts = (s ? sessionPlate(s, now) : shown.usage ? usagePlate(now, shown.usage, figures) : todayPlate(now, figures)).filter(Boolean);
  // What is scrolled is the plate's one column, and that is kept: what is on
  // it is changed where it stands (remake). So one being read keeps its place,
  // and the scrollbar it is being dragged by, while a wait on it counts its
  // seconds.
  const section = plate.firstElementChild || plate.appendChild(el('section'));
  const back = plate.hidden;
  remake(section, parts);
  plate.hidden = !parts.length;
  // (one that comes back begins at its beginning)
  if (back) section.scrollTop = 0;
  if (parts.length) placePlate();
  reportLive();
}

// ------------------------------------------------------------- pointer, keys

// Where the pointer is, in window px: from main, which sees it everywhere, and
// from the page's own events, which are quicker where there are any.
let pointer = null; // where it last was, while it is what decides
let trail = []; // and where it has just been: [{ x, y, at }]
let aimTimer = null;
const AIM_MS = 140; // how far back its way is looked at
const AIM_WAIT_MS = 220; // and how long it is given to get there
const AIM_SLACK = 8; // how far wide of the plate it may be heading

// Is the pointer on its way to the plate? The plate is beside the panel, so to
// reach it from a session the pointer may cross others. Those are not what it
// is after, and must not have the plate change under it as it arrives. (The
// rule is a submenu's: geometry.js, towards.) But the way from the lamp's end
// runs along the sessions, and whoever leaves the lamp is after those: the
// day's plate is never what the pointer is on its way to. (By the plate that is
// up and not by what the pointer is on: between the lamp's end and the
// sessions it is on neither for a moment.)
function onItsWay(x, y, now) {
  // (looked at from where it was that long ago: at rest, that is where it still was)
  while (trail.length > 1 && now - trail[1].at >= AIM_MS) trail.shift();
  const from = trail[0];
  trail.push({ x, y, at: now });
  if (!from || !shown || shown.foot || plate.hidden) return false;
  const r = plate.getBoundingClientRect();
  return G.towards(from, { x, y }, { x: r.x, y: r.y, w: r.width, h: r.height }, AIM_SLACK * cfg.scale);
}

// `settled`: it is asked about where it has come to rest, not about a move.
function pointAt(x, y, settled) {
  if (!expanded) return;
  if (!pointer) trail = []; // (it has been away, and where it left is not where it came from)
  pointer = { x, y };
  clearTimeout(aimTimer);
  // (its way is followed all the time, so that it is known the moment it matters)
  const heading = onItsWay(x, y, ticks());
  const at = document.elementFromPoint(x, y);
  // Reading the plate: it stays. (On its way there the pointer crossed the gap
  // between the two, which is nothing, and that began to shut it.)
  if (at && at.closest('#plate')) {
    if (shown) setHot(shown);
    readDay(at.closest('.bars'), x); // (last: it draws the plate again, and what the pointer was found on may be changed by that)
    return;
  }
  readDay(null);
  const row = at && at.closest('.row');
  const prov = at && at.closest('.prov');
  const next = row ? { id: row.dataset.id } : prov ? { usage: prov.dataset.id } : at && at.closest('#foot') ? { foot: true } : null;
  if (!settled && !same(next, hot) && heading) {
    // looked at again once it has stopped, should it stop short of the plate
    aimTimer = setTimeout(() => pointer && pointAt(pointer.x, pointer.y, true), AIM_WAIT_MS);
    return;
  }
  setHot(next);
}
window.telltale.onPointer(({ x, y }) => pointAt(x, y));
window.addEventListener('pointermove', (e) => pointAt(e.clientX, e.clientY));

listEl.addEventListener('focusin', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  pointer = null; // the keyboard has it now
  setHot({ id: row.dataset.id });
});
limitsEl.addEventListener('focusin', (e) => {
  const prov = e.target.closest('.prov');
  if (!prov) return;
  pointer = null;
  setHot({ usage: prov.dataset.id });
});
footEl.tabIndex = 0;
footEl.addEventListener('focus', () => {
  pointer = null;
  setHot({ foot: true });
});

// What the arrow keys go through, in the order they lie on the screen from the
// top: each agent's usage, the sessions, and the lamp. (The lamp's end of the
// panel is its bottom in a bottom corner and its top in a top one, and the
// most urgent session is the one nearest it.)
function stops() {
  const usage = [...usageEl.querySelectorAll('.prov')];
  const list = [...listEl.children];
  return cfg.corner[0] === 'b' ? [...usage, ...list.reverse(), footEl] : [footEl, ...list, ...usage];
}

document.addEventListener('keydown', (e) => {
  if (!expanded) return;
  if (e.key === 'Escape') {
    setExpanded(false);
    return;
  }
  const on = document.activeElement;
  const row = on && on.closest('.row');
  if (on.classList.contains('act') && (e.key === 'Enter' || e.key === ' ')) return; // its own click
  if (row && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    row.click();
  } else if (row && e.key === 'Delete') {
    e.preventDefault();
    if (!gone.has(row.dataset.id)) window.telltale.remove(row.dataset.id);
  } else if (e.key === 'PageUp' || e.key === 'PageDown') {
    // A plate with more on it than it has room for is read with these: the
    // rule that "Always allow" would add may be long, and is to be read to its
    // end before it is answered. (With no such plate they are the list's.)
    const page = plate.hidden ? null : plate.firstElementChild;
    if (!page || page.scrollHeight <= page.clientHeight + 1) return;
    e.preventDefault();
    page.scrollTop += (e.key === 'PageUp' ? -1 : 1) * Math.max(G.CELL, page.clientHeight - 2 * G.CELL);
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const all = stops();
    const at = all.indexOf(row || on.closest('.prov') || on);
    // (with the keyboard on none of them yet, it goes to the most urgent session)
    const to = at < 0 ? listEl.firstElementChild || footEl : all[at + (e.key === 'ArrowUp' ? -1 : 1)];
    if (!to) return;
    to.focus({ preventScroll: true });
    if (listEl.contains(to)) revealRow(to);
  }
});

// ------------------------------------------------------------ open and shut

let expanded = false;
let pinned = false; // opened from the tray icon: stays open until Esc or a click elsewhere
let hovering = false;
let openTimer = null;
let closeTimer = null;
let held = false; // a menu is up over the panel: it stays as it is meanwhile
let blurredAt = -Infinity; // when a pinned panel last shut for losing the keyboard

// The lamp's end is where the day's plate is asked for. But the panel opens
// with the pointer already there, and the plate must not jump out at it then:
// the foot is nothing to the pointer until the pointer has been off it once
// since the panel opened (style.css: .armed). So that is watched for here, by
// where the pointer is and not by what is under it. (The keyboard has it at
// once: see the foot's focus.)
let footArmed = false;

function armFoot(x, y) {
  if (footArmed || !expanded) return;
  if (x !== undefined) {
    const box = footEl.getBoundingClientRect();
    if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) return;
  }
  footArmed = true;
  root.classList.add('armed');
}
window.telltale.onPointer(({ x, y }) => armFoot(x, y));
window.addEventListener('pointermove', (e) => armFoot(e.clientX, e.clientY));

function setExpanded(next, pin, unasked = false) {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  openTimer = closeTimer = null;
  pinned = Boolean(next && pin);
  if (next !== expanded) {
    if (!next) {
      reportSeen();
      gone.clear();
      clearTimeout(aimTimer);
      trail = [];
      setHot(null);
      show(null);
      if (document.activeElement) document.activeElement.blur();
    }
    expanded = next;
    if (expanded) openAt = ticks() + (stillness.matches ? 0 : G.OPEN_MS);
    if (expanded) lookAtWait();
    if (expanded) lookAtFinished(unasked);
    panel.inert = !expanded; // shut, its rows are out of the keyboard's reach too
    // (opened from the tray, the pointer is somewhere else: off the foot already)
    footArmed = expanded && !hovering;
  }
  render();
}

window.telltale.onHover((over) => {
  hovering = Boolean(over);
  clearTimeout(closeTimer);
  clearTimeout(openTimer);
  openTimer = closeTimer = null;
  if (hovering && !expanded) openTimer = setTimeout(() => setExpanded(true), OPEN_DELAY_MS);
  if (!hovering) {
    pointer = null;
    armFoot(); // (off the widget is off the foot)
    setHot(null);
    if (expanded && !pinned) closeTimer = setTimeout(() => setExpanded(false), CLOSE_DELAY_MS);
  }
});

window.telltale.onHold((on) => {
  held = Boolean(on);
  // the keyboard went elsewhere while a menu was up (to the window a session
  // was gone to from it): that was not looked into then, so it is now
  if (!held && pinned && !document.hasFocus()) lostKeyboard();
});

// (Alt+F4 with the keyboard on the panel: main.js)
if (window.telltale.onShut) window.telltale.onShut(() => setExpanded(false));

window.telltale.onToggle((how) => {
  // A click on the tray icon takes the keyboard off an open panel first, which
  // shuts it: that click was to shut it, not to open it again.
  if (pinned || ticks() - blurredAt < TOGGLE_GUARD_MS) {
    setExpanded(false);
    return;
  }
  setExpanded(true, true, Boolean(how && how.unasked));
  const first = listEl.firstElementChild;
  if (first) first.focus();
});

// A panel held open for the keyboard has lost it: it shuts, unless the pointer
// is on it, and then it is the pointer's.
function lostKeyboard() {
  if (!pinned || held) return;
  if (hovering) pinned = false;
  else {
    blurredAt = ticks();
    setExpanded(false);
  }
  reportLive();
}
window.addEventListener('blur', lostKeyboard);

// Tell main which parts of the window are the widget right now, so it can tell
// when the pointer is over it: the panel and the plate, and while the plate
// stands taller than the panel, the corner between them that the way from one
// to the other cuts (geometry.js: bridge).
let lastLive = '';
function reportLive() {
  const rects = (expanded ? [panel, !plate.hidden && plate] : [restEl]).filter(Boolean).map((e) => {
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  const region = { open: expanded, pinned, usage: Boolean(shown && (shown.usage || shown.foot)), rects, bridge: expanded && rects.length > 1 ? G.bridge(rects[0], rects[1]) : null };
  const key = JSON.stringify(region);
  if (key === lastLive) return;
  lastLive = key;
  window.telltale.live(region);
}

// ------------------------------------------------------------------ the lamp

// The lamp is the same thing shut and open: a dial, and lights inside it. At
// rest there is one light, the most urgent of the sessions. Opened, there is a
// light for each session: in its colour, and in its agent's shape. So the
// opened lamp says at a glance what the list says row by row, the rows out of
// sight included.
const lightsEl = $('lights');
const dialEl = $('dial');
const arcEl = $('dial-arc');
let lightsKey = '';

// The dial is a gauge of the limit that binds first: an arc as long as what has
// been used of it, in the colour of where it is heading (geometry.js says how
// long; style.css draws it). With nothing used it is an empty dial, and with
// no figures from any agent there is none. A figure that could not be
// refreshed is drawn plainly old, as its row on the panel is.
function renderDial(lim, any) {
  if (dialEl.hasAttribute('hidden') === any) dialEl.toggleAttribute('hidden', !any);
  const arc = lim ? G.dial(lim.percent) : 0;
  setAttr(arcEl, 'stroke-dasharray', `${arc} 360`);
  setAttr(dialEl, 'class', !arc ? '' : lim.stale ? 'stale' : lim.tone);
}

const { lightOf } = Page; // what a session's light says

const dotEl = $('light-dot');
let lit = []; // the lights as they come to rest, one for each that is drawn: { place, square, cloud, breathes }
let lampOpen = false; // whether the lamp was open when its lights were last looked at

// Draws a light: all of the way to what it is (`form` and `hole` left out), or
// part of the way, as it divides (geometry.js: lightBox). Returns how far it
// reaches from its middle.
function drawLight(e, place, light, form, hole) {
  const { line, ...box } = G.lightBox(place, light.square, light.cloud, form, hole);
  for (const [name, value] of Object.entries(box)) setAttr(e, name, value.toFixed(2));
  if (line) setAttr(e, 'stroke-width', line.toFixed(2));
  return (box.width + line) / 2;
}

function renderLights() {
  const list = data.sessions.slice(0, G.LIGHTS_MAX);
  const key = list.map((s) => `${isSquare(s.provider) ? 's' : 'r'}${s.cloud ? 'c' : ''}:${lightOf(s)}`).join();
  const opened = expanded && !lampOpen;
  lampOpen = expanded;
  if (key !== lightsKey) {
    lightsKey = key;
    const places = G.lights(list.length);
    lit = list.map((s, i) => ({ place: places[i], square: isSquare(s.provider), cloud: Boolean(s.cloud), breathes: lightOf(s) === 'working' }));
    lightsEl.replaceChildren(
      ...list.map((s, i) => {
        const e = document.createElementNS(SVG, 'rect');
        drawLight(e, lit[i].place, lit[i]);
        e.setAttribute('class', classes('light', `is-${lightOf(s)}`, s.cloud && 'cloud'));
        return e;
      })
    );
    // (other lights than it began with: it goes on with these, from where it is)
    if (split) split.own = null;
  }
  if (opened) beginSplit();
  // (shut, or asked in the middle of it to keep still: it is over)
  else if (!expanded || stillness.matches) endSplit();
  else if (split && !split.own) drawSplit(ticks() - split.from);
}

// Opening, the one light divides into these, as a cell does (geometry.js says
// how, and what each frame of it is). At the first frame they are all where
// the one light is, as large as it is at that moment of its breath and in its
// colour, and style.css changes it for them at once, so nothing is seen to
// change; at the last they are as renderLights draws them, and nothing of the
// division is left: nothing joining them, no colour of its own on a light, no
// frame asked for. A frame is drawn only while it lasts, since each draws the
// lamp again.
//
// Only a lamp that opens divides. Lights that change while it is open are
// changed, as they always were; if they change while it divides, it goes on
// with the new ones; and a lamp that shuts in the middle of it is at once as
// it would have ended. Where nothing may move, nothing does.
let split = null; // the division under way: { from, frame, swell, ink, lamp, own, breath }

// how large a light is drawn just now, against its full size: less while it breathes
const breathOf = (e) => {
  const t = getComputedStyle(e).transform;
  return t === 'none' ? 1 : new DOMMatrix(t).a;
};
// a colour as the page has worked it out ("rgb(210, 48, 31)"), as three numbers
const rgb = (colour) => (String(colour).match(/[\d.]+/g) || []).slice(0, 3).map(Number);

function beginSplit() {
  endSplit();
  // the one light's colour, which on a red housing is the housing's ink; and the colour it has everywhere else
  const ink = rgb(getComputedStyle(dotEl).fill);
  const lamp = rgb(getComputedStyle($('light-ping')).stroke);
  if (stillness.matches || !lit.length || ink.length < 3) return;
  // (one light alone, round and full and in the one light's colour, is the one light: there is nothing to divide)
  if (lit.length === 1 && !lit[0].square && !lit[0].cloud && ink.join() === lamp.join()) return;
  split = {
    from: ticks(),
    frame: 0,
    swell: G.LIGHT_R * breathOf(dotEl), // how large the one light is
    ink,
    lamp,
    own: null, // each light's own colour, and how large each was drawn when that was read: see drawSplit
    breath: null,
  };
  drawSplit(0);
  if (split) split.frame = requestAnimationFrame(stepSplit);
}

function stepSplit(now) {
  if (!split) return;
  drawSplit(now - split.from);
  if (split) split.frame = requestAnimationFrame(stepSplit);
}

// Draws the division as it is `ms` after it began; at its end, ends it.
function drawSplit(ms) {
  if (!(ms < G.SPLIT_MS)) return endSplit();
  const lights = [...lightsEl.querySelectorAll('.light')];
  if (!split.own) {
    // (a light that breathes is in step before its size is taken)
    breatheTogether();
    for (const e of lights) e.removeAttribute('style');
    split.own = lights.map((e) => rgb(getComputedStyle(e).color));
    split.breath = lights.map(breathOf);
  }
  const at = G.split(Math.max(0, ms));
  // (read first, then drawn: the page works its styles out once a frame)
  const breath = lights.map((e, i) => (lit[i].breathes ? breathOf(e) : 1));
  const from = Page.mix(split.ink, split.lamp, at.lamp);
  const ink = `rgb(${from.join(', ')})`;
  const bodies = lights.map((e, i) => {
    // so large that, drawn at this moment of its own breath, it starts as large as the one light
    const place = G.daughter(lit[i].place, split.swell / split.breath[i], at);
    const half = drawLight(e, place, lit[i], at.form, at.hole);
    // (Its colour is written as the attribute, not set on e.style: what is
    // set there leaves an empty attribute behind it when it is taken away.
    // A hollow one is full until its hole opens: a line as thick as the light
    // is wide leaves a pinprick.)
    setAttr(e, 'style', `color: rgb(${Page.tint(from, split.own[i], at.tint).join(', ')})${lit[i].cloud && !at.hole ? '; fill: currentColor' : ''}`);
    return { x: place.x, y: place.y, r: half * breath[i] };
  });
  // what joins them lies under them, in the one light's colour
  let join = lightsEl.querySelector('.join');
  if (!join) {
    join = document.createElementNS(SVG, 'path');
    join.setAttribute('class', 'join');
    lightsEl.prepend(join);
  }
  setAttr(join, 'd', G.joined(bodies, at));
  setAttr(join, 'style', `color: ${ink}`);
}

function endSplit() {
  if (!split) return;
  cancelAnimationFrame(split.frame);
  split = null;
  for (const e of lightsEl.querySelectorAll('.join')) e.remove();
  [...lightsEl.children].forEach((e, i) => {
    e.removeAttribute('style');
    drawLight(e, lit[i].place, lit[i]);
  });
}

// Something for the lamp to mark, once: a long turn has finished (a ring goes
// out from it), or one was refused or failed (its lights start). The class
// comes off when the animation ends so the next one can play.
const REACTIONS = { done: 'ping', flinch: 'flinch' };

function oneShot(cls) {
  // (Where nothing may move there is nothing to mark it with; and the class,
  // with no animation to end and take it off, would stay on and play it
  // whenever motion was next allowed, on a lamp long since shut.)
  if (!expanded || stillness.matches) return;
  lampEl.classList.remove('ping', 'flinch');
  void lampEl.offsetWidth; // restart the animation if it is already running
  lampEl.classList.add(cls);
}
lampEl.addEventListener('animationend', (e) => {
  if (e.animationName === 'ping' || e.animationName === 'flinch') lampEl.classList.remove('ping', 'flinch');
});
window.telltale.onReact(({ type }) => {
  if (REACTIONS[type]) oneShot(REACTIONS[type]);
});

// While an agent works its light breathes (style.css). The light at rest and
// the lights it gives way to breathe as one, whenever each of them began, so
// that the lamp opens and shuts without a start. (But not the light at rest
// while the panel is open: it is not seen then, and is held as it was, and
// given a start here it would breathe again. It is put in step as the panel
// shuts.)
function breatheTogether() {
  for (const a of document.getAnimations()) {
    if (a.animationName !== 'breathe' || a.startTime === 0 || (expanded && a.effect.target === dotEl)) continue;
    a.startTime = 0;
  }
}

// A light that blinks once a wait is urgent.
let blinking = null;

function setBlink(on) {
  if (on === Boolean(blinking)) return;
  clearInterval(blinking);
  blinking = on ? setInterval(() => root.classList.toggle('blink'), BLINK_MS) : null;
  root.classList.remove('blink');
}
const stillness = window.matchMedia('(prefers-reduced-motion: reduce)');
// (asked for while a light is blinking, it stops at once; and so does a ring
// going out from the lamp, or its lights' start, which is then over: it has no
// end to take its class off, and is not to begin again when motion is allowed)
stillness.addEventListener('change', () => {
  lampEl.classList.remove('ping', 'flinch');
  render();
});

// ----------------------------------------------------------------- the timer

// That a limit is used up is said in full beside the resting lamp, and stays
// said until it has been looked at: until the panel has been opened on it, by
// the pointer, the tray icon or the shortcut. From when the panel shuts, a
// timer stands in the housing in place of the line (page.js: timed), for as
// long as that window of the limit lasts; the next one is said in full again.
// Kept here while the page lasts, and by main across a restart (lib/limits.js).
const lookedAt = new Map(); // a limit -> the reset of the window its line was looked at in
const limitId = (lim) => `${lim.provider}:${lim.key}`;

// Whether the housing at rest has the timer in it and not the line. It is as
// it was when the panel opened until the panel has shut: the housing is still
// fading as the panel opens, and the line that has just been looked at must
// not be gone from it before it has.
let restTimed = false;
let openedOn = null; // the limit whose line the panel was last opened on, if it was on one
let restLine = null; // the limit whose line stands beside the resting lamp, if one does

// The panel has just opened. If what stood beside the lamp was the line that
// a limit is used up, that line has been looked at: the line that was drawn
// there, and not whichever would be said were it worked out afresh now (one
// limit may have reset since, and the next in line has not been said yet).
function lookAtWait() {
  openedOn = null;
  const lim = restLine;
  if (!lim) return;
  openedOn = limitId(lim);
  lookedAt.set(openedOn, lim.resetsAt);
  window.telltale.looked({ agent: lim.provider, key: lim.key, resetsAt: lim.resetsAt });
}

const timerArc = $('timer-arc');
const timerHand = $('timer-hand');

// The timer, of this limit: its ring as long as the share of the limit's
// window that is still to wait, and its hand at the ring's end (geometry.js
// says how long; style.css draws it, and puts it behind the lamp while the
// panel is open). None when there is no wait to show.
function drawTimer(lim, now) {
  if (timerEl.hasAttribute('hidden') === Boolean(lim)) timerEl.toggleAttribute('hidden', !lim);
  if (!lim) return;
  const arc = G.timer(lim.resetsAt, now, lim.span);
  setAttr(timerArc, 'stroke-dasharray', `${arc} 360`);
  setAttr(timerHand, 'transform', `rotate(${arc} ${G.LAMP_R} ${G.LAMP_R})`);
}

// -------------------------------------------------------------------- render

// What would bring sessions, when there are none.
function listHint() {
  const on = data.agents || [];
  if (on.length > 1) return 'Sessions appear here when Claude Code or Codex starts';
  if (on[0] === 'codex') return 'Sessions appear here when Codex starts';
  if (on.length) return 'Sessions appear here when Claude Code starts';
  // (there to be followed, and turned off: that is another matter from not being there)
  return (data.found || []).length ? 'No agent is being followed. Settings has them, under Agents' : 'Neither Claude Code nor Codex was found on this computer';
}

let renderTimer = null;

// (`tick`: it is the clock that asks, and nothing has come from main.)
function render(tick) {
  const now = Date.now();
  const { since } = summary();
  const held = since === null ? 0 : Math.max(0, now - since);
  const urgent = data.lamp === 'permission' && held >= URGENT_MS;
  const idle = data.lamp === 'ready' || data.lamp === 'off';
  // the limit the dial shows; and the one at red, if any is, which is said in
  // words at rest, and is not a time for the lamp to be faint
  const figures = usageNow(now);
  const limits = limitsNow(now, figures);
  const lim = tightestNow(now, limits);
  const red = reddestNow(now, limits);
  setClass(
    root,
    classes(
      cfg.corner[1],
      cfg.corner[0],
      `lamp-${data.lamp}`,
      urgent && 'urgent',
      idle && cfg.dimIdle && !red && 'dim',
      expanded && 'open',
      footArmed && 'armed',
      root.classList.contains('blink') && 'blink'
    )
  );
  setBlink(urgent && !expanded && !stillness.matches);

  const about = Page.restAbout(data.lamp, unreadNow(), red);
  const line = restWord(about, now, held, red);
  // The wait for a limit's reset is a timer once its line has been looked at:
  // in the housing at rest, and behind the lamp while the panel is open.
  const timed = Page.timed(about, red, red && lookedAt.get(limitId(red)));
  if (!expanded) {
    restTimed = timed;
    restLine = about === 'wait' && !timed ? red : null;
    restSeen = Page.seenOnOpening(about, data.sessions);
  }
  // (opened on "Finished", the housing keeps that word while it fades and for
  // as long as the panel is open, though main has been told already and what
  // comes next, a limit's line say, is what will stand there when it shuts)
  const word = expanded && wordHeld !== null ? wordHeld : timed && restTimed ? '' : line;
  setText(wordEl, word);
  restEl.classList.toggle('said', Boolean(word));
  restEl.classList.toggle('timed', timed && restTimed);
  drawTimer(timed ? red : null, now);
  if (!expanded) root.style.setProperty('--rest-w', `${restEl.offsetWidth}px`);
  // in words: the state, whose it is, and the limit the dial shows; and what
  // the timer stands for, which it says only to the eye
  const names = Page.lampNames(data.lamp, data.sessions);
  const label = `${LAMP_LABEL[data.lamp]}${names.length ? `: ${names.join(', ')}` : ''}${lim ? `. ${upper(limitSaid(lim))} at ${lim.percent}%` : ''}${timed ? `. ${line}` : ''}`;
  setAttr(lampEl, 'aria-label', label);
  setAttr(footEl, 'aria-label', label);
  setText(listNone, listHint());

  // The panel is kept current while it is shut, so it opens already right:
  // whatever comes from main is drawn on it at once. Only time passing is not
  // drawn on a panel that is shut, where nothing of it is seen: how long each
  // session has stood as it does, how long until each limit resets. Those are
  // put right in the same breath as it opens (setExpanded draws all of it),
  // before any of it is in sight.
  const panelToo = expanded || !tick;
  if (panelToo) {
    const lost = renderUsage(now, figures);
    renderList(now);
    // An agent's figures have gone, and the keyboard was on them: from now it
    // is on what is next to where they were, as it is when a session goes.
    // That is the other agent's figures; with none left, the session furthest
    // from the lamp; and with no session either, the lamp.
    if (lost) {
      const heir = limitsEl.firstElementChild || listEl.lastElementChild || footEl;
      heir.focus({ preventScroll: true });
      if (listEl.contains(heir)) revealRow(heir);
    }
  }
  // something may have moved under a pointer that has not
  if (pointer) pointAt(pointer.x, pointer.y);
  if (shown) renderPlate(now, figures);
  renderLights();
  renderDial(lim, figures.length > 0);
  breatheTogether();
  if (panelToo) watchSeen();
  reportLive();

  // Drawn again when something on it is next due to change: open, on the turn
  // of each second; shut, for the figure beside a red lamp, and once a minute
  // while there is a dial, whose arc and colour move with the time.
  clearTimeout(renderTimer);
  let next = null;
  if (expanded) next = 1000 - (held % 1000);
  else if (data.lamp === 'permission') next = held < MIN ? 1000 - (held % 1000) : MIN - (held % MIN);
  else if (figures.length) next = MIN;
  if (next !== null) renderTimer = setTimeout(() => render(true), next + 10);
}

window.telltale.onState((d) => {
  data = d;
  render();
});
window.telltale.onUsage((u) => {
  usage = u || { providers: [] };
  render();
});
window.telltale.onActivity((a) => {
  activity = a || { ready: false, windows: [] };
  // (Only the plates over an agent's usage and over the lamp say anything of
  // it. One of those that is up is drawn again; nothing else has changed.)
  if (shown && !shown.id) renderPlate(Date.now());
});
window.telltale.onConfig((c) => {
  cfg = Object.assign({}, cfg, c);
  root.style.zoom = cfg.scale;
  render();
});

render();
