// The day's work in a few figures: how many turns Claude finished, how long it
// worked on them, how often it had to wait for the user and for how long.
//
// lib/sessions.js says what each session is doing; main.js tells this file
// when a session's state has changed, and this file works out what, if
// anything, that adds to the day. A day is the computer's own calendar day.
// Only counts and durations are kept: no names, folders or commands.
//
// Nothing here reads a file or keeps a timer, so all of it can be tested.
const { allWaits } = require('./sessions');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 60;
const TURN_MAX_MS = 24 * 60 * 60 * 1000; // a turn or a wait said to be longer is a clock's mistake
const VERSION = 1;

const blankDay = () => ({ turns: 0, workMs: 0, waits: 0, waitMs: 0, errors: 0 });

function createState() {
  return { days: {} }; // 'YYYY-MM-DD' -> blankDay()
}

// the calendar day an instant falls in, as the computer counts days
function dayKey(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

function dayOf(state, ms, key = dayKey) {
  const k = key(ms);
  if (!state.days[k]) state.days[k] = blankDay();
  return state.days[k];
}

const span = (ms) => (Number.isFinite(ms) && ms > 0 ? Math.min(ms, TURN_MAX_MS) : 0);

// What a session looked like before something happened to it, for seeing
// afterwards what that was. `s` is lib/sessions.js's, or null for none.
function mark(s) {
  return s ? { unreadAt: s.unreadAt, failure: s.failure, waits: allWaits(s) } : null;
}

// A session went from `before` (a mark, or null) to `s`. Returns true when
// that added something to the day.
//
//  - A turn has ended (unreadAt is new): one more turn, or one more error, and
//    however long it ran.
//  - Something it was waiting on the user for is over: one more wait for each.
//    The time is that in which there was any, so what two have in common is
//    counted once: when the oldest is over, up to where the next began.
function note(state, before, s, now, key = dayKey) {
  let changed = false;
  const had = before ? before.waits : [];
  const has = s ? allWaits(s) : [];
  const over = had.filter((w) => !has.includes(w));
  if (over.length) {
    const day = dayOf(state, now, key);
    const oldest = (list) => Math.min(...list.map((w) => w.since));
    day.waits += over.length;
    day.waitMs += span(Math.min(now, oldest(has)) - oldest(had));
    changed = true;
  }
  if (s && s.unreadAt && (!before || before.unreadAt !== s.unreadAt) && s.unreadAt <= now && now - s.unreadAt < 60 * 1000) {
    const day = dayOf(state, now, key);
    // (one that had already stopped on an error, and whose last subagent has
    // now ended, has not stopped on another)
    if (s.failure) day.errors += before && before.failure ? 0 : 1;
    else {
      day.turns += 1;
      day.workMs += span(s.turnMs);
    }
    changed = true;
  }
  return changed;
}

// What the widget shows: today, and the seven days that end with it.
function summary(state, now, key = dayKey) {
  const add = (a, b) => {
    for (const k of Object.keys(a)) a[k] += (b && b[k]) || 0;
    return a;
  };
  const today = add(blankDay(), state.days[key(now)]);
  const week = blankDay();
  const seen = new Set();
  // (by the calendar: a day may be 23 or 25 hours long, so noon is stepped from)
  const noon = new Date(now);
  noon.setHours(12, 0, 0, 0);
  for (let i = 0; i < 7; i++) {
    const k = key(noon.getTime() - i * DAY);
    if (seen.has(k)) continue;
    seen.add(k);
    add(week, state.days[k]);
  }
  return { today, week };
}

function prune(state, now, key = dayKey) {
  const oldest = key(now - KEEP_DAYS * DAY);
  let changed = false;
  for (const k of Object.keys(state.days)) {
    if (k < oldest) {
      delete state.days[k];
      changed = true;
    }
  }
  return changed;
}

function serialize(state) {
  return { version: VERSION, days: state.days };
}

function restore(saved, now) {
  const state = createState();
  if (!saved || typeof saved !== 'object' || saved.version !== VERSION || !saved.days || typeof saved.days !== 'object') return state;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  for (const [k, d] of Object.entries(saved.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !d || typeof d !== 'object') continue;
    state.days[k] = { turns: num(d.turns), workMs: num(d.workMs), waits: num(d.waits), waitMs: num(d.waitMs), errors: num(d.errors) };
  }
  prune(state, now);
  return state;
}

module.exports = { KEEP_DAYS, createState, dayKey, mark, note, summary, prune, serialize, restore };
