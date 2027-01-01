const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const app = require('../lib/codex-app');
const { launcher } = require('../lib/renew');

const NPM = 'C:\\Users\\Al\\AppData\\Roaming\\npm';
const PKG = `${NPM}\\node_modules\\@openai\\codex\\node_modules\\@openai`;
const X64 = `${PKG}\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`;
const ARM = `${PKG}\\codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe`;

test('Codex is looked for where one is running, then along PATH, the program before the npm shim', () => {
  const env = { Path: `"${NPM}";;relative\\bin;${NPM.toLowerCase()}` };
  const want = [`${NPM}\\codex.exe`, X64, ARM, `${NPM}\\codex.cmd`];
  assert.deepEqual(app.candidates(env, 'win32'), want);
  assert.deepEqual(app.candidates(env, 'win32', ['D:\\app\\codex.exe', 'codex.exe', null, 'd:\\APP\\codex.exe', X64]), ['D:\\app\\codex.exe', X64, want[0], ARM, want[3]]);
  assert.deepEqual(app.candidates({ PATH: '/usr/bin::bin:/opt/x' }, 'linux'), ['/usr/bin/codex', '/opt/x/codex']);
  assert.deepEqual(app.candidates({}, 'win32'), []);
});

test('the first one that exists is the one that is run', () => {
  const env = { PATH: NPM, ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
  assert.deepEqual(app.find(env, 'win32', (f) => f === X64 || f.endsWith('.cmd')), { file: X64, args: ['app-server'], verbatim: false, found: X64 });
  assert.deepEqual(app.find(env, 'win32', (f) => f.endsWith('.cmd')), {
    file: 'C:\\Windows\\System32\\cmd.exe',
    args: ['/d', '/s', '/c', `""${NPM}\\codex.cmd" app-server"`],
    verbatim: true,
    found: `${NPM}\\codex.cmd`,
  });
  assert.equal(app.find(env, 'win32', () => true, ['D:\\codex.exe']).found, 'D:\\codex.exe');
  assert.equal(app.find(env, 'win32', () => false), null);
  // a path cmd.exe would read into is passed over
  assert.equal(app.find({ PATH: 'C:\\50%off;C:\\tools' }, 'win32', (f) => f.endsWith('.cmd')).found, 'C:\\tools\\codex.cmd');
});

test('the run does not inherit another Codex session\'s identity, but is told where Codex keeps its files', () => {
  const env = { Path: 'C:\\x', CODEX_HOME: 'D:\\codex', CODEX_THREAD_ID: 'abc', codex_sandbox: '1', MY_CODEX_: 'y' };
  assert.deepEqual(app.environment(env), { Path: 'C:\\x', CODEX_HOME: 'D:\\codex', MY_CODEX_: 'y' });
  assert.equal(env.CODEX_THREAD_ID, 'abc');
});

test('a stream is read line by line, wherever its chunks end', () => {
  const r = app.reader();
  assert.deepEqual(r.feed('{"a":1}\r\n{"b"'), [{ a: 1 }]);
  assert.deepEqual(r.feed(':2}'), []);
  assert.deepEqual(r.feed('\nnot json\n\n7\nnull\n{"c":3}\n'), [{ b: 2 }, { c: 3 }]);
  // inside a character too
  const bytes = Buffer.from('{"d":"é"}\n');
  assert.deepEqual([...bytes].flatMap((b) => r.feed(Buffer.from([b]))), [{ d: 'é' }]);
});

// A stand-in for Codex: it keeps what it is sent, and says what it is told to.
function standIn() {
  const child = new EventEmitter();
  child.sent = [];
  child.kills = 0;
  child.kill = () => {
    child.kills += 1;
  };
  child.stdout = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.closed = false;
  child.stdin.write = (s) => {
    assert.match(s, /^[^\n]+\n$/);
    child.sent.push(JSON.parse(s));
  };
  child.stdin.end = () => {
    child.stdin.closed = true;
  };
  child.say = (o) => child.stdout.emit('data', Buffer.from(`${JSON.stringify(o)}\n`));
  return child;
}

const L = { file: 'C:\\codex.exe', args: ['app-server'], verbatim: false };

function start(child, more) {
  const calls = [];
  const spawn = (...args) => {
    calls.push(args);
    return child;
  };
  const answer = app.ask(L, Object.assign({ spawn, env: { A: '1', CODEX_THREAD_ID: 'x' }, cwd: 'C:\\w', version: '3.0.0' }, more));
  return { answer, calls };
}

test('it is asked once it has said it is ready, and its answer is picked out of the rest', async () => {
  const child = standIn();
  const { answer, calls } = start(child);
  assert.deepEqual(calls, [
    ['C:\\codex.exe', ['app-server'], { cwd: 'C:\\w', env: { A: '1' }, windowsHide: true, windowsVerbatimArguments: false, stdio: ['pipe', 'pipe', 'ignore'] }],
  ]);
  const hello = { id: 1, method: 'initialize', params: { clientInfo: { name: 'telltale', title: 'Telltale', version: '3.0.0' } } };
  assert.deepEqual(child.sent, [hello]);
  child.say({ method: 'remoteControl/status/changed', params: {} });
  child.say({ id: 1, method: 'a/request/of/its/own' });
  assert.deepEqual(child.sent, [hello]);
  child.say({ id: 1, result: {} });
  child.say({ id: 1, result: {} });
  assert.deepEqual(child.sent, [hello, { method: 'initialized' }, { id: 2, method: 'account/rateLimits/read' }]);

  child.say({ method: 'account/updated' });
  child.say({ id: 2, method: 'another/request' });
  const reply = Buffer.from('{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":57}}}}\r\n');
  child.stdout.emit('data', reply.subarray(0, 20));
  assert.equal(child.stdin.closed, false);
  child.stdout.emit('data', reply.subarray(20));
  assert.deepEqual(await answer, { ok: true, result: { rateLimits: { primary: { usedPercent: 57 } } } });
  assert.equal(child.stdin.closed, true);
  child.emit('close', 0, null);
  assert.equal(child.kills, 0);
});

test('one that stays on after its answer is stopped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = standIn();
  const { answer } = start(child);
  child.say({ id: 1, result: {} });
  child.say({ id: 2, result: {} });
  assert.deepEqual(await answer, { ok: true, result: {} });
  t.mock.timers.tick(1900);
  assert.equal(child.kills, 0);
  t.mock.timers.tick(200);
  assert.equal(child.kills, 1);
  // and one that will not be is no reason to crash
  child.emit('error', new Error('kill EPERM'));
});

