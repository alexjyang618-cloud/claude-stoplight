const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const terminal = require('../lib/terminal');

const ID = '8799d592-56b9-4d00-b193-04db536dce35';
const CWD = 'C:\\Users\\Alex Yang\\my project';
const ENV = { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\Alex Yang\\AppData\\Local' };
const CMD = 'C:\\Windows\\System32\\cmd.exe';
const WT = 'C:\\Users\\Alex Yang\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe';
const RUN = `set NoDefaultCurrentDirectoryInExePath=1&claude --resume ${ID}`;

test('the command to resume a session, and none for an id that is not one', () => {
  assert.equal(terminal.resumeCommand(ID), `claude --resume ${ID}`);
  for (const bad of ['', 'a b', 'x & calc', 'x"y', `x\ny`, '../x', 'x'.repeat(81), null, undefined, 42]) assert.equal(terminal.resumeCommand(bad), null, String(bad));
});

test("Windows Terminal is tried first, then a plain console, each by its full path and in the session's folder", () => {
  assert.deepEqual(terminal.launches(ID, CWD, ENV), [
    { file: WT, args: ['-d', CWD, CMD, '/k', RUN] },
    { file: CMD, args: ['/d', '/c', 'start', '', CMD, '/k', RUN] },
  ]);
  // with nowhere to look for Windows Terminal, only the console
  assert.deepEqual(terminal.launches(ID, CWD, { SystemRoot: 'C:\\Windows' }).map((l) => l.file), [CMD]);
});

test("the folder's name is never part of a command", () => {
  // an ampersand would end a command in a console: the folder is not on its line at all
  const odd = 'C:\\R&D\\x & calc.exe';
  const plain = terminal.launches(ID, odd, ENV)[1];
  assert.equal(plain.args.some((a) => a.includes('calc')), false);
  // Windows Terminal reads a semicolon as the end of a command: it is escaped
  const semi = terminal.launches(ID, 'C:\\a;calc.exe', ENV)[0];
  assert.equal(semi.args[1], 'C:\\a\\;calc.exe');
  // and nothing in the folder is run for being there
  for (const l of terminal.launches(ID, CWD, ENV)) {
    assert.ok(/^[A-Z]:\\/.test(l.file), l.file);
    assert.ok(l.args.includes(CMD));
    assert.match(l.args[l.args.length - 1], /^set NoDefaultCurrentDirectoryInExePath=1&claude --resume [\w-]+$/);
  }
});

test('with no session to resume, a new one is started in the folder', () => {
  const list = terminal.launches(null, CWD, ENV);
  assert.deepEqual(list.map((l) => l.args[l.args.length - 1]), ['set NoDefaultCurrentDirectoryInExePath=1&claude', 'set NoDefaultCurrentDirectoryInExePath=1&claude']);
  assert.deepEqual(list[0].args.slice(0, 2), ['-d', CWD]);
  // (no id at all is not the same as none to resume)
  assert.deepEqual(terminal.launches(undefined, CWD, ENV), []);
  assert.deepEqual(terminal.launches('', CWD, ENV), []);
});

test('nothing is run for an id or a folder that cannot be trusted, or with no Windows to be found', () => {
  assert.deepEqual(terminal.launches('x & calc', CWD, ENV), []);
  assert.deepEqual(terminal.launches(ID, 'relative\\folder', ENV), []);
  assert.deepEqual(terminal.launches(ID, null, ENV), []);
  assert.deepEqual(terminal.launches(ID, CWD, {}), []);
  assert.deepEqual(terminal.launches(ID, CWD, { SystemRoot: 'Windows' }), []);
});

// a stand-in for child_process.spawn: `works` says which programs start and end
// well. `ends` gives others their exit code, or null for one that goes on.
function fake(works, ends = {}) {
  const calls = [];
  const spawn = (file, args, options) => {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    child.unref = () => {
      child.unreffed = true;
    };
    setImmediate(() => {
      if (!works.includes(file) && !(file in ends)) {
        child.emit('error', new Error('ENOENT'));
        return;
      }
      child.emit('spawn');
      const code = file in ends ? ends[file] : 0;
      if (code !== null) setImmediate(() => child.emit('exit', code));
    });
    return child;
  };
  return { spawn, calls };
}

test('the first program that starts is the one used, on its own from then on', async () => {
  const both = fake([WT, CMD]);
  assert.equal(await terminal.open(ID, CWD, both.spawn, ENV), 'wt.exe');
  assert.equal(both.calls.length, 1);
  assert.equal(both.calls[0].options.detached, true);
  assert.equal(both.calls[0].options.cwd, CWD);
});

test('without Windows Terminal a plain console is opened; with neither, nothing', async () => {
  const plain = fake([CMD]);
  assert.equal(await terminal.open(ID, CWD, plain.spawn, ENV), 'cmd.exe');
  assert.deepEqual(plain.calls.map((c) => c.file), [WT, CMD]);
  assert.equal(plain.calls[1].options.cwd, CWD);
  const none = fake([]);
  assert.equal(await terminal.open(ID, CWD, none.spawn, ENV), null);
  const throws = () => {
    throw new Error('no');
  };
  assert.equal(await terminal.open(ID, CWD, throws, ENV), null);
  assert.equal(await terminal.open('bad id', CWD, plain.spawn, ENV), null);
});

test('one that starts and at once gives up is not believed: the plain console is tried', async () => {
  const gaveUp = fake([CMD], { [WT]: 1 });
  assert.equal(await terminal.open(ID, CWD, gaveUp.spawn, ENV), 'cmd.exe');
  assert.deepEqual(gaveUp.calls.map((c) => c.file), [WT, CMD]);
  // and with the console failing as well, nothing was opened
  assert.equal(await terminal.open(ID, CWD, fake([], { [WT]: 1, [CMD]: 1 }).spawn, ENV), null);
});

test('one that is still running after a moment is the terminal itself', async () => {
  const stays = fake([CMD], { [WT]: null });
  assert.equal(await terminal.open(ID, CWD, stays.spawn, ENV, 'claude', 20), 'wt.exe');
  assert.equal(stays.calls.length, 1);
});
