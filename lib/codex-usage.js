// Codex's plan usage: the figures its own /status shows, and where they come
// from.
//
// Two sources, and neither needs anything of the user's:
//
//  - The session files. With every reply Codex writes down the limits it has
//    just been told (lib/codex-rollout.js: a 'tokens' record's `limits`), so
//    while Codex is in use the figures are current, for the reading.
//
//  - Codex itself. Its app-server answers the question in under a second
//    (lib/codex-app.js), with its own sign-in, which the widget never sees. It
//    is asked when the figures held are old and somebody is looking, and then
//    not again for a while.
//
// A plan's limits are windows of time: five hours and a week on most plans, a
// month on the free one. Which there are is the service's to say, so each is
// known by how long it is, never by the order it came in. A plan may also have
// further limits of their own (a model's), and a spending cap.
//
// A figure that could not be refreshed is not an error to report. It stays up,
// and the widget shows its age once it is old enough to matter.
//
// Nothing here starts a program or reads a file: main.js does, and this file
// decides and keeps the books, so all of it can be tested.

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const MIN_SPACING_MS = 5 * MIN; // between any two questions put to Codex
const LIVE_AGE_MS = 5 * MIN; // figures this old are worth refreshing on a look
const TIMER_AGE_MS = 20 * MIN; // unprompted, while sessions are running, only this old
const BACKOFF_MS = 10 * MIN; // after a failure; doubles with each one in a row
const BACKOFF_MAX_MS = HOUR;
const KEEP_MS = 32 * DAY; // a figure older than any window it could describe is dropped
const MAX_BARS = 6;

const MAIN = 'codex'; // the limit that is the plan's own, among those the service names

// A window by its length, give or take what the service rounds it by: its key
// (shared with Claude's where it is the same window, so the two read alike) and
// what it is called on the panel.
const WINDOWS = [
  { minutes: 300, key: 'session', label: '5h' },
  { minutes: 1440, key: 'daily', label: 'Day' },
  { minutes: 10080, key: 'weekly', label: 'Week' },
  { minutes: 43200, key: 'monthly', label: 'Month' },
  { minutes: 525600, key: 'annual', label: 'Year' },
];

function windowOf(minutes) {
  const known = WINDOWS.find((w) => Math.abs(minutes - w.minutes) <= w.minutes * 0.05);
  if (known) return known;
  const hours = minutes / 60;
  const label = hours < 48 ? `${Math.round(hours)}h` : `${Math.round(hours / 24)}d`;
  return { minutes, key: `w${Math.round(minutes)}`, label };
}

const PLANS = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro Lite',
  promax: 'Pro Max',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
};

// "plus" -> "Plus"; a plan of a kind not listed is said by its first word; one
// the service could not name is not said at all.
function planName(type) {
  if (typeof type !== 'string' || !type.trim() || type === 'unknown') return null;
  if (Object.hasOwn(PLANS, type)) return PLANS[type];
  const word = type.split('_')[0].replace(/[^a-z0-9]/gi, '').slice(0, 12);
  return word ? word[0].toUpperCase() + word.slice(1) : null;
}

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
// (in whole points, and 100 only when none of it is left: lib/usage.js, pct)
const pct = (v) => (number(v) === null ? null : number(v) >= 100 ? 100 : Math.max(0, Math.min(99, Math.round(number(v)))));
// (a time in whole seconds, as Codex gives them)
const instant = (v) => (number(v) > 0 ? (number(v) < 1e12 ? number(v) * 1000 : number(v)) : null);
// the files spell a field one way and the app-server another
const field = (o, snake, camel) => (o[snake] !== undefined ? o[snake] : o[camel]);

