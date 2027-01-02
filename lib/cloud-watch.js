// Asking a service for its cloud sessions, when lib/cloud.js says to.
//
// One of these is kept for each agent whose cloud sessions are followed. It
// holds the books, keeps the timer, sends the one request and hands the
// caller the rows that are to be shown:
//
//   rows(list, { news })   the sessions as they stand (lib/cloud.js: rowsNow).
//       news: this answer follows another closely enough for a change
//       between them to have just happened.
//   renew()                the sign-in has lapsed and there is a session
//       worth renewing it for
//
// What it is given to work with is the agent's own: `credentials()` reads the
// sign-in ({ token, expired, who, ... } or null for none; `who` is what names
// the account it is for, where it says: lib/cloud.js, claim), `request(creds)`
// says what to send ({ url, headers }), `read(json)` makes rows of the answer,
// and `hosts` names the only places the sign-in may ever be sent.
//
// The request is made through a `fetch` that is passed in, and the time comes
// from a `now` that is, so all of it can be tested.

const cloud = require('./cloud');

const TIMEOUT_MS = 10 * 1000;
const BODY_MAX = 8 * 1024 * 1024; // an answer longer than this is not one of ours to read

// An error of our own making, whose words are safe to write down.
const mine = (message) => Object.assign(new Error(message), { ours: true });

