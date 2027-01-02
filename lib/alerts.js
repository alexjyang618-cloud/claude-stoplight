// Which Windows notifications should be up, given what the sessions are doing.
//
//  - A session has been waiting on the user for a while. It stays up until the
//    wait is over.
//  - A long turn has finished, or any turn has ended in an error. It stays up
//    until the result has been looked at or the session is given a new prompt.
//
// main.js shows the ones that are not up yet and withdraws the rest; this file
// only says which they are, so it can be tested.
const { waits, toolLabel } = require('./sessions');

const MIN = 60 * 1000;
const LONG_TURN_MS = 2 * MIN; // a turn shorter than this was probably watched
// A result older than this is no longer news: one from before a restart, or
// from during a snooze, is marked on the widget and that is enough.
const NEWS_MS = 2 * MIN;

// Who a session's notifications speak of.
const agentOf = (s) => (s.provider === 'codex' ? 'Codex' : 'Claude');

function forWait(s, name) {
  const w = waits(s)[0];
  const question = w.kind === 'question';
  const what = w.kind === 'plan' ? 'A plan to review' : question ? w.subject : [toolLabel(w.tool), w.subject].filter(Boolean).join(': ');
  return {
    title: question ? `${name} has a question` : `${name} needs you`,
    body: what || (question ? `${agentOf(s)} is waiting for your answer.` : `${agentOf(s)} is waiting for your permission.`),
  };
}

function minutes(ms) {
  const m = Math.round(ms / MIN);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function forResult(s, name) {
  if (s.failure) return { title: `${name} stopped`, body: `The turn ended in an error: ${s.failure}.` };
  return { title: `${name} finished`, body: s.said || `After ${minutes(s.turnMs)}.` };
}

// sessions: iterable of [id, session]; names: id -> what it is called; config:
// { notify, notifyAfterSec, notifyDone }; up: the keys of those already up.
// Returns { list: [{ key, id, kind, title, body }], next }: next is when to
// look again, or null.
function wanted(sessions, { names, config, up, now, snoozeUntil }) {
  if (snoozeUntil && now < snoozeUntil) return { list: [], next: snoozeUntil };
  const list = [];
  let next = Infinity;
  for (const [id, s] of sessions) {
    const name = names.get(id) || agentOf(s);
    if (s.state === 'permission') {
      if (!config.notify) continue;
      // (a cloud session that was already waiting when it was first met: lib/cloud.js)
      if (s.quietWait && s.quietWait === s.since) continue;
      const due = s.since + config.notifyAfterSec * 1000;
      if (due <= now) list.push(Object.assign({ key: `${id}:wait:${s.since}`, id, kind: 'wait' }, forWait(s, name)));
      else next = Math.min(next, due);
    } else if (config.notifyDone && s.state === 'ready' && s.unreadAt && (s.failure || (s.turnMs || 0) >= LONG_TURN_MS)) {
      const key = `${id}:done:${s.unreadAt}`;
      if (up.has(key) || now - s.unreadAt < NEWS_MS) list.push(Object.assign({ key, id, kind: 'done' }, forResult(s, name)));
    }
  }
  return { list, next: next === Infinity ? null : next };
}

// Is this the key of a notification that a session is waiting?
const isWait = (key) => String(key).includes(':wait:');

module.exports = { LONG_TURN_MS, wanted, isWait };
