// The computer's own mouse, moved, pressed and dragged as a hand would, and a
// key with Ctrl held, for the scripted run on a computer nobody is at. Clicks
// handed straight to the page say nothing of whether a real one would reach
// it: Windows may pass it to the window beneath, or take it for the start of a
// drag. On Windows only.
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
  // to a point in the window, given as the page gives it: at once, and with a
  // moment for the widget to find it there
  const put = (at, b = win.getBounds()) => {
    const p = screen.dipToScreenPoint({ x: Math.round(b.x + at.x), y: Math.round(b.y + at.y) });
    SetCursorPos(p.x, p.y);
  };
  const move = async (at) => {
    put(at);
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
  // Pressed where it is, taken to a point in the window (as the window was
  // when it was pressed: it may go along) with the button held, and let go:
  // how a window is dragged. As a hand does it: Windows starts to move a
  // window only for a button that is still down when it looks, and only if
  // the first move after the press is still on what was pressed, so it begins
  // with a small one (which the window does not follow: it ends that much
  // short of where the mouse does). Whatever happens on the way, the button
  // is let go.
  const drag = async (from, to, steps = 8) => {
    const b = win.getBounds();
    const far = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    mouseEvent(DOWN.left, 0, 0, 0, 0);
    try {
      await wait(120);
      put({ x: from.x + (2 * (to.x - from.x)) / far, y: from.y + (2 * (to.y - from.y)) / far }, b);
      await wait(60);
      for (let i = 1; i <= steps; i++) {
        put({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, b);
        await wait(40);
      }
      await wait(150);
    } finally {
      mouseEvent(UP.left, 0, 0, 0, 0);
    }
    await wait(450);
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
  return { put, move, press, drag, scroll, ctrl };
}

module.exports = { realMouse };
