const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const W = require('../lib/windows');
const { openConsole } = require('../lib/console-window');

const SELF = 900;
const procs = (list) => new Map(list.map(([pid, ppid, name]) => [pid, { ppid, name }]));
let next = 1;
const win = (pid, title, extra) => Object.assign({ hwnd: next++, pid, title, cls: 'Any', visible: true, tool: false, owner: 0 }, extra);

test('a folder is looked for as a whole word', () => {
  assert.ok(W.names('main.js - app - Visual Studio Code', 'app'));
  assert.ok(W.names('App', 'app'));
  assert.ok(!W.names('WhatsApp', 'app'));
  assert.ok(!W.names('api-server - Code', 'api'));
  assert.ok(W.names('C:\\dev\\api-server', 'api-server'));
  assert.ok(W.names('a (x+y) b', '(x+y)'));
  assert.ok(!W.names('anything', ''));
});

test('the lineage stops at programs that only start others, and at a loop', () => {
  const p = procs([[50, 40, 'claude.exe'], [40, 30, 'pwsh.exe'], [30, 20, 'windowsterminal.exe'], [20, 1, 'explorer.exe']]);
  assert.deepEqual(W.lineage(50, p), [50, 40, 30]);
  assert.deepEqual(W.lineage(7, procs([[7, 8, 'a.exe'], [8, 7, 'b.exe']])), [7, 8]);
  assert.deepEqual(W.lineage(123, p), []);
});

test("a session in Windows Terminal: the window that owns its console, of the terminal's several", () => {
  const p = procs([[50, 40, 'claude.exe'], [40, 30, 'pwsh.exe'], [30, 20, 'windowsterminal.exe'], [20, 1, 'explorer.exe']]);
  const front = win(30, 'another tab');
  const theirs = win(30, 'some title Claude set');
  const console = win(40, '', { cls: 'PseudoConsoleWindow', visible: false, owner: theirs.hwnd });
  assert.equal(W.choose({ pid: 50, folder: 'app' }, p, [front, theirs, console], SELF), theirs.hwnd);
  // the terminal did not start the shell (it was handed the console): same answer
  const handed = procs([[50, 40, 'claude.exe'], [40, 20, 'cmd.exe'], [20, 1, 'explorer.exe'], [30, 1, 'windowsterminal.exe']]);
  assert.equal(W.choose({ pid: 50, folder: 'app' }, handed, [front, theirs, console], SELF), theirs.hwnd);
});

test('a console handed to Windows Terminal: nothing leads there but the console itself', () => {
  // as seen on Windows Server 2025: the program's parent has gone, and the
  // terminal is a process that has nothing to do with it
  const p = procs([[50, 40, 'powershell.exe'], [60, 1, 'svchost.exe'], [61, 60, 'windowsterminal.exe']]);
  const wins = [win(61, 'another'), win(61, 'Administrator: something')];
  assert.equal(W.choose({ pid: 50, folder: 'app' }, p, wins, SELF), null);
  assert.equal(W.choose({ pid: 50, folder: 'app' }, p, wins, SELF, wins[1].hwnd), wins[1].hwnd);
  // a console with no window to be seen (the Claude app's, an editor's) leads nowhere
  const hidden = win(50, '', { visible: false });
  assert.equal(W.choose({ pid: 50, folder: 'app' }, p, [hidden], SELF, hidden.hwnd), null);
});

test('a session in a plain console: that console', () => {
  const p = procs([[50, 40, 'claude.exe'], [40, 20, 'cmd.exe'], [20, 1, 'explorer.exe']]);
  const own = win(40, 'cmd', { cls: 'ConsoleWindowClass' });
  assert.equal(W.choose({ pid: 50 }, p, [win(77, 'x'), own], SELF), own.hwnd);
});

test("a session in an editor's terminal: the editor's window for that folder, else the last used", () => {
  const p = procs([[50, 40, 'claude.exe'], [40, 31, 'pwsh.exe'], [31, 30, 'code.exe'], [30, 20, 'code.exe'], [20, 1, 'explorer.exe']]);
  const hidden = win(40, '', { cls: 'PseudoConsoleWindow', visible: false });
  const docs = win(30, 'readme - docs - Visual Studio Code');
  const app = win(30, 'main.js - app - Visual Studio Code');
  assert.equal(W.choose({ pid: 50, folder: 'app' }, p, [hidden, docs, app], SELF), app.hwnd);
  assert.equal(W.choose({ pid: 50, folder: 'other' }, p, [hidden, docs, app], SELF), docs.hwnd);
});

test('the folder in a title is the last resort, and never ours or one that is not really a window', () => {
  const p = procs([[50, 20, 'claude.exe'], [20, 1, 'explorer.exe']]);
  const wins = [win(SELF, 'app'), win(60, 'app', { visible: false }), win(61, 'app', { tool: true }), win(62, 'WhatsApp'), win(63, 'app - Notepad')];
  assert.equal(W.choose({ pid: 50, folder: 'app' }, p, wins, SELF), wins[4].hwnd);
  assert.equal(W.choose({ pid: null, folder: 'app' }, p, wins, SELF), wins[4].hwnd);
  assert.equal(W.choose({ pid: 50, folder: 'none' }, p, wins, SELF), null);
});

