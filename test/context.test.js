const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/context');

const reply = (usage, extra) => JSON.stringify(Object.assign({ type: 'assistant', isSidechain: false, message: { model: 'claude-opus-5-6', usage } }, extra));

test('a model by its name', () => {
  for (const [id, name] of [
    ['claude-opus-5-6', 'Opus 5.6'],
    ['claude-haiku-5-5-20260901', 'Haiku 5.5'],
    ['claude-sonnet-5[1m]', 'Sonnet 5'],
    ['us.anthropic.claude-opus-4-1-20250805-v1:0', 'Opus 4.1'],
    ['claude-sonnet-4-20250514', 'Sonnet 4'],
    ['claude-3-5-sonnet-20241022', 'Sonnet 3.5'],
    ['some-other-model', 'some-other-model'],
    ['', null],
    [undefined, null],
  ]) {
    assert.equal(C.modelName(id), name, String(id));
  }
});

test("OpenAI's models by the names people call them", () => {
  for (const [id, name] of [
    ['gpt-6-luna', 'GPT-6 Luna'],
    ['gpt-6.3-astra', 'GPT-6.3 Astra'],
    ['gpt-5.1-codex-max', 'GPT-5.1 Codex Max'],
    ['gpt-5', 'GPT-5'],
    ['gpt-5-2026-08-07', 'GPT-5'],
    ['gpt-5-codex-20260807', 'GPT-5 Codex'],
    [' some-other-model ', 'some-other-model'],
    ['y'.repeat(50), 'y'.repeat(32)],
    ['gpt-4o-mini', 'GPT-4o Mini'],
    ['codex-mini-latest', 'Codex Mini'],
    ['o4-mini', 'o4-mini'],
    ['gpt-oss-120b', 'gpt-oss-120b'],
    ['codex', 'codex'],
  ]) {
    assert.equal(C.modelName(id), name, id);
  }
});

test('the last reply of a transcript says how much was sent for it', () => {
  const tail = [
    'half a line of something","usage":{"input_tokens":9}}}',
    reply({ input_tokens: 10, cache_read_input_tokens: 1000 }),
    JSON.stringify({ type: 'user', message: { content: 'my "usage" of words' } }),
    reply({ input_tokens: 4, cache_creation_input_tokens: 600, cache_read_input_tokens: 140000, output_tokens: 900 }),
    reply({ input_tokens: 5, cache_read_input_tokens: 7 }, { isSidechain: true }),
    reply({ input_tokens: 0, output_tokens: 0 }, { message: { model: '<synthetic>', usage: { input_tokens: 0 } } }),
    '',
  ].join('\n');
  assert.deepEqual(C.fromTranscript(tail), { tokens: 140604, model: 'Opus 5.6' });
  assert.equal(C.fromTranscript('nothing here\n'), null);
});

// an open file of this text, which notes how much is asked of it
function opened(text, mtimeMs = 1000) {
  const bytes = Buffer.from(text);
  const f = {
    asked: [],
    stat: async () => ({ size: bytes.length, mtimeMs }),
    read: async (into, at, length, from) => {
      f.asked.push(length);
      return { bytesRead: bytes.copy(into, at, from, from + length) };
    },
  };
  return f;
}

test('only the end of a transcript is read, and more of it where one enormous result fills that', async () => {
  const KB = 1024;
  const long = `${JSON.stringify({ type: 'user', message: { content: 'x'.repeat(300 * KB) } })}\n`;
  const near = opened(`${long}${long}${reply({ input_tokens: 7 })}\n`);
  assert.deepEqual((await C.lastReply(near)).found, { tokens: 7, model: 'Opus 5.6' });
  assert.deepEqual(near.asked, [256 * KB]);
  const behind = opened(`${long.repeat(3)}${reply({ input_tokens: 7 })}\n${long}`);
  assert.equal((await C.lastReply(behind)).found.tokens, 7);
  assert.deepEqual(behind.asked, [256 * KB, 1024 * KB]);
  // and no further back than 4 MB
  const far = opened(`${reply({ input_tokens: 7 })}\n${long.repeat(20)}`);
  assert.equal((await C.lastReply(far)).found, null);
  assert.deepEqual(far.asked, [256 * KB, 1024 * KB, 4096 * KB]);
  // a short one is read once, whole
  const short = opened('nothing here\n');
  assert.equal((await C.lastReply(short)).found, null);
  assert.deepEqual(short.asked, [13]);
});

