// What each session is doing, worked out from its events.
//
// The events are Claude Code's hook events, by their own names. A Codex
// session is followed from the file Codex keeps of it, and what is read there
// is put into the same words first (lib/codex-sessions.js), so that everything
// below is decided once, for both.
//
// A session is a main conversation and any subagents it has running, and the
// two are kept apart. Claude Code posts a subagent's tool calls under the
// parent's session id, with an agent_id to tell them by, and the main
// conversation can end its turn while subagents it launched are still at work:
//
//   PreToolUse Agent, SubagentStart a1, Stop (background_tasks: [a1]),
//   PreToolUse {agent_id: a1}..., SubagentStop a1, UserPromptSubmit
//   (<task-notification>), Stop (background_tasks: [])
//
// Read as one stream that is a turn ending, work starting again from nowhere,
// and a second turn. Kept apart it is one turn, working from beginning to end:
//
//   permission  the main conversation or any subagent is waiting on the user
//   working     the main conversation is in a turn, or a subagent is running
//   ready       neither
//
// Background commands (a dev server, say) are different: Claude may never hear
// from them again, so a session with only those is ready.
//
// Nothing here reads a file or keeps a timer: main.js does both, and this file
// decides, so all of it can be tested.
const crypto = require('crypto');
const path = require('path');

// A status Claude Code wrote within this long of a wait's beginning is not the
// answer to it (lib/registry.js follows a dialog by these; it is said here
// because that file is built on this one).
const ANSWER_MARGIN_MS = 500;

const SEC = 1000;
const MIN = 60 * SEC;

// The tool hooks run async, so one can land after a newer event that ran
// synchronously: a PreToolUse just after the PermissionRequest it preceded, or
// the turn's last PostToolUse just after its Stop. A tool event this soon
// after such a change is taken for a straggler.
const STRAGGLER_MS = 2 * SEC;
// When the last subagent of a stopped conversation ends, Claude Code wakes the
// conversation with its result within a moment. The session is not called
// finished in between; if nothing wakes it in this long, it is.
const WAKE_MS = 8 * SEC;
// A subagent that has posted nothing for this long, in a session Claude Code
// itself lists as idle, has gone without its SubagentStop being heard. (A
// command it runs may take ten minutes, and says nothing meanwhile.)
const AGENT_QUIET_MS = 12 * MIN;
// How a launch is matched to the subagent it started (see launched).
const LAUNCH_MS = 60 * SEC;
// A turn that ran at least this long is marked by the lamp when it ends.
const LONG_TURN_MS = MIN;
const DETAIL_MAX = 200; // longest description of a tool call kept for display
const ASKED_MAX = 400; // and of what the user last asked for

// Notification types that mean "Claude is blocked waiting on the user".
const BLOCKED = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);

// Why a turn ended in an error (StopFailure's `error`), in a few words.
const FAILURES = {
  rate_limit: 'rate limit',
  authentication_failed: 'sign-in failed',
  oauth_org_not_allowed: 'sign-in not allowed',
  account_on_hold: 'account on hold',
  billing_error: 'billing problem',
  invalid_request: 'request rejected',
  model_not_found: 'model not available',
  server_error: 'API error',
  max_output_tokens: 'reply too long',
  cloud_credential_error: 'cloud sign-in failed',
};

// --------------------------------------------------------------- tool calls

const nonBlank = (v) => (typeof v === 'string' && v.trim() ? v : null);

// one line, at most `max` characters (what Codex says is cut by this as well:
// lib/codex-sessions.js)
function clip(s, max = DETAIL_MAX) {
  const line = String(s).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const base = (p) => path.win32.basename(String(p)) || String(p); // (takes / as well as \)

const toolName = (payload) => nonBlank(payload && payload.tool_name);
// A call that comes already put into words (a Codex one: lib/codex-rollout.js)
// says what it is about itself, and may say that it does not.
const said = (payload) => Boolean(payload) && Object.hasOwn(payload, 'tool_subject');
const toolInput = (payload) => (payload && payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : null);
const isAgentTool = (tool) => tool === 'Agent' || tool === 'Task';

// "Bash", or "github: create_issue" for a tool of an MCP server
function toolLabel(tool) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool || '');
  return mcp ? `${mcp[1]}: ${mcp[2]}` : tool || null;
}

// The first of these a tool's input has says what the call is about: the
// command for Bash, the file for Read / Edit / Write, the pattern for Grep...
const DETAIL_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'skill', 'path', 'prompt'];
const FILE_KEYS = new Set(['file_path', 'notebook_path', 'path']);

// What a tool call is about, without the tool's name: "npm publish",
// "main.js"; for a question, the question itself. Null when it does not say.
function toolSubject(payload) {
  const tool = toolName(payload);
  if (!tool) return null;
  if (said(payload)) return nonBlank(payload.tool_subject) ? clip(payload.tool_subject) : null;
  const input = toolInput(payload) || {};
  if (tool === 'AskUserQuestion') {
    const q = Array.isArray(input.questions) ? input.questions[0] : null;
    return q && nonBlank(q.question) ? clip(q.question) : null;
  }
  if (tool === 'ExitPlanMode') return null;
  for (const key of DETAIL_KEYS) {
    let v = nonBlank(input[key]);
    if (!v) continue;
    if (FILE_KEYS.has(key)) v = base(v);
    else if (key === 'url') {
      try {
        v = new URL(v).host || v;
      } catch {}
    }
    return clip(v);
  }
  return null;
}

// Which call it is, to tell it from another of the same tool: as toolSubject,
// but not cut short, and a file by all of its path. Null when it does not say.
function callOf(payload) {
  const tool = toolName(payload);
  if (!tool || tool === 'AskUserQuestion' || tool === 'ExitPlanMode') return toolSubject(payload);
  if (said(payload)) return nonBlank(payload.tool_subject);
  const input = toolInput(payload) || {};
  const key = DETAIL_KEYS.find((k) => nonBlank(input[k]));
  return key ? input[key] : null;
}

// Are two of them the same? A file may be written in two ways (Claude Code may
// give it by a longer path once the tool has run), so it is the same when one
// path is the end of the other, whichever slashes and case they are in.
const written = (p) => path.win32.normalize(p).toLowerCase();

function sameCall(payload, a, b) {
  if (a === b) return true;
  const input = said(payload) ? null : toolInput(payload);
  const key = input && DETAIL_KEYS.find((k) => nonBlank(input[k]));
  if (!FILE_KEYS.has(key)) return false;
  const [x, y] = [written(a), written(b)];
  return x === y || x.endsWith(`\\${y}`) || y.endsWith(`\\${x}`);
}

