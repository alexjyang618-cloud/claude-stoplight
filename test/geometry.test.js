const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const G = require('../renderer/geometry.js');

const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
// a length from the rules for exactly this selector
const px = (selector, prop) => {
  for (const m of css.matchAll(/(?:^|\n)([^\n{}@][^{}]*)\{([^}]*)\}/g)) {
    if (m[1].split(',').some((sel) => sel.trim() === selector)) {
      const v = new RegExp(`(?:^|[\\s;])${prop}: (-?[\\d.]+)px`).exec(m[2]);
      if (v) return Number(v[1]);
    }
  }
  return assert.fail(`no ${prop} for ${selector}`);
};

test('the window has room for the panel at its tallest and the plate beside it', () => {
  assert.equal(G.MARGIN + G.PANEL_W + G.GAP + G.PLATE_W + G.SLACK, G.WINDOW_W);
  assert.equal(G.MARGIN + Math.max(G.PANEL_H, G.PLATE_H) + G.SLACK, G.WINDOW_H);
  // (the way from one to the other is on the widget: main.js counts this much around each as it)
  assert.ok(G.GAP <= G.MARGIN);
});

test('the style sheet is drawn to the same measurements', () => {
  assert.equal(px('#root', 'width'), G.WINDOW_W);
  assert.equal(px('#root', 'height'), G.WINDOW_H);
  assert.equal(px('#panel', 'width'), G.PANEL_W);
  assert.equal(px('#panel', 'max-height'), G.PANEL_H);
  assert.equal(px('#plate', 'width'), G.PLATE_W);
  assert.equal(px('#plate', 'max-height'), G.PLATE_H);
  assert.equal(px('.r #panel', 'right'), G.MARGIN);
  assert.equal(px('.l #panel', 'left'), G.MARGIN);
  // the plate is beside the panel, the gap between them
  assert.equal(px('.r #plate', 'right'), G.MARGIN + G.PANEL_W + G.GAP);
  assert.equal(px('.l #plate', 'left'), G.MARGIN + G.PANEL_W + G.GAP);
  assert.equal(px('#foot', 'width'), G.FOOT);
});

