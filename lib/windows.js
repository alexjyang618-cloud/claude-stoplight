// Finding the window a session lives in, and bringing it to the front.
//
// A session's process is known (Claude Code's registry names it), and what
// matters is whose window it is running in. Three ways to tell, best first:
//
//  1. Its console. Every program in a terminal has a console, and a console has
//     a window: in Windows Terminal an invisible one, which the terminal's own
//     window owns. That owner is the window wanted. It is the only thing that
//     tells one of a terminal's several windows from another, and the only
//     thing that leads to the terminal at all when Windows handed the console
//     to it, as it does with one opened from the Start menu: the terminal is
//     then no ancestor of the program in it.
//  2. Its ancestors. Failing that, the nearest program above it that has a
//     window: an editor whose terminal it runs in, the Claude app. If that has
//     several, the one named after the session's folder, then the one in use
//     last.
//  3. The folder's name, as a whole word, in any window's title: for a session
//     whose process is not known, or not on this side of the fence (WSL). This
//     is a guess (a browser tab may have the word in it), and is said to be one:
//     good enough to bring a window forward, not to take it that the session
//     has been seen there.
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
// visible, tool, owner }. `console`: the window its console stands in, when it
// could be asked for, or 0. `self`: our own process, whose windows are never the
// answer. Returns { hwnd, sure }, not `sure` where there was only a title to go
// by; or null.
function locate({ pid, folder }, procs, wins, self, console = 0) {
  const byHandle = new Map(wins.map((w) => [w.hwnd, w]));
  const rootOf = (w) => {
    let at = w;
    for (let i = 0; i < 8 && at.owner && byHandle.has(at.owner); i++) at = byHandle.get(at.owner);
    return at;
  };
  const sure = (hwnd) => ({ hwnd, sure: true });
  if (console && byHandle.has(console) && byHandle.get(console).visible) return sure(console);
  const chain = pid ? lineage(pid, procs).filter((p) => p !== self) : [];
  for (const p of chain) {
    for (const w of wins) {
      if (w.pid !== p || !CONSOLES.has(w.cls)) continue;
      const root = rootOf(w);
      if (root.visible) return sure(root.hwnd);
    }
  }
  for (const p of chain) {
    const own = wins.filter((w) => w.pid === p && isReal(w) && !w.owner);
    if (own.length) return sure((own.find((w) => names(w.title, folder)) || own[0]).hwnd);
  }
  const titled = wins.find((w) => w.pid !== self && isReal(w) && !w.owner && names(w.title, folder));
  return titled ? { hwnd: titled.hwnd, sure: false } : null;
}

// The same, as the window alone.
function choose(...args) {
  const at = locate(...args);
  return at ? at.hwnd : null;
}

// The programs a process has started that are still running: their ids.
// `procs`: pid -> { ppid, name }.
function childrenOf(procs, pid) {
  const list = [];
  for (const [id, p] of procs) if (p.ppid === pid && id !== pid) list.push(id);
  return list;
}

// A full-screen window: a film, a game, a slide show. It covers its display
// exactly, edge to edge. (A window that is merely as large as it can be, with
// the taskbar tucked away, overhangs the display by its border instead.) The
// desktop does too, and is not one; nor is anything of our own.
// `front`: { pid, cls, visible, rect, display }, the last two as
// { left, top, right, bottom } in the screen's own pixels.
const DESKTOP = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']);

function isFullscreen(front, self) {
  if (!front || !front.visible || front.pid === self || DESKTOP.has(front.cls)) return false;
  const { rect: r, display: d } = front;
  return r.left === d.left && r.top === d.top && r.right === d.right && r.bottom === d.bottom && d.right > d.left && d.bottom > d.top;
}

// May a full-screen window put the widget out of sight? Not while an agent needs
// the user, a menu is up, or a panel they opened themselves is. A panel that is
// open only because the pointer rests on it was not asked for: switched to a
// full-screen app by keyboard, it goes with the rest of the widget.
const mayHide = ({ needed, menu, pinned }) => !needed && !menu && !pinned;

