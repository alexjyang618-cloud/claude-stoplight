const G = window.WidgetGeometry; // the widget's measurements, shared with main.js
const Pace = window.WidgetPace; // how a usage figure stands against an even pace

const URGENT_MS = 5 * 60 * 1000; // red this long, the housing turns red too
// A background command says nothing until it ends. One that has been running
// this long (a dev server) is no longer worth a word on its session's row.
const BG_STALE_MS = 60 * 60 * 1000;
// A usage figure this old is drawn dim, with its age in place of its reset
// time. While an agent is replying the figures arrive with every reply, so
// only one that could not be refreshed gets this far.
const USAGE_STALE_MS = 15 * 60 * 1000;
// The panel opens once the pointer has rested on the lamp this long, so it
// stays shut when the pointer merely crosses it, and shuts a moment after the
// pointer leaves, so a grazing exit doesn't flicker.
const OPEN_DELAY_MS = 90;
const CLOSE_DELAY_MS = 180;
// The plate waits a little before it first appears, then follows the pointer
// from one thing to the next at once, like a menu's submenus (unless the
// pointer is on its way to the plate: see towardsPlate).
const PLATE_OPEN_MS = 160;
const PLATE_CLOSE_MS = 160;
const NOTE_MS = 4000;
const AMBER_PERCENT = 75; // a usage figure this high is near its limit
const RED_PERCENT = 90; // and this high, very
// An answer is taken only from a button that has been in sight this long, so a
// click already on its way to something else does not allow anything; and for a
// moment after one, clicks go nowhere, since the rows have just moved up.
const ARM_MS = 600;
const SETTLE_MS = 450;
const FULL_PERCENT = 80; // a context this full is said on the session's row
const SEEN_MS = 800; // a finished turn in view this long has been seen
const TOGGLE_GUARD_MS = 400; // see onToggle
const BLINK_MS = 700;

const $ = (id) => document.getElementById(id);
const root = $('root');
const panel = $('panel');
const usageEl = $('usage');
const usageNone = $('usage-none');
const scaleHead = $('scale-head');
const needleEl = $('needle');
const listEl = $('list');
const listNone = $('list-none');
const thumbEl = $('thumb');
const footEl = $('foot');
const plate = $('plate');
const restEl = $('rest');
const wordEl = $('word');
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
let cfg = { scale: 1, dimIdle: false, clickThroughIdle: false, corner: 'br' };

// ------------------------------------------------------------------- wording

const MIN = 60 * 1000;

function fmtDur(ms) {
  const m = Math.floor(ms / MIN);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

// the same, counting the first minute in seconds: where a wait that has just
// begun should be seen to be running
function fmtClock(ms) {
  return ms < MIN ? `${Math.max(0, Math.floor(ms / 1000))}s` : fmtDur(ms);
}

// "3h 20m" / "2d 4h" until an instant
function fmtUntil(t, now) {
  const m = Math.ceil((t - now) / MIN);
  if (!(m > 0)) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

// "14:20" today and "Thu" on another day: when a figure was read, in the
// little room beside it
function fmtAsOf(t, now) {
  const d = new Date(t);
  return d.toDateString() === new Date(now).toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { weekday: 'short' });
}

// "14:20" today, "Thu 9:00" on another day, as the computer writes the time
function fmtAt(t, now) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

// 62M, 453M, 2B: three figures at most, and a decimal only below ten
function fmtTokens(n) {
  if (!(n >= 999.5)) return String(Math.max(0, Math.round(n || 0)));
  const [unit, size] = n >= 999.5e6 ? ['B', 1e9] : n >= 999.5e3 ? ['M', 1e6] : ['K', 1e3];
  const v = n / size;
  return `${v >= 9.95 ? Math.round(v) : Math.round(v * 10) / 10}${unit}`;
}

// A folder as it is said: the user's own folder is written ~, so a path on
// show says no more about them than it must. (C:\Users\name\dev\x is ~\dev\x.)
function tildePath(cwd) {
  const m = /^([A-Za-z]:[\\/]Users[\\/][^\\/]+|\/(?:home|Users)\/[^/]+)(?=$|[\\/])/.exec(String(cwd || ''));
  return m ? `~${String(cwd).slice(m[0].length)}` : String(cwd || '');
}

// a command is broken between its words, not in the middle of --a-flag
const unbroken = (text) => text.replace(/-/g, '-\u2060');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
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
    const who = s.wait.agent ? ` (${s.wait.agent} agent)` : '';
    if (s.wait.kind === 'plan') return { doing: `Plan to review${who}` };
    if (s.wait.kind === 'question') return { doing: `Question${who}`, ask: s.wait.subject };
    return { doing: `${s.wait.tool ? `Allow ${s.wait.tool}?` : 'Needs your permission'}${who}`, ask: s.wait.subject };
  }
  // (in the middle of a turn, or asked for between two)
  if (s.compacting) return { doing: 'Compacting the conversation' };
  // (one line of it, and nothing when it is not known: the plate has the rest)
  const asked = String(s.asked || '').replace(/\s+/g, ' ').trim();
  if (s.state === 'working') {
    const n = s.agents.length;
    // stopped, or held up in the call that launched them
    if (n && (s.stopped || s.tool === 'Agent' || s.tool === 'Task')) return { doing: `Waiting for ${plural(n, 'agent')}` };
    // (with no call yet, it is still on what it was asked)
    return { doing: call(s.tool, s.subject) || asked, count: n ? plural(n, 'agent') : '' };
  }
  // why it stopped ("Rate limit"): that it did is at the row's end
  if (s.failure) return { doing: `${String(s.failure).charAt(0).toUpperCase()}${String(s.failure).slice(1)}` };
  const bg = activeBg(s);
  if (bg) return { doing: `Still running ${bg[0]}`, count: bg.length > 1 ? `+${bg.length - 1}` : '' };
  return { doing: asked };
}

