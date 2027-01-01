// Claude Code's cloud sessions (Claude Code on the web): how the list is asked
// for, and how the answer is read. When it is asked for is lib/cloud.js.
//
// The list is what Claude Code itself reads for `claude --teleport`, and the
// Claude app for its Code tab:
//
//   GET https://api.anthropic.com/v1/code/sessions?limit=100&statuses=active
//
// with the Claude Code sign-in from .credentials.json, which carries the
// scope for it. One request answers with every session that has not been
// archived, newest first, and that one page is all that is ever read: no
// second page, and never a request for one session. It is undocumented, and
// it says nothing of any limit, so how seldom it is asked is decided as if it
// had a strict one.
//
// A row says where the session runs. One that runs on a computer of the
// user's and is only steered from elsewhere ("bridge": Remote Control) is not
// a cloud session: if the computer is this one, its hooks have told of it
// already.
//
// Nothing here touches the network: main.js sends what `request` gives.

const URL_LIST = 'https://api.anthropic.com/v1/code/sessions?limit=100&statuses=active';
const BETA = 'ccr-byoc-2025-07-29';
const PAGE = 'https://claude.ai/code/';

const nonBlank = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);

// What to send: { url, headers }. `org` is the organisation the sign-in is
// for, when the credentials name one.
function request({ token, org, version }) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'anthropic-version': '2023-06-01',
    'anthropic-beta': BETA,
    'User-Agent': `telltale/${version || '0'}`,
  };
  if (nonBlank(org) && /^[\w-]{1,64}$/.test(org)) headers['x-organization-uuid'] = org;
  return { url: URL_LIST, headers };
}

// The organisation a sign-in is for, from Claude Code's credentials.
function orgOf(json) {
  const o = object(object(json).claudeAiOauth);
  return nonBlank(o.organizationUuid);
}

// "owner/repo" from a git address, whichever way it is written.
function repoOf(url) {
  const m = /[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(url || ''));
  return m ? m[1] : null;
}

// Where it is working: the repository, and the branch it is on there.
function whereOf(r) {
  const config = object(r.config);
  const meta = object(r.external_metadata);
  let repo = null;
  let branch = null;
  for (const o of list(config.outcomes)) {
    const git = object(object(o).git_info);
    repo = repo || nonBlank(git.repo);
    branch = branch || nonBlank(list(git.branches)[0]);
  }
  for (const source of list(config.sources)) repo = repo || repoOf(object(object(source).git_repository).url || object(source).url);
  const shown = object(meta.display_repository);
  if (!repo && nonBlank(shown.owner) && nonBlank(shown.repo)) repo = `${shown.owner.trim()}/${shown.repo.trim()}`;
  const current = object(meta.current_branches);
  branch = nonBlank(current[repo]) || nonBlank(Object.values(current)[0]) || branch;
  return { repo, branch };
}

// The page a session is opened at, as Claude Code itself gives it ("View:
// https://claude.ai/code/session_..."). The list names a session cse_..., and
// the page session_..., with the same letters after.
function pageOf(id) {
  return `${PAGE}${id.startsWith('cse_') ? `session_${id.slice(4)}` : id}`;
}

// How the session stands. The service says it more than one way, and not
// every answer has every one: the plainest is gone by first.
function stateOf(r) {
  const meta = object(r.external_metadata);
  const summary = object(meta.post_turn_summary);
  const bucket = nonBlank(r.status_bucket);
  const worker = nonBlank(r.worker_status);
  const category = nonBlank(summary.status_category);
  if (r.status === 'failed' || bucket === 'failed') return 'failed';
  if (worker === 'running' || bucket === 'working') return 'working';
  if (worker === 'requires_action' || bucket === 'blocked') return 'waiting';
  if (bucket === 'completed' || bucket === 'review_ready') return 'finished';
  // (no word for it as a whole: what its last turn came to)
  if (category === 'need_input' || category === 'blocked' || category === 'waiting') return 'waiting';
  if (category === 'failed') return 'failed';
  if (category === 'completed' || category === 'review_ready') return 'finished';
  return 'idle';
}

// The rows of an answer, in the shape lib/cloud.js keeps. What is not a cloud
// session of the user's own making is left out: one that runs on a computer
// of theirs, one that has been archived, and the runs of a scheduled task.
function rows(json) {
  // (an answer with no list in it is not an answer with nothing in the list)
  if (!Array.isArray(object(json).data)) return null;
  const out = [];
  for (const r of json.data) {
    if (!r || typeof r !== 'object') continue;
    const id = nonBlank(r.id);
    if (!id || !/^[\w-]{1,100}$/.test(id)) continue;
    // (one that is said to have failed is not one put away: it is shown as
    // having stopped, which stateOf reads from the same word)
    if (r.environment_kind === 'bridge' || (r.status && r.status !== 'active' && r.status !== 'failed') || r.trigger_id) continue;
    const meta = object(r.external_metadata);
    const summary = object(meta.post_turn_summary);
    const state = stateOf(r);
    const at = r.last_event_at || r.updated_at || r.created_at;
    const line = nonBlank(r.status_line);
    const detail = nonBlank(summary.status_detail);
    out.push(
      Object.assign(whereOf(r), {
        id,
        title: nonBlank(r.title),
        state,
        at,
        // (How long it has waited is counted from when it asked. Where that is
        // not said, as it is not of one held for leave, no time is put in its
        // place: the time of its last event moves while it waits, and each
        // move would read as another wait. lib/cloud.js counts such a one
        // from when it was first seen to wait.)
        since: state === 'waiting' ? object(meta.open_ask).asked_at || null : null,
        subject: state === 'waiting' ? nonBlank(summary.needs_action) || detail || line : state === 'working' ? line : null,
        said: state === 'finished' || state === 'failed' ? detail || line : null,
        failure: state === 'failed' ? 'stopped' : null,
        // (held at something it needs leave for, and has asked nothing)
        wants: state === 'waiting' && r.worker_status === 'requires_action' && !meta.open_ask ? 'permission' : null,
        url: pageOf(id),
        model: nonBlank(object(r.config).model),
        unread: r.unread === true,
      })
    );
  }
  return out;
}

module.exports = { URL_LIST, BETA, PAGE, request, orgOf, repoOf, pageOf, stateOf, rows };
