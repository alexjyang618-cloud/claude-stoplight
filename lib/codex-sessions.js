// A Codex session, followed from the file Codex keeps of it.
//
// Claude Code tells of everything through hooks. Codex has hooks too, but it
// runs none until its user has agreed to each, a hook costs it a PowerShell
// start every time, and none says that a turn failed. What Codex does do is
// write each session down as it goes, in a rollout file (lib/codex-rollout.js
// reads its lines). So a Codex session is followed from its file: that needs
// nothing installed and nothing agreed to, costs Codex nothing, and still holds
// what happened while the widget was not running.
//
// One thing is not in the file: that Codex is about to ask for permission.
// That is the one hook (lib/hooks.js), and what it says is fitted in here with
// what the file says.
//
// What is read is put into the words of Claude Code's hook events, which is
// what lib/sessions.js is written in, so that what a session is doing is
// decided in one place for both:
//
//   a turn starts          UserPromptSubmit
//   a tool is called       PreToolUse, and PostToolUse when its result is in
//   it asks a question     PermissionRequest for AskUserQuestion, till answered
//   the turn ends          Stop, or StopFailure with why
//   the turn is cut short  Interrupt
//
// A subagent has a file of its own. Its events are its session's, with its
// thread for an agent_id, as Claude Code posts a subagent's.
//
// Nothing here reads a file or keeps a timer: main.js does both, and this file
// decides, so all of it can be tested.

const { ASKED_MAX, clip, nonBlank, toolInFull } = require('./sessions');

const CALLS_MAX = 64; // calls with no result yet that are remembered
const DONE_MAX = 16; // and of those that have one, the last few
const RAN_MAX = 64; // commands whose end is remembered

// How many turns have been read to their end here, of every thread's: each
// end is numbered as it is read (a follower's `endSeen`), and a look at a
// process's programs notes the number then. That is the order things were
// seen in, which is all worksAlone asks, and no clock has a say in it.
let ends = 0;
const endsSeen = () => ends;

// What is known of one thread's file as it is read.
function follower(thread) {
  return {
    thread,
    meta: null, // its first line: whose it is, and where (lib/codex-rollout.js: 'meta')
    turn: null, // the turn that is running, or null
    calls: new Map(), // call id -> { tool, subject, full, waits } of the calls with no result yet
    cells: new Map(), // a program still running, by its cell -> the id of the call that began it
    done: [], // the last calls to have a result: { tool, subject, full, at }
    over: null, // the last turn to have ended
    polls: new Map(), // the id of a call that waits for one -> the same, or null when it is not known
    // what Codex has asked the user about: { calls, tool, subject, text, yielded },
    // with `calls` the ids of the calls it may be for (see asked)
    awaited: null,
    restAt: 0, // when a result last left no call of the turn open (see askedStill)
    running: new Map(), // the commands left running: the number each runs under -> what it is
    ran: new Set(), // the last numbers whose command has ended
    newer: false, // its file is one that says when a command ends
    openedAt: 0, // when the thread was opened: what was left running before is not running now
    reviewer: null, // who is asked for permission: 'user', or 'auto_review' for a reviewer of Codex's own
    policy: null, // when: 'never', 'on-request'...
    model: null,
    endedAt: null, // when its last turn ended, if one has
    endSeen: 0, // and which it was of all the ends read here, of every thread's (see worksAlone); 0 for none, or one from before the thread was opened
    lastAt: 0, // when it last wrote anything
  };
}

// Is this the file of a subagent the model launched, to be shown with its
// parent? (Codex's own helpers, which review and compact and remember, are
// threads too. They are nobody's to follow.)
const isAgent = (f) => Boolean(f.meta && f.meta.sub && f.meta.sub.kind === 'spawn' && nonBlank(f.meta.sub.parent));
// Is it a session of the user's own?
const isSession = (f) => Boolean(f.meta && !f.meta.sub);
// The session its events belong to: the one at the top, however many subagents
// stand between. (A file from before Codex named that one says only who
// launched it: lib/codex-watch.js goes up from there.)
const sessionOf = (f) => (!isAgent(f) ? f.thread : f.meta.session && f.meta.session !== f.thread ? f.meta.session : f.meta.sub.parent);
// A run in a script (codex exec): nobody is there to be asked anything.
const isScript = (f) => Boolean(f.meta && f.meta.source === 'exec');

