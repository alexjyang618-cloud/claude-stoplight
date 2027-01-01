// Recent activity: how many tokens Claude Code and Codex have used, and in how
// many sessions, over the last 24 hours, 7 days and 30 days, day by day, and by model
// and folder. The status pill opens into a tile that shows it.
//
// The figures come from the transcripts both keep on this computer, where every
// reply is saved with the usage the API reported for it: Claude Code's are
// <config dir>/projects/**/*.jsonl, and Codex's, which it calls rollouts, are
// ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, compressed in place to
// .jsonl.zst when they have not been written to for a week. Nothing is asked of anyone: no token, no
// request. Only those usage counts, the time of the reply, the model that made
// it, the folder the session was working in and the ids that tell one reply and
// one session from the next are taken from a transcript; none of its text is
// kept, or leaves this file.
//
// A token here is any token a reply was billed for: what was sent, what came
// back, and what was written to and read from the prompt cache. Cache reads
// are most of it, as they are in Claude Code's own totals.
//
// Transcripts are long and only ever grow, so each is read once and then only
// from where the last reading stopped, and the books (a line per reply) are
// kept between runs. A reply appears in a transcript once per block of its
// content, and again in the transcript of a session resumed or forked from
// it, so replies are told apart by id and counted once.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { modelName } = require('./context');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const WINDOWS = [
  { key: '24h', ms: DAY },
  { key: '7d', ms: 7 * DAY },
  { key: '30d', ms: 30 * DAY },
];
const KEEP_MS = 30 * DAY; // nothing older is in any window
const DEPTH = 5; // projects/<project>/<session>/subagents/<file> and a little more
const CHUNK = 1 << 20;
const TAIL = 256; // of what has been read, how much is looked at again before reading on
const NEWLINE = 10;
const VERSION = 3;
const DAYS = 14; // as far back as the day by day figures go
const TOP = 4; // models and folders listed
const PROVIDERS = ['claude', 'codex'];

function createState() {
  return { files: {}, scannedAt: 0 };
}

// Enough of a hash to tell one reply from the next.
function tag(id) {
  return crypto.createHash('sha1').update(id).digest('base64').slice(0, 9);
}

const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

// One line of a transcript, parsed: the reply's usage, or null for any line
// that is not a reply with usage (a prompt, a tool result, a summary, a reply
// that was never sent to the API). The model and the folder are '' when the
// line does not name them.
function entryOf(obj) {
  if (!obj || typeof obj !== 'object' || obj.type !== 'assistant') return null;
  const message = obj.message;
  const usage = message && typeof message === 'object' ? message.usage : null;
  if (!usage || typeof usage !== 'object') return null;
  const at = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  if (!Number.isFinite(at)) return null;
  const tokens = [
    count(usage.input_tokens),
    count(usage.output_tokens),
    count(usage.cache_creation_input_tokens),
    count(usage.cache_read_input_tokens),
  ];
  if (!tokens.some(Boolean)) return null;
  // the same reply carries the same message id wherever it is written down;
  // one without an id can only be told apart by its own line
  const id =
    typeof message.id === 'string' && message.id
      ? `${message.id}:${typeof obj.requestId === 'string' ? obj.requestId : ''}`
      : `line:${typeof obj.uuid === 'string' && obj.uuid ? obj.uuid : `${obj.timestamp}:${tokens.join(',')}`}`;
  return {
    key: tag(id),
    at,
    session: typeof obj.sessionId === 'string' ? obj.sessionId : '',
    tokens,
    // '<synthetic>' marks a reply Claude Code put there itself
    model: typeof message.model === 'string' && message.model !== '<synthetic>' ? message.model : '',
    cwd: typeof obj.cwd === 'string' ? obj.cwd : '',
  };
}