// One window of one limit, or null when it says nothing (a limit with no
// windows is how the service lists one that does not apply).
function reading(w, now, { prefix, name }) {
  if (!isObject(w)) return null;
  const percent = pct(field(w, 'used_percent', 'usedPercent'));
  const minutes = number(field(w, 'window_minutes', 'windowDurationMins'));
  if (percent === null || !(minutes > 0)) return null;
  const win = windowOf(minutes);
  const r = {
    key: `${prefix}${win.key}`,
    label: name || win.label,
    percent,
    resetsAt: instant(field(w, 'resets_at', 'resetsAt')),
    asOf: now,
    windowMs: Math.round(minutes * MIN),
  };
  // (a further limit may have two windows, which its name alone does not tell
  // apart: where there is room, it is said with its window)
  if (name) r.title = `${name} ${win.label}`;
  return r;
}

// A spending cap: what has been spent, of how much.
function spend(limit, now) {
  if (!isObject(limit)) return null;
  const left = number(field(limit, 'remaining_percent', 'remainingPercent'));
  const used = number(limit.used);
  const most = number(limit.limit);
  const percent = left !== null ? pct(100 - left) : used !== null && most > 0 ? pct((used / most) * 100) : null;
  if (percent === null) return null;
  const r = { key: 'spend', label: 'Spend', percent, resetsAt: instant(field(limit, 'resets_at', 'resetsAt')), asOf: now };
  // (in dollars it can be said; in credits the percentage says enough)
  if (String(limit.unit || '').toLowerCase() === 'usd' && used !== null && most !== null) Object.assign(r, { usedUsd: Math.round(used * 100) / 100, limitUsd: Math.round(most * 100) / 100 });
  return r;
}

const shortName = (s) => String(s).replace(/[_-]+/g, ' ').trim().slice(0, 10);

// The windows of one limit as the service lists it (a "snapshot"): the plan's
// own, or one of the further ones, which go by their name.
function windowsOf(snapshot, now, own) {
  const id = String(field(snapshot, 'limit_id', 'limitId') || MAIN);
  const named = field(snapshot, 'limit_name', 'limitName') || field(snapshot, 'normal_model_slug', 'normalModelSlug') || id;
  const opts = own ? { prefix: '', name: null } : { prefix: `${id.replace(/[^\w.-]/g, '').slice(0, 24)}:`, name: shortName(named) };
  return [reading(snapshot.primary, now, opts), reading(snapshot.secondary, now, opts)].filter(Boolean);
}

// What a snapshot says, however it came: from a session file (one limit, in
// snake_case) or from Codex's app-server (the same in camelCase, with every
// limit there is under rateLimitsByLimitId). `now`: when it was said. Returns
// { main, all, readings, plan }: `main` is true when the plan's own limit is
// among them, and then they are all of its windows; `all` when every limit
// there is was listed, so that one not among them is no more.
function fromLimits(given, now) {
  const empty = { main: false, all: false, readings: [], plan: null };
  if (!isObject(given)) return empty;
  // (the app-server's answer has the plan's own limit under rateLimits)
  const top = isObject(given.rateLimits) ? given.rateLimits : given;
  const byId = isObject(given.rateLimitsByLimitId) ? given.rateLimitsByLimitId : null;
  const list = [];
  const seen = new Set();
  const add = (snapshot) => {
    if (!isObject(snapshot)) return;
    const id = String(field(snapshot, 'limit_id', 'limitId') || MAIN);
    if (seen.has(id)) return;
    seen.add(id);
    list.push({ id, snapshot });
  };
  add(top);
  for (const s of Object.values(byId || {})) add(s);
  const main = list.find((l) => l.id === MAIN);
  const readings = [];
  let plan = null;
  for (const { id, snapshot } of list) {
    const own = id === MAIN;
    const windows = windowsOf(snapshot, now, own);
    if (own || windows.length) plan = plan || planName(field(snapshot, 'plan_type', 'planType'));
    readings.push(...windows);
    if (own) {
      const cap = spend(field(snapshot, 'individual_limit', 'individualLimit'), now);
      if (cap) readings.push(cap);
    }
  }
  // the plan's own limit with no windows at all says nothing (it is how a
  // limit that does not apply is listed), and is not taken for "no limits"
  const hasMain = Boolean(main) && readings.some((r) => !r.key.includes(':') && r.key !== 'spend');
  return { main: hasMain, all: Boolean(byId), readings, plan };
}

