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
