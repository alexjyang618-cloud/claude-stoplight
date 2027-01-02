const test = require('node:test');
const assert = require('node:assert/strict');
const sl = require('../lib/statusline');

const DIR = 'C:\\Users\\Alex Yang\\.telltale';
const ctx = (extra) => Object.assign({ port: 47615, dir: DIR, saved: null }, extra);

test('with no status line, ours is a bare curl call that prints nothing', () => {
  const plan = sl.plan({}, ctx());
  assert.equal(plan.kind, 'plain');
  assert.equal(plan.current, false);
  assert.equal(plan.original, null);
  assert.deepEqual(plan.statusLine, {
    type: 'command',
    command: 'curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" http://127.0.0.1:47615/telltale/statusline ; exit 0',
  });
  assert.ok(sl.isOurs(plan.statusLine));
  assert.ok(!sl.isWrapper(plan.statusLine));
});

test('ours, already in place, is left alone; a port change rewrites it', () => {
  const settings = { statusLine: sl.plan({}, ctx()).statusLine };
  assert.equal(sl.plan(settings, ctx()).current, true);
  const moved = sl.plan(settings, ctx({ port: 5000 }));
  assert.equal(moved.kind, 'plain');
  assert.equal(moved.current, false);
  assert.match(moved.statusLine.command, /127\.0\.0\.1:5000\//);
});

test('a status line of the user\'s own is kept behind the wrapper, its other keys untouched', () => {
  const theirs = { type: 'command', command: 'bash ~/.claude/statusline.sh', padding: 2, refreshInterval: 5 };
  const plan = sl.plan({ statusLine: theirs }, ctx());
  assert.equal(plan.kind, 'wrap');
  assert.equal(plan.current, false);
  assert.deepEqual(plan.original, theirs);
  assert.notEqual(plan.original, theirs); // a copy
  assert.deepEqual(plan.statusLine, {
    type: 'command',
    command: 'powershell -NoProfile -ExecutionPolicy Bypass -File "C:/Users/Alex Yang/.telltale/telltale-statusline.ps1"',
    padding: 2,
    refreshInterval: 5,
  });
  assert.ok(sl.isOurs(plan.statusLine));
  assert.ok(sl.isWrapper(plan.statusLine));
});

test('the wrapper, already in place, is recognised and rebuilt from the saved original', () => {
  const theirs = { type: 'command', command: 'npx ccstatusline' };
  const wrapped = sl.plan({ statusLine: theirs }, ctx()).statusLine;
  const again = sl.plan({ statusLine: wrapped }, ctx({ saved: theirs }));
  assert.equal(again.kind, 'wrap');
  assert.equal(again.current, true);
  assert.deepEqual(again.original, theirs);
  // without the original on record there is nothing to rebuild it from
  assert.equal(sl.plan({ statusLine: wrapped }, ctx()).original, null);
  // it is known by its file name, wherever the widget keeps its files
  const elsewhere = sl.plan({ statusLine: theirs }, ctx({ dir: 'D:\\scratch\\telltale b\\data' })).statusLine;
  assert.ok(sl.isWrapper(elsewhere) && sl.isOurs(elsewhere));
  assert.equal(sl.plan({ statusLine: elsewhere }, ctx({ dir: 'D:\\scratch\\telltale b\\data', saved: theirs })).current, true);
});

test('an entry that is not a command is left alone', () => {
  for (const odd of [{ type: 'other' }, { type: 'command', command: '   ' }, 'text', 7]) {
    const plan = sl.plan({ statusLine: odd }, ctx());
    assert.equal(plan.kind, 'skip');
    assert.equal(plan.current, true);
  }
});

test('removing ours deletes the bare call, and puts a wrapped original back exactly', () => {
  const plain = { hooks: {}, statusLine: sl.plan({}, ctx()).statusLine };
  assert.equal(sl.remove(plain, null), true);
  assert.deepEqual(plain, { hooks: {} });

  const theirs = { type: 'command', command: 'bash ~/.claude/statusline.sh', padding: 2 };
  const wrapped = { statusLine: sl.plan({ statusLine: theirs }, ctx()).statusLine };
  assert.equal(sl.remove(wrapped, theirs), true);
  assert.deepEqual(wrapped, { statusLine: theirs });

  // someone else's is never touched
  const other = { statusLine: { type: 'command', command: 'npx ccstatusline' } };
  assert.equal(sl.remove(other, theirs), false);
  assert.deepEqual(other, { statusLine: { type: 'command', command: 'npx ccstatusline' } });
  assert.equal(sl.remove({}, null), false);
  assert.equal(sl.remove(null, null), false);
});

test('the wrapper script names the port and its files, and no template is left unfilled', () => {
  const text = sl.wrapperScript(47615);
  assert.match(text, /http:\/\/127\.0\.0\.1:47615\/telltale\/statusline'/);
  assert.match(text, /statusline-original\.sh/);
  assert.match(text, /statusline-original\.ps1/);
  assert.match(text, /statusline-shell\.txt/);
  assert.ok(!/undefined|\[object/.test(text));
  // PowerShell's own ${env:...} survives the JavaScript template
  assert.match(text, /\$\{env:ProgramFiles\(x86\)\}/);
  // and its backslashes: a path separator, and the regex for one
  assert.match(text, /'Git\\bin\\bash\.exe'/);
  assert.match(text, /-replace '\\\\', '\/'/);
  // Windows PowerShell 5.1 has to run it
  assert.ok(!/\?\?|\?\./.test(text));
  // Nothing is started by bare name: Windows would look for it in the working
  // folder, which is whatever repository the session is in. curl is System32's.
  assert.match(text, /\$curl = Join-Path \$env:SystemRoot 'System32\\curl\.exe'/);
  assert.ok(!/Start-WithInput '[^']*'/.test(text), 'a program started by a literal name');
  assert.ok(!/'powershell\|powershell\.exe'/.test(text));
  // in PowerShell the comma binds tighter than +, so 'a' + $b, $c is 'a' + ($b, $c):
  // every pair this script returns has its first half in brackets
  for (const pair of text.match(/return @\(.*\)/g)) assert.match(pair, /^return @\(\(.+\), \$(true|false)\)$|^return @\('[^'+]+', \$(true|false)\)$/);
});

test('the files beside the wrapper: the original command for each shell, encoded for it', () => {
  const files = sl.wrapperFiles({ type: 'command', command: 'node "C:/Übung/status.js"\r\n' }, 47615);
  assert.deepEqual(files.map((f) => f.name), ['telltale-statusline.ps1', 'statusline-original.sh', 'statusline-original.ps1']);
  const [wrapper, sh, ps1] = files.map(sl.encode);
  const BOM = [0xef, 0xbb, 0xbf];
  assert.deepEqual([...wrapper.subarray(0, 3)], BOM);
  assert.deepEqual([...ps1.subarray(0, 3)], BOM);
  assert.notDeepEqual([...sh.subarray(0, 3)], BOM); // Git Bash chokes on one
  assert.equal(sh.toString('utf8'), 'node "C:/Übung/status.js"\n');
  assert.equal(
    ps1.subarray(3).toString('utf8'),
    'node "C:/Übung/status.js"\r\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }\r\n'
  );
  assert.ok(!wrapper.subarray(3).toString('utf8').replace(/\r\n/g, '').includes('\n')); // CRLF throughout
});

test('the trial payload carries its nonce and no usage', () => {
  const p = sl.samplePayload('abc123', 'C:\\Users\\x');
  assert.equal(p.telltale_selftest, 'abc123');
  assert.equal(p.rate_limits, undefined);
  assert.equal(p.workspace.current_dir, 'C:\\Users\\x');
});

test('asked to show the figures, ours prints what the widget answers; turning that on or off rewrites it', () => {
  const shown = sl.plan({}, ctx({ show: true }));
  assert.equal(shown.kind, 'plain');
  assert.equal(shown.statusLine.command, 'curl.exe -s -m 1 -X POST --data-binary "@-" http://127.0.0.1:47615/telltale/statusline/shown ; exit 0');
  assert.ok(sl.isOurs(shown.statusLine));
  assert.equal(sl.plan({ statusLine: shown.statusLine }, ctx({ show: true })).current, true);
  const back = sl.plan({ statusLine: shown.statusLine }, ctx());
  assert.equal(back.kind, 'plain');
  assert.equal(back.current, false);
  assert.doesNotMatch(back.statusLine.command, /shown/);
  // a status line of the user's own is theirs to show: nothing of ours is added to it
  const theirs = { statusLine: { type: 'command', command: 'node status.js' } };
  assert.equal(sl.plan(theirs, ctx({ show: true })).kind, 'wrap');
  // and removing ours takes this one out like the other
  const settings = { statusLine: shown.statusLine };
  assert.equal(sl.remove(settings, null), true);
  assert.equal('statusLine' in settings, false);
});

test('the line shown: each limit and the context, plainly while there is room', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const bars = [
    { key: 'session', label: '5h', percent: 42, resetsAt: now + 2 * 3600e3 },
    { key: 'weekly', label: 'Week', percent: 61, resetsAt: now + 3 * 86400e3 },
  ];
  assert.equal(sl.line({ bars, context: 37, now }), '5h 42% \u00b7 Week 61% \u00b7 context 37%');
  assert.equal(sl.line({ bars, context: null, now }), '5h 42% \u00b7 Week 61%');
  assert.equal(sl.line({ bars: [], context: null, now }), '');
  assert.equal(sl.line({ bars: null, context: 5, now }), 'context 5%');
});

test('a limit nearly used up is coloured and says when it resets; one that has reset reads zero', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const near = [{ key: 'session', label: '5h', percent: 83, resetsAt: now + 40 * 60e3 }];
  assert.equal(sl.line({ bars: near, context: null, now }), '\x1b[33m5h 83% (resets in 40m)\x1b[0m');
  assert.equal(sl.line({ bars: near, context: null, now, colour: false }), '5h 83% (resets in 40m)');
  const out = [{ key: 'weekly', label: 'Week', percent: 99, resetsAt: now + 26 * 3600e3 }];
  assert.equal(sl.line({ bars: out, context: 96, now }), '\x1b[31mWeek 99% (resets in 1d 2h)\x1b[0m \u00b7 \x1b[31mcontext 96%\x1b[0m');
  assert.equal(sl.line({ bars: [{ key: 'session', label: '5h', percent: 99, resetsAt: now - 1 }], context: null, now }), '5h 0%');
  // with no reset time there is none to give
  assert.equal(sl.line({ bars: [{ key: 'session', label: '5h', percent: 90, resetsAt: null }], context: null, now, colour: false }), '5h 90%');
});

test('a figure that has not been read for a while says how old it is, and is not coloured as if it were news', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const week = (more) => [Object.assign({ key: 'weekly', label: 'Week', percent: 92, resetsAt: now + 26 * 3600e3, asOf: now - 125 * 60e3 }, more)];
  assert.equal(sl.line({ bars: week(), context: null, now }), 'Week 92% (2h 5m ago)');
  assert.equal(sl.line({ bars: week({ percent: 40 }), context: 37, now }), 'Week 40% (2h 5m ago) \u00b7 context 37%');
  // one that is young enough is as it was
  assert.equal(sl.line({ bars: week({ asOf: now - 29 * 60e3 }), context: null, now, colour: false }), 'Week 92% (resets in 1d 2h)');
  // used up, it stays so until it resets; and where nobody has said when that is, it is a figure like any other
  assert.equal(sl.line({ bars: week({ percent: 100 }), context: null, now }), '\x1b[31mWeek 100% (resets in 1d 2h)\x1b[0m');
  assert.equal(sl.line({ bars: week({ percent: 100, resetsAt: null }), context: null, now }), 'Week 100% (2h 5m ago)');
  // reset since it was read, it is nothing, however old
  assert.equal(sl.line({ bars: week({ resetsAt: now - 1 }), context: null, now }), 'Week 0%');
});

test('only a command of a shape Telltale writes is taken for its own', () => {
  const plain = sl.plainCommand(47615);
  const theirs = [
    'node "C:/tools/telltale/statusline.js"',
    'curl.exe -s http://127.0.0.1:47615/telltale/statusline',
    'bash ~/claude-stoplight/statusline.sh',
    'powershell -File "C:/Users/Alex Yang/bin/telltale-statusline.ps1"',
    `${plain} ; node mine.js`,
    'node report.js --route /telltale/statusline',
  ];
  for (const command of theirs) {
    const settings = { statusLine: { type: 'command', command } };
    assert.equal(sl.isOurs(settings.statusLine), false, command);
    assert.equal(sl.isWrapper(settings.statusLine), false, command);
    assert.equal(sl.plan(settings, ctx()).kind, 'wrap', command);
    assert.equal(sl.remove(settings, null), false, command);
    assert.equal(settings.statusLine.command, command);
  }
  // every shape it has written, under this name and the one before
  const ours = [
    plain,
    sl.plainCommand(5000, true),
    'curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" http://127.0.0.1:47615/claude-stoplight/statusline ; exit 0',
    'curl.exe -s -m 1 -X POST --data-binary "@-" http://127.0.0.1:47615/claude-stoplight/statusline/shown ; exit 0',
    sl.wrapperCommand(DIR),
    'powershell -NoProfile -ExecutionPolicy Bypass -File "C:/Users/Alex Yang/.claude-stoplight/clawd-statusline.ps1"',
  ];
  for (const command of ours) assert.equal(sl.isOurs({ type: 'command', command }), true, command);
});

test('a command that runs the wrapper among other things is left alone: behind the wrapper it would run itself', () => {
  const command = `${sl.wrapperCommand(DIR)} | node colour.js`;
  assert.equal(sl.plan({ statusLine: { type: 'command', command } }, ctx()).kind, 'skip');
  assert.equal(sl.runsWrapper({ type: 'command', command }, DIR), true);
  assert.equal(sl.runsWrapper({ type: 'command', command: 'node mine.js' }, DIR), false);
});

test('a wrapper with nothing on record to put back is not taken out, unless the wrapper itself is gone', () => {
  const theirs = { type: 'command', command: 'node mine.js', padding: 2 };
  const wrapped = sl.plan({ statusLine: theirs }, ctx()).statusLine;
  const settings = { statusLine: wrapped };
  assert.equal(sl.remove(settings, null), false);
  assert.deepEqual(settings.statusLine, wrapped);
  // with the script no longer there the entry runs nothing
  assert.equal(sl.remove(settings, null, true), true);
  assert.equal('statusLine' in settings, false);
});

test('the user\'s entry can be put back together from the wrapper\'s copy of their command', () => {
  const theirs = { type: 'command', command: 'cd "$HOME"\nnode mine.js', padding: 2 };
  const wrapped = sl.plan({ statusLine: theirs }, ctx()).statusLine;
  const copy = sl.wrapperFiles(theirs, 47615).find((f) => f.name === sl.FILES.originalSh);
  assert.deepEqual(sl.fromCopy(wrapped, sl.encode(copy).toString('utf8')), theirs);
  assert.equal(sl.wrapperPath(wrapped), 'C:/Users/Alex Yang/.telltale/telltale-statusline.ps1');
  // nothing to go by, or nothing of the user's in it
  assert.equal(sl.fromCopy(wrapped, ''), null);
  assert.equal(sl.fromCopy(wrapped, null), null);
  assert.equal(sl.fromCopy(wrapped, `${sl.wrapperCommand(DIR)}\n`), null);
  assert.equal(sl.fromCopy(theirs, 'node other.js\n'), null);
});

// The wrapper as the trial has it: a program that prints, and ends.
function standIn() {
  const { EventEmitter } = require('node:events');
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  return child;
}
// (what a promise's settling sets going is done before the next line)
const settled = () => new Promise((resolve) => setImmediate(resolve));

function tried(t, more) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = standIn();
  const ended = [];
  const trial = sl.trial(Object.assign({ start: () => child, end: (c) => (ended.push(c), Promise.resolve()) }, more));
  let result = null;
  trial.done.then((r) => (result = r));
  return { child, ended, trial, result: () => settled().then(() => result), tick: (ms) => t.mock.timers.tick(ms) };
}

