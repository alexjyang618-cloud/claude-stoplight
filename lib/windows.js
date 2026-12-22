// Finding the window a session lives in, and bringing it to the front.
//
// A session's process is known (Claude Code's registry names it), and what
// matters is whose window it is running in. Three ways to tell, best first:
//
//  1. Its console. A program in a terminal has a console window, or stands in
//     one: under Windows Terminal it is an invisible one that the terminal's
//     own window owns. The owner is the window wanted, and the right one even
//     when a single terminal process has several.
//  2. Its ancestors. Failing that, the nearest program above it that has a
//     window: an editor whose terminal it runs in, the Claude app. If that has
//     several, the one named after the session's folder, then the one in use
//     last.
//  3. The folder's name, as a whole word, in any window's title: for a session
//     whose process is not known, or not on this side of the fence (WSL).
//
// Windows is asked directly, through koffi, so no program is started for any
// of it: a look takes a few milliseconds. The choosing is kept apart from the
// asking, so it can be tested.
const CONSOLES = new Set(['ConsoleWindowClass', 'PseudoConsoleWindow']);
// programs that start others without the others being "in" them
const NOT_HOSTS = new Set(['explorer.exe', 'services.exe', 'svchost.exe', 'wininit.exe', 'winlogon.exe', 'sihost.exe', 'runtimebroker.exe']);
const MAX_DEPTH = 16;