// One line of a Codex rollout, parsed: the usage of a response, from the record
// written for it (token_usage_record) or from the running count shown to the
// user (token_count), or null for any other line. The two describe the same
// responses, so whoever calls this must not add them together. Codex counts
// what was read from and written to the cache as part of what was sent, and
// here they are apart. The folder is never named in these lines, and the
// session and the model are '' when they are not.
function codexEntryOf(obj) {
  const payload = obj && typeof obj === 'object' ? obj.payload : null;
  if (!payload || typeof payload !== 'object') return null;
  let usage = null;
  if (obj.type === 'token_usage_record') usage = payload.usage;
  else if (isTokenCount(obj)) usage = payload.info && payload.info.last_token_usage;
  if (!usage || typeof usage !== 'object') return null;
  const at = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  if (!Number.isFinite(at)) return null;
  const read = count(usage.cached_input_tokens);
  const written = count(usage.cache_write_input_tokens);
  const tokens = [Math.max(0, count(usage.input_tokens) - read - written), count(usage.output_tokens), written, read];
  if (!tokens.some(Boolean)) return null;
  const id = text(payload.response_id) || [text(payload.thread_id), text(payload.turn_id), obj.timestamp, tokens.join(',')].join(':');
  return { key: tag(`codex:${id}`), at, session: text(payload.session_id), tokens, model: text(payload.model), cwd: '' };
}

const text = (v) => (typeof v === 'string' ? v : '');
const isTokenCount = (obj) => obj.type === 'event_msg' && obj.payload.type === 'token_count';

// What is kept of a transcript: how far it has been read, the sessions and
// models named in it, the folder its main conversation was in, and a line per
// reply: [key, minute, sent, received, cache written, cache read, which
// session, which model].
//
// Of a rollout there is more to remember between one reading and the next:
//   thread   the thread it is of
//   root     the session that thread belongs to, '' until its first line is read
//   parent   the thread that launched it, when that is all its first line says
//            of whose it is: '' otherwise (sessionsOf goes up from there)
//   model    the model in use at the point it has been read to
//   total    the running total last seen in it
//   records  whether it has usage records, which its running counts give way to
// and of either, `tail`: a hash of the last bytes read of it.
function newRecord(provider, file) {
  const rec = { provider, size: 0, mtimeMs: 0, offset: 0, tail: '', sessions: [], models: [], cwd: '', entries: [] };
  return provider === 'codex' ? Object.assign(rec, { thread: threadIn(file), root: '', parent: '', model: '', total: 0, records: false }) : rec;
}

// The thread a rollout is of, by its file name: rollout-<time>-<thread>.jsonl,
// with _<another id> after the thread when it was taken back to an earlier point.
function threadIn(file) {
  const m = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([^_]+?)(?:_.*)?\.jsonl(?:\.zst)?$/.exec(path.basename(file));
  return m ? m[1] : '';
}

// Where a name is in a record's list of them, added if it is new.
function place(list, name) {
  const i = list.indexOf(name);
  return i < 0 ? list.push(name) - 1 : i;
}

function indexOf(rec) {
  if (!rec.index) {
    Object.defineProperty(rec, 'index', { value: new Map(), enumerable: false, configurable: true });
    rec.entries.forEach((e, i) => rec.index.set(e[0], i));
  }
  return rec.index;
}

// A line, as bytes. Most of a transcript is prompts and tool results, which
// are not worth turning into text, let alone parsing: only a line that
// mentions usage can be a reply with any.
const USAGE = [Buffer.from('"usage"')];
// In a rollout it is one of these: the usage itself, or what says which
// session, folder and model it was for.
const CODEX = ['"token_usage_record"', '"token_count"', '"turn_context"', '"session_meta"'].map((s) => Buffer.from(s));

function takeLine(rec, line) {
  const codex = rec.provider === 'codex';
  if (line.length < 2 || !(codex ? CODEX : USAGE).some((mark) => line.includes(mark))) return;
  let obj;
  try {
    obj = JSON.parse(line.toString('utf8'));
  } catch {
    return; // a damaged line says nothing
  }
  if (codex) {
    takeCodex(rec, obj);
    return;
  }
  const e = entryOf(obj);
  if (!e) return;
  // a subagent may be working somewhere else, so its folder is not the one
  if (!rec.cwd && obj.isSidechain !== true) rec.cwd = e.cwd;
  enter(rec, e, e.session, e.model);
}

