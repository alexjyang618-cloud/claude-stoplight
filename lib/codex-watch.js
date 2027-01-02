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
// and t is { thread, session, file, lock, f }, with f the follower of
// lib/codex-sessions.js and `session` the thread whose session it is part of:
// itself, unless it is a subagent's.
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
const INDEX_FOR_MS = 2000; // a look at the folders is good for this long
const MISS_MS = 2000; // a thread with no file is looked for again after this long, doubling
const MISS_MAX_MS = SYNC_MS; // (never left for longer than the next look that comes anyway)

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

const samePath = (a, b) => path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();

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
// it (a thread put back to an earlier point goes on in a second file). `last`:
// go only through so many of the newest folders at each level. They are named
// for the year, the month and the day, and a file goes in that of the day it is
// begun, so two are enough to find one begun lately, over midnight as well.
async function indexOf(root, last = Infinity) {
  const found = new Map();
  const walk = async (dir, depth) => {
    let list;
    try {
      list = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const dirs = list.filter((item) => item.isDirectory()).map((item) => item.name);
    if (depth > 0) for (const name of dirs.sort().reverse().slice(0, last)) await walk(path.join(dir, name), depth - 1);
    for (const item of list) {
      const full = path.join(dir, item.name);
      if (item.isFile() && item.name.endsWith('.jsonl')) {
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
  const missed = new Map(); // thread id -> { at, wait }: held, with no file to follow yet
  const attaching = new Map(); // thread id -> the following of it that is being begun
  const resumed = new Set(); // threads that were being followed when everything was let go of, or the widget shut (see expect)
  let epoch = 0; // goes up when everything is let go of: a look begun before that follows nothing more

  const say = (name, ...args) => {
    try {
      told[name](...args);
    } catch (err) {
      log(`codex: ${name} failed (${err && err.message})`);
    }
  };

  // Where a thread's file is, as of now: a thread put back to an earlier point
  // goes on in a later file, so an old look at the folders is not gone by.
  // (How often it is asked of a thread that has none is syncOnce's to keep down.)
  async function fileOf(thread) {
    const said = known.get(thread);
    if (said) return said;
    if (!index || Math.abs(now() - indexAt) >= INDEX_FOR_MS) {
      index = await indexOf(root);
      indexAt = now();
    }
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
    // The end of its last turn has been numbered as it was read, as one seen
    // just now (lib/codex-sessions.js: worksAlone). One from before the thread
    // was opened is nothing that happened here, whenever it is read, and is
    // given no number. (A turn's end is written in whole seconds: one in the
    // second the thread was opened in may have come after, and counts. So
    // does one with no time to go by, or where nothing says when the thread
    // was opened.)
    if (t.f.endedAt && t.f.endedAt + 999 < t.f.openedAt) t.f.endSeen = 0;
    // (let go of meanwhile, by a caller that follows nothing now: clear)
    if (threads.get(t.thread) !== t) return;
    // (one that was a session to show until it was let go of is one still)
    if (!resumed.delete(t.thread) && Math.abs(now() - t.f.lastAt) > freshMs) return;
    for (const [out, rec] of history) say('took', t, out, rec, { replay: true });
    begin(t);
  }

  // Start following a thread whose lock is held. Returns whether it was begun
  // (its file may not be there yet). One that is being begun already is waited
  // for, and not begun twice.
  function attach(thread, lock, begun) {
    const under = attaching.get(thread);
    if (under) return under;
    const next = attachOnce(thread, lock, begun).finally(() => {
      if (attaching.get(thread) === next) attaching.delete(thread);
    });
    attaching.set(thread, next);
    return next;
  }

  async function attachOnce(thread, lock, begun) {
    const file = await fileOf(thread);
    if (!file) return false;
    let st;
    try {
      st = await fs.promises.stat(file);
    } catch {
      // (a file something pointed at that is not there is not gone by again:
      // put away since, its thread may be going on in another, which the
      // folders will say)
      if (known.get(thread) === file) known.delete(thread);
      return false;
    }
    const meta = await head(file, st.size);
    if (!meta || meta.kind !== 'meta') return false; // not written yet, or not a rollout
    // (Codex makes the file it locks as it opens the thread)
    const openedAt = await fs.promises.stat(lock).then((s) => s.mtimeMs, () => 0);
    if (begun !== epoch) return false;
    const t = { thread, session: thread, file, lock, f: Object.assign(codex.follower(thread), { openedAt }), offset: 0, rest: Buffer.alloc(0), followed: false, mine: false, reading: null, changedAt: 0 };
    codex.take(t.f, meta);
    // (one launched by a subagent is that one's session's. An id says when its
    // thread was begun, so whoever launched it has been come to before it.)
    const above = codex.sessionOf(t.f);
    t.session = threads.has(above) ? threads.get(above).session : above;
    t.mine = codex.isSession(t.f) || codex.isAgent(t.f);
    threads.set(thread, t);
    missed.delete(thread);
    if (!t.mine) return true; // one of Codex's own helpers: known, and left alone
    // Its first reading is one that a later one waits behind, as they wait
    // behind each other: a look at the files that came in the middle of it
    // would otherwise read the whole file from its start, as news.
    let failed = null;
    t.reading = replay(t, st.size).catch((err) => {
      failed = err;
    });
    await t.reading;
    if (failed) {
      // (not followed after all: the next look at the locks starts again)
      if (threads.get(thread) === t) threads.delete(thread);
      throw failed;
    }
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
        t.f = Object.assign(codex.follower(t.thread), { openedAt: t.f.openedAt });
        codex.take(t.f, (await head(t.file, st.size)) || null);
        t.followed = false;
        await replay(t, st.size);
        // (a session already shown stays one, whatever its file now says)
        if (was && !t.followed) t.followed = true;
        return;
      }
      while (t.offset < st.size) {
        const to = Math.min(st.size, t.offset + CHUNK);
        const piece = await readRange(t.file, t.offset, to);
        // (let go of while that was read: what it holds is nobody's news now)
        if (threads.get(t.thread) !== t) return;
        const buf = Buffer.concat([t.rest, piece]);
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

  // A thread being followed has gone on in this file: it is read from near its
  // end, as a file written anew is, once the last of the old one has been. (In
  // its turn, behind any reading under way: one that came back after this would
  // put the old file's place in the new file.)
  function moveTo(t, file) {
    t.reading = (t.reading || Promise.resolve()).then(async () => {
      await readOnce(t);
      if (threads.get(t.thread) !== t || samePath(t.file, file)) return;
      try {
        const meta = await head(file, (await fs.promises.stat(file)).size);
        if (!meta || meta.kind !== 'meta') return; // only just made: it is come back to
      } catch {
        return;
      }
      log(`codex: ${t.thread.slice(0, 8)} goes on in a later file`);
      t.file = file;
      t.offset = Number.MAX_SAFE_INTEGER;
      await readOnce(t);
    });
    return t.reading;
  }

  // A thread put back to an earlier point while it is open keeps its lock and
  // goes on in a later file, and nothing says so: the one it is followed in
  // only stops growing. So the newest files are looked through for it.
  async function followOn() {
    const open = [...threads.values()].filter((t) => t.mine);
    if (!open.length) return;
    const newest = await indexOf(root, 2);
    for (const t of open) {
      const file = newest.get(t.thread);
      if (file && path.basename(file) > path.basename(t.file)) await moveTo(t, file);
    }
  }

  let syncing = null;
  let again = false;

  // Bring the threads followed in line with the locks that are held.
  async function syncOnce() {
    const begun = epoch;
    const was = new Set(threads.values()); // those followed as the locks are listed
    let names = [];
    try {
      names = await fs.promises.readdir(locks);
    } catch (err) {
      // (a folder that is not there has nothing in it; one that could not be
      // looked at says nothing of who has ended, and is looked at again)
      if (err.code !== 'ENOENT') throw err;
    }
    const open = new Set();
    for (const name of names) {
      const m = LOCK.exec(name);
      if (!m) continue;
      const thread = m[1].toLowerCase();
      const lock = path.join(locks, name);
      if (!held(lock)) continue;
      open.add(thread);
      if (threads.has(thread)) continue;
      // One with no file to follow (not written yet, or put away compressed)
      // is looked for again, but less and less often: each look is a walk of
      // every folder of sessions there is.
      const miss = missed.get(thread);
      if (miss && Math.abs(now() - miss.at) < miss.wait && !known.has(thread)) continue;
      let there = false;
      try {
        there = await attach(thread, lock, begun);
      } catch (err) {
        log(`codex: ${thread.slice(0, 8)} could not be followed (${err && err.message})`);
      }
      // (told meanwhile to let go of everything: this look is over)
      if (begun !== epoch) return;
      if (there) missed.delete(thread);
      else missed.set(thread, { at: now(), wait: miss ? Math.min(MISS_MAX_MS, miss.wait * 2) : MISS_MS });
    }
    if (begun !== epoch) return;
    for (const thread of [...missed.keys()]) if (!open.has(thread)) missed.delete(thread);
    for (const thread of resumed) if (!open.has(thread)) resumed.delete(thread);
    // (what was said of a thread that was closed before it could be followed is forgotten with it)
    for (const thread of [...known.keys()]) if (!open.has(thread) && !threads.has(thread) && !attaching.has(thread)) known.delete(thread);
    for (const [thread, t] of [...threads]) {
      // (One that was not being followed when the locks were listed has been
      // opened since, and found by itself while this look was reading the
      // others: that its lock is not on the list says nothing of it, and the
      // next look will.)
      if (open.has(thread) || !was.has(t)) continue;
      // what it wrote last is read before it is let go of
      if (t.followed) await read(t);
      threads.delete(thread);
      known.delete(thread);
      index = null; // (opened again at once, it may be in a file made since)
      if (t.followed) say('gone', t);
    }
    await followOn();
    if (begun !== epoch) return;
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

  // (Codex's own helpers are known and left alone: there is nothing of theirs to read)
  const mine = () => [...threads.values()].filter((t) => t.mine);

  async function poll() {
    await Promise.all(mine().map(read));
  }

  // One thread, read up to now, for a caller that cannot wait for a look at
  // all of them: followed from here on if it was not. Null when it is not open,
  // or not one to show.
  async function find(id) {
    const thread = String(id).toLowerCase();
    const begun = epoch;
    if (!threads.has(thread)) {
      const lock = path.join(locks, `${thread}.lock`);
      if (!LOCK.test(`${thread}.lock`) || !held(lock)) return null;
      await attach(thread, lock, begun);
    }
    const t = threads.get(thread);
    if (t) await read(t);
    return t && t.followed && threads.get(thread) === t ? t : null;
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

  let pollDue = 0;

  // The next look at the files. One already on its way is left to come, unless
  // this would be sooner: locks that change faster than the files are looked
  // at must not keep putting that off.
  function schedule() {
    if (stopped || !mine().length) {
      // with no thread open that is anyone's to follow there is nothing to look at
      clearTimeout(pollTimer);
      pollTimer = null;
      return;
    }
    const wait = busy() ? POLL_BUSY_MS : POLL_IDLE_MS;
    const due = Date.now() + wait;
    if (pollTimer && pollDue <= due) return;
    clearTimeout(pollTimer);
    pollDue = due;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      poll().then(schedule, schedule);
    }, wait);
  }

  // (a lock made or removed is a session opened or closed. The folder may not
  // be there when the watching starts, and a watch may fail or lose its
  // folder: it is set again at the next look.)
  function watchLocks() {
    if (watching || stopped) return;
    try {
      if (!fs.existsSync(locks)) return;
      const unwatch = () => {
        try {
          w.close();
        } catch {}
        if (watching === w) watching = null;
      };
      const w = fs.watch(locks, { persistent: false }, (event) => {
        // The folder itself has been deleted. Windows gives no error for
        // that: it says "rename" without end, a hundred thousand times a
        // second, for as long as the watch is held (seen with Electron 45),
        // and each one would put off the look it asks for. So the watch is
        // let go of at the first.
        if (event === 'rename' && !fs.existsSync(locks)) unwatch();
        soon();
      });
      w.on('error', unwatch);
      watching = w;
    } catch {}
  }

  let missTimer = null;

  // (a thread with a lock and no file yet is looked for again when it is due,
  // and not only at the next look that would have come anyway)
  function lookForMissed() {
    clearTimeout(missTimer);
    missTimer = null;
    if (stopped || !missed.size) return;
    const wait = Math.min(...[...missed.values()].map((m) => m.wait));
    missTimer = setTimeout(look, wait + 50);
  }

  function look() {
    watchLocks();
    const after = () => {
      schedule();
      lookForMissed();
    };
    return sync().then(after, after);
  }

  function soon() {
    clearTimeout(soonTimer);
    soonTimer = setTimeout(look, SYNC_DEBOUNCE_MS);
  }

  function start() {
    stop();
    stopped = false;
    syncTimer = setInterval(look, SYNC_MS);
    return look();
  }

  function stop() {
    stopped = true;
    clearTimeout(pollTimer);
    clearTimeout(soonTimer);
    clearTimeout(missTimer);
    clearInterval(syncTimer);
    pollTimer = soonTimer = missTimer = syncTimer = null;
    try {
      if (watching) watching.close();
    } catch {}
    watching = null;
  }

  // Let go of everything followed, as if each had ended, without saying so.
  // Those still open are taken up again at the next look, however long they
  // have been quiet.
  function clear() {
    epoch += 1;
    for (const [thread, t] of threads) if (t.followed) resumed.add(thread);
    threads.clear();
    known.clear();
    missed.clear();
    attaching.clear();
  }

  return {
    sync,
    poll,
    find,
    start,
    stop,
    clear,
    soon,
    busy,
    // Threads that were sessions to show when the widget was last shut, and
    // had something up that only a look at them can tell of: each is followed
    // when it is next found open, however long it has been quiet.
    expect(ids) {
      for (const id of ids) if (typeof id === 'string') resumed.add(id.toLowerCase());
    },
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
      const thread = id.toLowerCase();
      if (!full.startsWith(root + path.sep) || rollout.threadOf(full) !== thread) return;
      known.set(thread, full);
      // (one being followed in another file has gone on in this one)
      const t = threads.get(thread);
      if (t && t.mine && !samePath(t.file, full)) moveTo(t, full);
    },
    // the subagents of a session whose turn is running
    agents: (session) => [...threads.values()].filter((t) => t.followed && codex.isAgent(t.f) && t.session === session && t.f.turn),
    threads: () => [...threads.values()].filter((t) => t.followed),
  };
}

module.exports = { FRESH_MS, isHeld, indexOf, create };
