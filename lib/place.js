// Where the widget's window goes.
//
// What is remembered of its place is the lamp and not the window: the lamp's
// centre on screen, and which edges of the work area the window was left
// against. The lamp sits in whichever corner of the window is nearest the
// screen's, and the panel opens away from that corner. Everything here is
// worked out from that; main.js asks Windows for the work area and moves the
// window.
//
// A corner is 'br', 'bl', 'tr' or 'tl': the window's corner that holds the
// lamp. `f` is the window as it is at the size set: { width, height, inset },
// with `inset` how far the lamp's centre is from the two edges beside it. `a`
// is the work area of the display the lamp is on: { x, y, width, height },
// where x and y may be less than nothing. All of it is in screen px.

// the lamp's centre, from the window's top-left
const lampOffset = (f, c) => ({ x: c[1] === 'l' ? f.inset : f.width - f.inset, y: c[0] === 't' ? f.inset : f.height - f.inset });

function windowAt(f, lamp, c) {
  const o = lampOffset(f, c);
  return { x: Math.round(lamp.x - o.x), y: Math.round(lamp.y - o.y) };
}

function lampAt(f, pos, c) {
  const o = lampOffset(f, c);
  return { x: pos.x + o.x, y: pos.y + o.y };
}

// Which quarter of its display the lamp is in. A docked edge decides its own
// axis, so a window against the right edge always opens to the left.
function cornerFor(a, lamp, dock) {
  const d = dock || {};
  const v = Boolean(d.top) !== Boolean(d.bottom) ? (d.top ? 't' : 'b') : lamp.y < a.y + a.height / 2 ? 't' : 'b';
  const h = Boolean(d.left) !== Boolean(d.right) ? (d.left ? 'l' : 'r') : lamp.x < a.x + a.width / 2 ? 'l' : 'r';
  return v + h;
}

// keep the whole window inside a work area
function clampTo(f, a, p, c) {
  // (on a display smaller than the window, the lamp's corner is the one kept)
  const fit = (v, from, room, size, far) => (size > room ? (far ? from + room - size : from) : Math.min(Math.max(v, from), from + room - size));
  return {
    x: Math.round(fit(p.x, a.x, a.width, f.width, c[1] === 'r')),
    y: Math.round(fit(p.y, a.y, a.height, f.height, c[0] === 'b')),
  };
}

// Which work-area edges a rectangle touches.
function dockOf(a, r, tol) {
  return {
    left: Math.abs(r.x - a.x) <= tol,
    right: Math.abs(r.x + r.width - (a.x + a.width)) <= tol,
    top: Math.abs(r.y - a.y) <= tol,
    bottom: Math.abs(r.y + r.height - (a.y + a.height)) <= tol,
  };
}

// Of those, the ones the window is docked to. Only the two beside the lamp
// count: on a small display the window's far edge can reach the opposite side
// of the work area, and a dock recorded there would carry the lamp across the
// screen the next time the window is placed.
function lampSide(dock, c) {
  return {
    left: Boolean(dock.left) && c[1] === 'l',
    right: Boolean(dock.right) && c[1] === 'r',
    top: Boolean(dock.top) && c[0] === 't',
    bottom: Boolean(dock.bottom) && c[0] === 'b',
  };
}

// Where the window goes for a lamp remembered at this point: { pos, corner }.
// The docked edges are snapped to the work area as it is now, and the whole of
// it is kept inside that.
function place(f, a, lamp, dock) {
  const corner = cornerFor(a, lamp, dock);
  const d = dock || {};
  let { x, y } = windowAt(f, lamp, corner);
  if (d.left) x = a.x;
  if (d.right) x = a.x + a.width - f.width;
  if (d.top) y = a.y;
  if (d.bottom) y = a.y + a.height - f.height;
  return { pos: clampTo(f, a, { x, y }, corner), corner };
}

// The lamp has been dragged to this point and let go. Where that is decides
// the corner; the window is brought back on screen round it, and the lamp and
// the edges it is docked to (those within `tol`) are remembered as they then
// are: { pos, corner, lamp, dock }.
function settle(f, a, lamp, tol) {
  const corner = cornerFor(a, lamp, null);
  const pos = clampTo(f, a, windowAt(f, lamp, corner), corner);
  const dock = lampSide(dockOf(a, { x: pos.x, y: pos.y, width: f.width, height: f.height }, tol), corner);
  return { pos, corner, lamp: lampAt(f, pos, corner), dock };
}

module.exports = { lampAt, cornerFor, dockOf, lampSide, place, settle };
