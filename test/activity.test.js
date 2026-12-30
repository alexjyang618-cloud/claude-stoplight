const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const activity = require('../lib/activity');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 10, 29, 12);

// a reply as Claude Code writes it down: usage [sent, received, cache written, cache read]
function reply(id, agoMs, usage, session = 'sess-a', extra = {}) {
  return JSON.stringify(
    Object.assign(
      {
        type: 'assistant',
        sessionId: session,
        uuid: `uuid-${id}-${Math.random()}`,
        requestId: `req-${id}`,
        timestamp: new Date(NOW - agoMs).toISOString(),
        message: {
          id: `msg_${id}`,
          role: 'assistant',
          content: [{ type: 'text', text: 'it says "usage" here too' }],
          usage: {
            input_tokens: usage[0],
            output_tokens: usage[1],
            cache_creation_input_tokens: usage[2],
            cache_read_input_tokens: usage[3],
          },
        },
      },
      extra
    )
  );
}
const prompt = (text) => JSON.stringify({ type: 'user', sessionId: 'sess-a', timestamp: new Date(NOW).toISOString(), message: { role: 'user', content: text } });

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-activity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(root, rel, lines, { mtime = NOW, end = '\n' } = {}) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join('\n') + end);
  fs.utimesSync(file, mtime / 1000, mtime / 1000);
  return file;
}

const windows = (state) => Object.fromEntries(activity.summary(state, NOW).windows.map((w) => [w.key, w]));

test('a line of a transcript: only a reply with usage counts', () => {
  const e = activity.entryOf(JSON.parse(reply('1', HOUR, [10, 20, 30, 40])));
  assert.deepEqual(e.tokens, [10, 20, 30, 40]);
  assert.equal(e.at, NOW - HOUR);
  assert.equal(e.session, 'sess-a');
  assert.equal(activity.entryOf(JSON.parse(prompt('hello'))), null);
  assert.equal(activity.entryOf(JSON.parse(reply('2', HOUR, [0, 0, 0, 0]))), null); // never sent to the API
  assert.equal(activity.entryOf({ type: 'assistant', message: { usage: { input_tokens: 5 } } }), null); // no time
  assert.equal(activity.entryOf(null), null);
  // the same reply has the same key wherever it is written down
  const again = activity.entryOf(JSON.parse(reply('1', 2 * HOUR, [1, 1, 1, 1], 'sess-b')));
  assert.equal(again.key, e.key);
  assert.notEqual(activity.entryOf(JSON.parse(reply('3', HOUR, [10, 20, 30, 40]))).key, e.key);
});

test('tokens and sessions over the last day, week and 30 days', async (t) => {
  const root = scratch(t);
  put(root, 'C--dev-alpha/a.jsonl', [
    prompt('do the thing'),
    reply('a1', HOUR, [100, 200, 300, 400]),
    reply('a2', 3 * DAY, [1000, 0, 0, 0]),
    reply('a3', 20 * DAY, [50000, 0, 0, 0]),
    reply('a4', 31 * DAY, [7, 7, 7, 7]), // older than any window
  ]);
  put(root, 'C--dev-beta/b.jsonl', [reply('b1', 2 * DAY, [0, 0, 0, 5000], 'sess-b')]);
  // a subagent's transcript belongs to the session that started it
  put(root, 'C--dev-alpha/a/subagents/agent-1.jsonl', [reply('s1', 2 * HOUR, [1, 2, 3, 4])]);
  const state = activity.createState();
  assert.equal(activity.summary(state, NOW).ready, false);
  const r = await activity.refresh(state, { root, now: NOW });
  assert.equal(r.changed, true);
  assert.equal(r.files, 3);
  const w = windows(state);
  assert.equal(w['24h'].tokens, 1010);
  assert.deepEqual([w['24h'].input, w['24h'].output, w['24h'].cacheWrite, w['24h'].cacheRead], [101, 202, 303, 404]);
  assert.equal(w['24h'].sessions, 1);
  assert.equal(w['7d'].tokens, 1010 + 1000 + 5000);
  assert.equal(w['7d'].sessions, 2);
  assert.equal(w['30d'].tokens, 1010 + 1000 + 5000 + 50000);
  assert.equal(w['30d'].sessions, 2);
  assert.equal(activity.summary(state, NOW).ready, true);
});