test('the wrapper passes its trial when it has ended well, printed, and its forward has been heard', async (t) => {
  // the forward heard while it is still running
  const a = tried(t);
  a.child.stdout.emit('data', Buffer.from('Opus 12%'));
  a.trial.heard();
  assert.equal(await a.result(), null);
  a.child.emit('close', 0);
  assert.deepEqual(await a.result(), { ok: true, why: null });
  t.mock.timers.reset();
  // and a moment after it has ended, which it does not wait for
  const b = tried(t);
  b.child.stdout.emit('data', Buffer.from('Opus 12%'));
  b.child.emit('close', 0);
  b.tick(sl.TRIAL_FORWARD_MS - 1);
  assert.equal(await b.result(), null);
  b.trial.heard();
  assert.deepEqual(await b.result(), { ok: true, why: null });
  // nothing is left waiting, and nothing that comes later changes it
  b.tick(sl.TRIAL_RUN_MS * 10);
  b.child.emit('close', 1);
  assert.deepEqual(await b.result(), { ok: true, why: null });
  assert.deepEqual(b.ended, []);
});

test('a wrapper that ends badly, prints nothing, or cannot be started fails its trial at once', async (t) => {
  const a = tried(t);
  a.child.stdout.emit('data', Buffer.from('x'));
  a.trial.heard();
  a.child.emit('close', 3);
  assert.deepEqual(await a.result(), { ok: false, why: 'exit code 3' });
  t.mock.timers.reset();
  const b = tried(t);
  b.trial.heard();
  b.child.emit('close', 0);
  assert.deepEqual(await b.result(), { ok: false, why: 'the status line printed nothing through it' });
  t.mock.timers.reset();
  const c = tried(t);
  c.child.emit('error', new Error('spawn EPERM'));
  assert.deepEqual(await c.result(), { ok: false, why: 'spawn EPERM' });
  t.mock.timers.reset();
  const d = tried(t, { start: () => { throw new Error('no powershell'); } });
  assert.deepEqual(await d.result(), { ok: false, why: 'no powershell' });
  d.trial.heard(); // (and a forward heard of one that never started is nothing)
  for (const x of [a, b, c, d]) assert.deepEqual(x.ended, []);
});