// Whose events these are, when they are a subagent's.
function agentFields(f) {
  if (!isAgent(f)) return null;
  const sub = f.meta.sub;
  return { agent_id: f.thread, agent_type: nonBlank(sub.role) || nonBlank(sub.name) || 'agent' };
}

// Codex's word for when it asks, as lib/sessions.js knows the modes.
const modeOf = (policy) => (policy === 'never' ? 'bypassPermissions' : 'default');

function forget(f) {
  f.turn = null;
  f.calls.clear();
  f.done = [];
  f.cells.clear();
  f.polls.clear();
  f.awaited = null;
  f.restAt = 0;
}

// The calls that are still open, as [id, call], without the questions.
const openCalls = (f) => [...f.calls].filter(([, c]) => !c.waits);

// Is this call the one that is asked about? By the line that says what it is
// about, or by what it was given: all of it, or a command written out in a
// program that calls its tools.
const isSame = (c, w) => Boolean(w.subject) && c.tool === w.tool && c.subject === w.subject;
function isWithin(c, w) {
  if (!w.text || !c.full) return false;
  return c.full === w.text || (/\btools\b/.test(c.full) && (c.full.includes(w.text) || c.full.includes(JSON.stringify(w.text).slice(1, -1))));
}

// Would the end of this call pass for the end of the wait, going by what
// lib/sessions.js has to go by?
const passesFor = (c, w) => c.tool === w.tool && (!c.subject || !w.subject || c.subject === w.subject);

// A call has come back with commands it began still running, or with the end of
// the one it asked after. Returns whether any ended.
function leave(f, c, rec) {
  for (const process of rec.left || []) {
    // (a program may say at its end what it was given long before)
    if (f.ran.has(process) || f.running.has(process) || (rec.at && rec.at < f.openedAt)) continue;
    const named = c && c.tool === 'Shell' && c.subject && !c.process && !/^\d+ calls$/.test(c.subject);
    f.running.set(process, named ? c.subject : 'a command');
  }
  return Boolean(rec.exited && c && c.process) && f.running.delete(c.process);
}

const toolPayload = (c) => ({ tool_name: c.waits ? 'AskUserQuestion' : c.tool, tool_subject: c.subject, tool_full: c.full });

