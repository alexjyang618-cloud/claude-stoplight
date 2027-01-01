// What a line of a Codex session's rollout file says, in the few words the
// widget needs.
//
// Codex writes each session (a "thread") to a file of its own,
// ~/.codex/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl, a JSON
// object to a line: { timestamp, ordinal, type, payload }. Hooks say when a
// turn begins and ends, but not that it failed, nor how full the context is, nor
// what was asked while the widget was not running. The file says all of it.
//
// parse() takes one line and gives one record, or null for a line with nothing
// in it for the widget. It keeps no state, so what can only be told from two
// lines together is left to the caller:
//
//   A message is written down twice in a newer ("paginated") file: once as the
//   model was sent it (`from: 'message'`) and once as it is shown to the user
//   (`from: 'item'`). An older file has only the first. Which of the two came
//   first varies, so a file with any 'item' in it is best read by those alone.
//
//   A web search by the provider's own tool is a call without an id, written
//   when it is already over: no result follows it.
//
// The format is Codex's own and not a promise to anyone, so anything missing or
// of another kind than expected is null here and never an error.
//
// Nothing here reads a file: the caller does.
const path = require('path');

const TEXT_MAX = 2000; // longest prompt or reply kept
const SUBJECT_MAX = 200; // longest one-line description of a call
const FULL_MAX = 4000; // and the longest there is to read of it
const HEAD = 2000; // how much of a line is looked at before it is parsed
const LONG = 256 * 1024; // a line too long to be parsed for an id alone

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const object = (v) => (isObject(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const nonBlank = (v) => (typeof v === 'string' && v.trim() ? v : null);
const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const base = (p) => path.win32.basename(String(p)) || String(p); // (takes / as well as \)

// One line, or null when there is nothing in it. Only the beginning is looked
// at, since a command can carry a whole file.
function clip(s) {
  if (typeof s !== 'string') return null;
  return cut(s.slice(0, SUBJECT_MAX * 20).replace(/\s+/g, ' ').trim(), SUBJECT_MAX) || null;
}

const inFull = (s) => (nonBlank(s) ? cut(s.trim(), FULL_MAX) : null);

function time(iso) {
  const at = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? at : null;
}

// Codex gives the times of a turn in whole seconds.
const seconds = (v, otherwise) => (count(v) ? v * 1000 : otherwise);

function host(url) {
  try {
    return new URL(url).host || null;
  } catch {
    return null; // (a page is also opened by its place in the results: "turn0search1")
  }
}

// ------------------------------------------------------------------ sessions

const SUB_KINDS = {
  thread_spawn: 'spawn',
  subagent: 'spawn',
  review: 'review',
  compact: 'compact',
  memory_consolidation: 'memory',
  guardian: 'guardian',
  guardian_review: 'guardian',
};

const kindOfSub = (name) => (Object.hasOwn(SUB_KINDS, name) ? SUB_KINDS[name] : null);

// `source` is a word ("cli"), or an object with one key: { subagent: "review" },
// { subagent: { thread_spawn: {...} } }, { subagent: { other: "guardian" } },
// { internal: "guardian" }, or { custom: "name" } for an app of someone else's,
// which is a user's own session like any other.
//
// A program that drives Codex for its own agents (T3 Code does) starts each of
// their threads marked as a subagent's, with nothing above it: `thread_source`
// says "subagent", `source` is the program's own word, and no parent is named.
// To Codex that is a thread like any other, and so it is here: a session of its
// own. (One the model spawned names its parent, and Codex's own helpers say
// which they are in `source`.)
function metaOf(at, p) {
  const id = nonBlank(p.id);
  if (!id) return null;
  const session = nonBlank(p.session_id) || id;
  const custom = nonBlank(object(p.source).custom);
  const source = isObject(p.source) ? custom || 'subagent' : nonBlank(p.source);
  const agent = isObject(p.source) && !custom ? p.source.subagent || p.source.internal : null;
  const from = nonBlank(p.thread_source);
  const parent = nonBlank(p.parent_thread_id);
  let sub = null;
  const nobodys = !agent && !parent && session === id && kindOfSub(from) === 'spawn';
  if (!nobodys && (agent || (from && from !== 'user') || parent || session !== id)) {
    const spawn = object(object(agent).thread_spawn);
    const word = typeof agent === 'string' ? agent : nonBlank(object(agent).other) || Object.keys(object(agent))[0];
    sub = {
      parent: nonBlank(spawn.parent_thread_id) || parent || (session !== id ? session : null),
      kind: kindOfSub(word) || kindOfSub(from) || 'other',
      role: nonBlank(spawn.agent_role) || nonBlank(spawn.agent_type) || nonBlank(p.agent_role) || nonBlank(p.agent_type),
      name: nonBlank(spawn.agent_nickname) || nonBlank(p.agent_nickname),
    };
  }
  return { kind: 'meta', at, id, session, cwd: nonBlank(p.cwd), originator: nonBlank(p.originator), source, sub, version: nonBlank(p.cli_version) };
}

function turnOf(at, p) {
  // a policy set in detail is an object, with its name for a key
  const policy = isObject(p.approval_policy) ? Object.keys(p.approval_policy)[0] : p.approval_policy;
  return {
    kind: 'turn',
    at,
    turn: nonBlank(p.turn_id),
    model: nonBlank(p.model),
    cwd: nonBlank(p.cwd),
    reviewer: nonBlank(p.approvals_reviewer),
    policy: nonBlank(policy),
    effort: nonBlank(p.effort),
  };
}

// ------------------------------------------------------------------ messages

// The desktop app puts what was attached above what was typed, and this between.
const REQUEST = '## My request for Codex:';
const REPLY = /^\s*<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>\s*$/;

// What the user typed, out of what was sent for it. An answer to a question
// asked in passing comes as [{ question, answer }] in a tag of its own.
function typed(text) {
  const reply = REPLY.exec(text);
  if (reply) {
    try {
      const answers = list(JSON.parse(reply[1])).map((a) => nonBlank(object(a).answer)).filter(Boolean);
      if (answers.length) return answers.join('\n');
    } catch {}
  }
  const i = text.indexOf(REQUEST);
  return i < 0 ? text : text.slice(i + REQUEST.length);
}

// Codex sends its own notes to the model in the user's name. A recent file says
// what each part of a message is (content_item_kinds: "user.text",
// "environments.environment_context"). For the rest this goes by how Codex
// itself tells them: a part that is wholly inside one tag, <environment_context>
// to </environment_context>. Those tags all have an underscore in their name,
// but for the two named here, and those of HTML never do, so a piece of a page
// someone pasted is still theirs. The instructions of a project (AGENTS.md)
// have a heading for a beginning, and the tags around a picture stand alone.
const TAGGED = /^<([a-z]+_[a-z0-9_]+|skill|INSTRUCTIONS)\b[^>]*>[\s\S]*<\/\1>$/;
const PICTURE = /^<\/?image\b[^>]*>$/;
function injected(text) {
  const s = text.trim();
  if (REPLY.test(s)) return false;
  return s.startsWith('# AGENTS.md instructions') || PICTURE.test(s) || TAGGED.test(s);
}

const textOf = (parts) => parts.map((c) => object(c).text).filter((t) => typeof t === 'string');

function promptOf(at, texts, from) {
  return { kind: 'prompt', at, text: cut(typed(texts.join('\n')).trim(), TEXT_MAX), from };
}

function messageOf(at, p) {
  const content = list(p.content);
  if (p.role === 'assistant') return saidOf(at, p, 'message');
  if (p.role !== 'user') return null;
  const kinds = list(object(p.internal_chat_message_metadata_passthrough).content_item_kinds);
  const known = kinds.length === content.length;
  const own = content.filter((c, i) => {
    const text = object(c).text;
    if (typeof text !== 'string' || injected(text)) return false;
    return !known || typeof kinds[i] !== 'string' || !kinds[i] || kinds[i] === 'unknown' || kinds[i].startsWith('user.');
  });
  return own.length ? promptOf(at, textOf(own), 'message') : null;
}

function saidOf(at, p, from) {
  const text = cut(textOf(list(p.content)).join('\n').trim(), TEXT_MAX);
  if (!text) return null;
  // a question asked in passing is marked final_answer too, with the turn still
  // going on
  return { kind: 'said', at, text, final: p.phase !== 'commentary' && p.delivery !== 'async', from };
}

function itemOf(at, p) {
  const item = object(p.item);
  if (item.type === 'UserMessage') return promptOf(at, textOf(list(item.content)), 'item');
  if (item.type === 'AgentMessage') return saidOf(at, item, 'item');
  return null;
}

// ------------------------------------------------- the JavaScript of code mode
//
// Most of what a recent model does comes as a little program that calls its
// tools: text(await tools.exec_command({cmd:"npm test"})). It is not run or
// fully understood here, only walked through, so that what is in a string or a
// comment is not taken for a call, and the values written out in a call can be
// read.

const CALL = /tools\s*(?:\??\.\s*([A-Za-z_$][\w$]*)|(?:\?\.\s*)?\[\s*["']([\w$]+)["']\s*\])\s*(?:\?\.\s*)?\(/y;
const WORD = /[\w$]+/y;
const REGEX = /\/(?![*/])(?:[^\\/[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
const PRIMITIVE = /-?\d[\d._]*|true\b|false\b|null\b/y;
const BEFORE_REGEX = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '>', 'return', 'await']);
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };

function matchAt(re, s, i) {
  re.lastIndex = i;
  return re.exec(s);
}

// The string that begins at i, a template without anything filled in included:
// { value, end }. Null when it is not one, or does not end.
function readString(s, i) {
  const quote = s[i];
  if (quote !== '"' && quote !== "'" && quote !== '`') return null;
  const parts = [];
  let from = i + 1;
  for (let j = from; j < s.length; j++) {
    const c = s[j];
    if (c === quote) {
      parts.push(s.slice(from, j));
      return { value: parts.join(''), end: j + 1 };
    }
    if (quote === '`' && c === '$' && s[j + 1] === '{') return null;
    if (c !== '\\') continue;
    parts.push(s.slice(from, j));
    const code = matchAt(/u\{([0-9a-f]{1,6})\}|u([0-9a-f]{4})|x([0-9a-f]{2})/iy, s, j + 1);
    const point = code ? parseInt(code[1] || code[2] || code[3], 16) : -1;
    if (code && point <= 0x10ffff) {
      parts.push(code[2] ? String.fromCharCode(point) : String.fromCodePoint(point));
      j += code[0].length;
    } else {
      const e = s[++j];
      if (e === '\r' && s[j + 1] === '\n') j++;
      else if (e !== '\n' && e !== undefined) parts.push(Object.hasOwn(ESCAPES, e) ? ESCAPES[e] : e);
    }
    from = j + 1;
  }
  return null;
}

// Goes through a template to its end; what is filled in may call a tool.
function walkTemplate(s, i, calls) {
  let j = i + 1;
  while (j < s.length) {
    if (s[j] === '`') return j + 1;
    if (s[j] === '\\') j += 2;
    else if (s[j] === '$' && s[j + 1] === '{') j = walk(s, j + 2, calls, '}') + 1;
    else j++;
  }
  return j;
}

// Goes through code from i, adding the calls of tools to `calls`, and returns
// where it stopped: at the first of the characters in `stops` that is not
// inside brackets opened since, or at the end.
function walk(s, i, calls, stops) {
  let depth = 0;
  let before = '';
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const str = readString(s, i);
      i = str ? str.end : i + 1;
      before = c;
    } else if (c === '`') {
      i = walkTemplate(s, i, calls);
      before = c;
    } else if (c === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) {
      const line = s[i + 1] === '/';
      const end = s.indexOf(line ? '\n' : '*/', i + 2);
      i = end < 0 ? s.length : end + (line ? 1 : 2);
    } else if (c === '/' && BEFORE_REGEX.has(before) && matchAt(REGEX, s, i)) {
      i = REGEX.lastIndex;
      before = c;
    } else if (/[\w$]/.test(c)) {
      // (not the `tools` of something else, but `...tools.x()` is)
      const own = before !== '.' || s.slice(i - 3, i) === '...';
      const call = calls && c === 't' && own ? matchAt(CALL, s, i) : null;
      if (call) {
        i = CALL.lastIndex;
        calls.push({ name: call[1] || call[2], args: i });
        depth++;
        before = '(';
      } else {
        before = matchAt(WORD, s, i)[0];
        i = WORD.lastIndex;
      }
    } else {
      if (stops && depth <= 0 && stops.includes(c)) return i;
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      if (!/\s/.test(c)) before = c;
      i++;
    }
  }
  return i;
}

function skipSpace(s, i) {
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '/' || (s[i + 1] !== '/' && s[i + 1] !== '*')) return i;
    const line = s[i + 1] === '/';
    const end = s.indexOf(line ? '\n' : '*/', i + 2);
    i = end < 0 ? s.length : end + (line ? 1 : 2);
  }
}

// The value written out at i, as JSON.parse would give it, with undefined for
// whatever has to be worked out by running the program: { value, end }, where
// `end` is at the comma or bracket after it.
function readValue(s, i, depth = 0) {
  i = skipSpace(s, i);
  let value;
  let end = i;
  const str = readString(s, i);
  if (str) ({ value, end } = str);
  else if (depth < 20 && s[i] === '[') {
    value = [];
    end = skipSpace(s, i + 1);
    while (end < s.length && s[end] !== ']') {
      const item = readValue(s, end, depth + 1);
      value.push(item.value);
      end = s[item.end] === ',' ? skipSpace(s, item.end + 1) : item.end;
      if (s[item.end] !== ',' && s[item.end] !== ']') return { value: undefined, end: s.length };
    }
    end++;
  } else if (depth < 20 && s[i] === '{') {
    value = {};
    end = skipSpace(s, i + 1);
    while (end < s.length && s[end] !== '}') {
      const quoted = readString(s, end);
      const word = quoted ? null : matchAt(WORD, s, end);
      const key = quoted ? quoted.value : word ? word[0] : null;
      const colon = skipSpace(s, quoted ? quoted.end : word ? WORD.lastIndex : end);
      let next;
      if (key !== null && s[colon] === ':') {
        const item = readValue(s, colon + 1, depth + 1);
        if (key !== '__proto__') value[key] = item.value;
        next = item.end;
      } else next = walk(s, end, null, ',}'); // { cmd }, { ...rest }, { [key]: 1 }
      if (s[next] !== ',' && s[next] !== '}') return { value: undefined, end: s.length };
      end = s[next] === ',' ? skipSpace(s, next + 1) : next;
    }
    end++;
  } else {
    const plain = matchAt(PRIMITIVE, s, i);
    if (plain) {
      value = plain[0] === 'null' ? null : plain[0] === 'true' ? true : plain[0] === 'false' ? false : Number(plain[0].replace(/_/g, ''));
      end = PRIMITIVE.lastIndex;
    }
  }
  // "a" + b, or [..].join(' '): not what it says after all
  const after = skipSpace(s, end);
  if (after > i && (after >= s.length || ',)]}'.includes(s[after]))) return { value, end: after };
  return { value: undefined, end: walk(s, end, null, ',)]}') };
}

// ---------------------------------------------------------------- tool calls

const PATCHED = /^\*\*\* (?:Update|Add|Delete) File: (.+?)\s*$/gm;

function edit(patch) {
  const files = typeof patch === 'string' ? [...new Set([...patch.matchAll(PATCHED)].map((m) => m[1]))] : [];
  const more = files.length > 1 ? ` +${files.length - 1} more` : '';
  return { tool: 'Edit', subject: files.length ? clip(base(files[0]) + more) : null, full: inFull(patch) };
}

// A command may come as the arguments of a process: a shell, its flags, and the
// script, which is the part worth reading.
const SHELLS = /^(?:bash|sh|zsh|dash|fish|pwsh|powershell|cmd)(?:\.exe)?$/i;
const SCRIPT_FLAG = /^(?:-[a-z]*c|-command|\/[ck])$/i;
function commandOf(v) {
  if (typeof v === 'string') return v;
  const argv = list(v).filter((a) => typeof a === 'string');
  if (!argv.length) return null;
  const flag = SHELLS.test(base(argv[0])) ? argv.findIndex((a, i) => i > 0 && SCRIPT_FLAG.test(a)) : -1;
  return (flag > 0 && argv.slice(flag + 1).join(' ')) || argv.join(' ');
}

// The first of these the arguments have says what a call of a server's tool is
// about (as in sessions.js). A title is what the model itself calls a piece of
// code it is about to run, so it goes before the code.
const DETAIL_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'title', 'code'];
const FILE_KEYS = new Set(['file_path', 'path']);

