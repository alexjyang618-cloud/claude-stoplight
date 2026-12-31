// Reading and writing the small JSON files the widget keeps, and Claude Code's
// settings.json, which it shares with Claude Code and its user.
const fs = require('fs');
const path = require('path');

function readJson(file) {
  try {
    // (some Windows editors save UTF-8 with a byte-order mark, which JSON.parse refuses)
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Writes a file whole or not at all: the text goes to a new file beside it,
// which then takes its name. Written in place, a file is empty for a moment
// and half-written for another, and someone reading it then (or a crash) gets
// that. A link is followed, so a settings.json kept elsewhere stays a link.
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
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
        if (left) {
          pause(20);
          continue;
        }
        // it is being held: written in place after all, rather than not at all
        fs.writeFileSync(target, text);
        fs.unlinkSync(temp);
        return;
      }
    }
  } catch (err) {
    try {
      fs.unlinkSync(temp);
    } catch {}
    throw err;
  }
}

function writeJson(file, obj) {
  writeFile(file, JSON.stringify(obj, null, 2));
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

module.exports = { readJson, writeFile, writeJson, bringOver };
