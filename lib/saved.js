// What the widget reads back from its own files, made fit to use. A file can
// hold anything (edited by hand, written by another version, damaged), and
// nothing in one may stop the widget starting.

// A setting that is a number: as one, whole and within its bounds, or the
// usual one when it is no number at all.
function number(v, lo, hi, usual) {
  // (anything else is not asked what number it is: an object can be written
  // so that asking it throws)
  const n = typeof v === 'number' || typeof v === 'string' ? Math.round(Number(v)) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : usual;
}

// No display is further off than this, and the system refuses to be asked
// about a point that is much further.
const FAR = 1e6;
const near = (v) => typeof v === 'number' && Math.abs(v) <= FAR;

// Is this a place on screen?
function point(p) {
  return Boolean(p && near(p.x) && near(p.y));
}

// Is it on one of these displays (`areas`: each display's bounds)?
function onDisplay(p, areas) {
  return point(p) && areas.some((a) => p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height);
}

module.exports = { number, point, onDisplay };
