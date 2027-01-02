// Whose window is in front, as far as it can be tried without one:
// test/windows.test.js opens a real console, and is run where nobody is typing.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/windows');

test('a window asked forward has come once it is in front, which may take Windows a moment', async () => {
  let looks = 0;
  const after = (n) => () => ++looks >= n;
  assert.equal(await W.cameForward(after(1), { tries: 5, every: 1 }), true);
  assert.equal(looks, 1);
  looks = 0;
  assert.equal(await W.cameForward(after(4), { tries: 5, every: 1 }), true);
  assert.equal(looks, 4);
});

test('one Windows would not bring forward is not said to have come', async () => {
  let looks = 0;
  assert.equal(await W.cameForward(() => void looks++, { tries: 5, every: 1 }), false);
  assert.equal(looks, 5);
  // nor is one that cannot be asked about
  assert.equal(
    await W.cameForward(() => {
      throw new Error('no such window');
    }, { tries: 2, every: 1 }),
    false
  );
});

test('elsewhere than on Windows no window is brought forward', () => {
  const none = W.open('linux', 'x64');
  assert.equal(none.bring({ pid: process.pid }), null);
  assert.equal(none.reached(1), false);
});

let next = 1;
const win = (pid, title, extra) => Object.assign({ hwnd: next++, pid, title, cls: 'Any', visible: true, tool: false, topmost: false, owner: 0 }, extra);
const SELF = 900;

test('a panel shut from the keyboard gives it back to the window it was opened over', () => {
  const panel = win(SELF, 'Telltale', { topmost: true });
  const mail = win(20, 'Mail');
  const editor = win(30, 'main.js - app');
  const wins = [panel, mail, editor];
  const none = () => false;
  assert.equal(W.nextInFront(editor.hwnd, wins, SELF, panel.hwnd, none), editor.hwnd);
  // the desktop is a place to have been too, and so is the widget's own settings window
  const desktop = win(4, 'Program Manager', { cls: 'Progman' });
  assert.equal(W.nextInFront(desktop.hwnd, [...wins, desktop], SELF, panel.hwnd, none), desktop.hwnd);
  const settings = win(SELF, 'Telltale Settings', { tool: true, topmost: true });
  assert.equal(W.nextInFront(settings.hwnd, [panel, settings, editor], SELF, panel.hwnd, none), settings.hwnd);
});

test('opened from the tray icon, closed since, or put away: it goes to the first window behind', () => {
  const panel = win(SELF, 'Telltale', { topmost: true });
  const taskbar = win(4, '', { cls: 'Shell_TrayWnd', topmost: true });
  const input = win(5, 'Windows Input Experience'); // there, and not to be seen
  const monitor = win(6, 'Task Manager', { topmost: true }); // always in front, whoever is being worked in
  const small = win(7, 'put away');
  const palette = win(30, 'palette', { tool: true });
  const editor = win(30, 'main.js - app');
  const other = win(31, 'other');
  const wins = [panel, taskbar, monitor, input, small, palette, editor, other];
  const away = (hwnd) => hwnd === input.hwnd || hwnd === small.hwnd;
  for (const had of [taskbar.hwnd, 0, 12345, small.hwnd, panel.hwnd]) assert.equal(W.nextInFront(had, wins, SELF, panel.hwnd, away), editor.hwnd, String(had));
  assert.equal(W.nextInFront(0, [panel, taskbar], SELF, panel.hwnd, away), 0);
});

test('opened from an icon among the hidden ones, the flyout they are in is not gone back to, still up or not', () => {
  const panel = win(SELF, 'Telltale', { topmost: true });
  const editor = win(30, 'main.js - app');
  for (const cls of ['TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow']) {
    const flyout = win(4, 'System tray overflow window.', { cls, topmost: true, tool: true });
    assert.equal(W.nextInFront(flyout.hwnd, [panel, flyout, editor], SELF, panel.hwnd, () => false), editor.hwnd, cls);
  }
});

test('the keyboard is given back by a panel that is shut from it, and not by one the pointer has left', () => {
  const shut = { open: false, pinned: false };
  const pinned = { open: true, pinned: true };
  const hovered = { open: true, pinned: false };
  // held open for the keyboard, and shut: Esc, or the shortcut again
  assert.equal(W.keyboardAfter(pinned, shut, false), 'give');
  // opened by the pointer, and clicked: shut with Esc, or by the pointer leaving
  assert.equal(W.keyboardAfter(hovered, shut, true), 'give');
  assert.equal(W.keyboardAfter(hovered, shut, false), null);
  // the keyboard has gone to another window, and the pointer keeps the panel
  // open: what it was opened over is no longer where the user was last
  assert.equal(W.keyboardAfter(pinned, hovered, false), 'forget');
  // nothing has come of it yet, or nothing was open
  assert.equal(W.keyboardAfter(pinned, pinned, true), null);
  assert.equal(W.keyboardAfter(hovered, pinned, false), null);
  assert.equal(W.keyboardAfter(shut, pinned, false), null);
  assert.equal(W.keyboardAfter(shut, shut, true), null);
});

test('the settings window is as tall as its page, or as its display allows, and then wholly on it', () => {
  const tall = { x: 0, y: 0, width: 2560, height: 1400 };
  const short = { x: 2560, y: 100, width: 1366, height: 560 };
  const at = (y, height) => ({ x: 2700, y, width: 656, height });
  // (the title bar is the 32 over what is asked for)
  assert.deepEqual(W.fitTo(tall, at(300, 732), 700, 700), { height: 700, y: 300 });
  // dragged to a display too short for it: capped, and brought up if it still hangs over
  assert.deepEqual(W.fitTo(short, at(120, 732), 700, 700), { height: 500, y: 120 });
  assert.deepEqual(W.fitTo(short, at(300, 732), 700, 700), { height: 500, y: 128 });
  // and back: as tall as it was
  assert.deepEqual(W.fitTo(tall, at(1000, 532), 500, 700), { height: 700, y: 668 });
  // one the user has put half off the screen stays there while its height does
  assert.deepEqual(W.fitTo(tall, at(1200, 732), 700, 700), { height: 700, y: 1200 });
  // never above the top, on a display shorter than anything
  assert.deepEqual(W.fitTo({ x: 0, y: 0, width: 800, height: 210 }, at(50, 732), 700, 700), { height: 200, y: 0 });
});
