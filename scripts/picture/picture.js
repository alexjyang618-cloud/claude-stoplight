// Takes a picture of the widget's page with made-up data, with no main process
// behind it: no port, no hooks, nothing of the user's read or written. It is
// for looking at a change to the page in every state without staging each one
// in the real app (which lib/smoke.js does, and is the check that counts).
//
//   npx electron scripts/picture/picture.js --out <file.png> [--fixture calm]
//     [--view open|rest] [--hot '{"usage":"claude"}' | '{"id":"s-Home"}' | '{"foot":true}']
//     [--theme dark|light] [--corner br|bl|tr|tl] [--scale 1] [--eval "<js run in the page>"]
//     [--at <ms>]   (what the eval set moving, stopped this long after it began)
//     [--media <feature>=<value>]   (forced-colors=active, prefers-reduced-motion=reduce)
//     [--describe]   (also prints the eval's result, and a short account of the page)
//     [--root <checkout>]   (another checkout's renderer/, a worktree's say)
//
// The fixtures are in fixtures.js beside this file: calm, busy, working, done,
// stale, spent, waiting, empty, solo, cloud; their sessions are named s-<label>
// (a cloud one cloud:<agent>:<label>). --hot is what the
// pointer is on, which brings out its plate. --eval runs once the fixture is in
// and the panel is open: the page's callbacks are in __cb (__cb.usage({...}),
// __cb.state({...})), and pointAt is switched off, so setHot does its work.
// --at is for a picture of something part way: every transition and animation
// the eval has started (setExpanded(true), say, from --view rest) is stopped
// at that many ms from its beginning. The
// picture is the whole window, on a backdrop the colour of a dark or light
// desktop, at the display's own scale.
const { app, BrowserWindow, nativeTheme } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

function args() {
  const out = {};
  const list = process.argv.slice(2);
  for (let i = 0; i < list.length; i++) {
    if (!list[i].startsWith('--')) continue;
    const name = list[i].slice(2);
    const next = list[i + 1];
    if (next === undefined || next.startsWith('--')) out[name] = true;
    else {
      out[name] = next;
      i++;
    }
  }
  return out;
}

const a = args();
const root = path.resolve(String(a.root || path.join(__dirname, '..', '..')));
const out = path.resolve(String(a.out || 'picture.png'));
const theme = a.theme === 'light' ? 'light' : 'dark';
const corner = /^[bt][rl]$/.test(String(a.corner)) ? a.corner : 'br';
const scale = Number(a.scale) > 0 ? Number(a.scale) : 1;
const view = a.view === 'rest' ? 'rest' : 'open';
const fixtures = require('./fixtures.js');
const name = Object.hasOwn(fixtures, String(a.fixture)) ? a.fixture : 'calm';

// (a profile of its own each time, so two of these never share one)
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-picture-')));
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
nativeTheme.themeSource = theme;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  const G = require(path.join(root, 'renderer', 'geometry.js'));
  const win = new BrowserWindow({
    width: Math.round(G.WINDOW_W * scale),
    height: Math.round(G.WINDOW_H * scale),
    useContentSize: true,
    frame: false,
    show: false,
    backgroundColor: theme === 'dark' ? '#0e0e0e' : '#f6f6f4',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: false, sandbox: false },
  });
  const logs = [];
  win.webContents.on('console-message', (e) => {
    const message = String((e && e.message) || '');
    if (message && !message.startsWith('Electron Security Warning')) logs.push(message);
  });
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  if (a.media) {
    const [feature, value] = String(a.media).split('=');
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: feature, value }] });
  }
  const run = (js) => win.webContents.executeJavaScript(js, true);
  const f = fixtures[name](Date.now());
  await run(`(() => {
    const f = ${JSON.stringify(f)};
    __cb.config({ scale: ${scale}, corner: ${JSON.stringify(corner)}, dimIdle: false, clickThroughIdle: false, home: 'C:\\\\Users\\\\sam' });
    __cb.state(f.state);
    __cb.usage(f.usage);
    __cb.activity(f.activity);
  })()`);
  await run('document.fonts.ready.then(() => undefined)');
  if (view === 'open') {
    await run(`pointAt = () => {}; setExpanded(true, true); undefined`);
    await wait(600);
    if (a.hot) {
      await run(`setHot(${String(a.hot)}); undefined`);
      await wait(500);
    }
  } else await wait(400);
  let said;
  if (a.eval) {
    // (asking for what is moving has the page start it: so it is all there to be stopped)
    const stop = a.at === undefined ? '' : `; for (const moving of document.getAnimations()) { moving.pause(); moving.currentTime = ${Number(a.at) || 0}; }`;
    said = await run(`(async () => { ${String(a.eval)}${stop} })()`);
    await wait(500);
  }
  win.showInactive();
  await wait(250);
  const image = await win.webContents.capturePage();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, image.toPNG());
  if (a.describe) {
    const page = await run(`(() => {
      const box = (el) => { if (!el || !el.getClientRects().length) return null; const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
      const $ = (id) => document.getElementById(id);
      return { root: document.getElementById('root').className, panel: box($('panel')), plate: box($('plate')), usage: box($('usage')), foot: box($('foot')), lamp: box($('lamp')), rest: box($('rest')), inner: [innerWidth, innerHeight], text: $('panel').innerText.replace(/\\s+/g, ' ').slice(0, 1200), plateText: $('plate').hidden ? null : $('plate').innerText.replace(/\\s+/g, ' ').slice(0, 1500), live: window.__live };
    })()`);
    console.log(JSON.stringify({ said, page, logs, size: image.getSize() }, null, 1));
  } else if (logs.length) console.log(JSON.stringify({ logs }));
  app.exit(0);
}).catch((err) => {
  // (a page that is broken must not leave this waiting for ever)
  console.error((err && err.stack) || err);
  app.exit(1);
});