test("a window found by its title alone is said to be a guess, one found by the session's process is not", () => {
  const p = procs([[50, 40, 'claude.exe'], [40, 20, 'cmd.exe'], [20, 1, 'explorer.exe']]);
  const browser = win(70, 'client - Browser');
  assert.deepEqual(W.locate({ pid: null, folder: 'client' }, p, [browser], SELF), { hwnd: browser.hwnd, sure: false });
  assert.deepEqual(W.locate({ pid: 50, folder: 'client' }, p, [browser], SELF), { hwnd: browser.hwnd, sure: false });
  const own = win(40, 'cmd', { cls: 'ConsoleWindowClass' });
  assert.deepEqual(W.locate({ pid: 50, folder: 'client' }, p, [browser, own], SELF), { hwnd: own.hwnd, sure: true });
  const host = win(40, 'anything');
  assert.deepEqual(W.locate({ pid: 50, folder: 'client' }, p, [browser, host], SELF), { hwnd: host.hwnd, sure: true });
  assert.deepEqual(W.locate({ pid: 50, folder: 'client' }, p, [browser], SELF, browser.hwnd), { hwnd: browser.hwnd, sure: true });
  assert.equal(W.locate({ pid: 50, folder: 'none' }, p, [browser], SELF), null);
});

test('elsewhere than on Windows it finds nothing, and says so', () => {
  const none = W.open('linux', 'x64');
  assert.equal(none.available, false);
  assert.equal(none.focus({ pid: process.pid }), false);
});

test('on Windows, a real console window is found from the process in it', { skip: process.platform !== 'win32' }, async () => {
  const desk = W.open();
  assert.equal(desk.error, undefined);
  assert.ok(desk.available);
  const all = desk.processes();
  assert.ok(all.has(process.pid), 'this process is in the list');
  assert.match(all.get(process.pid).name, /^node/);
  const title = `telltale-test-${process.pid}`;
  // a temporary folder of its own, to see that nothing is left behind in it
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-windows-'));
  const had = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  Object.assign(process.env, { TEMP: temp, TMP: temp });
  let console;
  try {
    console = await openConsole(title);
    assert.deepEqual(fs.readdirSync(temp).filter((name) => name.startsWith('telltale-console-')), []);
  } finally {
    Object.assign(process.env, had);
    try {
      fs.rmSync(temp, { recursive: true, force: true });
    } catch {} // (the console may have something of its own open in it)
  }
  try {
    const list = desk.processes();
    assert.ok(list.has(console.pid), 'the program in it is in the list');
    // its window may be a moment behind it
    let found = null;
    for (let i = 0; i < 30 && !found; i++) {
      const hwnd = desk.find({ pid: console.pid, folder: 'no-such-folder' });
      found = hwnd && desk.windows().find((w) => w.hwnd === hwnd);
      if (!found) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const near = () => {
      const line = W.lineage(console.pid, list);
      return JSON.stringify({ line: line.map((p) => list.get(p).name), console: desk.consoleOf(console.pid), windows: desk.windows().filter((w) => line.includes(w.pid) || w.title.includes(title)) });
    };
    assert.ok(found, `its window is found: ${near()}`);
    assert.ok(found.title.includes(title), `${found.title}: ${near()}`);
    assert.equal(desk.focus({ pid: console.pid }), 'sure');
  } finally {
    console.close();
  }
});

test('a full-screen window covers its display exactly; the desktop, our own and an overhanging one are not', () => {
  const display = { left: 0, top: 0, right: 1920, bottom: 1200 };
  const front = (extra) => Object.assign({ pid: 500, cls: 'Chrome_WidgetWin_1', visible: true, rect: { ...display }, display }, extra);
  assert.equal(W.isFullscreen(front(), 9), true);
  // on a second display, to the left of the first
  const left = { left: -1920, top: 0, right: 0, bottom: 1080 };
  assert.equal(W.isFullscreen(front({ rect: { ...left }, display: left }), 9), true);
  // as large as it can be, the taskbar hidden: it overhangs by its border
  assert.equal(W.isFullscreen(front({ rect: { left: -8, top: -8, right: 1928, bottom: 1208 } }), 9), false);
  // an ordinary window, and one that leaves the taskbar showing
  assert.equal(W.isFullscreen(front({ rect: { left: 100, top: 100, right: 900, bottom: 700 } }), 9), false);
  assert.equal(W.isFullscreen(front({ rect: { left: 0, top: 0, right: 1920, bottom: 1152 } }), 9), false);
  assert.equal(W.isFullscreen(front({ cls: 'Progman' }), 9), false);
  assert.equal(W.isFullscreen(front({ cls: 'WorkerW' }), 9), false);
  assert.equal(W.isFullscreen(front({ pid: 9 }), 9), false);
  assert.equal(W.isFullscreen(front({ visible: false }), 9), false);
  assert.equal(W.isFullscreen(null, 9), false);
  assert.equal(W.isFullscreen(front({ rect: { left: 0, top: 0, right: 0, bottom: 0 }, display: { left: 0, top: 0, right: 0, bottom: 0 } }), 9), false);
});

test('a panel opened only by the pointer resting on it does not keep the widget over a full-screen app', () => {
  assert.equal(W.mayHide({ needed: false, menu: false, pinned: false }), true);
  // what does: an agent waiting on the user, a menu up, a panel they opened themselves
  assert.equal(W.mayHide({ needed: true, menu: false, pinned: false }), false);
  assert.equal(W.mayHide({ needed: false, menu: true, pinned: false }), false);
  assert.equal(W.mayHide({ needed: false, menu: false, pinned: true }), false);
});