function detail(args) {
  const key = DETAIL_KEYS.find((k) => nonBlank(args[k]));
  if (!key) return null;
  return clip(FILE_KEYS.has(key) ? base(args[key]) : key === 'url' ? host(args.url) || args.url : args[key]);
}

function webSubject(args) {
  for (const key of ['search_query', 'image_query']) {
    const q = list(args[key]).map((s) => nonBlank(object(s).q)).find(Boolean);
    if (q) return clip(q);
  }
  for (const key of ['open', 'find', 'click', 'screenshot']) {
    const site = list(args[key]).map((s) => nonBlank(object(s).ref_id)).filter(Boolean).map(host).find(Boolean);
    if (site) return clip(site);
  }
  return null;
}

// Its questions are { question, header, options: [{ label }] } when the turn
// waits for the answer, and { title, options: [string] } when it does not.
function questions(args) {
  const all = list(args.questions).map((q) => {
    const { question, title, header, options } = object(q);
    return { text: nonBlank(question) || nonBlank(title) || nonBlank(header), options: list(options).map((o) => nonBlank(o) || nonBlank(object(o).label)).filter(Boolean) };
  });
  const asked = all.filter((q) => q.text);
  return {
    question: asked.length ? cut(asked[0].text.trim(), TEXT_MAX) : null,
    full: inFull(asked.map((q) => [q.text, ...q.options.map((o) => `- ${o}`)].join('\n')).join('\n\n')),
  };
}

