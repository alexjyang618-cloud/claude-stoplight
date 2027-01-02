// Claude Code's sign-in, renewed by Claude Code itself.
//
// The usage endpoint (lib/usage.js) takes Claude Code's sign-in token. That
// token lasts some hours, and Claude Code renews it only when it next makes a
// request of its own, which it does from a terminal session. The Claude app
// signs its own sessions in, so someone who works there never renews it, and
// Telltale, which will not send an expired token, has no figures.
//
// Telltale does not renew the token itself. That would mean taking the sign-in's
// refresh token and rewriting Claude Code's credentials file under it. It has
// Claude Code do what a person at a terminal would: run /usage. Run with -p
// that is not a conversation; it sends nothing to a model and takes a second
// or two. Claude Code renews its sign-in to ask the endpoint, and keeps the
// answer in its config file, where lib/usage.js reads it.
//
// The run is kept to itself:
//   --setting-sources local    none of the user's settings, so none of their
//                              hooks (ours among them) fire for it
//   --strict-mcp-config        none of their MCP servers are started
//   --no-session-persistence   no transcript is left behind
// and it runs in a folder of its own, by which the widget knows its entry in
// Claude Code's session registry and keeps it out of the sessions list.
//
// This file finds Claude Code and describes the run; main.js decides when
// (lib/usage.js: decide) and reads what it left.

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const DIR = 'usage-renewal'; // the run's working folder, inside the widget's data folder
const ARGS = ['-p', '/usage', '--setting-sources', 'local', '--strict-mcp-config', '--no-session-persistence'];
const TIMEOUT_MS = 60 * 1000;

const pathFor = (platform) => (platform === 'win32' ? path.win32 : path.posix);

