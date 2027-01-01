const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const git = require('../lib/git');

function repo(head) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-git-'));
  fs.mkdirSync(path.join(dir, '.git'));
  if (head !== undefined) fs.writeFileSync(path.join(dir, '.git', 'HEAD'), head);
  return dir;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 60));

// Waits for what is to come, which on a busy computer may take its time.
async function until(there) {
  for (const end = Date.now() + 10000; !there() && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 5));
}

test('the branch is read from the repository, from the folder or any folder inside it', async () => {
  const dir = repo('ref: refs/heads/work/2.0.0\n');
  assert.equal(await git.branchOf(dir), 'work/2.0.0');
  const inner = path.join(dir, 'src', 'deep');
  fs.mkdirSync(inner, { recursive: true });
  assert.equal(await git.branchOf(inner), 'work/2.0.0');
});

test('with no branch checked out it is the start of the commit', async () => {
  assert.equal(await git.branchOf(repo('3265c78aa0f2d5b1c9e4f6a7b8c9d0e1f2a3b4c5\n')), '3265c78');
});

test('a worktree says where its files are, and the branch is read from there', async () => {
  const main = repo('ref: refs/heads/main\n');
  const files = path.join(main, '.git', 'worktrees', 'feature');
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(files, 'HEAD'), 'ref: refs/heads/feature-x\n');
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-tree-'));
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${files}\n`);
  assert.equal(await git.branchOf(tree), 'feature-x');
  // one given relative to the worktree
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${path.relative(tree, files)}\n`);
  assert.equal(await git.branchOf(tree), 'feature-x');
});

test('a folder in no repository, or one that cannot be made sense of, has none', async () => {
  assert.equal(await git.branchOf(fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-none-'))), null);
  assert.equal(await git.branchOf(repo()), null);
  assert.equal(await git.branchOf(repo('nonsense')), null);
  assert.equal(await git.branchOf(repo('ref: refs/remotes/origin/main')), null);
  assert.equal(await git.branchOf(repo('ref: refs/heads/a\x1b[31mb')), null);
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-bad-'));
  fs.writeFileSync(path.join(tree, '.git'), 'not a pointer');
  assert.equal(await git.branchOf(tree), null);
  for (const bad of [null, undefined, '', 'relative/path', 42]) assert.equal(await git.branchOf(bad), null);
});

test('nothing is looked for on another computer', async () => {
  const started = Date.now();
  assert.equal(await git.branchOf('\\\\192.0.2.1\\share\\repo'), null);
  assert.equal(await git.branchOf('//192.0.2.1/share/repo'), null);
  // nor where a repository says its own files are
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-far-'));
  fs.writeFileSync(path.join(tree, '.git'), 'gitdir: //192.0.2.1/share/repo/.git\n');
  assert.equal(await git.branchOf(tree), null);
  fs.writeFileSync(path.join(tree, '.git'), 'gitdir: \\\\192.0.2.1\\share\\repo\\.git\n');
  assert.equal(await git.branchOf(tree), null);
  assert.ok(Date.now() - started < 2000, 'and nothing waited for one');
});

test('asked often, the answer is the last one found, and the folder is looked at again only after a while', async () => {
  const dir = repo('ref: refs/heads/one\n');
  let t = 1000;
  const changes = [];
  let looks = 0;
  const look = (d) => {
    looks += 1;
    return git.branchOf(d);
  };
  const branch = git.watcher({ ttl: 15000, now: () => t, changed: (d) => changes.push(d), look });
  // not known at the first asking: it is looked for meanwhile
  assert.equal(branch(dir), null);
  await until(() => changes.length === 1);
  assert.equal(branch(dir), 'one');
  assert.deepEqual(changes, [dir]);
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/two\n');
  t += 14000;
  assert.equal(branch(dir), 'one');
  await tick();
  assert.equal(branch(dir), 'one');
  assert.equal(looks, 1);
  t += 2000;
  assert.equal(branch(dir), 'one'); // (this asking is what sets off the next look)
  await until(() => changes.length === 2);
  assert.equal(branch(dir), 'two');
  assert.deepEqual(changes, [dir, dir]);
  assert.equal(branch(null), null);
});

test('a look that fails leaves no branch, and the next one is still taken', async () => {
  let t = 0;
  let calls = 0;
  const branch = git.watcher({
    ttl: 10,
    now: () => t,
    look: async () => {
      calls += 1;
      if (calls === 1) throw new Error('no');
      return 'main';
    },
  });
  assert.equal(branch('C:\\x'), null);
  await tick();
  assert.equal(branch('C:\\x'), null);
  t = 20;
  branch('C:\\x');
  await tick();
  assert.equal(branch('C:\\x'), 'main');
});