// What to call a tool, and what a call of it is about. `args` are its
// arguments; `input` is what it was given when that is not JSON.
function describe(name, args, input) {
  const a = object(args);
  const whole = () => inFull(input) || (Object.keys(a).length ? inFull(JSON.stringify(a, null, 2)) : null);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return { tool: `${mcp[1]}: ${mcp[2]}`, subject: detail(a), full: whole() };
  // "web__run", "functions.exec_command": the name comes after what it belongs to
  const own = name.split(/__|\./).filter(Boolean).pop() || name;
  switch (own) {
    case 'shell':
    case 'shell_command':
    case 'local_shell':
    case 'exec':
    case 'exec_command': {
      const command = commandOf(a.cmd || a.command);
      return { tool: 'Shell', subject: clip(command), full: inFull(command) || whole() };
    }
    case 'write_stdin':
      return { tool: 'Shell', subject: 'input to a running command', full: whole(), process: number(a.session_id) };
    case 'apply_patch':
      return edit([args, a.input, a.patch, input].find(nonBlank));
    case 'view_image':
      return { tool: 'View', subject: nonBlank(a.path) ? clip(base(a.path)) : null, full: whole() };
    case 'wait':
      return { tool: 'Wait', subject: null, full: whole(), cell: nonBlank(a.cell_id) };
    case 'update_plan':
    case 'update_goal':
    case 'create_goal':
      return { tool: 'Plan', subject: null, full: whole() };
    case 'spawn_agent':
      return { tool: 'Agent', subject: clip([a.description, a.prompt, a.message, a.task_name].find(nonBlank)), full: whole() };
    case 'request_user_input':
    case 'request_user_input_async': {
      const q = questions(a);
      return { tool: 'Question', subject: clip(q.question), full: q.full, question: q.question, waits: own === 'request_user_input' };
    }
    case 'imagegen':
      return { tool: 'Image', subject: clip(a.prompt), full: whole() };
    case 'run':
      if (name.startsWith('web')) return { tool: 'Web', subject: webSubject(a), full: whole() };
      break;
    default:
  }
  return { tool: cut(own, 64), subject: null, full: whole() };
}