// How tall the inside of the settings window is to be on a display whose work
// area is `area`, and where its top goes. `bounds`: the window as it is, `inside`:
// how tall its inside is, `asked`: how tall its page is. It is moved only when it
// is made taller or shorter: where the user puts it is otherwise their affair.
// (Rounding, at some scales, makes a height a pixel more or less.)
const ROOM = 60; // left over on a display too short for the page
function fitTo(area, bounds, inside, asked) {
  const height = Math.min(asked, Math.max(200, area.height - ROOM));
  if (Math.abs(height - inside) <= 2) return { height, y: bounds.y };
  const lowest = area.y + area.height - (height + bounds.height - inside);
  return { height, y: Math.max(area.y, Math.min(bounds.y, lowest)) };
}

// Has a window that was asked forward come? Windows may take a moment over it, and
// may refuse: a program is not always let take the front from another. So it is
// looked for, by `isFront`, for a second at most.
async function cameForward(isFront, { tries = 11, every = 100 } = {}) {
  for (let left = tries; left > 0; left--) {
    try {
      if (isFront()) return true;
    } catch {}
    if (left > 1) await new Promise((resolve) => setTimeout(resolve, every));
  }
  return false;
}

// What comes of the keyboard when the panel goes from how it `was` to how it `is`
// ({ open, pinned }, pinned being held open for the keyboard). 'give': it has been
// shut from the keyboard, and what is typed next is for the window the user was in
// before. That is a pinned one that has shut; or any that was shut with Esc
// (`escaped`), since one the pointer opened has the keyboard too once it is clicked.
// (Left by the pointer it keeps it: nobody has said that they are done typing.)
// 'forget': the keyboard has gone elsewhere, and the pointer keeps the panel open.
// The window it was opened over is then not where the user was last. Else null.
function keyboardAfter(was, is, escaped) {
  if (was.open && !is.open && (was.pinned || escaped)) return 'give';
  return was.pinned && !is.pinned ? 'forget' : null;
}

// Whose the keyboard is once a window of ours (`own`) lets go of it. Windows gives
// it to nobody by itself while the window stays up, and what is typed next goes
// nowhere. It is the window that had it before (`had`), if that is still there to
// be typed in; else the first behind ours that is: opened from the tray icon,
// ours was opened from the taskbar, which is where nobody was working, or from
// the flyout over it that holds the icons there is no room for (by its name in
// Windows 11, and in 10), which may not have gone yet. One that
// is always in front is there whoever is being worked in. `away(hwnd)`: put
// away, or not to be seen though it says it is. Returns 0 for none.
const TASKBAR = /^(Shell_.*TrayWnd|TopLevelWindowForOverflowXamlIsland|NotifyIconOverflowWindow)$/;

function nextInFront(had, wins, self, own, away) {
  const before = had && had !== own ? wins.find((w) => w.hwnd === had) : null;
  if (before && before.visible && !TASKBAR.test(before.cls) && !away(had)) return had;
  const behind = wins.find((w) => w.pid !== self && isReal(w) && !w.topmost && !away(w.hwnd));
  return behind ? behind.hwnd : 0;
}

// --------------------------------------------------------------- asking Windows

const MONITOR_NEAREST = 2;
const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x80;
const WS_EX_TOPMOST = 0x8;
const DWMWA_CLOAKED = 14; // there, and not drawn: a suspended app's window, one on another desktop
const GW_OWNER = 4;
const GA_ROOTOWNER = 3;
const ATTACH_PARENT = 0xffffffff;
const STD_HANDLES = [0xfffffff6, 0xfffffff5, 0xfffffff4]; // in, out, error
const SW_RESTORE = 9;
const TH32CS_SNAPPROCESS = 2;
const ENTRY_SIZE = 568; // PROCESSENTRY32W, 64-bit
const HOLDER_SIZE = 668; // RM_PROCESS_INFO
const HOLDERS_MAX = 8;
const QUERY_LIMITED = 0x1000; // PROCESS_QUERY_LIMITED_INFORMATION
// Windows' own yes or no is four bytes, and any bit of them set means yes: read
// as one byte, a yes can come out as no
const BOOL = 'int32_t';

