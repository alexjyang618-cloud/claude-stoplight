// The computer's own mouse, moved and pressed as a hand would, for the scripted
// run on a build machine. Clicks handed straight to the page say nothing of
// whether a real one would reach it: Windows may pass it to the window beneath,
// or take it for the start of a drag. On Windows only.
const { screen } = require('electron');

const DOWN = { left: 0x2, right: 0x8 };
const UP = { left: 0x4, right: 0x10 };
const WHEEL = 0x800;
const NOTCH = 120; // one step of the wheel
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function realMouse(win) {
  const user32 = require('koffi').load('user32.dll');
  const SetCursorPos = user32.func('__stdcall', 'SetCursorPos', 'int32_t', ['int', 'int']);
  const mouseEvent = user32.func('__stdcall', 'mouse_event', 'void', ['uint32', 'uint32', 'uint32', 'uint32', 'uintptr_t']);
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
  return { move, press, scroll };
}

module.exports = { realMouse };