function takeCodex(rec, obj) {
  const payload = obj && typeof obj === 'object' ? obj.payload : null;
  if (!payload || typeof payload !== 'object') return;
  if (obj.type === 'session_meta') {
    // the first is the file's own; a fork may carry that of the thread it is from
    if (rec.root) return;
    rec.thread = text(payload.id) || rec.thread;
    rec.root = text(payload.session_id) || rec.thread;
    const source = payload.source;
    const launched = source !== null && typeof source === 'object' && 'subagent' in source;
    // (until Codex named the session there, a subagent's file said only who launched it)
    const spawn = launched && source.subagent && source.subagent.thread_spawn;
    if (rec.root === rec.thread) rec.parent = text(spawn && spawn.parent_thread_id) || text(payload.parent_thread_id);
    const subagent = rec.root !== rec.thread || Boolean(rec.parent) || launched;
    // a subagent may be working somewhere else, so its folder is not the one
    if (!subagent) rec.cwd = text(payload.cwd);
    return;
  }
  if (obj.type === 'turn_context') {
    // most usage records do not name the model; the turn they are in does
    rec.model = text(payload.model) || rec.model;
    return;
  }
  if (obj.type === 'token_usage_record') {
    // (a rollout begun by an older Codex has running counts only up to here)
    if (!rec.records) dropCountOf(rec, codexEntryOf(obj));
    rec.records = true;
  } else {
    if (rec.records || !isTokenCount(obj)) return;
    // Codex writes a count again when only the limits beside it have changed:
    // then the running total is what it was
    const sofar = payload.info && payload.info.total_token_usage;
    const total = sofar ? count(sofar.total_tokens) : 0;
    if (total && total === rec.total) return;
    rec.total = total;
  }
  const e = codexEntryOf(obj);
  if (e) enter(rec, e, e.session || rec.root || rec.thread, e.model || rec.model);
}

// The running count just before a rollout's first usage record, when it is of
// that same response, gives way to the record. Those before it have no record
// and stand for their responses.
function dropCountOf(rec, e) {
  const last = rec.entries[rec.entries.length - 1];
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  if (!e || !last || Math.abs(last[1] - Math.floor(e.at / MIN)) > 1 || sum(last.slice(2, 6)) !== sum(e.tokens)) return;
  rec.entries.pop();
  delete rec.index;
}

// Puts a reply on a transcript's record.
function enter(rec, e, session, model) {
  const s = place(rec.sessions, session);
  const m = place(rec.models, model);
  const row = [e.key, Math.floor(e.at / MIN), e.tokens[0], e.tokens[1], e.tokens[2], e.tokens[3], s, m];
  const index = indexOf(rec);
  const had = index.get(e.key);
  // a reply's later lines carry its final counts
  if (had === undefined) index.set(e.key, rec.entries.push(row) - 1);
  else rec.entries[had] = row;
}

// Reads a transcript from where the last reading stopped, up to `size`.
async function readFile(rec, file, size) {
  let carry = null;
  const stream = fs.createReadStream(file, { start: rec.offset, end: size - 1, highWaterMark: CHUNK });
  for await (const chunk of stream) {
    let from = 0;
    for (;;) {
      const nl = chunk.indexOf(NEWLINE, from);
      if (nl < 0) break;
      const piece = chunk.subarray(from, nl);
      const line = carry ? Buffer.concat([carry, piece]) : piece;
      takeLine(rec, line);
      rec.offset += line.length + 1;
      carry = null;
      from = nl + 1;
    }
    if (from < chunk.length) {
      const rest = chunk.subarray(from);
      carry = carry ? Buffer.concat([carry, rest]) : Buffer.from(rest);
    }
  }
  // A last line with no newline after it is either still being written (it
  // does not parse, and is read again next time) or whole.
  if (carry && carry.length && isWhole(carry)) {
    takeLine(rec, carry);
    rec.offset += carry.length;
  }
}