test('a forward that never arrives is waited for three seconds by a timer, whatever the clock is put to', async (t) => {
  const real = Date.now;
  t.after(() => (Date.now = real));
  const a = tried(t);
  a.child.stdout.emit('data', Buffer.from('x'));
  a.child.emit('close', 0);
  // the clock is put back an hour while it waits
  Date.now = () => real() - 60 * 60 * 1000;
  a.tick(sl.TRIAL_FORWARD_MS - 1);
  assert.equal(await a.result(), null);
  a.tick(1);
  assert.deepEqual(await a.result(), { ok: false, why: 'its forward never arrived' });
  // heard after that, it is too late, and nothing is ended that had ended by itself
  a.trial.heard();
  a.tick(sl.TRIAL_RUN_MS);
  assert.deepEqual(await a.result(), { ok: false, why: 'its forward never arrived' });
  assert.deepEqual(a.ended, []);
});

test('a wrapper that does not finish is ended with what it started, and the trial is over when that is, or after ten seconds', async (t) => {
  // ended in good time
  const a = tried(t);
  a.tick(sl.TRIAL_RUN_MS - 1);
  assert.deepEqual([await a.result(), a.ended.length], [null, 0]);
  a.tick(1);
  assert.deepEqual(await a.result(), { ok: false, why: 'it did not finish in 20 s' });
  assert.deepEqual(a.ended, [a.child]);
  // its closing then, which the ending brought about, starts no wait for a forward
  a.child.stdout.emit('data', Buffer.from('x'));
  a.child.emit('close', 0);
  a.trial.heard();
  a.tick(sl.TRIAL_FORWARD_MS + sl.TRIAL_END_MS);
  assert.deepEqual(await a.result(), { ok: false, why: 'it did not finish in 20 s' });
  assert.equal(a.ended.length, 1);
  t.mock.timers.reset();
  // the ending of it never comes back: the trial is over all the same
  const b = tried(t, { end: () => new Promise(() => {}) });
  b.tick(sl.TRIAL_RUN_MS);
  assert.equal(await b.result(), null);
  b.tick(sl.TRIAL_END_MS - 1);
  assert.equal(await b.result(), null);
  b.tick(1);
  assert.deepEqual(await b.result(), { ok: false, why: 'it did not finish in 20 s' });
  t.mock.timers.reset();
  // or fails, or throws
  for (const end of [() => Promise.reject(new Error('no')), () => { throw new Error('no'); }]) {
    const c = tried(t, { end });
    c.tick(sl.TRIAL_RUN_MS);
    assert.deepEqual(await c.result(), { ok: false, why: 'it did not finish in 20 s' });
    t.mock.timers.reset();
  }
  // (one that closes just as its time is up is a wrapper that ran)
  const d = tried(t);
  d.child.stdout.emit('data', Buffer.from('x'));
  d.trial.heard();
  d.tick(sl.TRIAL_RUN_MS - 1);
  d.child.emit('close', 0);
  d.tick(sl.TRIAL_RUN_MS);
  assert.deepEqual([await d.result(), d.ended.length], [{ ok: true, why: null }, 0]);
});

