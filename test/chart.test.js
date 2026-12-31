const test = require('node:test');
const assert = require('node:assert/strict');
const Chart = require('../renderer/chart.js');

test('a share that is not nothing is never said to be 0%, nor one that is not everything 100%', () => {
  assert.equal(Chart.share(64, 100), '64%');
  assert.equal(Chart.share(1, 1000), '<1%');
  assert.equal(Chart.share(9.9, 1000), '<1%');
  assert.equal(Chart.share(10, 1000), '1%');
  assert.equal(Chart.share(999, 1000), '99%');
  assert.equal(Chart.share(1000, 1000), '100%');
  assert.equal(Chart.share(0, 1000), '0%');
  assert.equal(Chart.share(0, 0), '0%');
});

test('a share is drawn in whole pixels, and shows however small it is', () => {
  assert.equal(Chart.length(50, 100, 60), 30);
  assert.equal(Chart.length(1, 3, 60), 20);
  assert.equal(Chart.length(1, 1e6, 60), 2);
  assert.equal(Chart.length(0, 100, 60), 0);
  assert.equal(Chart.length(5, 0, 60), 0);
  assert.equal(Chart.length(100, 100, 60), 60);
});

// so many days, by their tokens, today last
const list = (...tokens) => tokens.map((t, i) => ({ at: i + 1, tokens: t }));

test('the days before there was anything are left out, down to a week', () => {
  assert.equal(Chart.days(list(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 9, 3), 40).bars.length, 7);
  assert.equal(Chart.days(list(0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 5, 9, 3), 40).bars.length, 10);
  assert.equal(Chart.days(list(1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), 40).bars.length, 14);
  // (a quiet day in the middle stays: it is one of the days)
  assert.deepEqual(Chart.days(list(2, 0, 1), 40).bars.map((b) => b.at), [1, 2, 3]);
});

test('the days are drawn to the tallest of them, which is the peak', () => {
  const c = Chart.days(list(10, 0, 40, 20, 1e-3, 40, 5), 40);
  assert.deepEqual(c.bars.map((b) => b.h), [10, 0, 40, 20, 2, 40, 5]);
  assert.equal(c.peak.at, 6); // (of two the same, the latest)
  assert.equal(Chart.days(list(0, 0, 0), 40), null);
  assert.equal(Chart.days([], 40), null);
  assert.equal(Chart.days(undefined, 40), null);
});

test('the pointer reads the day it is nearest to', () => {
  const places = [8, 50, 92];
  assert.equal(Chart.nearest(0, places), 0);
  assert.equal(Chart.nearest(28, places), 0);
  assert.equal(Chart.nearest(30, places), 1);
  assert.equal(Chart.nearest(500, places), 2);
  assert.equal(Chart.nearest(5, []), -1);
});

test('a path too long for its room loses folders from the middle, never its own name', () => {
  assert.equal(Chart.fold('~\\dev\\api', 40), '~\\dev\\api');
  assert.equal(Chart.fold('~\\work\\clients\\north\\2026\\api', 22), '~\\\u2026\\north\\2026\\api');
  assert.equal(Chart.fold('~\\work\\clients\\north\\2026\\api', 8), '~\\\u2026\\api');
  assert.equal(Chart.fold('/srv/one/two/three/four', 17), '/srv/\u2026/three/four');
  assert.equal(Chart.fold('a-name-and-nothing-else', 10), 'a-name-and-nothing-else');
  assert.equal(Chart.fold('\\\\nas\\share\\one\\two\\three', 18), '\\\\nas\\\u2026\\two\\three');
  assert.equal(Chart.fold(null, 10), '');
});
