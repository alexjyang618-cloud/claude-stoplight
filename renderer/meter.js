// A bar shows how much of a limit is used. Its tick shows how much would
// have been used by now at an even pace. Both are drawn on whole pixels.
//
// The tick is drawn over the fill, with a pixel of the bar's ground on either
// side of it, so that it is seen there. That hides four pixels of the bar, and
// a fill of two or three of them (one or two percent) would be gone under it.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetMeter = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const WIDTH = 120;
  const TICK = 2;
  const CLEAR = 1; // the bar's ground on either side of the tick
  const SEEN = 2; // the least of a fill that is drawn, and the least that is seen beside the tick

  // How much of a fill this wide is seen with the tick at this place: what is
  // before the tick and its ground, or what is past them, whichever is more.
  function seen(fill, tick) {
    if (tick === null) return fill;
    return Math.max(0, Math.min(fill, tick - CLEAR), fill - (tick + TICK + CLEAR));
  }

  // The width of the fill and the left edge of the tick. Even a little use
  // shows. The tick stays inside the ends, and a limit with no known window
  // has none. Elapsed is the fraction of the window that has passed.
  //
  // In a window's first moments the tick would stand on the first pixels of
  // the bar, and on all of a short fill: it is then put just past the least
  // there is of a fill, a pixel or two from where it belongs, which no eye
  // reads as a pace, so that whatever is used is seen before it.
  function measure(percent, elapsed) {
    const fill = percent > 0 ? Math.min(WIDTH, Math.max(SEEN, Math.round((percent / 100) * WIDTH))) : 0;
    let tick = Number.isFinite(elapsed) ? Math.max(0, Math.min(WIDTH - TICK, Math.round(elapsed * WIDTH) - TICK / 2)) : null;
    if (fill && seen(fill, tick) < SEEN) tick = SEEN + CLEAR;
    return { fill, tick };
  }

  return { WIDTH, TICK, CLEAR, SEEN, seen, measure };
});
