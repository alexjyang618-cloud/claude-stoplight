// What the icon by the clock says when the pointer rests on it: the state of
// the sessions in a line, then each agent's usage in a line of its own. It is
// the widget read without opening it, and without looking at it.
//
// Windows shows 127 characters of it and no more, so what is said is cut to
// fit by saying less of the least: first each agent's figures after its second,
// then all but its first, and only then the note at the end.
//
// A figure too old to go by is not passed off as how things stand: the line
// it is in ends with when it was read, as the panel says it beside the plan.

const Pace = require('../renderer/pace'); // when a figure is too old to go by

const MOST = 127;

// "14:20" today and "Thu" on another day, as the panel says when a figure was read
function readAt(t, now) {
  const d = new Date(t);
  return d.toDateString() === new Date(now).toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { weekday: 'short' });
}

// (one that does not say when it was read is not said to be old)
const old = (b, now) => b.asOf > 0 && Pace.stale(b, now);

// "Claude: 5h 42%, Week 61%", and "(as of 14:20)" after it when any of those
// said is too old to go by: the oldest of them was read then.
function usageLine(p, most, now, when) {
  const bars = (p.bars || []).filter((b) => Number.isFinite(b.percent)).slice(0, most);
  if (!bars.length) return '';
  // (a window that has reset since it was read starts again from nothing)
  const line = `${p.name}: ${bars.map((b) => `${b.label} ${b.resetsAt && now >= b.resetsAt ? 0 : Math.round(b.percent)}%`).join(', ')}`;
  const ages = bars.filter((b) => old(b, now)).map((b) => b.asOf);
  return ages.length ? `${line} (as of ${when(Math.min(...ages), now)})` : line;
}

// When what is said will next change with nothing new read: the first reset
// still to come, or the first moment a figure grows too old to go by; or null.
function nextChange(providers, now) {
  const bars = providers.flatMap((p) => p.bars || []);
  const resets = bars.map((b) => b.resetsAt);
  const ages = bars.filter((b) => b.asOf > 0 && old(b, b.asOf + Pace.STALE_MS)).map((b) => b.asOf + Pace.STALE_MS);
  const ahead = [...resets, ...ages].filter((at) => at > now);
  return ahead.length ? Math.min(...ahead) : null;
}

//   name       the widget's
//   state      the sessions' state in words ("Needs you")
//   sessions   how many there are
//   providers  [{ name, bars: [{ label, percent, resetsAt, asOf }] }], as the panel has them
//   note       a line to end with ("Notifications snoozed until 3:40 PM"), or ''
//   now        the time, by which a figure's window may have reset, or the figure grown old
//   when       how a time a figure was read at is said
function text({ name, state, sessions = 0, providers = [], note = '', now = 0, when = readAt }) {
  const head = `${name}: ${state}${sessions ? ` (${sessions} session${sessions === 1 ? '' : 's'})` : ''}`;
  const tries = [];
  if (note) tries.push([4, note], [2, note], [1, note]);
  tries.push([4, ''], [2, ''], [1, '']);
  for (const [most, end] of tries) {
    const all = [head, ...providers.map((p) => usageLine(p, most, now, when)), end].filter(Boolean).join('\n');
    if (all.length <= MOST) return all;
  }
  return head.slice(0, MOST);
}

module.exports = { MOST, text, nextChange };
