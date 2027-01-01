// How full a session's context is, and which model it is using.
//
// Two sources. In a terminal, Claude Code's status line says both outright
// after every reply. A session in the Claude app has no status line, but every
// session has a transcript, and the last reply in it records what was sent for
// it: that is the context, as of then. How much there is room for comes with
// the session's hook events.
//
// Nothing here opens a file: main.js does, and only the end of it is read.

const TAIL_BYTES = 256 * 1024;
const TAIL_MAX_BYTES = 4 * 1024 * 1024;

const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

// "claude-opus-5-6" -> "Opus 5.6", "claude-3-5-sonnet-20241022" -> "Sonnet 3.5",
// "gpt-5.1-codex-max" -> "GPT-5.1 Codex Max", and anything else as it is
function modelName(id) {
  if (typeof id !== 'string' || !id.trim()) return null;
  const title = (s) => s[0].toUpperCase() + s.slice(1);
  let m = /claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/i.exec(id);
  if (m) return `${title(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  m = /claude-(\d)(?:-(\d))?-([a-z]+)/i.exec(id);
  if (m) return `${title(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ''}`;
  // OpenAI's: the number belongs to the name, and "latest" or a date says
  // which copy of the model it is, not which model
  m = /^(gpt-\d[^-]*|codex(?=-))((?:-[^-]+)*)$/i.exec(id.trim().replace(/-(?:latest|\d{4}-\d\d-\d\d|\d{8})$/i, ''));
  if (m) {
    const first = /^gpt/i.test(m[1]) ? `GPT${m[1].slice(3)}` : title(m[1]);
    return [first, ...m[2].split('-').filter(Boolean).map(title)].join(' ').slice(0, 32);
  }
  return id.trim().slice(0, 32);
}

// The end of a transcript (its first line may be cut). Returns { tokens,
// model } from the last reply, { tokens: null } when the conversation has been
// compacted since, or null when there is no telling.
function fromTranscript(tail) {
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const compacted = line.includes('"compact_boundary"');
    if (!compacted && !line.includes('"usage"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!o || o.isSidechain) continue;
    if (o.type === 'system' && o.subtype === 'compact_boundary') return { tokens: null, model: null };
    const u = o.type === 'assistant' && o.message && o.message.usage;
    if (!u) continue;
    const tokens = count(u.input_tokens) + count(u.cache_creation_input_tokens) + count(u.cache_read_input_tokens);
    if (!tokens) continue; // an error put in a reply's place
    return { tokens, model: modelName(o.message.model) };
  }
  return null;
}

// The last reply of a transcript, from the file as main.js has opened it: {
// size, mtimeMs, found }, `found` being what fromTranscript says of its end.
// `last` is what this gave for the same file before. A session is heard from
// far oftener than its transcript grows (its subagents write their own), and
// one that is as it was then is not read again.
async function lastReply(f, last) {
  const { size, mtimeMs } = await f.stat();
  if (last && last.size === size && last.mtimeMs === mtimeMs) return last;
  // one enormous tool result may be all that the first look takes in
  for (let want = TAIL_BYTES; ; want *= 4) {
    const take = Math.min(size, want);
    const buf = Buffer.alloc(take);
    const { bytesRead } = await f.read(buf, 0, take, size - take);
    const found = fromTranscript(buf.toString('utf8', 0, bytesRead));
    if (found || take === size || want >= TAIL_MAX_BYTES) return { size, mtimeMs, found };
  }
}

// The status line's stdin. Its percentage is of what Claude Code will use
// before it compacts, which is the one that matters.
function fromStatusLine(payload) {
  const w = payload && typeof payload === 'object' ? payload.context_window : null;
  if (!w || typeof w !== 'object') return null;
  const percent = typeof w.used_percentage === 'number' && Number.isFinite(w.used_percentage) ? Math.round(w.used_percentage) : null;
  const m = payload.model && typeof payload.model === 'object' ? payload.model : {};
  const model = (typeof m.display_name === 'string' && m.display_name.trim()) || modelName(m.id);
  if (percent === null && !model) return null;
  return { percent: percent === null ? null : Math.min(100, Math.max(0, percent)), model: model ? String(model).slice(0, 32) : null };
}

// What a hook event of the main conversation says: the room there is, and the
// model. Null when it says neither.
function fromHook(payload) {
  if (!payload || payload.agent_id) return null;
  const w = payload.context_window;
  const size = w && typeof w === 'object' ? count(w.context_window_size) : 0;
  const model = modelName(payload.model);
  return size || model ? { size: size || null, model } : null;
}

// A session's context with what its status line has just said. The figure
// there is the one to go by, over anything read from the transcript (`exact`),
// for as long as the status line gives one. `had` itself when nothing of it has
// changed: Claude Code runs its status line far more often than that.
function withStatusLine(had, said) {
  const c = Object.assign({ model: null, percent: null, tokens: null, size: null }, had);
  if (said.model) c.model = said.model;
  Object.assign(c, said.percent === null ? { exact: false } : { percent: said.percent, tokens: null, exact: true });
  return had && Object.keys(c).every((k) => c[k] === had[k]) ? had : c;
}

// The same once nothing will say the figure again: the transcript's are read
// from here on.
function unpinned(c) {
  return c && c.exact ? Object.assign({}, c, { exact: false }) : c;
}

function percentOf(tokens, size) {
  return tokens && size ? Math.min(100, Math.round((tokens / size) * 100)) : null;
}

module.exports = { modelName, fromTranscript, lastReply, fromStatusLine, fromHook, withStatusLine, unpinned, percentOf };