// How a session stands and since when, for the end of its row: "Ready 4m",
// "Working 40s", "Finished 12m ago". Seconds are counted only while something
// is happening; what is over is "just now" for its first minute.
function stateSaid(s, now) {
  const ms = Math.max(0, now - s.since);
  if (s.wait || s.state === 'permission') return `Waiting ${fmtClock(ms)}`;
  if (s.state === 'working' || s.compacting) return `Working ${fmtClock(ms)}`;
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
  return new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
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

// A limit as it is named beside the lamp: with whose it is first, when two
// agents are followed ("Claude week").
function limitSaid(lim) {
  return (data.agents || []).length > 1 ? `${lim.agent} ${lim.name.charAt(0).toLowerCase()}${lim.name.slice(1)}` : lim.name;
}

// The word beside the resting lamp, the first of these that there is: how long
// the user has been waited for; that a turn stopped on an error; that turns
// are done and not yet looked at; and, of the limit the dial shows, that it is
// at red: when it will be full, or once it is, when it resets. (Not from a
// figure too old to trust: the panel says nothing of where that one leads
// either.)
function restWord(now, held, lim) {
  if (data.lamp === 'permission') return `Needs you ${fmtClock(held)}`;
  if (data.lamp === 'failed') return 'Stopped';
  const done = data.sessions.filter((s) => s.unread).length;
  if (done) return done > 1 ? `${done} done` : 'Done';
  if (!lim || lim.stale || lim.tone !== 'red') return '';
  const name = limitSaid(lim);
  if (lim.percent >= 100) return lim.resetsAt ? `${name} resets in ${fmtUntil(lim.resetsAt, now)}` : `${name} limit reached`;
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

// --------------------------------------------------------------------- usage

// Plan usage, on a scale: every limit of every agent on a track of its own, all
// under one needle (scale.js says how, and why). Beside each track, three
// figures: what has been used, how that stands against an even pace, and how
// long until it resets.
//
// Whose a limit or a session is, is said by a mark: round for Claude's, square
// for Codex's. (Not by a colour. Colour says how much attention something
// wants, and nothing else.)
const Scale = window.WidgetScale;
const AGENTS = { claude: 'Claude', codex: 'Codex' };
const agentName = (id) => (Object.hasOwn(AGENTS, id) ? AGENTS[id] : AGENTS.claude);
const isSquare = (id) => id === 'codex';
const SVG = 'http://www.w3.org/2000/svg';
// As many of one agent's limits as the panel has room for. The plate beside
// them has them all.
const LIMITS_MAX = 4;
const TRACK_H = 20;

const limitsEl = $('limits');
const provs = new Map(); // agent -> its part of the usage, and the pieces of it

function makeProv(id) {
  const v = { id, el: el('div', 'prov'), who: el('div', 'who'), name: el('span', 'pname'), plan: el('span', 'plan'), limits: new Map(), sig: '' };
  v.el.dataset.id = id;
  v.el.setAttribute('role', 'group');
  v.el.tabIndex = 0; // (its plate is for the keyboard too)
  const mark = el('i');
  mark.setAttribute('aria-hidden', 'true');
  v.who.append(mark, v.name, v.plan);
  v.el.append(v.who);
  return v;
}

function makeLimit() {
  const g = { row: el('div', 'limit'), label: el('span', 'label'), track: document.createElementNS(SVG, 'svg'), val: el('span', 'val'), pace: el('span', 'pace'), rest: el('span', 'rest'), drawn: '' };
  g.row.setAttribute('role', 'meter');
  g.row.setAttribute('aria-valuemin', '0');
  g.row.setAttribute('aria-valuemax', '100');
  g.track.setAttribute('class', 'track');
  g.track.setAttribute('viewBox', `0 0 ${Scale.ZONE} ${TRACK_H}`);
  g.track.setAttribute('aria-hidden', 'true');
  g.row.append(g.label, g.track, g.val, g.pace, g.rest);
  return g;
}

// What a limit is called: the length of its window, and whose it is when it
// is one model's. (lib/usage.js and lib/codex-usage.js name them shortly: 5h,
// Week, and the model alone.)
function limitName(b) {
  if (b.key === 'session' && b.label === '5h') return '5 hours';
  if (b.key === 'model') return `Week \u00b7 ${b.label}`;
  return b.label;
}

// Each figure of one agent as it stands now, for the panel, the plate and the
// lamp's ring.
function readings(bars, now) {
  return (bars || []).map((b) => {
    // a window that has reset since it was read starts again from nothing
    const rolled = Boolean(b.resetsAt && now >= b.resetsAt);
    const pace = rolled ? null : Pace.of(b, now);
    const percent = rolled ? 0 : b.percent;
    const spent = !rolled && Number.isFinite(b.usedUsd) && Number.isFinite(b.limitUsd) ? `${fmtUsd(b.usedUsd)} of ${fmtUsd(b.limitUsd)}` : '';
    return {
      key: b.key,
      label: b.label,
      name: limitName(b),
      title: b.title || limitName(b), // (in full, where there is room for it)
      percent,
      resetsAt: rolled ? null : b.resetsAt,
      asOf: b.asOf || 0,
      // (an agent at its limit stops replying, and its figures stop coming:
      // one that is full stays as it is, undimmed, until its window resets)
      stale: !rolled && percent < 100 && now - (b.asOf || 0) >= USAGE_STALE_MS,
      // its reset has passed since it was read, and nothing newer has come
      rolled,
      // (a spend limit says what has been spent, and of how much)
      spent,
      pace,
      // how much of its window has passed; null when there is no telling
      elapsed: pace ? pace.elapsed : null,
      // how much attention it wants: 'red', 'amber' or none (pace.js)
      tone: Pace.tone(percent, pace),
      // (a window with nothing used and no end is one that has yet to start)
      begun: Boolean(percent || spent || (!rolled && b.resetsAt)),
      // how many parts the old scale drew its window in (it goes with scale.js)
      parts: Scale.partsFor(b.windowMs > 0 ? b.windowMs : Pace.WINDOW_MS[b.key] || 0),
    };
  });
}

// Where a limit is heading, in the few words there is room for beside it,
// under the heading "At this pace": { text, cls }, cls being its tone. How
// much will be left over at its reset when it lasts ("17% to spare"); how long
// until it is full when it does not (in the same units as the time to its
// reset, so the two can be told apart at a look).
function forecast(r, now) {
  const { pace } = r;
  if (r.rolled) return { text: 'Has reset', cls: '' };
  if (!r.begun) return { text: 'Not started', cls: '' };
  if (r.percent >= 100) return { text: 'Limit reached', cls: r.tone };
  if (r.stale) return { text: `As of ${fmtAsOf(r.asOf, now)}`, cls: '' };
  // (a limit with no window has no pace: what has been spent of it, if it says)
  if (!pace) return { text: r.spent || '\u2013', cls: r.tone };
  if (!pace.settled) return { text: 'Too soon to say', cls: r.tone };
  if (pace.runsOutAt) return { text: `Full in ${fmtUntil(pace.runsOutAt, now)}`, cls: r.tone };
  if (pace.state === 'even') return { text: 'Just enough', cls: r.tone };
  return { text: `${100 - Math.min(pace.projected, 99)}% to spare`, cls: r.tone };
}

// The same at length, for the plate and for a screen reader: where an even
// pace would be by now, and where this one leads. "" when there is no telling.
function forecastSaid(r, now) {
  const { pace } = r;
  if (!pace || r.percent >= 100) return '';
  const even = `Even pace is ${Math.round(pace.expected)}% now`;
  if (!pace.settled) return `${even}, too soon to say where this leads`;
  if (pace.runsOutAt) return `${even}, full at ${fmtAt(pace.runsOutAt, now)}`;
  return `${even}, on course for ${Math.min(pace.projected, 100)}%`;
}

// The limit the lamp's ring shows: of every agent's, the one that binds first
// (pace.js: tightest), with whose it is; or null when no figure is known.
function tightestNow(now) {
  const all = usageNow(now).flatMap((p) => p.list.map((r) => Object.assign({ agent: p.name }, r)));
  return Pace.tightest(all.filter((r) => r.begun));
}

// The agents that have figures, each with them: [{ id, name, plan, list }].
function usageNow(now) {
  return (usage.providers || []).map((p) => ({ id: p.id, name: p.name || agentName(p.id), plan: p.plan || '', list: readings(p.bars, now) })).filter((p) => p.list.length);
}

// "40m", "3h", "2d": how long, in the room there is for it
function fmtShort(ms) {
  const m = Math.max(1, Math.ceil(ms / MIN));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Against an even pace: a figure (+18% is 18% over it), its colour, and where it
// leads.
function paceWords(r, now) {
  const { pace } = r;
  // (in a line: what has been spent, how old the figure is, where it leads, when it resets)
  const more = [];
  if (r.spent) more.push(r.spent);
  if (r.stale) more.push(`As of ${fmtAt(r.asOf, now)}`);
  if (pace && pace.runsOutAt) more.push(`Runs out in ${fmtUntil(pace.runsOutAt, now)}`);
  if (r.resetsAt) more.push(`Resets ${fmtAt(r.resetsAt, now)}`);
  // (a window with nothing used and no end is one that has yet to start)
  else if (!r.percent && !r.spent) more.push('Not begun');
  const short = !pace ? '' : pace.state === 'even' ? '\u00b10%' : `${pace.state === 'over' ? '+' : '\u2212'}${Math.abs(pace.points)}%`;
  const said = !pace ? '' : pace.state === 'even' ? 'on an even pace' : `${Math.abs(pace.points)}% ${pace.state} an even pace`;
  return { short, said, cls: classes('pace', r.percent >= RED_PERCENT ? 'red' : pace && pace.state), more };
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

function renderUsage(now) {
  const all = usageNow(now);
  setText(usageNone, usageHint());
  usageNone.hidden = all.length > 0 || !usageNone.textContent;
  scaleHead.hidden = needleEl.hidden = limitsEl.hidden = !all.length;
  usageEl.hidden = !all.length && usageNone.hidden;
  all.forEach((p, i) => {
    let v = provs.get(p.id);
    if (!v) provs.set(p.id, (v = makeProv(p.id)));
    if (limitsEl.children[i] !== v.el) limitsEl.insertBefore(v.el, limitsEl.children[i] || null);
    const list = p.list.slice(0, LIMITS_MAX);
    setClass(v.el, classes('prov', hot && hot.usage === p.id && 'hot'));
    setClass(v.who, classes('who', isSquare(p.id) && 'sq'));
    setText(v.name, p.name);
    // (the plan goes under the name, where a second limit gives it a line)
    setText(v.plan, list.length > 1 ? p.plan : '');
    v.who.style.gridRow = `1 / span ${list.length}`;
    v.el.setAttribute('aria-label', `${p.name} usage${p.plan ? `, ${p.plan}` : ''}`);
    const sig = list.map((r) => r.key).join();
    if (sig !== v.sig) {
      v.sig = sig;
      v.limits = new Map(list.map((r) => [r.key, makeLimit()]));
      v.el.replaceChildren(v.who, ...[...v.limits.values()].map((g) => g.row));
    }
    for (const r of list) {
      const g = v.limits.get(r.key);
      const over = Boolean(r.pace && r.pace.state === 'over');
      const w = paceWords(r, now);
      const near = r.percent >= RED_PERCENT ? 'gone-red' : r.percent >= AMBER_PERCENT && over ? 'near' : '';
      setClass(g.row, classes('limit', near, r.stale && 'stale'));
      setText(g.label, r.label);
      setText(g.val, `${r.percent}%`);
      setText(g.pace, w.short || '\u2013');
      setClass(g.pace, w.cls);
      // (when it resets is known however old the figure is: its age is on the plate)
      setText(g.rest, r.resetsAt ? fmtShort(r.resetsAt - now) : '\u2013');
      // (drawn again only when it would come out differently: to the pixel)
      // (one that reads as on its pace is drawn on it, and not a pixel to either side)
      const used = r.pace && r.pace.state === 'even' ? r.elapsed : r.percent / 100;
      const drawn = `${Math.round(used * Scale.LENGTH)}:${r.elapsed === null ? '' : Math.round(r.elapsed * Scale.LENGTH)}:${r.parts}`;
      if (drawn !== g.drawn) {
        g.drawn = drawn;
        g.track.innerHTML = Scale.draw({ used, elapsed: r.elapsed, parts: r.parts }, TRACK_H);
      }
      g.row.setAttribute('aria-label', `${p.name} ${r.title || r.label} usage`);
      g.row.setAttribute('aria-valuenow', String(r.percent));
      g.row.setAttribute('aria-valuetext', [`${r.percent}%`, w.said, ...w.more].filter(Boolean).join(', '));
    }
  });
  for (const [id, v] of provs) {
    if (all.some((p) => p.id === id)) continue;
    v.el.remove();
    provs.delete(id);
  }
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
// what it asks under all that, and the buttons that answer it.
function makeRow(id) {
  const r = { row: el('div', 'row'), dot: el('span', 'dot'), name: el('span', 'name'), mid: el('span', 'mid'), doing: el('span', 'doing'), count: el('span', 'count'), end: el('span', 'end'), time: el('span', 'time'), drop: el('span', 'drop', 'Hide'), ask: el('span', 'ask') };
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
    const now = Date.now();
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
      if (hotRow.id === id && now - hotRow.since >= ARM_MS) window.telltale.remove(id);
    } else window.telltale.focusSession(id);
  });
  r.row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!gone.has(id)) window.telltale.sessionMenu(id);
  });
  return r;
}

