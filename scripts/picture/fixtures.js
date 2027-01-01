// Made-up states for the widget's page, in the shapes main.js sends them.
// Every time in them is counted from `now`, so a picture reads the same
// whenever it is taken. Nothing here is from a real session.
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const startOfDay = (ms) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

function days(now, tokens) {
  const out = [];
  let at = startOfDay(now);
  for (let i = tokens.length - 1; i >= 0; i--) {
    out.unshift({ at, tokens: tokens[i] });
    at = startOfDay(at - 1);
  }
  return out;
}

const windows = (a, b, c) => [
  { key: '24h', tokens: a[0], sessions: a[1] },
  { key: '7d', tokens: b[0], sessions: b[1] },
  { key: '30d', tokens: c[0], sessions: c[1] },
];

function session(now, o) {
  return Object.assign(
    {
      id: `s-${o.label}`,
      provider: 'claude',
      state: 'ready',
      rank: 3,
      since: now - 40 * 1000,
      lastEvent: now - 40 * 1000,
      cwd: `C:\\Users\\sam\\dev\\${o.label}`,
      stopped: false,
      tool: null,
      subject: null,
      full: null,
      toolSince: null,
      wait: null,
      agents: [],
      bg: null,
      bgSince: null,
      failure: null,
      asked: null,
      said: null,
      turnMs: null,
      mode: null,
      compacting: false,
      compactingSince: null,
      context: null,
      unread: false,
      branch: null,
      tokens: null,
      replies: null,
      cloud: null,
    },
    o
  );
}

// What the two sets of design notes were written about: one quiet session, and
// limits that are all within their pace or a point over it.
function calm(now) {
  const claude = {
    windows: windows([537e6, 22], [825e6, 44], [1.3e9, 67]),
    today: { tokens: 212e6, sessions: 6 },
    days: days(now, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 118e6, 495e6, 212e6]),
    models: [
      { name: 'Fable 5.2', tokens: 532e6 },
      { name: 'Opus 5.6', tokens: 292e6 },
      { name: 'Haiku 5.5', tokens: 1.2e6 },
    ],
    projects: [
      { name: 'claude-stoplight', cwd: 'C:\\Users\\sam\\claude-stoplight', tokens: 610e6, sessions: 30 },
      { name: 'Home', cwd: 'C:\\Users\\sam', tokens: 215e6, sessions: 14 },
    ],
  };
  const codex = {
    windows: windows([18e6, 2], [92e6, 9], [140e6, 15]),
    today: { tokens: 9e6, sessions: 1 },
    days: days(now, [0, 0, 0, 0, 0, 0, 0, 12e6, 0, 30e6, 21e6, 2e6, 18e6, 9e6]),
    models: [{ name: 'GPT-6.3 Astra', tokens: 92e6 }],
    projects: [{ name: 'claude-stoplight', cwd: 'C:\\Users\\sam\\claude-stoplight', tokens: 92e6, sessions: 9 }],
  };
  return {
    state: {
      lamp: 'ready',
      agents: ['claude', 'codex'],
      found: ['claude', 'codex'],
      sessions: [
        session(now, {
          label: 'Home',
          cwd: 'C:\\Users\\sam',
          since: now - 40 * 1000,
          asked: 'What is listening on port 47615, and is it safe to leave it running?',
          said: 'Port 47615 is held by Telltale itself: it is where Claude Code sends its hooks. It only listens on this computer, so it is safe to leave.',
          turnMs: 48 * 1000,
          context: { model: 'Fable 5.2', tokens: 121000, percent: 12 },
          tokens: 1.2e6,
        }),
      ],
    },
    usage: {
      providers: [
        {
          id: 'claude',
          name: 'Claude',
          plan: 'Max 5x',
          bars: [
            { key: 'session', label: '5h', percent: 5, resetsAt: now + 26 * MIN, asOf: now - 20 * 1000 },
            { key: 'weekly', label: 'Week', percent: 71, resetsAt: now + 25 * HOUR, asOf: now - 20 * 1000 },
            { key: 'model', label: 'Fable', percent: 56, resetsAt: now + 25 * HOUR, asOf: now - 20 * 1000 },
          ],
        },
        {
          id: 'codex',
          name: 'Codex',
          plan: 'Plus',
          bars: [
            { key: 'session', label: '5h', percent: 0, resetsAt: null, asOf: now - 3 * MIN, windowMs: 5 * HOUR },
            { key: 'weekly', label: 'Week', percent: 9, resetsAt: now + 6 * DAY + 10 * HOUR, asOf: now - 3 * MIN, windowMs: 7 * DAY },
          ],
        },
      ],
    },
    activity: {
      asOf: now,
      ready: true,
      windows: windows([555e6, 24], [917e6, 53], [1.44e9, 82]),
      today: { tokens: 221e6, sessions: 7 },
      days: days(now, [0, 0, 0, 0, 0, 0, 0, 12e6, 0, 30e6, 21e6, 120e6, 513e6, 221e6]),
      models: [...claude.models, ...codex.models].sort((a, b) => b.tokens - a.tokens).slice(0, 4),
      projects: [
        { name: 'claude-stoplight', cwd: 'C:\\Users\\sam\\claude-stoplight', tokens: 702e6, sessions: 39 },
        { name: 'Home', cwd: 'C:\\Users\\sam', tokens: 215e6, sessions: 14 },
      ],
      providers: { claude, codex },
      work: {
        today: { turns: 14, workMs: 100 * MIN, waits: 3, waitMs: 3 * 45 * 1000, errors: 0 },
        week: { turns: 96, workMs: 11 * HOUR + 20 * MIN, waits: 21, waitMs: 21 * 70 * 1000, errors: 2 },
      },
    },
  };
}

