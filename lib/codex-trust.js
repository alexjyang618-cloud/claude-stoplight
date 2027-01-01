// Whether Codex will run the hook the widget has put in, as far as can be told
// from Codex's own config.
//
// Codex runs no hook until its user has said it may, and an unapproved hook is
// skipped without a word: nothing arrives, and nothing looks broken. So the
// widget has to be able to say that there is a step left to take. The approval
// is recorded in Codex's config.toml, a table for each hook:
//
//   [hooks.state.'C:\Users\me\.codex\hooks.json:permission_request:0:0']
//   trusted_hash = "sha256:..."
//   enabled = false              (only where the user has turned it off)
//
// named by the file the hook is in, its event, and its place in the lists there
// (lib/hooks.js: places). The hash is of the hook as it was when approved: one
// that has changed since no longer matches, and is skipped until approved again.
//
// How Codex works out that hash is its own business and may change, so it is not
// worked out here. Whoever changes a hook of ours asks for the hashes on record
// first (hashes), remembers them, and passes them back as `stale`: an approval
// that still carries one of those is of the hook as it used to be.
//
// The config is only ever read, never written: the approval is the user's to
// give. Nothing here reads a file either; main.js does, and passes in the text.

// ---------------------------------------------------------------- the TOML

// As much of a TOML reader as this takes. It walks the text value by value
// rather than line by line, so that a string or a list running over several
// lines (a prompt someone has written into their config, say) cannot pass for a
// table of its own. Strings and booleans are kept, inline tables are opened up,
// and everything else is stepped over.
class Reader {
  constructor(text) {
    this.text = text;
    this.at = 0;
  }

  fail() {
    throw new Error('not TOML this reads');
  }

  // Spaces and tabs (a carriage return is one of them); and, where a value may
  // run on to the next line, line ends and comments as well.
  space(lines) {
    for (; this.at < this.text.length; this.at += 1) {
      const c = this.text[this.at];
      if (c === ' ' || c === '\t' || c === '\r' || (lines && c === '\n')) continue;
      if (!lines || c !== '#') return;
      this.toLineEnd();
      if (this.at >= this.text.length) return;
    }
  }

  toLineEnd() {
    const end = this.text.indexOf('\n', this.at);
    this.at = end === -1 ? this.text.length : end;
  }

  take(s) {
    if (!this.text.startsWith(s, this.at)) return false;
    this.at += s.length;
    return true;
  }

  // A quoted string on one line, as it reads once unquoted.
  string() {
    const quote = this.text[this.at];
    let out = '';
    for (this.at += 1; this.at < this.text.length; ) {
      const c = this.text[this.at];
      if (c === '\n') break;
      this.at += 1;
      if (c === quote) return out;
      out += c === '\\' && quote === '"' ? this.escape() : c;
    }
    return this.fail();
  }

  escape() {
    const c = this.text[this.at];
    this.at += 1;
    const plain = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' };
    if (Object.hasOwn(plain, c)) return plain[c];
    const digits = { x: 2, u: 4, U: 8 }[c];
    const hex = digits ? this.text.slice(this.at, this.at + digits) : '';
    if (!digits || hex.length !== digits || !/^[0-9a-f]+$/i.test(hex) || parseInt(hex, 16) > 0x10ffff) return this.fail();
    this.at += digits;
    return String.fromCodePoint(parseInt(hex, 16));
  }

  // A string in triple quotes. Codex writes neither a hash nor a key so, and it
  // is only stepped over.
  longString(quotes) {
    for (this.at += 3; this.at < this.text.length; this.at += 1) {
      if (quotes === '"""' && this.text[this.at] === '\\') this.at += 1;
      else if (this.take(quotes)) {
        // up to two more quotes at the end belong to the string
        while (this.text[this.at] === quotes[0]) this.at += 1;
        return undefined;
      }
    }
    return this.fail();
  }

  // A dotted key, as the list of its parts.
  key() {
    const parts = [];
    do {
      this.space();
      const c = this.text[this.at];
      if (c === '"' || c === "'") parts.push(this.string());
      else {
        const start = this.at;
        while (this.at < this.text.length && /[A-Za-z0-9_-]/.test(this.text[this.at])) this.at += 1;
        if (this.at === start) this.fail();
        parts.push(this.text.slice(start, this.at));
      }
      this.space();
    } while (this.take('.'));
    return parts;
  }

  // `key = value`, handed to `keep` as a path and a value, one call for each
  // value within it when it is an inline table.
  pair(path, keep) {
    const full = path.concat(this.key());
    if (!this.take('=')) this.fail();
    this.space();
    this.value(full, keep);
  }

  value(path, keep) {
    const c = this.text[this.at];
    if (this.text.startsWith('"""', this.at) || this.text.startsWith("'''", this.at)) this.longString(c.repeat(3));
    else if (c === '"' || c === "'") keep(path, this.string());
    else if (c === '{') this.items('}', () => this.pair(path, keep));
    else if (c === '[') this.items(']', () => this.value(path, () => {}));
    else {
      const start = this.at;
      while (this.at < this.text.length && !/[,\]}#\n]/.test(this.text[this.at])) this.at += 1;
      const word = this.text.slice(start, this.at).trim();
      if (!word) this.fail();
      if (word === 'true' || word === 'false') keep(path, word === 'true');
    }
  }