test('a reply written down more than once is counted once', async (t) => {
  const root = scratch(t);
  // once per block of its content, the last line with its final counts
  put(root, 'p/a.jsonl', [reply('x', HOUR, [10, 1, 0, 0]), reply('x', HOUR, [10, 5, 0, 0]), reply('x', HOUR, [10, 90, 0, 0])]);
  // and again in the transcript of a session resumed from it
  put(root, 'p/b.jsonl', [reply('x', HOUR, [10, 90, 0, 0], 'sess-b'), reply('y', HOUR, [1, 1, 0, 0], 'sess-b')]);
  const state = activity.createState();
  await activity.refresh(state, { root, now: NOW });
  const w = windows(state);
  assert.equal(w['24h'].tokens, 100 + 2);
  assert.equal(w['24h'].sessions, 2);
});

test('a transcript is read once, and then only what has been added to it', async (t) => {
  const root = scratch(t);
  const file = put(root, 'p/a.jsonl', [reply('1', 2 * HOUR, [100, 0, 0, 0])]);
  const state = activity.createState();
  let r = await activity.refresh(state, { root, now: NOW });
  const first = r.read;
  assert.equal(first, fs.statSync(file).size);
  r = await activity.refresh(state, { root, now: NOW });
  assert.deepEqual([r.changed, r.read], [false, 0]); // untouched: not opened

  const more = `${reply('2', HOUR, [0, 50, 0, 0])}\n`;
  fs.appendFileSync(file, more);
  r = await activity.refresh(state, { root, now: NOW });
  assert.deepEqual([r.changed, r.read], [true, Buffer.byteLength(more)]);
  assert.equal(windows(state)['24h'].tokens, 150);
});

test('a line still being written is left for the next reading', async (t) => {
  const root = scratch(t);
  const whole = reply('2', HOUR, [0, 0, 0, 70]);
  const file = put(root, 'p/a.jsonl', [reply('1', HOUR, [5, 0, 0, 0]), whole.slice(0, 80)], { end: '' });
  const state = activity.createState();
  await activity.refresh(state, { root, now: NOW });
  assert.equal(windows(state)['24h'].tokens, 5);
  fs.appendFileSync(file, `${whole.slice(80)}\n`);
  await activity.refresh(state, { root, now: NOW });
  assert.equal(windows(state)['24h'].tokens, 75);
  // a whole last line counts without a newline after it, and only once
  fs.appendFileSync(file, reply('3', HOUR, [1, 0, 0, 0]));
  await activity.refresh(state, { root, now: NOW });
  assert.equal(windows(state)['24h'].tokens, 76);
  fs.appendFileSync(file, `\n${reply('4', HOUR, [1, 0, 0, 0])}\n`);
  await activity.refresh(state, { root, now: NOW });
  assert.equal(windows(state)['24h'].tokens, 77);
});

test('transcripts that are old, gone or rewritten', async (t) => {
  const root = scratch(t);
  put(root, 'p/old.jsonl', [reply('o', 40 * DAY, [9, 9, 9, 9])], { mtime: NOW - 40 * DAY });
  const gone = put(root, 'p/gone.jsonl', [reply('g', HOUR, [100, 0, 0, 0], 'sess-g')]);
  const rewritten = put(root, 'p/re.jsonl', [reply('r1', HOUR, [1000, 0, 0, 0]), reply('r2', HOUR, [1000, 0, 0, 0])]);
  put(root, 'p/notes.txt', ['not a transcript']);
  const state = activity.createState();
  let r = await activity.refresh(state, { root, now: NOW });
  assert.equal(r.files, 2); // the old one is never opened
  assert.equal(windows(state)['30d'].tokens, 2100);

  fs.rmSync(gone);
  put(root, 'p/re.jsonl', [reply('r3', HOUR, [7, 0, 0, 0])]);
  assert.ok(fs.statSync(rewritten).size < state.files[rewritten].offset);
  r = await activity.refresh(state, { root, now: NOW });
  assert.equal(r.changed, true);
  assert.equal(windows(state)['30d'].tokens, 7);
  assert.equal(windows(state)['30d'].sessions, 1);

  // a reply slips out of the books once it is older than every window
  const aging = put(root, 'p/aging.jsonl', [reply('n1', 29 * DAY, [3, 0, 0, 0]), reply('n2', HOUR, [4, 0, 0, 0])]);
  await activity.refresh(state, { root, now: NOW });
  assert.equal(state.files[aging].entries.length, 2);
  r = await activity.refresh(state, { root, now: NOW + 2 * DAY });
  assert.equal(r.changed, true);
  assert.equal(state.files[aging].entries.length, 1);
});

