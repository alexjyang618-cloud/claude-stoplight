const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readJson, readKept, setAside, writeJson, writeChanged, bringOver, backup, changeJson } = require('../lib/files');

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

test('a script that already says what it should is not written again, and one that does not is replaced whole', () => {
  const dir = scratch();
  const file = path.join(dir, 'deep', 'line.ps1');
  const first = Buffer.from('\uFEFFone\r\n');
  assert.equal(writeChanged(file, first), true);
  assert.ok(fs.readFileSync(file).equals(first));
  // whoever is running it has the file open: what is not written is not disturbed
  const fd = fs.openSync(file, 'r');
  const was = fs.fstatSync(fd).ino;
  assert.equal(held(Infinity, () => assert.equal(writeChanged(file, first), false)), 0);
  assert.equal(writeChanged(file, '\uFEFFone\r\n'), false);
  assert.equal(fs.statSync(file).ino, was);
  fs.closeSync(fd);
  assert.equal(writeChanged(file, 'two\n'), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'two\n');
  // one that cannot be replaced is left as it was, and the caller is told
  held(Infinity, () => assert.throws(() => writeChanged(file, 'three\n'), { code: 'EPERM' }));
  assert.equal(fs.readFileSync(file, 'utf8'), 'two\n');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['line.ps1']);
});

test('settings that are there and cannot be read are not taken for a first start', () => {
  const dir = scratch();
  const file = path.join(dir, 'config.json');
  assert.deepEqual(readKept(file), { there: false, value: null });
  writeJson(file, { port: 5000 });
  assert.deepEqual(readKept(file), { there: true, value: { port: 5000 } });
  // damaged, or nothing that settings could be
  for (const text of ['{"port":5000,}', '', 'null', '[]', '5']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(readKept(file), { there: true, value: null }, text);
  }
});

test('settings another program is holding for a moment are read once it lets go', () => {
  const file = path.join(scratch(), 'config.json');
  writeJson(file, { port: 5000 });
  const read = fs.readFileSync;
  let tries = 0;
  const holding = (times) => {
    tries = 0;
    fs.readFileSync = (...args) => {
      tries += 1;
      if (tries <= times) throw Object.assign(new Error('held'), { code: 'EBUSY' });
      return read(...args);
    };
  };
  try {
    holding(2);
    assert.deepEqual(readKept(file, { tries: 5, wait: 1 }), { there: true, value: { port: 5000 } });
    assert.equal(tries, 3);
    holding(Infinity);
    assert.deepEqual(readKept(file, { tries: 5, wait: 1 }), { there: true, value: null });
    assert.equal(tries, 5);
  } finally {
    fs.readFileSync = read;
  }
});

test('what could not be read is kept beside the file, as it is', () => {
  const dir = scratch();
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, '{"port":5000,}');
  const copy = setAside(file, 100);
  assert.equal(copy, `${file}.unreadable-100`);
  assert.equal(fs.readFileSync(copy, 'utf8'), '{"port":5000,}');
  // one that is gone by now has nothing to keep
  fs.unlinkSync(file);
  assert.equal(setAside(file, 200), null);
});

// fs.renameSync standing in for a file another program is holding
function held(times, run) {
  const rename = fs.renameSync;
  let tries = 0;
  fs.renameSync = (from, to) => {
    tries += 1;
    if (tries <= times) throw Object.assign(new Error('held'), { code: 'EPERM' });
    return rename(from, to);
  };
  try {
    run();
  } finally {
    fs.renameSync = rename;
  }
  return tries;
}

test('a file held for a moment is written once it is let go', () => {
  const dir = scratch();
  const file = path.join(dir, 'settings.json');
  writeJson(file, { n: 1 });
  assert.equal(held(2, () => writeJson(file, { n: 2 })), 3);
  assert.deepEqual(readJson(file), { n: 2 });
});

test('one that goes on being held is left as it was, and the caller is told', () => {
  const dir = scratch();
  const file = path.join(dir, 'settings.json');
  writeJson(file, { n: 1 });
  const before = fs.readFileSync(file, 'utf8');
  assert.equal(held(Infinity, () => assert.throws(() => writeJson(file, { n: 2 }), { code: 'EPERM' })), 6);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
});

test("a copy of someone else's file is kept beside it before a change, and only the newest ten", () => {
  const dir = scratch();
  const file = path.join(dir, 'settings.json');
  writeJson(file, { n: 1 });
  // (one from when the widget had another name counts among them)
  fs.writeFileSync(`${file}.backup-stoplight-5`, 'old');
  fs.writeFileSync(`${file}.backup-mine`, 'not ours');
  for (let now = 100; now < 111; now++) backup(file, now);
  const names = fs.readdirSync(dir).filter((n) => n.includes('.backup-')).sort();
  assert.deepEqual(names, [...Array.from({ length: 10 }, (_, i) => `settings.json.backup-telltale-${101 + i}`), 'settings.json.backup-mine'].sort());
  assert.deepEqual(readJson(`${file}.backup-telltale-110`), { n: 1 });
});

test('a copy that cannot be made is not passed over: the file is not to be changed without one', () => {
  const dir = scratch();
  const file = path.join(dir, 'settings.json');
  writeJson(file, { n: 1 });
  const copy = fs.copyFileSync;
  fs.copyFileSync = () => {
    throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
  };
  try {
    assert.throws(() => backup(file), { code: 'ENOSPC' });
  } finally {
    fs.copyFileSync = copy;
  }
  // clearing old ones away is no such matter
  const unlink = fs.unlinkSync;
  fs.unlinkSync = () => {
    throw Object.assign(new Error('held'), { code: 'EBUSY' });
  };
  try {
    for (let now = 100; now < 112; now++) backup(file, now);
  } finally {
    fs.unlinkSync = unlink;
  }
  assert.ok(fs.existsSync(`${file}.backup-telltale-111`));
});

test('a change that cannot be made leaves no copy behind, and pushes out none of the old ones', () => {
  const dir = scratch();
  const file = path.join(dir, 'settings.json');
  writeJson(file, { n: 1 });
  for (let now = 100; now < 110; now++) backup(file, now);
  const copies = () => fs.readdirSync(dir).filter((n) => n.includes('.backup-')).sort();
  const before = copies();
  assert.equal(before.length, 10);
  // tried again and again while the file cannot be replaced
  const rename = fs.renameSync;
  fs.renameSync = () => {
    throw Object.assign(new Error('held'), { code: 'EPERM' });
  };
  try {
    for (let now = 200; now < 212; now++) assert.throws(() => changeJson(file, { n: 2 }, now), { code: 'EPERM' });
  } finally {
    fs.renameSync = rename;
  }
  assert.deepEqual(copies(), before);
  assert.deepEqual(readJson(file), { n: 1 });
  // made, it has its copy, and the oldest makes way
  changeJson(file, { n: 2 }, 300);
  assert.deepEqual(readJson(file), { n: 2 });
  assert.deepEqual(readJson(`${file}.backup-telltale-300`), { n: 1 });
  assert.deepEqual(copies(), [...before.slice(1), 'settings.json.backup-telltale-300'].sort());
  // a file that is not there yet has nothing to copy
  const fresh = path.join(dir, 'hooks.json');
  changeJson(fresh, { hooks: {} }, 400);
  assert.deepEqual(readJson(fresh), { hooks: {} });
  assert.equal(fs.existsSync(`${fresh}.backup-telltale-400`), false);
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
