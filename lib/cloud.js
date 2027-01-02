// Sessions that run in the cloud: when to ask after them, and what to make of
// the answer.
//
// A session on this computer tells of itself: Claude Code through its hooks,
// Codex through the file it keeps. One that runs on its maker's servers
// (started on the web, on a phone, from the desktop app, or sent there from a
// terminal) leaves nothing here to read. The only one who knows of it is the
// service, so the service is asked for the list of them. It is asked with the
// agent's own sign-in, one request for the whole list, and never for one
// session at a time.
//
// The services publish no limit for this, and the plan-usage endpoint has
// shown how harsh an unpublished one can be (lib/usage.js). So the list is
// asked for seldom, and least when there is least to learn:
//
//   - no more often than a pace set by what the last answer held: a few
//     minutes while a cloud session is working, longer while one only waits or
//     has finished, and half an hour when there is none (which is how one
//     started somewhere else comes to be noticed at all);
//   - when the panel is opened, or the widget starts or wakes, and the last
//     answer has grown old;
//   - for a while after the user has gone to a cloud session, since what they
//     do there is what changes it;
//   - and never twice within FLOOR_MS, whatever asks, across restarts too.
//
// A refusal is taken at its word: the wait it names, or a doubling one of our
// own; and after a "too many requests" every pace is doubled for a day.
// Nothing is reported as an error. The rows stay as they were last known, and
// lib/cloud.js drops those that nothing has happened in for KEEP_MS.
//
// Each agent's service has its own books (createState) and its own way of
// asking and of reading the answer (lib/cloud-claude.js, lib/cloud-codex.js),
// which give rows in one shape:
//
//   { id, title, state, at, since, subject, said, failure, url, repo, branch, model, unread }
//
// state is 'working', 'waiting' (on the user), 'finished', 'failed', or 'idle'
// when the service does not say how its last turn ended; `at` is when
// something last happened in it, and `since` when the state it is in began,
// where the service says. A service with no word for "finished" gives its
// idle rows `over`: nothing is running there, so a turn that was seen
// running has ended. A waiting row may say what is wanted of the user
// (`wants: 'permission'`: leave to do something); otherwise it is an answer.
//
// Nothing here touches the network or the disk: main.js does both, and this
// file decides and keeps the books, so all of it can be tested.

const sessionLib = require('./sessions');
const { RETRY_AFTER_MAX_MS, tagOf, retryAfterMs } = require('./service');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

const FLOOR_MS = MIN; // between any two requests to one service
const START_AGE_MS = 5 * MIN; // at a start or on waking, an answer this old is asked for again
const OPEN_AGE_MS = 2 * MIN; // and when the panel is opened, one this old
const WORKING_MS = 3 * MIN; // the pace while a cloud session is working
const WAITING_MS = 10 * MIN; // while one waits on the user, or has finished and is still shown
const IDLE_MS = 30 * MIN; // and with none at all
const VISIT_MS = 10 * MIN; // how long after the user has gone to one the working pace is kept
const BACKOFF_MS = 10 * MIN; // after a "too many requests"; doubles with each in a row
const BACKOFF_MAX_MS = 2 * HOUR;
const SLOW_MS = 24 * HOUR; // and for this long after one, every pace is doubled
const AUTH_RETRY_MS = 30 * MIN; // a sign-in that was refused is tried again when it changes, or this much later
const FORBIDDEN_MS = 6 * HOUR; // not allowed for this account: its plan, or its organisation's rules
const MISSING_MS = 24 * HOUR; // the service no longer answers at this address: it is not looked for elsewhere
const NETWORK_RETRY_MS = 2 * MIN; // a dropped connection, a timeout, a fault of the server's; doubles
const NETWORK_MAX_MS = 30 * MIN;
// With no sign-in to ask with (signed out, or lapsed), the sign-in is looked at
// again this often, and when the panel is opened.
const NO_SIGN_IN_MS = 5 * MIN;
// A session that is not working is shown for this long after anything last
// happened in it. The service goes on listing it for weeks, still "waiting"
// or "finished", and one left that long is not news.
const KEEP_MS = 12 * HOUR;
// An answer this old no longer says what is working now: the service could
// not be asked since (signed out, offline, refused), and a session last seen
// at work is shown as it is known to be, which is not at all.
const STALE_MS = HOUR;
// A change between two answers no further apart than this has just happened,
// near enough, and is news (see take).
const NEWS_GAP_MS = 2 * IDLE_MS + 5 * MIN;
const ROWS_MAX = 100; // the most rows kept of one answer
const TEXT_MAX = 200; // the longest line kept of what a session says of itself
const TITLE_MAX = 60;

