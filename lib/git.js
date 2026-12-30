// Which branch a session's folder is on, for telling two sessions in the same
// project apart. Read from the repository's own files: no program is run.
//
// The folder's name comes from a hook, and a hook may be posted by anything on
// this computer, so the files are never looked for on another one: a folder on
// a network share (\\server\share) has no branch here, and neither has a
// repository whose own files are said to be on one. And nothing waits for the
// disk: the answer is the one from the last look, and the next look is taken
// in the background.
const fs = require('fs');
const path = require('path');

const MAX_UP = 12; // how far above the folder a repository is looked for
const NAME_MAX = 80;

const remote = (p) => /^[\\/]{2}/.test(p);

async function read(file) {
  try {
    const f = await fs.promises.open(file, 'r');
    try {
      const { bytesRead, buffer } = await f.read(Buffer.alloc(4096), 0, 4096, 0);
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await f.close();
    }
  } catch {
    return null;
  }
}

// The branch, a commit's first seven characters when no branch is checked out,
// or null when the folder is in no repository (or cannot be read).
async function branchOf(dir) {
  if (typeof dir !== 'string' || !dir || !path.isAbsolute(dir) || remote(dir)) return null;
  let at = path.resolve(dir);
  for (let i = 0; i < MAX_UP; i++) {
    const dotgit = path.join(at, '.git');
    let st = null;
    try {
      st = await fs.promises.stat(dotgit);
    } catch {}
    if (st) {
      let gitdir = dotgit;
      if (st.isFile()) {
        // a worktree's or a submodule's: a file that says where its files are
        const m = /^gitdir:\s*(.+?)\s*$/m.exec((await read(dotgit)) || '');
        if (!m || remote(m[1])) return null;
        gitdir = path.resolve(at, m[1]);
        if (remote(gitdir)) return null;
      }
      const head = ((await read(path.join(gitdir, 'HEAD'))) || '').trim();
      const ref = /^ref:\s*refs\/heads\/(\S.*)$/.exec(head);
      // (one line, and nothing in it that is not a name's)
      if (ref) return /^[^\x00-\x1f\x7f]+$/.test(ref[1]) ? ref[1].slice(0, NAME_MAX) : null;
      return /^[0-9a-f]{7,64}$/i.test(head) ? head.slice(0, 7) : null;
    }
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

// The same, asked often and answered at once: what the last look found (null
// before the first). A folder is looked at again when it is asked about and
// the last look is `ttl` ms old; `changed` is called when a look finds
// something else than the one before.
function watcher({ ttl = 15000, now = Date.now, changed = () => {}, look = branchOf } = {}) {
  const seen = new Map(); // folder -> { at, branch, busy }
  return (dir) => {
    if (typeof dir !== 'string' || !dir) return null;
    let had = seen.get(dir);
    if (!had) {
      if (seen.size > 200) seen.clear();
      had = { at: null, branch: null, busy: false };
      seen.set(dir, had);
    }
    const t = now();
    if (!had.busy && (had.at === null || Math.abs(t - had.at) >= ttl)) {
      had.busy = true;
      had.at = t;
      Promise.resolve()
        .then(() => look(dir))
        .catch(() => null)
        .then((branch) => {
          had.busy = false;
          if (branch === had.branch) return;
          had.branch = branch;
          try {
            changed(dir);
          } catch {}
        });
    }
    return had.branch;
  };
}

module.exports = { branchOf, watcher };
