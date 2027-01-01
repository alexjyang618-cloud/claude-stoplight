// Takes the lamp's opening as a sheet of frames: a row for each number of
// sessions, and along it the lamp as it is so long after the panel began to
// open, with made-up sessions and no main process behind the page (as
// picture.js, which see). It is for looking at what cannot be watched: how the
// one light divides into the lights of the sessions (renderer/app.js:
// drawSplit).
//
//   npx electron scripts/picture/strip.js --out <file.png>
//     [--counts 2,3,5,8,12,18] [--times rest,0,50,100,150,200,250,300,380]
//     [--mix mixed|urgent|working|ready]   (which sessions: fixtures.js, crowd)
//     [--theme dark|light] [--corner br|bl|tr|tl] [--scale 3]
//     [--breath 0.5]   (how far through its breath a working light is held: 0 to 1)
//     [--root <checkout>]
//
// "rest" among the times is the lamp before it opens. The page is drawn out
// of sight, at one pixel of the picture to one of the page's, so --scale is
// how many pixels of the picture a design unit is: 1.5 is the widget at its
// own size on a display at 150%. The sheet has no writing on it: its rows are
// the counts and its columns the times, in the order they were given, which
// is printed when it is done.
const { app, BrowserWindow, nativeImage, nativeTheme } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { args, wait, freeze } = require('./tools.js');
const fixtures = require('./fixtures.js');

const a = args();
const root = path.resolve(String(a.root || path.join(__dirname, '..', '..')));
const out = path.resolve(String(a.out || 'strip.png'));
const theme = a.theme === 'light' ? 'light' : 'dark';
const corner = /^[bt][rl]$/.test(String(a.corner)) ? a.corner : 'br';
const scale = Number(a.scale) > 0 ? Number(a.scale) : 3;
const counts = String(a.counts || '2,3,5,8,12,18').split(',').map(Number).filter((n) => n >= 0);
const times = String(a.times || 'rest,0,50,100,150,200,250,300,380').split(',').map((t) => (t === 'rest' ? t : Number(t)));
const breath = a.breath === undefined ? null : Math.max(0, Math.min(1, Number(a.breath) || 0));
const AROUND = 8; // how much is shown round the opened lamp, in design units

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-picture-')));
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
nativeTheme.themeSource = theme;
process.on('unhandledRejection', (err) => {
  console.error(err);
  app.exit(1);
});

app.whenReady().then(async () => {
  const G = require(path.join(root, 'renderer', 'geometry.js'));
  // Every frame is the same square round the opened lamp. The window is no
  // larger than that (one as large as the page at this scale would not fit a
  // screen, and a window is never larger than the screen): the page is moved
  // in it, so that the square is what shows.
  const side = Math.round((2 * G.LAMP_R + 2 * AROUND) * scale);
  const inset = (G.OPEN_INSET + G.MARGIN - G.LAMP_R - AROUND) * scale;
  const x = Math.round(corner[1] === 'r' ? G.WINDOW_W * scale - inset - side : inset);
  const y = Math.round(corner[0] === 'b' ? G.WINDOW_H * scale - inset - side : inset);
  const room = Math.max(side, 240);
  const win = new BrowserWindow({
    width: room,
    height: room,
    useContentSize: true,
    frame: false,
    show: false,
    backgroundColor: theme === 'dark' ? '#0e0e0e' : '#f6f6f4',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: false, sandbox: false, offscreen: true },
  });
  const logs = [];
  win.webContents.on('console-message', (e) => {
    const message = String((e && e.message) || '');
    if (message && !message.startsWith('Electron Security Warning')) logs.push(message);
  });
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  const run = (js) => win.webContents.executeJavaScript(js, true);
  await run(`__cb.config({ scale: ${scale}, corner: ${JSON.stringify(corner)}, dimIdle: false, clickThroughIdle: false, home: 'C:\\\\Users\\\\sam' }); pointAt = () => {}; document.body.style.cssText = 'overflow: visible; transform: translate(${-x}px, ${-y}px)'; document.fonts.ready.then(() => undefined)`);
  // holds a working light at one moment of its breath, when that is asked for
  const held = breath === null ? '' : `for (const a of document.getAnimations()) if (a.animationName === 'breathe') { a.pause(); a.currentTime = ${breath} * 2400; }`;
  const rows = [];
  for (const count of counts) {
    const f = count ? fixtures.crowd(Date.now(), { count, mix: a.mix }) : fixtures.empty(Date.now());
    const frames = [];
    for (const at of times) {
      await run(`setExpanded(false); __cb.state(${JSON.stringify(f.state)}); __cb.usage(${JSON.stringify(f.usage)}); undefined`);
      await wait(120);
      if (at === 'rest') await run(`${held}; undefined`);
      else await run(`setExpanded(true, true); ${freeze(at)}; ${held}; if (split) drawSplit(${at}); undefined`);
      await wait(120);
      const image = await win.webContents.capturePage();
      const k = image.getSize().width / room; // (pixels of the picture to one of the page's)
      frames.push(image.crop({ x: 0, y: 0, width: Math.round(side * k), height: Math.round(side * k) }));
    }
    rows.push(frames);
  }

  // the sheet: the frames side by side with a pixel between them, a row for each count
  const cell = rows[0][0].getSize().width;
  const wide = times.length * (cell + 1) - 1;
  const high = rows.length * (cell + 1) - 1;
  const sheet = Buffer.alloc(wide * high * 4, 0x80);
  rows.forEach((frames, row) => {
    frames.forEach((frame, col) => {
      const bitmap = frame.toBitmap();
      for (let line = 0; line < cell; line++) bitmap.copy(sheet, ((row * (cell + 1) + line) * wide + col * (cell + 1)) * 4, line * cell * 4, (line + 1) * cell * 4);
    });
  });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, nativeImage.createFromBitmap(sheet, { width: wide, height: high }).toPNG());
  console.log(JSON.stringify({ out, size: [wide, high], rows: counts, columns: times, logs }));
  app.exit(0);
});