const STATES = new Set(['working', 'waiting', 'finished', 'failed', 'idle']);

function createState() {
  return {
    rows: [], // the last answer, as rows
    seen: new Map(), // a row's id -> the `at` of the turn of it that was looked at on the widget (see)
    lastAttemptAt: 0,
    lastOkAt: 0,
    fails: 0, // failed requests in a row
    retryAt: 0, // no request is sent before this
    refused: 0, // what the service answered when that wait was set (0: it did not answer, or there is none)
    slowUntil: 0, // every pace is doubled until then
    visitUntil: 0, // the user has gone to one: the working pace until then
    tokenTag: null, // which sign-in the last decision saw (a fingerprint, never the token)
    ownerTag: null, // whose the rows are (a fingerprint of what names the account: see claim)
    unheard: false, // the last answer was another account's: nothing has been listed for this one yet
  };
}

// What an answer is read with, whichever service gave it: a piece of it that
// is not what was looked for is nothing, an empty thing, or an empty list.
const nonBlank = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);

// "owner/repo" from a git address, whichever way it is written.
function repoOf(url) {
  const m = /[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(url || ''));
  return m ? m[1] : null;
}

// one line, at most `max` characters
function clip(v, max = TEXT_MAX) {
  const line = nonBlank(v) ? String(v).replace(/\s+/g, ' ').trim() : '';
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max - 1)}\u2026` : line;
}

// An instant given as epoch seconds, epoch milliseconds, or an ISO string.
function instant(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? Math.round(v * 1000) : v;
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

// A row as it is kept, from whatever a service's reader made of one: null for
// one with no id or no time, which is nothing to follow.
function row(r, now) {
  if (!r || typeof r !== 'object') return null;
  const id = nonBlank(r.id);
  const at = instant(r.at);
  if (!id || id.length > 120 || !at) return null;
  const url = nonBlank(r.url);
  return {
    id,
    title: clip(r.title, TITLE_MAX),
    state: STATES.has(r.state) ? r.state : 'idle',
    // (a time still to come is a clock's mistake, on one side or the other)
    at: Math.min(at, now),
    since: instant(r.since) ? Math.min(instant(r.since), now) : null,
    subject: clip(r.subject),
    said: clip(r.said),
    failure: clip(r.failure, 40),
    // only a page of the web is ever opened for a click
    url: url && /^https:\/\//i.test(url) && url.length <= 400 ? url : null,
    repo: clip(r.repo, 100),
    branch: clip(r.branch, 100),
    model: clip(r.model, 60),
    unread: r.unread === true,
    over: r.over === true,
    wants: r.wants === 'permission' ? 'permission' : null,
  };
}

// Is this row still one to show?
function shown(r, now) {
  return r.state === 'working' || now - r.at < KEEP_MS;
}

// A service's word that a finished turn has not been looked at (`unread`) is
// about its own pages: it says so until the session is opened there, however
// often the turn has been looked at on the widget. Left at that, a result
// looked at here would be new again each time the session is met afresh (at
// every start, since a cloud session is kept nowhere but in these books), and
// there would be no being rid of it short of opening its page.
//
// So what is looked at here is written down here: for each row, the `at` of
// the turn that was. The service's word is gone by only for a turn later than
// that one. Whatever the session finishes after it is new, as it is for any
// session (a later `at`, or a turn seen to end: take). Nothing is kept of a
// row the service no longer lists.

// A turn of this row has been looked at on the widget. Says whether that was
// news to the books, and so is to be written down. `at`: which turn, by the
// `at` its row had when it was looked at; with none said, the one the row
// shows now. (Never a later one than that: the row may have come to show
// another turn since, and that one has not been looked at.)
function see(state, id, at) {
  const r = state.rows.find((one) => one.id === id);
  if (!r) return false;
  const turn = typeof at === 'number' && at > 0 ? Math.min(at, r.at) : r.at;
  if (state.seen.get(id) >= turn) return false;
  state.seen.set(id, turn);
  return true;
}

// Is the turn this row shows one that was looked at here?
const seen = (state, r) => state.seen.get(r.id) >= r.at;

// The rows of the last answer that are still to be shown, as far as that
// answer can still be gone by: one last seen at work is not said to be an
// hour on, and a turn looked at here is not said to be new.
function rowsNow(state, now) {
  const stale = now - state.lastOkAt > STALE_MS;
  return state.rows
    .map((r) => (stale && r.state === 'working' ? Object.assign({}, r, { state: 'idle', subject: null, stale: true }) : r))
    .map((r) => (r.unread && seen(state, r) ? Object.assign({}, r, { unread: false }) : r))
    .filter((r) => shown(r, now));
}

// Whose the rows held are. `who` is what a sign-in gives to tell its account
// from another's (an organisation, an account's id: never the sign-in itself,
// which is renewed every few hours), and a fingerprint of it is kept with the
// rows. Signed in as another, the rows are the other's, and go. When the list
// was last answered is left as it is, so that it is asked for no sooner than
// with none listed: a sign-in that goes back and forth is no way to have it
// asked for more often. (A sign-in that does not say whose it is changes
// nothing, and with none on record there is no telling.) Returns true when the
// rows were another's.
function claim(state, who) {
  const name = nonBlank(who);
  if (!name) return false;
  const tag = tagOf(name);
  if (tag === state.ownerTag) return false;
  const others = Boolean(state.ownerTag);
  state.ownerTag = tag;
  if (others) Object.assign(state, { rows: [], seen: new Map(), unheard: true });
  return others;
}

// How often the list is asked for unprompted, as things stand.
function pace(state, now) {
  const rows = rowsNow(state, now);
  let every = IDLE_MS;
  if (rows.some((r) => r.state === 'working') || now < state.visitUntil) every = WORKING_MS;
  else if (rows.length) every = WAITING_MS;
  return now < state.slowUntil ? every * 2 : every;
}

const floor = (state, now) => (now < state.slowUntil ? FLOOR_MS * 2 : FLOOR_MS);

// Should the list be asked for now? reason is what prompted the question:
// 'startup', 'wake' (the computer has woken, or the network is back), 'open'
// (the panel was opened) or 'timer'.
//
// With an expired sign-in the answer is no, and `renew: true` when a request
// would have gone out with a good one and there is a session worth it: then it
// is worth having the agent renew its own sign-in, which is main.js's to do
// and to space out.
function decide(state, { now, reason, token, expired }) {
  const no = (why) => ({ fetch: false, why });
  if (!token) return no('not signed in');
  const tag = tagOf(token);
  if (tag !== state.tokenTag) {
    // A sign-in that was refused as a sign-in is worth trying again the
    // moment it is another. No other wait is the token's to end: a service
    // that says it is asked too often means the account, and Claude Code
    // renews its token every few hours. (With no token on record there is no
    // telling, and a wait stands.)
    if (state.tokenTag && (state.refused === 401 || state.refused === 403)) {
      state.fails = 0;
      state.retryAt = 0;
      state.refused = 0;
    }
    state.tokenTag = tag;
  }
  const wanted = () => {
    if (now < state.retryAt) return 'backing off';
    if (now - state.lastAttemptAt < floor(state, now)) return 'asked recently';
    const age = now - state.lastOkAt;
    let want = false;
    if (reason === 'startup' || reason === 'wake') want = age > START_AGE_MS;
    else if (reason === 'open') want = age > OPEN_AGE_MS;
    else if (reason === 'timer') want = age >= pace(state, now);
    return want ? null : 'fresh enough';
  };
  const why = wanted();
  if (expired) {
    const live = rowsNow(state, now).some((r) => r.state === 'working' || r.state === 'waiting');
    return why === null && live ? { fetch: false, why: 'token expired', renew: true } : no('token expired');
  }
  return why === null ? { fetch: true, why: reason } : no(why);
}

// When the timer should next come round: when a request could next go out and
// would be wanted. (Never sooner than a moment from now, nor later than the
// longest pace: the sign-in may change meanwhile, and the rows grow old.)
function nextLook(state, now) {
  const due = Math.max(state.lastOkAt + pace(state, now), state.lastAttemptAt + floor(state, now), state.retryAt);
  return Math.min(Math.max(due, now + 1000), now + IDLE_MS);
}

function onAttempt(state, now) {
  state.lastAttemptAt = now;
}

// The service answered: `list` is what its reader made of the answer. Returns
// the rows now held.
function onSuccess(state, now, list) {
  state.fails = 0;
  state.retryAt = 0;
  state.refused = 0;
  state.lastOkAt = now;
  state.unheard = false;
  const listed = new Set();
  const rows = [];
  for (const r of Array.isArray(list) ? list : []) {
    const one = row(r, now);
    if (!one || listed.has(one.id)) continue;
    listed.add(one.id);
    rows.push(one);
    if (rows.length >= ROWS_MAX) break;
  }
  state.rows = rows;
  // (what was looked at is kept only of the rows there are)
  for (const id of [...state.seen.keys()]) if (!listed.has(id)) state.seen.delete(id);
  return rows;
}

// failure: { status } for a refusal (with retryAfter in ms when the service
// named a wait), or {} for a dropped connection or a timeout. Returns how long
// the service is left alone.
function onFailure(state, now, failure) {
  const status = failure && failure.status;
  state.fails += 1;
  const doubled = (first, most) => Math.min(most, first * 2 ** Math.min(state.fails - 1, 8));
  let wait;
  if (status === 429 || status === 408) {
    wait = doubled(BACKOFF_MS, BACKOFF_MAX_MS);
    // asked too often: from here on, and for a day, half as often
    if (status === 429) state.slowUntil = now + SLOW_MS;
  } else if (status === 401) wait = AUTH_RETRY_MS;
  else if (status === 403) wait = FORBIDDEN_MS;
  else if (status === 404 || status === 410) wait = MISSING_MS;
  else wait = doubled(NETWORK_RETRY_MS, NETWORK_MAX_MS);
  wait = Math.max(wait, (failure && failure.retryAfter) || 0);
  state.retryAt = now + wait;
  state.refused = Number.isInteger(status) ? status : 0;
  return wait;
}

// The user has gone to a cloud session: what they do there is what changes
// it, so for a while it is looked at as often as one that is working.
function onVisit(state, now) {
  state.visitUntil = now + VISIT_MS;
}

// The computer's clock may have been put back since a time was written down.
// A time still to come would hold everything up until the clock reached it
// again, so none is believed. Returns true when anything was changed.
function settleClock(state, now) {
  let changed = false;
  // (the last request is taken to have just gone: the time between two is
  // not to be got round by a clock, and the last answer to be as old as can be)
  if (state.lastAttemptAt > now + MIN) {
    state.lastAttemptAt = now;
    changed = true;
  }
  if (state.lastOkAt > now + MIN) {
    state.lastOkAt = 0;
    changed = true;
  }
  for (const [key, most] of [['retryAt', RETRY_AFTER_MAX_MS], ['slowUntil', SLOW_MS], ['visitUntil', VISIT_MS]]) {
    if (state[key] > now + most) {
      state[key] = now + most;
      changed = true;
    }
  }
  return changed;
}

// The books survive a restart: the rows show at once, as they were last
// known, a turn looked at before it is not new after it, and a restart is no
// way round a wait or the time between two requests.
function serialize(state) {
  const { rows, lastAttemptAt, lastOkAt, fails, retryAt, refused, slowUntil, tokenTag, ownerTag, unheard } = state;
  return { rows, seen: [...state.seen], lastAttemptAt, lastOkAt, fails, retryAt, refused, slowUntil, tokenTag, ownerTag, unheard };
}

function restore(saved, now) {
  const state = createState();
  if (!saved || typeof saved !== 'object') return state;
  const past = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= now ? v : 0);
  const wait = (v, most) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, now + most) : 0);
  // (a request written down as still to come has just gone, as far as the time
  // between two is concerned)
  state.lastAttemptAt = typeof saved.lastAttemptAt === 'number' && saved.lastAttemptAt > now ? now : past(saved.lastAttemptAt);
  state.lastOkAt = past(saved.lastOkAt);
  state.fails = Math.min(20, Math.round(past(saved.fails)));
  // a wait is kept, but never longer than one we could have set ourselves
  state.retryAt = wait(saved.retryAt, RETRY_AFTER_MAX_MS);
  state.refused = Number.isInteger(saved.refused) && saved.refused >= 100 && saved.refused < 600 ? saved.refused : 0;
  state.slowUntil = wait(saved.slowUntil, SLOW_MS);
  const tag = (v) => (typeof v === 'string' && /^[0-9a-f]{12}$/.test(v) ? v : null);
  state.tokenTag = tag(saved.tokenTag);
  state.ownerTag = tag(saved.ownerTag);
  state.unheard = saved.unheard === true;
  const held = new Set();
  for (const r of Array.isArray(saved.rows) ? saved.rows.slice(0, ROWS_MAX) : []) {
    const one = row(r, now);
    if (!one || held.has(one.id)) continue;
    held.add(one.id);
    state.rows.push(one);
  }
  // (a time, of a row that is held; and like a row's own, never one still to come)
  for (const pair of Array.isArray(saved.seen) ? saved.seen : []) {
    const [id, at] = Array.isArray(pair) ? pair : [];
    if (typeof id === 'string' && held.has(id) && typeof at === 'number' && Number.isFinite(at) && at > 0) state.seen.set(id, Math.min(at, now));
  }
  return state;
}

// The books to start from when the file they were kept in is there and cannot
// be read: what was owed is not known, so a wait is taken to be, and a request
// to have just gone. (Nothing read is no way round a wait either.)
function unread(now) {
  return { lastAttemptAt: now, retryAt: now + BACKOFF_MS };
}

// --------------------------------------------------------------- as sessions

// What the widget calls a cloud session's id: the service's own, under a name
// that cannot be taken for a session on this computer, or for the other
// agent's.
const PREFIX = 'cloud:';
const idOf = (provider, id) => `${PREFIX}${provider}:${id}`;
const isCloud = (id) => typeof id === 'string' && id.startsWith(PREFIX);
// and the service's own id again, from the widget's
const ownId = (provider, id) => String(id).slice(idOf(provider, '').length);

// Does a row show a session the user took off the widget to be in use again?
// Only work begun, or a question asked, since they did: one hidden while it
// was at work is not back for going on with it. `kept` is the session as it
// was last known out of sight (see take). Without one (the widget has been
// started since) there is nothing to tell a beginning by: the row is how the
// session stands, and is what the next is compared with.
function wakes(r, kept) {
  if (!kept || !kept.cloud || (r.state !== 'working' && r.state !== 'waiting')) return false;
  if (r.state === 'working') return kept.cloud.state !== 'working';
  return kept.cloud.state !== 'waiting' || Boolean(r.since && r.since > kept.since);
}

// What a row of a session the user took off the widget comes to (`kept` as
// for wakes):
//   'wake'  it is put to use: back on the widget
//   'keep'  how it stands now: taken into the copy kept of it, shown nowhere
//   'pass'  not how it stands, and nothing is made of it. What the service
//           could not be asked about for an hour is given as idle (rowsNow),
//           and a copy brought to that, or made of it where there was none,
//           would have the session back at the next answer for "beginning"
//           what it never left off.
function hidden(r, kept) {
  if (wakes(r, kept)) return 'wake';
  return r.stale ? 'pass' : 'keep';
}

// A row, taken into the session the widget shows for it (lib/sessions.js;
// `known` is null for one not seen before). `news`: the row is from an answer
// that follows another closely enough for a change between them to have just
// happened. What an answer says after a start, or after hours without one, is
// how things stand, and is not news: nothing is marked as new by it, and
// nobody is notified of it.
//
// Returns { session, changed, react }: react is what the lamp does at it
// ('done' for a long turn that has finished, 'flinch' for one that failed).
function take(known, r, { provider, now, news, modelName = (m) => m }) {
  const s = known || Object.assign(sessionLib.blank(now), { provider, nameSource: 'cloud' });
  const was = known ? { state: s.state, cloudState: s.cloud.state, at: s.cloud.at, since: s.since, unreadAt: s.unreadAt, subject: s.subject, title: s.name, waitSubject: s.wait && s.wait.subject, waitKind: s.wait && s.wait.kind, said: s.said, branch: s.cloud.branch } : null;
  let react = null;

  s.name = r.title || r.repo || 'Cloud session';
  s.cloud = { state: r.state, at: r.at, url: r.url, repo: r.repo, branch: r.branch };
  s.lastEvent = r.at;
  if (r.model) s.context = Object.assign({ percent: null, tokens: null, size: null }, s.context, { model: modelName(r.model) });
  const asked = s.wait;
  Object.assign(s, { tool: null, toolSince: null, subject: null, wait: null, later: [], wakeBy: null });
  const turning = was && (was.cloudState === 'working' || was.cloudState === 'waiting');
  // (a service that cannot say a turn has finished says that nothing is running)
  const state = r.state === 'idle' && r.over && turning ? 'finished' : r.state;

  if (state === 'working') {
    // (when its turn began is not said: it is counted from when it was first seen at work)
    if (!s.turnStart) s.turnStart = was ? now : Math.min(r.since || r.at, now);
    Object.assign(s, { main: 'working', subject: r.subject, unreadAt: null, failure: null, quietWait: null });
  } else if (state === 'waiting') {
    const kind = r.wants === 'permission' ? 'permission' : 'question';
    // Where the service does not say when it asked, it has been waiting since
    // it was first seen to: something else happening in it meanwhile is not
    // another question.
    const since = r.since || (asked && was.cloudState === 'waiting' && asked.kind === kind ? asked.since : r.at);
    s.main = 'ready';
    // (the same wait is the same thing, so that it is counted and told of once)
    if (asked && asked.kind === kind && asked.since === since) s.wait = Object.assign(asked, { subject: r.subject });
    else s.wait = { kind, tool: null, subject: r.subject, since };
    Object.assign(s, { unreadAt: null, failure: null });
    // one that was already waiting when it was first met has been waiting for
    // whoever looks at the widget, and a notification of it would be old news
    if (!news && (!was || was.cloudState !== 'waiting' || was.since !== since)) s.quietWait = since;
  } else {
    const failed = state === 'failed';
    s.main = 'ready';
    s.quietWait = null;
    // something has happened in it since it was last looked at
    const moved = turning || Boolean(was && r.at > was.at);
    if (state === 'idle') {
      // how its last turn ended is not known: nothing is claimed of it
      if (moved) Object.assign(s, { unreadAt: null, failure: null, turnStart: null, turnMs: null });
    } else if (moved && news) {
      // seen to end: it ended some time in the last few minutes, and is news
      // now. (A turn that began and ended between two looks ran for nobody
      // knows how long.)
      s.turnMs = turning && s.turnStart ? Math.max(0, r.at - s.turnStart) : null;
      s.turnStart = null;
      s.unreadAt = now;
      s.failure = failed ? r.failure || 'stopped' : null;
      s.said = r.said;
      react = failed ? 'flinch' : s.turnMs >= sessionLib.LONG_TURN_MS ? 'done' : null;
    } else if (!was || moved) {
      // how it stands: finished at some time before, and not looked at if the
      // service says so of a turn that has not been looked at here (rowsNow).
      // (Told once: what has been looked at here stays so.)
      s.turnStart = null;
      s.turnMs = null;
      s.unreadAt = r.unread ? r.at : null;
      s.failure = failed ? r.failure || 'stopped' : null;
      s.said = r.said;
    }
  }

  sessionLib.settle(s, now);
  // a state changes when the service says it did, not when that was read
  if (s.state === 'ready') s.since = r.at;
  else if (s.state === 'working') s.since = s.turnStart;

  const changed =
    !was ||
    was.state !== s.state ||
    was.cloudState !== r.state ||
    was.at !== r.at ||
    was.since !== s.since ||
    was.unreadAt !== s.unreadAt ||
    was.subject !== s.subject ||
    was.title !== s.name ||
    was.waitSubject !== (s.wait && s.wait.subject) ||
    was.waitKind !== (s.wait && s.wait.kind) ||
    was.said !== s.said ||
    was.branch !== r.branch;
  return { session: s, changed, react };
}

module.exports = {
  FLOOR_MS,
  START_AGE_MS,
  OPEN_AGE_MS,
  WORKING_MS,
  WAITING_MS,
  IDLE_MS,
  VISIT_MS,
  BACKOFF_MS,
  BACKOFF_MAX_MS,
  SLOW_MS,
  AUTH_RETRY_MS,
  FORBIDDEN_MS,
  MISSING_MS,
  NETWORK_RETRY_MS,
  NETWORK_MAX_MS,
  KEEP_MS,
  STALE_MS,
  NEWS_GAP_MS,
  ROWS_MAX,
  PREFIX,
  createState,
  tagOf,
  nonBlank,
  object,
  list,
  repoOf,
  clip,
  instant,
  row,
  shown,
  see,
  rowsNow,
  claim,
  pace,
  decide,
  nextLook,
  onAttempt,
  onSuccess,
  retryAfterMs,
  onFailure,
  unread,
  NO_SIGN_IN_MS,
  RETRY_AFTER_MAX_MS,
  onVisit,
  settleClock,
  serialize,
  restore,
  idOf,
  isCloud,
  ownId,
  wakes,
  hidden,
  take,
};