function createState() {
  return {
    readings: {}, // key -> { key, label, percent, resetsAt, asOf, windowMs }
    plan: null, // 'Plus', 'Pro'...
    mainAt: 0, // when the plan's own limit was last told in full
    allAt: 0, // when every limit there is was last listed
    lastAttemptAt: 0,
    lastOkAt: 0, // when Codex last answered the question
    fails: 0,
    retryAt: 0,
  };
}

const isOwn = (key) => !key.includes(':');

// Take what a snapshot said. A newer one of the plan's own limit replaces all
// of its windows, so that one the plan no longer has (another plan, another
// account) goes; so does a further limit that a full list leaves out. Anything
// older than what is held is left, and so is anything older than the word that
// it is no more: an old file read again does not bring it back. Returns true
// when anything changed.
function apply(state, got) {
  if (!got || !got.readings.length) return false;
  const at = Math.max(...got.readings.map((r) => r.asOf));
  let changed = false;
  const keep = new Set(got.readings.map((r) => r.key));
  const retire = (which) => {
    for (const key of Object.keys(state.readings)) {
      if (which(key) && !keep.has(key) && state.readings[key].asOf <= at) {
        delete state.readings[key];
        changed = true;
      }
    }
  };
  if (got.main && at >= state.mainAt) {
    retire(isOwn);
    state.mainAt = at;
  }
  if (got.all && at >= state.allAt) {
    retire((key) => !isOwn(key));
    state.allAt = at;
  }
  for (const r of got.readings) {
    const cur = state.readings[r.key];
    if (!cur && r.asOf < (isOwn(r.key) ? state.mainAt : state.allAt)) continue;
    if (cur && cur.asOf > r.asOf) continue;
    if (cur && cur.asOf === r.asOf && cur.percent === r.percent && cur.resetsAt === r.resetsAt) continue;
    state.readings[r.key] = r;
    changed = true;
  }
  if (got.plan && got.plan !== state.plan && at >= state.mainAt) {
    state.plan = got.plan;
    changed = true;
  }
  return changed;
}

// What the widget draws: the plan's own windows, shortest first; then any
// further limits; then the spending cap.
function snapshot(state, now) {
  const all = Object.values(state.readings).filter((r) => now - r.asOf <= KEEP_MS);
  const rank = (r) => (r.key === 'spend' ? 2 : isOwn(r.key) ? 0 : 1);
  all.sort((a, b) => rank(a) - rank(b) || (a.windowMs || 0) - (b.windowMs || 0) || a.key.localeCompare(b.key));
  return { bars: all.slice(0, MAX_BARS).map((r) => Object.assign({}, r)), plan: state.plan };
}

// The newest of the plan's own figures, or when Codex last answered.
//
// A further limit (a model's own) is another matter: a session's file tells
// of the limit that session runs under and of no other, so a further one is
// heard of again only when Codex itself answers. While one is held, the
// figures are as old as that answer, however fresh the files keep the plan's
// own: without this, steady work under the plan's limit would leave a further
// one at what it read, or on the panel after it was no more, for as long as
// the work went on. (With none held the files say all there is to show.)
function age(state, now) {
  const keys = Object.keys(state.readings);
  const newest = Math.max(state.lastOkAt, ...keys.filter(isOwn).map((key) => state.readings[key].asOf));
  return now - (keys.every(isOwn) ? newest : state.lastOkAt);
}

// Should Codex be asked now? reason is what prompted the question: 'startup',
// 'hover' (the panel was opened) or 'timer'. A turn that has just ended needs
// no asking: its file has the figures. signedIn: Codex has a sign-in on this
// computer; active: Codex sessions are running.
function decide(state, { now, reason, signedIn, active }) {
  const no = (why) => ({ ask: false, why });
  if (!signedIn) return no('not signed in');
  if (now < state.retryAt) return no('backing off');
  // (starting up is no exception: the widget may be starting again)
  if (now - state.lastAttemptAt < MIN_SPACING_MS) return no('asked recently');
  const old = age(state, now);
  const want = reason === 'timer' ? Boolean(active) && old > TIMER_AGE_MS : old > LIVE_AGE_MS;
  return want ? { ask: true, why: reason } : no('fresh enough');
}

