const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const renew = require('../lib/renew');

test('the run is /usage, non-interactive, with none of the user\'s settings, MCP servers or history', () => {
  assert.deepEqual(renew.ARGS, ['-p', '/usage', '--setting-sources', 'local', '--strict-mcp-config', '--no-session-persistence']);
  // nothing in it needs quoting for cmd.exe, which launcher() relies on
  for (const arg of renew.ARGS) assert.match(arg, /^[A-Za-z/-]+$/);
});

test('Claude Code is looked for where its installer puts it, then along PATH', () => {
  const win = renew.candidates(
    { USERPROFILE: 'C:\\Users\\Al', Path: 'C:\\Windows\\System32;"C:\\Program Files\\nodejs";;relative\\bin;C:\\Users\\Al\\AppData\\Roaming\\npm;c:\\users\\al\\.local\\bin' },
    'win32'
  );
  assert.deepEqual(win, [
    'C:\\Users\\Al\\.local\\bin\\claude.exe',
    'C:\\Users\\Al\\.local\\bin\\claude.cmd',
    'C:\\Windows\\System32\\claude.exe',
    'C:\\Windows\\System32\\claude.cmd',
    'C:\\Program Files\\nodejs\\claude.exe',
    'C:\\Program Files\\nodejs\\claude.cmd',
    'C:\\Users\\Al\\AppData\\Roaming\\npm\\claude.exe',
    'C:\\Users\\Al\\AppData\\Roaming\\npm\\claude.cmd',
  ]);
  assert.deepEqual(renew.candidates({ HOME: '/home/al', PATH: '/usr/bin::bin:/opt/x/bin' }, 'linux'), [
    '/home/al/.local/bin/claude',
    '/usr/bin/claude',
    '/opt/x/bin/claude',
  ]);
  assert.deepEqual(renew.candidates({}, 'win32'), []);
});

test('the folders on PATH are those that say where they are, out of their quotes', () => {
  assert.deepEqual(renew.pathDirs({ Path: ' C:\\a ;"C:\\b c";;.;rel\\bin;C:\\a' }, 'win32'), ['C:\\a', 'C:\\b c', 'C:\\a']);
  assert.deepEqual(renew.pathDirs({ PATH: '/usr/bin::bin:/opt/x' }, 'linux'), ['/usr/bin', '/opt/x']);
  // (only Windows reads the name of a variable in any case)
  assert.deepEqual(renew.pathDirs({ Path: '/usr/bin' }, 'linux'), []);
});