test('a transcript that is as it was when last read is not read again', async () => {
  const text = `${reply({ input_tokens: 7 })}\n`;
  const last = await C.lastReply(opened(text));
  const same = opened(text);
  assert.equal(await C.lastReply(same, last), last);
  assert.deepEqual(same.asked, []);
  // added to, or written anew to the same length
  const more = await C.lastReply(opened(`${text}${reply({ input_tokens: 9 })}\n`), last);
  assert.equal(more.found.tokens, 9);
  const anew = await C.lastReply(opened(`${reply({ input_tokens: 8 })}\n`, 2000), last);
  assert.equal(anew.found.tokens, 8);
  // nothing found is an answer too, and the dearest to come by
  const none = await C.lastReply(opened('nothing here\n'));
  const still = opened('nothing here\n');
  assert.equal((await C.lastReply(still, none)).found, null);
  assert.deepEqual(still.asked, []);
});

test('after a compaction it is not known until the next reply', () => {
  const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 180000 } });
  const before = reply({ input_tokens: 180000 });
  assert.deepEqual(C.fromTranscript(`${before}\n${boundary}\n`), { tokens: null, model: null });
  assert.equal(C.fromTranscript(`${before}\n${boundary}\n${reply({ input_tokens: 21000 })}\n`).tokens, 21000);
});

test('the status line says it outright', () => {
  assert.deepEqual(C.fromStatusLine({ model: { id: 'claude-opus-5-6', display_name: 'Opus' }, context_window: { used_percentage: 41.6 } }), { percent: 42, model: 'Opus' });
  assert.deepEqual(C.fromStatusLine({ model: { id: 'claude-opus-5-6' }, context_window: { used_percentage: null } }), { percent: null, model: 'Opus 5.6' });
  assert.equal(C.fromStatusLine({}), null);
});

test("a hook event says how much room there is; a subagent's is its own", () => {
  const event = { model: 'claude-haiku-5-5', context_window: { context_window_size: 200000 } };
  assert.deepEqual(C.fromHook(event), { size: 200000, model: 'Haiku 5.5' });
  assert.equal(C.fromHook(Object.assign({ agent_id: 'a1' }, event)), null);
  assert.equal(C.fromHook({}), null);
  assert.equal(C.percentOf(100000, 200000), 50);
  assert.equal(C.percentOf(100000, null), null);
  assert.equal(C.percentOf(null, 200000), null);
});

test("what the status line says stands over the transcript only for as long as its figure does", () => {
  const read = { model: 'Opus 5.6', percent: 20, tokens: 40000, size: 200000 };
  const said = C.withStatusLine(read, { percent: 41, model: 'Opus' });
  assert.deepEqual(said, { model: 'Opus', percent: 41, tokens: null, size: 200000, exact: true });
  // with no figure (before a first reply, or after compacting) it names the model and no more
  assert.deepEqual(C.withStatusLine(said, { percent: null, model: 'Fable' }), { model: 'Fable', percent: 41, tokens: null, size: 200000, exact: false });
  assert.deepEqual(C.withStatusLine(null, { percent: null, model: null }), { model: null, percent: null, tokens: null, size: null, exact: false });
  // said again, it is no news: what there was is given back, and not a copy of it
  assert.equal(C.withStatusLine(said, { percent: 41, model: 'Opus' }), said);
  assert.equal(C.withStatusLine(said, { percent: 41, model: null }), said);
  assert.notEqual(C.withStatusLine(said, { percent: 42, model: 'Opus' }), said);
  assert.equal(C.withStatusLine(read, { percent: 20, model: null }).exact, true); // (the same figure, and now to be gone by)
  // and when nothing will say it again, the transcript's are read from then on
  assert.deepEqual(C.unpinned(said), Object.assign({}, said, { exact: false }));
  assert.equal(C.unpinned(read), read);
  assert.equal(C.unpinned(null), null);
});
