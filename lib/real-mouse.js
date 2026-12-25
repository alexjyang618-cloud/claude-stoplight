// The computer's own mouse, moved and pressed as a hand would, and a key with
// Ctrl held, for the scripted run on a build machine. Clicks handed straight to the page say nothing of
// whether a real one would reach it: Windows may pass it to the window beneath,
// or take it for the start of a drag. On Windows only.
const { screen } = require('electron');

const DOWN = { left: 0x2, right: 0x8 };
const UP = { left: 0x4, right: 0x10 };
const WHEEL = 0x800;
const NOTCH = 120; // one step of the wheel
const CTRL = 0x11;
const KEY_UP = 0x2;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function realMouse(win) {
  const user32 = require('koffi').load('user32.dll');
  const SetCursorPos = user32.func('__stdcall', 'SetCursorPos', 'int32_t', ['int', 'int']);
  const mouseEvent = user32.func('__stdcall', 'mouse_event', 'void', ['uint32', 'uint32', 'uint32', 'uint32', 'uintptr_t']);
  const keyEvent = user32.func('__stdcall', 'keybd_event', 'void', ['uint8', 'uint8', 'uint32', 'uintptr_t']);
  // to a point in the window, given as the page gives it
  const move = async (at) => {
    const b = win.getBounds();
    const p = screen.dipToScreenPoint({ x: Math.round(b.x + at.x), y: Math.round(b.y + at.y) });
    SetCursorPos(p.x, p.y);
    await wait(250);
  };
  const press = async (button = 'left') => {
    mouseEvent(DOWN[button], 0, 0, 0, 0);
    await wait(60);
    mouseEvent(UP[button], 0, 0, 0, 0);
    await wait(450);
  };
  const scroll = async () => {
    mouseEvent(WHEEL, 0, 0, NOTCH, 0);
    await wait(300);
  };
  // Ctrl and a key (a virtual key code), to whichever window has the keyboard
  const ctrl = async (key) => {
    keyEvent(CTRL, 0, 0, 0);
    keyEvent(key, 0, 0, 0);
    await wait(60);
    keyEvent(key, 0, KEY_UP, 0);
    keyEvent(CTRL, 0, KEY_UP, 0);
    await wait(450);
  };
  return { move, press, scroll, ctrl };
}

module.exports = { realMouse };