test('no transcripts at all', async (t) => {
  const state = activity.createState();
  const r = await activity.refresh(state, { root: path.join(scratch(t), 'nowhere'), now: NOW });
  assert.deepEqual(r, { changed: false, files: 0, read: 0 });
  const s = activity.summary(state, NOW);
  assert.equal(s.ready, true);
  assert.deepEqual(
    s.windows.map((w) => [w.key, w.tokens, w.sessions]),
    [
      ['24h', 0, 0],
      ['7d', 0, 0],
      ['30d', 0, 0],
    ]
  );
});

test('the books survive a restart, and bad ones are read again', async (t) => {
  const root = scratch(t);
  put(root, 'p/a.jsonl', [reply('1', HOUR, [100, 20, 3, 4000])]);
  const state = activity.createState();
  await activity.refresh(state, { root, now: NOW });
  const saved = JSON.parse(JSON.stringify(activity.serialize(state)));
  const back = activity.restore(saved, NOW + MIN);
  assert.deepEqual(windows(back), windows(state));
  const r = await activity.refresh(back, { root, now: NOW + MIN });
  assert.deepEqual([r.changed, r.read], [false, 0]);

  assert.deepEqual(activity.restore(null, NOW).files, {});
  assert.deepEqual(activity.restore({ version: 99, files: saved.files }, NOW).files, {});
  const file = Object.keys(saved.files)[0];
  saved.files[file].entries[0][2] = 'lots';
  const partial = activity.restore(saved, NOW);
  assert.deepEqual(partial.files, {});
  await activity.refresh(partial, { root, now: NOW });
  assert.equal(windows(partial)['24h'].tokens, 4123);
});

// days that start at midnight UTC, so these do not depend on where the tests run
const utcDay = (ms) => Math.floor(ms / DAY) * DAY;
const model = (id) => ({ message: { id: `msg_${Math.random()}`, model: id, usage: { input_tokens: 1 } } });
// a reply that names its model, with all its tokens sent
function by(id, modelId, tokens, { ago = HOUR, session = 'sess-a', extra = {} } = {}) {
  const line = JSON.parse(reply(id, ago, [tokens, 0, 0, 0], session, extra));
  line.message.model = modelId;
  return JSON.stringify(line);
}
const read = async (root, state = activity.createState()) => {
  await activity.refresh(state, { root, now: NOW });
  return state;
};
const sum = (state, dayStart = utcDay) => activity.summary(state, NOW, { dayStart });

test('books written by the old version are thrown away and every transcript read again', async (t) => {
  const root = scratch(t);
  const file = put(root, 'p/a.jsonl', [reply('1', HOUR, [100, 0, 0, 0])]);
  const st = fs.statSync(file);
  const old = {
    version: 1,
    scannedAt: NOW - HOUR,
    files: { [file]: { size: st.size, mtimeMs: st.mtimeMs, offset: st.size, sessions: ['sess-a'], entries: [['k', 1, 1, 1, 1, 1, 0]] } },
  };
  const state = activity.restore(old, NOW);
  assert.deepEqual(state, activity.createState());
  const r = await activity.refresh(state, { root, now: NOW });
  assert.equal(r.read, st.size);
  assert.equal(activity.serialize(state).version, 2);
});

test('the model and the folder of a reply are taken down', async (t) => {
  const e = activity.entryOf(JSON.parse(by('1', 'claude-opus-5-6', 1, { extra: { cwd: 'C:\\dev\\alpha' } })));
  assert.equal(e.model, 'claude-opus-5-6');
  assert.equal(e.cwd, 'C:\\dev\\alpha');
  const bare = activity.entryOf(JSON.parse(reply('2', HOUR, [1, 0, 0, 0])));
  assert.deepEqual([bare.model, bare.cwd], ['', '']);
  assert.equal(activity.entryOf({ type: 'assistant', timestamp: new Date(NOW).toISOString(), ...model('<synthetic>') }).model, '');
  assert.equal(activity.entryOf({ type: 'assistant', timestamp: new Date(NOW).toISOString(), cwd: 7, ...model(7) }).model, '');

  const root = scratch(t);
  const file = put(root, 'p/a.jsonl', [
    by('a', 'claude-opus-5-6', 1, { extra: { cwd: 'C:\\dev\\alpha' } }),
    by('b', '<synthetic>', 1, { extra: { cwd: 'C:\\dev\\alpha\\deeper' } }),
  ]);
  const rec = (await read(root)).files[file];
  assert.deepEqual(rec.models, ['claude-opus-5-6', '']);
  assert.equal(rec.cwd, 'C:\\dev\\alpha'); // the first one seen, and kept
  assert.deepEqual(rec.entries.map((row) => [row.length, row[7]]), [[8, 0], [8, 1]]);
});

