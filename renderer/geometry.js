// The widget's measurements, shared by the page (which draws it) and the main
// process (which places the window and hit-tests the cursor).
//
// At rest the widget is a lamp in a corner of the screen. On hover a panel
// opens out of it, wide and low: plan usage on a scale across it, then the
// sessions, two abreast, and at their end the lamp with the state beside it. A
// plate as wide as the panel opens over it (under it, in a top corner) with the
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
  const PANEL_W = 580;
  const PANEL_H = 372; // the most the panel can be: the usage of two agents, and three rows of sessions
  const GAP = 6; // between the panel and the plate
  const PLATE_W = PANEL_W;
  const PLATE_H = 196; // the most the plate can be; more than that is scrolled to
  const EDGE = 16; // from the panel's sides to whatever is in it
  const FOOT = 146; // the lamp's end of the panel, across: the state in a word, and the lamp
  const CELL = 44; // how high a session is; two go side by side
  const LAMP_R = 20; // the lamp, opened
  const REST_R = 18; // and at rest
  const LAMP_INSET = 34; // the resting lamp's centre from the window's two near edges
  const OPEN_INSET = 30; // and the opened lamp's from the panel's two
  const WINDOW_H = MARGIN + PANEL_H + GAP + PLATE_H + SLACK;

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
    PANEL_H,
    GAP,
    PLATE_W,
    PLATE_H,
    EDGE,
    FOOT,
    CELL,
    LAMP_R,
    REST_R,
    OPEN_INSET,
    WINDOW_W: MARGIN + PANEL_W + SLACK,
    WINDOW_H,
    LAMP_INSET,
    LIGHTS_MAX,
    lights,
    hit,
  };
});