function create({ name, credentials, request, read, hosts, saved, save = () => {}, on = {}, fetch = globalThis.fetch, now = Date.now, log = () => {}, timeoutMs = TIMEOUT_MS }) {
  const state = cloud.restore(saved, now());
  const told = { rows: on.rows || (() => {}), renew: on.renew || (() => {}) };
  let timer = null;
  let stopped = true;
  let era = 0; // moves on each time it is told to stop, or to keep nothing: an answer to a request from an earlier one is nobody's
  let busy = null;
  let heard = false; // what is held is how things stood a short while ago: an answer since this began, or one from just before
  let restUntil = 0; // nobody is signed in: the sign-in is not looked at again before this
  let dueAt = 0; // when the timer is set for

  const say = (what, ...args) => {
    try {
      told[what](...args);
    } catch (err) {
      log(`${name}: ${what} failed (${err && err.message})`);
    }
  };
  // Says whether the books were written down. (A `save` that says nothing is
  // taken to have written them.)
  const keep = () => {
    try {
      return save(cloud.serialize(state)) !== false;
    } catch {
      return false;
    }
  };
  const show = (news) => say('rows', cloud.rowsNow(state, now()), { news });

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (stopped) return;
    dueAt = Math.max(cloud.nextLook(state, now()), restUntil, now() + 1000);
    timer = setTimeout(() => look('timer'), dueAt - now());
    if (timer.unref) timer.unref();
  }

  // The sign-in goes to the service it is for, over TLS, and nowhere else.
  function allowed(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && hosts.includes(u.hostname);
    } catch {
      return false;
    }
  }

  async function ask(creds) {
    const t0 = now();
    const from = era;
    const prevOk = state.lastOkAt;
    cloud.onAttempt(state, t0);
    // The request is on record before it goes, so that quitting in the middle
    // of one is no way round the time between two. Where it cannot be put on
    // record, it does not go.
    if (!keep()) {
      const wait = cloud.onFailure(state, t0, { status: 0 });
      log(`${name}: not asked, since the books could not be written; left alone for ${Math.round(wait / 60000)} min`);
      // (the rows grow old whether or not the service is asked: see below)
      show(false);
      return;
    }
    let failure = null;
    let list = null;
    try {
      const req = request(creds);
      if (!req || !allowed(req.url)) throw mine('not an address of the service');
      // (a sign-in with anything in it but plain characters is not one, and is not sent)
      if (Object.values(req.headers || {}).some((v) => !/^[\x20-\x7e]*$/.test(String(v)))) throw mine('the sign-in is not one that can be sent');
      // (a redirect is not followed: the sign-in would go with it)
      const res = await fetch(req.url, { method: 'GET', headers: req.headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        failure = { status: res.status, retryAfter: cloud.retryAfterMs(res.headers && res.headers.get && res.headers.get('retry-after'), now()) };
      } else {
        const text = await res.text();
        if (text.length > BODY_MAX) throw mine('the answer was too long');
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          throw mine('the answer could not be read');
        }
        list = read(json);
        if (!Array.isArray(list)) throw mine('the answer was not a list');
      }
    } catch (err) {
      // (what went wrong is said in our own words or by its name: an error's own
      // message may quote what was sent)
      failure = { why: err && err.ours ? err.message : err && err.name === 'TimeoutError' ? 'no answer in time' : (err && err.cause && err.cause.code) || (err && err.name) || 'the request failed' };
    }
    const t1 = now();
    // Told meanwhile to stop, or to keep nothing: what came is nobody's now.
    // It stays nobody's when the watch has been begun again since, with the
    // request still out: the rows are those of whoever was signed in when it
    // went, and it is asked afresh once the time between two is up, as it is
    // when the answer comes before the new beginning.
    const wanted = !stopped && from === era;
    if (failure) {
      // (a refusal is kept whoever it came for: it is the service's word on
      // when it may next be asked, and turning this off and on is no way
      // round it)
      const wait = cloud.onFailure(state, t1, failure);
      log(`${name}: not read (${failure.status ? `the service answered ${failure.status}` : failure.why}); left alone for ${Math.round(wait / 60000)} min`);
      keep();
      // (nothing was learned, and time has passed all the same: a session last
      // seen at work an hour ago is no longer said to be, and a row may have
      // grown too old to show. While every request fails this is the only
      // place that is said from.)
      if (wanted) show(false);
      return;
    }
    if (!wanted) return;
    const rows = cloud.onSuccess(state, t1, list);
    // the first answer since a start says how things stand, and so does one
    // that comes long after the last
    const news = heard && prevOk > 0 && t1 - prevOk <= cloud.NEWS_GAP_MS;
    heard = true;
    log(`${name}: ${rows.length} session(s) listed in ${t1 - t0} ms`);
    keep();
    show(news);
  }

  // Ask if it is time to. reason: 'startup', 'wake', 'open' or 'timer'.
  // Resolves when what came of it has been told.
  function look(reason) {
    if (stopped) return Promise.resolve();
    if (busy) return busy;
    const t = now();
    if (cloud.settleClock(state, t)) keep();
    let creds = null;
    try {
      creds = credentials();
    } catch (err) {
      log(`${name}: the sign-in could not be read (${err && err.message})`);
    }
    // Signed in as another since the rows were had: they are the other's, and
    // what the next answer holds is how things stand for this one.
    if (creds && cloud.claim(state, creds.who)) {
      heard = false;
      log(`${name}: signed in as another, so the sessions held are let go of`);
      keep();
      show(false);
    }
    const d = cloud.decide(state, { now: t, reason, token: creds && creds.token, expired: Boolean(creds && creds.expired) });
    if (!d.fetch) {
      // what is held was how things stood just now: what the next answer changes
      // is news (unless that was for another account, and says nothing of this one's)
      if (reason === 'startup') heard = !state.unheard;
      // with no sign-in to ask with, the clock has nothing to say
      restUntil = d.why === 'not signed in' || d.why === 'token expired' ? t + cloud.NO_SIGN_IN_MS : 0;
      if (d.renew) say('renew');
      // (time has passed all the same: a row may have grown too old to show)
      if (reason === 'timer') show(false);
      schedule();
      return Promise.resolve();
    }
    restUntil = 0;
    busy = ask(creds)
      .catch((err) => log(`${name}: ${err && err.message}`))
      .then(() => {
        busy = null;
        schedule();
      });
    return busy;
  }

  // Begin: what was known when the widget last ran is shown at once, as it
  // stood, and the service is asked if that is old.
  function start() {
    stopped = false;
    show(false);
    return look('startup');
  }

  function stop() {
    stopped = true;
    era += 1;
    clearTimeout(timer);
    timer = null;
  }

  // The user has gone to one of these sessions.
  function visit() {
    if (stopped) return;
    cloud.onVisit(state, now());
    schedule();
  }

  // Finished turns of these sessions (by the service's own ids) have been
  // looked at on the widget. Written down at once, like anything else that is
  // to outlast the widget: the service will go on calling them new, and is
  // not to be believed at the next start (lib/cloud.js: see). `turns`: each an
  // id, or [id, at] where it is known which turn of it was looked at.
  function seen(turns) {
    let any = false;
    for (const one of turns) if (cloud.see(state, ...(Array.isArray(one) ? one : [one]))) any = true;
    if (any) keep();
  }

  // Nothing of it is to be kept: the agent is no longer followed, or its
  // sign-in is another's now.
  function forget() {
    era += 1;
    state.rows = [];
    state.seen.clear();
    // (so that it is asked for afresh when they are wanted again: the time
    // between two requests still stands)
    state.lastOkAt = 0;
    heard = false;
    keep();
  }

  return { start, stop, look, visit, seen, forget, show: () => show(false), state: () => state, running: () => !stopped, due: () => (timer ? dueAt : null) };
}

module.exports = { TIMEOUT_MS, create };
