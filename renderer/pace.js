// How a usage figure stands against an even pace: the pace that would use
// exactly 100% of a window by the time it resets. Halfway through the week an
// even pace has used 50%; a gauge reading 60% then is 10% over it and will run
// out before the reset if it goes on as it has, and one reading 40% is 10%
// under it, with that much in reserve.
//
// Shared by the page, which draws it, and the tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetPace = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const HOUR = 60 * 60 * 1000;
  // how long each figure's window is, by its key (lib/usage.js), for a figure
  // that does not say so itself (lib/codex-usage.js's do)
  const WINDOW_MS = { session: 5 * HOUR, weekly: 7 * 24 * HOUR, model: 7 * 24 * HOUR };
  // a reset time may be a little further off than a whole window (it is
  // rounded by whoever reports it); any more and it is not this window's
  const SLACK_MS = 5 * 60 * 1000;
  // Figures are whole percents, so in a window's first moments one reply reads
  // as a pace that would empty it in minutes. Until this much of the window
  // has passed, a figure is over the pace or under it, with no time put on it.
  const SETTLED = 0.02;

  // bar: { key, percent, resetsAt, windowMs }. Returns null when there is no telling: a
  // window with no reset time (one that has not begun), or one that has reset.
  //
  //   expected   what an even pace would have used by now, 0 to 100
  //   points     percent - expected, rounded: above 0 is over the pace
  //   state      'over', 'under' or 'even' (within half a point)
  //   runsOutAt  when it reaches 100% going on as it has, if that is before
  //              the reset; null otherwise, once it is already there, and
  //              while the window is too new to say
  function of(bar, now) {
    const windowMs = bar ? (bar.windowMs > 0 ? bar.windowMs : WINDOW_MS[bar.key]) : 0;
    if (!windowMs || !bar.resetsAt || !Number.isFinite(bar.percent)) return null;
    const left = bar.resetsAt - now;
    if (!(left > 0) || left > windowMs + SLACK_MS) return null;
    const elapsed = windowMs - Math.min(left, windowMs);
    const expected = (elapsed / windowMs) * 100;
    // (half a point either way is a point, over as under)
    const points = Math.sign(bar.percent - expected) * Math.round(Math.abs(bar.percent - expected)) || 0;
    const state = points > 0 ? 'over' : points < 0 ? 'under' : 'even';
    let runsOutAt = null;
    if (state === 'over' && bar.percent < 100 && elapsed >= SETTLED * windowMs) {
      const at = bar.resetsAt - windowMs + (elapsed * 100) / bar.percent;
      if (at < bar.resetsAt) runsOutAt = Math.max(now, Math.round(at));
    }
    return { expected, points, state, runsOutAt };
  }

  return { WINDOW_MS, of };
});
