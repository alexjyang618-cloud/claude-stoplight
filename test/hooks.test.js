const { test } = require('node:test');
const assert = require('node:assert');

const hooks = require('../lib/hooks');

const opts = { port: 47615, answer: true };
const kit = hooks.claude(opts);
const other = hooks.claude({ port: 40000, answer: false });
const theirs = (command) => ({ type: 'command', command });

test('every event gets one hook of ours, and the settings then count as complete', () => {
  const settings = hooks.install({}, kit);
  for (const spec of hooks.EVENTS) {
    const groups = settings.hooks[spec.event];
    assert.strictEqual(groups.length, 1, spec.event);
    assert.ok(groups[0].hooks[0].command.includes(hooks.MARKER));
    assert.strictEqual(groups[0].matcher, spec.matcher);
    assert.strictEqual(Boolean(groups[0].hooks[0].async), Boolean(spec.async));
  }
  assert.strictEqual(hooks.installed(settings), true);
  assert.strictEqual(hooks.complete(settings, kit), true);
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
  const settings = hooks.install({}, other);
  hooks.install(settings, kit);
  hooks.install(settings, kit);
  for (const spec of hooks.EVENTS) assert.strictEqual(settings.hooks[spec.event].length, 1, spec.event);
  assert.match(settings.hooks.Stop[0].hooks[0].command, /:47615\//);
  assert.strictEqual(hooks.complete(settings, kit), true);
  assert.strictEqual(hooks.complete(settings, other), false);
});

test("the user's own hooks are kept, in their own groups", () => {
  const own = { matcher: 'Bash', hooks: [theirs('node check.js')] };
  const settings = hooks.install({ hooks: { PreToolUse: [own], Other: [{ hooks: [theirs('echo hi')] }] }, model: 'opus' }, kit);
  assert.deepStrictEqual(settings.hooks.PreToolUse[0], own);
  assert.strictEqual(settings.hooks.PreToolUse.length, 2);
  assert.strictEqual(settings.model, 'opus');
  assert.strictEqual(hooks.remove(settings), true);
  assert.deepStrictEqual(settings.hooks, { PreToolUse: [own], Other: [{ hooks: [theirs('echo hi')] }] });
  assert.strictEqual(hooks.remove(settings), false);
});

test('a hook of the user\'s that shares a group with ours survives a reinstall and a removal', () => {
  const settings = hooks.install({}, kit);
  // as when someone adds a hook to the group that is already there
  settings.hooks.Stop[0].hooks.push(theirs('node notify.js'));
  settings.hooks.PreToolUse[0].hooks.unshift(theirs('node audit.js'));
  assert.strictEqual(hooks.complete(settings, kit), false);
  hooks.install(settings, kit);
  assert.deepStrictEqual(
    settings.hooks.Stop.map((g) => g.hooks.map((h) => h.command.includes(hooks.MARKER))),
    [[false], [true]]
  );
  assert.strictEqual(settings.hooks.Stop[0].hooks[0].command, 'node notify.js');
  assert.strictEqual(settings.hooks.PreToolUse[0].matcher, '*');
  assert.strictEqual(settings.hooks.PreToolUse[0].hooks[0].command, 'node audit.js');
  assert.strictEqual(hooks.complete(settings, kit), true);
  hooks.remove(settings);
  assert.deepStrictEqual(settings.hooks.Stop, [{ hooks: [theirs('node notify.js')] }]);
  assert.deepStrictEqual(settings.hooks.PreToolUse, [{ matcher: '*', hooks: [theirs('node audit.js')] }]);
  assert.strictEqual(hooks.installed(settings), false);
});

test('a hook of ours on an event no longer subscribed to is taken out on the next install', () => {
  const settings = hooks.install({}, kit);
  settings.hooks.Retired = [hooks.entry({ event: 'Retired' }, opts)];
  assert.strictEqual(hooks.complete(settings, kit), false);
  hooks.install(settings, kit);
  assert.strictEqual(settings.hooks.Retired, undefined);
  assert.strictEqual(hooks.complete(settings, kit), true);
});

test('settings with no hooks, or hooks that are not what they should be, are not ours and do not break', () => {
  assert.strictEqual(hooks.installed(null), false);
  assert.strictEqual(hooks.installed({}), false);
  assert.strictEqual(hooks.installed({ hooks: { Stop: 'nonsense', Other: [null, 3, { hooks: 'x' }] } }), false);
  assert.strictEqual(hooks.complete({ hooks: {} }, kit), false);
  assert.strictEqual(hooks.remove({ hooks: { Stop: 'nonsense' } }), false);
  const mended = hooks.install({ hooks: { Stop: 'nonsense' } }, kit);
  assert.strictEqual(mended.hooks.Stop.length, 1);
  assert.strictEqual(hooks.install({ hooks: [] }, kit).hooks.Stop.length, 1);
});

test('a hook from when the widget had another name is ours, and is replaced where it stands', () => {
  const old = (event) => ({ hooks: [{ type: 'command', command: `curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" http://127.0.0.1:47615/claude-stoplight/event/${event} ; exit 0`, timeout: 5 }] });
  const own = { hooks: [theirs('node after.js')] };
  const settings = { hooks: { Stop: [old('Stop'), own], Retired: [old('Retired')] } };
  assert.strictEqual(hooks.installed(settings), true);
  assert.strictEqual(hooks.complete(settings, kit), false);
  hooks.install(settings, kit);
  assert.match(settings.hooks.Stop[0].hooks[0].command, /\/telltale\/event\/Stop /);
  assert.deepStrictEqual(settings.hooks.Stop[1], own);
  assert.strictEqual(settings.hooks.Retired, undefined);
  assert.strictEqual(hooks.complete(settings, kit), true);
  assert.doesNotMatch(JSON.stringify(settings), /claude-stoplight/);
});

const script = 'C:\\Users\\Al\\.telltale\\telltale-codex-hook.cmd';
const codex = hooks.codex({ script, port: 47615 });

test('Codex is asked for one hook, for when it is about to ask permission', () => {
  const settings = hooks.install({ hooks: {} }, codex);
  assert.deepStrictEqual(Object.keys(settings.hooks), ['PermissionRequest']);
  const hook = settings.hooks.PermissionRequest[0].hooks[0];
  assert.strictEqual(hook.command, `cmd.exe /d /c "${script}" PermissionRequest`);
  assert.strictEqual(hook.timeout, hooks.CODEX_HOOK_SEC);
  assert.strictEqual(typeof hook.statusMessage, 'string');
  assert.strictEqual(settings.hooks.PermissionRequest[0].matcher, undefined);
  assert.strictEqual(hooks.complete(settings, codex), true);
  assert.deepStrictEqual(hooks.places(settings), [{ event: 'PermissionRequest', group: 0, hook: 0 }]);
});

test("its line does not change with the port, so Codex's user is not asked to trust it again", () => {
  const before = hooks.codexEntry({ event: 'PermissionRequest' }, { script, port: 47615 });
  const after = hooks.codexEntry({ event: 'PermissionRequest' }, { script, port: 50000 });
  assert.deepStrictEqual(before, after);
  assert.match(hooks.codexScript(50000), /http:\/\/127\.0\.0\.1:50000\/telltale\/codex\/%~1\r\nexit \/b 0\r\n$/);
  assert.match(hooks.codexScript(50000), /^@echo off\r\n/);
});

test('a folder whose name the two shells would read differently gets curl called outright', () => {
  const odd = hooks.codexCommand('PermissionRequest', { script: 'C:\\Users\\100%\\.telltale\\telltale-codex-hook.cmd', port: 47615 });
  assert.match(odd, /^curl\.exe .*http:\/\/127\.0\.0\.1:47615\/telltale\/codex\/PermissionRequest; exit 0$/);
  const settings = hooks.install({}, hooks.codex({ script: 'C:\\a$b\\telltale-codex-hook.cmd', port: 47615 }));
  assert.strictEqual(hooks.installed(settings), true);
});

test("one of ours that is already in Codex's file keeps its place, and so do the hooks around it", () => {
  const first = { hooks: [theirs('C:/tools/first.cmd')] };
  const last = { hooks: [theirs('C:/tools/last.cmd')] };
  const settings = { hooks: { PermissionRequest: [first, hooks.codexEntry({ event: 'PermissionRequest' }, { script: 'D:\\old\\telltale-codex-hook.cmd', port: 1 }), last], Stop: [first] } };
  assert.strictEqual(hooks.complete(settings, codex), false);
  hooks.install(settings, codex);
  assert.deepStrictEqual(settings.hooks.PermissionRequest[0], first);
  assert.deepStrictEqual(settings.hooks.PermissionRequest[2], last);
  assert.deepStrictEqual(hooks.places(settings), [{ event: 'PermissionRequest', group: 1, hook: 0 }]);
  assert.strictEqual(hooks.complete(settings, codex), true);
  // and a new one goes after what is there, never ahead of it
  const fresh = hooks.install({ hooks: { PermissionRequest: [first] } }, codex);
  assert.deepStrictEqual(hooks.places(fresh), [{ event: 'PermissionRequest', group: 1, hook: 0 }]);
  hooks.remove(settings);
  assert.deepStrictEqual(settings.hooks, { PermissionRequest: [first, last], Stop: [first] });
});

test("Claude Code's hooks and Codex's are told apart from the user's, each in the other's file too", () => {
  const both = hooks.install(hooks.install({}, kit), codex);
  // (Codex's one event is one of Claude Code's, so installing for one replaces the other's there)
  assert.strictEqual(both.hooks.PermissionRequest.length, 1);
  assert.strictEqual(hooks.remove(both), true);
  assert.deepStrictEqual(both.hooks, {});
});

test("a command of the user's that only mentions the widget's script or route is theirs", () => {
  const ours = hooks.command('Stop', { port: 47615 });
  const mentions = [
    'node scripts/copy-fixture.js fixtures/telltale-codex-hook.cmd',
    'grep telltale/event C:/logs/hooks.log',
    'findstr claude-stoplight/event settings.json',
    'curl.exe -s http://127.0.0.1:47615/telltale/codex/PermissionRequest',
    'cmd.exe /d /c "C:\\tools\\wrap.cmd" "C:\\Users\\Al\\.telltale\\telltale-codex-hook.cmd" Stop',
    'cmd.exe /d /c "C:\\Users\\Al\\not-telltale-codex-hook.cmd" Stop',
    // one of the widget's own lines, made into something more
    `${ours} && node notify.js`,
    `node first.js; ${ours}`,
    ours.replace('127.0.0.1', 'my.server'),
    ours.replace('-o NUL', '-o reply.json'),
  ];
  for (const command of mentions) {
    const group = { hooks: [theirs(command)] };
    assert.strictEqual(hooks.isOurs(group), false, command);
    const settings = hooks.install({ hooks: { Stop: [{ hooks: [theirs(command), theirs(ours)] }] } }, kit);
    assert.deepStrictEqual(settings.hooks.Stop[0], group, command);
    hooks.remove(settings);
    assert.deepStrictEqual(settings.hooks, { Stop: [group] }, command);
  }
});

test('every line the widget writes, or wrote under its old name, is known for its own', () => {
  const lines = [];
  for (const port of [1024, 47615, 65535]) {
    for (const answer of [true, false]) for (const { event } of hooks.EVENTS) lines.push(hooks.command(event, { port, answer }));
    for (const system of ['C:\\WINDOWS\\System32', '']) {
      for (const script of ['C:\\Users\\Ana María\\.telltale\\telltale-codex-hook.cmd', 'D:\\telltale-codex-hook.cmd', 'C:\\a&b\\telltale-codex-hook.cmd']) {
        lines.push(hooks.codexCommand('PermissionRequest', { script, port, system }));
      }
    }
  }
  // as Clawd wrote them, through 2.0
  lines.push('curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" http://127.0.0.1:47615/claude-stoplight/event/Stop ; exit 0');
  lines.push('curl.exe -s -f --connect-timeout 1 -m 3600 -X POST --data-binary "@-" http://127.0.0.1:47615/claude-stoplight/event/PermissionRequest/ask ; exit 0');
  for (const line of lines) assert.strictEqual(hooks.isOurs({ hooks: [theirs(line)] }), true, line);
});

test('no folder name can end the hook\'s line early or start another command', () => {
  const at = (dir) => hooks.codexCommand('PermissionRequest', { script: `${dir}\\telltale-codex-hook.cmd`, port: 47615 });
  // names that are only names: the script is run, by its quoted path
  for (const dir of ['C:\\Users\\alex\\.telltale', 'C:\\Users\\Ana María\\.telltale', "C:\\Users\\O'Neil\\.telltale", 'D:\\data dir\\.telltale', 'C:\\Users\\和\\.telltale']) {
    assert.strictEqual(at(dir), `cmd.exe /d /c "${dir}\\telltale-codex-hook.cmd" PermissionRequest`);
  }
  // names with something in them that a shell gives a meaning to: the path is
  // not written into the line at all
  for (const ch of ['&', '^', '(', ')', '|', '<', '>', ';', ',', '=', '!', '%', '$', '`', '"', '@', '\u201c', '\u201d', '\u201e']) {
    const line = at(`C:\\Users\\Tom${ch}Jerry\\.telltale`);
    assert.match(line, /^curl\.exe -s /, ch);
    assert.ok(!line.includes('Jerry'), ch);
  }
});

test("Windows' own programs are named in full where that needs no quoting", () => {
  const opts = { script: 'C:\\Users\\alex\\.telltale\\telltale-codex-hook.cmd', port: 47615 };
  const full = hooks.codexCommand('PermissionRequest', Object.assign({ system: 'C:\\WINDOWS\\System32' }, opts));
  assert.strictEqual(full, 'C:\\WINDOWS\\System32\\cmd.exe /d /c "C:\\Users\\alex\\.telltale\\telltale-codex-hook.cmd" PermissionRequest');
  assert.match(hooks.codexCommand('PermissionRequest', { script: 'C:\\a&b\\x.cmd', port: 1, system: 'C:\\WINDOWS\\System32' }), /^C:\\WINDOWS\\System32\\curl\.exe -s /);
  // a System32 that would itself need quoting, or is not said: the bare names, as before
  for (const system of ['C:\\Win dows\\System32', 'C:\\Win&dows\\System32', '', undefined, 'System32']) {
    assert.match(hooks.codexCommand('PermissionRequest', Object.assign({ system }, opts)), /^cmd\.exe \/d \/c "/, String(system));
  }
  // and either way it is known for ours, and the same line is not installed twice
  const settings = hooks.install({}, hooks.codex(Object.assign({ system: 'C:\\WINDOWS\\System32' }, opts)));
  assert.strictEqual(hooks.installed(settings), true);
  assert.strictEqual(hooks.complete(settings, hooks.codex(Object.assign({ system: 'C:\\WINDOWS\\System32' }, opts))), true);
  assert.strictEqual(hooks.complete(settings, hooks.codex(opts)), false);
});

test('a first setup that failed is not recorded as done, and is tried again without being said twice', () => {
  const config = {};
  const tried = new Set();
  const asked = [];
  const install = (works) => (quiet) => {
    asked.push(quiet);
    return works;
  };
  assert.deepStrictEqual(hooks.firstSetup(config, 'claude', tried, install(false)), { ok: false, again: false });
  assert.deepStrictEqual(hooks.firstSetup(config, 'claude', tried, install(false)), { ok: false, again: true });
  assert.strictEqual(config.setupDone, undefined);
  // the other agent has not been tried: its first failure is said
  assert.deepStrictEqual(hooks.firstSetup(config, 'codex', tried, install(false)), { ok: false, again: false });
  assert.deepStrictEqual(hooks.firstSetup(config, 'claude', tried, install(true)), { ok: true, again: true });
  assert.strictEqual(config.setupDone, true);
  assert.strictEqual(config.codexSetupDone, undefined);
  assert.deepStrictEqual(asked, [false, true, false, true]);
});

test("Codex's hook is put right where its script still has the port the widget has left, though its line is as it should be", () => {
  const opts = { script: 'C:\\Users\\alex\\.telltale\\telltale-codex-hook.cmd', port: 5000 };
  const settings = hooks.install({}, hooks.codex(opts));
  assert.equal(hooks.codexAmiss(settings, opts, hooks.codexScript(5000)), null);
  assert.equal(hooks.codexAmiss(settings, opts, hooks.codexScript(47615)), 'script');
  assert.equal(hooks.codexAmiss(settings, opts, ''), 'script'); // gone, or not to be read
  // a line that is not as it should be is the more to put right: with it goes the script
  const moved = Object.assign({}, opts, { script: 'D:\\telltale\\telltale-codex-hook.cmd' });
  assert.equal(hooks.codexAmiss(settings, moved, hooks.codexScript(47615)), 'hook');
  // one the user has taken out is not missed
  assert.equal(hooks.codexAmiss({}, opts, ''), null);
  assert.equal(hooks.codexAmiss(null, opts, ''), null);
});

test('what keeps failing is tried again less and less often, up to once an hour', () => {
  const pace = new Map();
  const MIN = 60 * 1000;
  let now = 1000;
  const tries = [];
  // the widget looks every minute, for six hours
  for (let minute = 0; minute <= 360; minute += 1) {
    now = 1000 + minute * MIN;
    if (!hooks.due(pace, 'claude', now)) continue;
    tries.push(minute);
    hooks.paced(pace, 'claude', false, now);
  }
  assert.deepStrictEqual(tries.slice(0, 7), [0, 1, 3, 7, 15, 31, 63]);
  assert.strictEqual(tries[8] - tries[7], 60);
  assert.ok(tries.length < 14);
  // another thing is not held up by it, and a success clears the wait
  assert.strictEqual(hooks.due(pace, 'codex', now), true);
  hooks.paced(pace, 'claude', true, now);
  assert.strictEqual(hooks.due(pace, 'claude', now + 1), true);
  // a clock put back is no reason to wait
  hooks.paced(pace, 'claude', false, now);
  assert.strictEqual(hooks.due(pace, 'claude', now - MIN), true);
});

test('once an agent has had its hooks they are not put back, until it is set up afresh', () => {
  const config = {};
  const tried = new Set();
  const never = () => assert.fail('not to be installed again');
  // put in by hand, or taken out: either way the user has had their say
  hooks.settle(config, 'codex');
  assert.strictEqual(config.codexSetupDone, true);
  assert.strictEqual(hooks.firstSetup(config, 'codex', tried, never), null);
  // turned off and on again in the settings
  tried.add('codex');
  hooks.unsettle(config, tried, 'codex');
  assert.deepStrictEqual(hooks.firstSetup(config, 'codex', tried, () => true), { ok: true, again: false });
});
