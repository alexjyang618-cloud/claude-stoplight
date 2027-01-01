const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-activity-'));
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
  assert.equal(activity.serialize(state).version, 3);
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

// books of these replies whose lists count how often they are gone through
function watched(files) {
  const state = activity.createState();
  let walks = 0;
  for (const [file, rec] of Object.entries(files)) {
    const { entries, ...rest } = rec;
    state.files[file] = Object.defineProperty(rest, 'entries', { enumerable: true, get: () => (walks++, entries) });
  }
  return { state, walks: () => walks };
}

test('with no session to be told of, no reply is gone through', async (t) => {
  const root = scratch(t);
  put(root, 'p/a.jsonl', [reply('1', HOUR, [1, 0, 0, 0])]);
  const books = watched((await read(root)).files);
  assert.equal(activity.sessionTotals(books.state, []).size, 0);
  assert.equal(books.walks(), 0);
  assert.equal(activity.sessionTotals(books.state, ['sess-a']).size, 1);
  assert.ok(books.walks() > 0);
});

test('with one agent on the books, its figures are the whole, added up once', async (t) => {
  const dir = scratch(t);
  put(dir, 'claude/p/a.jsonl', [by('1', 'claude-opus-5-6', 100, { extra: { cwd: 'C:\\dev\\alpha' } }), by('2', 'claude-haiku-5-5', 7, { ago: 3 * DAY })]);
  const one = (await read(path.join(dir, 'claude'))).files;
  const books = watched(one);
  const { asOf, ready, providers, ...whole } = sum(books.state);
  assert.deepEqual(Object.keys(providers), ['claude']);
  assert.deepEqual(whole, providers.claude);
  assert.equal(whole.windows[1].tokens, 107);
  const alone = books.walks();
  // (beside another agent's, they are added up again for the two together)
  put(dir, `codex/${rollout('th-a')}`, [meta('th-a'), used('r1', 'th-a', [1, 0, 0, 0])]);
  const both = watched({ ...one, ...(await readCodex(path.join(dir, 'codex'))).files });
  assert.equal(sum(both.state).windows[1].tokens, 108);
  assert.equal(both.walks(), 4 * alone);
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

// a line of a Codex rollout
const codex = (type, payload, ago = HOUR) => JSON.stringify({ timestamp: new Date(NOW - ago).toISOString(), type, payload });
const meta = (id, extra = {}) => codex('session_meta', { id, session_id: id, cwd: 'C:\\dev\\alpha', source: 'cli', ...extra });
const turn = (model) => codex('turn_context', { turn_id: 'turn', model });
// usage as Codex reports it, from the parts it is made of
const spent = ([sent, received, written, cached]) => ({
  input_tokens: sent + written + cached,
  cached_input_tokens: cached,
  cache_write_input_tokens: written,
  output_tokens: received,
  reasoning_output_tokens: received,
  total_tokens: sent + received + written + cached,
});
const used = (id, thread, parts, { ago = HOUR, ...extra } = {}) =>
  codex('token_usage_record', { thread_id: thread, turn_id: 'turn', session_id: thread, response_id: id, usage: spent(parts), ...extra }, ago);
const counted = (parts, total, ago = HOUR) =>
  codex('event_msg', { type: 'token_count', info: { last_token_usage: spent(parts), total_token_usage: { total_tokens: total } } }, ago);
const rollout = (thread, ext = '.jsonl') => `2026/11/29/rollout-2026-11-29T10-00-00-${thread}${ext}`;
const codexRoots = (dir) => [{ dir, provider: 'codex' }];
const readCodex = async (dir, state = activity.createState()) => {
  await activity.refresh(state, { roots: codexRoots(dir), now: NOW });
  return state;
};
const zstd = { skip: typeof zlib.zstdCompressSync !== 'function' && 'this Node has no zstd' };
function compress(file) {
  const st = fs.statSync(file);
  fs.writeFileSync(`${file}.zst`, zlib.zstdCompressSync(fs.readFileSync(file)));
  fs.utimesSync(`${file}.zst`, st.mtimeMs / 1000, st.mtimeMs / 1000);
  fs.rmSync(file);
  return `${file}.zst`;
}

test('a line of a rollout: what was cached is taken out of what was sent', () => {
  const line = (over) => JSON.parse(used('r1', 'th-a', [10, 20, 30, 40], over));
  const e = activity.codexEntryOf(line({ model: 'gpt-6-luna' }));
  assert.deepEqual(e, { key: e.key, at: NOW - HOUR, session: 'th-a', tokens: [10, 20, 30, 40], model: 'gpt-6-luna', cwd: '' });
  assert.equal(activity.codexEntryOf(line({ ago: 0, thread_id: 'th-b' })).key, e.key); // the same response elsewhere
  const bare = activity.codexEntryOf(line({ response_id: undefined }));
  assert.notEqual(bare.key, e.key);
  assert.notEqual(activity.codexEntryOf(line({ response_id: undefined, turn_id: 'other' })).key, bare.key);
  // more cached than sent makes no sense, and is not taken off the rest
  assert.deepEqual(activity.codexEntryOf(line({ usage: { input_tokens: 5, cached_input_tokens: 9, output_tokens: 1 } })).tokens, [0, 1, 0, 9]);
  assert.deepEqual(activity.codexEntryOf(JSON.parse(counted([1, 2, 3, 4], 10))).tokens, [1, 2, 3, 4]);
  for (const other of [null, {}, { type: 'token_usage_record' }, JSON.parse(meta('th-a')), JSON.parse(codex('event_msg', { type: 'token_count', info: null })), JSON.parse(used('r', 'th-a', [0, 0, 0, 0]))]) {
    assert.equal(activity.codexEntryOf(other), null);
  }
});

test('a rollout is counted, and a response in two of them only once', async (t) => {
  const dir = scratch(t);
  put(dir, rollout('th-a'), [meta('th-a'), turn('gpt-6-luna'), used('r1', 'th-a', [10, 20, 30, 40]), counted([10, 20, 30, 40], 100)]);
  // a fork carries what came before it, with the first line of the thread it is from
  put(dir, rollout('th-b'), [
    meta('th-b', { cwd: 'C:\\dev\\beta' }),
    meta('th-a'),
    used('r1', 'th-a', [10, 20, 30, 40]),
    used('r2', 'th-b', [1, 0, 0, 0], { model: 'gpt-5.1-codex-max' }),
  ]);
  put(dir, '2026/11/29/notes.jsonl', [used('r9', 'th-z', [999, 0, 0, 0])]); // not a rollout
  const state = await readCodex(dir);
  const s = sum(state);
  const day = s.windows[0];
  assert.deepEqual([day.input, day.output, day.cacheWrite, day.cacheRead, day.tokens, day.sessions], [11, 20, 30, 40, 101, 2]);
  assert.deepEqual(s.models, [{ name: 'GPT-6 Luna', tokens: 100 }, { name: 'GPT-5.1 Codex Max', tokens: 1 }]);
  assert.deepEqual(s.projects.map((p) => [p.name, p.cwd, p.tokens]), [['alpha', 'C:\\dev\\alpha', 100], ['beta', 'C:\\dev\\beta', 1]]);
  assert.deepEqual(activity.sessionTotals(state, ['th-a']).get('th-a'), { tokens: 100, replies: 1, firstAt: NOW - HOUR });

  const r = await activity.refresh(state, { roots: codexRoots(dir), now: NOW });
  assert.deepEqual(r, { changed: false, files: 2, read: 0 });
  assert.deepEqual(sum(state), s);
});

test('only what was added to a rollout is read, also after a restart', async (t) => {
  const dir = scratch(t);
  const file = put(dir, rollout('th-a'), [meta('th-a'), turn('gpt-6-luna'), used('r1', 'th-a', [5, 0, 0, 0])]);
  const first = await readCodex(dir);
  const state = activity.restore(JSON.parse(JSON.stringify(activity.serialize(first))), NOW);
  assert.deepEqual(state.files, first.files);
  // names neither its session nor its model: both were said in the part already read
  const more = `${used('r2', 'th-a', [7, 0, 0, 0], { session_id: undefined })}\n`;
  fs.appendFileSync(file, more);
  const r = await activity.refresh(state, { roots: codexRoots(dir), now: NOW });
  assert.equal(r.read, Buffer.byteLength(more));
  assert.deepEqual(sum(state).models, [{ name: 'GPT-6 Luna', tokens: 12 }]);
  assert.equal(activity.sessionTotals(state, ['th-a']).get('th-a').tokens, 12);
});

test("a Codex subagent's replies belong to the session that started it, and to its folder", async (t) => {
  const dir = scratch(t);
  const helper = { session_id: 'th-a', cwd: 'C:\\dev\\elsewhere', source: { subagent: { other: 'guardian' } } };
  const main = put(dir, rollout('th-a'), [meta('th-a'), used('r1', 'th-a', [10, 0, 0, 0])]);
  put(dir, rollout('th-sub'), [meta('th-sub', helper), used('r2', 'th-sub', [5, 0, 0, 0], { session_id: 'th-a' })]);
  const state = await readCodex(dir);
  assert.deepEqual(sum(state).projects, [{ name: 'alpha', cwd: 'C:\\dev\\alpha', tokens: 15, sessions: 1 }]);
  assert.equal(activity.sessionTotals(state, ['th-a']).get('th-a').tokens, 15);
  // with the session's own rollout gone, there is no telling where it was
  fs.rmSync(main);
  assert.deepEqual(sum(await readCodex(dir, state)).projects, [{ name: 'Unknown', cwd: '', tokens: 5, sessions: 1 }]);
});

test("a subagent's rollout that names only its parent belongs to the session at the top, and to its folder", async (t) => {
  const dir = scratch(t);
  // (as an older Codex wrote them: no session is named, in the first line or by the counts)
  const launched = (id, parent) => meta(id, { session_id: undefined, cwd: 'C:\\dev\\elsewhere', source: { subagent: { thread_spawn: { parent_thread_id: parent } } } });
  put(dir, rollout('th-a'), [meta('th-a', { session_id: undefined }), counted([10, 0, 0, 0], 10)]);
  put(dir, rollout('th-b'), [launched('th-b', 'th-a'), counted([5, 0, 0, 0], 5)]);
  put(dir, rollout('th-c'), [launched('th-c', 'th-b'), counted([2, 0, 0, 0], 2)]); // one that a subagent launched
  const state = await readCodex(dir);
  assert.deepEqual(sum(state).windows.map((w) => [w.tokens, w.sessions]), [[17, 1], [17, 1], [17, 1]]);
  assert.deepEqual(sum(state).projects, [{ name: 'alpha', cwd: 'C:\\dev\\alpha', tokens: 17, sessions: 1 }]);
  assert.deepEqual([...activity.sessionTotals(state, ['th-a', 'th-b', 'th-c'])], [['th-a', { tokens: 17, replies: 3, firstAt: NOW - HOUR }]]);
  // and after a restart
  const saved = JSON.stringify(activity.serialize(state));
  assert.deepEqual(activity.restore(JSON.parse(saved), NOW).files, state.files);

  // books kept before the parent was: those it is missing from are read again, and only those
  const old = JSON.parse(saved);
  for (const r of Object.values(old.files)) delete r.parent;
  const back = activity.restore(old, NOW);
  assert.deepEqual(Object.values(back.files).map((r) => r.thread), ['th-a']);
  await readCodex(dir, back);
  assert.deepEqual(sum(back), sum(state));

  // two that name each other, which Codex never writes, hold nothing up
  const loop = scratch(t);
  put(loop, rollout('th-x'), [launched('th-x', 'th-y'), counted([1, 0, 0, 0], 1)]);
  put(loop, rollout('th-y'), [launched('th-y', 'th-x'), counted([3, 0, 0, 0], 3)]);
  assert.equal(windows(await readCodex(loop))['24h'].tokens, 4);
});

test('a response with a usage record is not also counted from the running count', async (t) => {
  const dir = scratch(t);
  const file = put(dir, rollout('th-a'), [
    meta('th-a'),
    turn('gpt-5'),
    counted([10, 0, 0, 0], 10, 3 * HOUR),
    counted([10, 0, 0, 0], 10, 2 * HOUR), // written again, with the total as it was
    counted([5, 0, 0, 0], 15),
  ]);
  const state = await readCodex(dir);
  assert.equal(windows(state)['24h'].tokens, 15);
  assert.deepEqual(sum(state).models, [{ name: 'GPT-5', tokens: 15 }]);
  assert.equal(activity.sessionTotals(state, ['th-a']).get('th-a').replies, 2);

  // the first record arrives in a later reading: what was counted before it,
  // which has no record, stays on the books
  fs.appendFileSync(file, `${used('r1', 'th-a', [100, 0, 0, 0])}\n${counted([100, 0, 0, 0], 115)}\n`);
  await readCodex(dir, state);
  assert.equal(windows(state)['24h'].tokens, 115);
  // and from then on only the records count
  fs.appendFileSync(file, `${counted([3, 0, 0, 0], 118)}\n`);
  await readCodex(dir, state);
  assert.equal(windows(state)['24h'].tokens, 115);

  // one whose count came just before its record is counted once
  put(dir, rollout('th-b'), [meta('th-b'), counted([2, 0, 0, 0], 2, 2 * HOUR), counted([8, 0, 0, 0], 10), used('r2', 'th-b', [8, 0, 0, 0])]);
  assert.equal(windows(await readCodex(dir))['24h'].tokens, 115 + 2 + 8);
});

test('a rollout counts the same once it has been compressed', zstd, async (t) => {
  const dir = scratch(t);
  const file = put(dir, rollout('th-a'), [meta('th-a'), turn('gpt-6-luna'), used('r1', 'th-a', [1, 2, 3, 4]), used('r2', 'th-a', [5, 6, 7, 8])]);
  const state = await readCodex(dir);
  const before = sum(state);
  assert.equal(before.windows[0].tokens, 36);
  const packed = compress(file);
  const size = fs.statSync(packed).size;
  let r = await activity.refresh(state, { roots: codexRoots(dir), now: NOW });
  assert.deepEqual(r, { changed: true, files: 1, read: size });
  assert.deepEqual(Object.keys(state.files), [packed]);
  assert.deepEqual(sum(state), before);
  r = await activity.refresh(state, { roots: codexRoots(dir), now: NOW });
  assert.deepEqual(r, { changed: false, files: 1, read: 0 });
  assert.deepEqual(sum(await readCodex(dir)), before); // read compressed from the start
});

test('a rollout whose compressed form cannot be read yet keeps its place on the books', zstd, async (t) => {
  const dir = scratch(t);
  const file = put(dir, rollout('th-a'), [meta('th-a'), used('r1', 'th-a', [9, 0, 0, 0])]);
  const state = await readCodex(dir);
  const packed = compress(file);
  const good = fs.readFileSync(packed);
  fs.writeFileSync(packed, 'only half there');
  await readCodex(dir, state);
  assert.equal(windows(state)['24h'].tokens, 9);
  fs.writeFileSync(packed, good);
  await readCodex(dir, state);
  assert.deepEqual(Object.keys(state.files), [packed]);
  assert.equal(windows(state)['24h'].tokens, 9);
  fs.rmSync(packed);
  assert.equal(windows(await readCodex(dir, state))['24h'].tokens, 0);
});

test('a compressed rollout given up on is forgotten once it has gone', zstd, async (t) => {
  const dir = scratch(t);
  const packed = compress(put(dir, rollout('th-a'), [meta('th-a'), used('r1', 'th-a', [9, 0, 0, 0])]));
  const good = fs.readFileSync(packed);
  const write = (bytes) => {
    fs.writeFileSync(packed, bytes);
    fs.utimesSync(packed, NOW / 1000, NOW / 1000);
  };
  write(Buffer.alloc(good.length, 1));
  const state = activity.createState();
  for (let i = 0; i < 3; i++) await readCodex(dir, state);
  // damaged, and the same each time: it is left alone for as long as it looks the same
  write(good);
  await readCodex(dir, state);
  assert.equal(windows(state)['24h'].tokens, 0);
  // taken away and put back, it is a file like any other
  fs.rmSync(packed);
  await readCodex(dir, state);
  write(good);
  await readCodex(dir, state);
  assert.equal(windows(state)['24h'].tokens, 9);
});

test('each provider has its own figures, and together they are the whole', async (t) => {
  const dir = scratch(t);
  put(dir, 'claude/p/a.jsonl', [by('1', 'claude-opus-5-6', 100, { extra: { cwd: 'C:\\dev\\alpha' } })]);
  put(dir, `codex/${rollout('th-a')}`, [meta('th-a'), turn('gpt-6-luna'), used('r1', 'th-a', [1, 2, 3, 4]), used('r2', 'th-a', [50, 0, 0, 0], { ago: 2 * DAY })]);
  const roots = [
    { dir: path.join(dir, 'claude'), provider: 'claude' },
    { dir: path.join(dir, 'codex'), provider: 'codex' },
    { dir: path.join(dir, 'nowhere'), provider: 'codex' },
  ];
  const state = activity.createState();
  const r = await activity.refresh(state, { roots, now: NOW });
  assert.equal(r.files, 2);
  const s = sum(state);
  const { claude, codex: other } = s.providers;
  assert.deepEqual(Object.keys(s.providers), ['claude', 'codex']);
  for (const p of [claude, other]) assert.deepEqual(Object.keys(p).sort(), ['days', 'models', 'projects', 'today', 'windows']);
  s.windows.forEach((w, i) => {
    for (const k of ['tokens', 'input', 'output', 'cacheWrite', 'cacheRead', 'sessions']) {
      assert.equal(w[k], claude.windows[i][k] + other.windows[i][k], `${w.key} ${k}`);
    }
  });
  s.days.forEach((d, i) => assert.equal(d.tokens, claude.days[i].tokens + other.days[i].tokens));
  assert.deepEqual([s.today.tokens, claude.today.tokens, other.today.tokens], [110, 100, 10]);
  assert.deepEqual(claude.models, [{ name: 'Opus 5.6', tokens: 100 }]);
  assert.deepEqual(other.models, [{ name: 'GPT-6 Luna', tokens: 60 }]);
  assert.deepEqual(s.models, [...claude.models, ...other.models]);
  // the same folder, whoever worked in it
  assert.deepEqual(s.projects, [{ name: 'alpha', cwd: 'C:\\dev\\alpha', tokens: 160, sessions: 2 }]);
  assert.deepEqual(sum(activity.createState()).providers, {});
});

test("books from before Codex was counted are kept, as Claude Code's", async (t) => {
  const root = scratch(t);
  const file = put(root, 'p/a.jsonl', [by('1', 'claude-opus-5-6', 5, { extra: { cwd: 'C:\\dev\\alpha' } })]);
  const state = await read(root); // by the old way of asking, one folder of Claude Code's
  assert.equal(state.files[file].provider, 'claude');
  const saved = JSON.parse(JSON.stringify(activity.serialize(state)));
  saved.version = 2;
  delete saved.files[file].provider;
  const back = activity.restore(saved, NOW);
  assert.deepEqual(back.files, state.files);
  const r = await activity.refresh(back, { roots: [{ dir: root, provider: 'claude' }], now: NOW });
  assert.deepEqual(r, { changed: false, files: 1, read: 0 });
  saved.version = 3;
  saved.files[file].provider = 'someone';
  assert.equal(activity.restore(saved, NOW).files[file].provider, 'claude');
});

test('a saved rollout with part of its record missing is read again', async (t) => {
  const dir = scratch(t);
  const file = put(dir, rollout('th-a'), [meta('th-a'), used('r1', 'th-a', [9, 0, 0, 0])]);
  const saved = JSON.stringify(activity.serialize(await readCodex(dir)));
  for (const key of ['thread', 'root', 'model', 'total', 'records']) {
    const bad = JSON.parse(saved);
    delete bad.files[file][key];
    assert.deepEqual(activity.restore(bad, NOW).files, {}, key);
  }
});

test("a fork that carries a thread's replies leaves them to that thread's folder, wherever each is filed", async (t) => {
  const dir = scratch(t);
  const sessions = path.join(dir, 'sessions');
  const archived = path.join(dir, 'archived_sessions');
  const roots = [{ dir: sessions, provider: 'codex' }, { dir: archived, provider: 'codex' }];
  const original = [used('r1', 'th-a', [100, 0, 0, 0]), counted([7, 0, 0, 0], 107)];
  put(sessions, '2026/11/29/rollout-2026-11-29T08-00-00-th-a.jsonl', [meta('th-a'), turn('gpt-5'), ...original]);
  // archived, the fork's path comes before the original's
  put(archived, 'rollout-2026-11-29T10-00-00-th-b.jsonl', [meta('th-b', { cwd: 'C:\\dev\\beta' }), meta('th-a'), turn('gpt-5'), ...original, used('r2', 'th-b', [2, 0, 0, 0])]);
  const state = activity.createState();
  await activity.refresh(state, { roots, now: NOW });
  assert.deepEqual(sum(state).projects.map((p) => [p.name, p.tokens, p.sessions]), [['alpha', 100, 1], ['beta', 2, 1]]);
  assert.equal(activity.sessionTotals(state, ['th-a']).get('th-a').tokens, 100);
  assert.equal(activity.sessionTotals(state, ['th-b']).get('th-b').tokens, 2);

  // and one written down by running counts alone goes to the thread begun first
  const old = [counted([50, 0, 0, 0], 50)];
  const two = scratch(t);
  put(two, 'sessions/rollout-2026-11-29T08-00-00-th-c.jsonl', [meta('th-c'), ...old]);
  put(two, 'archived_sessions/rollout-2026-11-29T10-00-00-th-d.jsonl', [meta('th-d', { cwd: 'C:\\dev\\beta' }), ...old]);
  assert.deepEqual(sum(await readCodex(two)).projects.map((p) => [p.name, p.tokens]), [['alpha', 50]]);
});

test('a reply dated later than now is counted only once that time has come', async (t) => {
  const root = scratch(t);
  put(root, 'projects/C--dev-alpha/a.jsonl', [reply('now', HOUR, [1, 0, 0, 0]), reply('later', -2 * DAY, [1000, 0, 0, 0], 'sess-b', { cwd: 'C:\\dev\\alpha' })]);
  const state = await read(root);
  const s = sum(state);
  assert.deepEqual(s.today, { tokens: 1, sessions: 1 });
  assert.deepEqual(s.windows.map((w) => [w.tokens, w.sessions]), [[1, 1], [1, 1], [1, 1]]);
  assert.deepEqual([s.models[0].tokens, s.projects[0].tokens], [1, 1]);
  // it stays on the books, for when the clock has got there
  assert.equal(activity.summary(state, NOW + 2 * DAY, { dayStart: utcDay }).today.tokens, 1000);
});

test('a transcript rewritten to a greater length is read again from its start', async (t) => {
  const root = scratch(t);
  const file = put(root, 'p/a.jsonl', [reply('1', HOUR, [20, 0, 0, 0]), reply('2', HOUR, [20, 0, 0, 0])]);
  const state = await read(root);
  assert.equal(windows(state)['24h'].tokens, 40);
  // restored to another history: longer, and nothing of the first left in it
  put(root, 'p/a.jsonl', [reply('3', HOUR, [500, 0, 0, 0]), reply('4', HOUR, [600, 0, 0, 0]), prompt('and on')], { mtime: NOW + MIN });
  assert.ok(fs.statSync(file).size > state.files[file].offset);
  await read(root, state);
  assert.equal(windows(state)['24h'].tokens, 1100);
  // what is known of it is kept between runs, and one only added to is still only read on
  const back = activity.restore(JSON.parse(JSON.stringify(activity.serialize(state))), NOW);
  const more = `${reply('5', HOUR, [5, 0, 0, 0])}\n`;
  fs.appendFileSync(file, more);
  const r = await activity.refresh(back, { root, now: NOW });
  assert.equal(r.read, Buffer.byteLength(more));
  assert.equal(windows(back)['24h'].tokens, 1105);
});

test("the last 7 days are today and the six before it, as the day's work counts them", async (t) => {
  const root = scratch(t);
  // (it is noon, so the seventh day back began six and a half days ago)
  put(root, 'projects/C--dev-alpha/a.jsonl', [
    by('in', 'claude-opus-5-6', 1, { ago: 6.4 * DAY }),
    by('out', 'claude-haiku-5-5', 1000, { ago: 6.6 * DAY }),
  ]);
  const s = sum(await read(root));
  assert.deepEqual(s.windows.map((w) => [w.key, w.tokens]), [['24h', 0], ['7d', 1], ['30d', 1001]]);
  assert.equal(s.days.slice(-7).reduce((n, d) => n + d.tokens, 0), 1);
  assert.deepEqual(s.models.map((m) => m.name), ['Opus 5.6']);
  assert.equal(s.projects[0].tokens, 1);
});

// both agents' folders, with a reply in each, and a reader over whichever of
// them are turned on, whose clock is the test's
function followed(t) {
  const root = scratch(t);
  put(root, 'claude/p/a.jsonl', [reply('1', HOUR, [1, 0, 0, 0])]);
  put(root, 'codex/rollout-2026-11-29T10-00-00-th-a.jsonl', [meta('th-a'), used('r1', 'th-a', [10, 0, 0, 0])]);
  const it = { root, state: activity.createState(), on: ['claude', 'codex'], now: NOW, kept: [], told: [], failed: [], full: false };
  it.reader = activity.reader({
    state: () => it.state,
    roots: () => it.on.map((provider) => ({ dir: path.join(root, provider), provider })),
    keep: (saved) => {
      if (it.full) throw new Error('the disk is full');
      it.kept.push(Object.values(saved.files).map((r) => r.provider).sort());
    },
    told: (read) => it.told.push(read),
    failed: (err) => it.failed.push(err.message),
    spacing: 20 * 1000,
    clock: () => it.now,
  });
  return it;
}
const tokens = (it) => windows(it.state)['24h'].tokens;

test('an agent turned off while the books are being read is not left on them', async (t) => {
  const it = followed(t);
  const first = it.reader.look();
  it.on = ['claude'];
  const again = it.reader.look(); // as the switch asks
  await Promise.all([first, again]);
  assert.equal(tokens(it), 1);
  // what was read with it is neither kept nor shown
  assert.deepEqual(it.kept, [['claude']]);
  assert.deepEqual(it.told, [true]);
});

test('the books are looked at again only after a while, unless what is read has changed', async (t) => {
  const it = followed(t);
  // (the first reading asked for twice, as when the panel is opened before the start's own)
  await it.reader.look();
  fs.appendFileSync(path.join(it.root, 'claude/p/a.jsonl'), `${reply('2', HOUR, [100, 0, 0, 0])}\n`);
  await it.reader.look();
  assert.deepEqual([tokens(it), it.told], [11, [true, false]]);
  it.now += 20 * 1000;
  await it.reader.look();
  assert.equal(tokens(it), 111);
  // a clock put back does not hold it up
  it.now -= HOUR;
  await it.reader.look();
  assert.equal(it.told.at(-1), true);
  it.on = ['codex'];
  await it.reader.look();
  assert.equal(tokens(it), 10);
  // and it can be told to read now
  fs.appendFileSync(path.join(it.root, 'codex/rollout-2026-11-29T10-00-00-th-a.jsonl'), `${used('r2', 'th-a', [1000, 0, 0, 0])}\n`);
  await it.reader.look(true);
  assert.equal(tokens(it), 1010);
});

test('books that could not be written are written at the next reading', async (t) => {
  const it = followed(t);
  it.full = true;
  await it.reader.look();
  assert.deepEqual([it.kept, it.failed, it.told], [[], ['the disk is full'], [true]]);
  it.full = false;
  await it.reader.look(true); // nothing new in any transcript
  assert.deepEqual(it.kept, [['claude', 'codex']]);
});
