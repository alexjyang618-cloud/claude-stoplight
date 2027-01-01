// Codex's cloud sessions: how the list is asked for, and how the answer is
// read. When it is asked for is lib/cloud.js.
//
// Codex on this computer has no way to list them: its app-server knows only
// the threads that are here, and the command that once listed cloud tasks
// (`codex cloud`) was taken out in 0.175. The list is what Codex's own cloud
// mode reads, from the service it reads it from:
//
//   GET https://codex-cloud-backend.chatgpt.com/v1/threads?limit=50&sortKey=updated_at&sortDirection=desc
//
// and that service wants Codex's sign-in. Everywhere else the widget leaves
// that sign-in alone (it asks Codex itself for the usage figures, so as never
// to see it), so this is off until its user turns it on, knowing that: then
// the access token is read from auth.json at the moment of each request, held
// for as long as the request takes, sent to that one host, and never written
// down or renewed. The request is one for the whole list, and never one for a
// single thread: that could load it, or mark it read.
//
// The service says of a thread only whether it is at work, waiting on its
// user, or neither. How a turn ended it does not say (that is on the turn,
// which would be a request for each thread), nor whether its user has looked
// since. So a thread that is "idle" is one whose turn, if it had one, is over
// (`over`), and it is lib/cloud.js that calls one finished when it was seen
// at work before.
//
// Nothing here touches the network or the disk: main.js reads the file and
// sends what `request` gives.

const URL_LIST = 'https://codex-cloud-backend.chatgpt.com/v1/threads?limit=50&sortKey=updated_at&sortDirection=desc';
const HOST = 'codex-cloud-backend.chatgpt.com';
// Where a thread is opened: a page of ChatGPT's that hands it to the Codex app.
const PAGE = 'https://chatgpt.com/codex/open-app';
const MIN = 60 * 1000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const nonBlank = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);

// When a token says it runs out (its `exp`), without checking anything else
// of it: it is Codex's to check, and the service's.
function expiryOf(token) {
  try {
    const claims = JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8'));
    return typeof claims.exp === 'number' && Number.isFinite(claims.exp) && claims.exp > 0 ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

// Codex's sign-in, from its auth.json: { token, account, expiresAt, expired },
// or null when there is none that the cloud service would take (signed out,
// signed in with an API key, or a sign-in kept somewhere else). Codex renews
// the token when it runs; an expired one here means it has not run lately.
function credentials(json, now) {
  const o = object(json);
  const tokens = object(o.tokens);
  const token = nonBlank(tokens.access_token);
  const account = nonBlank(tokens.account_id);
  if (!token || !account || !/^[\w-]{1,80}$/.test(account)) return null;
  if (o.auth_mode && o.auth_mode !== 'chatgpt') return null;
  const expiresAt = expiryOf(token);
  // (one that does not say when it runs out is not sent at all)
  return { token, account, expiresAt, expired: !expiresAt || expiresAt <= now + MIN };
}

// What to send: { url, headers }. It says who is asking, which is not Codex.
function request({ token, account, version }) {
  return {
    url: URL_LIST,
    headers: {
      Authorization: `Bearer ${token}`,
      'ChatGPT-Account-Id': account,
      Accept: 'application/json',
      'User-Agent': `telltale/${version || '0'}`,
      originator: 'telltale',
    },
  };
}

// "owner/repo" from a git address, whichever way it is written.
function repoOf(url) {
  const m = /[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(url || ''));
  return m ? m[1] : null;
}

// What a thread is called: the name it was given, else the start of what it
// was asked, else the folder it works in.
function titleOf(r) {
  const preview = nonBlank(r.preview);
  const folder = nonBlank(r.cwd) ? r.cwd.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() : null;
  return nonBlank(r.name) || (preview ? preview.split(/\r?\n/)[0].trim() : null) || nonBlank(folder);
}

const WAITING = new Set(['waitingOnApproval', 'waitingOnUserInput']);

// The rows of an answer, in the shape lib/cloud.js keeps. Left out: a thread
// that is not kept, and one that another thread started for itself.
function rows(json) {
  // (an answer with no list in it is not an answer with nothing in the list)
  if (!Array.isArray(object(json).data)) return null;
  const out = [];
  for (const r of json.data) {
    if (!r || typeof r !== 'object') continue;
    const id = nonBlank(r.id);
    if (!id || !UUID.test(id) || r.ephemeral === true || nonBlank(r.parentThreadId)) continue;
    const status = object(r.status);
    let state = 'idle';
    if (status.type === 'active') state = list(status.activeFlags).some((flag) => WAITING.has(flag)) ? 'waiting' : 'working';
    else if (status.type === 'systemError') state = 'failed';
    const git = object(r.gitInfo);
    out.push({
      id: id.toLowerCase(),
      title: titleOf(r),
      state,
      // nothing is running in it: a turn it was seen in has ended
      over: status.type === 'idle' || status.type === 'notLoaded',
      at: r.updatedAt || r.recencyAt || r.createdAt,
      since: null,
      subject: null,
      said: null,
      failure: state === 'failed' ? 'stopped' : null,
      // (leave to do something, or an answer to a question)
      wants: state === 'waiting' && list(status.activeFlags).includes('waitingOnApproval') ? 'permission' : null,
      url: `${PAGE}?codex_thread_id=${encodeURIComponent(id.toLowerCase())}&hostId=durable`,
      repo: repoOf(git.originUrl),
      branch: nonBlank(git.branch),
      model: nonBlank(r.model),
      unread: false,
    });
  }
  return out;
}

module.exports = { URL_LIST, HOST, PAGE, expiryOf, credentials, request, repoOf, titleOf, rows };