let quietUntil = 0; // see SETTLE_MS

// Which session is under the pointer or the keyboard, and since when. Its
// "Hide" takes a click only once that is ARM_MS: on its way out of the lamp's
// corner the pointer crosses the ends of the rows, and a click meant for
// something else must not hide one. (Seen on the rows themselves, where every
// way of coming to be on one ends up.)
let hotRow = { id: null, since: 0 };
new MutationObserver(() => {
  const row = listEl.querySelector('.row.hot');
  const id = row ? row.dataset.id : null;
  if (id !== hotRow.id) hotRow = { id, since: Date.now() };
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
  notes.set(id, { text, until: Date.now() + NOTE_MS });
  render();
});

// The list at the lamp's end, where the most urgent is: where it opens, and
// where it goes back to when the panel shuts. (From a bottom corner the rows
// run upwards, and their scrolling is counted from that end: in every corner
// the lamp's end is where nothing has been scrolled.)
function toLampEnd() {
  listEl.scrollTop = 0;
}

function renderList(now) {
  const byId = new Map(data.sessions.map((s) => [s.id, s]));
  for (const [id, label] of gone) {
    if (byId.has(id)) gone.delete(id); // put to use again
    else byId.set(id, { id, label, gone: true });
  }
  for (const [id, note] of notes) if (now >= note.until) notes.delete(id);
  // Most urgent first, but not while the pointer or the keyboard is on the
  // list: a session must not change places as it is about to be clicked. A new
  // one goes to the far end till then.
  // (one moved in the list would also drop the keyboard it has)
  if ((hot && hot.id) || gone.size || listEl.contains(document.activeElement)) order = order.filter((id) => byId.has(id)).concat([...byId.keys()].filter((id) => !order.includes(id)));
  else order = [...byId.keys()];

  order.forEach((id, i) => {
    const s = byId.get(id);
    let r = rows.get(id);
    if (!r) rows.set(id, (r = makeRow(id)));
    if (s.gone) {
      setClass(r.row, classes('row', 'gone', isHot(id) && 'hot'));
      setClass(r.dot, 'dot');
      setText(r.name, s.label);
      setText(r.time, '');
      setText(r.doing, 'Hidden until it is used again. Click to undo');
      setText(r.count, '');
      r.row.removeAttribute('aria-description');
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
    setClass(r.dot, classes('dot', isSquare(s.provider) && 'sq'));
    // (whose it is, which is the mark's shape, in words: with one agent followed there is nothing to tell apart)
    if ((data.agents || []).length > 1) {
      r.dot.setAttribute('role', 'img');
      r.dot.setAttribute('aria-label', agentName(s.provider));
    } else {
      r.dot.removeAttribute('role');
      r.dot.removeAttribute('aria-label');
    }
    setText(r.name, s.label);
    setText(r.time, stateSaid(s, now));
    setText(r.doing, w.doing);
    // a context nearly full is worth a word before it is compacted
    setText(r.count, w.count || (s.context && s.context.percent >= FULL_PERCENT ? `Context ${s.context.percent}%` : ''));
    r.ask.hidden = !ask;
    setText(r.ask, ask);
    // it can be answered here, if all of it can be read here
    const open = s.wait && s.wait.ask && !s.wait.more ? s.wait.ask : null;
    if (!open || !expanded) r.up = null;
    else if (!r.up || r.up.ask !== open) r.up = { ask: open, since: now };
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
  for (const [id, r] of rows) {
    if (byId.has(id)) continue;
    r.row.remove();
    rows.delete(id);
  }
  listEl.hidden = !order.length;
  listNone.hidden = order.length > 0;
  fitList();
  // A button that has moved since it was last drawn (a session before it has
  // gone, or changed its size) is one the pointer did not go to: it has to be
  // in sight, where it now is, for a moment before it takes an answer.
  for (const r of rows.values()) {
    if (!r.up) continue;
    const box = r.yes.getBoundingClientRect();
    const at = `${Math.round(box.left)},${Math.round(box.top)}`;
    if (r.up.at !== undefined && r.up.at !== at) r.up.since = now;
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

// Finished turns are marked until they have been in view for a moment. One
// scrolled out of sight has not been seen, however long the panel was open.
const inView = new Map(); // session id -> since when

function watchSeen(now) {
  const box = listEl.getBoundingClientRect();
  for (const s of data.sessions) {
    const r = rows.get(s.id);
    const at = expanded && s.unread && r ? r.row.getBoundingClientRect() : null;
    const shown = at && at.height > 0 && at.top >= box.top - 2 && at.bottom <= box.bottom + 2;
    if (!shown) inView.delete(s.id);
    else if (!inView.has(s.id)) inView.set(s.id, now);
  }
}
listEl.addEventListener('scroll', () => {
  const now = Date.now();
  watchSeen(now);
  drawThumb();
  // another session is under the pointer now, and the buttons have moved with theirs
  for (const r of rows.values()) if (r.up) Object.assign(r.up, { since: now, at: undefined });
  if (pointer) pointAt(pointer.x, pointer.y, true);
  if (shown) renderPlate(now);
});

function reportSeen() {
  const now = Date.now();
  const ids = [...inView].filter(([, since]) => now - since >= SEEN_MS).map(([id]) => id);
  inView.clear();
  if (ids.length) window.telltale.seen(ids);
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
  renderPlate(Date.now());
  // (what the last one was scrolled to says nothing of this one)
  if (!same(was, shown)) for (const column of plate.children) column.scrollTop = 0;
  reportLive();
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

// The plate is in columns, each a matter of its own; and a column is in parts.
// (One with nothing in it is no column.)
function column(cls, ...parts) {
  const list = parts.filter(Boolean);
  if (!list.length) return null;
  const s = el('section', cls);
  s.append(...list);
  return s;
}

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

// figures in two columns: what each is, and the figure
function figures(pairs) {
  const table = el('table', 'figures');
  const body = el('tbody');
  for (const [name, ...values] of pairs) {
    const tr = el('tr');
    tr.append(el('th', '', name), ...values.map((v) => el('td', '', v)));
    body.append(tr);
  }
  table.append(body);
  return table;
}

// Over a session: what it is asking, or was asked and said; what it and its
// subagents are doing; and the session in figures.
function sessionPlate(s, now) {
  const r = rows.get(s.id);
  const w = words(s);
  const first = [];
  if (s.wait) {
    // What the yes that holds from now on would add: first, and all of it, so
    // that it is in sight, to its last word, whenever its button is.
    if (s.wait.always && !s.wait.more) first.push(part(head('Always allow'), el('div', 'whole', unbroken(s.wait.always))));
    // what it is asking for: which tool and whose, when its row had no room
    // for all of that, and then all of it
    const full = s.wait.full || s.wait.subject;
    first.push(
      part(
        head(w.doing),
        // (why a request has no buttons comes first: the rest may run to pages)
        s.wait.more && el('div', 'note', 'Too long to show in full. Answer it in its own window.'),
        !s.wait.ask && !s.wait.more && s.wait.kind === 'permission' && s.provider === 'codex' && el('div', 'note', 'Codex is asking in its own window.'),
        full && el('div', 'whole', unbroken(full))
      )
    );
  } else {
    // what it was asked, and how it answered: what tells one session from the next
    if (s.asked) first.push(part(head('You asked'), el('div', 'full few', s.asked)));
    if (s.said && s.state === 'ready' && !s.failure) first.push(part(head(`${agentName(s.provider)} said`, s.turnMs >= MIN ? `after ${fmtDur(s.turnMs)}` : ''), el('div', 'full few', s.said)));
    if (s.failure) first.push(part(head('Stopped'), el('div', 'full', `The turn ended in an error: ${s.failure}.`)));
  }
  const doing = [];
  if (s.wait && s.asked) doing.push(part(head('You asked'), el('div', 'full few', s.asked)));
  // the call it is on, in full, and how long that has taken
  if (!s.wait && s.state === 'working' && !s.compacting && s.tool && !(s.stopped && s.agents.length)) {
    doing.push(part(item(s.tool, s.toolSince ? fmtDur(now - s.toolSince) : ''), s.subject && el('div', 'full sub', unbroken(s.subject))));
  }
  if (s.agents.length) {
    const most = 5;
    const list = s.agents.slice(0, most).map((a) => {
      const what = a.waiting ? 'Needs you' : call(a.tool, a.subject) || 'Thinking';
      return item(a.what || a.type, fmtDur(now - a.since), a.what && !a.waiting ? `${a.type} \u00b7 ${what}` : what, a.waiting ? 'waiting' : '');
    });
    if (s.agents.length > most) list.push(el('div', 'item note', `and ${s.agents.length - most} more`));
    doing.push(part(...list));
  }
  if (s.bg) doing.push(part(head('In the background'), ...s.bg.slice(0, 4).map((b) => el('div', 'full few', unbroken(b)))));
  // the session in figures: what there are any of
  const about = [];
  const c = s.context;
  let model = null;
  if (c && (c.model || c.tokens || c.percent !== null)) {
    const known = c.percent !== null && c.percent !== undefined;
    model = item(c.model || 'Context', known ? `Context ${c.percent}%` : c.tokens ? `${fmtTokens(c.tokens)} tokens` : '');
    if (known) {
      const scale = el('div', 'scale');
      const fill = el('span', 'fill');
      fill.style.width = `${c.percent}%`;
      scale.append(fill);
      model.append(scale);
    }
  }
  if (s.tokens) about.push(['Tokens', fmtTokens(s.tokens)]);
  if (Number.isFinite(s.cost) && s.cost > 0) about.push(['Cost', fmtUsd(s.cost)]);
  if (s.added || s.removed) about.push(['Lines', `+${s.added || 0} \u2212${s.removed || 0}`]);
  if (s.mode && Object.hasOwn(MODES, s.mode)) about.push(['Mode', MODES[s.mode]]);
  if (s.branch) about.push(['Branch', s.branch]);
  // (which of the two it is, in a word: on its row only its mark says so)
  if ((data.agents || []).length > 1) about.unshift(['Agent', agentName(s.provider)]);
  return [
    column('wide', ...first),
    column('', ...doing),
    column('', part(model), part(figures(about)), part(el('div', 'note full few', s.cwd || 'Folder not known'))),
  ];
}

const SPANS = { '24h': '24 hours', '7d': '7 days', '30d': '30 days' };

// The tokens of each of the last days as a row of bars, today's at the far end
// and marked. They are drawn to the tallest of them, which is named.
function dayBars(days) {
  const most = Math.max(...days.map((d) => d.tokens));
  if (!(most > 0)) return null;
  const bars = el('div', 'bars');
  bars.setAttribute('role', 'img');
  bars.setAttribute('aria-label', `Tokens used on each of the last ${days.length} days, ${fmtTokens(most)} at most`);
  days.forEach((d, i) => {
    const bar = el('span', i === days.length - 1 ? 'now' : '');
    // (a day with anything in it shows, however little)
    bar.style.height = d.tokens ? `max(1px, ${(d.tokens / most) * 100}%)` : '0';
    bars.append(bar);
  });
  const axis = el('div', 'axis');
  axis.append(el('span', '', fmtDay(days[0].at)), el('span', '', 'Today'));
  return part(head('Tokens a day', `${fmtTokens(most)} at most`), bars, axis);
}

// Over an agent's figures: each in words, what its sessions have used, and the
// last fortnight day by day.
function usagePlate(now, id) {
  const p = usageNow(now).find((x) => x.id === id);
  if (!p) return [];
  // its own tokens and sessions; with one agent followed, those are all there are
  const mine = (activity.ready && activity.providers && activity.providers[id]) || ((data.agents || []).length > 1 ? {} : activity);
  const limits = p.list.map((r) => {
    const w = paceWords(r, now);
    const e = item(`${r.title || r.label} \u00b7 ${r.percent}%`, w.said ? w.said.replace(/ an even pace$/, ' pace').replace(/^on an even pace$/, 'on pace') : '', w.more);
    if (w.said) e.querySelector('.top > :last-child').className = w.cls;
    return e;
  });
  const table = el('table');
  const hd = el('thead');
  const hr = el('tr');
  hr.append(...['Last', 'Tokens', 'Sessions'].map((t) => el('th', '', t)));
  hd.append(hr);
  const body = el('tbody');
  for (const [key, name] of Object.entries(SPANS)) {
    const w = activity.ready ? (mine.windows || []).find((x) => x.key === key) : null;
    const tr = el('tr');
    tr.append(el('th', '', name), el('td', '', w ? fmtTokens(w.tokens) : '\u2013'), el('td', '', w ? String(w.sessions) : '\u2013'));
    body.append(tr);
  }
  table.append(hd, body);
  // which models the week's tokens went to, when it was more than one
  const models = (activity.ready && mine.models) || [];
  const all = models.reduce((sum, m) => sum + m.tokens, 0);
  return [
    column('wide', part(head(p.name, p.plan, 'strong')), part(...limits)),
    column('', part(table), models.length > 1 && part(head('By model, 7 days'), figures(models.map((m) => [m.name, fmtTokens(m.tokens), `${Math.round((m.tokens / all) * 100)}%`])))),
    column('', activity.ready && Array.isArray(mine.days) && mine.days.length ? dayBars(mine.days) : null),
  ];
}

// The day's work, over the state at the lamp's end: the turns finished, how
// long they took, how often the user was waited for; the week; and where the
// week's tokens went.
function todayPlate() {
  const work = activity.work || { today: {}, week: {} };
  const rowsOf = (d, tokens) => {
    const list = [
      ['Turns finished', String(d.turns || 0)],
      ['Time worked', d.workMs >= MIN ? fmtDur(d.workMs) : d.workMs ? '<1m' : '\u2013'],
    ];
    if (d.waits) list.push(['Waited for you', `${d.waits} \u00d7 ${fmtClock(d.waitMs / d.waits)}`]);
    if (d.errors) list.push(['Stopped on an error', String(d.errors)]);
    if (tokens !== null) list.push(['Tokens', fmtTokens(tokens)]);
    return list;
  };
  const week = (activity.windows || []).find((x) => x.key === '7d');
  // whose the week's tokens were, when they were more than one agent's
  const whose = Object.entries((activity.ready && activity.providers) || {})
    .map(([id, a]) => [agentName(id), ((a.windows || []).find((x) => x.key === '7d') || {}).tokens || 0])
    .filter(([, tokens]) => tokens > 0);
  const projects = (activity.ready && activity.projects) || [];
  return [
    column('', part(head('Today'), figures(rowsOf(work.today || {}, activity.ready && activity.today ? activity.today.tokens : null)))),
    column('', part(head('Last 7 days'), figures(rowsOf(work.week || {}, activity.ready && week ? week.tokens : null)))),
    column(
      '',
      whose.length > 1 && part(head('By agent, 7 days'), figures(whose.map(([name, tokens]) => [name, fmtTokens(tokens)]))),
      projects.length > 0 && part(head('By project, 7 days'), figures(projects.map((p) => [p.name, fmtTokens(p.tokens)])))
    ),
  ];
}

let plateKey = '';

function renderPlate(now) {
  const s = shown && shown.id ? data.sessions.find((x) => x.id === shown.id) : null;
  // (a session that has gone, or an agent whose figures have, has nothing to show)
  if (!shown || (shown.id && !s) || (shown.usage && !provs.has(shown.usage))) {
    if (!shown || !gone.has(shown.id)) shown = null;
    plate.hidden = true;
    plateKey = '';
    return;
  }
  const columns = (s ? sessionPlate(s, now) : shown.usage ? usagePlate(now, shown.usage) : todayPlate()).filter(Boolean);
  const key = columns.map((p) => p.outerHTML).join('');
  if (key !== plateKey) {
    // (a column being read keeps its place when only a figure in it has changed)
    const at = [...plate.children].map((c) => c.scrollTop);
    plateKey = key;
    plate.replaceChildren(...columns);
    [...plate.children].forEach((c, i) => {
      c.scrollTop = at[i] || 0;
    });
  }
  plate.hidden = !columns.length;
}

// ------------------------------------------------------------- pointer, keys

// Where the pointer is, in window px: from main, which sees it everywhere, and
// from the page's own events, which are quicker where there are any.
let pointer = null; // where it last was, while it is what decides
let trail = []; // and where it has just been: [{ x, y, at }]
let aimTimer = null;
const AIM_MS = 140; // how far back its way is looked at
const AIM_WAIT_MS = 220; // and how long it is given to get there

// Is the pointer on its way to the plate? The plate stands over the panel (or
// under it), so to reach it from a session the pointer crosses the usage, or
// other sessions. Those are not what it is after, and must not have the plate
// change under it as it arrives.
function towardsPlate(x, y, now) {
  trail = trail.filter((p) => now - p.at <= AIM_MS);
  const from = trail[0];
  trail.push({ x, y, at: now });
  if (!from || !shown || plate.hidden) return false;
  const rise = cfg.corner[0] === 'b' ? from.y - y : y - from.y;
  return rise >= 5 && rise >= Math.abs(x - from.x) * 0.5;
}

// `settled`: it is asked about where it has come to rest, not about a move.
function pointAt(x, y, settled) {
  if (!expanded) return;
  pointer = { x, y };
  clearTimeout(aimTimer);
  // (its way is followed all the time, so that it is known the moment it matters)
  const heading = towardsPlate(x, y, Date.now());
  const at = document.elementFromPoint(x, y);
  // Reading the plate: it stays. (On its way there the pointer crossed the gap
  // between the two, which is nothing, and that began to shut it.)
  if (at && at.closest('#plate')) {
    if (shown) setHot(shown);
    return;
  }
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
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const all = stops();
    const at = all.indexOf(row || on.closest('.prov') || on);
    // (with the keyboard on none of them yet, it goes to the most urgent session)
    const to = at < 0 ? listEl.firstElementChild || footEl : all[at + (e.key === 'ArrowUp' ? -1 : 1)];
    if (!to) return;
    to.focus({ preventScroll: true });
    if (listEl.contains(to)) to.scrollIntoView({ block: 'nearest' });
  }
});

// ------------------------------------------------------------ open and shut

let expanded = false;
let pinned = false; // opened from the tray icon: stays open until Esc or a click elsewhere
let hovering = false;
let openTimer = null;
let closeTimer = null;
let held = false; // a menu is up over the panel: it stays as it is meanwhile
let blurredAt = 0; // when a pinned panel last shut for losing the keyboard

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

function setExpanded(next, pin) {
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

window.telltale.onToggle(() => {
  // A click on the tray icon takes the keyboard off an open panel first, which
  // shuts it: that click was to shut it, not to open it again.
  if (pinned || Date.now() - blurredAt < TOGGLE_GUARD_MS) {
    setExpanded(false);
    return;
  }
  setExpanded(true, true);
  const first = listEl.firstElementChild;
  if (first) first.focus();
});

// A panel held open for the keyboard has lost it: it shuts, unless the pointer
// is on it, and then it is the pointer's.
function lostKeyboard() {
  if (!pinned || held) return;
  if (hovering) pinned = false;
  else {
    blurredAt = Date.now();
    setExpanded(false);
  }
  reportLive();
}
window.addEventListener('blur', lostKeyboard);

// Tell main which parts of the window are the widget right now, so it can tell
// when the pointer is over it.
let lastLive = '';
function reportLive() {
  const rects = (expanded ? [panel, !plate.hidden && plate] : [restEl]).filter(Boolean).map((e) => {
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  });
  const region = { open: expanded, pinned, usage: Boolean(shown && (shown.usage || shown.foot)), rects };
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

// what a session's light says: needing the user, stopped, at work, or ready
const lightOf = (s) => (s.wait ? 'permission' : s.failure && s.unread ? 'failed' : s.state);

function renderLights() {
  const list = data.sessions.slice(0, G.LIGHTS_MAX);
  const key = list.map((s) => `${isSquare(s.provider) ? 's' : 'r'}:${lightOf(s)}`).join();
  if (key === lightsKey) return;
  lightsKey = key;
  const places = G.lights(list.length);
  lightsEl.replaceChildren(
    ...list.map((s, i) => {
      const { x, y, r } = places[i];
      // a square as heavy to the eye as the round light it stands beside
      const half = isSquare(s.provider) ? r * 0.9 : r;
      const e = document.createElementNS(SVG, 'rect');
      for (const [name, value] of Object.entries({ x: x - half, y: y - half, width: 2 * half, height: 2 * half, rx: isSquare(s.provider) ? r * 0.34 : half })) e.setAttribute(name, value.toFixed(2));
      e.setAttribute('class', `light is-${lightOf(s)}`);
      return e;
    })
  );
}

// Something for the lamp to mark, once: a long turn has finished (a ring goes
// out from it), or one was refused or failed (its lights start). The class
// comes off when the animation ends so the next one can play.
const REACTIONS = { done: 'ping', flinch: 'flinch' };

function oneShot(cls) {
  if (!expanded) return;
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
// that the lamp opens and shuts without a start.
function breatheTogether() {
  for (const a of document.getAnimations()) if (a.animationName === 'breathe' && a.startTime !== 0) a.startTime = 0;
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

function render() {
  const now = Date.now();
  const { since } = summary();
  const held = since === null ? 0 : Math.max(0, now - since);
  const urgent = data.lamp === 'permission' && held >= URGENT_MS;
  const idle = data.lamp === 'ready' || data.lamp === 'off';
  // the limit the dial shows; and whether any limit is at red, which is not
  // a time for the lamp to be faint
  const figures = usageNow(now);
  const lim = tightestNow(now);
  const red = figures.some((p) => p.list.some((r) => r.tone === 'red' && !r.stale));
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

  const word = restWord(now, held, lim);
  setText(wordEl, word);
  restEl.classList.toggle('said', Boolean(word));
  if (!expanded) root.style.setProperty('--rest-w', `${restEl.offsetWidth}px`);
  // in words: the state, whose it is, and the limit the dial shows
  const names = data.sessions.filter((s) => (data.lamp === 'failed' ? s.failure : s.state === data.lamp)).map((s) => s.label);
  const label = `${LAMP_LABEL[data.lamp]}${names.length ? `: ${names.join(', ')}` : ''}${lim ? `. ${limitSaid(lim)} at ${lim.percent}%` : ''}`;
  setAttr(lampEl, 'aria-label', label);
  setAttr(footEl, 'aria-label', label);
  setText(listNone, listHint());

  // The panel is kept current while it is shut, so it opens already right.
  renderUsage(now);
  renderList(now);
  // something may have moved under a pointer that has not
  if (pointer) pointAt(pointer.x, pointer.y);
  if (shown) renderPlate(now);
  renderLights();
  renderDial(lim, figures.length > 0);
  breatheTogether();
  watchSeen(now);
  reportLive();

  // Drawn again when something on it is next due to change: open, on the turn
  // of each second; shut, for the figure beside a red lamp, and once a minute
  // while there is a dial, whose arc and colour move with the time.
  clearTimeout(renderTimer);
  let next = null;
  if (expanded) next = 1000 - (held % 1000);
  else if (data.lamp === 'permission') next = held < MIN ? 1000 - (held % 1000) : MIN - (held % MIN);
  else if (figures.length) next = MIN;
  if (next !== null) renderTimer = setTimeout(render, next + 10);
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
  render();
});
window.telltale.onConfig((c) => {
  cfg = Object.assign({}, cfg, c);
  root.style.zoom = cfg.scale;
  render();
});

render();