// A full house: one session asking, two at work, one finished and not looked
// at, one stopped on an error, one idle with its context nearly full; and
// limits at every level of attention.
function busy(now) {
  const base = calm(now);
  base.state.lamp = 'permission';
  base.state.sessions = [
    session(now, {
      label: 'claude-stoplight',
      state: 'permission',
      rank: 0,
      since: now - 95 * 1000,
      cwd: 'C:\\Users\\sam\\claude-stoplight',
      wait: { kind: 'permission', tool: 'Bash', subject: 'npm run dist -- --publish never', agent: null, ask: 'ask-1', full: 'npm run dist -- --publish never', always: 'Bash(npm run dist:*)', more: false },
      asked: 'Build the installer and check that it still starts.',
      context: { model: 'Fable 5.2', tokens: 412000, percent: 41 },
      tokens: 18.4e6,
      cost: 12.4,
      added: 420,
      removed: 133,
      branch: 'work/3.1.0',
    }),
    session(now, {
      label: 'api-server',
      provider: 'codex',
      state: 'working',
      rank: 2,
      since: now - 4 * MIN - 12 * 1000,
      tool: 'Bash',
      subject: 'cargo test --workspace --no-fail-fast',
      toolSince: now - 70 * 1000,
      agents: [
        { id: 'a1', type: 'worker', what: 'Look at the failing auth tests', since: now - 3 * MIN, tool: 'Read', subject: 'src/auth/token.rs', toolSince: now - 5000, waiting: false },
        { id: 'a2', type: 'worker', what: 'Check the migration order', since: now - 2 * MIN, tool: null, subject: null, toolSince: null, waiting: false },
      ],
      asked: 'Find out why the auth tests fail on CI but pass here.',
      context: { model: 'GPT-6.3 Astra', tokens: 96000, percent: 35 },
      tokens: 6.1e6,
      branch: 'fix/auth-ci',
    }),
    session(now, {
      label: 'docs-site',
      provider: 'codex',
      state: 'working',
      rank: 2,
      since: now - 20 * 1000,
      asked: 'Rewrite the getting started page for the new installer.',
      context: { model: 'GPT-6.2 Sol', tokens: 21000, percent: 8 },
    }),
    session(now, {
      label: 'infra',
      state: 'ready',
      rank: 1,
      since: now - 31 * MIN,
      failure: 'the rate limit was reached',
      unread: true,
      asked: 'Rotate the staging certificates.',
      context: { model: 'Opus 5.6', tokens: 300000, percent: 30 },
    }),
    session(now, {
      label: 'notes',
      state: 'ready',
      rank: 3,
      since: now - 12 * MIN,
      unread: true,
      asked: 'Summarise this week of meeting notes into one page.',
      said: 'Here is the page. Three decisions were made and two are still open: the launch date and who owns the migration.',
      turnMs: 3 * MIN + 10 * 1000,
      context: { model: 'Sonnet 5.6', tokens: 80000, percent: 9 },
      tokens: 2.3e6,
    }),
    session(now, {
      label: 'Home',
      cwd: 'C:\\Users\\sam',
      state: 'ready',
      rank: 3,
      since: now - 2 * HOUR - 5 * MIN,
      asked: 'What is listening on port 47615?',
      said: 'Telltale itself.',
      context: { model: 'Fable 5.2', tokens: 850000, percent: 85 },
      tokens: 31e6,
    }),
  ];
  base.usage.providers[0].bars = [
    { key: 'session', label: '5h', percent: 92, resetsAt: now + 2 * HOUR + 10 * MIN, asOf: now - 20 * 1000 },
    { key: 'weekly', label: 'Week', percent: 100, resetsAt: now + 25 * HOUR, asOf: now - 20 * 1000 },
    { key: 'model', label: 'Fable', percent: 64, resetsAt: now + 25 * HOUR, asOf: now - 20 * 1000 },
  ];
  base.usage.providers[1].bars = [
    { key: 'session', label: '5h', percent: 38, resetsAt: now + 3 * HOUR + 30 * MIN, asOf: now - 60 * 1000, windowMs: 5 * HOUR },
    { key: 'weekly', label: 'Week', percent: 12, resetsAt: now + 5 * DAY, asOf: now - 60 * 1000, windowMs: 7 * DAY },
  ];
  return base;
}

