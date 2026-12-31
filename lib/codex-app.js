// Codex's usage limits, asked of Codex itself.
//
// Codex writes its limits down with every reply (lib/codex-rollout.js), so while
// it is in use they are known. Before the first reply of the day, or after a
// window has reset, what is written down is old. Codex can be asked: run as
// `codex app-server` it is the server its own desktop app and editor extension
// talk to, a line of JSON at a time over stdin and stdout, and one of the things
// it answers is what is left of the plan. It is started for that one question
// and closed again, and takes about a second.
//
// It uses the sign-in Codex keeps for itself, so the widget never sees a token.
// It must not be run for someone who has no ~/.codex: it would make one. The
// caller sees to that, and to how often it is asked.
//
// This file finds Codex and holds the conversation; the program is started
// through a `spawn` that is passed in, so all of it can be tested.

const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { envValue, launcher } = require('./renew');

const ARGS = ['app-server'];
const TIMEOUT_MS = 15 * 1000;
const LEAVE_MS = 2 * 1000; // how long it has to end by itself once its stdin is closed

// An npm install puts a .cmd on PATH that starts Node, that starts the program.
// The program itself is in the package, and can be started without either.
const NPM_NATIVE = [
  ['codex-win32-x64', 'x86_64-pc-windows-msvc'],
  ['codex-win32-arm64', 'aarch64-pc-windows-msvc'],
].map(([pkg, target]) => path.win32.join('node_modules', '@openai', 'codex', 'node_modules', '@openai', pkg, 'vendor', target, 'bin', 'codex.exe'));

// Where Codex may be, likeliest first: whatever the caller knows of already
// (`extra`: the program of a Codex that is running, say), then along PATH.
function candidates(env, platform, extra) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const names = win ? ['codex.exe', ...NPM_NATIVE, 'codex.cmd'] : ['codex'];
  const files = Array.isArray(extra) ? extra.filter((file) => typeof file === 'string') : [];
  for (const dir of String(envValue(env, 'PATH', platform) || '').split(p.delimiter)) {
    // quoted, empty and relative entries as in lib/renew.js
    const clean = dir.trim().replace(/^"(.*)"$/, '$1');
    if (clean && p.isAbsolute(clean)) for (const name of names) files.push(p.join(clean, name));
  }
  const seen = new Set();
  return files.filter((file) => {
    const key = win ? file.toLowerCase() : file;
    if (!p.isAbsolute(file) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// The first Codex there is, ready to start: { file, args, verbatim, found }; or
// null.
function find(env, platform, exists = isFile, extra) {
  for (const file of candidates(env, platform, extra)) {
    if (!exists(file)) continue;
    const l = launcher(file, platform, env, ARGS);
    if (l) return Object.assign(l, { found: file });
  }
  return null;
}

// The widget's own environment, less what would make Codex take itself for part
// of another session (set when the widget was started from inside one). Where
// Codex keeps its files is the user's to say, and is passed on.
function environment(env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    const name = key.toUpperCase();
    if (!name.startsWith('CODEX_') || name === 'CODEX_HOME' || name === 'CODEX_SQLITE_HOME') out[key] = value;
  }
  return out;
}

// Takes a stream as it comes and gives back the objects in it, one to a line.
// What is not one is skipped. A chunk can end anywhere, inside a character too.
function reader() {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  return {
    feed(chunk) {
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop();
      const list = [];
      for (const line of lines) {
        try {
          const o = JSON.parse(line);
          if (o && typeof o === 'object') list.push(o);
        } catch {}
      }
      return list;
    },
  };
}

// Start it, ask, and close it. Resolves with { ok: true, result }, the answer as
// Codex gave it, or { ok: false, why } in a few words for the log; never rejects.
// It resolves as soon as that is known, and the program is seen off after.
function ask(l, { spawn, env, cwd, version, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve) => {
    let done = false;
    let gone = false;
    let asked = false;
    let timer = null;
    let leaving = null;
    let child = null;

    const kill = () => {
      try {
        child.kill();
      } catch {}
    };
    // Closing its stdin is how it is told to end. That goes for a Codex behind a
    // .cmd too, where killing would only reach the console it was started from.
    const finish = (answer, atOnce) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child && !gone) {
        try {
          child.stdin.end();
        } catch {}
        if (atOnce) kill();
        else leaving = setTimeout(kill, LEAVE_MS);
      }
      resolve(answer);
    };
    const fail = (why, atOnce) => finish({ ok: false, why }, atOnce);
    const send = (o) => {
      try {
        child.stdin.write(`${JSON.stringify(o)}\n`);
      } catch {} // it has gone, which 'close' will say
    };

    const heard = (o) => {
      // a method makes it a notification, or a request of Codex's own, whose ids
      // are not ours
      if (done || o.method !== undefined || (o.id !== 1 && o.id !== 2)) return;
      if (o.error) {
        fail(`it refused: ${String(o.error.message || 'no reason given').slice(0, 200)}`);
      } else if (o.id === 1 && !asked) {
        asked = true;
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/rateLimits/read' });
      } else if (o.id === 2) {
        if (o.result && typeof o.result === 'object') finish({ ok: true, result: o.result });
        else fail('it answered with nothing');
      }
    };

    try {
      child = spawn(l.file, l.args, {
        cwd,
        env: environment(env),
        windowsHide: true,
        windowsVerbatimArguments: Boolean(l.verbatim),
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch (err) {
      fail(`it could not be started: ${err.message}`);
      return;
    }
    child.on('error', (err) => {
      // (also how a failed kill is reported, by when this has been answered)
      if (!done) gone = true;
      fail(`it could not be started: ${err.message}`);
    });
    child.on('close', (code, signal) => {
      gone = true;
      clearTimeout(leaving);
      fail(`it ended before answering (${code === null ? `ended by ${signal}` : `exit code ${code}`})`);
    });
    // a pipe that breaks because the program has gone is not news: 'close' is
    child.stdin.on('error', () => {});
    child.stdout.on('error', () => {});
    const lines = reader();
    child.stdout.on('data', (chunk) => lines.feed(chunk).forEach(heard));
    timer = setTimeout(() => fail(`it did not answer in ${Math.round(timeoutMs / 1000)} s`, true), timeoutMs);
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'telltale', title: 'Telltale', version } } });
  });
}

module.exports = { ARGS, candidates, find, environment, reader, ask };