test('a refusal is reported in its own words', async () => {
  for (const id of [1, 2]) {
    const child = standIn();
    const { answer } = start(child);
    if (id === 2) child.say({ id: 1, result: {} });
    child.say({ id, error: { code: -32600, message: 'not signed in' } });
    assert.deepEqual(await answer, { ok: false, why: 'it refused: not signed in' });
    assert.equal(child.stdin.closed, true);
    child.emit('close', 0, null);
  }
  const child = standIn();
  const { answer } = start(child);
  child.say({ id: 2, result: null });
  assert.deepEqual(await answer, { ok: false, why: 'it answered with nothing' });
  child.emit('close', 0, null);
});

test('one that ends early says how, and a broken pipe on the way is not an error of its own', async () => {
  const child = standIn();
  const { answer } = start(child);
  child.stdin.emit('error', new Error('write EPIPE'));
  child.stdin.write = () => {
    throw new Error('write after end');
  };
  child.say({ id: 1, result: {} });
  child.emit('close', 1, null);
  assert.deepEqual(await answer, { ok: false, why: 'it ended before answering (exit code 1)' });
  assert.equal(child.kills, 0);

  const killed = standIn();
  const second = start(killed).answer;
  killed.emit('close', null, 'SIGTERM');
  assert.deepEqual(await second, { ok: false, why: 'it ended before answering (ended by SIGTERM)' });
});

test('one that never answers is stopped, and what it says after that is not heard', async () => {
  const child = standIn();
  const { answer } = start(child, { timeoutMs: 20 });
  assert.deepEqual(await answer, { ok: false, why: 'it did not answer in 0 s' });
  assert.equal(child.kills, 1);
  assert.equal(child.stdin.closed, true);
  child.say({ id: 1, result: {} });
  assert.equal(child.sent.length, 1);
  child.emit('close', null, 'SIGTERM');
});

// Behind an npm .cmd what is started is cmd.exe, and what hangs is the program
// under it, which takes no notice of its stdin being closed.
test('one that never answers is stopped with everything it started', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-codex-'));
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let pid = 0;
  try {
    const script = path.join(dir, 'worker.js');
    const out = path.join(dir, 'pid');
    // (ends by itself in the end, so that a failure here leaves nothing behind)
    fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(out)}, String(process.pid)); setTimeout(() => {}, 30000);`);
    const shim = path.join(dir, 'codex.cmd');
    fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    const l = launcher(shim, 'win32', process.env, app.ARGS);
    const r = await app.ask(l, { spawn, env: process.env, cwd: dir, version: '3.0.0', timeoutMs: 3000 });
    assert.deepEqual(r, { ok: false, why: 'it did not answer in 3 s' });
    pid = Number(fs.readFileSync(out, 'utf8'));
    for (let tries = 0; tries < 100 && alive(pid); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(alive(pid), false, 'the program under the shim was left running');
  } finally {
    if (pid && alive(pid)) process.kill(pid);
    for (let tries = 0; tries < 40; tries += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
});

test('one that cannot be started is reported, not thrown', async () => {
  const spawn = () => {
    throw new Error('spawn EACCES');
  };
  assert.deepEqual(await start(null, { spawn }).answer, { ok: false, why: 'it could not be started: spawn EACCES' });

  const child = standIn();
  const { answer } = start(child);
  child.emit('error', new Error('spawn ENOENT'));
  child.emit('close', -4058, null);
  assert.deepEqual(await answer, { ok: false, why: 'it could not be started: spawn ENOENT' });
  assert.equal(child.kills, 0);
});