// At work, nothing asked: one agent in the middle of a turn.
function working(now) {
  const base = busy(now);
  base.state.lamp = 'working';
  base.state.sessions = base.state.sessions.filter((s) => s.state === 'working' || s.label === 'Home');
  base.usage = calm(now).usage;
  return base;
}

// A finished turn not yet looked at, and a limit nearly gone.
function done(now) {
  const base = calm(now);
  base.state.sessions[0].unread = true;
  base.state.sessions[0].since = now - 3 * MIN;
  base.usage.providers[0].bars[0] = { key: 'session', label: '5h', percent: 94, resetsAt: now + 90 * MIN, asOf: now - 20 * 1000 };
  return base;
}

// Figures that could not be refreshed for a while.
function stale(now) {
  const base = calm(now);
  for (const b of base.usage.providers[0].bars) b.asOf = now - 42 * MIN;
  return base;
}

// Just installed: nothing running, nothing known.
function empty(now) {
  return {
    state: { lamp: 'off', agents: ['claude'], found: ['claude'], sessions: [] },
    usage: { providers: [] },
    activity: { asOf: now, ready: false, windows: [], providers: {}, work: { today: {}, week: {} } },
  };
}

// Sessions that run in the cloud among ones on this computer: one of Claude
// Code's at work, one of Codex's waiting on the user, and one of Claude
// Code's that has finished and not been looked at.
function cloud(now) {
  const base = calm(now);
  const remote = (o) => session(now, Object.assign({ cwd: null }, o, { id: `cloud:${o.provider || 'claude'}:${o.label}` }));
  base.state.lamp = 'permission';
  base.state.sessions = [
    remote({
      label: 'Fix the flaky auth test',
      provider: 'codex',
      state: 'permission',
      rank: 0,
      since: now - 3 * MIN - 20 * 1000,
      wait: { kind: 'question', tool: null, subject: 'Should the test wait for the token to be renewed, or stub the clock instead?', agent: null, ask: null, full: null, always: null, more: false },
      context: { model: 'GPT-6.3 Astra', percent: null, tokens: null, size: null },
      cloud: { repo: 'sam/api-server', branch: 'codex/flaky-auth' },
    }),
    session(now, {
      label: 'claude-stoplight',
      state: 'working',
      rank: 2,
      since: now - 2 * MIN - 5 * 1000,
      tool: 'Edit',
      subject: 'renderer/app.js',
      toolSince: now - 8000,
      asked: 'Show cloud sessions on the panel.',
      context: { model: 'Fable 5.2', tokens: 240000, percent: 24 },
      branch: 'work/3.3.0',
    }),
    remote({
      label: 'Add a dark mode toggle',
      state: 'working',
      rank: 2,
      since: now - 7 * MIN,
      subject: 'Running the tests',
      context: { model: 'Opus 5.6', percent: null, tokens: null, size: null },
      cloud: { repo: 'sam/docs-site', branch: 'claude/dark-mode' },
    }),
    remote({
      label: 'Upgrade the build to Node 24',
      state: 'ready',
      rank: 3,
      since: now - 14 * MIN,
      unread: true,
      said: 'The build is on Node 24 and the tests pass. One warning from the bundler is left, which was there before.',
      turnMs: 6 * MIN + 30 * 1000,
      context: { model: 'Sonnet 5.6', percent: null, tokens: null, size: null },
      cloud: { repo: 'sam/infra', branch: 'claude/node-24' },
    }),
    session(now, {
      label: 'Home',
      cwd: 'C:\\Users\\sam',
      state: 'ready',
      rank: 4,
      since: now - 40 * MIN,
      asked: 'What is listening on port 47615?',
      said: 'Telltale itself.',
      context: { model: 'Fable 5.2', tokens: 121000, percent: 12 },
      tokens: 1.2e6,
    }),
  ];
  return base;
}

