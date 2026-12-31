// A bar shows how much of a limit is used. Its tick shows how much would
// have been used by now at an even pace. Both are drawn on whole pixels.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetMeter = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const WIDTH = 120;
  const TICK = 2;

  // The width of the fill and the left edge of the tick. Even a little use
  // shows. The tick stays inside the ends, and a limit with no known window
  // has none. Elapsed is the fraction of the window that has passed.
  function measure(percent, elapsed) {
    const fill = percent > 0 ? Math.min(WIDTH, Math.max(2, Math.round((percent / 100) * WIDTH))) : 0;
    const tick = Number.isFinite(elapsed) ? Math.max(0, Math.min(WIDTH - TICK, Math.round(elapsed * WIDTH) - TICK / 2)) : null;
    return { fill, tick };
  }

  return { WIDTH, TICK, measure };
});