test('a wrapper tried with a port the widget has since left is built and tried again', () => {
  const after = (more) => sl.afterTrial(Object.assign({ worked: true, wanted: true, tried: 47615, port: 47615 }, more));
  assert.equal(after(), 'install');
  assert.equal(after({ worked: false }), 'keep');
  // whether it seemed to work or not: what was tried is not what would run
  assert.equal(after({ port: 5000 }), 'again');
  assert.equal(after({ port: 5000, worked: false }), 'again');
  // turned off, or the hooks taken out, meanwhile
  assert.equal(after({ wanted: false }), 'drop');
  assert.equal(after({ wanted: false, port: 5000 }), 'drop');
  // The port could not be had when it was tried, and has been had since: its
  // forward had nowhere to land, and that it failed says nothing of it.
  assert.equal(after({ worked: false, deaf: true, hears: true }), 'again');
  // (still not had, it is kept as theirs until it is; and tried where it could be heard, it has its answer)
  assert.equal(after({ worked: false, deaf: true, hears: false }), 'keep');
  assert.equal(after({ worked: false, deaf: false, hears: true }), 'keep');
  assert.equal(after({ worked: true, deaf: true, hears: true }), 'install');
  assert.equal(after({ wanted: false, worked: false, deaf: true, hears: true }), 'drop');
});