// The last bytes before `offset`, as a hash: '' at the start of a file. They are
// there still when it has only been added to, and not when it has been written
// anew, however long it now is.
async function tailAt(file, offset) {
  if (!offset) return '';
  const length = Math.min(TAIL, offset);
  const bytes = Buffer.alloc(length);
  const handle = await fs.promises.open(file, 'r');
  try {
    const { bytesRead } = await handle.read(bytes, 0, length, offset - length);
    return crypto.createHash('sha1').update(bytes.subarray(0, bytesRead)).digest('base64').slice(0, 9);
  } finally {
    await handle.close();
  }
}

// Reads a compressed rollout, all of it, into a record of its own. It is never
// added to, so there is no part of it to come back for. It is taken a piece at
// a time as it is unpacked: a long session's file is hundreds of megabytes
// unpacked, and only its counts are wanted.
async function readCompressed(file, size) {
  const rec = newRecord('codex', file);
  const source = fs.createReadStream(file, { highWaterMark: CHUNK });
  // (in pieces as large as a plain file is read in: a long line is put together
  // from its pieces, and in small ones that is a copy of it for each)
  const unpacked = zlib.createZstdDecompress({ chunkSize: CHUNK });
  // (an error in either is the reading's to throw)
  source.on('error', (err) => unpacked.destroy(err));
  source.pipe(unpacked);
  let carry = null;
  try {
    for await (const chunk of unpacked) {
      let from = 0;
      for (;;) {
        const nl = chunk.indexOf(NEWLINE, from);
        if (nl < 0) break;
        const piece = chunk.subarray(from, nl);
        takeLine(rec, carry ? Buffer.concat([carry, piece]) : piece);
        carry = null;
        from = nl + 1;
      }
      if (from < chunk.length) {
        const rest = chunk.subarray(from);
        carry = carry ? Buffer.concat([carry, rest]) : Buffer.from(rest);
      }
    }
  } finally {
    source.destroy();
  }
  if (carry && carry.length) takeLine(rec, carry);
  rec.offset = size;
  return rec;
}

// A compressed rollout that could not be read is one still being written, and
// is tried again; but one that fails the same way as it stands, time after
// time, is damaged, and is left alone until it changes.
const UNREADABLE_TRIES = 3;
const unreadable = new Map(); // file -> { stamp, tries }

function givenUpOn(file, st) {
  const u = unreadable.get(file);
  return Boolean(u && u.stamp === `${st.size}:${st.mtimeMs}` && u.tries >= UNREADABLE_TRIES);
}

function couldNotRead(file, st) {
  const stamp = `${st.size}:${st.mtimeMs}`;
  const u = unreadable.get(file);
  unreadable.set(file, { stamp, tries: u && u.stamp === stamp ? u.tries + 1 : 1 });
}

const isCompressed = (file) => file.endsWith('.zst');
const canDecompress = () => typeof zlib.createZstdDecompress === 'function';

// Whether a rollout that is no longer there has only changed its form, plain to
// compressed or back, and has not been read in the new one. What is on the
// books for it then stands, so that the totals never dip in between.
async function isBetweenForms(state, file, rec, now) {
  if (rec.provider !== 'codex' || now - rec.mtimeMs > KEEP_MS) return false;
  const other = isCompressed(file) ? file.slice(0, -'.zst'.length) : `${file}.zst`;
  if (state.files[other] && state.files[other].size > 0) return false;
  try {
    return (await fs.promises.stat(other)).isFile();
  } catch {
    return false;
  }
}

function isWhole(line) {
  try {
    JSON.parse(line.toString('utf8'));
    return true;
  } catch {
    return false;
  }
}

// Whether a file is a transcript, by its name.
function isTranscript(name, provider) {
  if (provider !== 'codex') return name.endsWith('.jsonl');
  return name.startsWith('rollout-') && (name.endsWith('.jsonl') || (name.endsWith('.jsonl.zst') && canDecompress()));
}

async function walk(dir, provider, depth, out) {
  let list;
  try {
    list = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const item of list) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (depth > 0) await walk(full, provider, depth - 1, out);
    } else if (item.isFile() && isTranscript(item.name, provider)) {
      out.push({ file: full, provider });
    }
  }
}

