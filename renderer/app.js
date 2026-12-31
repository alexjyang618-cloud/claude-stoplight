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
// from one thing to the next at once, like a menu's submenus.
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
const listEl = $('list');
const listNone = $('list-none');
const thumbEl = $('thumb');
const statusEl = $('status');
const footEl = $('foot');
const clockEl = $('clock');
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

// "14:20" today, "Thu 9:00" on another day, as the computer writes the time
function fmtAt(t, now) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

// "40m" / "3h" / "2d" since a figure was read
function fmtAge(ms) {
  const m = Math.floor(ms / MIN);
  if (m < 60) return `${Math.max(1, m)}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// 62M, 453M, 2B: three figures at most, and a decimal only below ten
function fmtTokens(n) {
  if (!(n >= 999.5)) return String(Math.max(0, Math.round(n || 0)));
  const [unit, size] = n >= 999.5e6 ? ['B', 1e9] : n >= 999.5e3 ? ['M', 1e6] : ['K', 1e3];
  const v = n / size;
  return `${v >= 9.95 ? Math.round(v) : Math.round(v * 10) / 10}${unit}`;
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

// What a session is doing, for the second line of its row; and what it is
// asking for, if it is.
function words(s) {
  if (s.wait) {
    const who = s.wait.agent ? ` (${s.wait.agent} agent)` : '';
    if (s.wait.kind === 'plan') return { doing: `Plan to review${who}` };
    if (s.wait.kind === 'question') return { doing: `Question${who}`, ask: s.wait.subject };
    return { doing: `${s.wait.tool ? `Allow ${s.wait.tool}?` : 'Needs your permission'}${who}`, ask: s.wait.subject };
  }
  // (in the middle of a turn, or asked for between two)
  if (s.compacting) return { doing: 'Compacting the conversation' };
  if (s.state === 'working') {
    const n = s.agents.length;
    // stopped, or held up in the call that launched them
    if (n && (s.stopped || s.tool === 'Agent' || s.tool === 'Task')) return { doing: `Waiting for ${plural(n, 'agent')}` };
    return { doing: call(s.tool, s.subject) || 'Thinking', count: n ? plural(n, 'agent') : '' };
  }
  if (s.failure) return { doing: `Stopped: ${s.failure}` };
  const bg = activeBg(s);
  if (bg) return { doing: `${s.unread ? 'Finished' : 'Ready'}, still running ${bg[0]}`, count: bg.length > 1 ? `+${bg.length - 1}` : '' };
  return { doing: s.unread ? 'Finished' : 'Ready' };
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
const MODES = { plan: 'Plan', acceptEdits: 'Accepts edits', auto: 'Auto', dontAsk: 'Does not ask', bypassPermissions: 'Asks for nothing' };

// The state of them all in a word, and since when: the oldest wait, the
// longest turn still running, or how long it has been since anything changed.
function summary() {
  const of = (state) => data.sessions.filter((s) => s.state === state);
  const first = (list) => Math.min(...list.map((s) => s.since));
  const last = (list) => Math.max(...list.map((s) => s.since));
  if (data.lamp === 'permission') {
    const waiting = of('permission');
    const question = waiting.every((s) => s.wait && s.wait.kind === 'question');
    return { word: question ? 'Question' : 'Needs you', since: first(waiting) };
  }
  if (data.lamp === 'failed') return { word: 'Stopped', since: last(data.sessions.filter((s) => s.failure && s.unread)) };
  if (data.lamp === 'working') return { word: 'Working', since: first(of('working')) };
  if (data.lamp === 'ready') {
    const done = data.sessions.filter((s) => s.unread).length;
    const word = done > 1 ? `${done} finished` : done ? 'Finished' : 'Ready';
    return { word, since: last(data.sessions) };
  }
  return { word: 'No sessions', since: null };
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

// The figures of each agent that has any. One agent's are a row each, with how
// each stands against an even pace and when it resets. Two agents' are each
// under its name, two figures to a line, and the rest is on the plate: twice as
// many rows would leave no room for the sessions.
//
// Whose a figure or a session is, is said by a mark: round for Claude's, square
// for Codex's. (Not by a colour. Colour says how much attention something
// wants, and nothing else.)
const AGENTS = { claude: 'Claude', codex: 'Codex' };
const agentName = (id) => (Object.hasOwn(AGENTS, id) ? AGENTS[id] : AGENTS.claude);
const isSquare = (id) => id === 'codex';

const provs = new Map(); // agent -> its part of the usage, and the pieces of it

function makeProv(id) {
  const v = { id, el: el('div', 'prov'), who: el('i', 'who'), head: el('div', 'prov-head'), name: el('span', 'pname'), plan: el('span', 'plan'), body: el('div', 'body'), gauges: new Map(), sig: '' };
  v.el.dataset.id = id;
  v.el.setAttribute('role', 'group');
  v.who.setAttribute('aria-hidden', 'true');
  v.head.append(v.name, v.plan);
  v.el.append(v.who, v.head, v.body);
  return v;
}

// One figure: in a row of its own (with its pace and its reset), or in half a line.
function makeGauge(wide) {
  const g = { row: el('div', wide ? 'gauge' : 'cell'), label: el('span', 'label'), scale: el('span', 'scale'), fill: el('span', 'fill'), over: el('span', 'over'), mark: el('span', 'mark'), val: el('span', 'val'), pace: wide ? el('span', 'pace') : null, rest: wide ? el('span', 'rest') : null };
  g.row.setAttribute('role', 'meter');
  g.row.setAttribute('aria-valuemin', '0');
  g.row.setAttribute('aria-valuemax', '100');
  g.scale.append(g.fill, g.over, g.mark);
  g.row.append(g.label, g.scale, g.val);
  if (wide) g.row.append(g.pace, g.rest);
  return g;
}

// Each figure of one agent as it stands now, for the panel and the plate.
function readings(bars, now) {
  return (bars || []).map((b) => {
    // a window that has reset since it was read starts again from nothing
    const rolled = Boolean(b.resetsAt && now >= b.resetsAt);
    return {
      key: b.key,
      label: b.label,
      percent: rolled ? 0 : b.percent,
      resetsAt: rolled ? null : b.resetsAt,
      asOf: b.asOf || 0,
      stale: !rolled && now - (b.asOf || 0) >= USAGE_STALE_MS,
      // (a spend limit says what has been spent, and of how much)
      spent: !rolled && Number.isFinite(b.usedUsd) && Number.isFinite(b.limitUsd) ? `${fmtUsd(b.usedUsd)} of ${fmtUsd(b.limitUsd)}` : '',
      pace: rolled ? null : Pace.of(b, now),
    };
  });
}

// The agents that have figures, each with them: [{ id, name, plan, list }].
function usageNow(now) {
  return (usage.providers || []).map((p) => ({ id: p.id, name: p.name || agentName(p.id), plan: p.plan || '', list: readings(p.bars, now) })).filter((p) => p.list.length);
}

// Are the figures under their agents' names? With two agents followed they
// are, even when only one has any: whose they are has to be said.
const headed = (all) => all.length > 1 || (data.agents || []).length > 1;

// Against an even pace: a figure (+18% is 18% over it), its colour, and where it
// leads.
function paceWords(r, now) {
  const { pace } = r;
  const more = [];
  if (r.spent) more.push(r.spent);
  if (r.stale) more.push(`As of ${fmtAt(r.asOf, now)}`);
  if (pace && pace.runsOutAt) more.push(`Runs out in ${fmtUntil(pace.runsOutAt, now)}`);
  more.push(r.resetsAt ? `Resets ${fmtAt(r.resetsAt, now)}` : 'Not begun');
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
  const wide = all.length < 2;
  const named = headed(all);
  setText(usageNone, usageHint());
  usageNone.hidden = all.length > 0 || !usageNone.textContent;
  usageEl.hidden = !all.length && usageNone.hidden;
  all.forEach((p, i) => {
    let v = provs.get(p.id);
    if (!v) provs.set(p.id, (v = makeProv(p.id)));
    // (the hint is the first thing in it, and stays there)
    if (usageEl.children[i + 1] !== v.el) usageEl.insertBefore(v.el, usageEl.children[i + 1] || null);
    setClass(v.el, classes('prov', wide ? 'rows' : 'pairs', named && 'named', hot && hot.usage === p.id && 'hot'));
    setClass(v.who, classes('who', isSquare(p.id) && 'sq'));
    v.who.hidden = v.head.hidden = !named;
    setText(v.name, p.name);
    setText(v.plan, p.plan);
    v.el.setAttribute('aria-label', `${p.name} usage`);
    const sig = `${wide}:${p.list.map((r) => r.key).join()}`;
    if (sig !== v.sig) {
      v.sig = sig;
      v.gauges = new Map(p.list.map((r) => [r.key, makeGauge(wide)]));
      v.body.replaceChildren(...[...v.gauges.values()].map((g) => g.row));
    }
    for (const r of p.list) {
      const g = v.gauges.get(r.key);
      const over = Boolean(r.pace && r.pace.state === 'over');
      const w = paceWords(r, now);
      const near = r.percent >= RED_PERCENT ? 'gone-red' : r.percent >= AMBER_PERCENT && over ? 'near' : '';
      setClass(g.row, classes(wide ? 'gauge' : 'cell', near, r.stale && 'stale'));
      setText(g.label, r.label);
      setText(g.val, `${r.percent}%`);
      g.fill.style.width = `${Math.min(100, r.percent)}%`;
      g.over.hidden = !over;
      if (over) {
        g.over.style.left = `${r.pace.expected}%`;
        g.over.style.width = `${Math.min(100, r.percent) - r.pace.expected}%`;
      }
      g.mark.hidden = !r.pace;
      if (r.pace) g.mark.style.left = `round(${r.pace.expected}%, 1px)`;
      if (wide) {
        setText(g.rest, r.stale ? `${fmtAge(now - r.asOf)} ago` : r.resetsAt ? fmtUntil(r.resetsAt, now) : '');
        setText(g.pace, w.short);
        setClass(g.pace, w.cls);
      }
      g.row.setAttribute('aria-label', `${named ? `${p.name} ` : ''}${r.label} usage`);
      g.row.setAttribute('aria-valuenow', String(r.percent));
      g.row.setAttribute('aria-valuetext', classes(`${r.percent}%`, w.said));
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

function makeRow(id) {
  const r = { row: el('div', 'row'), drop: el('span', 'drop'), dot: el('span', 'dot'), name: el('span', 'name'), time: el('span', 'time'), doing: el('span', 'doing'), count: el('span', 'count'), ask: el('span', 'ask') };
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
  r.row.append(r.dot, r.name, r.time, r.doing, r.count, r.ask, r.acts, r.drop);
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
    } else if (e.target === r.drop) window.telltale.remove(id);
    else window.telltale.focusSession(id);
  });
  r.row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!gone.has(id)) window.telltale.sessionMenu(id);
  });
  return r;
}

let quietUntil = 0; // see SETTLE_MS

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

function renderList(now) {
  const byId = new Map(data.sessions.map((s) => [s.id, s]));
  for (const [id, label] of gone) {
    if (byId.has(id)) gone.delete(id); // put to use again
    else byId.set(id, { id, label, gone: true });
  }
  for (const [id, note] of notes) if (now >= note.until) notes.delete(id);
  // Most urgent first, but not while the pointer or the keyboard is on the
  // list: a row must not change places as it is about to be clicked. A new one
  // goes to the far end till then.
  // (a row moved in the list would also drop the keyboard it has)
  if ((hot && hot.id) || gone.size || listEl.contains(document.activeElement)) order = order.filter((id) => byId.has(id)).concat([...byId.keys()].filter((id) => !order.includes(id)));
  else order = [...byId.keys()];

  order.forEach((id, i) => {
    const s = byId.get(id);
    let r = rows.get(id);
    if (!r) rows.set(id, (r = makeRow(id)));
    if (s.gone) {
      setClass(r.row, classes('row', 'gone', isHot(id) && 'hot'));
      setText(r.name, s.label);
      setText(r.time, '');
      setText(r.doing, 'Removed. Click to undo');
      setText(r.count, '');
      r.ask.hidden = r.acts.hidden = true;
      r.up = null;
      if (listEl.children[i] !== r.row) listEl.insertBefore(r.row, listEl.children[i] || null);
      return;
    }
    const w = words(s);
    if (notes.has(id)) Object.assign(w, { doing: notes.get(id).text, count: '' });
    const ask = w.ask ? unbroken(w.ask) : '';
    const state = s.wait ? 'permission' : s.failure && s.unread ? 'failed' : s.state;
    setClass(r.row, classes('row', `is-${state}`, s.unread && 'unread', isHot(id) && 'hot'));
    setClass(r.dot, classes('dot', isSquare(s.provider) && 'sq'));
    setText(r.name, s.label);
    setText(r.time, fmtDur(now - s.since));
    setText(r.doing, w.doing);
    // a context nearly full is worth a word before it is compacted
    setText(r.count, w.count || (s.context && s.context.percent >= FULL_PERCENT ? `${s.context.percent}% full` : ''));
    r.ask.hidden = !ask;
    setText(r.ask, ask);
    // it can be answered here, if all of it can be read here
    const open = s.wait && s.wait.ask && !s.wait.more ? s.wait.ask : null;
    if (!open || !expanded) r.up = null;
    else if (!r.up || r.up.ask !== open) r.up = { ask: open, since: now };
    r.acts.hidden = !open;
    // the yes that holds from now on, when its agent has a rule to offer for it
    r.ever.hidden = !(open && s.wait.always);
    if (listEl.children[i] !== r.row) listEl.insertBefore(r.row, listEl.children[i] || null);
  });
  for (const [id, r] of rows) {
    if (byId.has(id)) continue;
    r.row.remove();
    rows.delete(id);
  }
  listEl.hidden = !order.length;
  listNone.hidden = order.length > 0;
  // as many whole rows as there is room for; the rest are scrolled to
  const room = G.PANEL_H - (usageEl.hidden ? 0 : usageEl.offsetHeight) - G.FOOT - 2;
  let tall = 0;
  for (const row of listEl.children) {
    if (tall && tall + row.offsetHeight > room) break;
    tall += row.offsetHeight;
  }
  listEl.style.maxHeight = `${tall + 2}px`; // (its two rules)
  // A button that has moved since it was last drawn (a row above it has gone,
  // or changed its height) is one the pointer did not go to: it has to be in
  // sight, where it now is, for a moment before it takes an answer.
  for (const r of rows.values()) {
    if (!r.up) continue;
    const at = Math.round(r.yes.getBoundingClientRect().top);
    if (r.up.at !== undefined && r.up.at !== at) r.up.since = now;
    r.up.at = at;
  }
  // shut, it goes back to the lamp's end, so it always opens on the most urgent
  if (!expanded) listEl.scrollTop = 0;
  drawThumb();
}

// Where in the list the panel is, when there is more of it than shows. Drawn
// over the edge of the rows rather than beside them, so they keep their width.
function drawThumb() {
  const { scrollHeight: all, clientHeight: part, scrollTop } = listEl;
  thumbEl.hidden = listEl.hidden || all <= part + 1;
  if (thumbEl.hidden) return;
  // (a list that runs upwards counts its scrolling down from nothing)
  const past = cfg.corner[0] === 'b' ? all - part + scrollTop : scrollTop;
  thumbEl.style.top = `${listEl.offsetTop + 1 + (past / all) * part}px`;
  thumbEl.style.height = `${(part / all) * part}px`;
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
  // another row is under the pointer now, and the buttons have moved with theirs
  for (const r of rows.values()) if (r.up) Object.assign(r.up, { since: now, at: undefined });
  if (pointer) pointAt(pointer.x, pointer.y);
  if (shown) renderPlate(now);
});

function reportSeen() {
  const now = Date.now();
  const ids = [...inView].filter(([, since]) => now - since >= SEEN_MS).map(([id]) => id);
  inView.clear();
  if (ids.length) window.telltale.seen(ids);
}

// ----------------------------------------------------------------- the plate

// What the pointer (or the keyboard) is on: { id } for a session's row,
// { usage } for an agent's usage figures (which agent's), { foot: true } for
// the state in the foot, or null.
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
  if (!same(was, shown)) plate.scrollTop = 0;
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

function section(...children) {
  const s = el('section');
  s.append(...children.filter(Boolean));
  return s;
}

// a line that says what the lines under it are, with a figure at its far end
function head(text, right) {
  const e = el('div', 'head');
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

function sessionPlate(s, now) {
  const out = [];
  const r = rows.get(s.id);
  const w = words(s);
  // What the yes that holds from now on would add: first, and all of it, so
  // that it is in sight, to its last word, whenever its button is.
  if (s.wait && s.wait.always && !s.wait.more) out.push(section(head('Always allow'), el('div', 'whole', unbroken(s.wait.always))));
  // what it is asking for: which tool and whose, when the row had no room for
  // all of that, and then all of it, when there is more than the row shows
  if (s.wait && r && r.doing.scrollWidth > r.doing.clientWidth) out.push(section(el('div', 'full', w.doing)));
  const full = s.wait && (s.wait.full || s.wait.subject);
  if (s.wait && r && (s.wait.more || (full && (full !== s.wait.subject || r.ask.scrollHeight > r.ask.clientHeight + 1)))) {
    // (why it has no buttons comes first: the rest may run to pages)
    out.push(section(s.wait.more && el('div', 'note', 'Too long to show in full. Answer it in its own window.'), full && el('div', 'whole', unbroken(full))));
  }
  // the call it is on, in full, and how long that has taken
  if (!s.wait && s.state === 'working' && !s.compacting && s.tool && !(s.stopped && s.agents.length)) {
    out.push(section(item(s.tool, s.toolSince ? fmtDur(now - s.toolSince) : ''), s.subject && el('div', 'full sub', unbroken(s.subject))));
  }
  if (s.agents.length) {
    const most = 6;
    const list = s.agents.slice(0, most).map((a) => {
      const doing = a.waiting ? 'Needs you' : call(a.tool, a.subject) || 'Thinking';
      return item(a.what || a.type, fmtDur(now - a.since), a.what && !a.waiting ? `${a.type} \u00b7 ${doing}` : doing, a.waiting ? 'waiting' : '');
    });
    if (s.agents.length > most) list.push(el('div', 'item note', `and ${s.agents.length - most} more`));
    out.push(section(...list));
  }
  // what it was asked, and how it answered: what tells one session from the next
  if (s.asked) out.push(section(head('You asked'), el('div', 'full few', s.asked)));
  if (s.said && s.state === 'ready' && !s.failure) {
    out.push(section(head(`${agentName(s.provider)} said`, s.turnMs >= MIN ? `after ${fmtDur(s.turnMs)}` : ''), el('div', 'full few', s.said)));
  }
  const c = s.context;
  if (c && (c.model || c.tokens || c.percent !== null)) {
    const known = c.percent !== null && c.percent !== undefined;
    const e = item(c.model || 'Context', known ? `${c.percent}% full` : c.tokens ? `${fmtTokens(c.tokens)} tokens` : '');
    if (known) {
      const scale = el('div', 'scale');
      const fill = el('span', 'fill');
      fill.style.width = `${c.percent}%`;
      scale.append(fill);
      e.append(scale);
    }
    out.push(section(e));
  }
  // the session in figures: what there are any of
  const about = [];
  if (s.tokens) about.push(['Tokens', fmtTokens(s.tokens)]);
  if (Number.isFinite(s.cost) && s.cost > 0) about.push(['Cost', fmtUsd(s.cost)]);
  if (s.added || s.removed) about.push(['Lines', `+${s.added || 0} \u2212${s.removed || 0}`]);
  if (s.mode && Object.hasOwn(MODES, s.mode)) about.push(['Mode', MODES[s.mode]]);
  if (s.branch) about.push(['Branch', s.branch]);
  if (about.length) out.push(section(figures(about)));
  if (s.bg) out.push(section(head('In the background'), ...s.bg.slice(0, 5).map((b) => el('div', 'full', unbroken(b)))));
  out.push(section(el('div', 'note full', s.cwd || 'Folder not known')));
  return out;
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
  return section(head('Tokens a day', `${fmtTokens(most)} at most`), bars, axis);
}

// Beside an agent's figures: each in words, and what its sessions have used.
function usagePlate(now, id) {
  const out = [];
  const all = usageNow(now);
  const p = all.find((x) => x.id === id);
  const list = p ? p.list : [];
  // its own tokens and sessions; with one agent followed, those are all there are
  const mine = (activity.ready && activity.providers && activity.providers[id]) || ((data.agents || []).length > 1 ? {} : activity);
  if (list.length) {
    out.push(
      section(
        headed(all) && head(p.name, p.plan),
        ...list.map((r) => {
          const w = paceWords(r, now);
          const e = item(r.label, w.short, w.more);
          if (w.short) e.querySelector('.top > :last-child').className = w.cls;
          return e;
        })
      )
    );
  }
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
  out.push(section(table));
  if (activity.ready && Array.isArray(mine.days) && mine.days.length) out.push(dayBars(mine.days));
  // which models the week's tokens went to, when it was more than one
  const models = (activity.ready && mine.models) || [];
  if (models.length > 1) {
    const all = models.reduce((sum, m) => sum + m.tokens, 0);
    out.push(section(head('By model, 7 days'), figures(models.map((m) => [m.name, fmtTokens(m.tokens), `${Math.round((m.tokens / all) * 100)}%`]))));
  }
  return out.filter(Boolean);
}

// The day's work, beside the state in the foot: the turns finished, how long
// they took, how often the user was waited for; the week; and where the week's
// tokens went.
function todayPlate() {
  const out = [];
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
  out.push(section(head('Today'), figures(rowsOf(work.today || {}, activity.ready && activity.today ? activity.today.tokens : null))));
  out.push(section(head('Last 7 days'), figures(rowsOf(work.week || {}, activity.ready && week ? week.tokens : null))));
  // whose the week's tokens were, when they were more than one agent's
  const whose = Object.entries((activity.ready && activity.providers) || {})
    .map(([id, a]) => [agentName(id), ((a.windows || []).find((x) => x.key === '7d') || {}).tokens || 0])
    .filter(([, tokens]) => tokens > 0);
  if (whose.length > 1) out.push(section(head('By agent, 7 days'), figures(whose.map(([name, tokens]) => [name, fmtTokens(tokens)]))));
  const projects = (activity.ready && activity.projects) || [];
  if (projects.length) out.push(section(head('By project, 7 days'), figures(projects.map((p) => [p.name, fmtTokens(p.tokens)]))));
  return out;
}

let plateKey = '';

function renderPlate(now) {
  const s = shown && shown.id ? data.sessions.find((x) => x.id === shown.id) : null;
  if (!shown || (shown.id && !s)) {
    if (!shown || !gone.has(shown.id)) shown = null;
    plate.hidden = true;
    plateKey = '';
    return;
  }
  // (an agent whose figures have gone has nothing to be beside)
  if (shown.usage && !provs.has(shown.usage)) {
    shown = null;
    plate.hidden = true;
    plateKey = '';
    return;
  }
  const parts = s ? sessionPlate(s, now) : shown.usage ? usagePlate(now, shown.usage) : todayPlate();
  for (let i = parts.length - 1; i >= 0; i--) if (!parts[i]) parts.splice(i, 1);
  const key = parts.map((p) => p.outerHTML).join('');
  if (key !== plateKey) {
    plateKey = key;
    plate.replaceChildren(...parts);
  }
  plate.hidden = false;
  // level with what it is about, but never past either end of the panel
  // (offsets are in the page's own units, whatever the widget's size)
  const about = s ? rows.get(s.id).row : shown.usage ? provs.get(shown.usage).el : footEl;
  const top = panel.offsetTop + about.offsetTop - (s ? listEl.scrollTop : 0);
  const lowest = panel.offsetTop + panel.offsetHeight - plate.offsetHeight;
  const highest = cfg.corner[0] === 'b' ? G.WINDOW_H - G.MARGIN - G.PANEL_H : G.MARGIN;
  const furthest = cfg.corner[0] === 'b' ? lowest : G.MARGIN + G.PANEL_H - plate.offsetHeight;
  plate.style.top = `${Math.max(highest, Math.min(top, furthest))}px`;
}

// ------------------------------------------------------------- pointer, keys

// Where the pointer is, in window px: from main, which sees it everywhere, and
// from the page's own events, which are quicker where there are any.
let pointer = null; // where it last was, while it is what decides
function pointAt(x, y) {
  if (!expanded) return;
  pointer = { x, y };
  const at = document.elementFromPoint(x, y);
  // Reading the plate: it stays. (On its way there the pointer crossed the gap
  // beside the panel, which is nothing, and that began to shut it.)
  if (at && at.closest('#plate')) {
    if (shown) setHot(shown);
    return;
  }
  const row = at && at.closest('.row');
  const prov = at && at.closest('.prov');
  setHot(row ? { id: row.dataset.id } : prov ? { usage: prov.dataset.id } : at && at.closest('#foot') ? { foot: true } : null);
}
window.telltale.onPointer(({ x, y }) => pointAt(x, y));
window.addEventListener('pointermove', (e) => pointAt(e.clientX, e.clientY));

listEl.addEventListener('focusin', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  pointer = null; // the keyboard has it now
  setHot({ id: row.dataset.id });
});

document.addEventListener('keydown', (e) => {
  if (!expanded) return;
  if (e.key === 'Escape') {
    setExpanded(false);
    return;
  }
  const row = document.activeElement && document.activeElement.closest('.row');
  if (document.activeElement.classList.contains('act') && (e.key === 'Enter' || e.key === ' ')) return; // its own click
  if (row && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    row.click();
  } else if (row && e.key === 'Delete') {
    e.preventDefault();
    if (!gone.has(row.dataset.id)) window.telltale.remove(row.dataset.id);
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const list = [...listEl.children];
    if (!list.length) return;
    // up is up on the screen: the list runs upwards from a lamp at the bottom
    const step = (e.key === 'ArrowDown') === (cfg.corner[0] === 't') ? 1 : -1;
    const next = row ? list.indexOf(row) + step : 0;
    list[Math.max(0, Math.min(list.length - 1, next))].focus();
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

function setExpanded(next, pin) {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  openTimer = closeTimer = null;
  pinned = Boolean(next && pin);
  if (next !== expanded) {
    if (!next) {
      reportSeen();
      gone.clear();
      setHot(null);
      show(null);
      if (document.activeElement) document.activeElement.blur();
    }
    expanded = next;
    panel.inert = !expanded; // shut, its rows are out of the keyboard's reach too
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

// At rest the lamp is one light, the most urgent of the sessions. Opened, the
// light spreads into a ring, and inside it there is a light for each session:
// in its colour, and in its agent's shape. So the opened lamp says at a glance
// what the list says row by row, the rows out of sight included.
const SVG = 'http://www.w3.org/2000/svg';
const lightsEl = $('lights');
let lightsKey = '';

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
      // (those at work breathe, each in its own time)
      e.style.animationDelay = `${-((i * 370) % 1600)}ms`;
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

// A light that blinks once a wait is urgent. (The hand that goes round it while
// an agent works is in style.css.)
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
  return on.length ? 'Sessions appear here when Claude Code starts' : 'Neither Claude Code nor Codex was found on this computer';
}

let renderTimer = null;

function render() {
  const now = Date.now();
  const sum = summary();
  const held = sum.since === null ? 0 : Math.max(0, now - sum.since);
  const urgent = data.lamp === 'permission' && held >= URGENT_MS;
  const idle = data.lamp === 'ready' || data.lamp === 'off';
  setClass(
    root,
    classes(
      cfg.corner[1],
      cfg.corner[0],
      `lamp-${data.lamp}`,
      urgent && 'urgent',
      idle && cfg.dimIdle && 'dim',
      expanded && 'open',
      root.classList.contains('blink') && 'blink'
    )
  );
  setBlink(urgent && !expanded && !stillness.matches);

  // at rest: how long you have been waited for, or that something is done
  const done = data.sessions.filter((s) => s.unread).length;
  const word =
    data.lamp === 'permission' ? fmtClock(held) : data.lamp === 'failed' ? 'Stopped' : done ? (done > 1 ? `${done} done` : 'Done') : '';
  setText(wordEl, word);
  restEl.classList.toggle('said', Boolean(word));
  if (!expanded) root.style.setProperty('--rest-w', `${restEl.offsetWidth}px`);
  const names = data.sessions.filter((s) => (data.lamp === 'failed' ? s.failure : s.state === data.lamp)).map((s) => s.label);
  lampEl.setAttribute('aria-label', `${LAMP_LABEL[data.lamp]}${names.length ? `: ${names.join(', ')}` : ''}`);
  setText(listNone, listHint());

  // The panel is kept current while it is shut, so it opens already right.
  setText(statusEl, sum.word);
  setText(clockEl, sum.since === null ? '' : fmtClock(held));
  renderUsage(now);
  renderList(now);
  // something may have moved under a pointer that has not
  if (pointer) pointAt(pointer.x, pointer.y);
  if (shown) renderPlate(now);
  renderLights();
  watchSeen(now);
  reportLive();

  // Drawn again when something on it is next due to change: open, on the turn
  // of each second; shut, only for the figure beside a red lamp.
  clearTimeout(renderTimer);
  let next = null;
  if (expanded) next = 1000 - (held % 1000);
  else if (data.lamp === 'permission') next = held < MIN ? 1000 - (held % 1000) : MIN - (held % MIN);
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