// A patch put in a variable first is still written out somewhere.
function patchIn(code) {
  const i = code.indexOf('*** Begin Patch');
  const str = i > 0 ? readString(code, i - 1) : null;
  return str ? str.value : null;
}

function program(code) {
  const calls = [];
  walk(code, 0, calls);
  const full = inFull(code);
  if (!calls.length) return { tool: 'Code', subject: null, full };
  const [{ name, args }] = calls;
  let given = readValue(code, args).value;
  if (name === 'apply_patch' && !nonBlank(given)) given = patchIn(code);
  const one = describe(name, given);
  if (calls.length > 1) return Object.assign(one, { subject: `${calls.length} calls`, full });
  return Object.assign(one, { full: (one.tool === 'Edit' && one.full) || full });
}

function search(action) {
  const a = object(action);
  const queries = [a.query, ...list(a.queries)].filter(nonBlank);
  const url = nonBlank(a.url);
  return { tool: 'Web', subject: clip(queries[0]) || (url ? clip(host(url) || url) : null), full: inFull(queries.length ? queries.join('\n') : url) };
}

function argumentsOf(p) {
  let args = p.arguments;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return {};
    }
  }
  // what one agent tells another may be encrypted: nothing to show
  const hidden = list(p.encrypted_function_args);
  return isObject(args) && hidden.length ? Object.fromEntries(Object.entries(args).filter(([k]) => !hidden.includes(k))) : args;
}