// Brings the books up to date with the transcripts under each of `roots`, a list
// of { dir, provider }, provider being 'claude' or 'codex'. (`root` alone is a
// folder of Claude Code's.) Resolves to { changed, files, read }: whether anything was added or dropped, how many
// transcripts are on the books, and how many bytes were read to get there.
async function refresh(state, { roots, root, now }) {
  const found = [];
  for (const r of roots || [{ dir: root, provider: 'claude' }]) {
    await walk(r.dir, r.provider === 'codex' ? 'codex' : 'claude', DEPTH, found);
  }
  let changed = false;
  let read = 0;
  const live = new Set();
  for (const { file, provider } of found) {
    let st;
    try {
      st = await fs.promises.stat(file);
    } catch {
      continue;
    }
    // one not written to in 30 days has nothing in any window
    if (now - st.mtimeMs > KEEP_MS) continue;
    live.add(file);
    let rec = state.files[file];
    if (rec && rec.provider !== provider) rec = undefined;
    if (rec && rec.size === st.size && rec.mtimeMs === st.mtimeMs) continue;
    if (isCompressed(file)) {
      if (givenUpOn(file, st)) continue;
      try {
        rec = await readCompressed(file, st.size);
      } catch {
        couldNotRead(file, st);
        continue; // tried again next time
      }
      unreadable.delete(file);
      state.files[file] = Object.assign(rec, { size: st.size, mtimeMs: st.mtimeMs });
      read += st.size;
      changed = true;
      continue;
    }
    // a transcript only grows: one that is shorter than it was, or no longer
    // has what was last read where it was, has been rewritten, and is read
    // again from its start
    let before;
    try {
      if (!rec || st.size < rec.offset || (rec.tail && rec.tail !== (await tailAt(file, rec.offset)))) rec = state.files[file] = newRecord(provider, file);
      before = rec.offset;
      if (st.size > rec.offset) await readFile(rec, file, st.size);
      rec.tail = await tailAt(file, rec.offset);
    } catch {
      continue; // unreadable just now: as it was, and tried again next time
    }
    read += rec.offset - before;
    rec.size = st.size;
    rec.mtimeMs = st.mtimeMs;
    changed = true;
  }
  // (nor is one that could not be read remembered once it has gone, or is too old)
  for (const file of unreadable.keys()) if (!live.has(file)) unreadable.delete(file);
  const oldest = Math.floor((now - KEEP_MS) / MIN);
  for (const file of Object.keys(state.files)) {
    if (!live.has(file) && !(await isBetweenForms(state, file, state.files[file], now))) {
      delete state.files[file];
      changed = true;
      continue;
    }
    const rec = state.files[file];
    if (rec.entries.some((e) => e[1] < oldest)) {
      rec.entries = rec.entries.filter((e) => e[1] >= oldest);
      delete rec.index;
      changed = true;
    }
  }
  state.scannedAt = now;
  return { changed, files: live.size, read };
}

// Local midnight at the start of the day an instant falls in.
function startOfDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

// Whose session a Codex thread's replies are, as a function from the thread to
// the session at the top, however many subagents stand between: each rollout
// says at least who launched it, and those on the books are gone up by.
function sessionsOf(state) {
  const above = new Map();
  for (const r of Object.values(state.files)) {
    if (r.provider !== 'codex') continue;
    const next = r.parent || r.root;
    if (next && next !== r.thread) above.set(r.thread, next);
  }
  return (thread) => {
    let top = thread;
    // (never round in a circle, whatever the files say)
    for (let left = above.size; left > 0 && above.has(top); left--) top = above.get(top);
    return top;
  };
}