// All of what a call is about, to be read while it runs: what toolSubject has
// the start of, as it was written. Null when there is no more to it.
const CALL_MAX = 4000;

function callInFull(payload) {
  const whole = nonBlank(said(payload) ? payload.tool_full : callOf(payload));
  if (!whole) return null;
  const text = whole.trim();
  return text.length > CALL_MAX ? `${text.slice(0, CALL_MAX - 1)}\u2026` : text;
}

// All of what a request to use a tool is for, to be read before it is allowed:
// { text, more }. `more` is set when any of it has been left out: then it is
// not to be allowed from here. An edit is its file and the lines it changes,
// and may be longer than anything else, so that an ordinary one is all there.
const FULL_MAX = 4000;
const EDIT_MAX = 16000;
const lines = (v) => (typeof v === 'string' && v ? v.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n') : []);

const EDITORS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const OUT_KEYS = ['old_string'];
const INTO_KEYS = ['new_string', 'new_source', 'content'];
// what may be left out of a call that is otherwise one command or one address,
// of Claude Code's own tools: a server's tool may mean anything by these
const HARMLESS = new Set(['description', 'timeout', 'run_in_background']);

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function editInFull(input, file) {
  const fileKey = nonBlank(input.file_path) ? 'file_path' : 'notebook_path';
  const many = Array.isArray(input.edits) && input.edits.every(isObject);
  const edits = many ? [input, ...input.edits] : [input];
  const out = edits.flatMap((e) => OUT_KEYS.flatMap((k) => lines(e[k])));
  const into = edits.flatMap((e) => INTO_KEYS.flatMap((k) => lines(e[k])));
  // whatever else it says (every occurrence replaced, a cell deleted) goes above
  // the lines, where it is read first
  const rest = edits.flatMap((e) =>
    Object.keys(e)
      .filter((k) => !(e === input && (k === fileKey || (many && k === 'edits'))))
      .filter((k) => !(typeof e[k] === 'string' && (OUT_KEYS.includes(k) || INTO_KEYS.includes(k))))
      .filter((k) => !(k === 'replace_all' && e[k] === false))
      .map((k) => `${k}: ${JSON.stringify(e[k])}`)
  );
  const head = [file, ...rest].join('\n');
  const body = [...out.map((l) => `\u2212 ${l}`), ...into.map((l) => `+ ${l}`)].join('\n');
  const text = body ? `${head}\n\n${body}` : head;
  const counts = [into.length && `+${into.length}`, out.length && `\u2212${out.length}`].filter(Boolean).join(' ');
  return {
    text: text.length > EDIT_MAX ? `${text.slice(0, EDIT_MAX)}\u2026` : text,
    more: text.length > EDIT_MAX,
    short: counts ? `${base(file)} (${counts})` : base(file),
  };
}

function toolInFull(payload) {
  const tool = toolName(payload);
  const input = toolInput(payload);
  // one too big to be taken in whole comes without its input (main.js:
  // salvagePayload): there is nothing to go by
  if (!input) return { text: '', more: true, short: null };
  const file = nonBlank(input.file_path) || nonBlank(input.notebook_path);
  if (file && EDITORS.has(tool)) return editInFull(input, file);
  const key = ['command', 'url'].find((k) => nonBlank(input[k]));
  const own = !/^mcp__/.test(tool || '');
  const alone = key && Object.keys(input).every((k) => k === key || (own && HARMLESS.has(k)));
  const text = alone ? input[key].trim() : Object.keys(input).length ? JSON.stringify(input, null, 2) : '';
  const most = EDITORS.has(tool) ? EDIT_MAX : FULL_MAX; // (an edit of Codex's is one patch)
  return { text: text.slice(0, most), more: text.length > most, short: null };
}

// --------------------------------------------------------- background tasks

const TASK_OVER = /^(completed?|done|failed|error|killed|stopped|cancell?ed)$/i;

// Stop's background_tasks: what is still in flight when a turn ends. Those
// that work for Claude and report back (subagents, workflows) come first;
// the rest are commands and watches, kept as a line each. Null when the event
// carries no list, which is not the same as an empty one.
function inFlight(payload) {
  if (!payload || !Array.isArray(payload.background_tasks)) return null;
  const agents = [];
  const other = [];
  let teammates = false;
  for (const t of payload.background_tasks) {
    if (!t || typeof t !== 'object' || TASK_OVER.test(String(t.status || ''))) continue;
    const type = nonBlank(t.type) || 'task';
    if (type === 'teammate') {
      teammates = true;
    } else if ((type === 'subagent' || type === 'workflow') && nonBlank(t.id)) {
      agents.push({
        id: t.id,
        type: nonBlank(t.agent_type) || type,
        what: nonBlank(t.description) || nonBlank(t.name) ? clip(nonBlank(t.description) || t.name) : null,
      });
    } else if (other.length < 20) {
      const what = nonBlank(t.command) || nonBlank(t.description) || nonBlank(t.name) || nonBlank(t.tool);
      other.push(what ? clip(what) : type);
    }
  }
  return { agents, other: other.length ? other : null, teammates };
}

// ----------------------------------------------------------------- a session

function blank(now) {
  return {
    provider: 'claude', // whose it is: 'claude' or 'codex' (lib/providers.js)
    state: 'ready', // the session as a whole, see the top of this file
    since: now, // since when
    lastEvent: now,
    main: 'ready', // the main conversation: 'ready' or 'working'
    mainSince: now,
    wakeBy: null, // stopped, with its subagents just done: it should wake by then
    // what the main conversation is waiting on the user for: { kind, tool,
    // subject, since }, and when it can be answered from here, { ask }: which
    // request it is (main.js keeps them). One that came as a request also has
    // { call }, which tool call it is about, and when it is for leave to do
    // something { full, more }: all of what it is for, in memory only
    wait: null,
    later: [], // more of the same, asked for while that one is up
    answeredAt: 0, // when one of them was last answered from here
    agents: new Map(), // agent_id -> { id, type, what, since, tool, subject, toolSince, call, heard, background, wait, later }
    ended: new Map(), // agent_id -> when it ended, so its last events do not bring it back
    launches: [], // Agent calls not yet matched to a subagent: { type, what, at }
    tool: null, // the main conversation's latest tool call, and what it is about
    subject: null,
    toolSince: null, // when that call began, while it is running
    call: null, // and all of it, in memory only: { about, full } (callOf, callInFull)
    compacting: null, // since when its context has been being compacted, while it is
    mode: null, // the permission mode, as its own program names it
    bg: null, // background commands still running at the last Stop
    bgSince: null,
    failure: null, // the last turn ended in an error, in a few words
    unreadAt: null, // when a turn ended that the user has not looked at yet
    turnStart: null,
    turnMs: null, // how long the last turn ran
    asked: null, // the start of the user's last prompt
    said: null, // the start of what the last turn ended with
    context: null, // how full it is: { model, percent, tokens, size, exact } (lib/context.js)
    cwd: null,
    name: null, // the registry's session name, and whether it was derived from
    nameSource: null, // the folder or chosen with /rename
    pid: null, // the process it runs in, once known
    pname: null,
    pstart: null,
    registryOnly: false, // found through the registry, no hook heard yet (lib/registry.js)
    unheard: false, // brought back from before a restart, and nothing heard from it since
  };
}

function waits(s) {
  const list = s.wait ? [s.wait] : [];
  for (const a of s.agents.values()) if (a.wait) list.push(Object.assign({ agent: a.type }, a.wait));
  return list.sort((a, b) => a.since - b.since);
}

// Brings `state` in line with the parts. A working session counts from when
// its turn began, so a permission prompt or a wait for subagents does not
// start the clock again.
function settle(s, now) {
  const waiting = waits(s);
  const busy = s.main === 'working' || s.agents.size > 0 || s.wakeBy !== null;
  const next = waiting.length ? 'permission' : busy ? 'working' : 'ready';
  if (next === 'permission') s.since = waiting[0].since;
  else if (next !== s.state) s.since = next === 'working' ? s.turnStart || now : now;
  s.state = next;
}

function setMain(s, main, now) {
  if (s.main !== main) s.mainSince = now;
  s.main = main;
  s.wakeBy = null;
}

// The turn is over, with nothing left running for it.
function finish(s, now) {
  s.turnMs = s.turnStart ? now - s.turnStart : null;
  const long = s.turnMs >= LONG_TURN_MS;
  s.unreadAt = now;
  s.turnStart = null;
  return long ? 'done' : null;
}

// ------------------------------------------------------------------ subagents

function addAgent(s, { id, type, what, background }, now) {
  const a = {
    id,
    type: type || 'agent',
    what: what || null,
    since: now,
    tool: null,
    subject: null,
    toolSince: null,
    call: null,
    heard: now,
    background: Boolean(background),
    wait: null,
    later: [],
  };
  s.agents.set(id, a);
  return a;
}

const sameType = (a, b) => String(a || 'general-purpose').toLowerCase() === String(b || 'general-purpose').toLowerCase();

// A subagent's own events name its type but not its task, which only the Agent
// call that launched it says. The two are matched by type, in order; they may
// be heard in either order.
function launched(s, payload, now) {
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const what = nonBlank(input.description) ? clip(input.description) : null;
  if (!what) return;
  const type = nonBlank(input.subagent_type);
  for (const a of s.agents.values()) {
    if (!a.what && sameType(a.type, type) && now - a.since < LAUNCH_MS) {
      a.what = what;
      return;
    }
  }
  s.launches = s.launches.filter((l) => now - l.at < LAUNCH_MS).slice(-20);
  s.launches.push({ type, what, at: now });
}

function claimLaunch(s, type, now) {
  const i = s.launches.findIndex((l) => sameType(l.type, type) && now - l.at < LAUNCH_MS);
  return i < 0 ? null : s.launches.splice(i, 1)[0].what;
}

// A subagent sent to the background: its id and its task, together.
function sentOff(s, payload) {
  const r = payload.tool_response;
  const a = r && typeof r === 'object' ? s.agents.get(r.agentId) : null;
  if (!a || r.status !== 'async_launched') return;
  a.background = true;
  if (nonBlank(r.description)) a.what = clip(r.description);
}

// The subagent an event came from, or null when it is not one to show: one
// that has just ended, or one of Claude Code's own helpers (they carry no
// type).
function agentOf(s, event, payload, now) {
  const id = payload.agent_id;
  const had = s.agents.get(id);
  if (had) return had;
  if (!nonBlank(payload.agent_type)) return null;
  if (event !== 'SubagentStart' && s.ended.has(id) && now - s.ended.get(id) < STRAGGLER_MS) return null;
  s.ended.delete(id);
  return addAgent(s, { id, type: payload.agent_type, what: claimLaunch(s, payload.agent_type, now) }, now);
}

function endAgent(s, id, now) {
  if (!s.agents.delete(id)) return false;
  s.ended.set(id, now);
  while (s.ended.size > 50) s.ended.delete(s.ended.keys().next().value);
  return true;
}

// ------------------------------------------------------------ the call it is on

// `who`, here and below: the session, for its main conversation, or one of its
// subagents.
function begin(who, payload, now) {
  who.tool = toolName(payload);
  who.subject = toolSubject(payload);
  who.toolSince = now;
  who.call = { about: callOf(payload), full: callInFull(payload) };
}

// A call has ended. If it is the one it was on, that is no longer running; what
// it was stays, as the last thing it did, until there is another. (A call of
// Codex's comes with all of it, its result too. Word that a request has been
// answered does not, and is no result: what was asked for is now running.)
function endCall(who, payload) {
  if (!who.call || toolName(payload) !== who.tool) return;
  if (said(payload) && !Object.hasOwn(payload, 'tool_full')) return;
  const about = callOf(payload);
  if (about && who.call.about && !sameCall(payload, who.call.about, about)) return;
  who.toolSince = null;
  who.call = null;
}

// -------------------------------------------------------------- being asked

// All that a request was given, as a mark to tell it by: two requests with the
// same mark were given the same, to the letter. Null when it came without (one
// too big to be taken whole). Only the mark is kept, and nothing can be read
// from it.
function givenOf(payload) {
  const input = toolInput(payload);
  return input ? crypto.createHash('sha256').update(JSON.stringify(input)).digest('base64') : null;
}

// Two requests that each say all they were given, and not the same. A request
// does not say which call it is for (Claude Code gives a call's id with its
// result, and not with the request for it), so this is what there is to go by:
// two fetches of one address with different questions, or two changes to one
// file, begin alike and are two requests.
const givenOther = (a, b) => Boolean(a.call.given && b.call.given) && a.call.given !== b.call.given;
// And two that are the same in all of it: the one request, made again.
const givenSame = (a, b) => a.tool === b.tool && Boolean(a.call.given) && a.call.given === b.call.given;

// `s`: the session `who` is of. A request for another call than the one that is
// up is another request, and each is over at its own answer. It is another only
// where it plainly is (see isFor, and givenOther): one made twice, or the
// request that follows a notice of it, is the one. Codex's are followed one at a
// time for each thread (lib/codex-sessions.js: awaited), so there the last
// asked is the one.
//
// Of several that are up, the one shown is one that can be answered here, when
// there is one: the other can only be answered in its own window, and once it
// has been, and its call runs for minutes, the prompt that is up there is the
// one with the buttons. Both are kept either way.
function askFor(s, who, wait, payload) {
  const up = who.wait;
  const another = Boolean(up && up.call && wait.call) && s.provider !== 'codex' && (!isFor(up, payload) || givenOther(up, wait));
  // (One that is already waiting behind, asked again, is still the one request:
  // kept twice, its one result would leave the other up for good. It is that
  // one only where both say all they were given and it is the same: a request
  // let go of that was another's is a prompt nobody is told of, which is worse
  // than one kept until the next call. Not one that can be answered here,
  // which is over at its own answer.)
  if (another) who.later = who.later.filter((w) => w.ask || !w.call || !givenSame(w, wait));
  if (up && another && !up.ask && wait.ask) {
    who.later.unshift(up);
    who.wait = wait;
    // one that can be answered here stays up until it has been
  } else if (up && (up.ask || another)) who.later.push(wait);
  else who.wait = wait;
}

// The next of those behind the one that was up: the first that can be answered
// here, or with none, the first.
const next = (who) => {
  const i = Math.max(0, who.later.findIndex((w) => w.ask));
  who.wait = who.later.splice(i, 1)[0] || null;
};

// Everything asked before `at` is over. What has been asked since is not.
function dropBefore(who, at) {
  who.later = [who.wait, ...who.later].filter((w) => w && w.since >= at);
  next(who);
}

// Is this event about the call that is waited for? Another of the same tool is
// told by what it is about, when both of them say.
function isFor(w, payload) {
  if (toolName(payload) !== w.tool) return false;
  const about = callOf(payload);
  return !w.call || !w.call.about || !about || sameCall(payload, w.call.about, about);
}

// Does this tool event mean that what it was waiting for is over? The event of
// another call made alongside does not; nor does one that set out before.
function settles(who, event, payload, now) {
  const w = who.wait;
  if (!w) return true;
  if (event !== 'PreToolUse') {
    if (isFor(w, payload)) return true;
    if (w.call && toolName(payload)) return false;
  }
  return !w.ask && now - w.since >= STRAGGLER_MS;
}

// The call may be one asked about behind the wait that is up: then that one is
// over, and the wait is not. Returns whether it was.
function unqueue(who, payload) {
  const i = who.later.findIndex((w) => isFor(w, payload));
  if (i < 0) return false;
  who.later.splice(i, 1);
  return true;
}

// A call has been refused: what was asked about it is over, and about any other
// is not.
function refused(who, payload) {
  const w = who.wait;
  if (w && w.call && toolName(payload) && !isFor(w, payload)) unqueue(who, payload);
  else next(who);
}

const everyone = (s) => [s, ...s.agents.values()];

// Everything that is waited for, those behind the one that is up as well.
const allWaits = (s) => everyone(s).flatMap((who) => [who.wait, ...who.later].filter(Boolean));

// The requests that can still be answered from here.
const openAsks = (s) => allWaits(s).filter((w) => w.ask).map((w) => w.ask);

// One has been answered, here or in the session's own window. Returns whether
// it was still up.
function answered(s, ask, now) {
  for (const who of everyone(s)) {
    if (who.wait && who.wait.ask === ask) next(who);
    else if (who.later.some((w) => w.ask === ask)) who.later = who.later.filter((w) => w.ask !== ask);
    else continue;
    if (who === s) setMain(s, 'working', now);
    s.answeredAt = now;
    settle(s, now);
    return true;
  }
  return false;
}

// One can no longer be answered from here, though it is still up.
function unask(s, ask) {
  for (const who of everyone(s)) for (const w of [who.wait, ...who.later]) if (w && w.ask === ask) w.ask = null;
}

// What goes back with a yes that is to hold from now on (see alwaysOf), for a
// request that can still be answered from here. Null when it has none.
function alwaysFor(s, ask) {
  for (const who of everyone(s)) for (const w of [who.wait, ...who.later]) if (w && w.ask === ask && w.always) return w.always.update;
  return null;
}

// ------------------------------------------------------------------- events

// what kind of answer a tool call is waiting for
const WAIT_KINDS = ['permission', 'question', 'plan'];
const waitKindOf = (tool) => (tool === 'AskUserQuestion' ? 'question' : tool === 'ExitPlanMode' ? 'plan' : 'permission');

// What Claude Code would offer as "don't ask again" for a request (its
// permission_suggestions), when it is of the one kind that can be said in a
// line and means no more than it says: a rule that allows something. (It may
// also suggest a change of mode, to the one that accepts edits; that mode
// lets through more than edits, and the Claude app does not take it from a
// hook, so it is left to the session's own window.) Returns { text, update }:
// what it would allow, in words, and the suggestion itself, which goes back
// with the answer. Null when there is none to offer, or it is too long to be
// read before it is agreed to.
const ALWAYS_MAX = 300;
const PLACES = {
  session: 'for this session',
  localSettings: 'in this project',
  projectSettings: 'in this project, for everyone who works on it',
  userSettings: 'in every project',
};

function alwaysOf(payload) {
  const list = Array.isArray(payload.permission_suggestions) ? payload.permission_suggestions : [];
  for (const u of list) {
    if (!isObject(u) || !Object.hasOwn(PLACES, u.destination)) continue;
    let text = null;
    if (u.type === 'addRules' && u.behavior === 'allow' && Array.isArray(u.rules) && u.rules.length) {
      if (!u.rules.every((r) => isObject(r) && nonBlank(r.toolName) && (r.ruleContent === undefined || r.ruleContent === null || typeof r.ruleContent === 'string'))) continue;
      // (as Claude Code writes its rules: Bash(npm run test:*))
      const rules = u.rules.map((r) => (nonBlank(r.ruleContent) ? `${r.toolName}(${r.ruleContent})` : r.toolName));
      text = `${rules.join(', ')} ${PLACES[u.destination]}`;
    }
    if (text && text.length <= ALWAYS_MAX && !/[\r\n]/.test(text)) return { text, update: JSON.parse(JSON.stringify(u)) };
  }
  return null;
}

function request(payload, asked, subject, ask, now) {
  // (`subject`: what the one that asks is on, for a request that does not say
  // what it is for. One that comes already put into words has said, and where
  // it says nothing, that is what is known: what the session last did is
  // another call's.)
  const w = { kind: waitKindOf(asked), tool: asked, subject: toolSubject(payload) || (said(payload) ? null : subject), since: now };
  if (toolName(payload)) w.call = { about: callOf(payload), given: givenOf(payload) };
  // what is to be allowed can be read, wherever it is to be answered
  if (ask || (w.call && w.kind === 'permission')) {
    const full = toolInFull(payload);
    Object.assign(w, { full: full.text, more: full.more });
    if (full.short) w.subject = full.short;
    // (one that is not all there to be read is not taken as one to answer from
    // here, so main.js has nothing to hold its hook for: see sweepAsks there)
    if (ask && !full.more) {
      w.ask = ask;
      const always = alwaysOf(payload);
      if (always) w.always = always;
    }
  }
  return w;
}

function agentEvent(s, event, payload, now, ask) {
  // (a session first met by the end of a call may just have been closed: the
  // tool hooks run async, so this one can land after its SessionEnd)
  if (s.isNew && (event === 'PostToolUse' || event === 'PostToolUseFailure')) return null;
  const a = agentOf(s, event, payload, now);
  if (!a) return null;
  a.heard = now;
  // a prompt that did not say whose it was has been answered
  if (s.wait && s.wait.whose === 'unknown' && now - s.wait.since >= STRAGGLER_MS) s.wait = null;
  switch (event) {
    case 'SubagentStart':
      return {};
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      if (event !== 'PreToolUse') endCall(a, payload);
      if (!settles(a, event, payload, now)) return event !== 'PreToolUse' && unqueue(a, payload) ? {} : null;
      next(a);
      if (event === 'PreToolUse') {
        begin(a, payload, now);
        if (isAgentTool(a.tool)) launched(s, payload, now);
      }
      return {};
    }
    case 'PermissionDenied':
      endCall(a, payload);
      refused(a, payload);
      return { react: 'flinch' };
    case 'PermissionRequest': {
      askFor(s, a, request(payload, toolName(payload) || a.tool, a.subject, ask, now), payload);
      return {};
    }
    default:
      return null;
  }
}