// Take one record of the file. Returns null when it says nothing new, or
//   { events, asked, context, limits, model, running, yielded, background, kept }
// events: [[name, payload]] for lib/sessions.js, in order; asked: what the user
// typed; context: how full the context is ({ tokens, window, percent });
// limits: the plan's usage as Codex was just told it (lib/codex-usage.js);
// running: a call has come back with what it started still going on;
// yielded: and it is the call Codex was waiting for the user's word on;
// background: a command left running has ended, and these still are;
// kept: nothing to show, but what is kept of the request that is up, to find
// it by after a restart, is no longer what it was (waitKept).
function take(f, rec) {
  if (!rec || typeof rec !== 'object') return null;
  if (typeof rec.at === 'number' && rec.at > f.lastAt) f.lastAt = rec.at;
  if (rec.from === 'item') f.newer = true;
  const who = agentFields(f);
  const event = (name, payload) => [name, Object.assign({ cwd: f.meta ? f.meta.cwd : undefined, permission_mode: who ? undefined : modeOf(f.policy) }, who, payload)];
  switch (rec.kind) {
    case 'meta':
      // (a file has one; a second would be another thread's history copied in)
      if (!f.meta) f.meta = rec;
      return null;

    case 'turn':
      f.reviewer = rec.reviewer || f.reviewer;
      f.policy = rec.policy || f.policy;
      if (rec.model) f.model = rec.model;
      return rec.model ? { model: rec.model } : null;

    case 'start': {
      forget(f);
      // (an older file does not say when a command ends: what an earlier turn
      // left running is not known to be running still)
      if (!f.newer) f.running.clear();
      f.turn = rec.turn || 'turn';
      f.endedAt = null;
      return { events: [who ? event('SubagentStart', {}) : event('UserPromptSubmit', { prompt: '' })] };
    }

    case 'prompt': {
      const text = nonBlank(rec.text);
      return text ? { asked: clip(text, ASKED_MAX) } : null;
    }

    case 'call': {
      const c = { tool: rec.tool || 'Tool', subject: rec.subject || null, full: rec.full || null, process: rec.process || null, waits: Boolean(rec.waits) };
      // Waiting on a command that is still running is no new thing to be
      // doing: the command is what it is doing.
      if (c.tool === 'Wait') {
        if (rec.call) f.polls.set(rec.call, f.cells.get(rec.cell || '') || null);
        return null;
      }
      if (rec.call) {
        f.calls.set(rec.call, c);
        while (f.calls.size > CALLS_MAX) f.calls.delete(f.calls.keys().next().value);
      }
      // a question that holds the turn up until it is answered
      if (c.waits) {
        const question = nonBlank(rec.question) || c.subject || '';
        return { events: [event('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question }] } })] };
      }
      // Codex is waiting for the user's word on one call, and this is another,
      // made with it and only now written down: no sign that they have given
      // it. (Once the one asked about has come back as still running, the model
      // has been handed the turn back, and what it does next is news.)
      // It is one more call open, though, and may be the one asked about,
      // written after its hook: what is kept of the request has changed.
      const w = f.awaited;
      if (w && !w.yielded) {
        if (rec.call && !w.calls.size && (isSame(c, w) || isWithin(c, w))) w.calls.add(rec.call);
        return rec.call ? { kept: true } : null;
      }
      // A call with no id is one that no result can follow: it was written
      // down when it was already over (a web search by the provider's own tool
      // is, lib/codex-rollout.js). It is what the session last did, and is not
      // timed as what it is doing.
      const made = event('PreToolUse', toolPayload(c));
      return { events: rec.call ? [made] : [made, event('PostToolUse', toolPayload(c))] };
    }

    case 'result': {
      // (what comes of waiting for a program is the result of the call that began it)
      const id = f.polls.has(rec.call) ? f.polls.get(rec.call) : rec.call;
      f.polls.delete(rec.call);
      const c = id ? f.calls.get(id) : null;
      const w = f.awaited;
      const ended = leave(f, c, rec);
      // The program has given something back, and is still going on
      // (lib/codex-rollout.js). It does so too while a command in it waits
      // to be allowed, so this is no answer to that: the answer is whatever
      // result next says that something has finished. (A command called by
      // itself that has been left running is another matter: it was allowed.)
      if (rec.running && (rec.cell || !rec.left)) {
        if (id) f.cells.set(rec.cell || '', id);
        // (the one that was asked about, or where that is not known, one that may be)
        if (!w || (w.calls.size && !w.calls.has(id))) return { running: true };
        w.yielded = true;
        return { running: true, yielded: true };
      }
      if (id) f.calls.delete(id);
      if (c) f.done = [...f.done, Object.assign({ at: rec.at }, c)].slice(-DONE_MAX);
      // (a line with no time of its own was written no earlier than the last that had one)
      if (!openCalls(f).length) f.restAt = typeof rec.at === 'number' ? rec.at : f.lastAt;
      const events = [];
      // What the user was asked about has run, or been refused: either way
      // they have answered. The result of a call made alongside says no such
      // thing. (Where it is not known which call was asked about, it is over
      // once none is open.)
      const over = w && (w.calls.size ? w.calls.delete(id) && !w.calls.size : !openCalls(f).length);
      if (over) {
        f.awaited = null;
        events.push(event('PostToolUse', { tool_name: w.tool, tool_subject: w.subject }));
      }
      if (c && (!w || over || !passesFor(c, w))) events.push(event('PostToolUse', toolPayload(c)));
      if (ended) return { events, background: [...f.running.values()] };
      return events.length ? { events } : null;
    }

    case 'ran': {
      f.newer = true;
      f.ran.add(rec.process);
      while (f.ran.size > RAN_MAX) f.ran.delete(f.ran.values().next().value);
      return f.running.delete(rec.process) ? { background: [...f.running.values()] } : null;
    }

    case 'tokens': {
      const out = {};
      if (rec.context) out.context = rec.context;
      if (rec.limits) out.limits = rec.limits;
      return out.context || out.limits ? out : null;
    }

    case 'end': {
      f.over = rec.turn || f.turn;
      forget(f);
      f.endedAt = rec.at;
      f.endSeen = ++ends;
      if (who) return { events: [event('SubagentStop', {})] };
      if (rec.error) return { events: [event('StopFailure', { failure: rec.error })] };
      // (what it left running, as Claude Code lists it; its subagents, which
      // have files of their own, are main.js's to add)
      const background_tasks = [...f.running.values()].map((command) => ({ type: 'shell', status: 'running', command }));
      return { events: [event('Stop', { last_assistant_message: rec.said || null, background_tasks })] };
    }

    case 'abort': {
      f.over = rec.turn || f.turn;
      forget(f);
      f.endedAt = rec.at;
      f.endSeen = ++ends;
      if (who) return { events: [event('SubagentStop', {})] };
      // out of what it was allowed to spend is a turn that failed; one put
      // aside for a review has ended; any other was stopped by the user
      if (rec.reason === 'budget_limited') return { events: [event('StopFailure', { failure: 'budget used up' })] };
      if (rec.reason === 'review_ended') return { events: [event('Stop', { last_assistant_message: null })] };
      return { events: [event('Interrupt', {})] };
    }

    default:
      return null;
  }
}

// ------------------------------------------------------- asked for permission

// Codex's names for what it asks leave to do, in the words the file's own
// calls are given (lib/codex-rollout.js), so that the two can be matched.
const PATCHED = /^\*\*\* (?:Update|Add|Delete) File: (.+?)\s*$/gm;
const base = (p) => String(p).split(/[\\/]/).pop() || String(p);

function patchSubject(patch) {
  const files = [...String(patch).matchAll(PATCHED)].map((m) => base(m[1]));
  if (!files.length) return null;
  return files.length > 1 ? `${files[0]} +${files.length - 1} more` : files[0];
}

// What a request is for, as lib/sessions.js takes a tool call: the tool by the
// name it is shown under, what it is about in a line, and its input as it
// came, which is what is read before it is allowed.
function requestOf(payload) {
  const tool = nonBlank(payload && payload.tool_name) || 'Tool';
  const input = payload && payload.tool_input && typeof payload.tool_input === 'object' && !Array.isArray(payload.tool_input) ? payload.tool_input : null;
  const command = input ? nonBlank(input.command) : null;
  if (tool === 'Bash') {
    // (a command that needs the network says so in its description)
    const network = input && /^network-access\b/.test(String(input.description || ''));
    return { tool_name: network ? 'Network' : 'Shell', tool_subject: command ? clip(command) : null, tool_input: input };
  }
  if (tool === 'apply_patch') return { tool_name: 'Edit', tool_subject: command ? patchSubject(command) : null, tool_input: input };
  if (tool === 'write_stdin') return { tool_name: 'Shell', tool_subject: 'input to a running command', tool_input: input };
  if (tool === 'request_permissions') return { tool_name: 'Permissions', tool_subject: input && nonBlank(input.reason) ? clip(input.reason) : null, tool_input: input };
  return { tool_name: tool, tool_input: input };
}

// Is this request one to keep from Codex's own window for a while, to be
// answered from the panel? Not one nobody is asked about, or a reviewer of
// Codex's own; nor one too long to be read there whole, which has no buttons:
// it would only be kept from the one place it can be answered.
const canOffer = (f, payload) => !isScript(f) && f.reviewer !== 'auto_review' && !toolInFull(requestOf(payload)).more;

// The hook has said that Codex is about to ask for permission. `came`: when it
// said so, since the file is read after that, and may hold the answer by then
// if Codex was not kept waiting for the reading. Returns what is to be made of it:
//   { skip: true }    nobody is to be shown anything: a run in a script, where
//                     there is nobody to ask and Codex refuses by itself
//   { over: true }    it has been answered since
//   { review, event } Codex has a reviewer of its own for this session, which
//                     answers most requests in seconds: shown only if it is
//                     still unanswered after a while (main.js)
//   { event }         the user is being asked: [name, payload] for lib/sessions.js
// The hook does not say which call it is about, and several may have been made
// at once: it is found among those with no result yet by what it is for. Where
// it cannot be, none is taken for it (see 'result').
// `before`: the programs the session's process had running as the hook came,
// when somebody looked (see runsSince); `seen`: how many turns had been read
// to their end when they did (endsSeen), which the request keeps as `ends`,
// from its last look.
function asked(f, payload, came = Infinity, before = null, seen = ends) {
  if (isScript(f)) return { skip: true };
  if (!f.turn && payload && nonBlank(payload.turn_id) && payload.turn_id === f.over) return { over: true };
  const request = requestOf(payload);
  const input = request.tool_input;
  const text = input ? (nonBlank(input.command) || JSON.stringify(input, null, 2)).trim() : null;
  const w = { calls: new Set(), tool: request.tool_name, subject: Object.hasOwn(request, 'tool_subject') ? request.tool_subject : null, text, yielded: false, at: came, before: before ? new Set(before) : null, since: null, ends: seen };
  const open = openCalls(f);
  const same = open.filter(([, c]) => isSame(c, w));
  for (const [id] of same.length ? same : open.filter(([, c]) => isWithin(c, w))) w.calls.add(id);
  if (!w.calls.size && f.done.some((c) => c.at >= came && (isSame(c, w) || isWithin(c, w)))) return { over: true };
  f.awaited = w;
  const who = agentFields(f);
  const event = ['PermissionRequest', Object.assign({ cwd: f.meta ? f.meta.cwd : undefined }, who, request)];
  return f.reviewer === 'auto_review' ? { review: true, event } : { event };
}

// What was asked has been answered without the file saying so yet: allowed or
// denied from the panel, or seen to be running. Returns the event that ends
// the wait, or null when nothing was being waited for.
function answered(f) {
  const w = f.awaited;
  if (!w) return null;
  f.awaited = null;
  return ['PostToolUse', Object.assign({ cwd: f.meta ? f.meta.cwd : undefined }, agentFields(f), { tool_name: w.tool, tool_subject: w.subject })];
}

// A request answered in Codex's own window is told by the program its process
// then starts (main.js: watchCodexWaits), and that is a sign only while the
// thread that asked is the only one at work there. Another session in the same
// process starts programs too, and so does a subagent of the same session, or
// the thread that launched it: whose a new program is, nothing says.
//   threads  those being followed: [{ f, session }]
//   pidOf    the process a session is open in, by the session's id
//
// Nor is it while another has been at work there since the programs were last
// looked at for the request that is up (see runsSince). The looks are seconds
// apart once a request has stood a while, and a turn that began and ended
// between two of them leaves what it started running just the same.
//
// Whether a turn ended since the last look is told by the order the two were
// seen in (`ends`), and not by their times: a turn's end is dated by the clock
// as Codex wrote it and a look by the clock as it stood then, and with the
// clock put back between the two, either an end from long before reads as new
// at every look, or one from since the look reads as old and what that turn
// started passes for the command allowed. An end read since the look counts,
// whenever it was written. So does one in the history of a thread found only
// now, if the thread was opened before it: the turn may have been had here
// before the thread was found. One from before the thread was opened is
// given no number (lib/codex-watch.js: replay): counted, it would let go of
// what was seen, and a command allowed just before, already running at the
// next look, would be taken for one that was there all along.
function worksAlone(t, threads, pidOf) {
  const w = t.f.awaited;
  const since = w && w.before ? w.ends : Infinity;
  return !threads.some((o) => o !== t && (o.f.turn || o.f.endSeen > since) && pidOf(o.session) === pidOf(t.session));
}

// The programs that process has running are looked at now and then while a
// request is up. `w`: the request (f.awaited); `children`: their ids now.
// Returns whether one that was not there when the request came has been
// there for `ms`: a command that was allowed, and is running.
//
// What was there when it came is what whoever took the hook saw (asked:
// `before`), while Codex had not yet been told to ask. Where nobody looked
// then, it is what is there at the first look here, and a command allowed
// before that look is one of them: the file is waited for.
function runsSince(w, children, now, ms) {
  w.ends = ends;
  if (!w.before) {
    // (the hook's own shell is among them, and goes)
    w.before = new Set(children);
    w.since = new Map();
    return false;
  }
  if (!w.since) w.since = new Map(); // a program that is new -> when it was first seen
  for (const pid of [...w.since.keys()]) if (!children.includes(pid)) w.since.delete(pid);
  for (const pid of children) if (!w.before.has(pid) && !w.since.has(pid)) w.since.set(pid, now);
  return [...w.since.values()].some((at) => now - at >= ms);
}

// A request that was held for the panel is held no longer, and Codex asks in
// its own window from here on. It has asked nobody until now, and nobody has
// looked at its process's programs meanwhile (main.js: codexWaiting), so what
// is running now is what was there: a program begun while it was held, by a
// call made alongside that needed no leave, is no answer to it.
// `children`: their ids as it is let go of, before Codex is told; null where
// there is no telling, and then the first look says, as for one nobody saw
// come.
function askedThere(w, children) {
  w.before = children ? new Set(children) : null;
  w.since = null;
  w.ends = ends;
}

// How long until they are looked at again, for these requests. Each look lists
// every process on the computer, and a request may stand all night: most are
// answered soon, and one that has not been is looked at less often. But where
// there is something to see it is not put off: a program that has only just
// turned up, or what is running not looked at yet.
//
// `judged`: whether a request can be told by its process as things stand. One
// that cannot (another thread is at work there, as the thread that launched a
// subagent is for as long as the subagent works; or its session has no
// process on record) never has anything seen of its programs, and would have
// the others looked at often for as long as it stood.
const LOOK_MS = 700;
const LOOK_LATER_MS = 5 * 1000;
const LOOK_SOON_FOR_MS = 2 * 60 * 1000; // since it was asked

function lookAgainIn(requests, now, judged = () => true) {
  const soon = (w) => now - w.at < LOOK_SOON_FOR_MS || (judged(w) && (!w.before || Boolean(w.since && w.since.size)));
  return requests.some(soon) ? LOOK_MS : LOOK_LATER_MS;
}

// ------------------------------------------- asked, and the widget shut since

// That Codex is asking for permission is known only from its hook, and the
// hook is not run again for a request that is already up. So what is kept of
// one over a restart of the widget is enough to find it again in the thread's
// history: which turn, and which calls, by their ids, and which tool. Nothing
// of what it is for, which the file says again when it is read.
//   since  when it was asked
// Null when nothing is waited for.
function waitKept(f, since) {
  const w = f.awaited;
  if (!w || !f.turn) return null;
  return { turn: f.turn, calls: [...w.calls], open: openCalls(f).map(([id]) => id), tool: w.tool, since };
}

// What was kept, as it is read back from the widget's own file: thread -> the
// wait, of those that are whole.
function waitsKept(saved) {
  const map = new Map();
  const ids = (v) => (Array.isArray(v) ? v.filter((id) => typeof id === 'string' && id).slice(0, CALLS_MAX) : null);
  for (const row of Array.isArray(saved) ? saved : []) {
    const [thread, k] = Array.isArray(row) ? row : [];
    if (typeof thread !== 'string' || !thread || !k || typeof k !== 'object') continue;
    const kept = { turn: nonBlank(k.turn), calls: ids(k.calls), open: ids(k.open), tool: nonBlank(k.tool), since: k.since };
    if (!kept.turn || !kept.calls || !kept.open || !kept.tool || typeof kept.since !== 'number' || !Number.isFinite(kept.since)) continue;
    map.set(thread, kept);
  }
  return map;
}

// A thread's history has been read over, and this was kept of a request it had
// up when the widget was shut. It is still up if its turn is still running and
// the call it was about has no result yet. Then it is waited for again, and
// this returns the event that says so, [name, payload] for lib/sessions.js,
// with what the file says of the call for what the hook said of it. Null when
// it has been answered since, or nothing was kept.
//
// Where it was not known which call it was about (the hook may come before its
// own call is written, and the widget be shut before it is), it is judged as it
// would have been had the widget been there (see 'result'): over once no call
// was open, and not before. So it is still up while any call is open, unless a
// result since it was asked left none: a call open then and still open says
// there has been no such moment, whatever the clock says, and otherwise the
// times in the file are gone by. What is open need not have been open then:
// its own call may be one written since.
//
// It is said to be for a call only where that is known: by the ids that were
// kept, or because one call is all that is open, and Codex, if it is still
// asking, can be asking about no other. But the one open may be no call of
// its own: its own may have run while the widget was shut, beside another
// that is open still, and then there was no moment with nothing open to say
// so. So the one open is taken for it only where it can be what was asked
// about: a call of the tool that was kept, or a program that calls its tools
// (see isWithin). With several open and nothing kept to say which, or one
// that cannot be the one, it is for none of them, and is said with its tool
// alone. (All that was kept of what it was for is the tool: nothing of a
// command is written down.)
//
// (A command allowed while the widget was shut, and still running, has no
// result either: it is taken to be waiting until it has one. That is the
// lesser mistake, and one that puts itself right.)
function askedStill(f, kept) {
  if (!kept || f.awaited || !f.turn || f.turn !== kept.turn) return null;
  const open = new Map(openCalls(f));
  const calls = kept.calls.filter((id) => open.has(id));
  if (kept.calls.length ? !calls.length : !open.size) return null;
  if (!calls.length && !kept.open.some((id) => open.has(id)) && f.restAt >= kept.since) return null;
  const only = open.size === 1 ? [...open.values()][0] : null;
  const c = calls.length ? open.get(calls[0]) : only && (only.tool === kept.tool || /\btools\b/.test(only.full || '')) ? only : null;
  const subject = c ? c.subject : null;
  // (one that has come back as still running has handed the turn back: see take)
  const cells = new Set(f.cells.values());
  const yielded = calls.length ? calls.some((id) => cells.has(id)) : cells.size > 0;
  f.awaited = { calls: new Set(calls), tool: kept.tool, subject, text: null, yielded, at: kept.since, before: null, since: null };
  const request = { tool_name: kept.tool, tool_subject: subject, tool_input: c && c.full ? { command: c.full } : {} };
  return ['PermissionRequest', Object.assign({ cwd: f.meta ? f.meta.cwd : undefined }, agentFields(f), request)];
}

// A session remembered from before the widget was last shut has its history
// read over again when it is found, and the history says once more that its
// last turn ended. That is news only if the turn ended after the last that
// was known of the session; otherwise the session is as it was left, looked
// at or not.
//   unreadAt  the mark the history has left: when a turn ended, or null
//   was       { unreadAt, lastEvent } as the session was remembered, or null
function markAfterHistory(unreadAt, was) {
  if (!was || !unreadAt) return unreadAt;
  return unreadAt > was.lastEvent ? unreadAt : was.unreadAt;
}

// The latest that what an event tells of can have been written down, going by
// the time its line gives. A session taken off the widget is put back by
// what was written after that (lib/dismiss.js), and a line is read up to some
// seconds after it was written, so it is this that is gone by, and not when
// it was read. (When a turn began is written in whole seconds: it may have
// been most of a second later.)
const writtenBy = (event, at) => (event === 'UserPromptSubmit' ? at + 999 : at);

// A subagent's thread stays open when its work is done, and its history is
// read over too when it is found. One still at work is its session's subagent.
// One whose work is over is nobody's news: taken as it comes, its beginning
// would put a finished session back to work and its end would finish it
// again, as new. But for one case: it ended after all that was known of the
// session, with the session's own turn over before it, so that the turn,
// which waited for it, ended while nobody was looking.
//   f      the subagent's follower, with its history taken
//   above  the follower of its session's own thread, or null when that is not followed
//   known  of the session: { left, lastEvent }. left: when it was last heard
//          from before any of its history was read (0 for one first met in
//          its history, where nothing is news); lastEvent: and as of now
function agentTells(f, above, known) {
  if (f.turn) return true;
  if (!above || above.turn || !known || !known.left || !f.endedAt) return false;
  return f.endedAt > Math.max(known.left, known.lastEvent || 0, above.endedAt || 0);
}

module.exports = { LOOK_MS, LOOK_LATER_MS, follower, take, canOffer, asked, answered, requestOf, isAgent, isSession, isScript, sessionOf, endsSeen, worksAlone, runsSince, askedThere, lookAgainIn, waitKept, waitsKept, askedStill, markAfterHistory, writtenBy, agentTells };
