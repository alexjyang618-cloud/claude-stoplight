// Notifications about plan usage: a limit is nearly used up, or one that was
// has reset.
//
// The figures are lib/usage.js's, and lib/codex-usage.js's. What is kept here, per figure, is which
// window it was last seen in, how high it got there, and the highest mark
// already announced, so that each mark is said once per window and a restart
// says nothing twice. main.js shows what this file returns.
//
// One more thing is kept with a window: that the line beside the resting lamp,
// which says for how long a limit is used up, has been looked at (`looked`).
// From then on the widget shows a timer in its place (renderer/page.js:
// timed), and a restart must not say the line again; the next window does.
//
// Nothing here keeps a timer or shows anything, so all of it can be tested.

// (reset times this close are the same window: the one measure for the
// figures and for what is said of them, so that a reset time the figures take
// for the same window put right is never a new window to be warned of again)
const { SAME_WINDOW_MS } = require('./usage');

const MIN = 60 * 1000;

const MARKS = [80, 95]; // percent used at which a limit is worth a word
const SPENT = 90; // one that got this far is worth saying has reset
const FRESH_MS = 15 * MIN; // a figure older than this says nothing about now
const LATE_MS = 6 * 60 * MIN; // a reset this long ago is no longer news

const NAMES = { session: '5-hour limit', daily: 'daily limit', weekly: 'weekly limit', monthly: 'monthly limit', annual: 'yearly limit', spend: 'spend limit' };

// What a limit is called: by its window, or by the model it is for; a further
// one by its name, with its window where it says it (`title`). `who` ("Claude",
// "Codex") goes first when there is more than one whose it could be.
function nameOf(r) {
  const name = NAMES[r.key] || (r.key === 'model' ? `weekly ${r.label} limit` : `${r.title || r.label} limit`);
  return r.who ? `${r.who} ${name}` : name;
}

const capital = (s) => s[0].toUpperCase() + s.slice(1);