// The folder a transcript's replies were made in, as { cwd, name }. A
// subagent's transcript is all sidechain and names none of its own, so it takes
// that of the session that started it (<project>/<session>.jsonl). With no
// folder to be had, the name is the one Claude Code filed the transcript under.
// Codex files its rollouts by date, so there the session that started a
// subagent is found by its id (`sessionOf`: sessionsOf), and with no folder there
// is no name either.
function folderOf(state, file, rec, sessionOf) {
  if (rec.provider === 'codex') {
    const top = sessionOf(rec.root);
    const main = rec.cwd ? rec : Object.values(state.files).find((r) => r.provider === 'codex' && r.cwd && r.thread === top);
    return main ? { cwd: main.cwd, name: path.win32.basename(main.cwd) || main.cwd } : { cwd: '', name: 'Unknown' };
  }
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf('projects');
  let cwd = rec.cwd;
  if (!cwd && at >= 0 && parts.length > at + 3) {
    const main = state.files[`${parts.slice(0, at + 3).join(path.sep)}.jsonl`];
    if (main) cwd = main.cwd;
  }
  if (cwd) return { cwd, name: path.win32.basename(cwd) || cwd };
  const filed = at >= 0 && parts.length > at + 2 ? parts[at + 1] : parts[parts.length - 2];
  return { cwd: '', name: filed || '' };
}

const largest = (a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name);

// The models by tokens, and when there are too many to list, the smaller ones
// together as 'Other'.
function topModels(totals) {
  const list = [...totals].map(([name, tokens]) => ({ name, tokens })).filter((m) => m.tokens > 0);
  list.sort(largest);
  if (list.length <= TOP) return list;
  const rest = list.splice(TOP - 1);
  list.push({ name: 'Other', tokens: rest.reduce((sum, m) => sum + m.tokens, 0) });
  return list;
}

// What the tile shows: for each window, the tokens used in it (and what they
// were) and the sessions that used any; today's; the last 14 days one by one;
// and which models and folders used most over the last 7 days. All of that is
// for everything on the books together, and again under `providers` for each
// provider that has a transcript there. (With one provider on the books the two
// are the same figures, and the same objects: they are for reading only.)
function summary(state, now, opts = {}) {
  const files = Object.keys(state.files);
  const providers = {};
  for (const provider of PROVIDERS) {
    const own = files.filter((file) => state.files[file].provider === provider);
    if (own.length) providers[provider] = figuresOf(state, own, now, opts);
  }
  const [only, ...others] = Object.values(providers);
  const whole = only && !others.length ? only : figuresOf(state, files, now, opts);
  return { asOf: now, ready: state.scannedAt > 0, ...whole, providers };
}

// Each reply on the books of these files, once, with the file it is counted
// in: take(file, rec, entry). A reply is written down again in the transcript
// of a session resumed or forked from its own, and is counted where it belongs:
// first where the file is of the session that made it, and among those the
// Codex rollout begun first, which its name says, wherever it is now filed. (A
// fork carries the replies of the thread it is from, and an archived one's path
// comes before that thread's.) Replies later than `until`, in minutes, are
// passed over.
function eachReply(state, files, take, until = Infinity) {
  const codex = (file) => state.files[file].provider === 'codex';
  const begun = (file) => (codex(file) ? path.basename(file) : file);
  const order = [...files].sort((a, b) => (begun(a) < begun(b) ? -1 : begun(a) > begun(b) ? 1 : a < b ? -1 : 1));
  const counted = new Set();
  for (const own of [true, false]) {
    for (const file of order) {
      const rec = state.files[file];
      for (const e of rec.entries) {
        const its = !codex(file) || rec.sessions[e[6]] === (rec.root || rec.thread);
        if (its !== own || e[1] > until || counted.has(e[0])) continue;
        counted.add(e[0]);
        take(file, rec, e);
      }
    }
  }
}

