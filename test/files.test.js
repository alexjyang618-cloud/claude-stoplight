const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readJson, writeJson, bringOver } = require('../lib/files');

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-files-'));

test('a file is written whole, and nothing is left beside it', () => {
  const dir = scratch();
  const file = path.join(dir, 'deep', 'settings.json');
  writeJson(file, { a: 1 });
  writeJson(file, { a: 2, b: 'é' });
  assert.deepEqual(readJson(file), { a: 2, b: 'é' });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json']);
});

test('a reader never sees it empty or half-written', () => {
  const file = path.join(scratch(), 'settings.json');
  writeJson(file, { n: 0 });
  // a handle opened before the write still reads the old file, complete
  const fd = fs.openSync(file, 'r');
  if (process.platform !== 'win32') writeJson(file, { n: 1, long: 'x'.repeat(100000) });
  assert.deepEqual(JSON.parse(fs.readFileSync(fd, 'utf8')), { n: 0 });
  fs.closeSync(fd);
  writeJson(file, { n: 2 });
  assert.equal(readJson(file).n, 2);
});

test('a link is written through, and stays a link', { skip: process.platform === 'win32' }, () => {
  const dir = scratch();
  const real = path.join(dir, 'dotfiles.json');
  const link = path.join(dir, 'settings.json');
  writeJson(real, { kept: true });
  fs.symlinkSync(real, link);
  writeJson(link, { kept: true, more: 1 });
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.deepEqual(readJson(real), { kept: true, more: 1 });
});

test('what cannot be read is null: missing, damaged; a byte-order mark is not damage', () => {
  const dir = scratch();
  assert.equal(readJson(path.join(dir, 'none.json')), null);
  fs.writeFileSync(path.join(dir, 'bad.json'), '{"a":');
  assert.equal(readJson(path.join(dir, 'bad.json')), null);
  fs.writeFileSync(path.join(dir, 'bom.json'), '\uFEFF{"a":1}');
  assert.deepEqual(readJson(path.join(dir, 'bom.json')), { a: 1 });
});

test('the files kept under an earlier name are brought over once, and nothing is written over', () => {
  const dir = scratch();
  const from = path.join(dir, 'old');
  const to = path.join(dir, 'new');
  const names = ['config.json', 'state.json', 'usage.json'];
  // nothing to bring: no such folder, or one without its settings
  assert.equal(bringOver(null, to, names), false);
  assert.equal(bringOver(from, to, names), false);
  fs.mkdirSync(from);
  fs.writeFileSync(path.join(from, 'state.json'), '{"sessions":[]}');
  assert.equal(bringOver(from, to, names), false);
  assert.equal(fs.existsSync(to), false);
  // with them: the settings and whatever else of the list is there, and only that
  fs.writeFileSync(path.join(from, 'config.json'), '{"port":47615}');
  fs.writeFileSync(path.join(from, 'liveness.log'), 'old news');
  fs.mkdirSync(path.join(from, 'usage.json')); // (not a file: passed over)
  assert.equal(bringOver(from, to, names), true);
  assert.deepEqual(fs.readdirSync(to).sort(), ['config.json', 'state.json']);
  assert.deepEqual(readJson(path.join(to, 'config.json')), { port: 47615 });
  // the old folder is as it was
  assert.deepEqual(fs.readdirSync(from).sort(), ['config.json', 'liveness.log', 'state.json', 'usage.json']);
  // settings deleted to start afresh: the old ones come back, and the books that are here stay
  fs.rmSync(path.join(to, 'config.json'));
  fs.writeFileSync(path.join(to, 'state.json'), '{"sessions":["mine"]}');
  assert.equal(bringOver(from, to, names), true);
  assert.deepEqual(readJson(path.join(to, 'config.json')), { port: 47615 });
  assert.deepEqual(readJson(path.join(to, 'state.json')), { sessions: ['mine'] });
  fs.writeFileSync(path.join(to, 'state.json'), '{"sessions":[]}');
  // and once the new one has settings of its own, they are left alone
  fs.writeFileSync(path.join(to, 'config.json'), '{"port":1}');
  fs.writeFileSync(path.join(from, 'state.json'), '{"sessions":[1]}');
  assert.equal(bringOver(from, to, names), false);
  assert.deepEqual(readJson(path.join(to, 'config.json')), { port: 1 });
  assert.deepEqual(readJson(path.join(to, 'state.json')), { sessions: [] });
});
