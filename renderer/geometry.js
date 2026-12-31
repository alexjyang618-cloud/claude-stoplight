// The widget's measurements, shared by the page (which draws it) and the main
// process (which places the window and hit-tests the cursor).
//
// At rest the widget is a lamp in a corner of the screen. On hover a panel
// opens out of it: each agent's plan usage, a bar to a limit, then the
// sessions, one to a row, and at their end the lamp. A plate opens beside the
// panel, on the side away from the screen's edge and level with whatever the
// pointer is on, with the detail of it. The window has room for both, always,
// and never changes size: resizing it cannot be done smoothly on Windows.
//
// Everything is in design units (one CSS px at 100% size), on a grid of 4.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetGeometry = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MARGIN = 8; // from the panel to the window's two edges nearest the screen's corner
  const SLACK = 2; // and from the furthest thing drawn to its two far ones
  const PANEL_W = 480;
  const PANEL_H = 440; // the most the panel can be: the usage of two agents, and six sessions or so
  const GAP = 6; // between the panel and the plate
  const PLATE_W = 300;
  const PLATE_H = 480; // the most the plate can be; more than that is scrolled to
  const EDGE = 16; // from the panel's sides to whatever is in it
  const FOOT = 60; // the lamp's end of the panel, across: the lamp and its margins
  const CELL = 28; // how high a session is
  const LAMP_R = 20; // the lamp, opened
  const REST_R = 18; // and at rest
  const LAMP_INSET = 34; // the resting lamp's centre from the window's two near edges
  const OPEN_INSET = 30; // and the opened lamp's from the panel's two
  const WINDOW_W = MARGIN + PANEL_W + GAP + PLATE_W + SLACK;
  const WINDOW_H = MARGIN + Math.max(PANEL_H, PLATE_H) + SLACK;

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

  // Where the plate goes, as how far it is from the window's edge at the lamp's
  // end (the bottom one when the panel hangs from there, `up`; else the top):
  // its top is level with the top of what it describes, which is `at` below
  // the window's, and then it is moved no further than keeps all of it, `tall`
  // as it is, inside the window and no nearer the screen's edge than the panel.
  function plateY(at, tall, up) {
    const highest = up ? SLACK : MARGIN;
    const lowest = WINDOW_H - (up ? MARGIN : SLACK) - tall;
    const top = Math.max(highest, Math.min(lowest, Math.round(at)));
    return up ? WINDOW_H - top - tall : top;
  }

  // Is a pointer that was at `from` and is now at `to` on its way to this
  // rectangle, which is to one side of it? It is while it keeps inside the
  // triangle from where it was to the rectangle's two near corners, as with a
  // menu and its submenu. (The triangle is drawn from a little further back
  // and to a little past the corners: `slack`.)
  function towards(from, to, rect, slack) {
    const right = rect.x + rect.w;
    const near = from.x > right ? right : from.x < rect.x ? rect.x : from.x;
    const moved = (to.x - from.x) * Math.sign(near - from.x);
    if (!(moved > 0)) return false;
    const along = Math.min(1, (moved + slack) / (Math.abs(near - from.x) + slack));
    const edge = (y) => from.y + (y - from.y) * along;
    return to.y >= edge(rect.y - slack) && to.y <= edge(rect.y + rect.h + slack);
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
    WINDOW_W,
    WINDOW_H,
    LAMP_INSET,
    LIGHTS_MAX,
    lights,
    hit,
    plateY,
    towards,
  };
});