function figuresOf(state, files, now, opts) {
  const windows = WINDOWS.map((w) => ({
    key: w.key,
    from: Math.floor((now - w.ms) / MIN),
    tokens: 0,
    input: 0,
    output: 0,
    cacheWrite: 0,
    cacheRead: 0,
    seen: new Set(),
  }));
  const week = windows.find((w) => w.key === '7d');
  // Each day starts where the one before it ends, however long that was (a day
  // the clocks change is 23 or 25 hours).
  const dayStart = opts.dayStart || startOfDay;
  const starts = [dayStart(now)];
  while (starts.length < DAYS) starts.unshift(dayStart(starts[0] - 1));
  const days = starts.map((at) => ({ at, from: at / MIN, tokens: 0 }));
  // (the week is today and the six days before it, and not 168 hours: the
  // day's work, shown beside these figures, is counted by the day)
  week.from = days[DAYS - 7].from;
  const today = new Set();
  const models = new Map();
  const projects = new Map();
  const sessionOf = sessionsOf(state);
  const filed = new Map(); // file -> the project its replies are of, looked up once there is one to add
  const projectOf = (file, rec) => {
    let project = filed.get(file);
    if (project) return project;
    const folder = folderOf(state, file, rec, sessionOf);
    // the same folder however its letters were written
    const key = folder.cwd ? `cwd:${folder.cwd.toLowerCase()}` : `name:${folder.name.toLowerCase()}`;
    project = projects.get(key);
    if (!project) projects.set(key, (project = { name: folder.name, cwd: folder.cwd, tokens: 0, seen: new Set() }));
    filed.set(file, project);
    return project;
  };
  eachReply(state, files, (file, rec, e) => {
    const tokens = e[2] + e[3] + e[4] + e[5];
    const its = rec.sessions[e[6]];
    const session = (rec.provider === 'codex' ? sessionOf(its) : its) || file;
    for (const w of windows) {
      if (e[1] < w.from) continue;
      w.input += e[2];
      w.output += e[3];
      w.cacheWrite += e[4];
      w.cacheRead += e[5];
      w.seen.add(session);
    }
    let d = DAYS - 1;
    while (d >= 0 && e[1] < days[d].from) d--;
    if (d >= 0) days[d].tokens += tokens;
    if (d === DAYS - 1) today.add(session);
    if (e[1] < week.from) return;
    const name = modelName(rec.models[e[7]]) || 'Unknown';
    models.set(name, (models.get(name) || 0) + tokens);
    const project = projectOf(file, rec);
    project.tokens += tokens;
    project.seen.add(session);
    // (a clock since put back leaves replies dated ahead of it)
  }, Math.floor(now / MIN));
  return {
    windows: windows.map((w) => ({
      key: w.key,
      tokens: w.input + w.output + w.cacheWrite + w.cacheRead,
      input: w.input,
      output: w.output,
      cacheWrite: w.cacheWrite,
      cacheRead: w.cacheRead,
      sessions: w.seen.size,
    })),
    today: { tokens: days[DAYS - 1].tokens, sessions: today.size },
    days: days.map((d) => ({ at: d.at, tokens: d.tokens })),
    models: topModels(models),
    projects: [...projects.values()]
      .sort(largest)
      .slice(0, TOP)
      .map((p) => ({ name: p.name, cwd: p.cwd, tokens: p.tokens, sessions: p.seen.size })),
  };
}

// What each of these sessions has used, over everything on the books: a Map of
// id -> { tokens, replies, firstAt }, without the ids that have nothing there.
// firstAt is the start of the minute of the earliest reply.
function sessionTotals(state, ids) {
  const wanted = new Set(ids);
  const totals = new Map();
  if (!wanted.size) return totals;
  const sessionOf = sessionsOf(state);
  eachReply(state, Object.keys(state.files), (file, rec, e) => {
    const its = rec.sessions[e[6]];
    const id = rec.provider === 'codex' ? sessionOf(its) : its;
    if (!wanted.has(id)) return;
    let t = totals.get(id);
    if (!t) totals.set(id, (t = { tokens: 0, replies: 0, firstAt: e[1] * MIN }));
    t.tokens += e[2] + e[3] + e[4] + e[5];
    t.replies += 1;
    t.firstAt = Math.min(t.firstAt, e[1] * MIN);
  });
  return totals;
}