test('the usage columns and the gaps between them fill the panel between its margins', () => {
  const { WIDTH, TICK } = require('../renderer/meter.js');
  const padding = /#usage\s*\{[^}]*padding: \d+px (\d+)px \d+px;/.exec(css);
  assert.equal(Number(padding[1]), G.EDGE);
  const grid = /\.limit\s*\{[^}]*grid-template-columns: ([^;]+);/.exec(css);
  const columns = grid[1].trim().split(/\s+/).map((size) => Number(size.replace(/px$/, '')));
  assert.deepEqual(columns, [84, 10, WIDTH, 8, 40, 12, 108, 10, 56]);
  assert.equal(columns.reduce((sum, width) => sum + width, 0), G.PANEL_W - 2 * G.EDGE);
  assert.equal(px('.track .tick', 'width'), TICK);
  // what is highlighted under the pointer is as far from the panel's edge everywhere: an agent's part, a session, the lamp's end
  const out = Number(/\.prov\s*\{[^}]*margin: 0 -(\d+)px;/.exec(css)[1]);
  assert.equal(Number(/\.prov\s*\{[^}]*padding: \d+px (\d+)px;/.exec(css)[1]), out); // (so what is in it stays where it is)
  assert.equal(Number(/#list\s*\{[^}]*padding: 0 (\d+)px;/.exec(css)[1]), G.EDGE - out);
  assert.equal(px('#foot::before', 'inset'), G.EDGE - out);
});

test('a row with a bar on the plate has 110 for its name, and the rest adds up to the width of the plate', () => {
  const columns = px('#plate .shares td:nth-child(2)', 'width') + px('#plate .shares td:nth-child(3)', 'width') + px('#plate .shares td:last-child', 'width');
  assert.equal(110 + px('#plate .shares th', 'padding-right') + columns, G.PLATE_W - 2 * G.EDGE);
  assert.equal(px('#plate .part', 'width'), G.PLATE_W);
});

test('the panel takes as long to open as the page counts on', () => {
  // (a button on it takes no answer until it has been in full sight for a moment: app.js, armFrom)
  const opening = /#root\.open #panel\s*\{[^}]*transition: clip-path ([\d.]+)s/.exec(css);
  assert.equal(Math.round(Number(opening[1]) * 1000), G.OPEN_MS);
});

test('the foot is the lamp alone, with the lamp in the middle of it', () => {
  assert.equal(px('#foot', 'height'), G.FOOT);
  assert.equal(G.FOOT, 2 * G.OPEN_INSET);
  assert.ok(G.FOOT >= 2 * G.LAMP_R + 2 * G.MARGIN);
});

test('a single session is level with the lamp, and so are the buttons of one that is asking', () => {
  assert.equal(px('.row', 'grid-template-rows'), G.CELL);
  // (its name has this much room at the most, and the names are one column: app.js sets --name-w)
  assert.equal(px('.name', 'max-width'), G.NAME_MOST);
  assert.ok(/\.row\s*\{[^}]*grid-template-columns: 17px var\(--name-w, auto\) /.test(css));
  // the lamp's end of the list is its bottom in a bottom corner and its top in a top one
  assert.equal(px('.b #sessions', 'padding-bottom') + G.CELL / 2, G.OPEN_INSET);
  assert.equal(px('.t #sessions', 'padding-top') + G.CELL / 2, G.OPEN_INSET);
  // (the buttons are the last thing in their row, which is then nearer the panel's edge)
  const under = px('.b #sessions:has(.row:first-child > .acts:not([hidden]))', 'padding-bottom') + px('.acts', 'margin-bottom');
  assert.equal(under + px('.act', 'height') / 2, G.OPEN_INSET);
});

test('at rest the lamp is in the middle of its housing; opened, it is as far from one edge of the panel as from the other', () => {
  for (const [side, prop] of [['.r', 'right'], ['.l', 'left'], ['.b', 'bottom'], ['.t', 'top']]) {
    assert.equal(px(`${side} #lamp`, prop) + G.LAMP_R, G.LAMP_INSET, `${side} lamp`);
    assert.equal(px(`${side} #rest`, prop) + G.REST_R, G.LAMP_INSET, `${side} rest`);
    assert.equal(px(`${side}.open #lamp`, prop) + G.LAMP_R, G.MARGIN + G.OPEN_INSET, `${side} opened`);
  }
  assert.equal(px('#lamp', 'width'), 2 * G.LAMP_R);
  assert.equal(px('#rest', 'height'), 2 * G.REST_R);
  // (and the lamp's end of the panel is at least as tall as the lamp and its margins)
  assert.ok(px('#deck', 'min-height') >= 2 * G.OPEN_INSET);
});

test('the opened lamp has a light for each session, all inside its ring and none on another', () => {
  assert.deepEqual(G.lights(0), []);
  // (one alone is the light the lamp has at rest, in the same place)
  assert.deepEqual(G.lights(1), [{ x: G.LAMP_R, y: G.LAMP_R, r: G.LIGHT_R }]);
  assert.equal(px('#light-dot', 'r'), G.LIGHT_R);
  // (as small as it gets when it breathes is how it is drawn where nothing may move)
  assert.equal(px('.lamp-working #light-dot', 'r'), G.LIGHT_LOW_R);
  assert.ok(css.includes(`50% { transform: scale(var(--low, ${(G.LIGHT_LOW_R / G.LIGHT_R).toFixed(3)})); }`));
  // (a hollow light breathes less deeply: its line would thin away)
  assert.ok(css.includes('--low: 0.82;'));
  for (let n = 1; n <= 30; n++) {
    const list = G.lights(n);
    assert.equal(list.length, Math.min(n, G.LIGHTS_MAX), `${n} sessions`);
    for (const [i, p] of list.entries()) {
      assert.ok(Math.hypot(p.x - G.LAMP_R, p.y - G.LAMP_R) + p.r <= G.DIAL_OPEN_R - G.DIAL_W / 2 - 1, `${n}: light ${i} is inside the dial`);
      for (const q of list.slice(i + 1)) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= p.r + q.r + 0.9, `${n}: two lights touch`);
    }
  }
  // two stand side by side; more go round, the first at the top
  assert.equal(G.lights(2)[0].y, G.lights(2)[1].y);
  assert.ok(G.lights(5).every((p) => p.y >= G.lights(5)[0].y - 1e-9));
});

test('the plate is level with what it describes, and moved only as far as keeps it in the window', () => {
  // in a bottom corner: how far its bottom is from the window's bottom
  assert.equal(G.plateY(100, 200, true), G.WINDOW_H - 300);
  assert.equal(G.plateY(400, 200, true), G.MARGIN); // no lower than the panel
  assert.equal(G.plateY(0, 200, true), G.WINDOW_H - G.SLACK - 200);
  // in a top one: how far its top is from the window's top
  assert.equal(G.plateY(100, 200, false), 100);
  assert.equal(G.plateY(0, 200, false), G.MARGIN); // no higher than the panel
  assert.equal(G.plateY(400, 200, false), G.WINDOW_H - G.SLACK - 200);
  // and at its tallest it is wholly inside, wherever it is wanted
  for (const up of [true, false]) {
    for (let at = -50; at <= G.WINDOW_H + 50; at += 25) assert.equal(G.plateY(at, G.PLATE_H, up), G.MARGIN);
    assert.ok(Number.isInteger(G.plateY(100.4, 200, up)));
  }
});

test('the pointer is on its way to the plate while it keeps between where it was and the near corners', () => {
  const plate = { x: 0, y: 100, w: 300, h: 200 };
  const from = { x: 500, y: 150 };
  assert.ok(G.towards(from, { x: 450, y: 150 }, plate, 6)); // straight at it
  assert.ok(G.towards(from, { x: 400, y: 210 }, plate, 6)); // at its lower corner
  assert.ok(G.towards(from, { x: 400, y: 128 }, plate, 6)); // at its upper one
  assert.ok(!G.towards(from, { x: 450, y: 240 }, plate, 6)); // down past it
  assert.ok(!G.towards(from, { x: 450, y: 110 }, plate, 6)); // up past it
  assert.ok(!G.towards(from, { x: 499, y: 178 }, plate, 6)); // down the list, a little to the side
  assert.ok(!G.towards(from, { x: 520, y: 150 }, plate, 6)); // away
  assert.ok(!G.towards(from, from, plate, 6)); // nowhere
  assert.ok(G.towards(from, { x: 302, y: 304 }, plate, 6)); // all but there, and a little out
  // the same the other way round, from a left corner
  const right = { x: 700, y: 100, w: 300, h: 200 };
  assert.ok(G.towards(from, { x: 600, y: 210 }, right, 6));
  assert.ok(!G.towards(from, { x: 450, y: 150 }, right, 6));
  // from on the plate itself there is no way to it
  assert.ok(!G.towards({ x: 100, y: 150 }, { x: 90, y: 150 }, plate, 6));
});

test('where the plate stands taller than the panel, the corner between the two is a way from one to the other', () => {
  // a bottom right corner: the plate is to the panel's left, and reaches up past it
  const panel = { x: 308, y: 200, w: 480, h: 282 };
  const tall = { x: 2, y: 2, w: 300, h: 480 };
  assert.deepEqual(G.bridge(panel, tall), [{ x: 302, y: 2 }, { x: 308, y: 200 }, { x: 788, y: 200 }]);
  // a top right one: it reaches down past it
  const hung = { x: 308, y: 8, w: 480, h: 282 };
  const down = { x: 2, y: 8, w: 300, h: 480 };
  assert.deepEqual(G.bridge(hung, down), [{ x: 302, y: 488 }, { x: 308, y: 290 }, { x: 788, y: 290 }]);
  // and the two left corners, where the plate is to the panel's right
  const left = { x: 8, y: 200, w: 480, h: 282 };
  assert.deepEqual(G.bridge(left, { x: 494, y: 2, w: 300, h: 480 }), [{ x: 494, y: 2 }, { x: 488, y: 200 }, { x: 8, y: 200 }]);
  assert.deepEqual(G.bridge({ x: 8, y: 8, w: 480, h: 282 }, { x: 494, y: 8, w: 300, h: 480 }), [{ x: 494, y: 488 }, { x: 488, y: 290 }, { x: 8, y: 290 }]);
  // a plate no taller than the panel, or level with one end of it, has no such corner
  assert.equal(G.bridge(panel, { x: 2, y: 240, w: 300, h: 200 }), null);
  assert.equal(G.bridge(panel, { x: 2, y: 200, w: 300, h: 282 }), null);
  assert.equal(G.bridge(panel, null), null);
  assert.equal(G.bridge(null, tall), null);
});

test('the straight way from a session to the far end of a tall plate is on the widget all along', () => {
  const panel = { x: 308, y: 200, w: 480, h: 282 };
  const plate = { x: 2, y: 2, w: 300, h: 480 };
  const corner = G.bridge(panel, plate);
  const on = (x, y) => G.hit([panel, plate], x, y, 8) || G.inTriangle(corner, x, y);
  // from the ends of the lowest row and of the highest, to every part of the plate's near edge
  for (const from of [{ x: 780, y: 470 }, { x: 320, y: 470 }, { x: 780, y: 210 }, { x: 540, y: 340 }]) {
    for (let y = plate.y; y <= plate.y + plate.h; y += 6) {
      for (let i = 0; i <= 200; i++) {
        const at = { x: from.x + ((plate.x + plate.w - from.x) * i) / 200, y: from.y + ((y - from.y) * i) / 200 };
        assert.ok(on(at.x, at.y), `from ${from.x},${from.y} to the plate at ${y}: off at ${Math.round(at.x)},${Math.round(at.y)}`);
      }
    }
  }
  // without the corner it is not
  assert.ok(!G.hit([panel, plate], 540, 110, 8));
  assert.ok(on(540, 110));
});

test('a point is in a triangle when it is on it or on its edge, whichever way round its points are given', () => {
  const t = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
  for (const points of [t, [t[2], t[1], t[0]]]) {
    assert.ok(G.inTriangle(points, 2, 2));
    assert.ok(G.inTriangle(points, 0, 0)); // a corner
    assert.ok(G.inTriangle(points, 5, 5)); // an edge
    assert.ok(!G.inTriangle(points, 6, 6));
    assert.ok(!G.inTriangle(points, -1, 2));
    assert.ok(!G.inTriangle(points, 2, -1));
  }
  assert.ok(!G.inTriangle(null, 1, 1));
  assert.ok(!G.inTriangle([t[0], t[1]], 1, 1));
});

test('the dial is inside the housing at rest and is the lamp\'s edge when opened, and is drawn to those measurements', () => {
  // at rest: as far from the housing's edge, which is a line of 1px, as its own line is thick
  assert.ok(G.DIAL_REST_R + G.DIAL_W / 2 <= G.REST_R - 1 - G.DIAL_W);
  assert.equal(html.match(/<circle id="dial-(?:track|arc)"[^>]* r="([\d.]+)"/g).length, 2);
  for (const m of html.matchAll(/<circle id="dial-(?:track|arc)"[^>]* r="([\d.]+)"/g)) assert.equal(Number(m[1]), G.DIAL_REST_R);
  assert.ok(G.DIAL_OPEN_R + G.DIAL_W / 2 <= G.LAMP_R);
  // (and the one light is well inside it)
  assert.ok(G.LIGHT_R + 4 <= G.DIAL_REST_R - G.DIAL_W / 2);
  assert.equal(px('#dial circle', 'r'), G.DIAL_REST_R);
  assert.equal(px('.open #dial circle', 'r'), G.DIAL_OPEN_R);
  assert.equal(px('#dial circle', 'stroke-width'), G.DIAL_W);
  // three quarters of a circle, open at the bottom: as far to one side of straight down as to the other
  assert.equal(G.DIAL_SWEEP, 270);
  assert.equal(G.DIAL_FROM - 90, 90 - (G.DIAL_FROM + G.DIAL_SWEEP - 360));
  assert.ok(css.includes(`stroke-dasharray: ${G.DIAL_SWEEP} ${360 - G.DIAL_SWEEP};`));
  assert.ok(html.includes(`<g id="dial" transform="rotate(${G.DIAL_FROM} ${G.LAMP_R} ${G.LAMP_R})"`));
  // (measured in degrees: the dial's two, and the timer's ring)
  assert.equal((html.match(/<circle id="dial-(?:track|arc)"[^>]* pathLength="360"/g) || []).length, 2);
  assert.equal((html.match(/pathLength="360"/g) || []).length, 3);
});

test('the dial\'s arc is as long as what has been used, and anything used is seen', () => {
  assert.equal(G.dial(0), 0);
  assert.equal(G.dial(50), G.DIAL_SWEEP / 2);
  assert.equal(G.dial(100), G.DIAL_SWEEP);
  // (more than all of it is all of it, and no figure is nothing used)
  assert.equal(G.dial(140), G.DIAL_SWEEP);
  for (const none of [-5, NaN, undefined, null, 'x']) assert.equal(G.dial(none), 0, String(none));
  // never shorter than 2px, at rest, where a degree is shortest
  const px2 = (degrees) => (degrees / 360) * 2 * Math.PI * G.DIAL_REST_R;
  assert.ok(px2(G.dial(1)) >= 2);
  assert.ok(px2(G.dial(1)) < 2.1);
  assert.equal(G.dial(1), G.dial(2));
  // and it only ever grows with what is used
  for (let p = 1; p <= 100; p++) assert.ok(G.dial(p) >= G.dial(p - 1), `${p}%`);
  assert.ok(G.dial(71) > G.dial(5) && G.dial(92) > G.dial(71));
});

test('a point is on the widget when it is on one of its parts, or near enough', () => {
  const panel = { x: 100, y: 50, w: 200, h: 100 };
  const plate = { x: 0, y: 60, w: 94, h: 40 };
  assert.ok(G.hit([panel], 100, 50, 0));
  assert.ok(!G.hit([panel], 300, 100, 0));
  assert.ok(G.hit([panel], 303, 100, 4));
  assert.ok(!G.hit([panel], 97, 100, 0));
  assert.ok(G.hit([panel, plate], 97, 80, 8)); // crossing from one to the other
  assert.ok(!G.hit([panel, plate], 40, 140, 8)); // but not all of what lies between
  assert.ok(!G.hit([], 10, 10, 8));
});

test('a hollow light has a line that is seen and a hole in it, however many lights there are', () => {
  for (let n = 1; n <= G.LIGHTS_MAX; n++) {
    for (const { r } of G.lights(n)) {
      const line = G.hollow(r);
      assert.ok(line >= 1.3, `${n} lights: a line of ${line}`);
      // the line lies inside the light's edge, and what it leaves is the hole
      assert.ok(r - line >= 0.85, `${n} lights: a hole of ${r - line} in ${r}`);
    }
  }
});

// ------------------------------------------------------------ the division

// What joins the lights, as the rings of its outline ([[x, y], ...] each), and
// whether a point is inside a ring.
const rings = (path) => path.split('M').filter(Boolean).map((ring) => ring.replace('Z', '').split('L').map((p) => p.split(' ').map(Number)));
const within = (ring, x, y) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [ring[i], ring[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const inShape = (path, x, y) => rings(path).filter((ring) => within(ring, x, y)).length % 2 === 1;
// the lights of so many sessions, that long into the division
const bodiesAt = (n, ms) => G.lights(n).map((place) => G.daughter(place, G.LIGHT_R, G.split(ms)));

test('a light is drawn as it always was: round or a rounded square, full or hollow', () => {
  const place = { x: 12.8, y: 20, r: 3.1 };
  assert.deepEqual(G.lightBox(place, false, false), { x: 12.8 - 3.1, y: 20 - 3.1, width: 6.2, height: 6.2, rx: 3.1, line: 0 });
  // a square one is as heavy to the eye as the round light it stands beside
  const half = 3.1 * 0.9;
  assert.deepEqual(G.lightBox(place, true, false), { x: 12.8 - half, y: 20 - half, width: 2 * half, height: 2 * half, rx: 3.1 * 0.34, line: 0 });
  // one in the cloud is hollow: its line lies inside where the light's edge would be
  const line = G.hollow(3.1);
  assert.deepEqual(G.lightBox(place, false, true), { x: 12.8 - (3.1 - line / 2), y: 20 - (3.1 - line / 2), width: 2 * (3.1 - line / 2), height: 2 * (3.1 - line / 2), rx: 3.1 - line / 2, line });
  const square = G.lightBox(place, true, true);
  assert.equal(square.width + square.line, 2 * half);
  assert.equal(square.rx, 3.1 * 0.34 - line / 4);
});

test('as it begins to divide every light is the one light: in the middle, as large, round and full', () => {
  const at = G.split(0);
  assert.deepEqual(at, { out: 0, size: 0, join: 1, stem: 1, lamp: 0, tint: 0, form: 0, hole: 0 });
  for (let n = 1; n <= G.LIGHTS_MAX; n++) {
    for (const place of G.lights(n)) assert.deepEqual(G.daughter(place, G.LIGHT_R, at), { x: G.LAMP_R, y: G.LAMP_R, r: G.LIGHT_R });
    // (and nothing is drawn under them: together they are that light and no more)
    assert.equal(G.joined(bodiesAt(n, 0), at), '', `${n} lights`);
  }
  // whatever it is to be: a square one is round, and one in the cloud has no hole yet
  for (const [square, cloud] of [[true, false], [false, true], [true, true]]) {
    const box = G.lightBox({ x: 20, y: 20, r: G.LIGHT_R }, square, cloud, at.form, at.hole);
    assert.equal(box.rx, box.width / 2);
    assert.equal((box.width + box.line) / 2, G.LIGHT_R);
    if (cloud) assert.equal(box.width / 2 - box.line / 2, 0, 'no hole');
  }
});

test('when it has divided every light is in its place, as it is drawn, and nothing joins them', () => {
  for (const ms of [G.SPLIT_MS, G.SPLIT_MS + 1, 10 * G.SPLIT_MS]) {
    const at = G.split(ms);
    assert.deepEqual(at, { out: 1, size: 1, join: 0, stem: 0, lamp: 1, tint: 1, form: 1, hole: 1 });
    for (let n = 1; n <= G.LIGHTS_MAX; n++) {
      for (const place of G.lights(n)) {
        const now = G.daughter(place, G.LIGHT_R, at);
        for (const side of ['x', 'y', 'r']) assert.ok(Math.abs(now[side] - place[side]) < 1e-9, `${n} lights`);
      }
      assert.equal(G.joined(G.lights(n), at), '', `${n} lights`);
    }
  }
  // and it takes as long as the lamp's own way to where it opens
  assert.ok(css.includes(`#root.open #lamp {\r\n  transition: right ${G.SPLIT_MS / 1000}s var(--iris),`) || css.includes(`#root.open #lamp {\n  transition: right ${G.SPLIT_MS / 1000}s var(--iris),`));
});

test('on the way every light draws straight out from the middle and only grows smaller, and each part of it only goes on', () => {
  let last = G.split(0);
  for (let ms = 4; ms <= G.SPLIT_MS; ms += 4) {
    const at = G.split(ms);
    for (const part of ['out', 'size', 'lamp', 'tint', 'form', 'hole']) assert.ok(at[part] >= last[part] && at[part] <= 1, `${part} at ${ms}`);
    for (const part of ['join', 'stem']) assert.ok(at[part] <= last[part] && at[part] >= 0, `${part} at ${ms}`);
    const [was, now] = [G.daughter(G.lights(5)[1], G.LIGHT_R, last), G.daughter(G.lights(5)[1], G.LIGHT_R, at)];
    const place = G.lights(5)[1];
    const out = (p) => Math.hypot(p.x - G.LAMP_R, p.y - G.LAMP_R);
    assert.ok(out(now) >= out(was) && now.r <= was.r, `at ${ms}`);
    // (straight: always on the line from the middle to its place)
    assert.ok(Math.abs((now.x - G.LAMP_R) * (place.y - G.LAMP_R) - (now.y - G.LAMP_R) * (place.x - G.LAMP_R)) < 1e-9);
    last = at;
  }
  // They are bodies of their own size before they are in their places; they
  // part before they take their colours, since what is one body is one
  // colour; and one in the cloud is hollow only once nothing joins it.
  const mid = G.split(G.SPLIT_MS / 2);
  assert.ok(mid.size > mid.out);
  for (let ms = 0; ms <= G.SPLIT_MS; ms += 4) {
    const at = G.split(ms);
    if (at.tint > 0.25) assert.ok(at.join === 0, `at ${ms}`);
    if (at.hole > 0) assert.ok(at.stem < 0.3, `at ${ms}`);
  }
});

test('two lights that divide are one body with a waist, which narrows to a neck and then parts', () => {
  const c = G.LAMP_R;
  let waist = Infinity;
  let parted = false;
  let necked = 0;
  for (let ms = 8; ms < G.SPLIT_MS; ms += 8) {
    const at = G.split(ms);
    const [a, b] = bodiesAt(2, ms);
    const path = G.joined([a, b], at);
    const apart = b.x - a.x - a.r - b.r > 0;
    // how far the body reaches up from the middle, between the two: half its waist
    let up = 0;
    while (up < 8 && (inShape(path, c, c - up - 0.05) || Math.hypot(a.x - c, up + 0.05) < a.r)) up += 0.05;
    if (inShape(path, c, c) || !apart) {
      assert.ok(!parted, `joined again at ${ms}`);
      // (one body: one outline, with no hole in it)
      if (path) assert.equal(rings(path).length, 1, `at ${ms}`);
      // the waist never wider than the bodies on either side of it, and never grows
      assert.ok(up <= a.r + 0.05, `a waist of ${up} between bodies of ${a.r} at ${ms}`);
      if (apart) {
        assert.ok(up <= waist + 0.05, `the waist grows at ${ms}`);
        assert.ok(up < a.r * 0.85, `a neck of ${up} at ${ms}`);
        necked++;
        waist = up;
      }
    } else parted = true;
    // what joins them keeps inside the belt about the two: it is no fatter than they are
    for (const ring of rings(path)) for (const [x, y] of ring) assert.ok(Math.abs(y - c) <= a.r + 0.15 && x >= a.x - a.r - 0.05 && x <= b.x + b.r + 0.05, `at ${ms}`);
  }
  // they are still joined for a while after they no longer touch, by a neck
  // that comes down to a fraction of them; and they do part
  assert.ok(necked >= 3, `${necked} frames of a neck`);
  assert.ok(waist < G.lights(2)[0].r * 0.35, `a neck of ${waist} at the last`);
  assert.ok(parted);
});

test('however many lights there are, they are one body while they divide, and it keeps within their own reach', () => {
  const c = G.LAMP_R;
  for (let n = 2; n <= G.LIGHTS_MAX; n++) {
    for (const ms of [60, 120, 180, 220]) {
      const at = G.split(ms);
      const bodies = bodiesAt(n, ms);
      const path = G.joined(bodies, at);
      // one outline goes round all of them (whatever holes it has inside it)
      const outer = rings(path).filter((ring) => bodies.every((b) => within(ring, b.x, b.y)));
      assert.equal(outer.length, 1, `${n} lights at ${ms}`);
      // (it keeps a hair inside the bodies' edges, and never reaches past the furthest of them)
      const reach = Math.max(...bodies.map((b) => Math.hypot(b.x - c, b.y - c) + b.r));
      for (const [x, y] of outer[0]) assert.ok(Math.hypot(x - c, y - c) <= reach, `${n} lights at ${ms}`);
    }
  }
});

test('a light that breathes, or is smaller than the rest, is joined as it is seen', () => {
  // (the bodies are given as they are drawn at that moment, whatever their sizes)
  const at = G.split(200);
  const [a, b] = bodiesAt(2, 200);
  const small = { ...b, r: b.r * 0.64 };
  const path = G.joined([a, small], at);
  assert.equal(rings(path).length, 1);
  assert.ok(inShape(path, (a.x + small.x) / 2, G.LAMP_R));
  for (const ring of rings(path)) for (const [x] of ring) assert.ok(x <= small.x + small.r + 0.05);
  // and one alone has nothing to be joined to
  assert.equal(G.joined([a], at), '');
  assert.equal(G.joined([], at), '');
});

test('the one light is changed for the lights at once, opening and shutting, so that nothing is seen of it', () => {
  const rule = (selector) => (new RegExp(`(?:^|\\n)${selector.replace(/[.#:()]/g, '\\$&')} \\{([^}]*)\\}`).exec(css) || [])[1] || '';
  assert.match(rule('.open:not(.lamp-off) #light-dot'), /opacity: 0;/);
  assert.match(rule('#lights'), /opacity: 0;/);
  assert.match(rule('.open #lights'), /opacity: 1;/);
  for (const selector of ['.open:not(.lamp-off) #light-dot', '#lights', '.open #lights']) assert.ok(!rule(selector).includes('transition'), selector);
  // (what joins them is drawn as they are)
  assert.match(css, /\.light,\s*\.join \{/);
});

test('in a contrast theme the housing that has turned red keeps its red: it has no outline then, and nothing else to be seen by', () => {
  const contrast = css.slice(css.indexOf('@media (forced-colors: active)'), css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(contrast, /\n\s*\.urgent #rest \{\s*forced-color-adjust: none;\s*\}/);
  assert.match(css, /\.urgent #rest::after \{\s*content: none;\s*\}/);
});

test('the one light is held while the panel is open, where it is not seen, and does not breathe there', () => {
  const held = /(?:^|\n)\.open #light-dot \{([^}]*)\}/.exec(css);
  assert.match(held ? held[1] : '', /animation-play-state: paused;/);
  // (after the rule that has it breathe, which would else have the last word)
  assert.ok(held.index > css.indexOf('animation: breathe '));
});

test('the timer is the lesser gauge beside the dial, in a housing as round about it as about the lamp, and is drawn to those measurements', () => {
  const out = G.TIMER_R + G.TIMER_W / 2; // to its outer edge
  const dial = G.DIAL_REST_R + G.DIAL_W / 2;
  // smaller than the dial, so much that it would go inside it, and no heavier
  assert.ok(out < G.DIAL_REST_R - G.DIAL_W / 2);
  assert.ok(G.TIMER_W <= G.DIAL_W);
  // clear of the dial, and as far from the housing's far end as the lamp is from the near one
  assert.ok(G.TIMER_OUT - out - dial >= 4);
  assert.equal(G.REST_TIMED_W, G.TIMER_OUT + 2 * G.REST_R);
  assert.equal(px('#rest.timed', 'width'), G.REST_TIMED_W);
  assert.equal(G.REST_TIMED_W % 4, 0);
  // drawn where the resting lamp is, and moved out along the housing: away from the screen's edge
  for (const [side, prop] of [['.r', 'right'], ['.l', 'left'], ['.b', 'bottom'], ['.t', 'top']]) assert.equal(px(`${side} #timer`, prop), px(`${side} #lamp`, prop), side);
  assert.equal(px('#timer', 'width'), 2 * G.LAMP_R);
  assert.ok(css.includes(`.r #timer-gauge { transform: translate(-${G.TIMER_OUT}px, 0) scale(1); }`));
  assert.ok(css.includes(`.l #timer-gauge { transform: translate(${G.TIMER_OUT}px, 0) scale(1); }`));
  // its ring and its track, and a hand from the middle to the ring
  for (const id of ['timer-track', 'timer-arc']) assert.ok(html.includes(`<circle id="${id}" cx="${G.LAMP_R}" cy="${G.LAMP_R}" r="${G.TIMER_R}"`), id);
  assert.ok(html.includes(`<line id="timer-hand" x1="${G.LAMP_R}" y1="${G.LAMP_R}" x2="${G.LAMP_R}" y2="${G.LAMP_R - G.TIMER_R}"/>`));
  // (the ring starts at twelve o'clock: a circle is drawn from three)
  assert.ok(html.includes(`pathLength="360" transform="rotate(-90 ${G.LAMP_R} ${G.LAMP_R})"/>`));
  assert.equal(px('#timer-hand', 'stroke-width'), G.TIMER_W);
});

test('the timer goes in behind the lamp: to where the opened lamp is, cut off at the lamp\'s own edge all the way', () => {
  const moved = G.MARGIN + G.OPEN_INSET - G.LAMP_INSET; // how far the lamp goes in from the corner as it opens
  // it ends at the opened lamp's middle, smaller, and so well inside the lamp
  for (const [corner, x, y] of [['.r.b', -moved, -moved], ['.l.b', moved, -moved], ['.r.t', -moved, moved], ['.l.t', moved, moved]]) {
    const to = new RegExp(`${corner.replace(/\./g, '\\.')}\\.open #timer-gauge \\{ transform: translate\\((-?\\d+)px, (-?\\d+)px\\) scale\\(([\\d.]+)\\); \\}`).exec(css);
    assert.ok(to, corner);
    assert.deepEqual([Number(to[1]), Number(to[2])], [x, y], corner);
    assert.ok(Number(to[3]) * (G.TIMER_R + G.TIMER_W / 2) < G.DIAL_OPEN_R - G.DIAL_W / 2, corner);
  }
  // the edge it is cut off at is the dial's outer one, at rest and opened, where the lamp is
  assert.equal(px('#timer-lamp', 'r'), G.DIAL_REST_R + G.DIAL_W / 2);
  assert.equal(px('.open #timer-lamp', 'r'), G.DIAL_OPEN_R + G.DIAL_W / 2);
  assert.ok(html.includes(`<circle id="timer-lamp" cx="${G.LAMP_R}" cy="${G.LAMP_R}" r="${G.DIAL_REST_R + G.DIAL_W / 2}" fill="#000"/>`));
  assert.equal(px('#timer-lamp', 'cx'), G.LAMP_R);
  assert.equal(px('#timer-lamp', 'cy'), G.LAMP_R);
  assert.equal(px('.r.open #timer-lamp', 'cx'), G.LAMP_R - moved);
  assert.equal(px('.l.open #timer-lamp', 'cx'), G.LAMP_R + moved);
  assert.equal(px('.b.open #timer-lamp', 'cy'), G.LAMP_R - moved);
  assert.equal(px('.t.open #timer-lamp', 'cy'), G.LAMP_R + moved);
  // and it goes and grows in the time the lamp and its dial do, both ways
  const timing = (selector, prop) => {
    for (const m of css.matchAll(/(?:^|\n)([^\n{}@][^{}]*)\{([^}]*)\}/g)) {
      if (!m[1].split(',').some((sel) => sel.trim() === selector)) continue;
      const t = new RegExp(`transition:[^;]*\\b${prop} ([\\d.]+s [^,;]+)`).exec(m[2]);
      if (t) return t[1];
    }
    return assert.fail(`no transition of ${prop} for ${selector}`);
  };
  for (const prop of ['cx', 'cy']) {
    assert.equal(timing('#timer-lamp', prop), timing('#lamp', 'right'));
    assert.equal(timing('.open #timer-lamp', prop), timing('#root.open #lamp', 'right'));
  }
  assert.equal(timing('#timer-lamp', 'r'), timing('#dial circle', 'r'));
  assert.equal(timing('.open #timer-lamp', 'r'), timing('.open #dial circle', 'r'));
});

test('the timer\'s ring is as long as the share of the window that is still to wait', () => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.UTC(2027, 0, 1, 12);
  const of = (left, all = 5 * HOUR) => G.timer(now + left, now, all);
  assert.equal(of(5 * HOUR), 360);
  assert.equal(of(2.5 * HOUR), 180);
  assert.equal(of(1.25 * HOUR), 90);
  // (a week's is a week's)
  assert.equal(of(3 * 24 * HOUR, 7 * 24 * HOUR), 153);
  // nothing once the reset has come, or where there is no telling
  assert.equal(of(0), 0);
  assert.equal(of(-HOUR), 0);
  for (const none of [0, -1, NaN, undefined, null]) assert.equal(G.timer(now + HOUR, now, none), 0, String(none));
  assert.equal(G.timer(null, now, 5 * HOUR), 0);
  assert.equal(G.timer(NaN, now, 5 * HOUR), 0);
  // a reset further off than a whole window is the whole ring
  assert.equal(of(5 * HOUR + 4 * 60 * 1000), 360);
  // it moves in steps too small to see, so that it is not drawn again for nothing: and only ever back
  let last = 360;
  for (let left = 5 * HOUR; left >= 0; left -= 60 * 1000) {
    const arc = of(left);
    assert.equal(arc % G.TIMER_STEP, 0);
    assert.ok(arc <= last && last - arc <= G.TIMER_STEP, String(left));
    last = arc;
  }
  assert.equal(last, 0);
  assert.ok((G.TIMER_STEP / 360) * 2 * Math.PI * G.TIMER_R * 2 < 1);
});
