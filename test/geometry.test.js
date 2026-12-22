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

test('the panel and the plate fit the window side by side', () => {
  assert.equal(G.MARGIN + G.PANEL_W + G.GAP + G.PLATE_W + G.SLACK, G.WINDOW_W);
  assert.equal(G.MARGIN + G.PANEL_H + G.SLACK, G.WINDOW_H);
});

test('the style sheet is drawn to the same measurements', () => {
  assert.equal(px('#root', 'width'), G.WINDOW_W);
  assert.equal(px('#root', 'height'), G.WINDOW_H);
  assert.equal(px('#panel', 'width'), G.PANEL_W);
  assert.equal(px('#panel', 'max-height'), G.PANEL_H);
  assert.equal(px('#plate', 'width'), G.PLATE_W);
  assert.equal(px('#plate', 'max-height'), G.PANEL_H);
  assert.equal(px('.r #panel', 'right'), G.MARGIN);
  assert.equal(px('.r #plate', 'right'), G.MARGIN + G.PANEL_W + G.GAP);
  assert.equal(px('#foot', 'height'), G.FOOT);
});

test('at rest the lamp is in the middle of its housing; opened, it is in line with the panel', () => {
  for (const [side, prop] of [['.r', 'right'], ['.l', 'left'], ['.b', 'bottom'], ['.t', 'top']]) {
    assert.equal(px(`${side} #lamp`, prop) + G.LAMP_R, G.LAMP_INSET, `${side} lamp`);
    assert.equal(px(`${side} #rest`, prop) + G.REST_R, G.LAMP_INSET, `${side} rest`);
  }
  // across, its edge is on the panel's margin, as the times' are; and down, it
  // is in the middle of the foot
  for (const [side, prop] of [['.r.open', 'right'], ['.l.open', 'left']]) assert.equal(px(`${side} #lamp`, prop), G.MARGIN + G.EDGE, side);
  for (const [side, prop] of [['.b.open', 'bottom'], ['.t.open', 'top']]) assert.equal(px(`${side} #lamp`, prop) + G.LAMP_R, G.MARGIN + G.FOOT / 2, side);
  assert.equal(px('#lamp', 'width'), 2 * G.LAMP_R);
  assert.equal(px('#rest', 'height'), 2 * G.REST_R);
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