// "40m", "3h 20m", "2d 4h"
function until(ms) {
  const m = Math.max(1, Math.ceil(ms / MIN));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

function createMemory() {
  return {}; // key -> { name, window, peak, told, looked }, for as long as its window is open
}

// Whose a figure remembered under this name is: Codex's say so in the name.
const agentOf = (id) => (id.startsWith('codex:') ? 'codex' : 'claude');

// readings: the figures, as a list or by key ({ key, label, title, percent,
// resetsAt, asOf }, and for one that is not Claude's, { id, who }: what it is remembered
// under, and whose it is). memory is brought up to date in place. followed: the
// agents there is to be news of. Returns { list, next, changed }:
//   list  the notifications to show now: { key, kind: 'near' | 'reset', title, body }
//   next  when to look again with nothing new read (a window that was nearly
//         used up is due to reset), or null
function check(readings, memory, now, followed = ['claude', 'codex']) {
  const list = [];
  let next = null;
  let changed = false;
  const keep = (key, m) => {
    memory[key] = m;
    changed = true;
  };

  // what has been read lately enough to say anything about now
  const read = Object.values(readings || {}).filter((r) => r && Number.isFinite(r.percent) && now - r.asOf <= FRESH_MS);
  const ahead = new Map(read.filter((r) => r.resetsAt > now).map((r) => [r.id || r.key, r.resetsAt]));

  // A window that was nearly used up has reset: by the clock, whether or not
  // anything has been read since. That is when the news is wanted.
  for (const [key, m] of Object.entries(memory)) {
    if (!m || !m.window) continue;
    // of an agent no longer followed there is nothing to say, now or later
    if (!followed.includes(agentOf(key))) {
      if (m.peak) keep(key, Object.assign(m, { peak: 0 }));
      continue;
    }
    // a reset time put back a little has not come: the window is still open
    const put = ahead.get(key);
    if (now >= m.window && put && put - m.window <= SAME_WINDOW_MS) keep(key, Object.assign(m, { window: put }));
    if (now < m.window) {
      if (m.peak >= SPENT) next = next === null ? m.window : Math.min(next, m.window);
      continue;
    }
    if (m.peak >= SPENT && now - m.window < LATE_MS) {
      list.push({ key, kind: 'reset', title: `${capital(m.name)} has reset`, body: `You had used ${m.peak}% of it.` });
    }
    // Nothing is kept of a window that is over: the next figure of the limit
    // starts afresh, as one first seen does, and a limit that is never read
    // again (the names the services give them change) leaves nothing behind.
    delete memory[key];
    changed = true;
  }

  for (const r of read) {
    // (one whose reset time has passed describes the window before this one.
    // Without a reset time there is no window to speak of, save for a spend
    // limit, which may be given none.)
    if (r.resetsAt ? r.resetsAt <= now : r.key !== 'spend') continue;
    const name = nameOf(r);
    const id = r.id || r.key;
    const mark = MARKS.filter((x) => r.percent >= x).pop() || 0;
    let m = memory[id];
    if (m && m.window && r.resetsAt && Math.abs(m.window - r.resetsAt) > SAME_WINDOW_MS) m = null;
    if (!m) {
      if (!r.resetsAt && !mark) continue;
      m = { name, window: r.resetsAt || null, peak: 0, told: 0 };
      keep(id, m);
    }
    const window = r.resetsAt || m.window;
    if (r.percent > m.peak || m.name !== name || m.window !== window) keep(id, Object.assign(m, { name, window, peak: Math.max(m.peak, r.percent) }));
    // with no window to end it, back under the first mark is a fresh start
    if (!window && !mark && m.told) keep(id, Object.assign(m, { peak: r.percent, told: 0 }));
    if (mark > m.told) {
      keep(id, Object.assign(m, { told: mark }));
      const left = r.percent >= 100 ? '' : `${100 - r.percent}% is left.`;
      const when = r.resetsAt ? `It resets in ${until(r.resetsAt - now)}.` : '';
      list.push({ key: id, kind: 'near', title: `${capital(name)}: ${r.percent}% used`, body: [left, when].filter(Boolean).join(' ') || 'None of it is left.' });
    }
    if (window && m.peak >= SPENT) next = next === null ? window : Math.min(next, window);
  }
  // A limit that is used up stays so until it resets, however long ago that was
  // read (renderer/pace.js: stale), and its line is shown for as long. Where it
  // was read too long ago to say anything of, its window is remembered all the
  // same, for whether the line has been looked at to be kept with; how high it
  // got is not, so that nothing is said of it here, now or when it resets.
  for (const r of Object.values(readings || {})) {
    if (!r || !(r.percent >= 100) || !(r.resetsAt > now) || now - r.asOf <= FRESH_MS) continue;
    const id = r.id || r.key;
    const m = memory[id];
    if (!m || (m.window && Math.abs(m.window - r.resetsAt) > SAME_WINDOW_MS)) keep(id, { name: nameOf(r), window: r.resetsAt, peak: 0, told: 0 });
    // (one remembered with no window, as a spend limit may be, is given this
    // one, as a figure read lately would give it: what was said of it stands)
    else if (!m.window) {
      keep(id, Object.assign(m, { window: r.resetsAt }));
      // (and with it a time to look again, where it got far enough for its
      // reset to be worth saying: the look above, which gives that for every
      // window remembered, came before this one was)
      if (m.peak >= SPENT) next = next === null ? r.resetsAt : Math.min(next, r.resetsAt);
    }
  }
  return { list, next, changed };
}

// Has the wait for this figure's reset been looked at, in the window that ends
// at `resetsAt`?
function looked(memory, id, resetsAt) {
  const m = memory[id];
  return Boolean(m && m.looked && m.window && resetsAt && Math.abs(m.window - resetsAt) <= SAME_WINDOW_MS);
}

// It has been, now. Returns whether that is news to the memory. (Kept only
// with a window that is already remembered, which one that is used up is, by
// check: what is kept of a window is not made up here.)
function look(memory, id, resetsAt) {
  const m = memory[id];
  if (!m || m.looked || !m.window || !resetsAt || Math.abs(m.window - resetsAt) > SAME_WINDOW_MS) return false;
  m.looked = true;
  return true;
}

// A limit that is no more (another plan, a model's own limit withdrawn) has no
// reset coming: how near it got is nothing to tell of when its old window
// ends. `held`: what every limit there is still a figure of is remembered
// under, however old the figure. Of one not among them, how high it got is
// forgotten. What was said of it is kept, so that a figure gone for a moment
// and back in the same window says nothing twice. (An agent that is not
// followed has no figures passed at all, and that is check's to see to.)
// Returns true when anything changed.
function retire(memory, held, followed = ['claude', 'codex']) {
  const there = new Set(held);
  let changed = false;
  for (const [key, m] of Object.entries(memory)) {
    if (!m || !m.peak || there.has(key) || !followed.includes(agentOf(key))) continue;
    m.peak = 0;
    changed = true;
  }
  return changed;
}

function restore(saved) {
  const memory = createMemory();
  if (!saved || typeof saved !== 'object') return memory;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  for (const [key, m] of Object.entries(saved)) {
    if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !/^[\w.:-]{1,64}$/.test(key)) continue;
    const kept = { name: m.name.slice(0, 48), window: num(m.window) || null, peak: Math.min(100, num(m.peak)), told: Math.min(100, num(m.told)) };
    // (of a window only: without one there is nothing it was looked at in)
    if (m.looked === true && kept.window) kept.looked = true;
    // (one that says nothing is not brought back: older versions kept one for every window that had ended)
    if (kept.window || kept.peak || kept.told) memory[key] = kept;
  }
  return memory;
}

module.exports = { MARKS, SPENT, FRESH_MS, LATE_MS, until, createMemory, check, looked, look, retire, restore };