test('the first one that exists is the one that is run', () => {
  const env = { USERPROFILE: 'C:\\Users\\Al', PATH: 'C:\\Users\\Al\\AppData\\Roaming\\npm', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
  const exe = renew.find(env, 'win32', (f) => f.endsWith('.local\\bin\\claude.exe') || f.endsWith('npm\\claude.cmd'));
  assert.deepEqual(exe, { file: 'C:\\Users\\Al\\.local\\bin\\claude.exe', args: renew.ARGS, verbatim: false, found: 'C:\\Users\\Al\\.local\\bin\\claude.exe' });
  assert.equal(renew.find(env, 'win32', () => false), null);

  // an npm install is a .cmd, which only cmd.exe can start: one quoted command line
  const cmd = renew.find(env, 'win32', (f) => f.endsWith('npm\\claude.cmd'));
  assert.deepEqual(cmd, {
    file: 'C:\\Windows\\System32\\cmd.exe',
    args: ['/d', '/s', '/c', '""C:\\Users\\Al\\AppData\\Roaming\\npm\\claude.cmd" -p /usage --setting-sources local --strict-mcp-config --no-session-persistence"'],
    verbatim: true,
    found: 'C:\\Users\\Al\\AppData\\Roaming\\npm\\claude.cmd',
  });
  // a path cmd.exe would read into is not run, and the next one is looked at
  const odd = { USERPROFILE: 'C:\\Users\\50%off', PATH: 'C:\\tools' };
  assert.equal(renew.find(odd, 'win32', (f) => f.endsWith('.cmd')).found, 'C:\\tools\\claude.cmd');
  assert.equal(renew.launcher('C:\\Users\\50%off\\claude.cmd', 'win32', odd), null);
  assert.equal(renew.launcher('C:\\Users\\50%off\\claude.exe', 'win32', odd).file, 'C:\\Users\\50%off\\claude.exe');
});

test('the run does not inherit another Claude Code session\'s identity, and does not update Claude Code', () => {
  const env = renew.environment({
    Path: 'C:\\x',
    CLAUDE_CONFIG_DIR: 'D:\\claude',
    CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe',
    CLAUDECODE: '1',
    claude_code_entrypoint: 'cli',
    CLAUDE_CODE_SESSION_ID: 'abc',
    CLAUDE_CODE_CHILD_SESSION: '1',
  });
  assert.deepEqual(env, { Path: 'C:\\x', CLAUDE_CONFIG_DIR: 'D:\\claude', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe', DISABLE_AUTOUPDATER: '1' });
});

test('a session in the run\'s folder is the run, however the folder is spelled', () => {
  const dir = 'C:\\Users\\Al\\.telltale\\usage-renewal';
  assert.equal(renew.isRunDir('C:\\Users\\Al\\.telltale\\usage-renewal', dir, 'win32'), true);
  assert.equal(renew.isRunDir('c:/users/al/.telltale/usage-renewal/', dir, 'win32'), true);
  assert.equal(renew.isRunDir('C:\\Users\\Al\\.telltale', dir, 'win32'), false);
  assert.equal(renew.isRunDir('C:\\Users\\Al\\.telltale\\usage-renewal\\sub', dir, 'win32'), false);
  assert.equal(renew.isRunDir('/home/al/.telltale/usage-renewal', '/home/al/.telltale/usage-renewal', 'linux'), true);
  assert.equal(renew.isRunDir('/home/al/.telltale/Usage-Renewal', '/home/al/.telltale/usage-renewal', 'linux'), false);
  for (const cwd of [null, undefined, '', 7]) assert.equal(renew.isRunDir(cwd, dir, 'win32'), false);
});

// A stand-in for Claude Code: a script that records how it was started.
function standIn(dir, body) {
  const script = path.join(dir, 'stand-in.js');
  fs.writeFileSync(script, body);
  return { file: process.execPath, args: [script, ...renew.ARGS], verbatim: false };
}

test('the run happens in its own folder, is waited for, and says how it ended', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-renew-'));
  try {
    const cwd = path.join(dir, 'made', 'for', 'it');
    const out = path.join(dir, 'seen.json');
    const l = standIn(
      dir,
      `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), updater: process.env.DISABLE_AUTOUPDATER, inside: process.env.CLAUDECODE || null }));`
    );
    const how = await renew.run(l, { cwd, env: Object.assign({}, process.env, { CLAUDECODE: '1' }) });
    assert.equal(how, 'exit code 0');
    const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(fs.realpathSync(seen.cwd), fs.realpathSync(cwd));
    assert.deepEqual(seen.args, renew.ARGS);
    assert.equal(seen.updater, '1');
    assert.equal(seen.inside, null);

    assert.equal(await renew.run(standIn(dir, 'process.exit(3);'), { cwd, env: process.env }), 'exit code 3');
    // one that hangs is stopped, and one that is not there is reported, not thrown
    const hung = await renew.run(standIn(dir, 'setInterval(() => {}, 1000);'), { cwd, env: process.env, timeoutMs: 400 });
    assert.equal(hung, 'it did not finish in 0 s');
    const missing = await renew.run({ file: path.join(dir, 'no-such-program'), args: [], verbatim: false }, { cwd, env: process.env });
    assert.match(missing, /^it could not be started: /);
  } finally {
    // the run that was stopped can still be holding its folder for a moment
    // (Windows refuses to remove a live process's working directory)
    for (let tries = 0; ; tries += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        if (tries >= 40) throw err;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
});

// An npm install of Claude Code is a .cmd, so what is timed is cmd.exe, and
// what hangs is the program under it.
test('a run that does not finish is ended with everything it started', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-renew-'));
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
    const shim = path.join(dir, 'claude.cmd');
    fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    const how = await renew.run(renew.launcher(shim, 'win32', process.env), { cwd: dir, env: process.env, timeoutMs: 3000 });
    assert.equal(how, 'it did not finish in 3 s');
    pid = Number(fs.readFileSync(out, 'utf8'));
    for (let tries = 0; tries < 40 && alive(pid); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(alive(pid), false, 'the program under the shim was left running');
  } finally {
    if (pid && alive(pid)) process.kill(pid);
    for (let tries = 0; ; tries += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        if (tries >= 40) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
});

// Between finding a run still going and ending it by its number, nothing else
// may happen here: were its end heard in that time, the number would be free
// for Windows to give to another program. So the ending is done in the one
// breath, and is over before anything else is.
test('a run is ended, with what it started, before anything else is done here', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-renew-'));
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let pid = 0;
  let child = null;
  try {
    const script = path.join(dir, 'worker.js');
    const out = path.join(dir, 'pid');
    // (ends by itself in the end, so that a failure here leaves nothing behind)
    fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(out)}, String(process.pid)); setTimeout(() => {}, 30000);`);
    const shim = path.join(dir, 'claude.cmd');
    fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    const l = renew.launcher(shim, 'win32', process.env);
    child = spawn(l.file, l.args, { cwd: dir, windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' });
    for (let tries = 0; tries < 100 && !fs.existsSync(out); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    pid = Number(fs.readFileSync(out, 'utf8'));
    assert.equal(alive(pid), true);
    let heard = false;
    child.once('exit', () => (heard = true));
    const ending = renew.endTree(child);
    // not a moment later: now, with its own end not yet heard of here
    assert.equal(heard, false);
    assert.equal(alive(pid), false, 'the program under the shim was still running when the ending of it returned');
    await ending;
  } finally {
    if (pid && alive(pid)) process.kill(pid);
    if (child && child.exitCode === null) child.kill();
    for (let tries = 0; ; tries += 1) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        if (tries >= 40) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }
});

test('where taskkill cannot end a run in the time it is given, the run itself is ended and that is the end of it', async () => {
  let kills = 0;
  // (a number no program has or can have: nothing here is to reach a real one)
  const NOBODY = 4294967292;
  const child = { pid: NOBODY, exitCode: null, signalCode: null, kill: () => (kills += 1) };
  const asked = [];
  // (as Node says it of a program it had to stop for running too long)
  const stalled = (file, args, options) => {
    asked.push({ file, args, options });
    return { status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync taskkill.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
  };
  await renew.endTree(child, { platform: 'win32', run: stalled });
  assert.equal(kills, 1);
  assert.equal(asked.length, 1);
  assert.match(asked[0].file, /System32[\\/]taskkill\.exe$/);
  assert.deepEqual(asked[0].args, ['/pid', String(NOBODY), '/t', '/f']);
  // it is given a time, and no longer
  assert.equal(asked[0].options.timeout, renew.END_MS);
  assert.ok(renew.END_MS > 0 && renew.END_MS <= 10000);
  // one that could not be started at all, or that threw: the same
  await renew.endTree(child, { platform: 'win32', run: () => ({ error: new Error('ENOENT') }) });
  await renew.endTree(child, { platform: 'win32', run: () => { throw new Error('no'); } });
  assert.equal(kills, 3);
  // and where it did end it, there is nothing left to end
  await renew.endTree(child, { platform: 'win32', run: () => ({ status: 0 }) });
  assert.equal(kills, 3);
  // anywhere but on Windows the run is all there is
  let ran = 0;
  await renew.endTree(child, { platform: 'linux', run: () => (ran += 1) });
  assert.deepEqual([kills, ran], [4, 0]);
});

// Windows gives the number of a process that has ended to the next one that
// asks, and ending by number is all taskkill can do.
test('a run that has already ended is not ended again by its number, which may be another program\'s by then', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const { spawn } = require('child_process');
  // (ends by itself in the end, so that a failure here leaves nothing behind)
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true });
  try {
    await new Promise((resolve, reject) => bystander.once('spawn', resolve).once('error', reject));
    let asked = 0;
    const ended = (how) => Object.assign({ pid: bystander.pid, exitCode: null, signalCode: null, kill: () => (asked += 1) }, how);
    await renew.endTree(ended({ exitCode: 0 }));
    await renew.endTree(ended({ signalCode: 'SIGTERM' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(bystander.exitCode, null, 'the program that has the number now was ended');
    assert.equal(bystander.signalCode, null);
    assert.equal(asked, 0);
  } finally {
    bystander.kill();
  }
});
