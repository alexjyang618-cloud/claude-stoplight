const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const G = require('../renderer/geometry.js');

const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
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
});

test('a row with a bar on the plate has 110 for its name, and the rest adds up to the width of the plate', () => {
  const columns = px('#plate .shares td:nth-child(2)', 'width') + px('#plate .shares td:nth-child(3)', 'width') + px('#plate .shares td:last-child', 'width');
  assert.equal(110 + px('#plate .shares th', 'padding-right') + columns, G.PLATE_W - 2 * G.EDGE);
  assert.equal(px('#plate .part', 'width'), G.PLATE_W);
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
  assert.deepEqual(G.lights(1), [{ x: G.LAMP_R, y: G.LAMP_R, r: 4 }]);
  for (let n = 1; n <= 30; n++) {
    const list = G.lights(n);
    assert.equal(list.length, Math.min(n, G.LIGHTS_MAX), `${n} sessions`);
    for (const [i, p] of list.entries()) {
      assert.ok(Math.hypot(p.x - G.LAMP_R, p.y - G.LAMP_R) + p.r <= 16.5, `${n}: light ${i} is inside the ring`);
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
