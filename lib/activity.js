// Recent activity: how many tokens Claude Code has used, and in how many
// sessions, over the last day, week and 30 days. The status pill opens into a
// tile that shows it.
//
// The figures come from Claude Code's own transcripts on this computer
// (<config dir>/projects/**/*.jsonl), where every reply is saved with the
// usage the API reported for it. Nothing is asked of anyone: no token, no
// request. Only those usage counts, the time of the reply and the ids that
// tell one reply and one session from the next are taken from a transcript;
// none of its text is kept, or leaves this file.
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
const NEWLINE = 10;
const VERSION = 1;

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
// that was never sent to the API).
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
  return { key: tag(id), at, session: typeof obj.sessionId === 'string' ? obj.sessionId : '', tokens };
}

// What is kept of a transcript: how far it has been read, the sessions named
// in it, and a line per reply: [key, minute, sent, received, cache written,
// cache read, which session].
function newRecord() {
  return { size: 0, mtimeMs: 0, offset: 0, sessions: [], entries: [] };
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
const USAGE = Buffer.from('"usage"');

function takeLine(rec, line) {
  if (line.length < 2 || !line.includes(USAGE)) return;
  let obj;
  try {
    obj = JSON.parse(line.toString('utf8'));
  } catch {
    return; // a damaged line says nothing
  }
  const e = entryOf(obj);
  if (!e) return;
  let s = rec.sessions.indexOf(e.session);
  if (s < 0) s = rec.sessions.push(e.session) - 1;
  const row = [e.key, Math.floor(e.at / MIN), e.tokens[0], e.tokens[1], e.tokens[2], e.tokens[3], s];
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

function isWhole(line) {
  try {
    JSON.parse(line.toString('utf8'));
    return true;
  } catch {
    return false;
  }
}

async function walk(dir, depth, out) {
  let list;
  try {
    list = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const item of list) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (depth > 0) await walk(full, depth - 1, out);
    } else if (item.isFile() && item.name.endsWith('.jsonl')) {
      out.push(full);
    }
  }
}

// Brings the books up to date with the transcripts under `root`. Resolves to
// { changed, files, read }: whether anything was added or dropped, how many
// transcripts are on the books, and how many bytes were read to get there.
async function refresh(state, { root, now }) {
  const found = [];
  await walk(root, DEPTH, found);
  let changed = false;
  let read = 0;
  const live = new Set();
  for (const file of found) {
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
    if (rec && rec.size === st.size && rec.mtimeMs === st.mtimeMs) continue;
    // a transcript only grows: one that is shorter than it was has been
    // rewritten, and is read again from its start
    if (!rec || st.size < rec.offset) rec = state.files[file] = newRecord();
    const before = rec.offset;
    try {
      if (st.size > rec.offset) await readFile(rec, file, st.size);
    } catch {
      continue; // unreadable just now: as it was, and tried again next time
    }
    read += rec.offset - before;
    rec.size = st.size;
    rec.mtimeMs = st.mtimeMs;
    changed = true;
  }
  const oldest = Math.floor((now - KEEP_MS) / MIN);
  for (const file of Object.keys(state.files)) {
    if (!live.has(file)) {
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

// What the tile shows: for each window, the tokens used in it (and what they
// were) and the sessions that used any.
function summary(state, now) {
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
  const counted = new Set();
  for (const file of Object.keys(state.files).sort()) {
    const rec = state.files[file];
    for (const e of rec.entries) {
      if (counted.has(e[0])) continue;
      counted.add(e[0]);
      for (const w of windows) {
        if (e[1] < w.from) continue;
        w.input += e[2];
        w.output += e[3];
        w.cacheWrite += e[4];
        w.cacheRead += e[5];
        w.seen.add(rec.sessions[e[6]] || file);
      }
    }
  }
  return {
    asOf: now,
    ready: state.scannedAt > 0,
    windows: windows.map((w) => ({
      key: w.key,
      tokens: w.input + w.output + w.cacheWrite + w.cacheRead,
      input: w.input,
      output: w.output,
      cacheWrite: w.cacheWrite,
      cacheRead: w.cacheRead,
      sessions: w.seen.size,
    })),
  };
}

function serialize(state) {
  return { version: VERSION, scannedAt: state.scannedAt, files: state.files };
}

// The books as they were saved, with anything that is not what this file
// writes left out (a transcript left out is simply read again).
function restore(saved, now) {
  const state = createState();
  if (!saved || typeof saved !== 'object' || saved.version !== VERSION) return state;
  const files = saved.files && typeof saved.files === 'object' ? saved.files : {};
  const whole = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  for (const [file, r] of Object.entries(files)) {
    if (!r || typeof r !== 'object' || !whole(r.size) || !whole(r.mtimeMs) || !whole(r.offset)) continue;
    if (!Array.isArray(r.sessions) || !r.sessions.every((s) => typeof s === 'string')) continue;
    if (!Array.isArray(r.entries)) continue;
    const ok = r.entries.every(
      (e) =>
        Array.isArray(e) &&
        e.length === 7 &&
        typeof e[0] === 'string' &&
        e.slice(1).every(whole) &&
        e[6] < r.sessions.length
    );
    if (!ok) continue;
    state.files[file] = { size: r.size, mtimeMs: r.mtimeMs, offset: r.offset, sessions: r.sessions, entries: r.entries };
  }
  if (whole(saved.scannedAt) && saved.scannedAt <= now) state.scannedAt = saved.scannedAt;
  return state;
}

module.exports = { WINDOWS, KEEP_MS, createState, entryOf, refresh, summary, serialize, restore };