function mainEvent(s, event, payload, now, ask) {
  const tool = toolName(payload);
  switch (event) {
    case 'SessionStart':
      s.compacting = null;
      // a conversation being compacted posts this too, in the middle of its
      // turn: nothing has started, and nothing has ended
      if (payload.source === 'compact' && !s.isNew) {
        // how full it is now is not known until the next reply
        if (s.context) s.context = Object.assign({}, s.context, { percent: null, tokens: null });
        return {};
      }
      Object.assign(s, { wait: null, later: [], tool: null, subject: null, toolSince: null, call: null, bg: null, bgSince: null });
      Object.assign(s, { failure: null, unreadAt: null, turnStart: null, asked: null, said: null, context: null });
      s.agents.clear();
      s.launches = [];
      setMain(s, 'ready', now);
      return {};

    case 'UserPromptSubmit': {
      // Claude Code hands a conversation the result of a background task as a
      // prompt of its own: the same turn goes on, and nobody has typed anything
      const woken = /^\s*<task-notification>/.test(String(payload.prompt || ''));
      Object.assign(s, { wait: null, later: [], tool: null, subject: null, toolSince: null, call: null, compacting: null });
      if (!woken || !s.turnStart) s.turnStart = now;
      if (!woken) {
        const asked = nonBlank(payload.prompt) ? clip(payload.prompt, ASKED_MAX) : null;
        Object.assign(s, { unreadAt: null, failure: null, asked, said: null });
        // And with it what a subagent was asking before a restart, where
        // nothing has been heard from that subagent since (see restore). Had
        // it been answered, and the subagent ended, while nobody was looking,
        // nothing else would say so before this turn's end.
        for (const a of s.agents.values()) if (a.wait && a.wait.restored) a.wait = null;
      }
      setMain(s, 'working', now);
      return {};
    }

    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      // (a session first met by a tool call is at work; one first met by the end
      // of a call may just have been closed)
      if (s.main === 'ready' && now - s.mainSince < STRAGGLER_MS && !(s.isNew && event === 'PreToolUse')) return null;
      if (event !== 'PreToolUse') endCall(s, payload);
      if (event !== 'PreToolUse' && isAgentTool(tool)) sentOff(s, payload);
      if (!settles(s, event, payload, now)) return event !== 'PreToolUse' && unqueue(s, payload) ? {} : null;
      // the tool has run, so a permission wait for it is long over
      next(s);
      if (!s.turnStart) s.turnStart = now;
      setMain(s, 'working', now);
      if (event === 'PreToolUse') {
        begin(s, payload, now);
        if (isAgentTool(tool)) launched(s, payload, now);
      }
      return {};
    }

    case 'PermissionDenied':
      endCall(s, payload);
      refused(s, payload);
      setMain(s, 'working', now);
      return { react: 'flinch' };

    case 'PermissionRequest': {
      askFor(s, s, request(payload, tool || s.tool, s.subject, ask, now), payload);
      setMain(s, 'working', now);
      return {};
    }

    case 'Notification': {
      const type = payload.notification_type;
      if (BLOCKED.has(type)) {
        const message = nonBlank(payload.message) ? clip(payload.message) : null;
        const known = waits(s)[0];
        if (known) {
          // The tool call behind it says more than the notification's generic
          // message; any question but Claude's own is best put in its words.
          const own = s.wait || [...s.agents.values()].map((a) => a.wait).find(Boolean);
          if (!own.subject || (type !== 'permission_prompt' && own.tool !== 'AskUserQuestion')) own.subject = message || own.subject;
          return {};
        }
        const kind = type === 'permission_prompt' ? waitKindOf(s.tool) : 'question';
        const fromTool = kind !== 'question' || s.tool === 'AskUserQuestion';
        s.wait = {
          kind,
          tool: fromTool ? s.tool : null,
          subject: (fromTool && s.subject) || message,
          since: now,
        };
        if (s.main === 'ready' && s.agents.size) s.wait.whose = 'unknown';
        return {};
      }
      if (type === 'idle_prompt' && !waits(s).length) {
        Object.assign(s, { tool: null, subject: null, toolSince: null, call: null, compacting: null, turnStart: s.agents.size ? s.turnStart : null });
        setMain(s, 'ready', now);
        return {};
      }
      return null;
    }

    case 'Stop': {
      const running = inFlight(payload);
      const inTurn = Boolean(s.turnStart) || s.main === 'working';
      Object.assign(s, { wait: null, later: [], tool: null, subject: null, toolSince: null, call: null, compacting: null, failure: null });
      s.said = nonBlank(payload.last_assistant_message) ? clip(payload.last_assistant_message.replace(/[*`#]/g, '')) : null;
      setMain(s, 'ready', now);
      if (running) {
        // the list is Claude Code's own account of what is still running
        const ids = new Set(running.agents.map((a) => a.id));
        for (const a of [...s.agents.values()]) if (!ids.has(a.id) && !running.teammates) endAgent(s, a.id, now);
        for (const t of running.agents) {
          const a = s.agents.get(t.id) || addAgent(s, t, now);
          a.background = true;
          if (t.what) a.what = t.what;
        }
        s.bg = running.other;
      } else {
        // a subagent the turn was waiting for cannot outlive it
        for (const a of [...s.agents.values()]) if (!a.background) endAgent(s, a.id, now);
        s.bg = null;
      }
      s.bgSince = s.bg ? now : null;
      s.launches = [];
      if (s.agents.size) {
        if (!s.turnStart) s.turnStart = now;
        return { usage: true };
      }
      return { usage: true, react: inTurn ? finish(s, now) : null };
    }

    case 'StopFailure':
      Object.assign(s, { wait: null, later: [], tool: null, subject: null, toolSince: null, call: null, compacting: null, unreadAt: now });
      // (one that comes with the reason already in words says it as it is)
      s.failure = nonBlank(payload.failure) ? clip(payload.failure, 40) : Object.hasOwn(FAILURES, payload.error) ? FAILURES[payload.error] : 'API error';
      for (const a of [...s.agents.values()]) if (!a.background) endAgent(s, a.id, now);
      setMain(s, 'ready', now);
      if (!s.agents.size) s.turnStart = null;
      return { react: 'flinch' };

    // The user cut the turn short. Nothing was finished, so there is nothing
    // new to look at, and whatever it was waiting for went with it.
    case 'Interrupt':
      Object.assign(s, { wait: null, later: [], tool: null, subject: null, toolSince: null, call: null, compacting: null });
      for (const a of [...s.agents.values()]) if (!a.background) endAgent(s, a.id, now);
      setMain(s, 'ready', now);
      if (!s.agents.size) s.turnStart = null;
      return {};

    // Says nothing of whether a turn is running: it is done in the middle of
    // one, and by hand between two. So a session is not first met by it.
    case 'PreCompact':
    case 'PostCompact':
      if (s.isNew) return null;
      s.compacting = event === 'PreCompact' ? now : null;
      return {};

    default:
      return null;
  }
}

// Take a hook event into a session (null for one not seen before). Returns
// null when the event says nothing about it, or { session, react, usage }:
// react is what the lamp does at it ('done' or 'flinch'), and usage is true
// when a turn has ended, which moves the plan usage figures. SessionEnd is main.js's. `ask`:
// for a PermissionRequest that can be answered from here, which one it is. It is
// not kept when the request is too long to be read here (see openAsks).
function onEvent(session, event, payload, now, ask = null) {
  const s = session || Object.assign(blank(now), { isNew: true });
  let out;
  if (nonBlank(payload.agent_id)) {
    if (event === 'SubagentStop') {
      if (!endAgent(s, payload.agent_id, now)) out = null;
      else {
        out = {};
        // stopped, and that was the last of them: Claude is about to be woken
        if (s.main === 'ready' && !s.agents.size) s.wakeBy = now + WAKE_MS;
      }
    } else out = agentEvent(s, event, payload, now, ask);
  } else {
    if (nonBlank(payload.permission_mode)) s.mode = payload.permission_mode;
    out = mainEvent(s, event, payload, now, ask);
  }
  delete s.isNew;
  if (!out) return null;
  // (a subagent may be working in a worktree of its own)
  if (nonBlank(payload.cwd) && (!s.cwd || !nonBlank(payload.agent_id))) s.cwd = payload.cwd;
  s.lastEvent = now;
  s.registryOnly = false;
  s.unheard = false;
  settle(s, now);
  return { session: s, react: out.react || null, usage: Boolean(out.usage) };
}

// ----------------------------------------------------------- without an event

// Time has passed. `busy` is what Claude Code's registry says of the session
// (true, false, or null when it does not say). Returns { react } when
// something changed, else null.
function onTime(s, now, busy) {
  let changed = false;
  let react = null;
  const over = () => {
    // Brought back from before a restart with nothing heard since: its turn
    // ended while nobody was looking. How long ago is not known, and the time
    // since is not time it ran for.
    if (s.unheard) s.turnStart = null;
    return finish(s, now);
  };
  // (it is never set further off than it waits for: one that is, is from
  // before the clock was put back, and is not waited out by the new one)
  if (s.wakeBy && (now >= s.wakeBy || s.wakeBy - now > WAKE_MS)) {
    s.wakeBy = null;
    // (another subagent may have started meanwhile: it is still at work)
    if (!s.agents.size) {
      if (busy) setMain(s, 'working', now);
      else {
        react = over();
      }
      changed = true;
    }
  }
  // (One brought back from before a restart is only taken to be running: where
  // Claude Code does not say whether the session is busy, it is let go of
  // after the same silence. Said to be busy, it stays.)
  if (s.agents.size && busy !== true) {
    for (const a of [...s.agents.values()]) {
      if (!a.wait && now - a.heard >= AGENT_QUIET_MS && (busy === false || a.restored)) {
        endAgent(s, a.id, now);
        changed = true;
      }
    }
    if (changed && !s.agents.size && s.main === 'ready') react = over() || react;
  }
  if (!changed) return null;
  settle(s, now);
  return { react };
}

// When onTime next has something to decide, or null.
function nextTime(s) {
  return s.wakeBy;
}

// A correction from the registry (lib/registry.js: dialog and drift).
function correct(s, fix, now) {
  if (fix.answered) for (const who of everyone(s)) dropBefore(who, fix.since - (fix.stood ? 0 : ANSWER_MARGIN_MS));
  if (fix.wait) s.wait = fix.wait;
  // (asked for something since it was written, the turn is not over)
  const asking = fix.answered && everyone(s).some((who) => who.wait && !who.background);
  if (fix.main && !(asking && fix.main === 'ready')) {
    setMain(s, fix.main, fix.since);
    if (fix.main === 'ready') {
      Object.assign(s, { tool: null, subject: null, toolSince: null, call: null, compacting: null });
      // cut short, and with it the subagents it was waiting for
      for (const a of [...s.agents.values()]) if (!a.background) endAgent(s, a.id, now);
      if (!s.agents.size) s.turnStart = null;
    } else if (!s.turnStart) s.turnStart = fix.since;
  }
  const was = s.state;
  settle(s, now);
  // it changed when Claude Code wrote it down, not when it was read
  if (s.state !== was && s.state !== 'permission' && fix.since) s.since = s.state === 'working' ? s.turnStart || fix.since : fix.since;
}

// ----------------------------------------------------------------- the lamp

// most urgent first: waiting on the user, stopped by an error nobody has seen,
// working, finished and not looked at, ready
function rank(s) {
  if (s.state === 'permission') return 0;
  if (s.state === 'ready' && s.failure && s.unreadAt) return 1;
  if (s.state === 'working') return 2;
  return s.unreadAt ? 3 : 4;
}

// Has this session a turn that can be said to have been looked at, now?
// `opened`: it is the opening of the panel that is said to have seen it. That
// sees the turns the word beside the lamp counted, and a turn that stopped on
// an error is never one of them (renderer/page.js: seenOnOpening).
// `at`: which turn was seen, by when it ended as the page was told (view:
// unreadAt). What is said of a turn is heard a moment after it was so, or
// seconds after when a browser had to be started first, and the session may
// have finished another by then, or stopped on an error: that one nobody has
// seen, and it is not the one. Said with no turn (null), it is whichever the
// session has.
const seeable = (s, opened, at = null) => s.state === 'ready' && Boolean(s.unreadAt) && !(opened && s.failure) && (at === null || at === undefined || s.unreadAt === at);

const LAMP = ['permission', 'failed', 'working', 'ready', 'ready'];

function lamp(list) {
  let best = null;
  for (const s of list) {
    const r = rank(s);
    if (best === null || r < best) best = r;
  }
  return best === null ? 'off' : LAMP[best];
}

// Where to go next when the user asks to be taken to whoever needs them: the
// longest wait first, then turns that ended in an error, then those that have
// finished and not been looked at. Returns the place in that round,
// { id, rank, at }, or null when there is nowhere to go. `last`: the place
// returned before, for the next one after it. The place is kept rather than
// the session, which may have left the round by then: going to a result marks
// it as seen.
function nextToVisit(list, last) {
  const after = (a, b) => a.rank - b.rank || a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const due = [...list]
    .filter(([, s]) => s.state === 'permission' || (s.state === 'ready' && s.unreadAt))
    .map(([id, s]) => ({ id, rank: rank(s), at: s.state === 'permission' ? s.since : s.unreadAt }))
    .sort(after);
  if (!due.length) return null;
  return (last && due.find((place) => after(place, last) > 0)) || due[0];
}

// What a session is called by its folder: the folder's name, except in the
// user's own folder, whose name is theirs and says nothing of the session:
// that one is "Home". null when the folder is not known.
function folderLabel(cwd, home) {
  if (!cwd) return null;
  // (the same folder however it is written: with either slash, one at its end, in any case)
  const written = (p) => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
  if (home && written(cwd) === written(home)) return 'Home';
  return path.win32.basename(String(cwd)) || null;
}

// What a session is called taken by itself: the name given with /rename if
// there is one, else the project folder.
function ownLabel(id, s, home) {
  const chosen = Boolean(s.name && s.nameSource && s.nameSource !== 'derived');
  return { chosen, label: chosen ? s.name : folderLabel(s.cwd, home) || s.name || `session ${id.slice(0, 8)}` };
}

// What each session is called in the widget and in notifications: id -> label.
// Two sessions in the same folder would read alike, so those show the
// registry's own names instead (e.g. alex-obsidian-e7 and alex-obsidian-ec).
// One of Claude's and one of Codex's in the same folder are told apart by
// whose they are. On the panel each has its mark, which says so (`marked`: the
// names as they are shown there); anywhere else, in a notification or a menu,
// the name says it. `names` is what each agent is called.
function labels(sessions, { home, names, marked = false }) {
  const base = new Map();
  for (const [id, s] of sessions) base.set(id, ownLabel(id, s, home));
  const whose = new Map(); // label -> agent -> how many
  for (const [id, b] of base) {
    const agent = sessions.get(id).provider;
    if (!whose.has(b.label)) whose.set(b.label, new Map());
    whose.get(b.label).set(agent, (whose.get(b.label).get(agent) || 0) + 1);
  }
  const all = new Map();
  for (const [id, b] of base) {
    const s = sessions.get(id);
    const of = whose.get(b.label);
    let label = b.label;
    if (!b.chosen && of.size > 1 && of.get(s.provider) === 1) label = marked ? label : `${label} · ${names[s.provider] || names.claude}`;
    else if (!b.chosen && of.get(s.provider) > 1) label = s.name && s.name !== label ? s.name : `${label} · ${id.slice(0, 4)}`;
    all.set(id, label);
  }
  return all;
}

// A session as the page draws it.
function view(id, s, label) {
  const w = waits(s)[0] || null;
  return {
    id,
    label,
    provider: s.provider === 'codex' ? 'codex' : 'claude',
    state: s.state,
    rank: rank(s),
    since: s.since,
    cwd: s.cwd,
    // the main conversation has stopped and only its subagents are at work
    stopped: s.state === 'working' && s.main === 'ready',
    // the tool call it is on, or was on last: with no toolSince, it has ended
    tool: toolLabel(s.tool),
    subject: s.subject,
    full: s.call ? s.call.full : null,
    toolSince: s.toolSince,
    wait: w
      ? {
          kind: w.kind,
          tool: toolLabel(w.tool),
          subject: w.subject,
          agent: w.agent || null,
          ask: w.ask || null,
          full: w.full || null,
          always: (w.ask && w.always && w.always.text) || null,
          more: Boolean(w.more),
        }
      : null,
    agents: [...s.agents.values()].map((a) => ({
      id: a.id,
      type: a.type,
      what: a.what,
      since: a.since,
      tool: toolLabel(a.tool),
      subject: a.subject,
      toolSince: a.toolSince,
      waiting: Boolean(a.wait),
    })),
    bg: s.bg,
    bgSince: s.bgSince,
    failure: s.failure,
    asked: s.asked,
    said: s.said,
    turnMs: s.turnMs,
    mode: s.mode,
    compacting: s.compacting !== null,
    compactingSince: s.compacting,
    context: s.context,
    unread: Boolean(s.unreadAt) && s.state === 'ready',
    // and which turn that is, by when it ended: said back when it has been seen (seeable)
    unreadAt: s.state === 'ready' ? s.unreadAt : null,
    // one that runs in the cloud (lib/cloud.js): where it is working there
    cloud: s.cloud ? { repo: s.cloud.repo || null, branch: s.cloud.branch || null } : null,
  };
}

// ------------------------------------------------------------------- on disk

// What a background command goes by when all that is known is that one is
// running: its text is not written down.
const BG_UNNAMED = 'a background command';

// What a session was doing at the moment is not worth keeping, and leaves the
// commands it ran out of the file. That one was left running is kept: such a
// session is not one to put away. That it has subagents at work with its own
// turn ended is, since nothing else says that it is not finished: which they
// are, and when each was last heard from, and not what they were told to do.
// (Codex's are found again by their own files.)
const AGENTS_MAX = 50; // as many as are kept for one session

function keptAgents(s) {
  if (s.provider === 'codex') return [];
  const list = [...s.agents.values()].filter((a) => a.background || s.main === 'ready');
  return list.slice(-AGENTS_MAX).map(({ id, type, since, heard }) => ({ id, type, since, heard }));
}

// The subagent whose wait is the one that is shown (the first of waits), or
// null when that is the main conversation's, or there is none.
function askingAgent(s) {
  let first = null;
  for (const a of s.agents.values()) if (a.wait && (!first || a.wait.since < first.wait.since)) first = a;
  return first && !(s.wait && s.wait.since <= first.wait.since) ? first : null;
}

function serialize(s) {
  const { provider, state, since, lastEvent, main, cwd, turnStart, unreadAt, failure, name, nameSource, pid, pname, pstart } = s;
  const w = waits(s)[0];
  const agents = keptAgents(s);
  // which of those kept is the one that is asking, so that what it asked is
  // over when it is: its call has run, or it has ended
  const by = askingAgent(s);
  const waitAgent = by && agents.some((a) => a.id === by.id) ? by.id : null;
  return { provider, state, since, lastEvent, main, waitKind: w ? w.kind : null, waitAgent, cwd, turnStart, unreadAt, failure, name, nameSource, pid, pname, pstart, agents, registryOnly: s.registryOnly === true, used: s.used === true, bg: Boolean(s.bg), bgSince: s.bgSince, script: s.script === true, context: s.context ? { model: s.context.model, size: s.context.size } : null };
}

// How things stand, in all that is to be written down: everything but when each
// was last heard from. While an agent works that is all that changes, several
// times a second, and it can wait (main.js: persistSessions).
const standing = (state) => JSON.stringify(state, (key, value) => (key === 'lastEvent' || key === 'heard' ? undefined : value));

function restore(r, now) {
  if (!r || typeof r !== 'object' || typeof r.state !== 'string') return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v) => (typeof v === 'string' ? v : null);
  const s = blank(now);
  // (a file written before there was more than one kind has none: Claude Code's)
  s.provider = r.provider === 'codex' ? 'codex' : 'claude';
  s.since = num(r.since) || now;
  s.lastEvent = num(r.lastEvent) || now;
  // (a file written before the two were kept apart has only the one state)
  s.main = r.main === 'working' || r.main === 'ready' ? r.main : r.state === 'ready' ? 'ready' : 'working';
  // Its subagents are taken to be running still, unless one had been quiet for
  // so long that it would have been dropped by now (see onTime). One that is
  // waiting on the user is quiet for as long as it waits, and is not.
  const asking = r.state === 'permission' ? nonBlank(r.waitAgent) : null;
  for (const a of Array.isArray(r.agents) ? r.agents.slice(0, AGENTS_MAX) : []) {
    const heard = a && nonBlank(a.id) ? num(a.heard) : null;
    if (heard === null || (now - heard >= AGENT_QUIET_MS && a.id !== asking)) continue;
    const back = addAgent(s, { id: a.id, type: str(a.type), background: true }, now);
    // (taken on trust: it may have ended while nobody was looking, which onTime allows for)
    Object.assign(back, { since: Math.min(num(a.since) || heard, now), heard: Math.min(heard, now), restored: true });
  }
  // with none, one is heard from again if it is running after all
  const waking = s.main === 'ready' && r.state === 'working';
  if (waking && !s.agents.size) s.wakeBy = now + WAKE_MS;
  s.mainSince = s.since;
  if (r.state === 'permission') {
    // (`restored`: taken on trust, as its subagent is. Whatever is next heard
    // from the one that asked takes its place, or ends it.)
    const wait = { kind: WAIT_KINDS.includes(r.waitKind) ? r.waitKind : 'permission', tool: null, subject: null, since: s.since, restored: true };
    // (a subagent's is its own again, where the subagent is back)
    (s.agents.get(asking) || s).wait = wait;
  }
  s.state = r.state === 'permission' || r.state === 'working' ? r.state : 'ready';
  Object.assign(s, {
    cwd: str(r.cwd),
    turnStart: num(r.turnStart),
    unreadAt: num(r.unreadAt),
    failure: str(r.failure),
    name: str(r.name),
    nameSource: str(r.nameSource),
    pid: num(r.pid),
    pname: str(r.pname),
    pstart: num(r.pstart),
  });
  // (still known only from Claude Code's list, which is not being heard from:
  // lib/registry.js and lib/ended.js go by it)
  if (r.registryOnly === true) s.registryOnly = true;
  // someone has typed something into it: one to take up again once it has ended
  if (r.used === true) s.used = true;
  if (r.script === true) s.script = true;
  if (r.bg === true) Object.assign(s, { bg: [BG_UNNAMED], bgSince: num(r.bgSince) || s.since });
  // (which model, and how much it holds: how full it is comes from its
  // transcript again, lib/context.js)
  if (r.context && typeof r.context === 'object') s.context = { model: str(r.context.model), percent: null, tokens: null, size: num(r.context.size) };
  // (if nothing is heard from it before then, its turn ended while nobody was
  // looking: see onTime)
  if (waking) s.unheard = true;
  return s;
}

// The saved rows that can be read, as [id, session]. One that is not a pair of
// an id and what was kept of a session is left out by itself.
function restoreAll(rows, now) {
  const list = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) continue;
    const s = restore(row[1], now);
    if (s) list.push([row[0], s]);
  }
  return list;
}

module.exports = {
  ANSWER_MARGIN_MS,
  WAKE_MS,
  AGENT_QUIET_MS,
  LONG_TURN_MS,
  ASKED_MAX,
  BLOCKED,
  BG_UNNAMED,
  blank,
  waits,
  allWaits,
  settle,
  onEvent,
  openAsks,
  answered,
  unask,
  alwaysFor,
  alwaysOf,
  waitKindOf,
  onTime,
  nextTime,
  correct,
  rank,
  seeable,
  lamp,
  folderLabel,
  ownLabel,
  labels,
  view,
  nextToVisit,
  nonBlank,
  clip,
  toolLabel,
  toolSubject,
  toolInFull,
  serialize,
  standing,
  restore,
  restoreAll,
};
