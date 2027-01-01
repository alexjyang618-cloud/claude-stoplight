const test = require('node:test');
const assert = require('node:assert/strict');
const trust = require('../lib/codex-trust');
const hooks = require('../lib/hooks');

const FILE = 'C:\\Users\\Al\\.codex\\hooks.json';
const KEY = `${FILE}:permission_request:0:0`;
const PLACE = { event: 'PermissionRequest', group: 0, hook: 0 };
const at = (text, more) => trust.status(Object.assign({ text, file: FILE, places: [PLACE] }, more));

test('an approval is read from the table Codex writes for it', () => {
  const map = trust.states(`model = "gpt"\n\n[hooks.state]\n\n[hooks.state.'${KEY}']\ntrusted_hash = "sha256:aa"\n\n[tui]\ntheme = "x"\n`);
  assert.deepEqual([...map], [[KEY, { trusted: 'sha256:aa', enabled: true }]]);
});

test('the key may be quoted either way, and the header spaced out', () => {
  const basic = KEY.replace(/\\/g, '\\\\');
  for (const header of [`[hooks.state."${basic}"]`, `[ hooks . state . '${KEY}' ]  # ours`, `["hooks".'state'."${basic.replace('Al', '\\u0041l')}"]`]) {
    assert.deepEqual([...trust.states(`${header}\nenabled = false # off\n trusted_hash='sha256:aa'`)], [[KEY, { trusted: 'sha256:aa', enabled: false }]], header);
  }
});

test('a dotted key and an inline table say the same as a header does', () => {
  const want = [[KEY, { trusted: 'sha256:aa', enabled: false }]];
  assert.deepEqual([...trust.states(`[hooks.state]\n'${KEY}'.trusted_hash = "sha256:aa"\n'${KEY}'.enabled = false`)], want);
  assert.deepEqual([...trust.states(`[hooks.state]\n'${KEY}' = { trusted_hash = "sha256:aa", enabled = false }`)], want);
  assert.deepEqual([...trust.states(`[hooks]\nstate.'${KEY}' = { enabled = false, trusted_hash = "sha256:aa" }`)], want);
  assert.deepEqual([...trust.states(`hooks = { state = { '${KEY}' = { trusted_hash = "sha256:aa", enabled = false } } }`)], want);
});

test('a byte order mark, Windows line ends and odd characters in a path do no harm', () => {
  const odd = 'C:\\a ] b # c\\hooks.json:stop:1:2';
  const map = trust.states(`\uFEFF[hooks.state.'${odd}']\r\ntrusted_hash = "sha256:aa"\r\nenabled = true\r\n[hooks.state.'${KEY}']\r\nenabled = false\r\n`);
  assert.deepEqual([...map], [
    [odd, { trusted: 'sha256:aa', enabled: true }],
    [KEY, { trusted: null, enabled: false }],
  ]);
});

test('what only looks like an approval is not taken for one', () => {
  const header = `[hooks.state.'${KEY}']`;
  assert.equal(trust.states(`# ${header}\n# trusted_hash = "sha256:aa"`).size, 0);
  assert.equal(trust.states(`note = """\n${header}\ntrusted_hash = "sha256:aa"\n"""`).size, 0);
  assert.equal(trust.states(`note = '''\n${header}\ntrusted_hash = "sha256:aa"\n'''`).size, 0);
  assert.equal(trust.states(`list = [ # ]\n  "]",\n  "x"\n]\n[other.state.'${KEY}']\ntrusted_hash = "sha256:aa"`).size, 0);
  // a hash under the next table belongs to that one, be it a list of tables or unreadable
  for (const next of ['[plugins.x]', '[[hooks.Stop]]', '[what is this', `[hooks.state.'${KEY}'.more]`]) {
    assert.deepEqual([...trust.states(`${header}\n#trusted_hash = "sha256:no"\n${next}\ntrusted_hash = "sha256:aa"`)], [[KEY, { trusted: null, enabled: true }]], next);
  }
});

test('the values around an approval are stepped over, whatever they are', () => {
  const text = [
    'when = 1979-05-27T07:32:00Z',
    'list = [[1, 2], ["a, ]", { b = "}" }], # not the end ]',
    ']',
    'say = """he said \\""" and "quoted""""',
    'this line = makes = no sense',
    'open = "never closed',
    `[hooks.state.'${KEY}']`,
    'other = 7',
    'trusted_hash = "sha256:aa"',
  ].join('\n');
  assert.equal(trust.states(text).get(KEY).trusted, 'sha256:aa');
});

test('no text makes it throw', () => {
  for (const text of [undefined, null, 7, {}, [], Buffer.from('x')]) assert.deepEqual([...trust.states(text)], []);
  const whole = `\uFEFF[hooks.state."a\\\\b:stop:0:0"]\r\ntrusted_hash = "x\\u0041"\nl = [1, { a = '''x''' }]\n[[b]]\n`;
  for (let i = 0; i <= whole.length; i += 1) {
    trust.states(whole.slice(0, i));
    trust.states(whole.slice(i));
  }
  for (const text of ['[', '[[', ']', '=', 'a=', 'a="\\', 'a="\\UFFFFFFFF"', 'a={', 'a=[', "a='''", '[hooks.state.]', `a=${'['.repeat(200000)}`]) {
    assert.equal(trust.states(text).size, 0, text.slice(0, 20));
  }
});

test('a hook is named as Codex names it', () => {
  assert.equal(trust.keyOf(FILE, PLACE), KEY);
  assert.equal(trust.keyOf('/h/hooks.json', { event: 'PreToolUse', group: 2, hook: 1 }), '/h/hooks.json:pre_tool_use:2:1');
  assert.equal(trust.keyOf('x', { event: 'Stop', group: 0, hook: 0 }), 'x:stop:0:0');
});

