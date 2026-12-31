// How a usage figure stands against an even pace: the pace that would use
// exactly 100% of a window by the time it resets. Halfway through the week an
// even pace has used 50%; a figure reading 60% then is 10 points over it and
// will run out before the reset if it goes on as it has, and one reading 40%
// is 10 points under it, on course to end the week at 80%.
//
// From that, the two things the widget says about a limit: where it is heading
// (what it will have reached by its reset, or when it runs out before that),
// and how much attention that wants.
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
  // has passed, nothing is said of where a figure leads.
  const SETTLED = 0.02;
  // For the same reason a point or two either side of an even pace is on it:
  // that much is one reply, and nothing to act on.
  const TOLERANCE = 3;
  const NEAR = 90; // a figure this high is nearly at its limit

  // bar: { key, percent, resetsAt, windowMs }. Returns null when there is no telling: a
  // window with no reset time (one that has not begun), or one that has reset.
  //
  //   expected   what an even pace would have used by now, 0 to 100
  //   elapsed    how much of the window has passed, 0 to 1
  //   points     percent - expected, rounded: above 0 is over the pace
  //   state      'over' or 'under' by TOLERANCE points or more, else 'even'
  //   settled    whether enough of the window has passed to say where it leads
  //   projected  the percent it reaches by the reset going on as it has (it
  //              may be more than 100); null until settled
  //   runsOutAt  when it reaches 100% going on as it has, if it is over the
  //              pace and that is before the reset; null otherwise, once it is
  //              already there, and until settled
  function of(bar, now) {
    const windowMs = bar ? (bar.windowMs > 0 ? bar.windowMs : WINDOW_MS[bar.key]) : 0;
    if (!windowMs || !bar.resetsAt || !Number.isFinite(bar.percent)) return null;
    const left = bar.resetsAt - now;
    if (!(left > 0) || left > windowMs + SLACK_MS) return null;
    const passed = windowMs - Math.min(left, windowMs);
    const elapsed = passed / windowMs;
    const expected = elapsed * 100;
    // (half a point either way is a point, over as under)
    const points = Math.sign(bar.percent - expected) * Math.round(Math.abs(bar.percent - expected)) || 0;
    const state = points >= TOLERANCE ? 'over' : points <= -TOLERANCE ? 'under' : 'even';
    const settled = elapsed >= SETTLED;
    const projected = settled ? Math.round(bar.percent / elapsed) : null;
    let runsOutAt = null;
    if (state === 'over' && bar.percent < 100 && settled) {
      const at = bar.resetsAt - windowMs + (passed * 100) / bar.percent;
      if (at < bar.resetsAt) runsOutAt = Math.max(now, Math.round(at));
    }
    return { expected, elapsed, points, state, settled, projected, runsOutAt };
  }

  // How much attention a figure wants, by where it is heading and not by how
  // full it is: 95% with three minutes of its window left is no worry, and 40%
  // a tenth of the way in is one.
  //   'red'    it is at its limit, or nearly there and over the pace
  //   'amber'  going on as it has, it runs out before it resets
  //   ''       it lasts
  // One with no pace to judge it by (a limit with no window) is amber once it
  // is nearly gone, since nothing better can be said.
  function tone(percent, pace) {
    if (percent >= 100) return 'red';
    if (!pace) return percent >= NEAR ? 'amber' : '';
    if (pace.state !== 'over') return '';
    if (percent >= NEAR) return 'red';
    return pace.runsOutAt ? 'amber' : '';
  }

  // The one of these figures ([{ percent, pace, stale }]) that binds first. It
  // is what the lamp's ring shows. One at its limit comes before any that is
  // not; then the one that runs out soonest, of those that run out before
  // they reset; then the fullest. One too old to trust gives way to any that
  // is not. Returns null when there are none.
  function tightest(list) {
    const all = (list || []).filter((r) => r && Number.isFinite(r.percent));
    const fresh = all.filter((r) => !r.stale);
    // [how pressing, and among those as pressing, which first]
    const weigh = (r) => {
      if (r.percent >= 100) return [3, 0];
      const t = tone(r.percent, r.pace);
      if (t && r.pace && r.pace.runsOutAt) return [2, -r.pace.runsOutAt];
      return [t ? 1 : 0, r.percent];
    };
    let best = null;
    let most = null;
    for (const r of fresh.length ? fresh : all) {
      const w = weigh(r);
      if (!most || w[0] > most[0] || (w[0] === most[0] && w[1] > most[1])) {
        most = w;
        best = r;
      }
    }
    return best;
  }

  return { WINDOW_MS, TOLERANCE, NEAR, of, tone, tightest };
});
