const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const git = require('../lib/git');

function repo(head) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-git-'));
  fs.mkdirSync(path.join(dir, '.git'));
  if (head !== undefined) fs.writeFileSync(path.join(dir, '.git', 'HEAD'), head);
  return dir;
}

test('the branch is read from the repository, from the folder or any folder inside it', () => {
  const dir = repo('ref: refs/heads/work/2.0.0\n');
  assert.equal(git.branchOf(dir), 'work/2.0.0');
  const inner = path.join(dir, 'src', 'deep');
  fs.mkdirSync(inner, { recursive: true });
  assert.equal(git.branchOf(inner), 'work/2.0.0');
});

test('with no branch checked out it is the start of the commit', () => {
  assert.equal(git.branchOf(repo('3265c78aa0f2d5b1c9e4f6a7b8c9d0e1f2a3b4c5\n')), '3265c78');
});

test('a worktree says where its files are, and the branch is read from there', () => {
  const main = repo('ref: refs/heads/main\n');
  const files = path.join(main, '.git', 'worktrees', 'feature');
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(files, 'HEAD'), 'ref: refs/heads/feature-x\n');
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-tree-'));
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${files}\n`);
  assert.equal(git.branchOf(tree), 'feature-x');
  // one given relative to the worktree
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${path.relative(tree, files)}\n`);
  assert.equal(git.branchOf(tree), 'feature-x');
});

test('a folder in no repository, or one that cannot be made sense of, has none', () => {
  assert.equal(git.branchOf(fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-none-'))), null);
  assert.equal(git.branchOf(repo()), null);
  assert.equal(git.branchOf(repo('nonsense')), null);
  assert.equal(git.branchOf(repo('ref: refs/remotes/origin/main')), null);
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'clawd-bad-'));
  fs.writeFileSync(path.join(tree, '.git'), 'not a pointer');
  assert.equal(git.branchOf(tree), null);
  for (const bad of [null, undefined, '', 'relative/path', 42]) assert.equal(git.branchOf(bad), null);
  assert.equal(git.branchOf(path.join(os.tmpdir(), 'clawd-no-such-folder', 'x')), git.branchOf(os.tmpdir()));
});

test('asked often, a folder is looked at again only after a while', () => {
  const dir = repo('ref: refs/heads/one\n');
  let t = 1000;
  const branch = git.cached(15000, () => t);
  assert.equal(branch(dir), 'one');
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/two\n');
  t += 14000;
  assert.equal(branch(dir), 'one');
  t += 2000;
  assert.equal(branch(dir), 'two');
  assert.equal(branch(null), null);
});