test('two spellings of a path are the same file where Windows would say so', () => {
  assert.equal(trust.sameFile(FILE, 'c:/users/al/.codex/HOOKS.json'), true);
  assert.equal(trust.sameFile(FILE, `\\\\?\\${FILE} `), true);
  assert.equal(trust.sameFile(FILE, 'C:\\Users\\Al\\.codex\\hooks.json.bak'), false);
  assert.equal(trust.sameFile(undefined, undefined), false);
});

test('a hook is found by its file however spelled, and by its place exactly', () => {
  const map = trust.states(`[hooks.state.'c:/users/al/.codex/hooks.json:permission_request:1:0']\ntrusted_hash = "sha256:aa"`);
  assert.equal(trust.find(map, FILE, { event: 'PermissionRequest', group: 1, hook: 0 }).trusted, 'sha256:aa');
  assert.equal(trust.find(map, FILE, PLACE), null);
  assert.equal(trust.find(map, FILE, { event: 'Stop', group: 1, hook: 0 }), null);
  assert.equal(trust.find(map, 'D:\\hooks.json', { event: 'PermissionRequest', group: 1, hook: 0 }), null);
  // the very same key is preferred to another spelling of it
  const two = new Map([
    [KEY.toLowerCase(), { trusted: 'old', enabled: true }],
    [KEY, { trusted: 'new', enabled: true }],
  ]);
  assert.equal(trust.find(two, FILE, PLACE).trusted, 'new');
});

test('with no hook of ours there is nothing to approve', () => {
  assert.equal(at('', { places: [] }), 'none');
  assert.equal(at('', { places: undefined }), 'none');
});

test('a hook the user has turned off says so, approved or not', () => {
  assert.equal(at(`[hooks.state.'${KEY}']\ntrusted_hash = "sha256:aa"\nenabled = false`), 'disabled');
  assert.equal(at(`[hooks.state.'${KEY}']\nenabled = false`), 'disabled');
});

test('a hook is trusted once approved, and not while the approval is of an older one', () => {
  const text = `[hooks.state.'${KEY}']\ntrusted_hash = "sha256:aa"`;
  assert.equal(at(text), 'trusted');
  assert.equal(at(text, { stale: ['sha256:bb'] }), 'trusted');
  assert.equal(at(text, { stale: ['sha256:aa'] }), 'untrusted');
  assert.equal(at(text.replace('sha256:aa', '')), 'untrusted');
  assert.equal(at(''), 'untrusted');
  assert.equal(at(undefined), 'untrusted');
});

test('every hook of ours has to be approved, not just one', () => {
  const settings = hooks.install({ hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: 'theirs' }] }] } }, hooks.codex({ script: 'C:\\t\\telltale-codex-hook.cmd', port: 1 }));
  const places = hooks.places(settings);
  assert.deepEqual(places, [{ event: 'PermissionRequest', group: 1, hook: 0 }]);
  const text = `[hooks.state.'${trust.keyOf(FILE, places[0])}']\ntrusted_hash = "sha256:aa"\n`;
  assert.equal(at(text, { places }), 'trusted');
  assert.equal(at(text, { places: [...places, PLACE] }), 'untrusted');
});

test('the approvals on record are listed once each, for remembering', () => {
  const places = [PLACE, { event: 'Stop', group: 0, hook: 0 }, { event: 'Stop', group: 1, hook: 0 }, { event: 'Stop', group: 2, hook: 0 }];
  const text = [
    `[hooks.state.'${KEY}']\ntrusted_hash = "sha256:aa"`,
    `[hooks.state.'${FILE}:stop:0:0']\ntrusted_hash = "sha256:aa"`,
    `[hooks.state.'${FILE}:stop:1:0']\nenabled = false`,
    `[hooks.state.'${FILE}:stop:9:0']\ntrusted_hash = "sha256:theirs"`,
  ].join('\n');
  assert.deepEqual(trust.hashes({ text, file: FILE, places }), ['sha256:aa']);
  assert.deepEqual(trust.hashes({ text: null, file: FILE, places }), []);
  assert.deepEqual(trust.hashes({ text, file: FILE }), []);
});

test('a hook that has been heard from is taken as approved while it stands and reads as it did then', () => {
  // Codex ran it, though nothing this reads says it was approved
  const heard = trust.witness({ text: '', file: FILE, places: [PLACE] });
  assert.equal(at('', { heard }), 'trusted');
  assert.equal(at('model = "gpt"', { heard }), 'trusted');
  // moved to another place, as by putting it back after someone else's
  assert.equal(at('', { heard, places: [{ event: 'PermissionRequest', group: 1, hook: 0 }] }), 'untrusted');
  // never heard
  assert.equal(at('', { heard: '' }), 'untrusted');
  assert.equal(at('', { heard: undefined }), 'untrusted');
});

test('an approval withdrawn or changed since the hook was heard from is not covered by that', () => {
  const text = `[hooks.state.'${KEY}']\ntrusted_hash = "sha256:aa"`;
  const heard = trust.witness({ text, file: FILE, places: [PLACE] });
  assert.equal(at('', { heard }), 'untrusted');
  assert.equal(at(text.replace('sha256:aa', 'sha256:bb'), { heard, stale: ['sha256:bb'] }), 'untrusted');
  // (still on record as it was: it ran with this, whatever is thought of it)
  assert.equal(at(text, { heard, stale: ['sha256:aa'] }), 'trusted');
  // and turned off stays turned off
  assert.equal(at(`${text}\nenabled = false`, { heard }), 'disabled');
});