function nameOf(p) {
  const name = nonBlank(p.name) || 'tool';
  const space = nonBlank(p.namespace);
  if (!space || space === 'functions') return name;
  return space.endsWith('__') ? space + name : `${space}__${name}`;
}

function callOf(at, p) {
  let d;
  if (p.type === 'web_search_call') d = search(p.action);
  else if (p.type === 'local_shell_call') d = describe('local_shell', p.action);
  else if (p.type === 'tool_search_call') d = Object.assign(describe('tool_search', argumentsOf(p)), { subject: clip(object(argumentsOf(p)).query) });
  else if (p.type === 'function_call') d = describe(nameOf(p), argumentsOf(p));
  else {
    const input = typeof p.input === 'string' ? p.input : '';
    d = nameOf(p) === 'exec' ? program(input) : describe(nameOf(p), null, input);
  }
  // `waits`: the turn stops until the user has answered
  const r = { kind: 'call', at, call: nonBlank(p.call_id), tool: d.tool, subject: d.subject, full: d.full, question: d.question || null, waits: Boolean(d.waits) };
  if (d.cell) r.cell = d.cell; // the running program it waits for
  if (d.process) r.process = String(d.process); // the running command it is for
  return r;
}

// ----------------------------------------------------- tokens and turns' ends

// What is always in the context, which Codex leaves out of the percentage.
const BASE = 12000;

