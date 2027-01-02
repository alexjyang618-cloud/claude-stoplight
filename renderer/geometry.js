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

  // A light as it is drawn: a rectangle about its place, its corners rounded
  // (all the way for a round one), as { x, y, width, height, rx, line }. A
  // square one is as heavy to the eye as the round light it stands beside.
  // One in the cloud is hollow, as its mark is: `line` is how thick its line
  // is (nothing for a full light), and the line lies inside where the light's
  // edge would be, so it is no larger than the rest. `form` and `hole` are how
  // far it has come from a full round light to that (0 to 1: see the
  // division, below); left out, it is as it stands.
  function lightBox(place, square, cloud, form = 1, hole = 1) {
    const { x, y, r } = place;
    const half = square ? r * (1 - 0.1 * form) : r;
    const line = cloud ? half + (hollow(r) - half) * hole : 0;
    const side = half - line / 2;
    const rx = square ? side + (r * 0.34 - line / 4 - side) * form : side;
    return { x: x - side, y: y - side, width: 2 * side, height: 2 * side, rx, line };
  }

  // The division. As the lamp opens, its one light divides into the lights of
  // the sessions, as a cell does: every one of them starts where the one light
  // is, as large as it and in its colour, so that together they are that
  // light; they draw apart to their places, each growing smaller on the way;
  // while two of them are near each other they are one body with a waist,
  // which narrows to a neck as they part, and the neck to nothing; and then
  // each comes to its own colour and its own shape. It is drawn frame by frame
  // (app.js), and these say what a frame is.
  const SPLIT_MS = 380; // how long it takes: as long as the lamp's own way to where it opens (style.css)
  const ramp = (t, from, to) => Math.max(0, Math.min(1, (t - from) / (to - from)));
  const smooth = (u) => u * u * (3 - 2 * u);

  // How far each part of it has gone, `ms` after it began, from 0 to 1:
  //   out   how far the lights are from the middle to their places: they are
  //         there a while before the end, which is for their colours
  //   size  and from the one light's size to their own: sooner, so that they
  //         are bodies of their own before they part
  //   join  how much two that are side by side are still joined
  //   stem  and how much each is still joined to the middle, which is where
  //         they part last: wholly, then less and less, so that nothing joins
  //         them at the end, however near each other they come to rest
  //   lamp  how far the one light's colour is its own (it is the housing's ink
  //         while the housing is red, and the housing goes as the lamp opens)
  //   tint  how far each light has come from that colour to its own: once
  //         they have parted, since what is one body is one colour
  //   form  and from round to its own shape
  //   hole  and, one in the cloud, from full to hollow: last, once it is free
  function split(ms) {
    const t = ramp(ms, 0, SPLIT_MS);
    const way = ramp(t, 0, 0.8);
    return {
      out: way < 0.5 ? 2 * way * way : 1 - 2 * (1 - way) * (1 - way),
      size: smooth(ramp(t, 0, 0.6)),
      join: 1 - smooth(ramp(t, 0.36, 0.64)),
      stem: 1 - smooth(ramp(t, 0.42, 0.76)),
      lamp: ramp(t, 0, 0.3),
      tint: smooth(ramp(t, 0.72, 1)),
      form: smooth(ramp(t, 0.5, 1)),
      hole: smooth(ramp(t, 0.76, 1)),
    };
  }

  // Where a light is, and how large, that far into it: `place` is where it
  // comes to rest ({ x, y, r }), `from` how large it starts (the one light's
  // size), and `at` what split() gave.
  function daughter(place, from, at) {
    const c = LAMP_R;
    return { x: c + (place.x - c) * at.out, y: c + (place.y - c) * at.out, r: from + (place.r - from) * at.size };
  }

  // What joins the lights into one body while they divide: the outline of it,
  // as the path of a shape to be drawn under them, in their colour; '' when
  // nothing joins them. `bodies` are the lights as they are seen, round
  // ([{ x, y, r }]), and `at` what split() gave.
  //
  // Each body has a stem towards the middle of the lamp, where they all
  // began, or towards the nearest body that lies between it and there (so one
  // of an outer ring buds from one of the inner ring, and is not a spoke of
  // the whole): as wide as the body where it leaves it, narrowing to a tip,
  // and no longer than LONG of the body's radius from its middle. So two
  // bodies are an hourglass, its waist in the middle, and more of them are
  // petals about the middle; the clefts between them start at the outside and
  // work inwards. As `stem` falls the tip narrows (STEM of the body's radius
  // at the most) and the waist with it, down to a neck; under SNAP the neck
  // parts, and each stem draws back into its body. And two bodies side by
  // side that overlap, or nearly, are filled in between, out towards a belt
  // drawn tight about both, so that they meet in a waist and not in a corner:
  // as far as NECK of the way between their middles, times `join`.
  //
  // (How: how far outside the shape a point is is worked out at the corners
  // of a grid of squares STEP wide, and the outline is drawn through the
  // squares it crosses, from side to side of each. It keeps a hair inside the
  // bodies' own edges, so that a light lying over it is made no fatter by it.)
  const STEM = 0.5;
  const LONG = 2.6;
  const SNAP = 0.3;
  const NECK = 0.6;
  const STEP = 0.5;
  const HAIR = 0.1;
  function joined(bodies, at) {
    const n = bodies.length;
    const c = LAMP_R;
    // each body's stem: which way the middle is, how long the stem, how wide
    // its tip, and the slope of its sides (nothing for one with no stem: it
    // is at the middle, or its stem has drawn back inside it)
    const out = bodies.map((b) => Math.hypot(c - b.x, c - b.y));
    const stems = bodies.map((b, i) => {
      // (towards the nearest body that is a good deal nearer the middle, if there is one)
      let [to, away] = [{ x: c, y: c }, out[i]];
      bodies.forEach((o, j) => {
        const gap = Math.hypot(o.x - b.x, o.y - b.y);
        if (out[j] < 0.75 * out[i] && gap < away) [to, away] = [o, gap];
      });
      const long = Math.min(away, b.r * LONG) * Math.min(1, at.stem / SNAP);
      const tip = b.r * STEM * at.stem;
      if (!(at.stem > 0) || !(long > b.r - tip + 1e-6)) return null;
      const lean = (b.r - tip) / long;
      return { ux: (to.x - b.x) / away, uy: (to.y - b.y) / away, long, tip, lean, level: Math.sqrt(1 - lean * lean) };
    });
    // the pairs that are side by side: which two, and how far their joining
    // reaches (each body with the three nearest it, which are the ones it
    // shows a corner with: at the start every body overlaps every other)
    const pairs = [];
    const taken = new Set(stems.flatMap((s, i) => (s ? [i] : [])));
    const paired = new Set();
    for (let i = 0; i < n && at.join > 0; i++) {
      const near = [];
      for (let j = 0; j < n; j++) {
        const apart = Math.hypot(bodies[j].x - bodies[i].x, bodies[j].y - bodies[i].y);
        // (less, the more of each is inside the other: two that are nearly one have no waist to fill)
        const reach = NECK * at.join * apart * Math.min(1, apart / (bodies[i].r + bodies[j].r));
        if (j !== i && apart > 1e-6 && apart - bodies[i].r - bodies[j].r < reach) near.push([apart, j, reach]);
      }
      for (const [, j, reach] of near.sort((a, b) => a[0] - b[0]).slice(0, 3)) {
        const key = Math.min(i, j) * n + Math.max(i, j);
        if (paired.has(key)) continue;
        paired.add(key);
        pairs.push(i, j, reach);
        taken.add(i).add(j);
      }
    }
    const own = [...taken];
    if (own.length < 2) return '';
    const most = Math.max(0, ...pairs.filter((_, i) => i % 3 === 2)); // the furthest any joining reaches
    const pad = 2 * STEP + most / 4;
    const x0 = Math.min(...own.map((i) => bodies[i].x - bodies[i].r)) - pad;
    const y0 = Math.min(...own.map((i) => bodies[i].y - bodies[i].r)) - pad;
    const nx = Math.ceil((Math.max(...own.map((i) => bodies[i].x + bodies[i].r)) + pad - x0) / STEP);
    const ny = Math.ceil((Math.max(...own.map((i) => bodies[i].y + bodies[i].r)) + pad - y0) / STEP);
    // How far outside the shape each corner of the grid is (inside, it is less
    // than nothing). This is most of the work of a frame, so it is written to
    // be quick: a body too far from a corner to matter to it is passed over.
    const wide = nx + 1;
    const far = new Float64Array(wide * (ny + 1));
    const from = new Float64Array(n);
    const FAR = 1e6;
    for (let j = 0; j <= ny; j++) {
      const y = y0 + j * STEP;
      for (let i = 0; i <= nx; i++) {
        const x = x0 + i * STEP;
        let least = FAR;
        for (let o = 0; o < own.length; o++) {
          const b = own[o];
          const body = bodies[b];
          const s = stems[b];
          const px = x - body.x;
          const py = y - body.y;
          const span = body.r + (s ? s.long : 0) + most + 1;
          const square = px * px + py * py;
          if (square > span * span) {
            from[b] = FAR;
            continue;
          }
          let d = Math.sqrt(square) - body.r;
          if (s) {
            // (along the stem, and across it)
            const along = px * s.ux + py * s.uy;
            const across = Math.abs(px * s.uy - py * s.ux);
            const k = s.level * along - s.lean * across;
            if (k > s.level * s.long) d = Math.sqrt(across * across + (along - s.long) * (along - s.long)) - s.tip;
            else if (k > 0) d = s.level * across + s.lean * along - body.r;
          }
          from[b] = d;
          if (d < least) least = d;
        }
        for (let p = 0; p < pairs.length; p += 3) {
          const a = from[pairs[p]];
          const b = from[pairs[p + 1]];
          const reach = pairs[p + 2];
          const both = reach - (a < b ? b - a : a - b);
          if (both > 0) {
            const d = (a < b ? a : b) - (both * both) / (4 * reach);
            if (d < least) least = d;
          }
        }
        far[j * wide + i] = i === 0 || j === 0 || i === nx || j === ny ? Math.max(least, 0) + HAIR : least + HAIR;
      }
    }
    // The outline, a piece for each square it crosses: where it comes in, on
    // which side it goes out. (The sides of a square: its top is 0, its right
    // 1, its bottom 2, its left 3. Which of its corners are inside says which
    // pieces: the top left counts 8, the top right 4, the bottom right 2, the
    // bottom left 1.)
    const PIECES = [[], [[3, 2]], [[2, 1]], [[3, 1]], [[1, 0]], [[3, 0], [1, 2]], [[2, 0]], [[3, 0]], [[0, 3]], [[0, 2]], [[0, 1], [2, 3]], [[0, 1]], [[1, 3]], [[1, 2]], [[2, 3]], []];
    const next = new Map(); // from the side a piece comes in by: the point there, and the side it goes out by
    const side = (i, j, which) => (which === 0 ? 2 * (j * wide + i) : which === 1 ? 2 * (j * wide + i + 1) + 1 : which === 2 ? 2 * ((j + 1) * wide + i) : 2 * (j * wide + i) + 1);
    const cross = (i, j, which) => {
      const [ai, aj, bi, bj] = which === 0 ? [i, j, i + 1, j] : which === 1 ? [i + 1, j, i + 1, j + 1] : which === 2 ? [i, j + 1, i + 1, j + 1] : [i, j, i, j + 1];
      const [fa, fb] = [far[aj * wide + ai], far[bj * wide + bi]];
      const t = fa / (fa - fb);
      return `${(x0 + (ai + (bi - ai) * t) * STEP).toFixed(2)} ${(y0 + (aj + (bj - aj) * t) * STEP).toFixed(2)}`;
    };
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const o = j * wide + i;
        const which = (far[o] < 0 ? 8 : 0) + (far[o + 1] < 0 ? 4 : 0) + (far[o + wide + 1] < 0 ? 2 : 0) + (far[o + wide] < 0 ? 1 : 0);
        for (const [a, b] of PIECES[which]) next.set(side(i, j, a), [cross(i, j, a), side(i, j, b)]);
      }
    }
    // and the pieces end to end, each ring of them a closed line
    let path = '';
    while (next.size) {
      let at = next.keys().next().value;
      const line = [];
      while (next.has(at)) {
        const [point, to] = next.get(at);
        next.delete(at);
        line.push(point);
        at = to;
      }
      path += `M${line.join('L')}Z`;
    }
    return path;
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
    lightBox,
    SPLIT_MS,
    split,
    daughter,
    joined,
    hit,
    plateY,
    towards,
    bridge,
    inTriangle,
  };
});