// The process and those above it, nearest first. `procs`: pid -> { ppid, name }.
function lineage(pid, procs) {
  const chain = [];
  for (let at = pid; at > 4 && chain.length < MAX_DEPTH && !chain.includes(at); ) {
    const p = procs.get(at);
    if (!p || NOT_HOSTS.has(p.name)) break;
    chain.push(at);
    at = p.ppid;
  }
  return chain;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// is `word` in the title as a word of its own? ("app" is not in "WhatsApp",
// nor "api" in "api-server")
function names(title, word) {
  return Boolean(word) && new RegExp(`(^|[^\\p{L}\\p{N}_-])${escape(word)}($|[^\\p{L}\\p{N}_-])`, 'iu').test(title);
}

const isReal = (w) => w.visible && Boolean(w.title) && !w.tool;

// `wins`: every top-level window, front to back: { hwnd, pid, title, cls,
// visible, tool, owner }. Returns the hwnd, or null. `self`: our own process,
// whose windows are never the answer.
function choose({ pid, folder }, procs, wins, self) {
  const byHandle = new Map(wins.map((w) => [w.hwnd, w]));
  const rootOf = (w) => {
    let at = w;
    for (let i = 0; i < 8 && at.owner && byHandle.has(at.owner); i++) at = byHandle.get(at.owner);
    return at;
  };
  const chain = pid ? lineage(pid, procs).filter((p) => p !== self) : [];
  for (const p of chain) {
    for (const w of wins) {
      if (w.pid !== p || !CONSOLES.has(w.cls)) continue;
      const root = rootOf(w);
      if (root.visible) return root.hwnd;
    }
  }
  for (const p of chain) {
    const own = wins.filter((w) => w.pid === p && isReal(w) && !w.owner);
    if (own.length) return (own.find((w) => names(w.title, folder)) || own[0]).hwnd;
  }
  const titled = wins.find((w) => w.pid !== self && isReal(w) && !w.owner && names(w.title, folder));
  return titled ? titled.hwnd : null;
}

// --------------------------------------------------------------- asking Windows

const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x80;
const GW_OWNER = 4;
const SW_RESTORE = 9;
const TH32CS_SNAPPROCESS = 2;
const ENTRY_SIZE = 568; // PROCESSENTRY32W, 64-bit
// Windows' own yes or no is four bytes, and any bit of them set means yes: read
// as one byte, a yes can come out as no
const BOOL = 'int32_t';

const text = (buf, chars) => buf.toString('utf16le', 0, chars * 2);

function connect() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const EnumProc = koffi.proto('int32_t __stdcall ClawdEnumProc(intptr_t hwnd, intptr_t extra)');
  const u = (name, ret, args) => user32.func('__stdcall', name, ret, args);
  const k = (name, ret, args) => kernel32.func('__stdcall', name, ret, args);
  const api = {
    EnumWindows: u('EnumWindows', BOOL, [koffi.pointer(EnumProc), 'intptr_t']),
    GetWindowThreadProcessId: u('GetWindowThreadProcessId', 'uint32', ['intptr_t', 'void *']),
    GetWindowTextW: u('GetWindowTextW', 'int', ['intptr_t', 'void *', 'int']),
    GetClassNameW: u('GetClassNameW', 'int', ['intptr_t', 'void *', 'int']),
    GetWindowLongW: u('GetWindowLongW', 'int32', ['intptr_t', 'int']),
    GetWindow: u('GetWindow', 'intptr_t', ['intptr_t', 'uint32']),
    IsWindowVisible: u('IsWindowVisible', BOOL, ['intptr_t']),
    IsIconic: u('IsIconic', BOOL, ['intptr_t']),
    ShowWindow: u('ShowWindow', BOOL, ['intptr_t', 'int']),
    GetForegroundWindow: u('GetForegroundWindow', 'intptr_t', []),
    SetForegroundWindow: u('SetForegroundWindow', BOOL, ['intptr_t']),
    SwitchToThisWindow: u('SwitchToThisWindow', 'void', ['intptr_t', BOOL]),
    CreateToolhelp32Snapshot: k('CreateToolhelp32Snapshot', 'intptr_t', ['uint32', 'uint32']),
    Process32FirstW: k('Process32FirstW', BOOL, ['intptr_t', 'void *']),
    Process32NextW: k('Process32NextW', BOOL, ['intptr_t', 'void *']),
    CloseHandle: k('CloseHandle', BOOL, ['intptr_t']),
  };
  const num = Number; // (a handle fits a double; koffi gives a BigInt for a large one)

  // every process: pid -> { ppid, name }
  function processes() {
    const map = new Map();
    const snap = api.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (num(snap) === -1) return map;
    try {
      const e = Buffer.alloc(ENTRY_SIZE);
      e.writeUInt32LE(ENTRY_SIZE, 0);
      for (let ok = api.Process32FirstW(snap, e); ok; ok = api.Process32NextW(snap, e)) {
        const raw = e.toString('utf16le', 44, 564);
        map.set(e.readUInt32LE(8), { ppid: e.readUInt32LE(32), name: raw.slice(0, raw.indexOf('\0')).toLowerCase() });
      }
    } finally {
      api.CloseHandle(snap);
    }
    return map;
  }

  function windows() {
    const list = [];
    const buf = Buffer.alloc(1024);
    const pid = Buffer.alloc(4);
    api.EnumWindows((hwnd) => {
      api.GetWindowThreadProcessId(hwnd, pid);
      const cls = text(buf, api.GetClassNameW(hwnd, buf, 256));
      const title = text(buf, api.GetWindowTextW(hwnd, buf, 512));
      list.push({
        hwnd: num(hwnd),
        pid: pid.readUInt32LE(0),
        title,
        cls,
        visible: Boolean(api.IsWindowVisible(hwnd)),
        tool: Boolean(api.GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW),
        owner: num(api.GetWindow(hwnd, GW_OWNER)),
      });
      return 1; // go on to the next
    }, 0);
    return list;
  }

  const find = (who) => choose(who, processes(), windows(), process.pid);

  return {
    processes,
    windows,
    find,
    // Returns whether there was a window to bring forward.
    focus(who) {
      const hwnd = find(who);
      if (!hwnd) return false;
      if (api.IsIconic(hwnd)) api.ShowWindow(hwnd, SW_RESTORE);
      if (!api.SetForegroundWindow(hwnd)) api.SwitchToThisWindow(hwnd, 1);
      return true;
    },
    inFront(who) {
      const hwnd = find(who);
      return Boolean(hwnd) && num(api.GetForegroundWindow()) === hwnd;
    },
  };
}

// What to use where Windows cannot be asked: nothing is found.
const NONE = { available: false, processes: () => new Map(), windows: () => [], find: () => null, focus: () => false, inFront: () => false };

function open(platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || !/64$/.test(arch)) return NONE;
  try {
    return Object.assign({ available: true }, connect());
  } catch (err) {
    return Object.assign({}, NONE, { error: err.message });
  }
}

module.exports = { lineage, names, choose, open };