function percentOf(tokens, window) {
  if (!window) return null;
  if (window <= BASE) return 100;
  const left = ((window - BASE - Math.max(0, tokens - BASE)) / (window - BASE)) * 100;
  return 100 - Math.round(Math.min(100, Math.max(0, left)));
}

function tokensOf(at, p) {
  const info = object(p.info);
  const tokens = number(object(info.last_token_usage).total_tokens);
  const window = count(info.model_context_window) || null;
  const context = tokens === null ? null : { tokens, window, percent: percentOf(tokens, window) };
  return { kind: 'tokens', at, context, limits: isObject(p.rate_limits) ? p.rate_limits : null };
}

function usageOf(at, p, timestamp) {
  const u = object(p.usage);
  const cached = count(u.cached_input_tokens);
  const cacheWrite = count(u.cache_write_input_tokens);
  const thread = nonBlank(p.thread_id);
  return {
    kind: 'usage',
    at,
    key: nonBlank(p.response_id) || `${thread || ''}:${nonBlank(p.turn_id) || ''}:${timestamp || ''}`,
    session: nonBlank(p.session_id) || thread,
    thread,
    model: nonBlank(p.model) || '',
    input: Math.max(0, count(u.input_tokens) - cached - cacheWrite),
    cached,
    cacheWrite,
    output: count(u.output_tokens),
  };
}

// Why a turn failed (codex_error_info), in a few words.
const FAILURES = {
  usage_limit_exceeded: 'usage limit',
  api_key_spend_limit_exceeded: 'spending limit',
  project_spend_limit_exceeded: 'spending limit',
  organization_spend_limit_exceeded: 'spending limit',
  gateway_spend_limit_exceeded: 'spending limit',
  rate_limit_exceeded: 'rate limit',
  server_overloaded: 'API overloaded',
  unauthorized: 'sign-in failed',
  context_window_exceeded: 'context full',
  model_not_found: 'model not available',
  sandbox_error: 'sandbox error',
  internal_server_error: 'API error',
  http_connection_failed: 'API error',
  response_stream_connection_failed: 'API error',
  response_stream_disconnected: 'API error',
  response_too_many_failed_attempts: 'API error',
  bad_request: 'request rejected',
  invalid_prompt: 'request rejected',
};

