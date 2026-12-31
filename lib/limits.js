// Notifications about plan usage: a limit is nearly used up, or one that was
// has reset.
//
// The figures are lib/usage.js's, and lib/codex-usage.js's. What is kept here, per figure, is which
// window it was last seen in, how high it got there, and the highest mark
// already announced, so that each mark is said once per window and a restart
// says nothing twice. main.js shows what this file returns.
//
// Nothing here keeps a timer or shows anything, so all of it can be tested.

const MIN = 60 * 1000;

const MARKS = [80, 95]; // percent used at which a limit is worth a word
const SPENT = 90; // one that got this far is worth saying has reset
const SAME_WINDOW_MS = 5 * MIN; // reset times this close are the same window
const FRESH_MS = 15 * MIN; // a figure older than this says nothing about now
const LATE_MS = 6 * 60 * MIN; // a reset this long ago is no longer news

const NAMES = { session: '5-hour limit', daily: 'daily limit', weekly: 'weekly limit', monthly: 'monthly limit', annual: 'yearly limit', spend: 'spend limit' };

// What a limit is called: by its window, or by the model it is for. `who`
// ("Claude", "Codex") goes first when there is more than one whose it could be.
function nameOf(r) {
  const name = NAMES[r.key] || (r.key === 'model' ? `weekly ${r.label} limit` : `${r.label} limit`);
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
  return {}; // key -> { name, window, peak, told }
}

// readings: the figures, as a list or by key ({ key, label, percent, resetsAt,
// asOf }, and for one that is not Claude's, { id, who }: what it is remembered
// under, and whose it is). memory is brought up to date in place. Returns
// { list, next, changed }:
//   list  the notifications to show now: { key, kind: 'near' | 'reset', title, body }
//   next  when to look again with nothing new read (a window that was nearly
//         used up is due to reset), or null
function check(readings, memory, now) {
  const list = [];
  let next = null;
  let changed = false;
  const keep = (key, m) => {
    memory[key] = m;
    changed = true;
  };

  // A window that was nearly used up has reset: by the clock, whether or not
  // anything has been read since. That is when the news is wanted.
  for (const [key, m] of Object.entries(memory)) {
    if (!m || !m.window) continue;
    if (now < m.window) {
      if (m.peak >= SPENT) next = next === null ? m.window : Math.min(next, m.window);
      continue;
    }
    if (m.peak >= SPENT && now - m.window < LATE_MS) {
      list.push({ key, kind: 'reset', title: `${capital(m.name)} has reset`, body: `You had used ${m.peak}% of it.` });
    }
    keep(key, { name: m.name, window: null, peak: 0, told: 0 });
  }

  for (const r of Object.values(readings || {})) {
    if (!r || !Number.isFinite(r.percent) || now - r.asOf > FRESH_MS) continue;
    // (one whose reset time has passed describes the window before this one)
    if (!r.resetsAt || r.resetsAt <= now) continue;
    const name = nameOf(r);
    const id = r.id || r.key;
    let m = memory[id];
    if (!m || !m.window || Math.abs(m.window - r.resetsAt) > SAME_WINDOW_MS) {
      m = { name, window: r.resetsAt, peak: 0, told: 0 };
      keep(id, m);
    }
    if (r.percent > m.peak || m.name !== name || m.window !== r.resetsAt) keep(id, Object.assign(m, { name, window: r.resetsAt, peak: Math.max(m.peak, r.percent) }));
    const mark = MARKS.filter((x) => r.percent >= x).pop() || 0;
    if (mark > m.told) {
      keep(id, Object.assign(m, { told: mark }));
      list.push({
        key: id,
        kind: 'near',
        title: `${capital(name)}: ${r.percent}% used`,
        body: r.percent >= 100 ? `It resets in ${until(r.resetsAt - now)}.` : `${100 - r.percent}% is left. It resets in ${until(r.resetsAt - now)}.`,
      });
    }
    if (m.peak >= SPENT) next = next === null ? m.window : Math.min(next, m.window);
  }
  return { list, next, changed };
}

function restore(saved) {
  const memory = createMemory();
  if (!saved || typeof saved !== 'object') return memory;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  for (const [key, m] of Object.entries(saved)) {
    if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !/^[\w.:-]{1,64}$/.test(key)) continue;
    memory[key] = { name: m.name.slice(0, 48), window: num(m.window) || null, peak: Math.min(100, num(m.peak)), told: Math.min(100, num(m.told)) };
  }
  return memory;
}

module.exports = { MARKS, SPENT, FRESH_MS, LATE_MS, createMemory, check, restore };
