// Reading and writing the small JSON files the widget keeps, and Claude Code's
// settings.json, which it shares with Claude Code and its user.
const fs = require('fs');
const path = require('path');
const { SLUG } = require('./app');

function readJson(file) {
  try {
    // (some Windows editors save UTF-8 with a byte-order mark, which JSON.parse refuses)
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The same for the widget's own settings, where "not there" and "there, and not
// to be read" are two things: the first is a first start, and the second is
// not. Returns { there, value }, with the value null where there is none to go
// by. One that another program is holding is asked for again: that is never
// for long. (One that is damaged reads the same the next time.)
function readKept(file, { tries = 20, wait = 100 } = {}) {
  for (let left = tries - 1; ; left--) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return { there: false, value: null };
      if (left <= 0) return { there: true, value: null };
      pause(wait);
      continue;
    }
    let value = null;
    try {
      value = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {}
    return { there: true, value: value && typeof value === 'object' && !Array.isArray(value) ? value : null };
  }
}

// A copy beside a file that could not be read, before it is written over.
// Returns the copy's name, or null where there is no longer a file to copy.
// Throws where the copy cannot be made.
function setAside(file, now = Date.now()) {
  if (!fs.existsSync(file)) return null;
  const copy = `${file}.unreadable-${now}`;
  fs.copyFileSync(file, copy);
  return copy;
}

// Writes a file whole or not at all: the text goes to a new file beside it,
// which then takes its name. Written in place, a file is empty for a moment
// and half-written for another, and someone reading it then (or a crash) gets
// that. A link is followed, so a settings.json kept elsewhere stays a link.
// Where the name cannot be taken, the file is left as it was and this throws:
// the caller says so.
function writeFile(file, text) {
  let target = file;
  try {
    target = fs.realpathSync(file);
  } catch {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.tmp`);
  try {
    let mode;
    try {
      mode = fs.statSync(target).mode;
    } catch {}
    const fd = fs.openSync(temp, 'w', mode);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // on Windows the name cannot be taken while another program has the file
    // open, which is never for long
    for (let left = 5; ; left--) {
      try {
        fs.renameSync(temp, target);
        return;
      } catch (err) {
        if (!left || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
        pause(20);
      }
    }
  } catch (err) {
    try {
      fs.unlinkSync(temp);
    } catch {}
    throw err;
  }
}

// The same for a script of ours that another program may be running at this
// moment: it is written only where it does not already say this (`data`: text
// or bytes). Says whether it was.
function writeChanged(file, data) {
  let had = null;
  try {
    had = fs.readFileSync(file);
  } catch {}
  if (had && had.equals(Buffer.from(data))) return false;
  writeFile(file, data);
  return true;
}

function writeJson(file, obj) {
  writeFile(file, JSON.stringify(obj, null, 2));
}

// A timestamped copy beside a file of someone else's, before each change made
// to it; the newest few are kept. Throws when the copy cannot be made, so that
// no file is changed without one. (Old copies that cannot be cleared away are
// no reason to stop.)
const BACKUPS_KEPT = 10;
function backup(file, now = Date.now()) {
  const copy = copyOf(file, now);
  clearOld(file);
  return copy;
}

function copyOf(file, now) {
  const copy = `${file}.backup-${SLUG}-${now}`;
  fs.copyFileSync(file, copy);
  return copy;
}

// (all but the newest few of the copies made of a file)
function clearOld(file) {
  const dir = path.dirname(file);
  // (the second is what they were called before the widget took its present name)
  const tags = [`${path.basename(file)}.backup-${SLUG}-`, `${path.basename(file)}.backup-stoplight-`];
  const stamp = (name) => {
    const tag = tags.find((t) => name.startsWith(t));
    return tag && /^\d+$/.test(name.slice(tag.length)) ? Number(name.slice(tag.length)) : null;
  };
  try {
    const old = fs
      .readdirSync(dir)
      .filter((name) => stamp(name) !== null)
      .sort((a, b) => stamp(b) - stamp(a))
      .slice(BACKUPS_KEPT);
    for (const name of old) fs.unlinkSync(path.join(dir, name));
  } catch {}
}

// Change a file of someone else's: a copy of it first, then the new file in
// one step. Throws when either cannot be done, and then nothing is left
// behind: the copy just made is taken away again, and older copies are cleared
// only once the change is made. (A change that is tried again and again, and
// fails each time, must not push out the copies of the changes that were made.)
function changeJson(file, obj, now = Date.now()) {
  const copy = fs.existsSync(file) ? copyOf(file, now) : null;
  try {
    writeJson(file, obj);
  } catch (err) {
    try {
      if (copy) fs.unlinkSync(copy);
    } catch {}
    throw err;
  }
  if (copy) clearOld(file);
}

// Copies the named files from one folder to another that has none of them yet:
// what the widget kept under an earlier name, brought to where it keeps them
// now. The first name is the one that says it has been done, so it is copied
// last: stopped part way, it is done again from the start. Nothing is taken
// from the old folder, and nothing already in the new one is written over
// (someone who deletes the new settings to start afresh keeps their books).
// Says whether anything was brought.
function bringOver(from, to, names) {
  const [mark, ...rest] = names;
  if (!from || !mark || fs.existsSync(path.join(to, mark)) || !fs.existsSync(path.join(from, mark))) return false;
  fs.mkdirSync(to, { recursive: true });
  for (const name of [...rest, mark]) {
    const file = path.join(from, name);
    let is = null;
    try {
      is = fs.statSync(file);
    } catch {}
    if (!is || !is.isFile()) continue;
    try {
      fs.copyFileSync(file, path.join(to, name), fs.constants.COPYFILE_EXCL);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  return true;
}

module.exports = { readJson, readKept, setAside, writeFile, writeChanged, writeJson, backup, changeJson, bringOver };