const text = (buf, chars) => buf.toString('utf16le', 0, chars * 2);

function connect() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const EnumProc = koffi.proto('int32_t __stdcall TelltaleEnumProc(intptr_t hwnd, intptr_t extra)');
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
    AttachConsole: k('AttachConsole', BOOL, ['uint32']),
    FreeConsole: k('FreeConsole', BOOL, []),
    GetConsoleWindow: k('GetConsoleWindow', 'intptr_t', []),
    GetConsoleProcessList: k('GetConsoleProcessList', 'uint32', ['void *', 'uint32']),
    SetConsoleCtrlHandler: k('SetConsoleCtrlHandler', BOOL, ['intptr_t', BOOL]),
    GetStdHandle: k('GetStdHandle', 'intptr_t', ['uint32']),
    SetStdHandle: k('SetStdHandle', BOOL, ['uint32', 'intptr_t']),
    GetAncestor: u('GetAncestor', 'intptr_t', ['intptr_t', 'uint32']),
    GetWindowRect: u('GetWindowRect', BOOL, ['intptr_t', 'void *']),
    MonitorFromWindow: u('MonitorFromWindow', 'intptr_t', ['intptr_t', 'uint32']),
    GetMonitorInfoW: u('GetMonitorInfoW', BOOL, ['intptr_t', 'void *']),
    CloseHandle: k('CloseHandle', BOOL, ['intptr_t']),
    OpenProcess: k('OpenProcess', 'intptr_t', ['uint32', BOOL, 'uint32']),
    QueryFullProcessImageNameW: k('QueryFullProcessImageNameW', BOOL, ['intptr_t', 'uint32', 'void *', 'void *']),
  };
  // Windows' own way of asking who has a file open (it is how an installer
  // knows which programs to ask to close). Loaded when first wanted.
  let restart = null;
  function restartManager() {
    if (restart) return restart;
    const lib = koffi.load('rstrtmgr.dll');
    restart = {
      start: lib.func('__stdcall', 'RmStartSession', 'uint32', ['void *', 'uint32', 'void *']),
      register: lib.func('__stdcall', 'RmRegisterResources', 'uint32', ['uint32', 'uint32', koffi.pointer('str16'), 'uint32', 'void *', 'uint32', 'void *']),
      list: lib.func('__stdcall', 'RmGetList', 'uint32', ['uint32', 'void *', 'void *', 'void *', 'void *']),
      end: lib.func('__stdcall', 'RmEndSession', 'uint32', ['uint32']),
    };
    return restart;
  }
  // Loaded when first wanted, as the restart manager is.
  let cloak = null;
  const cloaked = (hwnd) => {
    if (!cloak) cloak = koffi.load('dwmapi.dll').func('__stdcall', 'DwmGetWindowAttribute', 'int32', ['intptr_t', 'uint32', 'void *', 'uint32']);
    const is = Buffer.alloc(4);
    return cloak(hwnd, DWMWA_CLOAKED, is, 4) === 0 && is.readUInt32LE(0) !== 0;
  };
  // a window of ours, by its handle as Electron gives it
  const ours = (handle) => (handle.length >= 8 ? handle.readBigInt64LE(0) : BigInt(handle.readInt32LE(0)));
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
      const style = api.GetWindowLongW(hwnd, GWL_EXSTYLE);
      list.push({
        hwnd: num(hwnd),
        pid: pid.readUInt32LE(0),
        title,
        cls,
        visible: Boolean(api.IsWindowVisible(hwnd)),
        tool: Boolean(style & WS_EX_TOOLWINDOW),
        topmost: Boolean(style & WS_EX_TOPMOST),
        owner: num(api.GetWindow(hwnd, GW_OWNER)),
      });
      return 1; // go on to the next
    }, 0);
    return list;
  }

  // The window a program's console stands in, or 0. Windows tells a program
  // only about its own console, so for the moment it takes to ask, we join that
  // one. The widget has none to leave (a copy run from a terminal does, and goes
  // back to it). Meanwhile a Ctrl+C typed there is not for us, and what we had
  // for input and output is put back after.
  function consoleOf(pid) {
    const had = api.GetConsoleProcessList(Buffer.alloc(4), 1) > 0;
    const std = STD_HANDLES.map((h) => api.GetStdHandle(h));
    api.SetConsoleCtrlHandler(0, 1);
    try {
      if (had) api.FreeConsole();
      if (!api.AttachConsole(pid)) return 0;
      try {
        const hwnd = api.GetConsoleWindow();
        return num(hwnd) ? num(api.GetAncestor(hwnd, GA_ROOTOWNER)) : 0;
      } finally {
        api.FreeConsole();
      }
    } finally {
      if (had) api.AttachConsole(ATTACH_PARENT);
      STD_HANDLES.forEach((h, i) => api.SetStdHandle(h, std[i]));
      api.SetConsoleCtrlHandler(0, 0);
    }
  }

  // The processes that have a file open: [{ pid, name }], or none when there
  // is no telling. (A Codex session's process is found by the lock it holds:
  // lib/codex-sessions.js.) It takes a tenth of a second, so it is asked seldom.
  function holders(file) {
    let rm;
    try {
      rm = restartManager();
    } catch {
      return [];
    }
    const handle = Buffer.alloc(4);
    if (rm.start(handle, 0, Buffer.alloc(66))) return [];
    const session = handle.readUInt32LE(0);
    try {
      if (rm.register(session, 1, [String(file)], 0, null, 0, null)) return [];
      const needed = Buffer.alloc(4);
      const count = Buffer.alloc(4);
      const info = Buffer.alloc(HOLDER_SIZE * HOLDERS_MAX);
      count.writeUInt32LE(HOLDERS_MAX, 0);
      // (more than there is room for is an answer too: the first of them)
      const rc = rm.list(session, needed, count, info, Buffer.alloc(4));
      if (rc !== 0 && rc !== 234) return [];
      const list = [];
      for (let i = 0; i < Math.min(count.readUInt32LE(0), HOLDERS_MAX); i++) {
        const at = i * HOLDER_SIZE;
        const raw = info.toString('utf16le', at + 12, at + 12 + 512);
        const end = raw.indexOf('\0');
        list.push({ pid: info.readUInt32LE(at), name: (end < 0 ? raw : raw.slice(0, end)).toLowerCase() });
      }
      return list;
    } finally {
      rm.end(session);
    }
  }

  // Where a running program's file is, or null.
  function imageOf(pid) {
    const h = api.OpenProcess(QUERY_LIMITED, 0, pid);
    if (!num(h)) return null;
    try {
      const buf = Buffer.alloc(2 * 1024);
      const size = Buffer.alloc(4);
      size.writeUInt32LE(1024, 0);
      return api.QueryFullProcessImageNameW(h, 0, buf, size) ? text(buf, size.readUInt32LE(0)) : null;
    } finally {
      api.CloseHandle(h);
    }
  }

  const look = (who) => locate(who, processes(), windows(), process.pid, who.pid ? consoleOf(who.pid) : 0);
  const find = (who) => {
    const at = look(who);
    return at ? at.hwnd : null;
  };

  // Is the user at this window? It is the one in front, and not put away: a
  // window started minimised is the one "in front" until another is clicked,
  // with nobody looking at it.
  const atWindow = (hwnd) => Boolean(hwnd) && num(api.GetForegroundWindow()) === hwnd && !api.IsIconic(hwnd);

  // Ask Windows to put the session's window in front. Returns which it is, as
  // locate() does, or null where there is none. That it was found does not say
  // that it came: see reached().
  function bring(who) {
    const at = look(who);
    if (!at) return null;
    if (api.IsIconic(at.hwnd)) api.ShowWindow(at.hwnd, SW_RESTORE);
    if (!api.SetForegroundWindow(at.hwnd)) api.SwitchToThisWindow(at.hwnd, 1);
    return at;
  }

  // The window in front, as isFullscreen wants it, and the display it is on.
  function inFrontNow() {
    const hwnd = api.GetForegroundWindow();
    if (!num(hwnd)) return null;
    const buf = Buffer.alloc(512);
    const pid = Buffer.alloc(4);
    api.GetWindowThreadProcessId(hwnd, pid);
    const cls = text(buf, api.GetClassNameW(hwnd, buf, 256));
    const r = Buffer.alloc(16);
    if (!api.GetWindowRect(hwnd, r)) return null;
    const monitor = api.MonitorFromWindow(hwnd, MONITOR_NEAREST);
    const info = Buffer.alloc(40);
    info.writeUInt32LE(40, 0);
    if (!api.GetMonitorInfoW(monitor, info)) return null;
    const rect = (b, at) => ({ left: b.readInt32LE(at), top: b.readInt32LE(at + 4), right: b.readInt32LE(at + 8), bottom: b.readInt32LE(at + 12) });
    return { pid: pid.readUInt32LE(0), cls, visible: Boolean(api.IsWindowVisible(hwnd)), rect: rect(r, 0), display: rect(info, 4), monitor: num(monitor) };
  }

  // Is a full-screen window in front, on the display this window of ours
  // (its handle, as Electron gives it) is on?
  function fullscreenOver(handle) {
    const front = inFrontNow();
    if (!front || !isFullscreen(front, process.pid)) return false;
    if (!handle) return true;
    return num(api.MonitorFromWindow(ours(handle), MONITOR_NEAREST)) === front.monitor;
  }

  return {
    processes,
    windows,
    consoleOf,
    holders,
    imageOf,
    find,
    fullscreenOver,
    bring,
    // (the same, as a word: false where there was no window to bring forward,
    // else 'sure', or 'title' where it was found by nothing but that)
    focus(who) {
      const at = bring(who);
      return at ? (at.sure ? 'sure' : 'title') : false;
    },
    // Is this window the one in front, or a window of its own over it (a
    // question an editor is asking, say, which takes the front in its place)?
    reached(hwnd) {
      const front = api.GetForegroundWindow();
      return num(front) !== 0 && !api.IsIconic(hwnd) && (num(front) === hwnd || num(api.GetAncestor(front, GA_ROOTOWNER)) === hwnd);
    },
    // Is the user at the session's window, as far as can be told for sure?
    inFront(who) {
      const at = look(who);
      return Boolean(at && at.sure) && atWindow(at.hwnd);
    },
    atWindow,
    // the window in front, whosever it is, or 0
    front: () => num(api.GetForegroundWindow()),
    // Our window (its handle, as Electron gives it) is done with the keyboard:
    // it goes back to `had`, the window in front before, or the next there is. Not
    // if the user has gone elsewhere already: then it is not ours to give.
    // Says whether it was given.
    giveBack(handle, had) {
      const own = num(ours(handle));
      if (num(api.GetForegroundWindow()) !== own) return false;
      const to = nextInFront(had, windows(), process.pid, own, (hwnd) => Boolean(api.IsIconic(hwnd)) || cloaked(hwnd));
      return to ? Boolean(api.SetForegroundWindow(to)) : false;
    },
  };
}

// What to use where Windows cannot be asked: nothing is found.
const NONE = { available: false, processes: () => new Map(), windows: () => [], consoleOf: () => 0, holders: () => [], imageOf: () => null, find: () => null, bring: () => null, reached: () => false, focus: () => false, inFront: () => false, atWindow: () => false, front: () => 0, giveBack: () => false, fullscreenOver: () => false };

function open(platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || !/64$/.test(arch)) return NONE;
  try {
    return Object.assign({ available: true }, connect());
  } catch (err) {
    return Object.assign({}, NONE, { error: err.message });
  }
}

module.exports = { lineage, names, locate, choose, childrenOf, isFullscreen, mayHide, fitTo, cameForward, keyboardAfter, nextInFront, open };