// The reason is a word, or an object with the word for its key and the HTTP
// status inside.
function failure(error) {
  if (error === null || error === undefined) return null;
  const info = object(error).codex_error_info;
  const word = isObject(info) ? Object.keys(info)[0] : info;
  if (isObject(info) && object(info[word]).http_status_code === 429) return 'rate limit';
  return Object.hasOwn(FAILURES, word) ? FAILURES[word] : 'error';
}

function endOf(at, p) {
  const said = nonBlank(p.last_agent_message);
  return {
    kind: 'end',
    at: seconds(p.completed_at, at),
    turn: nonBlank(p.turn_id),
    said: said ? cut(said.trim(), TEXT_MAX) : null,
    error: failure(p.error),
    ms: number(p.duration_ms),
  };
}

const startOf = (at, p) => ({ kind: 'start', at: seconds(p.started_at, at), turn: nonBlank(p.turn_id), window: count(p.model_context_window) || null });

// --------------------------------------------------------------------- lines

const compactOf = (at) => ({ kind: 'compact', at });

const TOP = { session_meta: metaOf, turn_context: turnOf, token_usage_record: usageOf, compacted: compactOf };
const EVENTS = {
  task_started: startOf,
  turn_started: startOf,
  task_complete: endOf,
  turn_complete: endOf,
  turn_aborted: (at, p) => ({ kind: 'abort', at, turn: nonBlank(p.turn_id), reason: nonBlank(p.reason) }),
  token_count: tokensOf,
  item_completed: itemOf,
};
const ITEMS = {
  message: messageOf,
  function_call: callOf,
  custom_tool_call: callOf,
  local_shell_call: callOf,
  web_search_call: callOf,
  tool_search_call: callOf,
  compaction: compactOf,
  compaction_summary: compactOf,
  context_compaction: compactOf,
};

function readerFor(type, inner) {
  const [table, key] = type === 'event_msg' ? [EVENTS, inner] : type === 'response_item' ? [ITEMS, inner] : [TOP, type];
  return Object.hasOwn(table, key) ? table[key] : null;
}

