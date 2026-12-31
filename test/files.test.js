const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readJson, writeJson } = require('../lib/files');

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
