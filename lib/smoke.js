// A scripted run of the real app, for checking a build with nobody at it:
// start it with TELLTALE_SMOKE=<folder> and it plays a short session at itself
// over its own hook port, moves a pointer of its own over the widget, saves a
// picture and the page's own account of each step into that folder, writes
// report.json, and exits 0 if every check held (1 if not). main.js hands over
// the few things it needs.
//
// The widget's files, Claude Code's and Codex's are all stand-ins kept in that
// folder (main.js), so the run touches neither the user's widget nor their
// agents' settings.
//
// On a build machine, which says CI=true, it also takes the computer's own
// mouse, to click and to drag as only Windows can show; TELLTALE_SMOKE_MOUSE=1
// has it do so anywhere else, which is for a computer nobody is at, and
// TELLTALE_SMOKE_MOUSE=0 leaves the mouse alone even on a build machine.
const fs = require('fs');
const http = require('http');
const os = require('os');
const { lineage } = require('./windows');
const { openConsole } = require('./console-window');
const { realMouse } = require('./real-mouse');
const { openBeneath } = require('./window-beneath');
const path = require('path');
const G = require('../renderer/geometry.js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// May the run take the computer's own mouse? Only at a plain yes: what
// TELLTALE_SMOKE_MOUSE says when it says anything, and what CI says otherwise.
const mayUseMouse = (env) => /^(1|true)$/i.test(String(env.TELLTALE_SMOKE_MOUSE || env.CI || '').trim());

const PREVIEW = '4-agents'; // the step also saved small, as preview.jpg

// the colours the page is drawn in (renderer/tokens.css), light and dark
const COLOURS = {
  light: { shell: [232, 232, 229], hot: [218, 218, 214], track: [198, 198, 193], ink: [26, 26, 25], ink2: [92, 92, 88], green: [42, 146, 71], amber: [221, 146, 0], red: [210, 48, 31], amberFill: [184, 116, 0] },
  dark: { shell: [31, 31, 30], hot: [45, 45, 43], track: [71, 71, 68], ink: [236, 236, 234], ink2: [164, 164, 160], green: [63, 180, 99], amber: [240, 168, 28], red: [238, 76, 57], amberFill: [240, 168, 28] },
};
// what a limit's bar and the lamp's dial are drawn in, by where the limit is heading
const TONES = { '': 'ink2', amber: 'amberFill', red: 'red' };
const ARCS = { '': 'ink', amber: 'amberFill', red: 'red' };

// The measurements the checks hold the page to, as the design gives them (in
// design units, as renderer/geometry.js has them): a limit's bar, the plate,
// and the lamp's dial, which is three quarters of a circle from half past
// seven, drawn from three o'clock the way the hands go.
const BAR = 120;
const PLATE = 300;
const GAP = 6;
const CELL = 28;
const DIAL = { from: 135, sweep: 270, rest: 13.25, open: 18.75 };
// The timer beside the resting lamp: its ring, how far its middle is from the
// lamp's, the housing with it in, and how many degrees it moves on at a time.
const TIMER = { r: 7, out: 28, housing: 64, step: 3 };
const HOUR = 60 * 60 * 1000;
const FIVE_HOURS = 5 * HOUR;
const WEEK = 7 * 24 * HOUR;

// what the page is showing, in its own words
const DESCRIBE = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  const seen = (el) => Boolean(el && el.getClientRects().length);
  const shows = (el) => seen(el) && getComputedStyle(el).visibility === 'visible';
  const plain = (s) => s.replace(/[\\u2060\\u200b]/g, '').replace(/\\s+/g, ' ').trim();
  const text = (el) => (seen(el) ? plain(el.innerText) : null);
  const but = (el, own) => el.className.split(' ').filter((c) => c && c !== own).join(' ');
  const $ = (id) => document.getElementById(id);
  const root = $('root');
  const on = document.activeElement;
  return {
    classes: root.className.split(' ').sort(),
    theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    open: getComputedStyle($('panel')).opacity === '1',
    inert: $('panel').inert,
    word: text($('word')),
    // the housing the lamp has at rest: where it is, whether it is still there to be dragged by, and how wide a housing the panel opens out of
    rest: { ...box($('rest')), there: getComputedStyle($('rest')).visibility === 'visible', from: parseFloat(root.style.getPropertyValue('--rest-w')) },
    // the timer in the housing, if there is one: its ring (the middle of its line), how long that is and where its hand points (in degrees),
    // whether it is drawn, and the edge it is cut off at, which is the lamp's (in the units the lamp is drawn in, from where the lamp rests)
    timer: $('timer').hasAttribute('hidden') ? null : {
      ring: box($('timer-track')),
      arc: parseFloat($('timer-arc').getAttribute('stroke-dasharray')),
      hand: parseFloat((/rotate\\(([\\d.]+)/.exec($('timer-hand').getAttribute('transform') || '') || [])[1]),
      shown: getComputedStyle($('timer')).visibility === 'visible',
      cut: ['cx', 'cy', 'r'].map((side) => parseFloat(getComputedStyle($('timer-lamp'))[side])),
    },
    said: $('lamp').getAttribute('aria-label'),
    // each session: its row as it reads, and the pieces of it
    rows: [...document.querySelectorAll('.row')].map((el) => {
      const q = (sel) => el.querySelector(sel);
      const act = (sel) => (seen(q(sel)) ? box(q(sel)) : null);
      return {
        text: text(el),
        id: el.dataset.id,
        name: q('.name').textContent,
        // (in words, for a screen reader: all of it, whatever the end of the row reads)
        label: el.getAttribute('aria-label'),
        doing: plain(q('.doing').textContent),
        about: box(q('.mid')),
        count: q('.count').textContent,
        // (a count that has given way is on a second line, out of sight)
        counted: seen(q('.count')) && q('.count').getBoundingClientRect().top < q('.mid').getBoundingClientRect().bottom - 1,
        time: q('.time').textContent,
        // what the end of the row reads: how the session stands, or the word that hides it
        end: shows(q('.drop')) ? q('.drop').textContent : shows(q('.time')) ? q('.time').textContent : '',
        endBox: box(q('.end')),
        drop: box(q('.drop')),
        ask: text(q('.ask')),
        is: (/\\bis-(\\w+)/.exec(el.className) || [])[1] || '',
        hot: el.classList.contains('hot'),
        gone: el.classList.contains('gone'),
        unread: el.classList.contains('unread'),
        wide: el.classList.contains('asks'),
        square: q('.dot').classList.contains('sq'),
        heavy: Number(getComputedStyle(q('.name')).fontWeight) >= 600,
        keys: el.getAttribute('aria-description'),
        dot: box(q('.dot')),
        yes: act('.act.yes'),
        no: act('.act.no'),
        ever: act('.act.ever'),
        box: box(el),
      };
    }),
    list: seen($('list')) ? { ...box($('list')), tall: $('list').scrollHeight, shown: $('list').clientHeight } : null,
    thumb: seen($('thumb')),
    // each limit: its row as it reads, its bar, how far that is filled and in what, and its tick
    limits: [...document.querySelectorAll('.limit')].filter(seen).map((el) => {
      const q = (sel) => el.querySelector(sel);
      return {
        of: el.closest('.prov').dataset.id,
        label: q('.label').textContent,
        used: q('.val').textContent,
        pace: q('.pace').textContent,
        tone: but(q('.pace'), 'pace'),
        left: q('.rest').textContent,
        is: but(el, 'limit'),
        track: box(q('.track')),
        // (the fill is the whole bar, cut off where what is used ends)
        fill: (() => { const cut = /inset\\(0(?:px)? ([\\d.]+)px/.exec(q('.fill').style.clipPath); const all = q('.track').getBoundingClientRect().width; return cut ? all * (1 - Number(cut[1]) / 120) : all; })(),
        filled: but(q('.fill'), 'fill'),
        tick: seen(q('.tick')) ? box(q('.tick')) : null,
        strong: [getComputedStyle(q('.val')).fontWeight, getComputedStyle(q('.val')).fontSize].join(),
        columns: { used: box(q('.val')), pace: box(q('.pace')), left: box(q('.rest')) },
        role: el.getAttribute('role'),
        now: el.getAttribute('aria-valuenow'),
        says: el.getAttribute('aria-valuetext'),
      };
    }),
    // whose the usage figures are: each agent's part of them, and the heads over its columns
    heads: [...document.querySelectorAll('.prov')].filter(seen).map((el) => ({
      id: el.dataset.id,
      name: text(el.querySelector('.pname')),
      plan: text(el.querySelector('.plan')),
      marks: el.querySelectorAll('.dot, .sq').length,
      over: [...el.querySelectorAll('.who [aria-hidden]')].filter(seen).map((h) => ({ text: h.textContent, ...box(h) })),
      box: box(el),
      hot: el.classList.contains('hot'),
    })),
    plate: text($('plate')),
    plateBox: seen($('plate')) ? box($('plate')) : null,
    panelBox: box($('panel')),
    usageBox: box($('usage')),
    footBox: box($('foot')),
    foot: { hot: $('foot').classList.contains('hot'), armed: root.classList.contains('armed'), text: $('foot').textContent.trim(), said: $('foot').getAttribute('aria-label') },
    // the plate: its one column, what on it is cut short for want of room, the days of its chart, and its bars of a share
    plateColumns: [...document.querySelectorAll('#plate section')].filter(seen).map((el) => ({ ...box(el), tall: el.scrollHeight, shown: el.clientHeight })),
    cut: [...document.querySelectorAll('#plate .head > *, #plate th, #plate td, #plate .one, #plate .top > *, #plate .sub')].filter((el) => seen(el) && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
    // what stands on one line of a table of the plate with less than 4px between the one and the next: [what they say, how far apart]
    close: [...document.querySelectorAll('#plate tr')].flatMap((tr) => {
      const written = (c) => { const r = document.createRange(); r.selectNodeContents(c); const t = r.getBoundingClientRect(); const b = c.getBoundingClientRect(); return { left: Math.max(t.left, b.left), right: Math.min(t.right, b.right - parseFloat(getComputedStyle(c).paddingRight)) }; };
      const cells = [...tr.children].filter((c) => c.textContent.trim() && !c.querySelector('.gauge'));
      return cells.slice(1).map((c, i) => [cells[i].textContent + ' ' + c.textContent, Math.round((written(c).left - written(cells[i]).right) * 10) / 10]);
    }).filter((pair) => pair[1] < 4),
    bars: [...document.querySelectorAll('#plate .bars span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, w: r.width, h: Math.round(r.height * 10) / 10, now: el.classList.contains('now') }; }),
    barsBox: seen(document.querySelector('#plate .bars')) ? box(document.querySelector('#plate .bars')) : null,
    gauges: [...document.querySelectorAll('#plate .gauge')].map((el) => [el.firstElementChild.getBoundingClientRect().width, el.getBoundingClientRect().width]),
    lamp: box($('lamp')),
    // what the widget is dragged by
    drag: ['lamp', 'foot', 'rest'].map((id) => getComputedStyle($(id)).getPropertyValue('-webkit-app-region')).join(),
    // the dial: how long its track and its arc are (in degrees), how far from the middle, and the arc's colour
    dial: $('dial').hasAttribute('hidden') ? null : { tone: $('dial').getAttribute('class') || '', arc: parseFloat($('dial-arc').getAttribute('stroke-dasharray')), track: parseFloat(getComputedStyle($('dial-track')).strokeDasharray), r: parseFloat(getComputedStyle($('dial-arc')).r), shown: getComputedStyle($('dial')).opacity === '1' },
    light: { r: parseFloat(getComputedStyle($('light-dot')).r), fill: getComputedStyle($('light-dot')).fill, shown: getComputedStyle($('light-dot')).opacity === '1' },
    lights: [...document.querySelectorAll('#lights .light')].map((el) => el.getAttribute('class').replace('light is-', '') + ':' + (Number(el.getAttribute('rx')) < Number(el.getAttribute('width')) / 2 - 0.01 ? 'square' : 'round')),
    lightsShown: getComputedStyle($('lights')).opacity === '1',
    // the lights as they are drawn, in the lamp's own 40 by 40: each one's middle, and how far it reaches from it
    lightsAt: [...document.querySelectorAll('#lights .light')].map((el) => { const [x, y, w, line] = ['x', 'y', 'width', 'stroke-width'].map((a) => Number(el.getAttribute(a)) || 0); return { x: x + w / 2, y: y + w / 2, r: (w + line) / 2 }; }),
    // what is left there of the one light dividing into them: what is among them and is no light, a light with a colour of its own, and anything of theirs that moves and is not their breathing
    dividing: [...document.querySelectorAll('#lights > :not(.light), #lights .light[style]')].map((el) => el.getAttribute('class')).concat(document.getAnimations().filter((a) => a.effect && $('lights').contains(a.effect.target) && a.animationName !== 'breathe').map((a) => a.animationName || a.transitionProperty || 'other')),
    hints: { usage: text($('usage-none')), list: text($('list-none')) },
    moving: document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || a.transitionProperty || 'other'),
    focus: on && on !== document.body ? { id: on.id || '', is: on.className || '', of: on.dataset.id || '' } : null,
    inner: { w: window.innerWidth, h: window.innerHeight },
    font: document.fonts.check('12px Inter'),
  };
})()`;

module.exports = async function smoke(api) {
  const dir = api.dir;
  fs.mkdirSync(dir, { recursive: true });
  const steps = [];
  const failures = [];
  const remarks = [];
  let made = 0; // how many things have been checked
  api.note = (text) => remarks.push(text);
  const check = (step, what, ok, got) => {
    made++;
    if (!ok) failures.push(`${step.name || step}: ${what}${got === undefined ? '' : ` (got ${JSON.stringify(got)})`}`);
  };

  const post = (route, payload) =>
    new Promise((resolve, reject) => {
      const body = Buffer.from(JSON.stringify(payload));
      const req = http.request(
        {
          host: '127.0.0.1',
          port: api.port,
          path: `/telltale/${route}`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }
      );
      req.on('error', reject);
      req.end(body);
    });

  const inPage = (js) => api.win.webContents.executeJavaScript(js);

  // The picture of a step, and a way to read single pixels out of it:
  // px(x, y) is [r, g, b, a] at a point given in window coordinates.
  const snap = async (name) => {
    const page = await inPage(DESCRIBE);
    const at = Date.now();
    let px = () => null;
    try {
      const image = await api.win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${name}.png`), image.toPNG());
      if (name === PREVIEW) fs.writeFileSync(path.join(dir, 'preview.jpg'), image.toJPEG(80));
      const size = image.getSize();
      const bitmap = image.toBitmap(); // BGRA
      const k = size.width / page.inner.w;
      px = (x, y) => {
        const at = (Math.min(size.height - 1, Math.round(y * k)) * size.width + Math.min(size.width - 1, Math.round(x * k))) * 4;
        return [bitmap[at + 2], bitmap[at + 1], bitmap[at], bitmap[at + 3]];
      };
    } catch (err) {
      failures.push(`${name}: no picture (${err.message})`);
    }
    const step = { name, at, page, main: api.state(), px, colours: COLOURS[page.theme] };
    steps.push(step);
    return step;
  };

  // is the pixel there this colour (and opaque), near enough?
  const painted = (step, what, x, y, colour, within = 10) => {
    const rgb = step.colours[colour];
    const got = step.px(x, y);
    const ok = Boolean(got) && got[3] > 250 && rgb.every((c, i) => Math.abs(c - got[i]) <= within);
    check(step, `${what} is painted ${colour} at ${Math.round(x)},${Math.round(y)}`, ok, got);
  };
  const clear = (step, what, x, y) => {
    const got = step.px(x, y);
    check(step, `${what} is transparent at ${Math.round(x)},${Math.round(y)}`, Boolean(got) && got[3] === 0, got);
  };
  const mid = (b) => ({ x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) });
  const near = (a, b, by = 1) => Math.abs(a - b) <= by;
  const lit = (step) => step.page.classes.find((c) => c.startsWith('lamp-')).slice(5);
  const click = async (at) => {
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) api.win.webContents.sendInputEvent({ type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await wait(300);
  };
  const key = async (keyCode) => {
    for (const type of ['keyDown', 'keyUp']) api.win.webContents.sendInputEvent({ type, keyCode });
    await wait(250);
  };
  // what the keyboard is on: the lamp's end, an agent's usage, or a session (its id)
  const keyboardOn = () => inPage(`(() => { const on = document.activeElement; return !on || on === document.body ? '' : on.id === 'foot' ? 'foot' : on.classList.contains('prov') ? 'usage ' + on.dataset.id : on.dataset.id || on.className; })()`);
  // Whether the computer asks for less motion. A build machine may have Windows'
  // animations off, so the run says which it is to be.
  const motion = (on) => api.win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'no-preference' : 'reduce' }] });
  // Whether the page takes itself to have the keyboard. Windows gives it only
  // to a program the user has just used, and a page without it moves its focus
  // without a word to whatever listens for that; so where the run goes about
  // by the keys, it says the page has it.
  const keyboard = (on) => api.win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: on });
  // how large the lamp's one light is drawn, against its full size, over a third of a second
  const breathOver = () =>
    inPage(`new Promise((done) => {
      const at = () => { const t = getComputedStyle(document.getElementById('light-dot')).transform; return t === 'none' ? 1 : Math.round(new DOMMatrix(t).a * 10000) / 10000; };
      const seen = [at()]; const from = performance.now();
      const next = () => { seen.push(at()); if (performance.now() - from < 320) requestAnimationFrame(next); else done(seen); };
      requestAnimationFrame(next);
    })`);
  // The lamp's lights over its opening. Started before the panel is opened and
  // waited for after: for every frame from when it begins to open, for `ms`
  // after that, where each light's middle is and how wide it is drawn (in the
  // lamp's own 40 by 40), and whether anything joins them. (Nothing, if the
  // panel has not opened in five seconds.)
  const opening = (ms = 700) =>
    inPage(`new Promise((done) => {
      const frames = []; const began = performance.now(); let from = null;
      const next = (now) => {
        if (document.getElementById('root').classList.contains('open')) {
          if (from === null) from = now;
          const join = document.querySelector('#lights .join');
          frames.push({
            lights: [...document.querySelectorAll('#lights .light')].map((el) => { const [x, y, w, line] = ['x', 'y', 'width', 'stroke-width'].map((a) => Number(el.getAttribute(a)) || 0); return { x: x + w / 2, y: y + w / 2, w: w + line }; }),
            joined: Boolean(join && join.getAttribute('d')),
          });
        }
        if (from === null ? now - began < 5000 : now - from < ${ms}) requestAnimationFrame(next); else done(frames);
      };
      requestAnimationFrame(next);
    })`);
  // For how long the panel is open the next time it opens, in ms. Started
  // before it is opened and waited for after it has shut. (Nothing, if it has
  // not opened and shut in five seconds.)
  const openFor = () =>
    inPage(`new Promise((done) => {
      const began = performance.now(); let from = null;
      const next = (now) => {
        const open = document.getElementById('root').classList.contains('open');
        if (open && from === null) from = now;
        if (from !== null && !open) done(Math.round(now - from));
        else if (now - began > 5000) done(null);
        else requestAnimationFrame(next);
      };
      requestAnimationFrame(next);
    })`);
  // how far a light is from the middle of the lamp
  const out = (light) => Math.hypot(light.x - G.LAMP_R, light.y - G.LAMP_R);
  // Are these lights where the design puts so many (renderer/geometry.js), to
  // the hundredth of a unit they are drawn to?
  const placed = (lights) => lights.length > 0 && G.lights(lights.length).every((place, i) => near(lights[i].x, place.x, 0.011) && near(lights[i].y, place.y, 0.011));
  // The opened lamp once it has opened: every light in its place and as large
  // as it is drawn (a square one as heavy to the eye as a round one), and
  // nothing left of the one light dividing into them.
  const divided = (step, what) => {
    const places = G.lights(step.page.lightsAt.length);
    const sized = step.page.lightsAt.every((light, i) => near(light.r, step.page.lights[i].endsWith(':square') ? places[i].r * 0.9 : places[i].r, 0.011));
    check(step, `${what}: every light is in its place and as large as it is drawn`, placed(step.page.lightsAt) && sized, step.page.lightsAt);
    check(step, `${what}: nothing is left of the one light dividing into them`, step.page.dividing.length === 0, step.page.dividing);
  };
  const NO_ROW = { text: '', id: '', name: '', label: '', doing: '', count: '', time: '', end: '', ask: null, is: '', box: { x: 0, y: 0, w: 0, h: 0 }, drop: { x: 0, y: 0, w: 0, h: 0 }, endBox: { x: 0, y: 0, w: 0, h: 0 }, dot: { x: 0, y: 0, w: 0, h: 0 } };
  const row = (step, name) => step.page.rows.find((r) => r.name === name) || NO_ROW;
  const off = async (ms = 500) => {
    api.setPointer(null);
    await wait(ms);
  };

  // The pointer taken from one place to another at a hand's pace. At each step
  // of the way: where it was, what it was over (a session's id, 'usage', 'foot'
  // or 'plate'), what the plate was headed, and whether the pointer was on the
  // widget, as main has it, and the panel open.
  const walk = async (from, to, all, upTo = all) => {
    const way = [];
    for (let i = 1; i <= upTo; i++) {
      const at = { x: Math.round(from.x + ((to.x - from.x) * i) / all), y: Math.round(from.y + ((to.y - from.y) * i) / all) };
      api.setPointer(at);
      await wait(40);
      way.push(
        await inPage(`(() => {
          const on = document.elementFromPoint(${at.x}, ${at.y});
          const head = document.querySelector('#plate:not([hidden]) .head.strong span');
          const over = !on ? '' : on.closest('#plate') ? 'plate' : on.closest('.row') ? on.closest('.row').dataset.id : on.closest('.prov') ? 'usage' : on.closest('#foot') ? 'foot' : '';
          return { at: { x: ${at.x}, y: ${at.y} }, over, plate: head ? head.textContent : null, on: hovering, open: expanded };
        })()`)
      );
    }
    return way;
  };

  // A point on the lamp's dial: so far round it from where it starts, in degrees.
  const onDial = (centre, r, round) => {
    const a = ((DIAL.from + round) * Math.PI) / 180;
    return { x: centre.x + r * Math.cos(a), y: centre.y + r * Math.sin(a) };
  };
  // The lamp's dial, for this much used of the limit that binds first, heading
  // where `tone` says: its track three quarters of a circle, its arc that much
  // of the track, in ink, amber or red. (The picture is looked at where the
  // dial runs straight up or across, at nine, twelve and three o'clock: there
  // a pixel is all line or none of it.)
  const dial = (step, what, percent, tone) => {
    const k = step.main.scale;
    const d = step.page.dial;
    const r = step.page.open ? DIAL.open : DIAL.rest;
    const arc = Math.round(((percent * DIAL.sweep) / 100) * 10) / 10;
    check(step, `${what} has a dial, three quarters of a circle, ${step.page.open ? "at the opened lamp's edge" : 'inside the housing'}`, Boolean(d) && d.shown && d.track === DIAL.sweep && near(d.r, r, 0.01), d);
    check(step, `its arc is as long as ${percent}% of that, ${tone ? `and ${tone}` : 'and in ink'}`, Boolean(d) && near(d.arc, arc, 0.05) && d.tone === tone, d);
    if (!d) return;
    const centre = mid(step.page.lamp);
    const on = [225, 135, 45].find((a) => a < arc - 10);
    const past = [45, 135, 225].find((a) => a > arc + 10);
    if (on !== undefined) painted(step, `${what}: the arc`, onDial(centre, r * k, on).x, onDial(centre, r * k, on).y, ARCS[tone]);
    if (past !== undefined) painted(step, `${what}: the dial past its arc`, onDial(centre, r * k, past).x, onDial(centre, r * k, past).y, 'track');
    // (it is open at the bottom, at six o'clock)
    const open = onDial(centre, r * k, DIAL.sweep + 45);
    painted(step, `${what}: the opening at the bottom of the dial`, open.x, open.y, step.page.foot.hot ? 'hot' : 'shell');
  };

  // The timer that stands in the housing once the line that a limit is used up
  // has been looked at. No word beside the lamp, and the housing as wide as the
  // timer and the lamp; the timer beside the lamp, on the side away from the
  // screen's edge; its ring as long as the share of the limit's window that is
  // still to wait (`ends`: when it resets; `long`: how long a window it is),
  // and its hand at the ring's end; in words, the lamp still saying what the
  // line said (`says`). (The picture is looked at where the ring runs straight
  // up or across, at three, six and nine o'clock, as the dial's is.)
  const timer = (step, what, { ends, long, says }) => {
    const k = step.main.scale;
    const t = step.page.timer;
    const { rest, lamp } = step.page;
    check(step, `${what}: no line beside the lamp but a timer, in a housing as wide as the two of them, which is still what the widget is dragged by`, !step.page.word && Boolean(t) && t.shown && near(rest.w, TIMER.housing * k) && rest.there === true, [step.page.word, t, rest]);
    check(step, 'in words the lamp still says what the line said, and so does the foot', says.test(step.page.said || '') && step.page.foot.said === step.page.said, [step.page.said, step.page.foot.said]);
    const told = step.main.live.rects[0];
    check(step, 'main knows how narrow the housing is now', step.main.live.rects.length === 1 && ['x', 'y', 'w', 'h'].every((side) => near(told[side], rest[side])), [step.main.live.rects, rest]);
    if (!t) return;
    const at = { x: t.ring.x + t.ring.w / 2, y: t.ring.y + t.ring.h / 2 };
    const centre = { x: lamp.x + lamp.w / 2, y: lamp.y + lamp.h / 2 };
    const away = step.main.corner[1] === 'r' ? -1 : 1;
    check(step, "it is beside the lamp, level with it, on the side away from the screen's edge, and smaller than the dial", near(at.x, centre.x + away * TIMER.out * k, 0.5) && near(at.y, centre.y, 0.5) && near(t.ring.w, 2 * TIMER.r * k, 0.5) && TIMER.r < DIAL.rest - 4, [t.ring, lamp]);
    const arc = Math.min(360, Math.round((((ends - step.at) / long) * 360) / TIMER.step) * TIMER.step);
    check(step, `its ring is as long as what is left of the wait, ${arc} degrees or a step either side, and its hand is at the ring's end`, near(t.arc, arc, TIMER.step) && t.hand === t.arc, [t, arc]);
    for (const round of [90, 180, 270]) {
      const a = (round * Math.PI) / 180;
      const p = { x: at.x + TIMER.r * k * Math.sin(a), y: at.y - TIMER.r * k * Math.cos(a) };
      // (its line is two units thick, which at the widget's smaller sizes is not
      // two whole pixels: a little of the track under it shows at its middle)
      if (round < t.arc - 12) painted(step, `${what}: its ring, ${round} degrees round`, p.x, p.y, 'amberFill', 16);
      if (round > t.arc + 12) painted(step, `${what}: its track past the ring's end, ${round} degrees round`, p.x, p.y, 'track');
    }
  };

  // Opened, the timer has gone in behind the lamp. The lamp is a ring with
  // nothing in the middle of it, and covers nothing: so the timer is cut off at
  // the lamp's edge all the way there, ends wholly inside it, and is then not
  // drawn at all. (With no sessions the lamp's one light is hollow, and its
  // middle, where the timer went, is the panel's own ground.)
  const behind = (step, what) => {
    const k = step.main.scale;
    const t = step.page.timer;
    const { lamp } = step.page;
    check(step, `${what}: the timer is there, behind the lamp`, Boolean(t), t);
    if (!t) return;
    const centre = { x: lamp.x + lamp.w / 2, y: lamp.y + lamp.h / 2 };
    // (its line is 2 thick: one of that is outside the middle of it)
    const far = Math.hypot(t.ring.x + t.ring.w / 2 - centre.x, t.ring.y + t.ring.h / 2 - centre.y) + t.ring.w / 2 + k;
    check(step, "all of it is inside the lamp's edge, and smaller than it was", far < (lamp.w / 2) - 2.5 * k && t.ring.w < 2 * TIMER.r * k, [t.ring, lamp, far]);
    // (the lamp has gone 4 in from where it rests, on both sides, and its dial is its edge)
    const [cx, cy, r] = t.cut;
    const in4 = (side) => 20 + (side ? 4 : -4);
    check(step, "the edge it is cut off at is the opened lamp's own, where the lamp now is", near(cx, in4(step.main.corner[1] === 'l'), 0.01) && near(cy, in4(step.main.corner[0] === 't'), 0.01) && near(r, DIAL.open + 1.25, 0.01), [t.cut, step.main.corner]);
    check(step, 'and it is not drawn', t.shown === false, t);
    if (lit(step) === 'off') painted(step, `${what}: the middle of the lamp, which nothing of the timer shows through`, centre.x, centre.y, step.page.foot.hot ? 'hot' : 'shell');
  };

  // A limit's bar: filled from its start as far as what is used, in the colour
  // of where the limit is heading, with a tick where an even pace would be by
  // now. `ends` is when its window does, and `long` how long a window it is.
  const bar = (step, lim, what, { percent, tone, ends, long }) => {
    const k = step.main.scale;
    const t = lim.track;
    const fill = percent ? Math.max(2, Math.round((percent / 100) * BAR)) : 0;
    check(step, `${what}: a bar ${BAR} long and 6 high, filled as far as ${percent}%`, near(t.w, BAR * k) && near(t.h, 6 * k) && near(lim.fill, fill * k), [t, lim.fill]);
    const even = 1 - (ends - step.at) / long; // how much of its window has passed
    const at = Math.max(0, Math.min(BAR - 2, Math.round(even * BAR) - 1)) + 1; // the middle of its tick, from the bar's start
    const tick = lim.tick ? lim.tick.x + lim.tick.w / 2 - t.x : NaN;
    check(step, `${what}: its tick is where an even pace would be, ${Math.round(even * 100)}% of the way along, and inside the bar's ends`, Boolean(lim.tick) && near(tick, at * k, 1.5 * k) && lim.tick.x >= t.x - 0.5 && lim.tick.x + lim.tick.w <= t.x + t.w + 0.5 && near(lim.tick.w, 2 * k, 0.5) && near(lim.tick.h, 10 * k), [lim.tick, t, at]);
    const short = percent < even * 100;
    check(step, `${what}: it is filled ${short ? 'short of' : 'past'} the tick`, short ? lim.fill < tick : lim.fill > tick, [lim.fill, tick]);
    check(step, `${what}: the fill says where it is heading: ${tone || 'nowhere that wants attention'}`, lim.filled === tone, lim.filled);
    const y = t.y + t.h / 2;
    if (fill >= 6) painted(step, `${what}: the fill`, t.x + 3 * k, y, TONES[tone]);
    if (fill <= BAR - 8 && at <= BAR - 8) painted(step, `${what}: the bar past its fill`, t.x + t.w - 3 * k, y, 'track');
    if (lim.tick) painted(step, `${what}: the tick`, lim.tick.x + lim.tick.w / 2, y, 'ink');
  };

  // The plate, wherever it is asked for: beside the panel, on the side away
  // from the screen's edge, its top level with the top of what it describes
  // (`about`, a box) as far as the window has room; one column, with none of
  // it out of sight; never over the panel; and main knows where it is, so the
  // pointer on it, or crossing to it, is still on the widget.
  const beside = (step, what, about) => {
    const k = step.main.scale;
    const { plateBox: plate, panelBox: panel, inner } = step.page;
    check(step, `${what} is there`, Boolean(plate), step.page.plate);
    if (!plate) return;
    const right = step.main.corner[1] === 'r';
    const up = step.main.corner[0] === 'b';
    const gap = right ? panel.x - (plate.x + plate.w) : plate.x - (panel.x + panel.w);
    check(step, `${what} is ${PLATE} wide and stands ${GAP} from the panel, on the side away from the screen's edge`, near(plate.w, PLATE * k) && near(gap, GAP * k), [plate, panel]);
    // (one too tall to hang from there is moved along, no further than the
    // panel's own edge at the lamp's end, or the window's at the other)
    const far = up ? panel.y + panel.h : inner.h - 2 * k;
    check(step, `${what} is level with what it describes, or as near as the window has room for`, near(plate.y, about.y) || (plate.y < about.y && near(plate.y + plate.h, far)), [plate, about, far]);
    check(step, `${what} keeps inside the window and off the panel`, plate.x >= 0 && plate.y >= 0 && plate.x + plate.w <= inner.w && plate.y + plate.h <= inner.h && gap > 0, [plate, panel, inner]);
    check(step, `${what} is one column, with none of it out of sight`, step.page.plateColumns.length === 1 && step.page.plateColumns[0].tall <= step.page.plateColumns[0].shown + 1, step.page.plateColumns);
    const told = step.main.live.rects[1];
    check(step, `main knows where ${what} is`, step.main.live.rects.length === 2 && ['x', 'y', 'w', 'h'].every((side) => near(told[side], plate[side])), [step.main.live.rects, plate]);
    // While it stands taller than the panel, main is given the corner between
    // the two as well, which the straight way from one to the other cuts: from
    // the plate's near corner at its far end to the panel's two at that end.
    const [p, q] = step.main.live.rects;
    const { bridge } = step.main.live;
    if (q && (q.y < p.y || q.y + q.h > p.y + p.h)) {
      const high = p.y - q.y >= q.y + q.h - (p.y + p.h);
      const edge = high ? p.y : p.y + p.h;
      const corner = [
        { x: right ? q.x + q.w : q.x, y: high ? q.y : q.y + q.h },
        { x: right ? p.x : p.x + p.w, y: edge },
        { x: right ? p.x + p.w : p.x, y: edge },
      ];
      check(step, `${what} stands taller than the panel, and main has the corner between the two`, JSON.stringify(bridge) === JSON.stringify(corner), [bridge, corner]);
    } else check(step, `${what} stands no taller than the panel, and main is given no corner between the two`, bridge === null, [bridge, step.main.live.rects]);
    const y = Math.max(plate.y, panel.y) + 12 * k;
    clear(step, `the gap between ${what} and the panel`, right ? panel.x - gap / 2 : panel.x + panel.w + gap / 2, y);
  };

  const event = (s, name, payload) => post(`event/${name}`, Object.assign({}, s, payload));
  const session = (name) => ({ session_id: `smoke-${name}`, cwd: path.join('C:', 'dev', name) });
  const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
  const agent = (id, extra) => Object.assign({ agent_id: id, agent_type: 'Explore' }, extra);
  const tasks = (...ids) => ({ background_tasks: ids.map((id) => ({ id, type: 'subagent', status: 'running', description: `look at ${id}`, agent_type: 'Explore' })) });
  const NOTICE = { prompt: '<task-notification>\n<task-id>one</task-id>' };

  try {
    if (api.win.webContents.isLoading()) {
      await new Promise((resolve) => api.win.webContents.once('did-finish-load', resolve));
    }
    const still = await inPage("matchMedia('(prefers-reduced-motion: reduce)').matches");
    api.note(`this computer asks for ${still ? 'less' : 'the usual'} motion`);
    api.win.webContents.debugger.attach('1.3');
    await motion(true);
    await off(600);

    // 1. nothing running, and no figures from any agent: the housing, and in
    // it a hollow ring
    let s = await snap('1-off');
    check(s, 'the lamp is unlit', lit(s) === 'off', s.page.classes);
    check(s, 'the bundled font loaded', s.page.font === true, s.page.font);
    check(s, 'the page fills the window', s.page.inner.w === s.main.bounds.width && s.page.inner.h === s.main.bounds.height, s.page.inner);
    check(s, 'nothing on it is moving', s.page.moving.length === 0, s.page.moving);
    check(s, 'shut, the panel is out of reach of the keyboard too', !s.page.open && s.page.inert === true, [s.page.open, s.page.inert]);
    clear(s, 'the window away from the lamp', 150, 150);
    clear(s, "the window's far corner", 4, 4);
    const lamp = mid(s.page.lamp);
    painted(s, "the lamp's housing", lamp.x, lamp.y - 10 * s.main.scale, 'shell');
    check(s, 'with no figures from any agent there is no dial', s.page.dial === null, s.page.dial);
    check(s, 'and with no sessions the light is a hollow ring', near(s.page.light.r, 4.5, 0.01) && s.page.light.fill === 'none', s.page.light);
    painted(s, 'the ring', lamp.x + 4.2 * s.main.scale, lamp.y, 'ink2');
    painted(s, 'the middle of the ring', lamp.x, lamp.y, 'shell');
    check(s, 'nothing is said beside it, and in words it is "No sessions"', !s.page.word && s.page.said === 'No sessions', [s.page.word, s.page.said]);

    // 2. a session starts work, and Claude Code's status line reports usage:
    // 42% of five hours with two of them left, which will last, and 61% of a
    // week with three days left, which will not
    const a = session('alpha');
    check('2-working', 'SessionStart accepted', (await event(a, 'SessionStart', { source: 'startup' })) === 200);
    await event(a, 'UserPromptSubmit', { prompt: 'go' });
    await event(a, 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'C:/dev/alpha/main.js' } });
    const soon = Math.floor(Date.now() / 1000);
    const status = await post('statusline', {
      session_id: a.session_id,
      rate_limits: {
        five_hour: { used_percentage: 41.6, resets_at: soon + 2 * 3600 },
        seven_day: { used_percentage: 61.2, resets_at: soon + 3 * 86400 },
      },
    });
    check('2-working', 'the status line route answers 204', status === 204, status);
    await wait(300);
    s = await snap('2-working-rest');
    check(s, 'the lamp is amber', lit(s) === 'working', s.page.classes);
    check(s, 'only its light moves while it is shut: it breathes', s.page.moving.join() === 'breathe', s.page.moving);
    const breath = await breathOver();
    check(s, 'smoothly, a little in each frame, between its full size and two thirds of it, at full colour', new Set(breath).size >= 4 && breath.every((size) => size >= 0.63 && size <= 1) && s.page.light.shown, breath);
    await motion(false);
    await wait(100);
    const quiet = await snap('2-working-still');
    check(quiet, 'with motion turned off it stands still', quiet.page.moving.length === 0 && (await breathOver()).every((size) => size === 1), quiet.page.moving);
    check(quiet, 'and as small as it gets when it breathes, so that it is not told from a ready one by its colour alone', near(quiet.page.light.r, 3.5, 0.01), quiet.page.light);
    painted(quiet, 'and the light', lamp.x, lamp.y, 'amber');
    await motion(true);
    await wait(100);
    painted(s, 'the light', lamp.x, lamp.y, 'amber');
    check(s, 'one light, as large as the design has it', near(s.page.light.r, 5.5, 0.01) && !s.page.lightsShown, s.page.light);
    // the dial is the limit that binds first: the week, which runs out before it resets
    dial(s, 'the lamp at rest', 61, 'amber');
    check(s, 'amber is not red: nothing is said beside the lamp', !s.page.word, s.page.word);
    check(s, 'in words, the lamp says the limit its dial shows too', s.page.said === 'Working: alpha. Week at 61%', s.page.said);
    check(s, 'the tray icon shows the same', api.trayShows() === 'working', api.trayShows());
    const alone = opening();
    api.setPointer(lamp);
    await wait(1700); // (long enough for a plate to have come out, were one going to)
    const aloneFrames = await alone;
    s = await snap('2-working-open');
    // one session alone: its light is the light the lamp has at rest, in the same place
    check(s, 'one light alone is the same light in the same place all the while the lamp opens: nothing divides', aloneFrames.length > 10 && aloneFrames.every((f) => f.lights.length === 1 && !f.joined && near(out(f.lights[0]), 0, 0.011) && near(f.lights[0].w, 2 * G.LIGHT_R, 0.011)), aloneFrames.slice(0, 3));
    divided(s, 'the opened lamp');
    check(s, 'the panel is open, and main knows', s.page.open && s.main.live.open === true && s.page.inert === false, s.main.live);
    check(s, 'one row, with what it is doing', s.page.rows.length === 1 && row(s, 'alpha').doing === 'Edit: main.js' && row(s, 'alpha').is === 'working', s.page.rows);
    check(s, 'and in words, for a screen reader, all of it', /^alpha, working \d+s, Edit: main\.js$/.test(row(s, 'alpha').label || ''), row(s, 'alpha').label);
    check(s, 'which ends with how it stands and since when, in seconds while that is under a minute', /^Working \d+s$/.test(row(s, 'alpha').end), row(s, 'alpha'));
    check(s, "the lamp's end of the panel is the lamp alone", s.page.foot.text === '' && near(s.page.footBox.w, 60 * s.main.scale) && s.page.foot.said === s.page.said, [s.page.foot, s.page.footBox]);
    check(s, 'the panel opened with the pointer on the lamp, and no plate has jumped out at it', !s.page.foot.armed && !s.page.foot.hot && s.page.plate === null && s.main.live.rects.length === 1 && s.main.live.bridge === null, [s.page.foot, s.page.plate, s.main.live]);
    {
      const k = s.main.scale;
      const panel = s.page.panelBox;
      const centre = mid(s.page.lamp);
      check(s, 'the opened lamp is in the corner of the panel, as far from one edge as from the other', Math.abs(panel.x + panel.w - centre.x - 30 * k) <= 1 && Math.abs(panel.y + panel.h - centre.y - 30 * k) <= 1, [panel, centre]);
      check(s, 'the panel is 480 wide', near(panel.w, 480 * k), panel);
      const [fiveHours, week] = s.page.limits;
      check(s, 'two limits, each named by its window, with what is used of it', s.page.limits.length === 2 && fiveHours.label === '5 hours' && fiveHours.used === '42%' && week.label === 'Week' && week.used === '61%', s.page.limits.map((l) => [l.label, l.used]));
      check(s, 'what is used is the strongest thing in its row', s.page.limits.every((l) => l.strong === '600,13px'), s.page.limits.map((l) => l.strong));
      check(s, 'whose they are is said in words alone: no mark stands beside the name', s.page.heads.length === 1 && s.page.heads[0].name === 'Claude' && s.page.heads[0].marks === 0, s.page.heads);
      // (a head over figures ends where they do, and one over words starts where they do; the bars and their ticks have none)
      const over = s.page.heads[0].over;
      const ends = (b) => b.x + b.w;
      check(
        s,
        'three heads on that line, each over its column',
        over.map((h) => h.text).join() === 'Used,At this pace,Resets in' && near(ends(over[0]), ends(week.columns.used)) && near(over[1].x, week.columns.pace.x) && near(ends(over[2]), ends(week.columns.left)),
        [over, week.columns]
      );
      // Where each is heading, in words: what one that lasts will have reached
      // by its reset, and how long until one that does not is full, in amber.
      check(s, 'where each is heading, in words and in its colour', fiveHours.pace === 'Reaches 70%' && fiveHours.tone === '' && /^Full in 2d 1[23]h$/.test(week.pace) && week.tone === 'amber', s.page.limits.map((l) => [l.pace, l.tone]));
      check(s, 'and how long until each resets, in two units at most', /^(2h|1h 59m)$/.test(fiveHours.left) && /^(3d|2d 23h)$/.test(week.left), s.page.limits.map((l) => l.left));
      // A bar for each, with a tick where an even pace would be: the one
      // within its pace is filled short of its tick, and the one ahead of its
      // pace is filled past it.
      bar(s, fiveHours, 'five hours', { percent: 42, tone: '', ends: (soon + 2 * 3600) * 1000, long: FIVE_HOURS });
      bar(s, week, 'the week', { percent: 61, tone: 'amber', ends: (soon + 3 * 86400) * 1000, long: WEEK });
      check(s, 'the two bars start and end together', near(fiveHours.track.x, week.track.x, 0.5) && near(fiveHours.track.w, week.track.w, 0.5), [fiveHours.track, week.track]);
      check(
        s,
        'to a screen reader a limit is a meter, and says the same at length',
        fiveHours.role === 'meter' && fiveHours.now === '42' && /^42%, at this pace reaches 70%, even pace is 60% now, resets /.test(fiveHours.says) && week.now === '61' && /^61%, at this pace full in 2d 1[23]h, even pace is 57% now, full at .+, resets /.test(week.says),
        s.page.limits.map((l) => [l.role, l.now, l.says])
      );
    }
    check(s, 'the opened lamp has a light for the session, in its colour', s.page.lightsShown && s.page.lights.join() === 'working:round', s.page.lights);
    dial(s, 'the opened lamp', 61, 'amber');
    check(s, 'the widget is dragged by the lamp, by its end of the panel and by its housing', s.page.drag === 'drag,drag,drag', s.page.drag);
    painted(s, 'the panel', s.page.panelBox.x + 6, s.page.panelBox.y + s.page.panelBox.h / 2, 'shell');

    // 3. the pointer on the usage: the plate beside it has of each limit what
    // the panel does not say, and what Claude Code's transcripts add up to.
    // The run writes one: a reply of 1,500 tokens, written down twice as
    // replies are, and one of 250.
    const said = (id, usage) =>
      JSON.stringify({
        type: 'assistant',
        sessionId: a.session_id,
        cwd: a.cwd,
        requestId: `req-${id}`,
        timestamp: new Date(Date.now() - 60000).toISOString(),
        message: { id: `msg_${id}`, role: 'assistant', content: [], usage },
      });
    const transcript = path.join(api.projects, 'C--dev-alpha', `${a.session_id}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    const first = { input_tokens: 100, output_tokens: 200, cache_creation_input_tokens: 300, cache_read_input_tokens: 900 };
    fs.writeFileSync(transcript, [said('1', first), said('1', first), said('2', { input_tokens: 50, output_tokens: 200 }), ''].join('\n'));
    await api.readActivity();
    api.setPointer(mid(s.page.heads[0].box));
    await wait(400);
    s = await snap('3-usage');
    check(s, 'the plate is headed by whose figures they are, and how old', /^Claude as of \d/.test(s.page.plate || ''), s.page.plate);
    check(s, 'it says of each limit when it resets and where an even pace is, and of one that runs out first, at what time', /5 hours Resets .+? Even pace is 60% now Week Resets .+? Even pace is 57% now, full at /.test(s.page.plate || ''), s.page.plate);
    check(s, 'and never again what the panel says: how much is used, and what it will reach', !/\b(42|61|70)%/.test(s.page.plate || ''), s.page.plate);
    beside(s, 'the plate over the usage', s.page.heads[0].box);
    check(s, 'nothing on it is cut short', s.page.cut.length === 0, s.page.cut);
    check(s, 'and no two figures on a line of it touch', s.page.close.length === 0, s.page.close);
    check(s, 'and what was used, each reply counted once, in a table with its heads', /Last Tokens Sessions 24 hours 1\.8K 1 7 days 1\.8K 1 30 days 1\.8K 1( |$)/.test(s.page.plate || ''), s.page.plate);
    check(
      s,
      "a bar for each of the last seven days, the days of nothing before them left out, and only today's with anything in it",
      s.page.bars.length === 7 && s.page.bars.slice(0, 6).every((b) => b.h === 0) && near(s.page.bars[6].h, 40 * s.main.scale) && s.page.bars.every((b) => b.w <= 16 * s.main.scale + 0.5),
      s.page.bars
    );
    check(s, 'which names its tallest day, and says where it starts and ends', /Tokens per day Peak 1\.8K, today \S+ \S+ Today$/.test(s.page.plate || ''), s.page.plate);
    if (s.page.bars.length === 7) {
      check(s, "today's is the one in the first ink", s.page.bars.findIndex((b) => b.now) === 6, s.page.bars);
      painted(s, "today's bar", s.page.bars[6].x, s.page.barsBox.y + s.page.barsBox.h - 12 * s.main.scale, 'ink');
    }
    check(s, "the agent's part of the usage is what is lit", s.page.heads[0].hot === true, s.page.heads);
    check(s, 'and main is told the plate is the usage', s.main.live.usage === true, s.main.live);
    painted(s, 'the part under the pointer', s.page.heads[0].box.x + 14 * s.main.scale, s.page.heads[0].box.y + s.page.heads[0].box.h / 2, 'hot');
    // The pointer on a day of the chart: that day is read where the peak was,
    // and is the one in the first ink; off the chart, the peak is back.
    if (s.page.bars.length === 7 && s.page.barsBox) {
      const days = s.page.bars;
      const y = Math.round(s.page.barsBox.y + s.page.barsBox.h / 2);
      api.setPointer({ x: Math.round(days[2].x), y });
      await wait(300);
      s = await snap('3-day-read');
      check(s, 'with the pointer on a day, the chart reads that day where its peak was', /Tokens per day \S+ \S+ \S+ \u00b7 0 /.test(s.page.plate || '') && !/Peak/.test(s.page.plate || ''), s.page.plate);
      check(s, 'and that day is the one in the first ink', s.page.bars.findIndex((b) => b.now) === 2 && s.page.bars.filter((b) => b.now).length === 1, s.page.bars);
      check(s, 'the plate is still the usage, and the panel open, with the pointer on the plate', s.page.open && s.page.heads[0].hot && /^Claude /.test(s.page.plate || ''), [s.page.open, s.page.heads]);
      api.setPointer({ x: Math.round(days[6].x), y });
      await wait(300);
      s = await snap('3-day-today');
      check(s, 'on the last of them, it is today that is read', /Tokens per day Today \u00b7 1\.8K /.test(s.page.plate || ''), s.page.plate);
      api.setPointer({ x: Math.round(days[2].x), y: Math.round(s.page.barsBox.y - 40 * s.main.scale) });
      await wait(300);
      s = await snap('3-day-left');
      check(s, 'and off the chart, the peak is back', /Tokens per day Peak 1\.8K, today /.test(s.page.plate || '') && s.page.bars.findIndex((b) => b.now) === 6, s.page.plate);
    }

    // 4. Its turn ends while subagents it launched are still at work: it is
    // working until the last of them has reported, and never once anything
    // else. The plate shows them, and lets each go as it finishes.
    const lamps = new Set();
    const step = async (name, payload) => {
      await event(a, name, payload);
      await wait(60);
      const now = await inPage(`document.getElementById('root').className`);
      lamps.add(/lamp-(\w+)/.exec(now)[1]);
    };
    await step('PreToolUse', { tool_name: 'Agent', tool_input: { description: 'look at one', subagent_type: 'Explore' } });
    await step('SubagentStart', agent('one'));
    await step('SubagentStart', agent('two'));
    await step('Stop', tasks('one', 'two'));
    await wait(2100);
    await step('PreToolUse', agent('one', bash('npm run lint')));
    api.setPointer(mid(row(await snap('4-launched'), 'alpha').box));
    await wait(400);
    s = await snap('4-agents');
    check(s, 'the row says what it is waiting for: its own agents, which are called subagents', row(s, 'alpha').doing === '2 subagents at work', s.page.rows);
    check(s, 'the plate is headed by the session, how it stands, whose it is and where', /^alpha Working \d+s Claude C:\\dev\\alpha /.test(s.page.plate || ''), s.page.plate);
    check(s, 'it has both subagents, under a head that counts them, and what they are doing', /2 subagents look at one <1m Explore \u00b7 Bash: npm run lint look at two <1m Explore/.test(s.page.plate), s.page.plate);
    check(s, 'the subagents are not rows of their own', s.page.rows.length === 1, s.page.rows);
    check(s, 'and what it was asked', /You asked go/.test(s.page.plate), s.page.plate);
    check(s, 'with no row for its agent, and no filler', !/Agent Claude|Folder not known/.test(s.page.plate || ''), s.page.plate);
    check(s, 'nothing is marked finished', s.page.rows[0].unread === false, s.page.rows);
    beside(s, "the session's plate", row(s, 'alpha').box);
    check(s, 'main is told this plate is not the usage', s.main.live.usage === false, s.main.live);
    // The plate stands taller than the panel here, and the straight way from
    // the row at the panel's foot to the plate's top leaves them both: it cuts
    // the corner between the two. That corner is the widget too, so the panel
    // does not shut on the way, and the plate is still the session's.
    {
      const k = s.main.scale;
      const { plateBox: plate, panelBox: panel } = s.page;
      const lowest = row(s, 'alpha').box;
      // a point in that corner: off the panel and off the plate by more than the margin that counts as theirs
      const corner = { x: panel.x + 14 * k, y: panel.y - 14 * k };
      const to = plate ? { x: Math.round(plate.x + plate.w - 30 * k), y: Math.round(plate.y + 12 * k) } : corner;
      const from = { x: Math.round(corner.x + ((corner.x - to.x) * (mid(lowest).y - corner.y)) / (corner.y - to.y)), y: mid(lowest).y };
      if (plate && panel.y - plate.y >= 30 * k && from.x < lowest.x + lowest.w - 20 * k) {
        api.setPointer(from);
        await wait(300);
        const way = await walk(from, to, 24);
        const pad = 8 * k;
        const on = (b, at) => at.x >= b.x - pad && at.x < b.x + b.w + pad && at.y >= b.y - pad && at.y < b.y + b.h + pad;
        check(s, 'the straight way from the lowest row to the top of a taller plate leaves them both, across the corner between the two', way.filter((w) => !on(panel, w.at) && !on(plate, w.at)).length >= 2 && way[way.length - 1].over === 'plate', way.map((w) => [w.at.x, w.at.y, w.over]));
        check(s, 'and all the way the pointer is on the widget, the panel open and the plate as it was', way.every((w) => w.on && w.open && w.plate === 'alpha'), way.map((w) => [w.on, w.open, w.plate]));
        await wait(400);
        const there = await snap('4-across-the-corner');
        check(there, 'on the plate at the end of it, nothing has changed', there.page.open && /^alpha /.test(there.page.plate || '') && row(there, 'alpha').hot === true, [there.page.open, there.page.plate]);
        api.setPointer(mid(lowest));
        await wait(300);
      } else api.note('the plate of a session with two subagents stood no taller than the panel, so the way across the corner between them was not looked at');
    }
    await step('SubagentStop', agent('one'));
    await wait(100);
    s = await snap('4-one-done');
    check(s, 'one has gone from the plate', !/look at one/.test(s.page.plate) && /look at two/.test(s.page.plate), s.page.plate);
    await step('UserPromptSubmit', NOTICE);
    await step('Stop', tasks('two'));
    // what the transcript's last reply was sent is how full its context is
    fs.appendFileSync(transcript, `${said('3', { input_tokens: 4, cache_read_input_tokens: 171996, output_tokens: 50 }).replace('"role"', '"model":"claude-opus-5-6","role"')}\n`);
    await step('Stop', Object.assign({ transcript_path: transcript, model: 'claude-opus-5-6', context_window: { context_window_size: 200000 } }, tasks('two')));
    await wait(300);
    s = await snap('4-context');
    check(s, 'the model, beside whose session it is', /^alpha Working \S+ Claude \u00b7 Opus 5\.6 /.test(s.page.plate || ''), s.page.plate);
    check(s, 'the one subagent that is left, counted as one', /1 subagent look at two /.test(s.page.plate || ''), s.page.plate);
    check(s, 'how full its context is, in a figure and as a bar', /Context 86% used/.test(s.page.plate || '') && s.page.gauges.some(([some, all]) => near(some / all, 0.86, 0.01)), [s.page.plate, s.page.gauges]);
    check(s, 'nearly full, the row says so too, in sight', row(s, 'alpha').count === 'Context 86%' && row(s, 'alpha').counted === true, s.page.rows);
    await step('SubagentStop', agent('two'));
    await wait(400);
    await step('UserPromptSubmit', NOTICE);
    check('4-agents', 'the lamp was amber throughout', [...lamps].join() === 'working', [...lamps]);
    // compacting in the middle of the turn changes nothing either
    await step('SessionStart', { source: 'compact' });
    check('4-agents', 'and through a compaction', [...lamps].join() === 'working', [...lamps]);

    // A session in the user's own folder: the folder's name is the user's, and
    // says nothing, so it is called Home; and with no call yet, its row has
    // what it was asked.
    const h = { session_id: 'smoke-home', cwd: os.homedir() };
    await event(h, 'SessionStart', { source: 'startup' });
    await event(h, 'UserPromptSubmit', { prompt: 'what is in this folder' });
    await wait(300);
    s = await snap('4-home');
    check(s, "a session in the user's own folder is called Home", s.page.rows.length === 2 && row(s, 'Home').id === h.session_id, s.page.rows.map((r) => r.name));
    check(s, 'with no call yet, its row says what it was asked', row(s, 'Home').doing === 'what is in this folder' && /^Working \d+s$/.test(row(s, 'Home').time), row(s, 'Home'));
    api.setPointer(mid(row(s, 'Home').box));
    await wait(400);
    s = await snap('4-home-plate');
    check(s, 'and its plate says where it is without writing the folder out', /^Home Working \d+s Claude Your home folder (Branch \S+ )?You asked what is in this folder$/.test(s.page.plate || '') && !(s.page.plate || '').includes(os.homedir()), s.page.plate);
    await event(h, 'SessionEnd', { reason: 'other' });
    await wait(300);

    // 5. a second session needs permission
    const b = session('beta');
    await event(b, 'SessionStart', { source: 'startup' });
    await event(b, 'UserPromptSubmit', { prompt: 'go' });
    await event(b, 'PermissionRequest', bash('npm publish --access public'));
    await off();
    const shown = [];
    for (let i = 0; i < 44; i++) {
      const word = await inPage(`document.getElementById('word').textContent`);
      if (shown[shown.length - 1] !== word) shown.push(word);
      await wait(70);
    }
    s = await snap('5-needs-rest');
    const waited = shown.map((w) => Number((/^Needs you (\d+)s$/.exec(w) || [])[1]));
    check(s, 'the lamp is red', lit(s) === 'permission', s.page.classes);
    check(s, 'the wait beside it, in seconds, misses none', waited.length >= 3 && waited.every((n, i) => (i ? n === waited[i - 1] + 1 : Number.isFinite(n))), shown);
    painted(s, 'the light', lamp.x, lamp.y, 'red');
    clear(s, 'where the panel was', lamp.x - 60 * s.main.scale, lamp.y - 60 * s.main.scale);
    check(s, 'main knows how far the lamp reaches', s.main.live.open === false && s.main.live.rects.length === 1 && s.main.live.rects[0].w > s.main.live.rects[0].h, s.main.live);
    check(s, 'the housing is there, as long as what it says, to be dragged by', s.page.rest.there === true && s.page.rest.w > 3 * s.page.rest.h, s.page.rest);
    // Shut, the panel has not counted the seconds of the wait on its row, as
    // the word beside the lamp has: time passing is drawn on it only while it
    // is open. It is put right as it opens, before any of it is seen: what the
    // first frame of the open panel has on that row, and beside the lamp.
    const firstFrame = inPage(`new Promise((done) => {
      const began = performance.now();
      const next = (now) => {
        if (document.getElementById('root').classList.contains('open')) done({ word: document.getElementById('word').textContent, row: document.querySelector('.row .time').textContent });
        else if (now - began < 5000) requestAnimationFrame(next);
        else done(null);
      };
      requestAnimationFrame(next);
    })`);
    const parting = opening();
    api.setPointer(lamp);
    const parted = await parting;
    const atFirst = await firstFrame;
    s = await snap('5-needs-open');
    check(s, 'in the first frame of the open panel the row has the wait as long as it is by then, to the second', Boolean(atFirst) && /^Needs you \d+s$/.test(atFirst.word) && atFirst.row === atFirst.word, atFirst);
    {
      // As the lamp opens its one light divides into the lights of the
      // sessions, as a cell does: they begin where it was and as large (the
      // first of them here, which does not breathe), draw apart as one body,
      // and end in their places with nothing joining them.
      const first = parted[0] || { lights: [] };
      check(s, 'as the lamp opens the lights begin as its one light: in the middle, and as large', first.lights.length === 2 && first.lights.every((l) => out(l) < 0.2) && near(first.lights[0].w, 2 * G.LIGHT_R, 0.1), first);
      const far = out(G.lights(2)[0]);
      check(s, 'part-way through, they are between the middle and their places, and joined into one body', parted.some((f) => f.joined && f.lights.every((l) => out(l) > 1 && out(l) < far - 1)), parted.map((f) => [f.joined, ...f.lights.map((l) => Math.round(out(l) * 100) / 100)]));
      check(s, 'they only draw apart, a little in each frame, and grow no larger', parted.every((f, i) => !i || f.lights.every((l, j) => out(l) >= out(parted[i - 1].lights[j]) - 0.011 && out(l) - out(parted[i - 1].lights[j]) < 1.5)) && parted.every((f) => f.lights[0].w <= 2 * G.LIGHT_R + 0.011), parted.map((f) => f.lights.map((l) => Math.round(out(l) * 100) / 100)));
      check(s, 'they part before they are in their places: nothing joins them at the end', !parted[parted.length - 1].joined && placed(parted[parted.length - 1].lights), parted[parted.length - 1]);
      divided(s, 'the lamp, opened on two sessions');
    }
    {
      const k = s.main.scale;
      const [asking, working] = s.page.rows;
      check(s, 'the one that needs the user is nearest the lamp', s.page.rows.length === 2 && asking.name === 'beta' && asking.box.y > working.box.y && near(asking.box.y + asking.box.h, s.page.list.y + s.page.list.h), s.page.rows);
      check(s, 'its row says what it asks for, and under that all of it', asking.doing === 'Allow Bash?' && asking.ask === 'npm publish --access public' && asking.wide === true && asking.is === 'permission', asking);
      check(s, 'and ends with who is waited for, and for how long, its name as heavy as one not yet looked at', /^Needs you \d+s$/.test(asking.end) && asking.heavy === true && working.heavy === false, [asking.end, asking.heavy, working.heavy]);
      check(s, 'the names stand in one column, so that what each session is about starts at one place', near(asking.about.x, working.about.x, 0.5), [asking.about, working.about]);
      check(s, 'a hook that only tells has no buttons to answer it with', !asking.yes && !asking.no && !asking.ever, asking);
      check(s, 'the sessions are one to a row, each across the whole list', near(asking.box.x, working.box.x, 0.5) && near(asking.box.w, working.box.w, 0.5) && near(working.box.h, CELL * k) && asking.box.h > CELL * k, [asking.box, working.box]);
      check(s, 'the opened lamp has a light for each, the most urgent first', s.page.lights.join() === 'permission:round,working:round', s.page.lights);
      // (what a window is dragged by takes every click on it, seen or not, and here it lies under the end of that row)
      check(s, 'opened, the housing the lamp has at rest is out of reach as well as out of sight', s.page.rest.there === false && s.page.rest.w > 3 * s.page.rest.h && s.page.rest.x < asking.box.x + asking.box.w, s.page.rest);
      painted(s, "the asking session's mark", asking.dot.x + asking.dot.w / 2, asking.dot.y + asking.dot.h / 2, 'red');
    }

    // A prompt that can be answered here: its hook has not returned, and what
    // it is given is the answer. Which session it is and what it was started
    // from is in Claude Code's own list.
    const d = session('delta');
    const listed = path.join(api.registry, `${process.pid}.json`);
    const list = (entrypoint, who = d) => fs.writeFileSync(listed, JSON.stringify({ pid: process.pid, sessionId: who.session_id, cwd: who.cwd, startedAt: Date.now(), entrypoint }));
    fs.mkdirSync(api.registry, { recursive: true });
    list('cli');
    await wait(1100); // (the list is read at most once a second)
    const ask = (payload, who = d) => {
      const body = Buffer.from(JSON.stringify(Object.assign({}, who, payload)));
      const held = {};
      held.reply = new Promise((resolve) => {
        held.req = http.request({ host: '127.0.0.1', port: api.port, path: '/telltale/event/PermissionRequest/ask', method: 'POST', headers: { 'Content-Length': body.length } }, (res) => {
          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => resolve([res.statusCode, text]));
        });
        held.req.on('error', () => resolve(['closed', '']));
        held.req.end(body);
      });
      return held;
    };
    const soonest = (held) => Promise.race([held.reply, wait(700).then(() => 'still waiting')]);
    const answers = { yes: 'allow', no: 'deny' };
    await event(d, 'UserPromptSubmit', { prompt: 'go' });
    for (const which of ['yes', 'no']) {
      const held = ask(bash('npm run deploy'));
      await wait(250);
      s = await snap(`5-ask-${which}`);
      const asking = row(s, 'delta');
      const button = asking[which];
      check(s, 'the row has the buttons', Boolean(button) && /npm run deploy Allow Deny$/.test(asking.text), s.page.rows);
      if (!button) break;
      // (in a right corner the lamp's side of a row is its right end)
      check(s, "under what it asks, at the lamp's side", asking.yes.y >= asking.box.y + CELL * s.main.scale && near(asking.no.x + asking.no.w, asking.box.x + asking.box.w - 10 * s.main.scale) && asking.yes.x < asking.no.x, asking);
      api.setPointer(mid(button));
      await click(mid(button));
      check(s, 'a button that has only just appeared does nothing', (await soonest(held)) === 'still waiting');
      await click(mid(button));
      const got = await soonest(held);
      check(s, 'and then gives its answer', got[0] === 200 && JSON.parse(got[1]).hookSpecificOutput.decision.behavior === answers[which], got);
      await wait(500);
      s = await snap(`5-answered-${which}`);
      check(s, 'and the session is back at work', row(s, 'delta').is === 'working' && /^Working /.test(row(s, 'delta').time) && !row(s, 'delta').yes && !row(s, 'delta').wide, s.page.rows);
    }
    // A yes that holds from now on: offered when Claude Code has a rule to
    // suggest for it, and what goes back is that rule, as it came.
    const rule = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run deploy:*' }], behavior: 'allow', destination: 'localSettings' };
    const lasting = ask(Object.assign(bash('npm run deploy'), { permission_suggestions: [rule] }));
    await wait(250);
    s = await snap('5-ask-always');
    const ever = row(s, 'delta').ever;
    check(s, 'a third button, between the other two', Boolean(ever) && /npm run deploy Allow Always allow Deny$/.test(row(s, 'delta').text), s.page.rows);
    if (ever) {
      check(s, 'the three fit the row', row(s, 'delta').no.x + row(s, 'delta').no.w <= row(s, 'delta').box.x + row(s, 'delta').box.w - 8 * s.main.scale && row(s, 'delta').yes.x >= row(s, 'delta').box.x, row(s, 'delta'));
      api.setPointer(mid(ever));
      await wait(700);
      s = await snap('5-ask-always-plate');
      check(s, 'the plate says what rule it would add, first, then what is asked, and what the session was asked', /^delta Needs you \S+ Claude C:\\dev\\delta Always allow would add this rule Bash\(npm run deploy:\*\) in this project Allow Bash\? npm run deploy You asked go$/.test(s.page.plate || ''), s.page.plate);
      // (the word would be right over the buttons that answer it; Delete still hides it)
      check(s, 'under the pointer, a session that is asking offers no Hide: its row still ends with how long it has waited', row(s, 'delta').hot === true && /^Needs you \d+s$/.test(row(s, 'delta').end) && row(s, 'delta').keys === 'Delete hides it from the list', row(s, 'delta'));
      beside(s, 'the plate of one that asks', row(s, 'delta').box);
      // The wait counts its seconds on the plate, and what is scrolled there is
      // kept while it does: a scrollbar that is being dragged must still be
      // the one that is there a second later.
      const counted = () => inPage(`(() => { const column = document.querySelector('#plate section'); const was = column.mine === true; column.mine = true; return { was, time: column.querySelector('.head').lastElementChild.textContent }; })()`);
      const first = await counted();
      await wait(1100);
      const second = await counted();
      check(s, 'a second later the plate has counted on, and what is scrolled on it is the thing it was', /^Needs you \d+s$/.test(first.time) && second.time !== first.time && second.was === true, [first, second]);
      await click(mid(ever));
      const got = await soonest(lasting);
      const decision = got[0] === 200 ? JSON.parse(got[1]).hookSpecificOutput.decision : null;
      check(s, 'and it answers yes, with that rule', Boolean(decision) && decision.behavior === 'allow' && JSON.stringify(decision.updatedPermissions) === JSON.stringify([rule]), got);
      await wait(400);
    } else lasting.req.destroy();
    // answered in the session's own window, the hook is dropped
    const dropped = ask(bash('npm run other'));
    await wait(300);
    dropped.req.destroy();
    await wait(300);
    s = await snap('5-ask-dropped');
    check(s, 'answered elsewhere, the buttons have gone', !row(s, 'delta').yes && !/Allow/.test(row(s, 'delta').text), s.page.rows);
    // neither a question nor a script is kept waiting
    const question = await soonest(ask({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?' }] } }));
    check('5-ask', 'a question is not held', question[0] === 204 && question[1] === '', question);
    await event(d, 'PostToolUse', { tool_name: 'AskUserQuestion' });
    list('sdk-cli');
    await wait(1100);
    const script = await soonest(ask(bash('npm run deploy')));
    check('5-ask', 'a script (claude -p) is not held', script[0] === 204 && script[1] === '', script);
    fs.unlinkSync(listed);
    await event(d, 'SessionEnd', { reason: 'other' });

    // 6. one is granted and finishes; the other's turn ends in an error
    await event(b, 'PostToolUse', { tool_name: 'Bash' });
    await off();
    await event(b, 'Stop', { background_tasks: [] });
    await event(a, 'StopFailure', { error: 'rate_limit' });
    await wait(300);
    s = await snap('6-failed-rest');
    check(s, 'an error turns the lamp red, and says so', lit(s) === 'failed' && s.page.word === 'Stopped', [s.page.classes, s.page.word]);
    if (api.canNotify) check(s, 'and is notified, while a short turn that finished is not', api.toasts().join() === `${a.session_id}:done`, api.toasts());
    api.setPointer(lamp);
    await wait(1300);
    s = await snap('6-failed-open');
    check(s, 'the row says why, and ends with that it stopped', /^rate limit$/i.test(row(s, 'alpha').doing) && row(s, 'alpha').is === 'failed' && row(s, 'alpha').end === 'Stopped just now', s.page.rows);
    painted(s, 'the mark of the one that stopped', row(s, 'alpha').dot.x + row(s, 'alpha').dot.w / 2, row(s, 'alpha').dot.y + row(s, 'alpha').dot.h / 2, 'red');
    check(s, 'the one that finished says so, with what it was asked, its name heavy until it has been looked at', row(s, 'beta').end === 'Finished just now' && row(s, 'beta').doing === 'go' && row(s, 'beta').heavy === true && row(s, 'beta').unread === true, row(s, 'beta'));
    await off();
    s = await snap('6-seen-rest');
    check(s, 'nothing moves while Claude is idle', s.page.moving.length === 0, s.page.moving);
    check(s, 'once seen, the lamp is green and says nothing', lit(s) === 'ready' && !s.page.word, [s.page.classes, s.page.word]);
    painted(s, 'the light', lamp.x, lamp.y, 'green');
    painted(s, 'the housing between the light and the dial', lamp.x, lamp.y - 10 * s.main.scale, 'shell');
    check(s, 'and the notification has gone', api.toasts().length === 0, api.toasts());

    const offered = api.menuLabels(b.session_id);
    check('6-removed', 'a right-click on a session offers only what concerns it', offered[0] === 'Go to its window' && offered[offered.length - 1] === 'Remove from the list' && offered.includes('Copy the command to resume it') && !offered.includes('Quit'), offered);
    const tray = api.menuLabels();
    check('6-removed', "the tray's menu lists the sessions, with what each is doing", tray.includes('alpha \u00b7 ready') && tray.includes('beta \u00b7 ready') && tray.includes('Snooze notifications') && tray.includes('Quit'), tray);
    // A request that was waiting before the panel was opened, and is the one
    // nearest the lamp: in a bottom corner its buttons are level with the
    // lamp, and the one at the lamp's side lies where the housing is at rest,
    // with what it says beside the lamp. That housing is what the widget is
    // dragged by, and left there it would take the button's clicks. And the
    // panel opens out of the lamp, over a quarter of a second: until it has,
    // and for a moment after, a button takes no click, so that one already on
    // its way to the lamp answers nothing.
    {
      const e = session('eta');
      list('cli', e);
      await wait(1100);
      await event(e, 'UserPromptSubmit', { prompt: 'go' });
      const held = ask(bash('npm run deploy'), e);
      await wait(400);
      const from = Date.now();
      api.setPointer(lamp);
      await wait(400);
      const no = await inPage(`(() => { const b = document.querySelector('.row[data-id="${e.session_id}"] .act.no'); if (!b || !b.getClientRects().length) return null; const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
      check('6-ask-opening', 'opened onto a request, the panel has its buttons', Boolean(no), no);
      if (no) {
        // (the panel began to open a tenth of a second after the pointer came)
        await wait(Math.max(0, from + 760 - Date.now()));
        const after = Date.now() - from;
        await click(mid(no));
        const early = await soonest(held);
        // (on a computer too slow to click in time, there is nothing to be said of it)
        if (after < 900) check('6-ask-opening', 'a button takes no click until the panel has been open for a moment: one three quarters of a second after the pointer came to the lamp does nothing', early === 'still waiting', [after, early]);
        else api.note(`the click on a button of a panel still opening came ${after}ms after the pointer, too late to say anything of it`);
        s = await snap('6-ask-opened');
        const asking = s.page.rows[0];
        const housing = s.page.rest;
        check(s, 'the one that asks is nearest the lamp, its buttons level with the lamp', asking.name === 'eta' && Boolean(asking.no) && near(mid(asking.no).y, mid(s.page.lamp).y, 2 * s.main.scale), [asking, s.page.lamp]);
        check(s, "the button at the lamp's side lies where the housing is at rest, and the housing is not there to take its clicks", Boolean(asking.no) && asking.no.x < housing.x + housing.w && housing.x < asking.no.x + asking.no.w && asking.no.y < housing.y + housing.h && housing.y < asking.no.y + asking.no.h && housing.there === false, [asking.no, housing]);
        if (early === 'still waiting') await click(mid(no));
        const got = await soonest(held);
        check(s, 'and a moment later the button gives its answer', got[0] === 200 && JSON.parse(got[1]).hookSpecificOutput.decision.behavior === 'deny', got);
      }
      if ((await soonest(held)) === 'still waiting') held.req.destroy();
      fs.unlinkSync(listed);
      await event(e, 'SessionEnd', { reason: 'other' });
      await off();
    }
    // The lamp's end of the panel is where the day's work is asked for. But
    // the panel opens with the pointer there, and the plate must not jump out
    // at it then: the foot is nothing to the pointer until the pointer has
    // been off it once.
    api.setPointer(lamp);
    await wait(700);
    s = await snap('6-foot-open');
    check(s, 'opened with the pointer on it, the foot shows nothing', s.page.open && !s.page.foot.armed && !s.page.foot.hot && s.page.plate === null, [s.page.foot, s.page.plate]);
    check(s, 'a session that is ready says what it was last asked, and for how long it has been ready', row(s, 'beta').doing === 'go' && /^Ready (just now|\d+m)$/.test(row(s, 'beta').end) && row(s, 'beta').heavy === false, row(s, 'beta'));
    const [nearest, next] = s.page.rows;
    api.setPointer(mid(nearest.box));
    await wait(400);
    s = await snap('6-off-the-foot');
    check(s, 'the pointer off it once, onto a session, and the foot is armed', s.page.foot.armed && s.page.rows[0].hot && (s.page.plate || '').startsWith(`${nearest.name} `), [s.page.foot, s.page.plate]);
    api.setPointer(mid(s.page.footBox));
    await wait(500);
    s = await snap('6-today');
    check(s, "back on it, the plate is the day's: first, since the lamp is what the pointer is on and nothing on it says so, what its ring shows", /^Today The ring on the lamp shows Claude\u2019s week, 61% used\. /.test(s.page.plate || ''), s.page.plate);
    check(s, "then the day's work, and the week's", /Used\. Turns finished \d+ Time worked .* Waited for you \d+ times, \S+ in all Stopped on an error 1 .*Last 7 days Turns finished \d+ /i.test(s.page.plate || ''), s.page.plate);
    check(s, 'and where the tokens went', /By project, 7 days alpha /.test(s.page.plate || ''), s.page.plate);
    check(s, 'nothing on it is cut short', s.page.cut.length === 0, s.page.cut);
    check(s, 'and no two figures on a line of it touch', s.page.close.length === 0, s.page.close);
    painted(s, 'the foot under the pointer', s.page.footBox.x + 10 * s.main.scale, s.page.footBox.y + 10 * s.main.scale, 'hot');
    dial(s, 'the lamp on its lit foot', 61, 'amber');
    beside(s, "the day's plate", s.page.footBox);
    // The way to a plate is sideways, across whatever lies between. From the
    // lamp's end it runs along the sessions, and whoever leaves the lamp is
    // after those: the plate is the session's at once. But from a session to
    // its own plate the pointer crosses the session above and the usage, which
    // are not what it is after, and the plate is still that session's when it
    // gets there; and so it is across the gap between the two, which is nothing.
    if (s.page.plateBox && next) {
      const from = { x: Math.round(nearest.box.x + nearest.box.w * 0.6), y: mid(nearest.box).y };
      let way = await walk(mid(s.page.footBox), from, 6);
      check('6-from-the-foot', "from the lamp's end along a session, the plate is that session's at once", way[way.length - 1].over === nearest.id && way[way.length - 1].plate === nearest.name, way);
      await wait(300);
      s = await snap('6-from-the-foot');
      beside(s, 'the plate of the session nearest the lamp', nearest.box);
      const to = s.page.plateBox ? { x: Math.round(s.page.plateBox.x + s.page.plateBox.w / 2), y: Math.round(s.page.plateBox.y + 14 * s.main.scale) } : from;
      way = await walk(from, to, 14);
      const crossed = (w) => w.over && w.over !== nearest.id && w.over !== 'plate';
      check(s, 'the way from a session to its plate crosses another session or the usage', way.some(crossed) && way[way.length - 1].over === 'plate', way.map((w) => w.over));
      check(s, "and the plate is that session's all the way", way.every((w) => w.plate === nearest.name), way.map((w) => w.plate));
      await wait(700);
      s = await snap('6-on-plate');
      check(s, 'the pointer can cross to the plate and read it', s.page.open && (s.page.plate || '').startsWith(`${nearest.name} `) && s.page.rows[0].hot, [s.page.open, s.page.plate]);
      // but stopped on the way, on something else, it is that it is shown
      api.setPointer(from);
      await wait(400);
      const stop = way.findIndex(crossed) + 1;
      if (stop) {
        const on = way[stop - 1].over;
        const short = await walk(from, to, 14, stop);
        check('6-stopped-short', "stopped short of it, the plate is still the first session's for a moment", short[short.length - 1].over === on && short[short.length - 1].plate === nearest.name, short);
        await wait(600);
        s = await snap('6-stopped-short');
        const rested = s.page.rows.find((r) => r.id === on);
        check(s, 'and then it is what the pointer stopped on that is shown', on === 'usage' ? /^Claude /.test(s.page.plate || '') && s.page.heads[0].hot : Boolean(rested) && rested.hot && (s.page.plate || '').startsWith(`${rested.name} `), [on, s.page.plate]);
      }
      api.setPointer(mid(s.page.heads[0].box));
      await wait(900);
      s = await snap('6-on-usage');
      check(s, 'and resting on the usage, it is the usage it shows', /^Claude /.test(s.page.plate || '') && s.page.heads[0].hot, [s.page.plate, s.page.heads]);
    }
    // A session is taken off with the word Hide, which the end of its row
    // gives way to under the pointer. On its way out of the lamp's corner the
    // pointer crosses the ends of the rows, so the word does nothing until it
    // has been there a moment. The panel stays open, the row keeps its place
    // and says so, and a click takes it back.
    await off();
    api.setPointer(lamp);
    await wait(500);
    s = await snap('6-open');
    const at = row(s, 'beta').box;
    const other = row(s, 'alpha').box;
    const hide = mid(row(s, 'beta').drop);
    check(s, 'a row ends with how its session stands, and says in words what Delete does', /^Ready /.test(row(s, 'beta').end) && row(s, 'beta').keys === 'Delete hides it from the list', row(s, 'beta'));
    api.setPointer(hide);
    await click(hide);
    s = await snap('6-hide-too-soon');
    {
      const { end, hot, drop, endBox } = row(s, 'beta');
      check(s, 'under the pointer the end of the row gives way to Hide, in its own place and width', end === 'Hide' && hot === true && near(drop.x, endBox.x, 0.5) && near(drop.w, endBox.w, 0.5) && near(row(s, 'beta').box.w, at.w, 0.5), row(s, 'beta'));
    }
    check(s, 'a Hide that has only just come under the pointer does nothing', row(s, 'beta').gone === false && s.page.rows.length === 2 && s.page.open, s.page.rows);
    check(s, 'and what the end of the row said is still said in words', /^beta, ready /.test(row(s, 'beta').label || ''), row(s, 'beta').label);
    await wait(400);
    await click(hide);
    s = await snap('6-removed');
    check(s, 'there a moment, it takes the session off the widget, and its row says so', row(s, 'beta').gone === true && row(s, 'beta').doing === 'Hidden until used again. Click to undo', s.page.rows);
    check(s, 'the panel is still open, and nothing in it has moved', s.page.open && row(s, 'alpha').box.y === other.y && row(s, 'beta').box.y === at.y, s.page.rows);
    await click({ x: Math.round(at.x + at.w / 2), y: Math.round(at.y + at.h / 2) });
    s = await snap('6-undone');
    check(s, 'a click has taken that back', row(s, 'beta').gone === false && s.page.rows.length === 2, s.page.rows);
    // A menu is up, and the pointer has left the panel to reach it: the panel
    // waits for it, and shuts once the menu has gone and the pointer is away.
    api.openMenu(b.session_id);
    await wait(300);
    api.setPointer(null);
    await wait(700);
    s = await snap('6-menu');
    check(s, 'the panel stays open while a menu is up', s.page.open, s.main.live);
    api.closeMenu();
    await wait(300);
    await off();
    s = await snap('6-menu-gone');
    check(s, 'and shuts after it', !s.page.open, s.main.live);
    // Taken off again, it stays off through the tail of what it was doing, and
    // comes back when it is given a new prompt.
    api.setPointer(lamp);
    await wait(500);
    const there = mid(row(await snap('6-open-again'), 'beta').drop);
    api.setPointer(there);
    await wait(700);
    await click(there);
    await off();
    await event(b, 'Notification', { notification_type: 'idle_prompt' });
    await event(b, 'Stop', { background_tasks: [] });
    await wait(200);
    s = await snap('6-gone');
    check(s, 'the panel shut, it has gone, and it stays off', s.page.rows.length === 1 && s.page.rows[0].name === 'alpha', s.page.rows);
    await event(b, 'UserPromptSubmit', { prompt: 'again' });
    await wait(200);
    s = await snap('6-back');
    check(s, 'it is back when it is put to use', s.page.rows.length === 2, s.page.rows);

    // 7. More sessions than there is room for, all finished. To open the panel
    // on the word that says so is to have seen all of them; of turns that
    // finish while it is open, only those that have been in view count as
    // seen. And the rows meet and do not overlap, whichever the pointer is on.
    const many = Array.from({ length: 14 }, (_, i) => session(`many-${i}`));
    const finish = async () => {
      for (const m of many) {
        await event(m, 'UserPromptSubmit', { prompt: 'go' });
        await event(m, 'Stop', { background_tasks: [] });
      }
    };
    await finish();
    await event(b, 'Stop', { background_tasks: [] });
    await wait(300);
    s = await snap('7-many-rest');
    check(s, 'fifteen finished turns', s.page.word === '15 finished', s.page.word);
    {
      // The panel opened on that word, by the pointer, and shut again sooner
      // than a row has to be in view to count (renderer/page.js: SEEN_MS).
      // While it is open the rows are as they stood, though main has been told.
      const glance = openFor();
      api.setPointer(lamp);
      await wait(300);
      const [open, marked] = await inPage("[expanded, document.querySelectorAll('#list .row.unread').length]");
      const told = api.state().unread;
      await off(500);
      const lasted = await glance;
      s = await snap('7-many-glanced');
      const hidden = s.page.list ? s.page.rows.filter((r) => !(r.box.y >= s.page.list.y - 2 && r.box.y + r.box.h <= s.page.list.y + s.page.list.h + 2)).length : 0;
      check(s, 'the panel was opened on the word, and shut again sooner than a row has to be in view to count as seen', open === true && lasted !== null && lasted < 800, [open, lasted]);
      check(s, 'while it was open all fifteen were still shown as finished, though main had been told they were seen', marked === 15 && told === 0, [marked, told]);
      check(s, 'shut again, the word has gone: the lamp is green with nothing beside it', lit(s) === 'ready' && !s.page.word && s.main.unread === 0, [s.page.classes, s.page.word, s.main.unread]);
      painted(s, 'the light', lamp.x, lamp.y, 'green');
      check(s, 'and none of them is marked any more, those whose rows were out of sight among them', s.page.rows.length === 16 && s.page.rows.every((r) => !r.unread) && hidden > 0, [s.page.rows.map((r) => r.unread), hidden]);
    }
    api.setPointer(lamp);
    await wait(500);
    // One to a row, all the same size, none over another; and laid out from
    // the lamp outward, so the first is the one nearest it.
    const meet = (at) => {
      const list = at.page.rows.map((r) => r.box);
      const over = (p, q) => p.x < q.x + q.w - 0.5 && q.x < p.x + p.w - 0.5 && p.y < q.y + q.h - 0.5 && q.y < p.y + p.h - 0.5;
      check(at, 'no session lies over another', list.every((p, i) => list.every((q, j) => i >= j || !over(p, q))), list);
      check(at, 'they are all the same size, one to a row', new Set(list.map((r) => `${Math.round(r.w)}x${Math.round(r.h)}`)).size === 1 && new Set(list.map((r) => Math.round(r.x))).size === 1 && near(list[0].h, CELL * at.main.scale), list.map((r) => [r.x, r.w, r.h]));
      check(at, 'their names in one column, no wider than the widest of them', new Set(at.page.rows.map((r) => Math.round(r.about.x))).size === 1, at.page.rows.map((r) => r.about.x));
      const centre = mid(at.page.lamp);
      const far = (r) => Math.hypot(r.x + r.w / 2 - centre.x, r.y + r.h / 2 - centre.y);
      check(at, 'and the most urgent is the one nearest the lamp, the rest going outward in their order', list.every((r) => far(list[0]) <= far(r) + 0.5) && list.every((r, i) => !i || far(r) > far(list[i - 1])), list.map(far));
    };
    s = await snap('7-many-open');
    meet(s);
    check(s, 'the panel keeps inside the window, and to its most', s.page.panelBox.y >= 0 && s.page.panelBox.h <= s.page.inner.h && s.page.panelBox.h <= 440 * s.main.scale + 0.5, s.page.panelBox);
    check(s, 'the rest can be scrolled to, and a mark says where in the list this is', s.page.list.tall > s.page.list.shown && s.page.thumb === true, [s.page.list, s.page.thumb]);
    check(s, 'the opened lamp has a light for every one of them, in sight or not', s.page.lights.length === 16 && s.page.lightsShown, s.page.lights);
    const inView = s.page.rows.filter((r) => r.box.y >= s.page.list.y - 2 && r.box.y + r.box.h <= s.page.list.y + s.page.list.h + 2);
    check(s, 'it opens on the most urgent', inView.includes(s.page.rows[0]), s.page.rows.map((r) => Math.round(r.box.y)));
    // (to the pixel, give or take the rounding of a widget that is not at its own size)
    const margin = 1.5 * s.main.scale;
    check(s, 'whole rows only', s.page.rows.every((r) => inView.includes(r) || r.box.y + r.box.h <= s.page.list.y + margin || r.box.y >= s.page.list.y + s.page.list.h - margin), [inView.length, s.page.list]);
    api.setPointer(mid(inView[1].box));
    await wait(700);
    s = await snap('7-many-hot');
    check(s, 'only the row under the pointer is marked', s.page.rows.filter((r) => r.hot).length === 1, s.page.rows.filter((r) => r.hot));
    meet(s);
    // Turns that finish while the panel is open are another matter: they are
    // not what it was opened on, and only those whose rows have been in view
    // count as seen. All fourteen finish again under the open panel. (The
    // pointer is on the list, so no row changes places meanwhile: the ones in
    // view are the ones that were.)
    await finish();
    await wait(1100);
    await off();
    s = await snap('7-many-left');
    const looked = inView.filter((r) => /^many-/.test(r.name)).length;
    check(s, 'of the turns that finished while the panel was open, the ones never in view are still marked', looked > 0 && looked < 14 && s.page.word === `${14 - looked} finished` && s.main.unread === 14 - looked, [s.page.word, looked, s.main.unread]);
    // Scrolled, the list stays where it was put: it is drawn again every
    // second, and that must not send it back to its start.
    const byTray = opening();
    api.toggle();
    const many16 = await byTray;
    // (opened from the tray icon it is the same as under the pointer, and with sixteen lights as with two)
    check('7-many-scrolled', 'opened from the tray, the one light divides into all sixteen: part-way they are one body, none of them in its place yet', many16.some((f) => f.joined && f.lights.length === 16 && f.lights.every((l, i) => out(l) > 0.5 && out(l) < out(G.lights(16)[i]) - 0.5)), many16.map((f) => [f.joined, f.lights.length]));
    divided(await snap('7-many-divided'), 'the lamp, opened on sixteen');
    const inList = (js) => inPage(`(() => { const l = document.getElementById('list'); ${js} })()`);
    await inList("l.scrollTop = getComputedStyle(l).flexDirection === 'column-reverse' ? -56 : 56;");
    const put = await inList('return l.scrollTop;');
    await wait(2200);
    const kept = await inList('return l.scrollTop;');
    check('7-many-scrolled', 'a list that has been scrolled stays where it was put', put !== 0 && kept === put, [put, kept]);
    api.toggle();
    await wait(500);
    // (that was the panel opened on the word again, from the tray icon this time)
    const left = [await inPage("document.getElementById('word').textContent"), api.state().unread];
    check('7-many-scrolled', 'opened from the tray icon on the word and shut, the word has gone as it does under the pointer', left[0] === '' && left[1] === 0, left);
    // Where nothing may move, the lights are in their places from the first frame.
    await motion(false);
    await wait(100);
    const standing = opening(300);
    api.toggle();
    const stood = await standing;
    s = await snap('7-many-still');
    check(s, 'with motion turned off the lights are in their places at once, and nothing ever joins them', stood.length > 0 && stood.every((f) => !f.joined && placed(f.lights)), stood.slice(0, 2));
    divided(s, 'the lamp, opened where nothing may move');
    api.toggle();
    await wait(300);
    await motion(true);
    await wait(100);
    // Shut in the middle of dividing, the lights are at once as they would
    // have ended; and opened again straight away, they divide from the start.
    api.toggle();
    await wait(130);
    const midway = await inPage("Boolean(document.querySelector('#lights .join'))");
    api.toggle();
    await wait(50);
    s = await snap('7-many-cut');
    check(s, 'shut in the middle of dividing, the lamp has its one light again and the others are as they would have ended', midway && !s.page.lightsShown && s.page.light.shown, [midway, s.page.lightsShown, s.page.light]);
    divided(s, 'the lamp, shut in the middle of dividing');
    const reopening = opening();
    api.toggle();
    const anew = await reopening;
    s = await snap('7-many-again');
    check(s, 'opened again at once, it divides from the start', anew.length > 0 && anew[0].lights.every((l) => out(l) < 0.2) && anew.some((f) => f.joined), anew.slice(0, 2).map((f) => [f.joined, ...f.lights.map((l) => Math.round(out(l) * 100) / 100)]));
    divided(s, 'the lamp, opened again');
    api.toggle();
    await wait(500);
    for (const m of many) await event(m, 'SessionEnd', { reason: 'other' });

    // 8. the tray icon opens it for the keyboard; Esc shuts it
    await keyboard(true);
    api.toggle();
    await wait(400);
    s = await snap('8-pinned');
    check(s, 'it is open and held open', s.page.open && s.main.live.pinned === true, s.main.live);
    check(s, 'with the keyboard on the most urgent session', Boolean(s.page.focus) && s.page.focus.of === s.page.rows[0].id && /\brow\b/.test(s.page.focus.is), s.page.focus);
    check(s, 'opened this way the pointer is elsewhere, and the foot is armed from the start', s.page.foot.armed === true, s.page.foot);
    // Up and Down go through the usage, the sessions and the lamp in the order
    // they lie on the screen: here the lamp is at the bottom, with the most
    // urgent session next above it. Whatever the keyboard is on is lit, and
    // has its plate, as under the pointer.
    {
      const [lower, upper] = s.page.rows;
      const went = [];
      await key('Down');
      went.push(await keyboardOn());
      s = await snap('8-keys-foot');
      check(s, "Down from the session nearest the lamp is the lamp's end, with the day's plate", Boolean(s.page.focus) && s.page.focus.id === 'foot' && s.page.foot.hot && /^Today /.test(s.page.plate || ''), [s.page.focus, s.page.plate]);
      for (let i = 0; i < 4; i++) {
        await key('Up');
        went.push(await keyboardOn());
      }
      s = await snap('8-keys-usage');
      check(s, 'Up goes back through the sessions to the usage, in the order they lie, and stops there', went.join() === ['foot', lower.id, upper.id, 'usage claude', 'usage claude'].join(), went);
      check(s, "on an agent's usage, the plate is its usage", s.page.heads[0].hot && /^Claude /.test(s.page.plate || ''), [s.page.heads, s.page.plate]);
      // An agent that is turned off in the settings loses its figures, with
      // the panel as it is. (Stood in for here by the page being without them
      // for a moment: the run has no agent to turn off.) The keyboard was on
      // them, and is then on what is next to where they were.
      const heir = await inPage(`(() => { const kept = usage; usage = { providers: [] }; render(); const on = document.activeElement; usage = kept; render(); return on && on.dataset.id; })()`);
      check(s, 'figures that go from under the keyboard leave it on the session next to where they were', heir === upper.id && (await keyboardOn()) === upper.id, heir);
      await key('Up');
      await key('Down');
      s = await snap('8-keys-row');
      const under = s.page.rows.find((r) => r.id === upper.id) || NO_ROW;
      check(s, 'Down comes back to a session, which is lit, ends with Hide, and has its plate', Boolean(s.page.focus) && s.page.focus.of === upper.id && under.hot === true && under.end === 'Hide' && (s.page.plate || '').startsWith(`${upper.name} `), [s.page.focus, under, s.page.plate]);
      await key('Delete');
      s = await snap('8-keys-hidden');
      check(s, 'Delete hides the session the keyboard is on, as the word does', (s.page.rows.find((r) => r.id === upper.id) || NO_ROW).gone === true && s.page.open, s.page.rows);
      await key('Enter');
      s = await snap('8-keys-undone');
      check(s, 'and Enter takes that back', (s.page.rows.find((r) => r.id === upper.id) || { gone: true }).gone === false && s.page.rows.length === 2, s.page.rows);
      // One that is asking is hidden by the same key from one of its buttons,
      // and the buttons go with it: the keyboard stays on its row, which is
      // what takes it back. (It came while the keyboard was on the list, so
      // its row is at the far end, next above the one the keyboard is on.)
      const t = session('theta');
      list('cli', t);
      await wait(1100);
      await event(t, 'UserPromptSubmit', { prompt: 'go' });
      const held = ask(bash('npm run deploy'), t);
      await wait(400);
      await key('Up');
      await key('Tab');
      const button = await keyboardOn();
      await key('Delete');
      s = await snap('8-keys-asking-hidden');
      const hidden = s.page.rows.find((r) => r.id === t.session_id) || NO_ROW;
      check(s, 'Delete on a button of one that is asking hides it, and the keyboard is on its row', button === 'act yes' && hidden.gone === true && !hidden.yes && Boolean(s.page.focus) && s.page.focus.of === t.session_id && /\brow\b/.test(s.page.focus.is), [button, hidden.gone, s.page.focus]);
      await key('Enter');
      s = await snap('8-keys-asking-undone');
      check(s, 'where Enter takes that back too', (s.page.rows.find((r) => r.id === t.session_id) || { gone: true }).gone === false, s.page.rows);
      if ((await soonest(held)) === 'still waiting') held.req.destroy();
      fs.unlinkSync(listed);
      await event(t, 'SessionEnd', { reason: 'other' });
      await wait(300);
    }
    api.win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await wait(400);
    s = await snap('8-shut');
    check(s, 'Esc has shut it', !s.page.open && s.main.live.open === false && s.page.inert === true, s.main.live);
    await keyboard(false);

    // The shortcut. With nobody waiting it opens the panel; with somebody, it
    // goes to their window: on Windows, a real console with a real program in it.
    api.jump();
    await wait(400);
    s = await snap('8-jump-nobody');
    // (a panel opened for the keyboard shuts when it cannot have it, and a run
    // started from behind another program's window is not given it)
    if (s.main.focused || s.page.open) check(s, 'with nobody waiting the shortcut opens the panel', s.page.open && s.main.live.pinned === true, s.main.live);
    else api.note('the window was not given the keyboard, so the shortcut opening the panel was not looked at');
    api.jump();
    await wait(400);
    const c = session('gamma');
    await event(c, 'UserPromptSubmit', { prompt: 'go' });
    await event(c, 'PermissionRequest', bash('npm publish'));
    api.jump();
    await wait(500);
    s = await snap('8-jump-no-window');
    check(s, 'with no window to be found, the row says so', /could not be found/.test(row(s, 'gamma').doing), s.page.rows);
    api.jump();
    await wait(400);
    if (process.platform === 'win32') {
      check('8-jump', 'Windows can be asked about its windows', api.desk.available, api.desk.error);
      const opened = await openConsole('telltale-smoke');
      await wait(700);
      const { pid } = opened;
      const hwnd = api.desk.find({ pid, folder: null });
      const title = (api.desk.windows().find((w) => w.hwnd === hwnd) || {}).title;
      if (!title) {
        const list = api.desk.processes();
        const line = lineage(pid, list);
        api.note(`the console: ${JSON.stringify({ pid, known: list.has(pid), console: api.desk.consoleOf(pid), line: line.map((p) => list.get(p).name), windows: api.desk.windows().filter((w) => line.includes(w.pid) || /telltale-smoke/.test(w.title)) })}`);
      }
      check('8-jump', 'a console is found from the program in it', /telltale-smoke/.test(title || ''), [pid, title || null]);
      check('8-jump', 'and brought forward', api.desk.focus({ pid }) === 'sure');
      await wait(300);
      api.note(`in front after the jump: ${api.desk.inFront({ pid })}`);
      opened.close();
    }
    await event(c, 'SessionEnd', { reason: 'other' });
    if ((await snap('8-jump-done')).page.open) api.toggle();
    await wait(300);

    // 9. dragged to the opposite corner of the screen: the panel turns round
    const before = s.main;
    const area = api.workArea();
    const inset = Math.round(34 * s.main.scale);
    const drop = { x: area.x + inset + 40, y: area.y + inset + 30 };
    api.moveTo({ x: drop.x - s.main.size.width + inset, y: drop.y - s.main.size.height + inset });
    await wait(500);
    s = await snap('9-top-left-rest');
    check(s, 'the lamp started bottom-right', before.corner === 'br', before.corner);
    check(s, 'the corner is now top-left', s.main.corner === 'tl' && s.page.classes.includes('t') && s.page.classes.includes('l'), s.main.corner);
    check(s, 'the window is on screen', s.main.bounds.x >= area.x && s.main.bounds.y >= area.y, s.main.bounds);
    check(s, 'the lamp is where it was let go', Math.abs(s.main.lamp.x - drop.x) <= 1 && Math.abs(s.main.lamp.y - drop.y) <= 1, [s.main.lamp, drop]);
    const here = mid(s.page.lamp); // the resting lamp, in this corner
    api.setPointer(here);
    await wait(500);
    s = await snap('9-top-left-open');
    check(s, 'the panel opens downwards', s.page.open && s.page.usageBox.y > s.page.lamp.y, s.page.usageBox);
    check(s, 'with the lamp in its own corner of it', Math.abs(mid(s.page.lamp).x - s.page.panelBox.x - 30 * s.main.scale) <= 1 && Math.abs(mid(s.page.lamp).y - s.page.panelBox.y - 30 * s.main.scale) <= 1, [s.page.lamp, s.page.panelBox]);
    check(s, 'the sessions run downwards from the lamp, the most urgent level with it', s.page.rows.length === 2 && s.page.rows[0].box.y < s.page.rows[1].box.y && near(mid(s.page.rows[0].box).y, mid(s.page.lamp).y) && s.page.rows[0].box.x > s.page.footBox.x + s.page.footBox.w - 1, [s.page.rows.map((r) => r.box), s.page.lamp]);
    dial(s, 'the opened lamp, in this corner', 61, 'amber');
    // here the lamp's end is at the top left, and the plate stands to the right of the panel
    api.setPointer(mid(s.page.rows[0].box));
    await wait(300);
    api.setPointer(mid(s.page.footBox));
    await wait(500);
    s = await snap('9-top-left-today');
    check(s, "the day's plate is asked for at the lamp's end here too", /^Today /.test(s.page.plate || '') && s.page.foot.hot, s.page.plate);
    beside(s, "the day's plate, in a top left corner", s.page.footBox);
    // and here the lamp is at the top, so Up and Down go the other way round
    await off();
    await keyboard(true);
    api.toggle();
    await wait(400);
    {
      const [upper, lower] = (await snap('9-keys')).page.rows;
      const went = [await keyboardOn()];
      for (const to of ['Up', 'Up', 'Down', 'Down', 'Down', 'Down']) {
        await key(to);
        went.push(await keyboardOn());
      }
      s = await snap('9-keys-usage');
      check(s, 'in a top corner Up from the most urgent session is the lamp, and Down goes through the sessions to the usage', went.join() === [upper.id, 'foot', 'foot', upper.id, lower.id, 'usage claude', 'usage claude'].join(), went);
      beside(s, 'the plate the keyboard asked for', s.page.heads[0].box);
    }
    api.win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await wait(400);
    await keyboard(false);

    // With the computer's own mouse, on a build machine, or on any computer
    // nobody is at (mayUseMouse): what a click and a drag do when they
    // come by way of Windows. It is done here, in the corner the widget has
    // been moved to, and not in the one it starts in: a computer that has a
    // widget of the user's own has it in the usual corner, and the mouse is
    // not to be put on that one. A plain window lies beneath all the screen
    // meanwhile, so that a click that misses the widget lands on nothing of
    // the user's.
    if (process.platform === 'win32' && mayUseMouse(process.env)) {
      const mouse = realMouse(api.win);
      const k = s.main.scale;
      const inner = s.page.inner;
      const below = await openBeneath(api.win, area);
      // on the window and on nothing in it: its far corner from the lamp
      const away = { x: inner.w - 20, y: inner.h - 20 };
      api.followCursor(true);
      // a click, with clicks let through an idle lamp and without
      for (const through of [false, true]) {
        const name = `9-mouse${through ? '-through' : ''}`;
        api.clickThrough(through);
        await mouse.move(away);
        await wait(600);
        await mouse.move(here);
        await wait(900);
        s = await snap(`${name}-open`);
        check(s, 'the panel opens for it', s.page.open && row(s, 'beta').box.h > 0, s.main.live);
        const r = row(s, 'beta');
        await mouse.move(mid(r.drop));
        await mouse.press();
        s = await snap(`${name}-too-soon`);
        check(s, 'a click on Hide the moment the pointer is on it does nothing', row(s, 'beta').gone === false && row(s, 'beta').end === 'Hide' && s.page.open, s.page.rows);
        await mouse.press();
        s = await snap(`${name}-removed`);
        check(s, 'and one a moment later takes the session off', row(s, 'beta').gone === true && s.page.open, s.page.rows);
        await mouse.move(mid(r.box));
        await mouse.press();
        s = await snap(`${name}-undone`);
        check(s, 'and a click takes that back', row(s, 'beta').gone === false, s.page.rows);
        await mouse.press('right');
        check(s, 'a right-click on a session has its menu', (api.menuItems() || []).includes('Remove from the list') && !(api.menuItems() || []).includes('Quit'), api.menuItems());
        api.closeMenu();
        await wait(400);
        await mouse.move(mid(s.page.footBox));
        await mouse.press('right');
        check(s, "and one on the lamp has the widget's", (api.menuItems() || []).includes('Quit'), api.menuItems());
        api.closeMenu();
        await wait(400);
      }

      // Ctrl and minus, with the keyboard on the panel, leave the page at its
      // own size: zoomed, it is not where the pointer is looked for.
      await mouse.move(away);
      await wait(600);
      await mouse.move(here);
      await wait(900);
      await mouse.move(mid(s.page.footBox));
      await mouse.press();
      const has = await inPage('document.hasFocus()');
      // (the keys go to whichever window has the keyboard: without it they
      // would be somebody else's, and are not pressed)
      if (has) {
        await mouse.ctrl(0xbd);
        await mouse.ctrl(0xbd);
      }
      s = await snap('9-ctrl-minus');
      check(s, 'the panel has the keyboard', has === true, has);
      check(s, 'Ctrl and minus do not zoom the page', s.page.inner.w === s.main.bounds.width, [s.page.inner, s.main.bounds]);
      api.win.webContents.setZoomLevel(0);

      // Beside the lamp the window is empty, and the mouse belongs to whatever
      // is beneath: when the panel has just shut, and after news that changes
      // nothing on the widget, so that it is not drawn again.
      const empty = { x: inner.w - 100, y: inner.h - 100 };
      const reaches = async (name, when) => {
        // (whatever has been given the keyboard since is over it again)
        below.raise();
        await wait(150);
        await mouse.move(empty);
        await mouse.press();
        await mouse.scroll();
        const took = await below.took();
        const shows = (at, colour) => below.onScreen(at).every((c, i) => Math.abs(c - colour[i]) <= 10);
        const housing = { x: here.x, y: here.y - 10 * k };
        check(name, `${when}, the lamp is on the screen`, shows(housing, s.colours.shell), below.onScreen(housing));
        check(name, `${when}, the window beneath shows beside it`, shows(empty, below.colour), below.onScreen(empty));
        // (what is in front where it does not, for whoever reads the run)
        if (!shows(empty, below.colour)) api.note(`in front, ${name}, ${when}: ${JSON.stringify(api.desk.windows().filter((w) => w.visible).slice(0, 6).map((w) => ({ title: String(w.title || '').slice(0, 40), cls: w.cls, ours: w.pid === process.pid, topmost: Boolean(w.topmost) })))}`);
        check(name, `${when}, a click beside the lamp reaches the window beneath`, took.clicks === 1, took);
        check(name, `${when}, and so does the wheel`, took.wheels >= 1, took);
      };
      for (const through of [false, true]) {
        const name = `9-beneath${through ? '-through' : ''}`;
        api.clickThrough(through);
        await mouse.move(here);
        await wait(900);
        await mouse.move(empty);
        await wait(900);
        await reaches(name, 'with the panel shut again');
        await event(a, 'Notification', { notification_type: 'idle_prompt' });
        await wait(300);
        await reaches(name, 'after news that changes nothing');
      }
      api.clickThrough(false);
      await wait(300);
      await reaches('9-beneath-back', 'with the setting turned off again');

      // Dragged by the lamp, as a hand would: the button down on it, the mouse
      // taken across the screen, and the button let go. (The window goes with
      // the mouse from its second move, so it ends a few pixels short.) First at rest, which
      // is to say at once: the panel opens for a pointer that stays on the
      // lamp, so the button goes down the moment the widget knows the pointer
      // is there. It is taken to the bottom left, where the panel turns round
      // as it did when the window was only moved.
      await mouse.move(away);
      await wait(900);
      s = await snap('9-mouse-rest');
      {
        const from = s.main.lamp;
        const to = { x: from.x, y: area.y + area.height - inset - 30 };
        mouse.put(here);
        let pose = '';
        for (let i = 0; i < 400 && !pose; i++) {
          pose = await inPage("hovering ? (expanded ? 'opened' : 'at rest') : ''");
          if (!pose) await wait(5);
        }
        await mouse.drag(here, { x: here.x + to.x - from.x, y: here.y + to.y - from.y }, 16);
        await wait(900);
        s = await snap('9-mouse-dragged');
        check(s, 'the button went down on the lamp at rest, before the panel had opened', pose === 'at rest', pose);
        check(s, 'the widget went with the mouse, and its lamp is where it was let go', near(s.main.lamp.x, to.x, 4) && near(s.main.lamp.y, to.y, 4), [s.main.lamp, to]);
        check(s, 'which is the bottom left, and the panel has turned round', s.main.corner === 'bl' && s.page.classes.includes('b') && s.page.classes.includes('l'), s.main.corner);
      }
      if (s.main.corner === 'bl') {
        // A request that can be answered here. In a bottom corner its buttons
        // are level with the lamp and at the lamp's side, which is where the
        // housing the lamp has at rest lies, with what it says beside the
        // lamp: out of sight while the panel is open, and out of reach. Were
        // the widget still dragged by it, Windows would take a click on the
        // button for the start of a drag, and the button would never hear of
        // it: which only the computer's own mouse can show.
        const e = session('epsilon');
        list('cli', e);
        await wait(1100);
        await event(e, 'UserPromptSubmit', { prompt: 'go' });
        const held = ask(bash('npm run deploy'), e);
        await wait(1500);
        s = await snap('9-mouse-ask');
        const { yes } = row(s, 'epsilon');
        const housing = s.page.rest;
        check(s, 'opened, the housing the lamp has at rest is no longer there to be dragged by', s.page.open && housing.there === false, housing);
        check(s, 'the row has the buttons', Boolean(yes), s.page.rows);
        if (yes) {
          if (!(yes.x < housing.x + housing.w && housing.x < yes.x + yes.w && yes.y < housing.y + housing.h && housing.y < yes.y + yes.h)) api.note('the first button of a request did not lie where the resting housing was, so a click on it there was not looked at');
          await mouse.move(mid(yes));
          await wait(800);
          await mouse.press();
          const got = await soonest(held);
          check(s, 'a click on the button nearest the lamp, where that housing was, gives its answer', got[0] === 200 && JSON.parse(got[1]).hookSpecificOutput.decision.behavior === 'allow', got);
        }
        if ((await soonest(held)) === 'still waiting') held.req.destroy();
        fs.unlinkSync(listed);
        await event(e, 'SessionEnd', { reason: 'other' });

        // Opened, the lamp is drawn over its end of the panel and takes no
        // pointer of its own. The widget is still dragged by it: before its
        // end of the panel is armed, and after, when that is lit and the
        // day's plate is out.
        await mouse.move({ x: inner.w - 20, y: 20 });
        await wait(900);
        const rested = mid((await snap('9-mouse-rest-again')).page.lamp);
        await mouse.move(rested);
        await wait(900);
        s = await snap('9-mouse-opened');
        const was = s.main.lamp;
        check(s, 'the panel opens for the mouse, the foot not yet armed', s.page.open && !s.page.foot.armed, s.page.foot);
        await mouse.drag(rested, { x: rested.x + 30, y: rested.y - 20 });
        await wait(900);
        s = await snap('9-mouse-dragged-open');
        check(s, 'pressed on the opened lamp, the widget goes with the mouse as before', near(s.main.lamp.x, was.x + 30, 4) && near(s.main.lamp.y, was.y - 20, 4) && s.main.corner === 'bl', [s.main.lamp, was]);
        const opened = mid(s.page.lamp);
        if (s.page.rows.length) await mouse.move(mid(s.page.rows[0].box));
        await wait(400);
        await mouse.move(opened);
        await wait(700);
        s = await snap('9-mouse-armed');
        check(s, 'the pointer back on it from a session, the foot is armed and lit', s.page.open && s.page.foot.armed && s.page.foot.hot && /^Today /.test(s.page.plate || ''), [s.page.foot, s.page.plate]);
        await mouse.drag(opened, { x: opened.x + drop.x - s.main.lamp.x, y: opened.y + drop.y - s.main.lamp.y }, 16);
        await wait(900);
        s = await snap('9-mouse-back');
        check(s, 'and from there it is dragged back to the corner it came from', s.main.corner === 'tl' && near(s.main.lamp.x, drop.x, 4) && near(s.main.lamp.y, drop.y, 4), [s.main.corner, s.main.lamp, drop]);
      }
      // (wherever that left it, the rest of the run is where it was)
      {
        const m = api.state();
        if (m.corner !== 'tl' || m.lamp.x !== drop.x || m.lamp.y !== drop.y) {
          api.moveTo({ x: drop.x - (m.corner[1] === 'l' ? inset : m.size.width - inset), y: drop.y - (m.corner[0] === 't' ? inset : m.size.height - inset) });
          await wait(500);
        }
      }
      await mouse.move({ x: inner.w + 40, y: 100 }); // (off the window altogether)
      api.followCursor(false);
      below.close();
      await off();
    } else api.note('the mouse was left alone, so nothing was clicked or dragged by way of Windows');

    // The usage figures in Claude Code's own status line, when asked for: what
    // the command prints is what the widget answers.
    const told = (route, payload) =>
      new Promise((resolve) => {
        const body = Buffer.from(JSON.stringify(payload));
        const req = http.request({ host: '127.0.0.1', port: api.port, path: `/telltale/${route}`, method: 'POST', headers: { 'Content-Length': body.length } }, (res) => {
          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => resolve([res.statusCode, text]));
        });
        req.on('error', () => resolve(['closed', '']));
        req.end(body);
      });
    const later = Math.floor(Date.now() / 1000);
    const figures = { session_id: a.session_id, context_window: { used_percentage: 37 }, rate_limits: { five_hour: { used_percentage: 96, resets_at: later + 40 * 60 }, seven_day: { used_percentage: 62, resets_at: later + 3 * 86400 } } };
    let line = await told('statusline/shown', figures);
    check('9-status-line', 'not asked for, nothing is shown there', line[0] === 204 && line[1] === '', line);
    api.showUsage(true);
    line = await told('statusline/shown', figures);
    check('9-status-line', 'asked for, it is the limits and the context', line[0] === 200 && /^\x1b\[31m5h 96% \(resets in 40m\)\x1b\[0m \u00b7 Week 62% \u00b7 context 37%$/.test(line[1]), line);
    line = await told('statusline', figures);
    check('9-status-line', 'and the command that shows nothing still gets nothing', line[0] === 204 && line[1] === '', line);
    api.showUsage(false);
    check('9-limits', 'a limit nearly used up is said once', api.limitsSaid().join('|') === '5-hour limit: 96% used', api.limitsSaid());
    // Codex, which until now was not on this computer. Its folder appears, with
    // a session open in it: a lock that is held, and the file Codex keeps of
    // the session, which is all the widget follows it by.
    const cx = api.codex;
    const thread = '01a2cb00-0000-7000-8000-000000000001';
    const rollout = path.join(cx.home, 'sessions', '2026', '12', '31', `rollout-2026-12-31T00-00-00-${thread}.jsonl`);
    const lock = path.join(cx.home, 'thread-writer-locks', `${thread}.lock`);
    const wrote = (type, payload, ago = 0) => fs.appendFileSync(rollout, `${JSON.stringify({ timestamp: new Date(Date.now() - ago).toISOString(), type, payload })}\n`);
    fs.mkdirSync(path.dirname(rollout), { recursive: true });
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const secs = Math.floor(Date.now() / 1000);
    wrote('session_meta', { id: thread, session_id: thread, cwd: path.join('C:', 'dev', 'gamma'), originator: 'codex-tui', source: 'cli', cli_version: '0.180.0' }, 5000);
    wrote('turn_context', { turn_id: 't1', model: 'gpt-6-luna', approval_policy: 'on-request', approvals_reviewer: 'user' }, 4000);
    wrote('event_msg', { type: 'task_started', turn_id: 't1', model_context_window: 258400 }, 4000);
    wrote('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'run the tests' }] } }, 3900);
    wrote('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }), call_id: 'c1' }, 3000);
    // (its figures are as old as the line they are on: these could not be
    // refreshed for twenty minutes, and a newer line comes further down)
    const counted = {
      type: 'token_count',
      info: { last_token_usage: { total_tokens: 51000 }, total_token_usage: { total_tokens: 51000 }, model_context_window: 258400 },
      rate_limits: { limit_id: 'codex', primary: { used_percent: 12, window_minutes: 300, resets_at: secs + 3.5 * 3600 }, secondary: { used_percent: 33, window_minutes: 10080, resets_at: secs + 4 * 86400 }, plan_type: 'plus' },
    };
    wrote('event_msg', counted, 20 * 60 * 1000);
    fs.writeFileSync(lock, '');
    fs.writeFileSync(`${lock}.held`, '');
    cx.appear();
    await cx.look();
    await wait(400);
    const ours = JSON.stringify(cx.hook() || {});
    check('12-codex', "Codex is given its one hook, in its own file", /"PermissionRequest"/.test(ours) && /telltale-codex-hook\.cmd/.test(ours) && !/"Stop"/.test(ours), ours);
    check('12-codex', 'which its user has yet to agree to', cx.trust() === 'untrusted', cx.trust());
    api.setPointer(mid((await snap('12-codex-rest')).page.lamp));
    await wait(600);
    s = await snap('12-codex');
    const gamma = () => row(s, 'gamma');
    check(s, 'its session is on the list, with what it is doing, read from its file', gamma().doing === 'Shell: npm test' && gamma().is === 'working' && !gamma().wide, s.page.rows);
    check(s, 'marked as Codex\'s: square, where Claude\'s are round', gamma().square === true && row(s, 'alpha').square === false && s.page.lights.includes('working:square'), [s.page.rows.map((r) => r.square), s.page.lights]);
    check(
      s,
      "its usage is under Claude's, each with its name, and the heads over the columns are said once, on the first",
      s.page.heads.length === 2 && s.page.heads[0].name === 'Claude' && s.page.heads[1].name === 'Codex' && /^Plus\b/.test(s.page.heads[1].plan || '') && s.page.heads[1].box.y > s.page.heads[0].box.y && s.page.heads[0].over.length === 3 && s.page.heads[1].over.length === 0 && s.page.heads.every((p) => p.marks === 0),
      s.page.heads
    );
    {
      // Claude's five hours are nearly gone with forty minutes of them left,
      // and its week will not last either; both of Codex's will.
      const [fiveHours, week, theirs, theirWeek] = s.page.limits;
      check(
        s,
        'all four limits, in the same columns',
        s.page.limits.length === 4 && s.page.limits.map((l) => `${l.of} ${l.label} ${l.used}`).join() === 'claude 5 hours 96%,claude Week 62%,codex 5 hours 12%,codex Week 33%' && s.page.limits.every((l) => near(l.track.x, fiveHours.track.x, 0.5) && near(l.columns.used.x, fiveHours.columns.used.x, 0.5) && near(l.columns.left.x + l.columns.left.w, fiveHours.columns.left.x + fiveHours.columns.left.w, 0.5)),
        s.page.limits.map((l) => [l.of, l.label, l.used, l.track.x])
      );
      if (s.page.limits.length === 4) {
        check(
          s,
          'one nearly full and over its pace is red, one that runs out before it resets is amber, and those that last say what they will reach',
          /^Full in (9|10|11)m$/.test(fiveHours.pace) && fiveHours.tone === 'red' && /^Full in 2d 1[01]h$/.test(week.pace) && week.tone === 'amber' && theirs.pace === 'Reaches 40%' && theirs.tone === '' && theirWeek.pace === 'Reaches 77%' && theirWeek.tone === '',
          s.page.limits.map((l) => [l.pace, l.tone])
        );
        check(s, 'and how long until each resets', /^(40|39|38)m$/.test(fiveHours.left) && /^(3d|2d 23h)$/.test(week.left) && /^3h (30|29)m$/.test(theirs.left) && /^(4d|3d 23h)$/.test(theirWeek.left), s.page.limits.map((l) => l.left));
        bar(s, fiveHours, "Claude's five hours", { percent: 96, tone: 'red', ends: (later + 40 * 60) * 1000, long: FIVE_HOURS });
        bar(s, week, "Claude's week", { percent: 62, tone: 'amber', ends: (later + 3 * 86400) * 1000, long: WEEK });
        // Codex's figures could not be refreshed: they are drawn dim, they
        // keep where they lead, and how old they are is said once, after
        // the plan on its heading.
        check(s, 'figures that could not be refreshed are marked as old, and only those', /\bstale\b/.test(theirs.is) && /\bstale\b/.test(theirWeek.is) && !/\bstale\b/.test(fiveHours.is) && !/\bstale\b/.test(week.is), s.page.limits.map((l) => l.is));
        check(s, "and their age is said once, on their agent's heading, after its plan", /^Plus \u00b7 as of \d/.test(s.page.heads[1].plan || '') && !s.page.heads[0].plan, s.page.heads.map((p) => p.plan));
      }
    }
    // (of every agent's limits the dial is the one that binds first)
    dial(s, 'the opened lamp', 96, 'red');
    check(s, 'the panel keeps inside the window', s.page.panelBox.y >= 0 && s.page.panelBox.y + s.page.panelBox.h <= s.page.inner.h, s.page.panelBox);
    // A newer line of its file, and they are as new as that.
    wrote('event_msg', counted);
    await cx.look();
    await wait(400);
    s = await snap('12-codex-fresh');
    {
      const [, , theirs, theirWeek] = s.page.limits;
      check(s, 'refreshed, they are old no longer, and the heading says only the plan', s.page.limits.length === 4 && s.page.limits.every((l) => !/\bstale\b/.test(l.is)) && s.page.heads[1].plan === 'Plus', [s.page.limits.map((l) => l.is), s.page.heads.map((p) => p.plan)]);
      if (s.page.limits.length === 4) {
        bar(s, theirs, "Codex's five hours", { percent: 12, tone: '', ends: (secs + 3.5 * 3600) * 1000, long: FIVE_HOURS });
        bar(s, theirWeek, "Codex's week", { percent: 33, tone: '', ends: (secs + 4 * 86400) * 1000, long: WEEK });
      }
    }
    api.setPointer(mid(s.page.heads[1].box));
    await wait(500);
    s = await snap('12-codex-usage');
    check(
      s,
      'the plate over its usage is its own, headed by its plan',
      /^Codex Plus \u00b7 as of .+? 5 hours Resets .+? Even pace is 30% now Week Resets .+? Even pace is 43% now Last Tokens Sessions 24 hours /.test(s.page.plate || '') && !/Claude/.test(s.page.plate || ''),
      s.page.plate
    );
    beside(s, "the plate over Codex's usage", s.page.heads[1].box);
    check(s, 'nothing on it is cut short', s.page.cut.length === 0, s.page.cut);
    check(s, 'and no two figures on a line of it touch', s.page.close.length === 0, s.page.close);
    api.setPointer(mid(gamma().box));
    await wait(500);
    s = await snap('12-codex-session');
    check(s, 'and the one over its session has whose it is and its model, what it was asked, what it is running, and how full its context is', /^gamma Working \S+ Codex \u00b7 GPT-6 Luna C:\\dev\\gamma You asked run the tests Running now \S+ Shell: npm test /.test(s.page.plate || '') && /Context \d+% used/.test(s.page.plate || '') && !/Agent Codex/.test(s.page.plate || ''), s.page.plate);
    beside(s, "the plate of Codex's session", gamma().box);
    // It is about to ask for permission: the one thing its hook tells. With no
    // window of its to be found, the hook is answered at once, with nothing,
    // so that Codex asks in its own; and the session waits on the user here.
    const leave = await told('codex/PermissionRequest', { session_id: thread, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } });
    check('12-codex', 'its hook is answered at once, with nothing', leave[0] === 204 && leave[1] === '', leave);
    await wait(300);
    s = await snap('12-codex-asks');
    check(s, 'the session waits on the user, and says what for, with all of it under that', gamma().doing === 'Allow Shell?' && gamma().ask === 'npm test' && gamma().wide && !gamma().yes && lit(s) === 'permission', s.page.rows);
    check(s, 'the plate says where it is to be answered', /Codex is asking in its own window/.test(s.page.plate || ''), s.page.plate);
    wrote('response_item', { type: 'function_call_output', call_id: 'c1', output: 'ok' });
    await cx.look();
    await wait(300);
    s = await snap('12-codex-answered');
    check(s, 'answered there, the file says so, and it is back at work', gamma().doing === 'Shell: npm test' && !gamma().wide && lit(s) === 'working', s.page.rows);
    wrote('event_msg', { type: 'task_complete', turn_id: 't1', last_agent_message: 'All 12 tests pass.' });
    await cx.look();
    await wait(300);
    s = await snap('12-codex-finished');
    check(s, 'and its turn over, it has finished, and its row is back to what it was asked', gamma().time === 'Finished just now' && gamma().doing === 'run the tests' && gamma().unread === true, s.page.rows);
    check(s, 'with what it said on its plate', /Codex said All 12 tests pass\./.test(s.page.plate || ''), s.page.plate);
    // Its lock let go of, the session is over, however it ended.
    fs.unlinkSync(`${lock}.held`);
    await cx.look();
    await wait(300);
    s = await snap('12-codex-gone');
    check(s, 'its lock let go of, it has gone from the list', !s.page.rows.some((r) => r.name === 'gamma'), s.page.rows);
    check(s, 'and can be taken up again, as Codex resumes one', api.resumable()[0] === 'gamma' && api.resumeCommands()[0] === `codex resume ${thread}`, [api.resumable(), api.resumeCommands()]);
    check(s, "while its usage stays, beside Claude's", s.page.heads.length === 2, s.page.heads);

    // A thread that another program runs as one of its own agents' (T3 Code
    // does) says in its first line that it is a subagent's, and names nothing
    // above it. It is a session like any other, and not a helper of Codex's own.
    const theirs = '01a2cb00-0000-7000-8000-0000000000a3';
    const theirFile = path.join(cx.home, 'sessions', '2026', '12', '31', `rollout-2026-12-31T00-00-01-${theirs}.jsonl`);
    const theirLock = path.join(cx.home, 'thread-writer-locks', `${theirs}.lock`);
    const theirLine = (type, payload, ago = 0) => fs.appendFileSync(theirFile, `${JSON.stringify({ timestamp: new Date(Date.now() - ago).toISOString(), type, payload })}\n`);
    theirLine('session_meta', { id: theirs, session_id: theirs, cwd: path.join('C:', 'dev', 'delta'), originator: 'T3 Code', source: 'vscode', thread_source: 'subagent', cli_version: '0.180.0' }, 3000);
    theirLine('turn_context', { turn_id: 'd1', model: 'gpt-6-luna', approval_policy: 'never', approvals_reviewer: 'user' }, 2500);
    theirLine('event_msg', { type: 'task_started', turn_id: 'd1', model_context_window: 258400 }, 2500);
    theirLine('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'audit the parser' }] } }, 2400);
    fs.writeFileSync(theirLock, '');
    fs.writeFileSync(`${theirLock}.held`, '');
    await cx.look();
    await wait(300);
    s = await snap('12-codex-agent');
    check(s, "a thread another program runs as its own agent's is a session of Codex's too, at work", row(s, 'delta').is === 'working' && row(s, 'delta').square === true && lit(s) === 'working', s.page.rows);
    fs.unlinkSync(`${theirLock}.held`);
    await cx.look();
    await wait(300);

    // 10. both sessions end
    await off();
    await event(a, 'SessionEnd', { reason: 'other' });
    await event(b, 'SessionEnd', { reason: 'other' });
    await wait(400);
    s = await snap('10-off');
    check(s, 'the lamp is unlit again', lit(s) === 'off' && s.page.rows.length === 0, s.page.classes);
    check(s, 'the usage figures are kept', s.main.usage.bars.length === 2, s.main.usage.bars);
    check(s, 'the sessions that were used can be taken up again; the rest are not kept', api.resumable().slice(0, 2).join() === 'beta,alpha' && api.resumeCommands()[0] === 'claude --resume smoke-beta' && api.resumable().length <= 12, api.resumable());
    check(s, 'and the tray offers them', api.menuLabels().includes('Resume a session'), api.menuLabels());
    check(s, "the day's work was counted", s.main.work.today.turns >= 1 && s.main.work.today.errors === 1 && s.main.work.today.waits >= 3, s.main.work.today);
    // With nothing else to say, a limit at red is said beside the resting
    // lamp: when it will be full, with whose it is now that two agents are
    // followed; and once it is full, for how long it is used up.
    check(s, 'a limit nearly full and over its pace is said beside the resting lamp', /^Claude 5-hour limit full in \d+m$/.test(s.page.word || ''), s.page.word);
    check(s, 'and in words', s.page.said === 'No sessions. Claude 5-hour limit at 96%', s.page.said);
    dial(s, 'the lamp at rest', 96, 'red');
    await post('statusline', { session_id: a.session_id, rate_limits: { five_hour: { used_percentage: 100, resets_at: later + 40 * 60 }, seven_day: { used_percentage: 62, resets_at: later + 3 * 86400 } } });
    await wait(300);
    const full = await snap('10-limit-reached');
    check(full, 'once it is reached, what is said is for how long it is used up', /^Claude 5-hour limit used up for \d+m$/.test(full.page.word || ''), full.page.word);
    // (that is news, and is said in full: a line as long as it takes, and no timer in its place yet)
    check(full, 'said in full first, in a housing as long as the line, with no timer', full.page.timer === null && full.page.rest.w > 3 * full.page.rest.h && full.page.said === 'No sessions. Claude 5-hour limit at 100%', [full.page.timer, full.page.rest, full.page.said]);
    dial(full, 'the lamp of a limit that is reached', 100, 'red');
    api.setPointer(mid(full.page.lamp));
    await wait(600);
    const reached = await snap('10-limit-reached-open');
    {
      const top = reached.page.limits[0] || { is: '' };
      check(reached, 'its row says so, in red, its bar full', top.used === '100%' && top.pace === 'Limit reached' && top.tone === 'red' && /\breached\b/.test(top.is) && near(top.fill, BAR * reached.main.scale) && top.filled === 'red', top);
      check(reached, 'with no sessions, the list says what would bring some', reached.page.rows.length === 0 && /^Sessions appear here when /.test(reached.page.hints.list || ''), reached.page.hints);
    }
    // The panel was opened on that line: it has been looked at. From when the
    // panel shuts, the wait for the reset is a timer in the housing and no
    // line, for as long as this window of the limit lasts.
    behind(reached, 'the panel opened on the line');
    check(reached, 'the panel opened out of the housing as long as the line was', reached.page.rest.from > 3 * 36, reached.page.rest);
    await off();
    const fiveEnds = (later + 40 * 60) * 1000;
    const timed = await snap('10-limit-looked');
    timer(timed, 'the limit that is used up, once looked at', { ends: fiveEnds, long: FIVE_HOURS, says: /^No sessions\. Claude 5-hour limit at 100%\. Claude 5-hour limit used up for \d+m$/ });
    dial(timed, 'the lamp beside the timer', 100, 'red');
    check(timed, 'with nothing moving once it has come to rest', timed.page.moving.length === 0, timed.page.moving);
    // (where the line was is no longer the widget: the pointer there opens nothing)
    {
      const { rest } = timed.page;
      const past = 40 * timed.main.scale; // (well past what main counts as near enough)
      api.setPointer({ x: Math.round(timed.main.corner[1] === 'r' ? rest.x - past : rest.x + rest.w + past), y: mid(rest).y });
      await wait(500);
      const off40 = await snap('10-beside-the-timer');
      check(off40, 'the pointer where the line used to be is off the widget, and opens nothing', off40.page.open === false && Boolean(off40.page.timer) && off40.page.timer.shown, [off40.page.open, off40.page.timer]);
    }
    // On the lamp, the panel opens out of the narrower housing, and the timer
    // slides in behind the lamp.
    api.setPointer(mid(timed.page.lamp));
    await wait(700);
    const tucked = await snap('10-timer-behind');
    check(tucked, 'the panel opens out of the housing as narrow as it was, which has gone as it does', tucked.page.open === true && near(tucked.page.rest.from, TIMER.housing) && tucked.page.rest.there === false, [tucked.page.open, tucked.page.rest]);
    behind(tucked, 'the panel opened on the timer');
    // The same limit's next window, used up in its turn, is news again: the
    // line in full, and no timer until that has been looked at too.
    const nextEnds = later + 270 * 60;
    await post('statusline', { session_id: a.session_id, rate_limits: { five_hour: { used_percentage: 100, resets_at: nextEnds }, seven_day: { used_percentage: 62, resets_at: later + 3 * 86400 } } });
    await off();
    const renewed = await snap('10-limit-next-window');
    check(renewed, 'the next window of the limit, used up, is said in full again', /^Claude 5-hour limit used up for 4h( \d+m)?$/.test(renewed.page.word || '') && renewed.page.timer === null && renewed.page.rest.w > 3 * renewed.page.rest.h, [renewed.page.word, renewed.page.timer, renewed.page.rest]);
    api.setPointer(mid(renewed.page.lamp));
    await wait(600);
    // The week is used up as well. What is left of five hours cannot be used
    // until the week resets, and its own reset brings nothing back: it waits
    // for the week, and wants no attention of its own. The week is what the
    // dial shows now, and what is said beside the lamp.
    await post('statusline', { session_id: a.session_id, rate_limits: { five_hour: { used_percentage: 100, resets_at: nextEnds }, seven_day: { used_percentage: 100, resets_at: later + 3 * 86400 } } });
    await wait(400);
    const waits = await snap('10-waits-for-the-week');
    {
      const [fiveHours, week] = waits.page.limits.concat({ is: '' }, { is: '' });
      check(waits, 'with the week used up, the five hours wait for it: so their row says, with no colour of its own', fiveHours.pace === 'Waits for the week' && fiveHours.tone === '' && fiveHours.filled === '' && /\bheld\b/.test(fiveHours.is) && !/\breached\b/.test(fiveHours.is), fiveHours);
      check(waits, 'and the week is the one that is reached, in red', week.used === '100%' && week.pace === 'Limit reached' && week.tone === 'red' && /\breached\b/.test(week.is), week);
    }
    dial(waits, 'the lamp, with the panel open on a week that is used up', 100, 'red');
    await off();
    const weekly = await snap('10-week-reached');
    check(weekly, 'it is the week that is said beside the resting lamp now', /^Claude week used up for (3d|2d 23h)$/.test(weekly.page.word || '') && weekly.page.said === 'No sessions. Claude week at 100%', [weekly.page.word, weekly.page.said]);
    // (it was used up while the panel was open on another line, and has not
    // itself been said yet: so it is said in full, whatever was looked at before)
    check(weekly, 'in full, since this line has not been looked at: no timer', weekly.page.timer === null && weekly.page.rest.w > 3 * weekly.page.rest.h, [weekly.page.timer, weekly.page.rest]);
    // Looked at in its turn, the week's wait is a timer too: of three days in seven.
    const weekEnds = (later + 3 * 86400) * 1000;
    const weekSays = /^No sessions\. Claude week at 100%\. Claude week used up for (3d|2d 23h)$/;
    api.setPointer(mid(weekly.page.lamp));
    await wait(600);
    behind(await snap('10-week-reached-open'), 'the panel opened on the line of the week');
    await off();
    timer(await snap('10-week-looked'), 'the week that is used up, once looked at', { ends: weekEnds, long: WEEK, says: weekSays });

    // A zoom kept from before (Chromium puts it back at each start) is undone.
    api.win.webContents.setZoomLevel(-1);
    await wait(300);
    const zoomed = await snap('10-zoomed');
    check(zoomed, 'zoomed out, the page is larger than the window', zoomed.page.inner.w > zoomed.main.bounds.width, zoomed.page.inner);
    const loaded = new Promise((resolve) => api.win.webContents.once('did-finish-load', resolve));
    api.win.webContents.reload();
    await loaded;
    await wait(700);
    const again = await snap('10-zoom-undone');
    check(again, 'loaded again, it fills the window', again.page.inner.w === again.main.bounds.width && again.page.inner.h === again.main.bounds.height, again.page.inner);
    check(again, 'and the lamp is where it was', JSON.stringify(again.page.lamp) === JSON.stringify(s.page.lamp), [again.page.lamp, s.page.lamp]);
    // (the page has forgotten what it showed: main tells it that the line was looked at)
    timer(again, 'the page loaded again, which does not say the line a second time', { ends: weekEnds, long: WEEK, says: weekSays });

    // 11. the settings window, as tall as what is in it
    const settings = await api.openSettings();
    await wait(700);
    const image = await settings.webContents.capturePage();
    fs.writeFileSync(path.join(dir, '11-settings.png'), image.toPNG());
    const fits = await settings.webContents.executeJavaScript(
      `(() => { const pane = document.getElementById('pane') || document.querySelector('main'); return { tabs: document.querySelectorAll('[role=tab]').length, all: pane.scrollHeight, shown: pane.clientHeight, window: innerHeight, wide: innerWidth, screen: screen.availHeight }; })()`
    );
    check('11-settings', 'it is shown, with a tab for each group', settings.isVisible() && fits.tabs === 6, fits);
    check('11-settings', 'and nothing in it is cut off', fits.all <= fits.shown + 1 || fits.window >= fits.screen - 90, fits);
    // the agents: each followed or not, and what it has been given
    const agents = await settings.webContents.executeJavaScript(
      `(() => { document.getElementById('tab-agents').click(); const $ = (id) => document.getElementById(id); const seen = (el) => Boolean(el && el.getClientRects().length); return { claude: $('claudeOn').checked, codex: $('codexOn').checked, hooks: seen($('hooks')) ? $('hooks').textContent + ': ' + $('hooks-note').textContent : null, codexHook: seen($('codexHook')) ? $('codexHook').textContent + ': ' + $('codexHook-note').textContent : null, warned: $('codexHook-note').classList.contains('warn') }; })()`
    );
    await wait(300);
    fs.writeFileSync(path.join(dir, '11-settings-agents.png'), (await settings.webContents.capturePage()).toPNG());
    // (Codex's hook has been heard from in this run, which is how it is known to be trusted)
    check('11-settings', 'both agents are followed, each with what it was given', agents.claude && agents.codex && /^Remove: Installed\./.test(agents.hooks || '') && /^Remove: Installed, and trusted\./.test(agents.codexHook || '') && !agents.warned, agents);
    {
      // Which limit the lamp's ring shows is the user's to choose: the one that
      // binds first (the week that is used up, here), or any one limit of either
      // agent. Chosen, it is on the lamp at once, and in what the lamp says in
      // words; the timer beside the lamp is still of the limit at red.
      const pick = (value) =>
        settings.webContents.executeJavaScript(
          `(() => { document.getElementById('tab-usage').click(); const d = document.getElementById('dial'); const had = { value: d.value, labels: [...d.options].map((o) => o.textContent), values: [...d.options].map((o) => o.value) }; d.value = ${JSON.stringify(value)}; d.dispatchEvent(new Event('change', { bubbles: true })); return had; })()`
        );
      const offered = await pick('codex:weekly');
      await wait(500);
      fs.writeFileSync(path.join(dir, '11-settings-usage.png'), (await settings.webContents.capturePage()).toPNG());
      check(
        '11-settings',
        "the ring's limit can be chosen: the one that binds first, which it is to begin with, or any limit of either agent",
        offered.value === 'auto' && offered.labels.join() === 'The limit that binds first,Claude: 5 hours,Claude: Week,Codex: 5 hours,Codex: Week' && offered.values.join() === 'auto,claude:session,claude:weekly,codex:session,codex:weekly',
        offered
      );
      const chosen = await snap('11-ring-chosen');
      dial(chosen, "the lamp, set to Codex's week", 33, '');
      timer(chosen, "in words too it is Codex's week, while the timer beside it is still of the limit at red", { ends: weekEnds, long: WEEK, says: /^No sessions\. Codex week at 33%\. Claude week used up for (3d|2d 23h)$/ });
      const kept = await pick('auto');
      await wait(500);
      const back = await snap('11-ring-auto');
      check(back, 'the choice was kept, and put back it is the limit that binds first again', kept.value === 'codex:weekly' && back.main.dial === 'auto', [kept.value, back.main.dial]);
      dial(back, 'the lamp, back to the limit that binds first', 100, 'red');
    }
    settings.close();

    // 13. Sessions that run in the cloud (lib/cloud.js). A scripted run has no
    // service to ask: the script says what one would answer, and moves the
    // clock the books go by, which allow one request a minute and send it only
    // once the last answer has aged.
    {
      const { cloud } = api;
      const MIN = 60 * 1000;
      const ago = (ms = 0) => new Date(Date.now() - ms).toISOString();
      const ID = 'cloud:claude:cse_smoke1';
      // the one cloud session of Claude Code's that the run follows, as its service would list it now
      const parser = (more) => Object.assign({ id: 'cse_smoke1', title: 'Tidy the parser', status: 'active', environment_kind: 'anthropic_cloud', last_event_at: ago() }, more);
      const atWork = () => parser({ worker_status: 'running', status_line: 'Running the tests' });
      const lists = (...data) => cloud.answer('claude', { data });
      // three minutes on, and asked as the panel opening asks
      const askAgain = async () => {
        cloud.pass(3 * MIN);
        await cloud.look('open');
        await wait(300);
      };
      const theirs = (step) => row(step, 'Tidy the parser');
      let lampAt = null;
      const openPanel = async () => {
        api.setPointer(lampAt);
        await wait(600);
      };

      await off();
      await cloud.look('open');
      s = await snap('13-cloud-none');
      lampAt = mid(s.page.lamp);
      check(s, 'with nobody signed in to ask with, nothing is asked', cloud.books('claude') !== null && cloud.books('claude').lastAttemptAt === 0, cloud.books('claude'));
      check(s, 'and nothing is shown', s.page.rows.length === 0 && lit(s) === 'off', [s.page.rows, s.page.classes]);
      check(s, "Codex's cloud sessions are not followed until its user asks for them", cloud.books('codex') === null, cloud.books('codex'));

      lists(atWork(), parser({ id: 'cse_bridge', title: 'On my own computer', environment_kind: 'bridge', worker_status: 'running' }), parser({ id: 'cse_filed', title: 'Filed away', status: 'archived', worker_status: 'running' }));
      await askAgain();
      s = await snap('13-cloud-working');
      check(s, 'a cloud session at work is a row, working, under its title', theirs(s).id === ID && theirs(s).is === 'working' && /^Working /.test(theirs(s).time), s.page.rows);
      check(s, 'and the lamp is amber for it', lit(s) === 'working', s.page.classes);
      check(s, "one that runs on a computer of the user's, and one that has been archived, are not shown", s.page.rows.length === 1, s.page.rows.map((r) => r.name));

      const asking = parser({ worker_status: 'requires_action', external_metadata: { post_turn_summary: { needs_action: 'Which of the two parsers should stay?' }, open_ask: { asked_at: ago(40 * 1000) } } });
      lists(asking);
      await askAgain();
      s = await snap('13-cloud-waiting-rest');
      check(s, 'waiting on its user, it turns the lamp red', lit(s) === 'permission', s.page.classes);
      check(s, 'and that is what is said beside the lamp, in words, with no timer: a wait for the user comes before a wait for a limit', /^Needs you /.test(s.page.word || '') && s.page.timer === null, [s.page.word, s.page.timer]);
      if (api.canNotify) check(s, 'and having waited long enough, it is notified', api.toasts().join() === `${ID}:wait`, api.toasts());
      await openPanel();
      s = await snap('13-cloud-waiting');
      check(s, 'its row says what it wants', theirs(s).is === 'permission' && theirs(s).ask === 'Which of the two parsers should stay?' && theirs(s).wide === true, s.page.rows);
      check(s, 'with no buttons to answer it with, since it can be answered only on its page', !theirs(s).yes && !theirs(s).no && !theirs(s).ever, theirs(s));
      const offers = api.menuLabels(ID).filter(Boolean);
      check(s, 'a right-click on it offers its page, its link, and taking it off', offers.join() === 'Open it in the browser,Copy its link,Remove from the list', offers);
      api.setPointer(mid(theirs(s).box));
      await wait(300);
      await click(mid(theirs(s).box));
      s = await snap('13-cloud-clicked');
      check(s, 'a click on its row opens its page', cloud.opened().join() === 'https://claude.ai/code/session_smoke1', cloud.opened());
      check(s, 'and looks for no window, so that nothing says one could not be found', !/could not be found/.test(theirs(s).doing), s.page.rows);
      await off();

      const done = parser({ status_bucket: 'completed', unread: true, external_metadata: { post_turn_summary: { status_category: 'completed', status_detail: 'One parser left, and its tests pass.' } } });
      lists(done);
      await askAgain();
      s = await snap('13-cloud-finished');
      check(s, 'finished, its row is marked as new, and the lamp is green', theirs(s).unread === true && theirs(s).time === 'Finished just now' && lit(s) === 'ready', [s.page.rows, s.page.classes]);
      check(s, 'and Finished is said beside the lamp', s.page.word === 'Finished', s.page.word);
      if (api.canNotify) check(s, 'the notification of what it wanted has gone, and a turn this short has none of its own', api.toasts().length === 0, api.toasts());
      await openPanel();
      await wait(1100);
      await off();
      s = await snap('13-cloud-seen');
      check(s, 'once looked at, it is no longer new', theirs(s).unread === false && /^Ready /.test(theirs(s).time), s.page.rows);
      check(s, 'and nothing is said beside the lamp', !s.page.word && lit(s) === 'ready', [s.page.word, s.page.classes]);
      // Its service goes on calling that turn new, since nobody has opened the
      // session on its page. Looked at here, it stays looked at: at the next
      // answer, and when the widget is started again, which has nothing of a
      // cloud session but what its books say and meets it as if for the first
      // time.
      const flagged = (step) => (cloud.books('claude').rows[0] || {}).unread === true && theirs(step).id === ID;
      lists(done);
      await askAgain();
      s = await snap('13-cloud-still-seen');
      check(s, 'its service lists the turn as new still, and at that answer it is not new here', flagged(s) && theirs(s).unread === false && !s.page.word, [cloud.books('claude').rows, s.page.rows, s.page.word]);
      await cloud.again('claude');
      await wait(300);
      s = await snap('13-cloud-started-again');
      check(s, 'started again, the widget has it from its books as it was left: looked at, with nothing said beside the lamp', flagged(s) && theirs(s).unread === false && /^Ready /.test(theirs(s).time) && !s.page.word && lit(s) === 'ready', [cloud.books('claude').rows, s.page.rows, s.page.word]);
      await askAgain();
      s = await snap('13-cloud-asked-again-seen');
      check(s, 'and so it is at the first answer after that start', flagged(s) && theirs(s).unread === false && !s.page.word, [s.page.rows, s.page.word]);
      // What it finishes after that is new, as for any session.
      lists(Object.assign({}, done, { last_event_at: ago() }));
      await askAgain();
      s = await snap('13-cloud-finished-again');
      check(s, 'when it has finished something since, it is new again, and Finished is said', theirs(s).unread === true && theirs(s).time === 'Finished just now' && s.page.word === 'Finished', [s.page.rows, s.page.word]);
      // (and one that has not been looked at here is not made out to have been by a start)
      await cloud.again('claude');
      await wait(300);
      s = await snap('13-cloud-started-unseen');
      check(s, 'a turn not yet looked at is still new after a start, as it stood', theirs(s).unread === true && s.page.word === 'Finished', [s.page.rows, s.page.word]);
      if (api.canNotify) check(s, 'and is not announced as news', api.toasts().length === 0, api.toasts());

      await openPanel();
      s = await snap('13-cloud-open');
      const hide = mid(theirs(s).drop);
      api.setPointer(hide);
      await wait(700);
      await click(hide);
      s = await snap('13-cloud-hiding');
      check(s, 'Hide takes it off the widget as it does any other', theirs(s).gone === true, s.page.rows);
      await off();
      await askAgain();
      s = await snap('13-cloud-hidden');
      check(s, 'and it stays off while its service goes on listing it as finished', s.page.rows.length === 0 && cloud.books('claude').rows.length === 1, [s.page.rows, cloud.books('claude').rows]);
      lists(atWork());
      await askAgain();
      s = await snap('13-cloud-back');
      check(s, 'at work again, it is back', theirs(s).is === 'working' && lit(s) === 'working', s.page.rows);

      lists();
      await askAgain();
      s = await snap('13-cloud-unlisted');
      check(s, 'no longer listed, it goes', s.page.rows.length === 0 && lit(s) === 'off', [s.page.rows, s.page.classes]);
      check(s, 'and is not offered to be taken up again, as a session on this computer is', !api.resumable().includes('Tidy the parser'), api.resumable());

      // A refusal: the service names a wait, and is left alone for it however
      // often the panel is opened.
      lists(atWork());
      await askAgain();
      cloud.answer('claude', 'slow down', 429, { 'retry-after': '600' });
      await askAgain();
      s = await snap('13-cloud-refused');
      const refused = cloud.books('claude');
      check(s, 'a refusal leaves the rows as they were', s.page.rows.length === 1 && theirs(s).is === 'working', s.page.rows);
      check(s, 'and the books with a wait of ten minutes', refused.retryAt - refused.lastAttemptAt >= 10 * MIN && refused.retryAt - refused.lastAttemptAt < 10 * MIN + 5000, [refused.lastAttemptAt, refused.retryAt]);
      lists(atWork(), parser({ id: 'cse_smoke2', title: 'Write the docs', worker_status: 'running' }));
      for (let i = 0; i < 3; i++) {
        await openPanel();
        await askAgain();
        await off();
      }
      s = await snap('13-cloud-backing-off');
      check(s, 'until then no second request goes out, however often the panel is opened', cloud.books('claude').lastAttemptAt === refused.lastAttemptAt && s.page.rows.length === 1, [cloud.books('claude').lastAttemptAt - refused.lastAttemptAt, s.page.rows.map((r) => r.name)]);
      await askAgain();
      s = await snap('13-cloud-asked-again');
      check(s, 'and the wait over, it is asked again', cloud.books('claude').lastAttemptAt > refused.lastAttemptAt && s.page.rows.length === 2, [cloud.books('claude').lastAttemptAt - refused.lastAttemptAt, s.page.rows.map((r) => r.name)]);
      lists();
      await askAgain();

      // Codex's, which its user turns on.
      const THREAD = '01a2cb00-0000-7000-8000-0000000000c1';
      // (`ago`: how long since anything happened in it, in seconds)
      const thread = (status, ago = 0) => cloud.answer('codex', { data: [{ id: THREAD, name: 'Port the exporter', status, updatedAt: Math.floor(Date.now() / 1000) - ago, gitInfo: { originUrl: 'https://github.com/octo/widgets.git', branch: 'main' } }] });
      const ported = (step) => row(step, 'Port the exporter');
      thread({ type: 'active', activeFlags: [] }, 300);
      await askAgain();
      s = await snap('13-codex-cloud-off');
      check(s, "off, Codex's service is not asked and nothing of it is shown", cloud.books('codex') === null && s.page.rows.length === 0, [cloud.books('codex'), s.page.rows]);
      cloud.set('codex', true);
      await cloud.look('open');
      await wait(300);
      s = await snap('13-codex-cloud-working');
      check(s, "turned on, a thread that is active is a row of Codex's, at work", ported(s).id === `cloud:codex:${THREAD}` && ported(s).is === 'working' && ported(s).square === true && lit(s) === 'working', s.page.rows);
      // (it has no file or lock on this computer, and nothing has happened in it for minutes)
      await cx.look();
      await wait(300);
      s = await snap('13-codex-cloud-kept');
      check(s, "a look at Codex's locks, which knows the threads on this computer, leaves one in the cloud where it is", ported(s).is === 'working' && lit(s) === 'working', s.page.rows);
      thread({ type: 'active', activeFlags: ['waitingOnApproval'] });
      await askAgain();
      s = await snap('13-codex-cloud-waiting');
      check(s, 'one that waits on an approval is waiting on the user, with no buttons here', ported(s).is === 'permission' && !ported(s).yes && !ported(s).no && lit(s) === 'permission', [s.page.rows, s.page.classes]);
      thread({ type: 'idle' });
      await askAgain();
      s = await snap('13-codex-cloud-finished');
      check(s, 'and idle after that, it has finished and is new', ported(s).unread === true && ported(s).time === 'Finished just now' && lit(s) === 'ready', [s.page.rows, s.page.classes]);
      cloud.set('codex', false);
      await wait(300);
      s = await snap('13-codex-cloud-turned-off');
      check(s, 'turned off again, its rows go', s.page.rows.length === 0 && cloud.books('codex').rows.length === 0, [s.page.rows, cloud.books('codex').rows]);
      cloud.answer('codex', null);

      // Claude Code no longer followed, from the settings window: its cloud
      // sessions go with its others.
      const follow = async (on) => {
        const page = await api.openSettings();
        await wait(700);
        await page.webContents.executeJavaScript(`(() => { document.getElementById('tab-agents').click(); const box = document.getElementById('claudeOn'); if (box.checked !== ${on}) box.click(); })()`);
        await wait(800);
        page.close();
        await wait(500);
      };
      const local = session('local');
      await event(local, 'UserPromptSubmit', { prompt: 'go' });
      lists(atWork());
      await askAgain();
      s = await snap('13-claude-followed');
      check(s, 'a session here and one in the cloud stand in one list', s.page.rows.length === 2 && theirs(s).is === 'working' && row(s, 'local').is === 'working', s.page.rows);
      await follow(false);
      s = await snap('13-claude-off');
      check(s, 'Claude Code no longer followed, its cloud sessions go with the others, and nothing of them is kept', s.page.rows.length === 0 && lit(s) === 'off' && cloud.books('claude').rows.length === 0, [s.page.rows, cloud.books('claude').rows]);
      await follow(true);
      await askAgain();
      s = await snap('13-claude-on');
      check(s, 'followed again, they are back at the next answer', theirs(s).is === 'working', s.page.rows);
      lists();
      await askAgain();
      cloud.answer('claude', null);
    }
  } catch (err) {
    failures.push(`the run stopped: ${(err && err.stack) || err}`);
  }

  // the status line install tries its wrapper first, which can outlast the script
  try {
    await Promise.race([api.settled(), wait(40000)]);
  } catch {}
  for (const step of steps) {
    delete step.px;
    delete step.colours;
  }
  const report = { ok: failures.length === 0, checks: made, failures, remarks, extra: api.extra(), steps };
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  api.quit(report.ok ? 0 : 1);
};
