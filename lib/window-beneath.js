// A plain window put exactly beneath the widget, which counts the clicks and
// the turns of the wheel that reach it, for the scripted run on a build
// machine. The widget's window is far larger than what is drawn in it, and the
// rest of it must let the mouse through to whatever the user has there. Only a
// real window beneath and a real mouse show whether it does. On Windows only.
const { BrowserWindow } = require('electron');

const GWL_EXSTYLE = -20;
const WS_EX_LAYERED = 0x80000;
const PAGE = `<body style="margin:0;height:100vh;background:#456"><script>
  const got = { clicks: 0, wheels: 0 };
  addEventListener('mousedown', () => got.clicks++);
  addEventListener('wheel', () => got.wheels++);
</script>`;

async function openBeneath(win) {
  const user32 = require('koffi').load('user32.dll');
  const GetWindowLongW = user32.func('__stdcall', 'GetWindowLongW', 'int32', ['intptr_t', 'int']);
  const below = new BrowserWindow({ ...win.getBounds(), show: false, frame: false, skipTaskbar: true, title: 'beneath' });
  await below.loadURL(`data:text/html,${encodeURIComponent(PAGE)}`);
  below.showInactive();
  below.moveTop(); // (of the ordinary windows: the widget is above them all)
  return {
    // what has reached it since it was last asked, and whether Windows has the
    // widget down as a window whose transparent parts let the mouse through
    async took() {
      const got = await below.webContents.executeJavaScript('(() => { const g = { ...got }; got.clicks = got.wheels = 0; return g; })()');
      const style = GetWindowLongW(win.getNativeWindowHandle().readInt32LE(0), GWL_EXSTYLE);
      return Object.assign(got, { layered: Boolean(style & WS_EX_LAYERED) });
    },
    close: () => below.destroy(),
  };
}

module.exports = { openBeneath };