function onAttempt(state, now) {
  state.lastAttemptAt = now;
}

function onSuccess(state, now, got) {
  state.fails = 0;
  state.retryAt = 0;
  state.lastOkAt = now;
  // an account with no limits to report (one that pays by the token) has
  // answered all the same, and is not asked again at once
  return apply(state, got);
}

// Returns how long Codex is left alone.
function onFailure(state, now) {
  state.fails += 1;
  const wait = Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** Math.min(state.fails - 1, 6));
  state.retryAt = now + wait;
  return wait;
}

// The computer's clock may have been put back since a time was written down:
// none still to come is believed. Returns true when anything was changed.
function settleClock(state, now) {
  let changed = false;
  for (const key of ['lastAttemptAt', 'lastOkAt', 'mainAt', 'allAt']) {
    if (state[key] > now + MIN) {
      state[key] = 0;
      changed = true;
    }
  }
  if (state.retryAt > now + BACKOFF_MAX_MS) {
    state.retryAt = now + BACKOFF_MAX_MS;
    changed = true;
  }
  for (const r of Object.values(state.readings)) {
    if (r.asOf > now + MIN) {
      r.asOf = now;
      changed = true;
    }
  }
  return changed;
}

function serialize(state) {
  const { readings, plan, mainAt, allAt, lastAttemptAt, lastOkAt, fails, retryAt } = state;
  return { readings, plan, mainAt, allAt, lastAttemptAt, lastOkAt, fails, retryAt };
}

function restore(saved, now) {
  const state = createState();
  if (!isObject(saved)) return state;
  const past = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= now ? v : 0);
  // (an attempt from what is now the future, the clock having been put back
  // since, counts as just made: forgetting it would let a second one out)
  state.lastAttemptAt = number(saved.lastAttemptAt) > 0 ? Math.min(number(saved.lastAttemptAt), now) : 0;
  state.lastOkAt = past(saved.lastOkAt);
  state.mainAt = past(saved.mainAt);
  state.allAt = past(saved.allAt);
  state.fails = Math.min(20, Math.round(past(saved.fails)));
  if (typeof saved.retryAt === 'number' && Number.isFinite(saved.retryAt)) state.retryAt = Math.min(saved.retryAt, now + BACKOFF_MAX_MS);
  state.plan = typeof saved.plan === 'string' && saved.plan ? saved.plan.slice(0, 16) : null;
  for (const [key, r] of Object.entries(isObject(saved.readings) ? saved.readings : {})) {
    if (!isObject(r) || !/^[\w.:-]{1,48}$/.test(key)) continue;
    const percent = pct(r.percent);
    const asOf = past(r.asOf);
    if (percent === null || !asOf || now - asOf > KEEP_MS) continue;
    const kept = { key, label: typeof r.label === 'string' && r.label ? r.label.slice(0, 16) : key, percent, resetsAt: instant(r.resetsAt), asOf };
    if (typeof r.title === 'string' && r.title) kept.title = r.title.slice(0, 32);
    if (number(r.windowMs) > 0) kept.windowMs = number(r.windowMs);
    if (key === 'spend' && number(r.usedUsd) !== null && number(r.limitUsd) !== null) Object.assign(kept, { usedUsd: number(r.usedUsd), limitUsd: number(r.limitUsd) });
    state.readings[key] = kept;
  }
  return state;
}

module.exports = {
  MIN_SPACING_MS,
  LIVE_AGE_MS,
  TIMER_AGE_MS,
  BACKOFF_MS,
  KEEP_MS,
  windowOf,
  planName,
  fromLimits,
  createState,
  apply,
  snapshot,
  decide,
  onAttempt,
  onSuccess,
  onFailure,
  settleClock,
  serialize,
  restore,
};
