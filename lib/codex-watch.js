// Finding the Codex sessions that are open on this computer, and following the
// file of each as Codex writes it.
//
// Codex has no list of its running sessions to read, as Claude Code has. What
// it has is a lock: while a process has a session (a "thread") open, it holds
// <codex home>/thread-writer-locks/<thread id>.lock locked, and Windows lets go
// of that the moment the process is gone, however it went. So the threads with
// a lock that is held are the sessions that are open, and a lock let go of is a
// session that has ended. The file may outlive its lock (a crash leaves it),
// which is why the lock is tried and not just looked for.
//
// Each thread writes itself down in a rollout file under <codex home>/sessions
// (lib/codex-rollout.js), and what a session is doing is read from there
// (lib/codex-sessions.js). A thread found open is read from near the end of its
// file, which says what it is in the middle of, and from then on only what is
// added is read.
//
// The desktop app keeps threads open that nobody has touched for weeks (and
// writes a line to each as it opens it, so the file's own date says nothing).
// One that last did anything that long ago is watched for the day it does
// something again, and is not a session to show until then.
//
// This file reads the disk; what is made of what it reads is the caller's
// (main.js), told through `on`:
//
//   took(t, out, rec, { replay })  a record was read: `out` is what
//       lib/codex-sessions.js made of it. replay: it was written before the
//       thread was being followed, so it is history and not news.
//   found(t)   a thread is being followed from here on (after its replay)
//   gone(t)    its lock has been let go of
//   looked()   the locks have been looked at: what is followed is what is open
//
// and t is { thread, file, lock, f } with f the follower of lib/codex-sessions.js.
const fs = require('fs');
const path = require('path');
const rollout = require('./codex-rollout');
const codex = require('./codex-sessions');

const KB = 1024;
const MB = 1024 * KB;
const HEAD_MAX = 4 * MB; // a file's first line carries the model's instructions
const TAIL = 512 * KB; // how much of the end says what a thread is in the middle of
const TAIL_MAX = 8 * MB; // when one enormous result is all that the first look takes in
const CHUNK = 4 * MB; // the most read at a time of what has been added
const LINE_MAX = 32 * MB; // a line longer than this is not waited for
const HOUR = 60 * 60 * 1000;
const FRESH_MS = 6 * HOUR;
const POLL_BUSY_MS = 1000; // between looks at the files while a turn is running, or has just ended
const POLL_IDLE_MS = 3000; // and while nothing is
const BUSY_FOR_MS = 30 * 1000;
const SYNC_MS = 20 * 1000; // between looks at the locks, when nothing says to look sooner
const SYNC_DEBOUNCE_MS = 300;

const LOCK = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.lock$/i;
const DENIED = new Set(['EBUSY', 'EPERM', 'EACCES', 'ELOCKED']);
const TURNS = new Set(['start', 'end', 'abort']);

// Is this lock held by some process? Reading a byte of a locked file is
// refused; the lock is not taken, nor waited for. (Elsewhere than on Windows a
// lock stops nobody reading, and nothing is ever found held.)
function isHeld(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (err) {
    return DENIED.has(err.code);
  }
  try {
    fs.readSync(fd, Buffer.alloc(1), 0, 1, 0);
    return false;
  } catch (err) {
    return DENIED.has(err.code);
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
  }
}

async function readRange(file, from, to) {
  const f = await fs.promises.open(file, 'r');
  try {
    const want = Math.max(0, to - from);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await f.read(buf, got, want - got, from + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    return buf.subarray(0, got);
  } finally {
    await f.close();
  }
}

// Every rollout under a folder, by its thread: thread id -> the newest file of
// it (a thread put back to an earlier point goes on in a second file).
async function indexOf(root) {
  const found = new Map();
  const walk = async (dir, depth) => {
    let list;
    try {
      list = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of list) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (depth > 0) await walk(full, depth - 1);
      } else if (item.isFile() && item.name.endsWith('.jsonl')) {
        const thread = rollout.threadOf(item.name);
        if (!thread) continue;
        const had = found.get(thread);
        // (the names begin with the time, so the later name is the later file)
        if (!had || path.basename(had) < item.name) found.set(thread, full);
      }
    }
  };
  await walk(root, 4);
  return found;
}