// Windows names its variables without regard to case (Path, PATH).
function envValue(env, name, platform) {
  if (platform !== 'win32') return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

// The folders on PATH. An entry may be quoted on Windows; an empty or relative
// one means the working folder, which is no place to go looking for a program.
function pathDirs(env, platform) {
  const p = pathFor(platform);
  return String(envValue(env, 'PATH', platform) || '')
    .split(p.delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => dir && p.isAbsolute(dir));
}

// Each of these files once, in the order they came.
function distinct(files, platform) {
  const seen = new Set();
  return files.filter((file) => {
    const key = platform === 'win32' ? file.toLowerCase() : file;
    return !seen.has(key) && seen.add(key);
  });
}

// Where Claude Code may be, likeliest first: where its own installer puts it,
// then anywhere on PATH (an npm install is a .cmd there).
function candidates(env, platform) {
  const p = pathFor(platform);
  const win = platform === 'win32';
  const names = win ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const home = envValue(env, win ? 'USERPROFILE' : 'HOME', platform);
  const dirs = pathDirs(env, platform);
  if (home) dirs.unshift(p.join(home, '.local', 'bin'));
  return distinct(dirs.flatMap((dir) => names.map((name) => p.join(dir, name))), platform);
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// How to start one of those: { file, args, verbatim }. A .cmd cannot be
// started directly, only through cmd.exe, whose command line is one string
// with its own quoting: the whole of it in quotes after /s /c, the path in
// quotes within. A path cmd would read into ('"', or '%' for a variable) is
// not run at all. Returns null for those. `args` go on that line as they are, so
// they must be ones cmd would leave alone. (lib/codex-app.js starts Codex with it.)
function launcher(file, platform, env, args = ARGS) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args: args.slice(), verbatim: false };
  if (/["%]/.test(file)) return null;
  return {
    file: envValue(env || {}, 'ComSpec', platform) || 'cmd.exe',
    args: ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`],
    verbatim: true,
  };
}

// The first of these files that is there and can be started, ready to start; or
// null. (lib/codex-app.js finds Codex with it.)
function firstOf(files, { env, platform, args, exists = isFile }) {
  for (const file of files) {
    if (!exists(file)) continue;
    const l = launcher(file, platform, env, args);
    if (l) return Object.assign(l, { found: file });
  }
  return null;
}

// The first Claude Code there is, ready to start; or null.
const find = (env, platform, exists) => firstOf(candidates(env, platform), { env, platform, exists });

// The widget's own environment, less what would make Claude Code take itself
// for part of another session (set when the widget was started from inside
// one), and with its self-update left for a run someone is watching.
const NOT_PASSED_ON = new Set([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS',
  'CLAUDE_CODE_SSE_PORT',
]);

function environment(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!NOT_PASSED_ON.has(key.toUpperCase())) out[key] = value;
  }
  out.DISABLE_AUTOUPDATER = '1';
  return out;
}

// Is this folder (a session's cwd) the one the run happens in?
function isRunDir(cwd, dir, platform) {
  if (typeof cwd !== 'string' || !cwd || !dir) return false;
  const p = pathFor(platform);
  const norm = (v) => {
    const full = p.resolve(v).replace(/[\\/]+$/, '');
    return platform === 'win32' ? full.replace(/\//g, '\\').toLowerCase() : full;
  };
  return norm(cwd) === norm(dir);
}

// End a run and everything it started. What is timed may be only the shell an
// npm shim needs, with Claude Code under it, and on Windows ending the shell
// leaves that running. Resolves once it is done, or cannot be.
//
// taskkill goes by the run's number, and Windows gives the number of a program
// that has ended to the next one that asks. It keeps it for as long as anyone
// holds the program open, and Node does until it has heard of its end, which
// is when it says so (exitCode, signalCode). So one that has ended already is
// left alone, and one that has not is ended before Node can hear anything:
// taskkill is run and waited for in the one breath, with nothing else done
// here meanwhile. Started and left to it, it would look the number up some
// moments later, and the run's end might have been heard in them.
//
// It is given END_MS and no longer (nothing else is done here while it is
// waited for). Where it has not ended the run by then, or could not, the run
// itself is ended by the hold Node has on it, which is all that is sure.
// (What taskkill finds under the run it ends by their numbers in its turn,
// within its own moments: that much is its own.)
const END_MS = 5000;

function endTree(child, { platform = process.platform, run = spawnSync } = {}) {
  if (typeof child.exitCode === 'number' || typeof child.signalCode === 'string') return Promise.resolve();
  let ended = false;
  if (platform === 'win32' && child.pid) {
    try {
      // (by its full path: a bare name would be looked for elsewhere first)
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      const did = run(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: END_MS });
      ended = Boolean(did) && !did.error && did.status === 0;
    } catch {}
  }
  if (!ended) {
    try {
      child.kill();
    } catch {}
  }
  return Promise.resolve();
}

// Start it and wait. Resolves with how it ended, in a few words for the log;
// never rejects. Nothing it prints is read: what matters is what it leaves in
// Claude Code's own files.
function run(l, { cwd, env, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (how) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(how);
    };
    let child;
    try {
      fs.mkdirSync(cwd, { recursive: true });
      child = spawn(l.file, l.args, {
        cwd,
        env: environment(env),
        windowsHide: true,
        windowsVerbatimArguments: Boolean(l.verbatim),
        stdio: 'ignore',
      });
    } catch (err) {
      finish(`it could not be started: ${err.message}`);
      return;
    }
    timer = setTimeout(() => {
      if (done) return;
      done = true; // (what the child reports from here on is the ending of it)
      endTree(child).then(() => resolve(`it did not finish in ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    child.on('error', (err) => finish(`it could not be started: ${err.message}`));
    child.on('close', (code, signal) => finish(code === null ? `ended by ${signal}` : `exit code ${code}`));
  });
}

module.exports = { DIR, ARGS, TIMEOUT_MS, END_MS, pathDirs, distinct, candidates, launcher, firstOf, find, environment, isRunDir, endTree, run };
