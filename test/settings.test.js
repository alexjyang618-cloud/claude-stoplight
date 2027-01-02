const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/settings');

const NOW = Date.UTC(2026, 11, 22, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

test('with nothing in the file every setting is as it usually is', () => {
  assert.deepEqual(S.clean({}, NOW), Object.assign({ codexStale: [] }, S.DEFAULTS));
  assert.deepEqual(S.clean(null, NOW), S.clean({}, NOW));
});

test('the file holds more than settings, and the rest of it is left as it is', () => {
  const more = { lamp: { x: 1, y: 2 }, dock: { right: true }, setupDone: true, statusLineOriginal: { type: 'command', command: 'mine' } };
  const c = S.clean(more, NOW);
  for (const key of Object.keys(more)) assert.deepEqual(c[key], more[key], key);
  assert.deepEqual(S.changed(c, { dimIdle: true }), Object.assign({}, c, { dimIdle: true }));
});

test('a number out of its range is brought into it, and what is no number is the usual one', () => {
  const c = S.clean({ port: 80, sizePct: '120', pruneHours: 1e9, idleHours: -3, notifyAfterSec: 'soon' }, NOW);
  assert.deepEqual([c.port, c.sizePct, c.pruneHours, c.idleHours, c.notifyAfterSec], [1024, 120, 168, 0, 30]);
  const d = S.changed(c, { port: 99999, sizePct: 10, pruneHours: 'x', idleHours: 4.4 });
  assert.deepEqual([d.port, d.sizePct, d.pruneHours, d.idleHours, d.notifyAfterSec], [65535, 70, 168, 4, 30]);
});

test('what is on or off in the file is as it usually is unless it says otherwise in so many words', () => {
  const odd = S.clean({ answer: 0, claude: 'no', codexCloud: 1, hideFullscreen: 'yes' }, NOW);
  assert.deepEqual([odd.answer, odd.claude, odd.codexCloud, odd.hideFullscreen], [true, true, false, false]);
  const said = S.clean({ answer: false, claude: false, codexCloud: true, hideFullscreen: true }, NOW);
  assert.deepEqual([said.answer, said.claude, said.codexCloud, said.hideFullscreen], [false, false, true, true]);
  // but one written by hand as 0 has gone on meaning off for these, and as 1 on
  const byHand = S.clean({ notify: 0, notifyDone: 0, dimIdle: 1 }, NOW);
  assert.deepEqual([Boolean(byHand.notify), Boolean(byHand.notifyDone), Boolean(byHand.dimIdle)], [false, false, true]);
  assert.deepEqual([S.changed(byHand, {}).notify, S.changed(byHand, {}).dimIdle], [false, true]);
});

test('notifications are held off for a day at most, whatever the file says', () => {
  assert.equal(S.clean({ snoozeUntil: NOW + 5 * DAY }, NOW).snoozeUntil, NOW + DAY);
  assert.equal(S.clean({ snoozeUntil: NOW + 60000 }, NOW).snoozeUntil, NOW + 60000);
  assert.equal(S.clean({ snoozeUntil: 'morning' }, NOW).snoozeUntil, 0);
  // and the page has no say in it
  assert.equal(S.changed(S.clean({}, NOW), { snoozeUntil: NOW }).snoozeUntil, 0);
});

test('an address, a shortcut, an appearance or a dial that is none is not taken', () => {
  const good = { pushUrl: ' https://ntfy.sh/my-topic ', shortcut: 'Control+Alt+K', theme: 'dark', dial: 'claude:weekly' };
  const c = S.clean(good, NOW);
  assert.deepEqual([c.pushUrl, c.shortcut, c.theme, c.dial], ['https://ntfy.sh/my-topic', 'Control+Alt+K', 'dark', 'claude:weekly']);
  const bad = { pushUrl: 'not an address', shortcut: 'K', theme: 'blue', dial: 7 };
  const from = S.clean(bad, NOW);
  assert.deepEqual([from.pushUrl, from.shortcut, from.theme], ['', S.DEFAULTS.shortcut, 'system']);
  assert.deepEqual(S.changed(c, bad), c);
  // nothing is an answer, where there can be none
  const none = S.changed(c, { pushUrl: '  ', shortcut: '' });
  assert.deepEqual([none.pushUrl, none.shortcut], ['', '']);
});

test('a change leaves the settings it was made from as they were', () => {
  const was = S.clean({}, NOW);
  const before = JSON.stringify(was);
  assert.equal(S.changed(was, { claude: false, port: 50000 }).claude, false);
  assert.equal(JSON.stringify(was), before);
});
