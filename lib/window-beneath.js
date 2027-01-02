// A plain window put exactly beneath the widget, which counts the clicks and
// the turns of the wheel that reach it, for the scripted run on a build
// machine. The widget's window is far larger than what is drawn in it, and the
// rest of it must let the mouse through to whatever the user has there. Only a
// real window beneath and a real mouse show whether it does. On Windows only.
const { BrowserWindow, screen } = require('electron');

const COLOUR = [68, 85, 102];
const PAGE = `<body style="margin:0;height:100vh;background:rgb(${COLOUR})"><script>
  const got = { clicks: 0, wheels: 0 };
  addEventListener('mousedown', () => got.clicks++);
  addEventListener('wheel', () => got.wheels++);
</script>`;

// (`bounds`: where it is to be, when that is more than the widget's own window:
// all of the screen the mouse is to be taken across)
async function openBeneath(win, bounds = win.getBounds()) {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const GetDC = user32.func('__stdcall', 'GetDC', 'intptr_t', ['intptr_t']);
  const ReleaseDC = user32.func('__stdcall', 'ReleaseDC', 'int', ['intptr_t', 'intptr_t']);
  const GetPixel = koffi.load('gdi32.dll').func('__stdcall', 'GetPixel', 'uint32', ['intptr_t', 'int', 'int']);
  const below = new BrowserWindow({ ...bounds, show: false, frame: false, skipTaskbar: true, title: 'beneath' });
  await below.loadURL(`data:text/html,${encodeURIComponent(PAGE)}`);
  below.showInactive();
  // Over the ordinary windows, with the widget above them all. Asking for the
  // top is not enough: Windows puts a window of a program that does not have
  // the keyboard no higher than the window that has it, and the widget gives
  // the keyboard back to whatever was behind it when its panel is shut from
  // the keyboard. A window that is made one of those always in front, and then
  // not, is left over all the ordinary ones, whoever has the keyboard.
  const raise = () => {
    below.setAlwaysOnTop(true);
    below.setAlwaysOnTop(false);
  };
  raise();
  return {
    colour: COLOUR,
    raise,
    // what has reached it since it was last asked
    took: () => below.webContents.executeJavaScript('(() => { const g = { ...got }; got.clicks = got.wheels = 0; return g; })()'),
    // the colour on the screen itself, [r, g, b], at a point in the widget's
    // window: a picture of the page does not say whether Windows shows it
    onScreen(at) {
      const b = win.getBounds();
      const p = screen.dipToScreenPoint({ x: Math.round(b.x + at.x), y: Math.round(b.y + at.y) });
      const dc = GetDC(0);
      const c = GetPixel(dc, p.x, p.y);
      ReleaseDC(0, dc);
      return [c & 255, (c >> 8) & 255, (c >> 16) & 255];
    },
    close: () => below.destroy(),
  };
}

module.exports = { openBeneath };
