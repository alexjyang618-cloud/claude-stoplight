const test = require('node:test');
const assert = require('node:assert/strict');
const X = require('../lib/cloud-codex');
const K = require('../lib/cloud');

// Every thread and sign-in here is made up, in the shape the service and Codex give them.
const MIN = 60 * 1000;
const NOW = Date.UTC(2027, 0, 4, 18, 0, 0);
const ID = '01a2ce96-0e9d-89c1-9bbb-5a8042d659c7';
const jwt = (claims) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
const auth = (more, tokens) => Object.assign({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: Object.assign({ access_token: jwt({ exp: (NOW + 60 * MIN) / 1000 }), account_id: 'acct-0001', refresh_token: 'never read' }, tokens) }, more);
const thread = (more) =>
  Object.assign(
    {
      id: ID,
      sessionId: ID,
      name: null,
      preview: '',
      status: { type: 'idle' },
      createdAt: (NOW - 90 * MIN) / 1000,
      updatedAt: (NOW - 30 * MIN) / 1000,
      recencyAt: (NOW - 30 * MIN) / 1000,
      cwd: '/C:\\Users\\me\\Documents\\Codex\\2027-01-04\\tidy-the-build',
      originator: 'codex_work_web',
      source: { custom: 'codex-cloud-agent' },
      model: 'gpt-6.3-astra',
      ephemeral: false,
      gitInfo: null,
      parentThreadId: null,
    },
    more
  );

test('the sign-in is taken only when it is a ChatGPT one that has not run out', () => {
  const c = X.credentials(auth(), NOW);
  assert.equal(c.account, 'acct-0001');
  assert.equal(c.expired, false);
  assert.equal(c.expiresAt, NOW + 60 * MIN);
  assert.equal(X.credentials(auth({}, { access_token: jwt({ exp: (NOW + 30 * 1000) / 1000 }) }), NOW).expired, true);
  // one that does not say when it runs out is not sent
  assert.equal(X.credentials(auth({}, { access_token: 'opaque' }), NOW).expired, true);
  assert.equal(X.credentials(auth({}, { access_token: jwt({}) }), NOW).expired, true);
  assert.equal(X.credentials(auth({ auth_mode: 'apikey' }), NOW), null);
  assert.equal(X.credentials(auth({}, { account_id: null }), NOW), null);
  assert.equal(X.credentials(auth({}, { account_id: 'a b\r\nX: y' }), NOW), null);
  assert.equal(X.credentials({ OPENAI_API_KEY: 'sk-x' }, NOW), null);
  assert.equal(X.credentials(null, NOW), null);
  assert.equal(X.credentials('not json', NOW), null);
});

test('what is sent is one request for the list, to the one host, saying who asks', () => {
  const req = X.request({ token: 'tok', account: 'acct-0001', version: '3.3.0' });
  assert.equal(new URL(req.url).hostname, X.HOST);
  assert.equal(new URL(req.url).pathname, '/v1/threads');
  assert.equal(req.headers.Authorization, 'Bearer tok');
  assert.equal(req.headers['ChatGPT-Account-Id'], 'acct-0001');
  assert.equal(req.headers['User-Agent'], 'telltale/3.3.0');
  assert.equal(req.headers.originator, 'telltale');
});

test('a thread with nothing running is idle, and its turn is over', () => {
  const [r] = X.rows({ data: [thread()] });
  assert.deepEqual(r, {
    id: ID,
    title: 'tidy-the-build',
    state: 'idle',
    over: true,
    at: (NOW - 30 * MIN) / 1000,
    since: null,
    subject: null,
    said: null,
    failure: null,
    wants: null,
    url: `https://chatgpt.com/codex/open-app?codex_thread_id=${ID}&hostId=durable`,
    repo: null,
    branch: null,
    model: 'gpt-6.3-astra',
    unread: false,
  });
  // (the time is in seconds, and is kept in milliseconds)
  assert.equal(K.row(r, NOW).at, NOW - 30 * MIN);
  assert.equal(K.row(r, NOW).over, true);
});

test('how a thread stands is its status, and a flag says it waits on its user', () => {
  const state = (status) => {
    const [r] = X.rows({ data: [thread({ status })] });
    return [r.state, r.over];
  };
  assert.deepEqual(state({ type: 'active', activeFlags: [] }), ['working', false]);
  assert.deepEqual(state({ type: 'active' }), ['working', false]);
  assert.deepEqual(state({ type: 'active', activeFlags: ['waitingOnApproval'] }), ['waiting', false]);
  assert.deepEqual(state({ type: 'active', activeFlags: ['somethingNew', 'waitingOnUserInput'] }), ['waiting', false]);
  assert.deepEqual(state({ type: 'systemError' }), ['failed', false]);
  assert.deepEqual(state({ type: 'notLoaded' }), ['idle', true]);
  // what it waits for: leave to do something, or an answer
  const wants = (activeFlags) => X.rows({ data: [thread({ status: { type: 'active', activeFlags } })] })[0].wants;
  assert.equal(wants(['waitingOnApproval']), 'permission');
  assert.equal(wants(['waitingOnUserInput']), null);
  assert.equal(wants([]), null);
  // a word not known says nothing, and ends nothing
  assert.deepEqual(state({ type: 'somethingNew' }), ['idle', false]);
  assert.deepEqual(state(null), ['idle', false]);
});

test('it is called by its name, else by what it was asked, else by its folder', () => {
  const title = (more) => X.rows({ data: [thread(more)] })[0].title;
  assert.equal(title({ name: 'Tidy the build', preview: 'please tidy' }), 'Tidy the build');
  assert.equal(title({ preview: 'Please tidy the build\nand the tests' }), 'Please tidy the build');
  assert.equal(title({ cwd: '/home/me/app/' }), 'app');
  assert.equal(title({ cwd: null }), null);
  const where = X.rows({ data: [thread({ gitInfo: { branch: 'codex/tidy', originUrl: 'https://github.com/me/app.git', sha: 'abc' } })] })[0];
  assert.deepEqual([where.repo, where.branch], ['me/app', 'codex/tidy']);
});

test('threads that are not kept, or that another thread started, are left out', () => {
  const other = '01a2ce96-0e9d-89c1-9bbb-5a8042d659c8';
  const data = [thread({ ephemeral: true }), thread({ id: other, parentThreadId: ID }), thread({ id: 'not-an-id' }), null, thread({ id: other.toUpperCase() })];
  assert.deepEqual(X.rows({ data }).map((r) => r.id), [other]);
  assert.deepEqual(X.rows({ data: [] }), []);
  // an answer with no list in it is not a list with nothing in it
  assert.equal(X.rows(null), null);
  assert.equal(X.rows({ data: {} }), null);
});

test('seen at work and then idle, a thread has finished; first met idle, it only is', () => {
  const s = K.createState();
  const take = (known, status, at, news) => {
    const [r] = K.onSuccess(s, at, X.rows({ data: [thread({ status, updatedAt: (at - MIN) / 1000 })] }));
    return K.take(known, r, { provider: 'codex', now: at, news });
  };
  const first = take(null, { type: 'idle' }, NOW, false);
  assert.equal(first.session.state, 'ready');
  assert.equal(first.session.unreadAt, null);
  const working = take(first.session, { type: 'active', activeFlags: [] }, NOW + 3 * MIN, true);
  assert.equal(working.session.state, 'working');
  const done = take(working.session, { type: 'idle' }, NOW + 6 * MIN, true);
  assert.equal(done.session.state, 'ready');
  assert.equal(done.session.unreadAt, NOW + 6 * MIN);
  assert.equal(done.session.provider, 'codex');
});