test('a sidechain does not say which folder a transcript is in', async (t) => {
  const root = scratch(t);
  const file = put(root, 'p/a.jsonl', [
    by('s', 'claude-opus-5-6', 1, { extra: { isSidechain: true, cwd: 'C:\\dev\\elsewhere' } }),
    by('m', 'claude-opus-5-6', 1, { extra: { cwd: 'C:\\dev\\alpha' } }),
  ]);
  assert.equal((await read(root)).files[file].cwd, 'C:\\dev\\alpha');
});

test('the last 14 days one by one, and today', async (t) => {
  const root = scratch(t);
  const midnight = 12 * HOUR; // how long ago today began
  put(root, 'p/a.jsonl', [
    reply('now', HOUR, [1, 0, 0, 0]),
    reply('start', midnight, [10, 0, 0, 0]), // exactly at today's start
    reply('before', midnight + MIN, [100, 0, 0, 0], 'sess-b'),
    reply('far', midnight + 13 * DAY, [1000, 0, 0, 0]), // the first of the 14
    reply('gone', midnight + 13 * DAY + MIN, [5000, 0, 0, 0]),
  ]);
  put(root, 'p/b.jsonl', [reply('now', HOUR, [1, 0, 0, 0]), reply('more', HOUR, [2, 0, 0, 0], 'sess-c')]);
  const state = await read(root);
  const s = sum(state);
  assert.equal(s.days.length, 14);
  assert.deepEqual(s.days.map((d) => d.at), Array.from({ length: 14 }, (_, i) => utcDay(NOW) - (13 - i) * DAY));
  assert.deepEqual(s.days.map((d) => d.tokens), [1000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 13]);
  assert.deepEqual(s.today, { tokens: 13, sessions: 2 });

  // days that begin at six in the morning, one of them 23 hours long
  const six = utcDay(NOW) + 6 * HOUR;
  const starts = [six, six - 23 * HOUR];
  while (starts.length < 15) starts.push(starts[starts.length - 1] - DAY);
  const custom = sum(state, (ms) => starts.find((at) => at <= ms));
  assert.deepEqual(custom.days.map((d) => d.at), starts.slice(0, 14).reverse());
  assert.deepEqual(custom.today, { tokens: 3, sessions: 2 }); // the reply at midnight was yesterday's
  assert.equal(custom.days[12].tokens, 10 + 100);
});

test('days start at local midnight unless told otherwise', () => {
  const days = activity.summary(activity.createState(), NOW).days;
  const today = new Date(NOW);
  days.forEach((d, i) => {
    assert.equal(d.at, new Date(today.getFullYear(), today.getMonth(), today.getDate() - 13 + i).getTime());
    assert.equal(d.tokens, 0);
  });
});

test('models over the last 7 days, by the name they go by', async (t) => {
  const root = scratch(t);
  put(root, 'p/a.jsonl', [
    by('1', 'claude-opus-5-6', 50),
    by('2', 'claude-opus-5-6-20261001', 25), // the same model by name
    by('3', 'claude-sonnet-5-6', 100),
    by('4', '<synthetic>', 5),
    by('5', 'claude-haiku-5-5', 900, { ago: 8 * DAY }),
  ]);
  put(root, 'p/b.jsonl', [by('3', 'claude-sonnet-5-6', 100)]);
  const state = await read(root);
  assert.deepEqual(sum(state).models, [
    { name: 'Sonnet 5.6', tokens: 100 },
    { name: 'Opus 5.6', tokens: 75 },
    { name: 'Unknown', tokens: 5 },
  ]);

  // a fourth still has its own line; a fifth folds the smallest together
  put(root, 'p/c.jsonl', [by('6', 'claude-haiku-5-5', 60)]);
  await read(root, state);
  assert.deepEqual(sum(state).models.map((m) => m.name), ['Sonnet 5.6', 'Opus 5.6', 'Haiku 5.5', 'Unknown']);
  put(root, 'p/d.jsonl', [by('7', 'claude-fable-5-2', 1)]);
  await read(root, state);
  assert.deepEqual(sum(state).models, [
    { name: 'Sonnet 5.6', tokens: 100 },
    { name: 'Opus 5.6', tokens: 75 },
    { name: 'Haiku 5.5', tokens: 60 },
    { name: 'Other', tokens: 6 },
  ]);
});

