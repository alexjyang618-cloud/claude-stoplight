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
// sign-in ({ token, expired, ... } or null for none), `request(creds)` says
// what to send ({ url, headers }), `read(json)` makes rows of the answer, and
// `hosts` names the only places the sign-in may ever be sent.
//
// The request is made through a `fetch` that is passed in, and the time comes
// from a `now` that is, so all of it can be tested.

const cloud = require('./cloud');

const TIMEOUT_MS = 10 * 1000;
const BODY_MAX = 8 * 1024 * 1024; // an answer longer than this is not one of ours to read

function create({ name, credentials, request, read, hosts, saved, save = () => {}, on = {}, fetch = globalThis.fetch, now = Date.now, log = () => {}, timeoutMs = TIMEOUT_MS }) {
  const state = cloud.restore(saved, now());
  const told = { rows: on.rows || (() => {}), renew: on.renew || (() => {}) };
  let timer = null;
  let stopped = true;
  let busy = null;
  let heard = false; // an answer has come since this began

  const say = (what, ...args) => {
    try {
      told[what](...args);
    } catch (err) {
      log(`${name}: ${what} failed (${err && err.message})`);
    }
  };
  const keep = () => {
    try {
      save(cloud.serialize(state));
    } catch {}
  };
  const show = (news) => say('rows', cloud.rowsNow(state, now()), { news });

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (stopped) return;
    timer = setTimeout(() => look('timer'), Math.max(1000, cloud.nextLook(state, now()) - now()));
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
    const prevOk = state.lastOkAt;
    cloud.onAttempt(state, t0);
    keep();
    let failure = null;
    let list = null;
    try {
      const req = request(creds);
      if (!req || !allowed(req.url)) throw new Error('not an address of the service');
      // (a redirect is not followed: the sign-in would go with it)
      const res = await fetch(req.url, { method: 'GET', headers: req.headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        failure = { status: res.status, retryAfter: cloud.retryAfterMs(res.headers && res.headers.get && res.headers.get('retry-after'), now()) };
      } else {
        const text = await res.text();
        if (text.length > BODY_MAX) throw new Error('the answer was too long');
        list = read(JSON.parse(text));
        if (!Array.isArray(list)) throw new Error('the answer was not a list');
      }
    } catch (err) {
      failure = { why: err && err.name === 'TimeoutError' ? 'no answer in time' : (err && err.cause && err.cause.code) || (err && err.message) || 'the request failed' };
    }
    const t1 = now();
    if (failure) {
      const wait = cloud.onFailure(state, t1, failure);
      log(`${name}: not read (${failure.status ? `the service answered ${failure.status}` : failure.why}); left alone for ${Math.round(wait / 60000)} min`);
      keep();
      return;
    }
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
    const d = cloud.decide(state, { now: t, reason, token: creds && creds.token, expired: Boolean(creds && creds.expired) });
    if (!d.fetch) {
      if (d.renew) say('renew');
      // (time has passed all the same: a row may have grown too old to show)
      if (reason === 'timer') show(false);
      schedule();
      return Promise.resolve();
    }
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
    clearTimeout(timer);
    timer = null;
  }

  // The user has gone to one of these sessions.
  function visit() {
    if (stopped) return;
    cloud.onVisit(state, now());
    schedule();
  }

  // Nothing of it is to be kept: the agent is no longer followed, or its
  // sign-in is another's now.
  function forget() {
    state.rows = [];
    keep();
  }

  return { start, stop, look, visit, forget, show: () => show(false), state: () => state, running: () => !stopped };
}

module.exports = { TIMEOUT_MS, create };