function create({ home, held = isHeld, on = {}, now = Date.now, freshMs = FRESH_MS, log = () => {} }) {
  const locks = path.join(home, 'thread-writer-locks');
  const root = path.join(home, 'sessions');
  const threads = new Map(); // thread id -> t
  const told = { took: on.took || (() => {}), found: on.found || (() => {}), gone: on.gone || (() => {}), looked: on.looked || (() => {}) };
  const known = new Map(); // thread id -> its file, where something has said (a hook does)
  let index = null; // thread id -> file, from the last look at the folders
  let indexAt = 0;

  const say = (name, ...args) => {
    try {
      told[name](...args);
    } catch (err) {
      log(`codex: ${name} failed (${err && err.message})`);
    }
  };

  async function fileOf(thread) {
    const said = known.get(thread);
    if (said) return said;
    if (index && index.has(thread)) return index.get(thread);
    // a thread's file is made a moment after its lock: look again, but not at
    // every look, for one that has none
    if (index && Math.abs(now() - indexAt) < 2000) return null;
    index = await indexOf(root);
    indexAt = now();
    return index.get(thread) || null;
  }

  // Takes the lines of a piece of a file into a thread: what each record came
  // to, in order, as [out, rec].
  function fold(t, text) {
    const list = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      const rec = rollout.parse(line);
      if (!rec) continue;
      const out = codex.take(t.f, rec);
      if (out) list.push([out, rec]);
    }
    return list;
  }

  // From here on it is a session to show.
  function begin(t) {
    t.followed = true;
    t.changedAt = now();
    say('found', t);
  }

  // A file's first line, which says whose thread it is.
  async function head(file, size) {
    for (let want = 64 * KB; ; want *= 8) {
      const buf = await readRange(file, 0, Math.min(size, want));
      const nl = buf.indexOf(10);
      if (nl >= 0) return rollout.parse(buf.toString('utf8', 0, nl));
      if (buf.length >= size || want >= HEAD_MAX) return null;
    }
  }

  // What a thread was last doing, from the end of its file. If that was lately,
  // it is told as history and the thread is followed; if not, it is kept to
  // itself, and the thread is followed once it does something.
  async function replay(t, size) {
    let text = '';
    for (let want = TAIL; ; want *= 4) {
      const from = Math.max(0, size - want);
      const buf = await readRange(t.file, from, size);
      const first = from > 0 ? buf.indexOf(10) + 1 : 0; // (a first line that is cut is dropped)
      const last = buf.lastIndexOf(10);
      text = last >= first ? buf.toString('utf8', first, last + 1) : '';
      t.rest = last >= 0 ? Buffer.from(buf.subarray(last + 1)) : from > 0 ? Buffer.alloc(0) : Buffer.from(buf);
      if (from === 0 || want >= TAIL_MAX) break;
      // (enough, once it holds where some turn began or ended)
      if (text.split('\n').some((line) => line && TURNS.has((rollout.parse(line) || {}).kind))) break;
    }
    t.offset = size;
    const history = fold(t, text);
    if (Math.abs(now() - t.f.lastAt) > freshMs) return;
    for (const [out, rec] of history) say('took', t, out, rec, { replay: true });
    begin(t);
  }

  // Start following a thread whose lock is held. Returns whether it was begun
  // (its file may not be there yet).
  async function attach(thread, lock) {
    const file = await fileOf(thread);
    if (!file) return false;
    let st;
    try {
      st = await fs.promises.stat(file);
    } catch {
      return false;
    }
    const meta = await head(file, st.size);
    if (!meta || meta.kind !== 'meta') return false; // not written yet, or not a rollout
    const t = { thread, file, lock, f: codex.follower(thread), offset: 0, rest: Buffer.alloc(0), followed: false, mine: false, reading: null, changedAt: 0 };
    codex.take(t.f, meta);
    t.mine = codex.isSession(t.f) || codex.isAgent(t.f);
    threads.set(thread, t);
    if (!t.mine) return true; // one of Codex's own helpers: known, and left alone
    await replay(t, st.size);
    return true;
  }

  // Read what has been added to a thread's file. (One reading at a time: a
  // second asked for meanwhile waits for the first, and then looks again.)
  function read(t) {
    const next = (t.reading || Promise.resolve()).then(() => readOnce(t));
    t.reading = next;
    return next;
  }

  async function readOnce(t) {
    // (let go of while it waited its turn: what it wrote last has been read)
    if (!t.mine || threads.get(t.thread) !== t) return;
    try {
      let st;
      try {
        st = await fs.promises.stat(t.file);
      } catch {
        return; // gone for the moment: its lock says whether for good
      }
      if (st.size === t.offset) return;
      // written anew (a file only grows): read again from near its end
      if (st.size < t.offset) {
        const was = t.followed;
        t.f = codex.follower(t.thread);
        codex.take(t.f, (await head(t.file, st.size)) || null);
        t.followed = false;
        await replay(t, st.size);
        // (a session already shown stays one, whatever its file now says)
        if (was && !t.followed) t.followed = true;
        return;
      }
      while (t.offset < st.size) {
        const to = Math.min(st.size, t.offset + CHUNK);
        const buf = Buffer.concat([t.rest, await readRange(t.file, t.offset, to)]);
        t.offset = to;
        const last = buf.lastIndexOf(10);
        if (last < 0) {
          // (a line too long to wait for is let go of, and the next one read)
          t.rest = buf.length > LINE_MAX ? Buffer.alloc(0) : buf;
          continue;
        }
        t.rest = Buffer.from(buf.subarray(last + 1));
        for (const [out, rec] of fold(t, buf.toString('utf8', 0, last + 1))) {
          // one that was resting has done something
          if (!t.followed) begin(t);
          t.changedAt = now();
          say('took', t, out, rec, { replay: false });
        }
      }
    } catch (err) {
      log(`codex: ${t.thread.slice(0, 8)} could not be read (${err && err.message})`);
    }
  }

  let syncing = null;
  let again = false;

  // Bring the threads followed in line with the locks that are held.
  async function syncOnce() {
    let names = [];
    try {
      names = await fs.promises.readdir(locks);
    } catch {}
    const open = new Set();
    for (const name of names) {
      const m = LOCK.exec(name);
      if (!m) continue;
      const thread = m[1].toLowerCase();
      const lock = path.join(locks, name);
      if (!held(lock)) continue;
      open.add(thread);
      if (threads.has(thread)) continue;
      try {
        await attach(thread, lock);
      } catch (err) {
        log(`codex: ${thread.slice(0, 8)} could not be followed (${err && err.message})`);
      }
    }
    for (const [thread, t] of [...threads]) {
      if (open.has(thread)) continue;
      // what it wrote last is read before it is let go of
      if (t.followed) await read(t);
      threads.delete(thread);
      known.delete(thread);
      if (t.followed) say('gone', t);
    }
    say('looked');
  }

  function sync() {
    if (syncing) {
      again = true;
      return syncing;
    }
    syncing = syncOnce()
      .catch((err) => log(`codex: the locks could not be looked at (${err && err.message})`))
      .then(() => {
        syncing = null;
        if (again) {
          again = false;
          return sync();
        }
        return undefined;
      });
    return syncing;
  }

  async function poll() {
    await Promise.all([...threads.values()].map(read));
  }

  // Is anything being written, or was it a moment ago?
  function busy() {
    const t0 = now();
    return [...threads.values()].some((t) => t.followed && (t.f.turn || Math.abs(t0 - t.changedAt) < BUSY_FOR_MS));
  }

  // ---- timers, for a caller that wants the watching done for it

  let pollTimer = null;
  let syncTimer = null;
  let soonTimer = null;
  let watching = null;
  let stopped = true;

  function schedule() {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (stopped || !threads.size) return; // with no thread open there is nothing to look at
    pollTimer = setTimeout(() => {
      poll().then(schedule, schedule);
    }, busy() ? POLL_BUSY_MS : POLL_IDLE_MS);
  }

  const look = () => sync().then(schedule, schedule);

  function soon() {
    clearTimeout(soonTimer);
    soonTimer = setTimeout(look, SYNC_DEBOUNCE_MS);
  }

  function start() {
    stop();
    stopped = false;
    syncTimer = setInterval(look, SYNC_MS);
    try {
      // (a lock made or removed is a session opened or closed)
      if (fs.existsSync(locks)) {
        watching = fs.watch(locks, { persistent: false }, soon);
        watching.on('error', () => {});
      }
    } catch {}
    return look();
  }

  function stop() {
    stopped = true;
    clearTimeout(pollTimer);
    clearTimeout(soonTimer);
    clearInterval(syncTimer);
    pollTimer = soonTimer = syncTimer = null;
    try {
      if (watching) watching.close();
    } catch {}
    watching = null;
  }

  // Let go of everything followed, as if each had ended, without saying so.
  function clear() {
    threads.clear();
    known.clear();
  }

  return {
    sync,
    poll,
    start,
    stop,
    clear,
    soon,
    busy,
    // a thread being followed, or null
    thread: (id) => {
      const t = threads.get(String(id).toLowerCase());
      return t && t.followed ? t : null;
    },
    // where something has said a thread's file is (a hook's transcript_path):
    // only one of Codex's own files is believed
    know(id, file) {
      if (typeof id !== 'string' || typeof file !== 'string') return;
      const full = path.resolve(file);
      if (full.startsWith(root + path.sep) && rollout.threadOf(full) === id.toLowerCase()) known.set(id.toLowerCase(), full);
    },
    // the subagents of a session whose turn is running
    agents: (session) => [...threads.values()].filter((t) => t.followed && codex.isAgent(t.f) && codex.sessionOf(t.f) === session && t.f.turn),
    threads: () => [...threads.values()].filter((t) => t.followed),
  };
}

module.exports = { FRESH_MS, POLL_BUSY_MS, POLL_IDLE_MS, isHeld, indexOf, create };