test('the folders that used most over the last 7 days', async (t) => {
  const root = scratch(t);
  const at = (cwd, extra = {}) => ({ extra: { cwd, ...extra } });
  put(root, 'projects/C--dev-alpha/a.jsonl', [by('a', 'm', 100, at('C:\\dev\\Alpha'))]);
  put(root, 'projects/C--dev-alpha/b.jsonl', [by('b', 'm', 50, { session: 'sess-b', ...at('c:\\dev\\alpha') })]);
  put(root, 'projects/-home-beta/c.jsonl', [by('c', 'm', 120, { session: 'sess-c', ...at('/home/beta') })]);
  put(root, 'projects/C--dev-gamma/d.jsonl', [by('d', 'm', 80, { session: 'sess-d' })]); // names no folder
  put(root, 'projects/C--dev-delta/e.jsonl', [by('e', 'm', 70, at('C:\\dev\\delta'))]);
  put(root, 'projects/C--dev-small/f.jsonl', [by('f', 'm', 1, at('C:\\dev\\small'))]);
  put(root, 'projects/C--dev-old/g.jsonl', [by('g', 'm', 9000, { ago: 8 * DAY, ...at('C:\\dev\\old') })]);
  const state = await read(root);
  assert.deepEqual(sum(state).projects, [
    { name: 'Alpha', cwd: 'C:\\dev\\Alpha', tokens: 150, sessions: 2 },
    { name: 'beta', cwd: '/home/beta', tokens: 120, sessions: 1 },
    { name: 'C--dev-gamma', cwd: '', tokens: 80, sessions: 1 },
    { name: 'delta', cwd: 'C:\\dev\\delta', tokens: 70, sessions: 1 },
  ]);
});

test("a subagent's replies belong to the folder of the session that started it", async (t) => {
  const root = scratch(t);
  const side = { extra: { isSidechain: true, cwd: 'C:\\dev\\alpha\\worktree' } };
  put(root, 'projects/C--dev-alpha/s1.jsonl', [by('m', 'm', 10, { extra: { cwd: 'C:\\dev\\alpha' } })]);
  put(root, 'projects/C--dev-alpha/s1/subagents/agent-1.jsonl', [by('s', 'm', 5, side)]);
  put(root, 'projects/C--dev-alpha/s1/subagents/workflows/wf_1/agent-2.jsonl', [by('w', 'm', 2, side)]);
  // with its session's transcript not on the books, the name it was filed under
  put(root, 'projects/C--dev-beta/s2/subagents/agent-3.jsonl', [by('o', 'm', 1, side)]);
  assert.deepEqual(sum(await read(path.join(root, 'projects'))).projects, [
    { name: 'alpha', cwd: 'C:\\dev\\alpha', tokens: 17, sessions: 1 },
    { name: 'C--dev-beta', cwd: '', tokens: 1, sessions: 1 },
  ]);
});

test('what each session has used, a reply counted once', async (t) => {
  const root = scratch(t);
  put(root, 'p/a.jsonl', [reply('1', 20 * DAY, [1, 2, 3, 4]), reply('2', HOUR, [100, 0, 0, 0])]);
  // resumed: the first session's reply is written down again
  put(root, 'p/b.jsonl', [reply('2', HOUR, [100, 0, 0, 0]), reply('3', 2 * HOUR, [7, 0, 0, 0], 'sess-b')]);
  put(root, 'p/c.jsonl', [reply('4', HOUR, [9, 0, 0, 0], 'sess-c')]);
  const state = await read(root);
  const totals = activity.sessionTotals(state, new Set(['sess-a', 'sess-b', 'sess-none']).values());
  assert.deepEqual([...totals], [
    ['sess-a', { tokens: 110, replies: 2, firstAt: NOW - 20 * DAY }],
    ['sess-b', { tokens: 7, replies: 1, firstAt: NOW - 2 * HOUR }],
  ]);
  assert.equal(activity.sessionTotals(state, []).size, 0);
});

test('saved books of the new shape are taken back, and malformed ones are not', async (t) => {
  const root = scratch(t);
  const file = put(root, 'p/a.jsonl', [by('1', 'claude-opus-5-6', 5, { extra: { cwd: 'C:\\dev\\alpha' } })]);
  const state = await read(root);
  const saved = JSON.stringify(activity.serialize(state));
  const good = activity.restore(JSON.parse(saved), NOW);
  assert.deepEqual(good.files, state.files);
  assert.deepEqual(sum(good), sum(state));
  const spoils = [
    (r) => r.entries[0].pop(),
    (r) => r.entries[0].push(0),
    (r) => (r.entries[0][7] = 1),
    (r) => (r.entries[0][7] = -1),
    (r) => delete r.models,
    (r) => (r.models = [5]),
    (r) => delete r.cwd,
    (r) => (r.cwd = null),
  ];
  for (const spoil of spoils) {
    const bad = JSON.parse(saved);
    spoil(bad.files[file]);
    assert.deepEqual(activity.restore(bad, NOW).files, {}, String(spoil));
  }
});
