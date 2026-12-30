// Which branch a session's folder is on, for telling two sessions in the same
// project apart. Read from the repository's own files: no program is run.
const fs = require('fs');
const path = require('path');

const MAX_UP = 12; // how far above the folder a repository is looked for
const NAME_MAX = 80;

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8').slice(0, 4096);
  } catch {
    return null;
  }
}

// The branch, a commit's first seven characters when no branch is checked out,
// or null when the folder is in no repository (or cannot be read).
function branchOf(dir) {
  if (typeof dir !== 'string' || !dir || !path.isAbsolute(dir)) return null;
  let at = path.resolve(dir);
  for (let i = 0; i < MAX_UP; i++) {
    const dotgit = path.join(at, '.git');
    let st = null;
    try {
      st = fs.statSync(dotgit);
    } catch {}
    if (st) {
      let gitdir = dotgit;
      if (st.isFile()) {
        // a worktree's or a submodule's: a file that says where its files are
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(read(dotgit) || '');
        if (!m) return null;
        gitdir = path.resolve(at, m[1]);
      }
      const head = (read(path.join(gitdir, 'HEAD')) || '').trim();
      const ref = /^ref:\s*refs\/heads\/(\S.*)$/.exec(head);
      if (ref) return ref[1].slice(0, NAME_MAX);
      return /^[0-9a-f]{7,64}$/i.test(head) ? head.slice(0, 7) : null;
    }
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

// The same, asked often: each folder is looked at again only after `ttl` ms.
function cached(ttl = 15000, now = Date.now) {
  const seen = new Map(); // folder -> { at, branch }
  return (dir) => {
    if (typeof dir !== 'string' || !dir) return null;
    const t = now();
    const had = seen.get(dir);
    if (had && Math.abs(t - had.at) < ttl) return had.branch;
    if (seen.size > 200) seen.clear();
    const branch = branchOf(dir);
    seen.set(dir, { at: t, branch });
    return branch;
  };
}

module.exports = { branchOf, cached };
