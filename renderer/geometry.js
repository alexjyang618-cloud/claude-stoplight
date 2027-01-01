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
  const NAME_MOST = 120; // the most room a session's name has in its row
  // How long the panel takes to open out of the lamp, in ms (style.css draws
  // it): until then what is on it is still partly covered.
  const OPEN_MS = 260;
  const LAMP_R = 20; // the lamp, opened
  const REST_R = 18; // and at rest
  const LAMP_INSET = 34; // the resting lamp's centre from the window's two near edges
  const OPEN_INSET = 30; // and the opened lamp's from the panel's two
  const WINDOW_W = MARGIN + PANEL_W + GAP + PLATE_W + SLACK;
  const WINDOW_H = MARGIN + Math.max(PANEL_H, PLATE_H) + SLACK;

  // The lamp's dial: three quarters of a circle, open at the bottom, from half
  // past seven round over the top to half past four. It is a gauge of the limit
  // that binds first: an arc from where the dial starts, as long as what has
  // been used. The same dial shut and open, only smaller at rest, where it is
  // inside the housing, and as far from its edge as its own line is thick, so
  // that the two are never read as one line drawn twice.
  const DIAL_FROM = 135; // where it starts: degrees on from three o'clock, the way the hands go
  const DIAL_SWEEP = 270; // and how far round it goes
  const DIAL_REST_R = 13.25; // to the middle of its line, at rest
  const DIAL_OPEN_R = 18.75; // and opened
  const DIAL_W = 2.5; // how thick its line is
  const DIAL_LEAST = 2; // the shortest arc there is, in px: anything used is seen
  const LIGHT_R = 5.5; // the one light inside it
  // as small as a working light gets as it breathes; and where nothing may
  // move, how small it is drawn, so that it is not told from a ready one by
  // its colour alone
  const LIGHT_LOW_R = 3.5;

  // How long the dial's arc is for this much used, in degrees: nothing for
  // nothing, the whole dial for a limit that is reached, and never so short
  // that it is not seen (at rest, where a degree is shortest).
  function dial(percent) {
    const used = Math.max(0, Math.min(100, Number(percent) || 0));
    if (!used) return 0;
    // (in tenths of a degree, and the least of them rounded up: it is a least)
    const least = Math.ceil((DIAL_LEAST / (2 * Math.PI * DIAL_REST_R)) * 3600) / 10;
    return Math.max(least, Math.round((used / 100) * DIAL_SWEEP * 10) / 10);
  }

  // The timer that stands beside the resting lamp while a limit that is used up
  // waits for its reset: a ring from twelve o'clock round the way the hands
  // go, as long as the share of the limit's window that is still to wait, and
  // a hand from its middle to its end. It is drawn as the dial is, over a
  // track, and is plainly the lesser of the two: smaller, and a step finer.
  const TIMER_R = 7; // to the middle of its line
  const TIMER_W = 2; // how thick its line is
  const TIMER_OUT = 28; // its middle from the lamp's, along the housing
  // The housing with the timer in it: as round about the timer at one end as
  // about the lamp at the other.
  const REST_TIMED_W = 2 * REST_R + TIMER_OUT;
  // It moves on this many degrees at a time: less than a pixel of its ring at
  // twice the size, so it is drawn again only when it would be seen to have moved.
  const TIMER_STEP = 3;

  // How long the timer's ring is, in degrees: the whole of it when all of the
  // window is still to wait, and nothing once the reset has come (or where
  // there is no telling how long the window is).
  function timer(resetsAt, now, windowMs) {
    if (!(windowMs > 0)) return 0;
    const left = (resetsAt - now) / windowMs;
    if (!(left > 0)) return 0;
    return Math.min(360, Math.round((left * 360) / TIMER_STEP) * TIMER_STEP);
  }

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
    if (n === 1) out.push({ x: c, y: c, r: LIGHT_R });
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

  // How thick the line of a hollow light is (a cloud session's): heavy enough
  // to be seen in the smallest of them, and with a hole still in it.
  const hollow = (r) => Math.max(1.3, r * 0.44);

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

  // The plate can stand taller than the panel, and then the straight way from
  // a session to the plate's far end leaves them both: it crosses the corner
  // between the two. That corner is a triangle, and the pointer in it is still
  // on the widget. With the plate reaching up past the panel, to its left, it
  // is from the plate's top right corner to the panel's top left and top right
  // ones; and the same turned round wherever else the plate is. Returns its
  // three points ([{ x, y }]), or null when the plate reaches no further than
  // the panel does.
  function bridge(panel, plate) {
    if (!panel || !plate) return null;
    const over = panel.y - plate.y;
    const under = plate.y + plate.h - (panel.y + panel.h);
    if (!(over > 0) && !(under > 0)) return null;
    const left = plate.x < panel.x; // which side of the panel the plate is on
    const up = over >= under; // and which way it reaches past it (the further, of both)
    const y = up ? panel.y : panel.y + panel.h;
    return [
      { x: left ? plate.x + plate.w : plate.x, y: up ? plate.y : plate.y + plate.h },
      { x: left ? panel.x : panel.x + panel.w, y },
      { x: left ? panel.x + panel.w : panel.x, y },
    ];
  }

  // Is a point in this triangle (three points), its edges included?
  function inTriangle(t, x, y) {
    if (!Array.isArray(t) || t.length !== 3) return false;
    // which side of the line from a to b the point is on
    const side = (a, b) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    const d = [side(t[0], t[1]), side(t[1], t[2]), side(t[2], t[0])];
    return !(d.some((v) => v < 0) && d.some((v) => v > 0));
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
    NAME_MOST,
    OPEN_MS,
    LAMP_R,
    REST_R,
    OPEN_INSET,
    WINDOW_W,
    WINDOW_H,
    LAMP_INSET,
    DIAL_FROM,
    DIAL_SWEEP,
    DIAL_REST_R,
    DIAL_OPEN_R,
    DIAL_W,
    LIGHT_R,
    LIGHT_LOW_R,
    dial,
    TIMER_R,
    TIMER_W,
    TIMER_OUT,
    REST_TIMED_W,
    TIMER_STEP,
    timer,
    LIGHTS_MAX,
    lights,
    hollow,
    hit,
    plateY,
    towards,
    bridge,
    inTriangle,
  };
});