// Codex writes the keys of a line in this order, so its beginning says what it
// is. Most of a file, and nearly all of its size, is output, reasoning and
// instructions that need not be parsed to be passed over.
const START = /^\{"timestamp":"([^"]*)"(?:,"ordinal":\d+)?,"type":"(\w+)","payload":\{(?:"type":"(\w+)")?/;
const OUTPUT = /_output$/;
// A call's output can come while what it started is still going on: a program
// in code mode that has run longer than it was given (which it also does while
// the command in it waits to be allowed), or a command left running. The
// output then begins by saying so, and says how to wait for the rest: for a
// program, by the "cell" it runs in, which is how a later wait is told to be
// for it; for a command, by a number, under which its end is written down too.
// (A program is given that number by the tool it called, and may print it with
// the rest of what it was given.)
const CELL = /(?<!\\)"Script running with cell ID ([\w:.-]+)/;
const COMMAND = /(?<!\\)"(?:Chunk ID: [^"\\]*\\n)?(?:Wall time: [^"\\]*\\n)?Process (running with session ID|exited with code) (-?\d+)/;
const PRINTED = /\{(?:\s|\\n)*\\"chunk_id\\":\s*\\"[^"\\]*\\",(?:\s|\\n)*\\"wall_time_seconds\\":\s*[\d.]+,(?:\s|\\n)*\\"session_id\\":\s*(\d+)/g;

// `running`: what was called is still going on. `cell`: the program it is;
// `left`: the commands left running; `exited`: the command it was for has ended.
// (Each only where it is said.)
function resultOf(at, call, head) {
  const cell = CELL.exec(head);
  const command = COMMAND.exec(head);
  const direct = Boolean(command) && command[1].startsWith('running');
  const r = { kind: 'result', at, call, running: Boolean(cell) || direct };
  const left = direct ? [command[2]] : [...head.matchAll(PRINTED)].map((m) => m[1]);
  if (cell) r.cell = cell[1];
  if (left.length) r.left = left;
  if (command && !direct) r.exited = true;
  return r;
}

// A command that has ended is written down whole, with all it said, long after
// the call that began it if it was left running. The number is all that is wanted.
const RAN = /"item":\{"type":"CommandExecution","id":"[^"\\]*","process_id":(?:"([^"\\]+)"|null)/;

function skippable(type, inner, head) {
  if (type !== 'event_msg' && type !== 'response_item') return !readerFor(type);
  if (!inner) return false; // (its type is further on)
  if (!readerFor(type, inner)) return true;
  if (inner === 'item_completed') {
    const item = /"item":\{"type":"(\w+)"/.exec(head);
    return Boolean(item) && item[1] !== 'UserMessage' && item[1] !== 'AgentMessage';
  }
  if (inner === 'message') {
    const role = /"role":"(\w+)"/.exec(head);
    return Boolean(role) && role[1] !== 'user' && role[1] !== 'assistant';
  }
  return false;
}

function read(line) {
  const head = line.slice(0, HEAD);
  const start = START.exec(head);
  const output = start ? start[2] === 'response_item' && OUTPUT.test(start[3] || '') : /"type":"response_item"/.test(head) && /"type":"\w+_output"/.test(head);
  if (output) {
    // the id comes before the output itself, in which a quote has a \ before it
    const id = /"call_id":"([^"\\]+)"/.exec(head);
    if (id || line.length > LONG) {
      const stamp = start ? start[1] : (/"timestamp":"([^"]*)"/.exec(head) || [])[1];
      return resultOf(time(stamp), id ? id[1] : null, head);
    }
  } else if (start && start[3] === 'item_completed' && RAN.test(head)) {
    const [, process] = RAN.exec(head);
    return process ? { kind: 'ran', at: time(start[1]), process } : null;
  } else if (start && skippable(start[2], start[3], head)) return null;

  const o = JSON.parse(line);
  if (!isObject(o) || !isObject(o.payload)) return null;
  const p = o.payload;
  const at = time(o.timestamp);
  if (o.type === 'response_item' && typeof p.type === 'string' && OUTPUT.test(p.type)) return resultOf(at, nonBlank(p.call_id), head);
  const reader = readerFor(o.type, p.type);
  return reader ? reader(at, p, o.timestamp) : null;
}

// One line of a rollout: a record of what it says, or null.
function parse(line) {
  if (typeof line !== 'string' || !/^\s*\{/.test(line)) return null;
  try {
    return read(line);
  } catch {
    return null; // a damaged line says nothing
  }
}

// The complete lines of a piece of a file, and the beginning of the next one,
// to be put before the piece that follows.
function lines(text) {
  const all = String(text).split('\n');
  const rest = all.pop();
  return { lines: all.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)), rest };
}

// The thread a rollout belongs to, by the name of its file. One that was taken
// back to an earlier point goes on in a new file, with an id of the file's own
// after the thread's.
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const FILE = new RegExp(`(?:^|[\\\\/])rollout-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d-(${UUID})(?:_${UUID})?\\.jsonl(?:\\.zst)?$`, 'i');
function threadOf(filename) {
  const m = typeof filename === 'string' ? FILE.exec(filename) : null;
  return m ? m[1] : null;
}

// "gpt-5.1-codex-max" -> "GPT-5.1 Codex Max", "codex-mini-latest" -> "Codex
// Mini", and anything else as it is
function modelName(id) {
  if (typeof id !== 'string' || !id.trim()) return null;
  const name = id.trim();
  const plain = name.replace(/-(?:latest|\d{4}-\d\d-\d\d|\d{8})$/i, '');
  const m = /^(?:gpt-(\d[\w.]*)|(codex))((?:-[a-z0-9.]+)*)$/i.exec(plain);
  if (!m) return name.slice(0, 32);
  const words = m[3].split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1));
  return [m[1] ? `GPT-${m[1]}` : 'Codex', ...words].join(' ').slice(0, 32);
}

module.exports = { parse, lines, threadOf, modelName };
