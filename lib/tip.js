// What the icon by the clock says when the pointer rests on it: the state of
// the sessions in a line, then each agent's usage in a line of its own. It is
// the widget read without opening it, and without looking at it.
//
// Windows shows 127 characters of it and no more, so what is said is cut to
// fit by saying less of the least: first each agent's figures after its second,
// then all but its first, and only then the note at the end.

const MOST = 127;

// "Claude: 5h 42%, Week 61%"
function usageLine(p, most) {
  const bars = (p.bars || []).filter((b) => Number.isFinite(b.percent)).slice(0, most);
  if (!bars.length) return '';
  return `${p.name}: ${bars.map((b) => `${b.label} ${Math.round(b.percent)}%`).join(', ')}`;
}

//   name       the widget's
//   state      the sessions' state in words ("Needs you")
//   sessions   how many there are
//   providers  [{ name, bars: [{ label, percent }] }], as the panel has them
//   note       a line to end with ("Notifications snoozed until 3:40 PM"), or ''
function text({ name, state, sessions = 0, providers = [], note = '' }) {
  const head = `${name}: ${state}${sessions ? ` (${sessions} session${sessions === 1 ? '' : 's'})` : ''}`;
  const tries = [];
  if (note) tries.push([4, note], [2, note], [1, note]);
  tries.push([4, ''], [2, ''], [1, '']);
  for (const [most, end] of tries) {
    const all = [head, ...providers.map((p) => usageLine(p, most)), end].filter(Boolean).join('\n');
    if (all.length <= MOST) return all;
  }
  return head.slice(0, MOST);
}

module.exports = { MOST, text };