// As many sessions as are asked for (`count`, twelve if it is not said), for
// looking at the lamp's lights: how many there are decides where they stand.
// `mix` says what they are:
//   mixed    (as it is if nothing is said) every colour and shape a light can
//            have: the first asks, a third of them work, the rest are ready;
//            every third is Codex's, and every fourth after the second runs in
//            the cloud
//   urgent   the same, and the first has been asking for six minutes, so the
//            housing is red
//   working  all Claude Code's, all at work: every light breathes
//   ready    all Claude Code's, all ready: one colour, one shape
function crowd(now, { count, mix } = {}) {
  const base = calm(now);
  const n = Math.max(1, Math.floor(Number(count)) || 12);
  const plain = mix === 'working' || mix === 'ready';
  base.state.sessions = Array.from({ length: n }, (_, i) => {
    const state = plain ? mix : i === 0 ? 'permission' : i <= Math.ceil(n / 3) ? 'working' : 'ready';
    const o = { label: `crowd-${i + 1}`, state, rank: { permission: 0, working: 2, ready: 4 }[state], since: now - (i + 1) * 50 * 1000 };
    if (state === 'permission') {
      o.since = now - (mix === 'urgent' ? 6 * MIN : 50 * 1000);
      o.wait = { kind: 'permission', tool: 'Bash', subject: 'npm test', agent: null, ask: null, full: 'npm test', always: null, more: false };
    }
    if (!plain && i % 3 === 1) o.provider = 'codex';
    if (!plain && i % 4 === 2) {
      o.id = `cloud:${o.provider || 'claude'}:${o.label}`;
      o.cwd = null;
      o.cloud = { repo: 'sam/api-server', branch: `work/${i + 1}` };
    }
    return session(now, o);
  });
  base.state.lamp = base.state.sessions[0].state;
  return base;
}

// A limit that is used up, with hours to go until it resets: the line that
// says so, beside the resting lamp.
function spent(now) {
  const base = calm(now);
  base.usage.providers[0].bars[0] = { key: 'session', label: '5h', percent: 100, resetsAt: now + 2 * HOUR + 14 * MIN, asOf: now - 20 * 1000 };
  return base;
}

// The same once that line has been looked at: the timer in its place.
function waiting(now) {
  const base = spent(now);
  base.usage.providers[0].bars[0].looked = true;
  return base;
}

// Only Claude Code is followed, and its plan has one more limit than most.
function solo(now) {
  const base = calm(now);
  base.state.agents = ['claude'];
  base.state.found = ['claude'];
  base.usage.providers = base.usage.providers.slice(0, 1);
  base.usage.providers[0].bars.push({ key: 'spend', label: 'Spend', percent: 24, resetsAt: now + 12 * DAY, asOf: now - 20 * 1000, usedUsd: 12, limitUsd: 50 });
  base.activity = Object.assign({}, base.activity.providers.claude, { asOf: now, ready: true, providers: { claude: base.activity.providers.claude }, work: base.activity.work });
  return base;
}

module.exports = { calm, busy, working, done, stale, spent, waiting, empty, solo, cloud, crowd };
