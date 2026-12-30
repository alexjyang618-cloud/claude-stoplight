const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const terminal = require('../lib/terminal');

const ID = '8799d592-56b9-4d00-b193-04db536dce35';
const CWD = 'C:\\Users\\Alex Yang\\my project';

test('the command to resume a session, and none for an id that is not one', () => {
  assert.equal(terminal.resumeCommand(ID), `claude --resume ${ID}`);
  for (const bad of ['', 'a b', 'x & calc', 'x"y', `x\ny`, '../x', 'x'.repeat(81), null, undefined]) assert.equal(terminal.resumeCommand(bad), null, String(bad));
});

test('Windows Terminal is tried first, then a plain console, each in the session\'s folder', () => {
  const list = terminal.launches(ID, CWD);
  assert.deepEqual(list, [
    { file: 'wt.exe', args: ['-d', CWD, 'cmd.exe', '/k', `claude --resume ${ID}`] },
    { file: 'cmd.exe', args: ['/d', '/c', 'start', '', '/D', CWD, 'cmd.exe', '/k', `claude --resume ${ID}`] },
  ]);
  assert.deepEqual(terminal.launches(ID, CWD, { wt: false }).map((l) => l.file), ['cmd.exe']);
});

test('nothing is run for an id or a folder that cannot be trusted', () => {
  assert.deepEqual(terminal.launches('x & calc', CWD), []);
  assert.deepEqual(terminal.launches(ID, 'relative\\folder'), []);
  assert.deepEqual(terminal.launches(ID, null), []);
});

// a stand-in for child_process.spawn: `works` says which programs start
function fake(works) {
  const calls = [];
  const spawn = (file, args, options) => {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    child.unref = () => {
      child.unreffed = true;
    };
    setImmediate(() => child.emit(works.includes(file) ? 'spawn' : 'error', new Error('ENOENT')));
    return child;
  };
  return { spawn, calls };
}

test('the first program that starts is the one used, on its own from then on', async () => {
  const both = fake(['wt.exe', 'cmd.exe']);
  assert.equal(await terminal.open(ID, CWD, both.spawn), 'wt.exe');
  assert.equal(both.calls.length, 1);
  assert.equal(both.calls[0].options.detached, true);
  assert.equal(both.calls[0].options.cwd, CWD);
});

test('without Windows Terminal a plain console is opened; with neither, nothing', async () => {
  const plain = fake(['cmd.exe']);
  assert.equal(await terminal.open(ID, CWD, plain.spawn), 'cmd.exe');
  assert.deepEqual(plain.calls.map((c) => c.file), ['wt.exe', 'cmd.exe']);
  const none = fake([]);
  assert.equal(await terminal.open(ID, CWD, none.spawn), null);
  const throws = () => {
    throw new Error('no');
  };
  assert.equal(await terminal.open(ID, CWD, throws), null);
  assert.equal(await terminal.open('bad id', CWD, plain.spawn), null);
});
