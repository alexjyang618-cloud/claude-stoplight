// Opening a terminal with Claude Code or Codex in it: to take up a session
// that has ended where it left off (claude --resume <id>, codex resume <id>),
// or to start a new one in a project's folder, as the user would by hand.
//
// Windows Terminal if it is there, else a plain console. The command line is
// built here, so it can be tested; main.js runs it.
//
// The folder is a project's, and a project may be anyone's (a repository just
// cloned). Nothing in it is to be run for being there, and its name is not to
// be read as part of a command:
//
//  - the programs started are named by their full paths, so none is looked for
//    in the folder;
//  - the console is told not to look in its own folder for the program either
//    (NoDefaultCurrentDirectoryInExePath), which it otherwise does before PATH;
//  - the folder reaches the console as the folder it is started in, never as
//    text on a command line; Windows Terminal has to be told it in words, and
//    what it would read as the end of a command (a semicolon) is escaped.
const path = require('path');

const ID = /^[\w-]{1,80}$/;

// What each is started by, and how it is told to take a session up again.
const PROGRAMS = {
  claude: { start: 'claude', resume: (id) => `claude --resume ${id}` },
  codex: { start: 'codex', resume: (id) => `codex resume ${id}` },
};
const programOf = (provider) => (Object.hasOwn(PROGRAMS, provider) ? PROGRAMS[provider] : PROGRAMS.claude);

// What to type to start a session of this kind.
function startCommand(provider) {
  return programOf(provider).start;
}

// What to type to resume a session, as shown to the user and put on the clipboard.
function resumeCommand(id, provider) {
  return typeof id === 'string' && ID.test(id) ? programOf(provider).resume(id) : null;
}

// The programs to try, first to last: [{ file, args }]. `id` is the session to
// resume, or null for a new one; `cwd` is the folder; `env` is where Windows
// and its Terminal are found from; `provider` is whose session it is.
function launches(id, cwd, env = process.env, provider = 'claude') {
  const command = id === null ? startCommand(provider) : resumeCommand(id, provider);
  if (!command || typeof cwd !== 'string' || !path.win32.isAbsolute(cwd)) return [];
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir;
  if (!root || !path.win32.isAbsolute(root)) return [];
  const cmd = path.win32.join(root, 'System32', 'cmd.exe');
  // /k: the console stays when the program is left, as one the user opened would
  const run = ['/k', `set NoDefaultCurrentDirectoryInExePath=1&${command}`];
  const list = [];
  if (env.LOCALAPPDATA && path.win32.isAbsolute(env.LOCALAPPDATA)) {
    list.push({ file: path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe'), args: ['-d', cwd.replace(/;/g, '\\;'), cmd, ...run] });
  }
  // (`start` opens its console in the folder this one is started in)
  list.push({ file: cmd, args: ['/d', '/c', 'start', '', cmd, ...run] });
  return list;
}

// How long a launcher is watched for giving up before it is taken to have done
// its work.
const SETTLE_MS = 3000;

// Runs the first that opens. `spawn` is child_process.spawn. Resolves to the
// name of the program that was started, or null when none could be. Starting is
// not enough: Windows Terminal may start and at once end with an error, having
// opened nothing. One that ends well, or goes on running, is believed.
function open(id, cwd, spawn, env, provider, settleMs = SETTLE_MS) {
  const list = launches(id, cwd, env, provider);
  return new Promise((resolve) => {
    const next = (i) => {
      if (i >= list.length) {
        resolve(null);
        return;
      }
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        if (ok) resolve(path.win32.basename(list[i].file));
        else next(i + 1);
      };
      let child;
      try {
        child = spawn(list[i].file, list[i].args, { cwd, detached: true, stdio: 'ignore', windowsHide: false });
      } catch {
        done(false);
        return;
      }
      child.once('error', () => done(false));
      child.once('spawn', () => {
        // it is the user's from here on, and outlives the widget
        if (child.unref) child.unref();
        const timer = setTimeout(() => done(true), settleMs);
        child.once('exit', (code) => {
          clearTimeout(timer);
          done(code === 0);
        });
      });
    };
    next(0);
  });
}

module.exports = { startCommand, resumeCommand, launches, open };