  items(close, one) {
    this.at += 1;
    for (;;) {
      this.space(true);
      if (this.take(close)) return;
      one();
      this.space(true);
      if (this.take(',')) continue;
      if (this.take(close)) return;
      this.fail();
    }
  }
}

// Every hook the config says anything about: its key -> { trusted, enabled }.
// The headers Codex writes are read, and so are the other ways TOML has of
// saying the same (a dotted key or an inline table under [hooks.state]). A line
// that makes no sense is passed over, and the reading goes on after it.
function states(text) {
  const map = new Map();
  if (typeof text !== 'string') return map;
  const entry = (key) => {
    if (!map.has(key)) map.set(key, { trusted: null, enabled: true });
    return map.get(key);
  };
  const keep = (path, value) => {
    if (path.length !== 4 || path[0] !== 'hooks' || path[1] !== 'state') return;
    const e = entry(path[2]);
    if (path[3] === 'trusted_hash' && typeof value === 'string') e.trusted = value;
    if (path[3] === 'enabled' && typeof value === 'boolean') e.enabled = value;
  };
  const r = new Reader(text.replace(/^\uFEFF/, ''));
  let table = [];
  for (;;) {
    r.space(true);
    if (r.at >= r.text.length) return map;
    const start = r.at;
    const header = r.text[start] === '[';
    try {
      if (header) {
        // until its name has been read, what follows belongs to no table
        table = null;
        const list = r.take('[[');
        if (!list) r.take('[');
        const path = r.key();
        if (!r.take(list ? ']]' : ']')) r.fail();
        if (!list) {
          table = path;
          if (path.length === 3 && path[0] === 'hooks' && path[1] === 'state') entry(path[2]);
        }
      } else {
        r.pair(table || [], table ? keep : () => {});
      }
    } catch {
      // (lists nested deep enough to run out of stack end up here as well)
      r.at = start;
    }
    r.toLineEnd();
  }
}

// ------------------------------------------------------------ whose is whose

// PermissionRequest -> permission_request
const snake = (event) => String(event).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

const suffixOf = (place) => `${snake(place.event)}:${place.group}:${place.hook}`;

// Codex's name for the hook at `place` ({ event, group, hook }) in `file`.
function keyOf(file, place) {
  return `${file}:${suffixOf(place)}`;
}

// Do two paths name the same file, as Windows sees it? Codex writes the path as
// it was given it, which need not be how the widget spells it.
function sameFile(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const norm = (p) => p.trimEnd().replace(/\//g, '\\').replace(/^\\\\\?\\/, '').toLowerCase();
  return norm(a) === norm(b);
}

// What is on record for one hook, or null. The key is taken apart from its end,
// since the path in it has a colon of its own after the drive letter.
function find(map, file, place) {
  const exact = map.get(keyOf(file, place));
  if (exact) return exact;
  const suffix = suffixOf(place);
  for (const [key, entry] of map) {
    const m = /^([^]*):([^:]*:[^:]*:[^:]*)$/.exec(key.trim());
    if (m && m[2] === suffix && sameFile(m[1], file)) return entry;
  }
  return null;
}

// What stands when a hook of ours is heard from: which hooks there are, by the
// name Codex gives each, and what is on record for each.
function witness({ text, file, places }) {
  if (!Array.isArray(places)) return '';
  const map = states(text);
  return JSON.stringify(places.map((place) => [keyOf(file, place), (find(map, file, place) || {}).trusted || null]));
}

// How our hooks stand with Codex: 'none' (there are none), 'disabled' (the user
// has turned one off), 'trusted' (they will run) or 'untrusted' (they wait for
// the user to say so). `text` is the config's, `file` the hooks.json they are
// in, `places` where in it, and `stale` the hashes known to be of older hooks.
//
// A hook that has run has been approved, whether or not the record of that can
// be made out here. `heard` is what witness() made of things when one was last
// heard from, and that counts for as long as it would make the same: not for a
// hook that has since moved, nor once the record has changed or gone.
function status({ text, file, places, stale, heard }) {
  if (!Array.isArray(places) || !places.length) return 'none';
  const map = states(text);
  const entries = places.map((place) => find(map, file, place));
  if (entries.some((e) => e && !e.enabled)) return 'disabled';
  const old = Array.isArray(stale) ? stale : [];
  if (entries.every((e) => e && e.trusted && !old.includes(e.trusted))) return 'trusted';
  return heard && heard === witness({ text, file, places }) ? 'trusted' : 'untrusted';
}

// The approvals on record for our hooks, to be remembered as stale by whoever is
// about to change them.
function hashes({ text, file, places }) {
  if (!Array.isArray(places)) return [];
  const map = states(text);
  const list = places.map((place) => find(map, file, place)).map((e) => e && e.trusted);
  return [...new Set(list.filter(Boolean))];
}

module.exports = { states, keyOf, sameFile, find, witness, status, hashes };