// Reads the books as they are asked for: one reading at a time, and not within
// `spacing` of the last. What is read may change meanwhile (an agent turned on
// or off in the settings): then it is read again before anything is kept or
// said, and a change is reason enough to read however lately it was.
//   state()    the books
//   roots()    what is to be read just now (see refresh)
//   keep(s)    writes the books down, as serialize has them
//   told(read) there is something to show: `read` is false when the books were
//              looked at too lately to read again (the windows move on anyway)
//   failed(e)  they could not be read, or kept
function reader({ state, roots, keep, told, failed = () => {}, spacing, clock = Date.now }) {
  let under = null; // the reading under way
  let last = null; // when the last one ended, and what it read
  let unkept = false;
  const asked = () => JSON.stringify(roots());

  async function run() {
    let read = null;
    let found = null;
    try {
      do {
        const from = roots();
        read = JSON.stringify(from);
        found = await refresh(state(), { roots: from, now: clock() });
        unkept = unkept || found.changed;
      } while (asked() !== read);
      if (unkept) {
        await keep(serialize(state()));
        unkept = false;
      }
    } catch (err) {
      failed(err);
    }
    last = { at: clock(), read };
    told(true);
    return found;
  }

  // Resolves to what refresh found, or to null when nothing was read. `now`:
  // however lately it was read.
  function look(now) {
    // (one under way sees to what is to be read itself)
    if (under) return now ? under.then(() => look(true)) : under;
    // (a clock put back since must not hold it up: hence either way round)
    if (!now && last && last.read === asked() && Math.abs(clock() - last.at) < spacing) {
      told(false);
      return Promise.resolve(null);
    }
    under = run().finally(() => (under = null));
    return under;
  }

  return { look };
}

function serialize(state) {
  return { version: VERSION, scannedAt: state.scannedAt, files: state.files };
}

// The books as they were saved, with anything that is not what this file
// writes left out (a transcript left out is simply read again). Version 2 was
// the same but for Codex, so everything in it is Claude Code's.
function restore(saved, now) {
  const state = createState();
  if (!saved || typeof saved !== 'object' || (saved.version !== VERSION && saved.version !== 2)) return state;
  const files = saved.files && typeof saved.files === 'object' ? saved.files : {};
  const whole = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  for (const [file, r] of Object.entries(files)) {
    if (!r || typeof r !== 'object' || !whole(r.size) || !whole(r.mtimeMs) || !whole(r.offset)) continue;
    if (!Array.isArray(r.sessions) || !r.sessions.every((s) => typeof s === 'string')) continue;
    if (!Array.isArray(r.models) || !r.models.every((m) => typeof m === 'string')) continue;
    if (typeof r.cwd !== 'string' || !Array.isArray(r.entries)) continue;
    const ok = r.entries.every(
      (e) =>
        Array.isArray(e) &&
        e.length === 8 &&
        typeof e[0] === 'string' &&
        e.slice(1).every(whole) &&
        e[6] < r.sessions.length &&
        e[7] < r.models.length
    );
    if (!ok) continue;
    const provider = saved.version === VERSION && PROVIDERS.includes(r.provider) ? r.provider : 'claude';
    const { size, mtimeMs, offset, sessions, models, cwd, entries } = r;
    // (books written without it are read on as they were: there is nothing to tell by)
    const tail = typeof r.tail === 'string' ? r.tail : '';
    const rec = { provider, size, mtimeMs, offset, tail, sessions, models, cwd, entries };
    if (provider === 'codex') {
      const { thread, root, model, total, records } = r;
      if (![thread, root, model].every((v) => typeof v === 'string') || !whole(total) || typeof records !== 'boolean') continue;
      // (books written before the parent was kept: a subagent's rollout, which has
      // no folder of its own, may name one, and is read again to find out)
      if (typeof r.parent !== 'string' && root === thread && !cwd) continue;
      const parent = typeof r.parent === 'string' ? r.parent : '';
      Object.assign(rec, { thread, root, parent, model, total, records });
    }
    state.files[file] = rec;
  }
  if (whole(saved.scannedAt) && saved.scannedAt <= now) state.scannedAt = saved.scannedAt;
  return state;
}

module.exports = { WINDOWS, KEEP_MS, createState, entryOf, codexEntryOf, refresh, reader, summary, sessionTotals, serialize, restore };
