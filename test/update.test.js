const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const update = require('../lib/update');

// a stand-in for the updater, which does this when it is told to install
const updater = (does) => Object.assign(new EventEmitter(), { quitAndInstall: does });

test('an update that cannot be installed says why', () => {
  const u = updater(() => u.emit('error', new Error("No update filepath provided, can't quit and install\n    at install")));
  assert.equal(update.install(u), "No update filepath provided, can't quit and install");
  assert.equal(update.install(updater(() => { throw new Error('spawn EPERM'); })), 'spawn EPERM');
  const silent = updater(() => silent.emit('error', null));
  assert.equal(update.install(silent), 'no reason was given');
});

test('one that is being installed says nothing, and no later error is taken for its own', () => {
  const u = updater(() => {});
  assert.equal(update.install(u), null);
  assert.equal(u.listenerCount('error'), 0);
});
