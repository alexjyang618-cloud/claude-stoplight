const { test } = require('node:test');
const assert = require('node:assert');

const hooks = require('../lib/hooks');

const opts = { port: 47615, answer: true };
const theirs = (command) => ({ type: 'command', command });

test('every event gets one hook of ours, and the settings then count as complete', () => {
  const settings = hooks.install({}, opts);
  for (const spec of hooks.EVENTS) {
    const groups = settings.hooks[spec.event];
    assert.strictEqual(groups.length, 1, spec.event);
    assert.ok(groups[0].hooks[0].command.includes(hooks.MARKER));
    assert.strictEqual(groups[0].matcher, spec.matcher);
    assert.strictEqual(Boolean(groups[0].hooks[0].async), Boolean(spec.async));
  }
  assert.strictEqual(hooks.installed(settings), true);
  assert.strictEqual(hooks.complete(settings, opts), true);
});

test('the permission hook waits for an answer only when one can be given from the panel', () => {
  const waits = hooks.entry({ event: 'PermissionRequest', matcher: '*' }, opts).hooks[0];
  assert.match(waits.command, /\/event\/PermissionRequest\/ask /);
  assert.strictEqual(waits.timeout, hooks.ASK_HOOK_SEC);
  const plain = hooks.entry({ event: 'PermissionRequest', matcher: '*' }, { port: 47615, answer: false }).hooks[0];
  assert.doesNotMatch(plain.command, /\/ask/);
  assert.strictEqual(plain.timeout, 5);
  assert.match(plain.command, /-o NUL/);
});

test('installing again leaves exactly one of ours, whatever was there before', () => {
  const settings = hooks.install({}, { port: 40000, answer: false });
  hooks.install(settings, opts);
  hooks.install(settings, opts);
  for (const spec of hooks.EVENTS) assert.strictEqual(settings.hooks[spec.event].length, 1, spec.event);
  assert.match(settings.hooks.Stop[0].hooks[0].command, /:47615\//);
  assert.strictEqual(hooks.complete(settings, opts), true);
  assert.strictEqual(hooks.complete(settings, { port: 40000, answer: false }), false);
});

test("the user's own hooks are kept, in their own groups", () => {
  const own = { matcher: 'Bash', hooks: [theirs('node check.js')] };
  const settings = hooks.install({ hooks: { PreToolUse: [own], Other: [{ hooks: [theirs('echo hi')] }] }, model: 'opus' }, opts);
  assert.deepStrictEqual(settings.hooks.PreToolUse[0], own);
  assert.strictEqual(settings.hooks.PreToolUse.length, 2);
  assert.strictEqual(settings.model, 'opus');
  assert.strictEqual(hooks.remove(settings), true);
  assert.deepStrictEqual(settings.hooks, { PreToolUse: [own], Other: [{ hooks: [theirs('echo hi')] }] });
  assert.strictEqual(hooks.remove(settings), false);
});

test('a hook of the user\'s that shares a group with ours survives a reinstall and a removal', () => {
  const settings = hooks.install({}, opts);
  // as when someone adds a hook to the group that is already there
  settings.hooks.Stop[0].hooks.push(theirs('node notify.js'));
  settings.hooks.PreToolUse[0].hooks.unshift(theirs('node audit.js'));
  assert.strictEqual(hooks.complete(settings, opts), false);
  hooks.install(settings, opts);
  assert.deepStrictEqual(
    settings.hooks.Stop.map((g) => g.hooks.map((h) => h.command.includes(hooks.MARKER))),
    [[false], [true]]
  );
  assert.strictEqual(settings.hooks.Stop[0].hooks[0].command, 'node notify.js');
  assert.strictEqual(settings.hooks.PreToolUse[0].matcher, '*');
  assert.strictEqual(settings.hooks.PreToolUse[0].hooks[0].command, 'node audit.js');
  assert.strictEqual(hooks.complete(settings, opts), true);
  hooks.remove(settings);
  assert.deepStrictEqual(settings.hooks.Stop, [{ hooks: [theirs('node notify.js')] }]);
  assert.deepStrictEqual(settings.hooks.PreToolUse, [{ matcher: '*', hooks: [theirs('node audit.js')] }]);
  assert.strictEqual(hooks.installed(settings), false);
});

test('a hook of ours on an event no longer subscribed to is taken out on the next install', () => {
  const settings = hooks.install({}, opts);
  settings.hooks.Retired = [hooks.entry({ event: 'Retired' }, opts)];
  assert.strictEqual(hooks.complete(settings, opts), false);
  hooks.install(settings, opts);
  assert.strictEqual(settings.hooks.Retired, undefined);
  assert.strictEqual(hooks.complete(settings, opts), true);
});

test('settings with no hooks, or hooks that are not what they should be, are not ours and do not break', () => {
  assert.strictEqual(hooks.installed(null), false);
  assert.strictEqual(hooks.installed({}), false);
  assert.strictEqual(hooks.installed({ hooks: { Stop: 'nonsense', Other: [null, 3, { hooks: 'x' }] } }), false);
  assert.strictEqual(hooks.complete({ hooks: {} }, opts), false);
  assert.strictEqual(hooks.remove({ hooks: { Stop: 'nonsense' } }), false);
  const mended = hooks.install({ hooks: { Stop: 'nonsense' } }, opts);
  assert.strictEqual(mended.hooks.Stop.length, 1);
  assert.strictEqual(hooks.install({ hooks: [] }, opts).hooks.Stop.length, 1);
});
