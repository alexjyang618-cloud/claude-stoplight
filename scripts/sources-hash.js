// A fingerprint of everything that goes into the built app: the files
// package.json's build.files names, the two package files, and what the
// installer is told to do beyond the usual (build/installer.nsh). The build
// writes it down beside the installer (copy-dist.js), and the release checks it
// (release.js), so an installer built before the last change to the sources is
// never published under a tag that has that change in it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const NAME = 'sources.sha256';

function walk(dir, out) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) walk(full, out);
    else if (item.isFile()) out.push(full);
  }
}

function sources() {
  const list = ['main.js', 'preload.js', 'package.json', 'package-lock.json', path.join('build', 'icon.ico'), path.join('build', 'installer.nsh')].map((f) => path.join(root, f));
  for (const dir of ['lib', 'renderer']) walk(path.join(root, dir), list);
  for (const name of fs.readdirSync(path.join(root, 'build'))) {
    if (/^tray-.*\.ico$/.test(name)) list.push(path.join(root, 'build', name));
  }
  return list.filter((f) => fs.existsSync(f)).sort();
}

function sourcesHash() {
  const hash = crypto.createHash('sha256');
  for (const file of sources()) {
    hash.update(path.relative(root, file).replace(/\\/g, '/'));
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

module.exports = { NAME, sourcesHash };
