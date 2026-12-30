// Opening a terminal with Claude Code in it: to take up a session that has
// ended where it left off (claude --resume <id>), as the user would by hand.
//
// Windows Terminal if it is there, else a plain console. The command line is
// built here, so it can be tested; main.js runs it.
const path = require('path');

const ID = /^[\w-]{1,80}$/;

// What to type to resume a session, as shown to the user and put on the clipboard.
function resumeCommand(id) {
  return typeof id === 'string' && ID.test(id) ? `claude --resume ${id}` : null;
}

// The programs to try, first to last: [{ file, args }]. `cwd` is where the
// session was; `wt` says whether to try Windows Terminal first.
//
// Nothing of the user's goes through a shell unquoted: the id is letters,
// digits, - and _ only, and the folder is handed over as an argument of its own.
function launches(id, cwd, { wt = true } = {}) {
  const command = resumeCommand(id);
  if (!command || typeof cwd !== 'string' || !path.win32.isAbsolute(cwd)) return [];
  const list = [];
  // /k: the console stays when Claude Code is left, as one the user opened would
  if (wt) list.push({ file: 'wt.exe', args: ['-d', cwd, 'cmd.exe', '/k', command] });
  list.push({ file: 'cmd.exe', args: ['/d', '/c', 'start', '', '/D', cwd, 'cmd.exe', '/k', command] });
  return list;
}

// Runs the first that starts. `spawn` is child_process.spawn. Resolves to the
// program that was started, or null when none could be.
function open(id, cwd, spawn, options) {
  const list = launches(id, cwd, options);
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
        if (ok) resolve(list[i].file);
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
        done(true);
      });
    };
    next(0);
  });
}

module.exports = { resumeCommand, launches, open };
