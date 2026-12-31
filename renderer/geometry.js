// The widget's measurements, shared by the page (which draws it) and the main
// process (which places the window and hit-tests the cursor).
//
// At rest the widget is a lamp in a corner of the screen. On hover a panel
// opens out of it: plan usage, the sessions, and a foot that holds the state
// and the lamp, which opened has a light in it for each session. A second, narrower plate opens beside the panel with the
// detail of whatever the pointer is on. The window has room for both, always,
// and never changes size: resizing it cannot be done smoothly on Windows.
//
// Everything is in design units (one CSS px at 100% size), on a grid of 4.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetGeometry = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MARGIN = 8; // from the panel to the window's two edges nearest the screen's corner
  const SLACK = 2; // and from the furthest thing drawn to its two far ones
  const PANEL_W = 312;
  const GAP = 6; // between the panel and the plate
  const PLATE_W = 238;
  const EDGE = 16; // from the panel's sides to whatever is in it
  const FOOT = 60; // the panel's foot; the opened lamp ends on the same edge as the times above it
  const LAMP_R = 20; // the lamp, opened
  const REST_R = 18; // and at rest
  const LAMP_INSET = 34; // the resting lamp's centre from the window's two near edges
  const WINDOW_H = 480;
  const PANEL_H = WINDOW_H - MARGIN - SLACK; // the most the panel, or the plate, can be

  // Where the lights of an opened lamp go: one for each session, in the lamp's
  // own box of 40 by 40, as [{ x, y, r }]. One alone is the light the lamp has
  // at rest; two stand side by side; more go round in a ring, the first at the
  // top; more than a ring holds go in two, and more than those hold are left
  // out (the list has them all).
  const LIGHTS_MAX = 18;
  function lights(count) {
    const n = Math.max(0, Math.min(LIGHTS_MAX, Math.floor(count) || 0));
    const c = LAMP_R;
    const out = [];
    const ring = (k, radius, r, turn) => {
      for (let i = 0; i < k; i++) {
        const a = -Math.PI / 2 + (turn || 0) + (i * 2 * Math.PI) / k;
        out.push({ x: c + radius * Math.cos(a), y: c + radius * Math.sin(a), r });
      }
    };
    if (n === 1) out.push({ x: c, y: c, r: 4 });
    else if (n === 2) out.push({ x: c - 5.5, y: c, r: 3.6 }, { x: c + 5.5, y: c, r: 3.6 });
    else if (n <= 6) ring(n, 7.2, 3.1);
    else if (n <= 9) {
      out.push({ x: c, y: c, r: 2.7 });
      ring(n - 1, 9, 2.7);
    } else {
      const inner = Math.floor(n / 3);
      ring(inner, 5.6, 2.2);
      ring(n - inner, 11.6, 2.2, Math.PI / (n - inner));
    }
    return out;
  }

  // Is a point on any of these rectangles ({ x, y, w, h }), or within `pad` of one?
  function hit(rects, x, y, pad) {
    return rects.some((r) => x >= r.x - pad && x < r.x + r.w + pad && y >= r.y - pad && y < r.y + r.h + pad);
  }

  return {
    MARGIN,
    SLACK,
    PANEL_W,
    GAP,
    PLATE_W,
    EDGE,
    FOOT,
    LAMP_R,
    REST_R,
    PANEL_H,
    WINDOW_W: MARGIN + PANEL_W + GAP + PLATE_W + SLACK,
    WINDOW_H,
    LAMP_INSET,
    LIGHTS_MAX,
    lights,
    hit,
  };
});
