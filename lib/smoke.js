// A scripted run of the real app, for checking a build with nobody at it:
// start it with TELLTALE_SMOKE=<folder> and it plays a short session at itself
// over its own hook port, moves a pointer of its own over the widget, saves a
// picture and the page's own account of each step into that folder, writes
// report.json, and exits 0 if every check held (1 if not). main.js hands over
// the few things it needs.
//
// Point TELLTALE_DATA_DIR and CLAUDE_CONFIG_DIR at scratch folders first, so the
// run touches neither the user's widget nor their Claude Code settings.
const fs = require('fs');
const http = require('http');
const { lineage } = require('./windows');
const { openConsole } = require('./console-window');
const { realMouse } = require('./real-mouse');
const { openBeneath } = require('./window-beneath');
const path = require('path');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PREVIEW = '4-agents'; // the step also saved small, as preview.jpg

// the colours the page is drawn in (renderer/tokens.css), light and dark
const COLOURS = {
  light: { shell: [232, 232, 229], hot: [218, 218, 214], green: [42, 146, 71], amber: [221, 146, 0], red: [210, 48, 31] },
  dark: { shell: [31, 31, 30], hot: [45, 45, 43], green: [63, 180, 99], amber: [240, 168, 28], red: [238, 76, 57] },
};

// what the page is showing, in its own words
const DESCRIBE = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  const seen = (el) => Boolean(el && el.getClientRects().length);
  const text = (el) => (seen(el) ? el.innerText.replace(/\\u2060/g, '').replace(/\\s+/g, ' ').trim() : null);
  const $ = (id) => document.getElementById(id);
  const root = $('root');
  return {
    classes: root.className.split(' ').sort(),
    theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    open: getComputedStyle($('panel')).opacity === '1',
    status: text($('status')),
    clock: text($('clock')),
    word: text($('word')),
    rows: [...document.querySelectorAll('.row')].map((el) => ({ text: text(el), id: el.dataset.id, hot: el.classList.contains('hot'), gone: el.classList.contains('gone'), unread: el.classList.contains('unread'), wide: el.classList.contains('asks'), square: el.querySelector('.dot').classList.contains('sq'), count: el.querySelector('.count').textContent, yes: seen(el.querySelector('.act.yes')) ? box(el.querySelector('.act.yes')) : null, no: seen(el.querySelector('.act.no')) ? box(el.querySelector('.act.no')) : null, ever: seen(el.querySelector('.act.ever')) ? box(el.querySelector('.act.ever')) : null, box: box(el) })),
    list: seen($('list')) ? { ...box($('list')), tall: $('list').scrollHeight, shown: $('list').clientHeight } : null,
    paces: [...document.querySelectorAll('.limit .pace')].filter(seen).map((el) => [text(el), el.className]),
    // the limits, each as its row reads; which of them are filled past the needle; and the needle
    gauges: [...document.querySelectorAll('.limit')].filter((el) => seen(el.querySelector('.label'))).map((el) => [...el.children].filter((c) => c.tagName !== 'svg').map((c) => c.textContent).join(' ')),
    overs: [...document.querySelectorAll('.limit')].filter((el) => el.querySelector('.s-over')).length,
    // each track: how many blocks it is in (the part of one that has passed and the part to come are one block), where it starts and ends, and how far it is filled
    tracks: [...document.querySelectorAll('.limit .track')].map((el) => {
      const r = el.getBoundingClientRect();
      const k = r.width / 300;
      const span = (list) => list.map((p) => [Number(p.getAttribute('x')), Number(p.getAttribute('x')) + Number(p.getAttribute('width'))]).sort((p, q) => p[0] - q[0]);
      const pieces = span([...el.querySelectorAll('.s-track, .s-ahead')]);
      const used = span([...el.querySelectorAll('.s-used, .s-over')]);
      const blocks = pieces.filter((p, i) => !i || pieces[i - 1][1] !== p[0]).length;
      return { blocks, from: pieces.length ? r.x + pieces[0][0] * k : null, to: pieces.length ? r.x + Math.max(...pieces.map((p) => p[1])) * k : null, filledTo: used.length ? r.x + Math.max(...used.map((p) => p[1])) * k : null };
    }),
    needle: seen($('needle')) ? box($('needle')) : null,
    plate: text($('plate')),
    plateBox: seen($('plate')) ? box($('plate')) : null,
    panelBox: box($('panel')),
    usageBox: box($('usage')),
    footBox: box($('foot')),
    bars: [...document.querySelectorAll('#plate .bars span')].map((el) => Math.round(el.getBoundingClientRect().height * 10) / 10),
    lamp: box($('lamp')),
    drag: getComputedStyle($('lamp')).getPropertyValue('-webkit-app-region'),
    lights: [...document.querySelectorAll('#lights .light')].map((el) => el.getAttribute('class').replace('light is-', '') + ':' + (Number(el.getAttribute('rx')) < Number(el.getAttribute('width')) / 2 - 0.01 ? 'square' : 'round')),
    lightsShown: getComputedStyle($('lights')).opacity === '1',
    // whose the usage figures are: each agent's part of them
    heads: [...document.querySelectorAll('.prov')].filter(seen).map((el) => ({ id: el.dataset.id, name: text(el.querySelector('.pname')), plan: text(el.querySelector('.plan')), square: el.querySelector('.who').classList.contains('sq'), box: box(el), hot: el.classList.contains('hot') })),
    plateColumns: [...document.querySelectorAll('#plate section')].filter(seen).map((el) => ({ ...box(el), tall: el.scrollHeight, shown: el.clientHeight })),
    hints: { usage: text($('usage-none')), list: text($('list-none')) },
    moving: document.getAnimations().filter((a) => a.playState === 'running').length,
    focus: document.activeElement && document.activeElement.className,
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
  api.note = (text) => remarks.push(text);
  const check = (step, what, ok, got) => {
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

  // The picture of a step, and a way to read single pixels out of it:
  // px(x, y) is [r, g, b, a] at a point given in window coordinates.
  const snap = async (name) => {
    const page = await api.win.webContents.executeJavaScript(DESCRIBE);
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
    const step = { name, page, main: api.state(), px, colours: COLOURS[page.theme] };
    steps.push(step);
    return step;
  };

  // is the pixel there this colour (and opaque), near enough?
  const painted = (step, what, x, y, colour) => {
    const rgb = step.colours[colour];
    const got = step.px(x, y);
    const ok = Boolean(got) && got[3] > 250 && rgb.every((c, i) => Math.abs(c - got[i]) <= 10);
    check(step, `${what} is painted ${colour} at ${Math.round(x)},${Math.round(y)}`, ok, got);
  };
  const clear = (step, what, x, y) => {
    const got = step.px(x, y);
    check(step, `${what} is transparent at ${Math.round(x)},${Math.round(y)}`, Boolean(got) && got[3] === 0, got);
  };
  const mid = (b) => ({ x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) });
  const lit = (step) => step.page.classes.find((c) => c.startsWith('lamp-')).slice(5);
  const click = async (at) => {
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) api.win.webContents.sendInputEvent({ type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await wait(300);
  };
  // Whether the computer asks for less motion. A build machine may have Windows'
  // animations off, so the run says which it is to be.
  const motion = (on) => api.win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'no-preference' : 'reduce' }] });
  // which way the hand points, in degrees, over a tenth of a second
  const handOver = () =>
    api.win.webContents.executeJavaScript(`new Promise((done) => {
      const at = () => { const m = new DOMMatrix(getComputedStyle(document.getElementById('light-hand')).transform); return Math.round(Math.atan2(m.b, m.a) * 1800 / Math.PI) / 10; };
      const seen = [at()]; const from = performance.now();
      const next = () => { seen.push(at()); if (performance.now() - from < 100) requestAnimationFrame(next); else done(seen); };
      requestAnimationFrame(next);
    })`);
  const row = (step, name) => step.page.rows.find((r) => r.text.includes(name)) || { text: '', box: { x: 0, y: 0, w: 0, h: 0 } };
  const off = async (ms = 500) => {
    api.setPointer(null);
    await wait(ms);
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
    const still = await api.win.webContents.executeJavaScript("matchMedia('(prefers-reduced-motion: reduce)').matches");
    api.note(`this computer asks for ${still ? 'less' : 'the usual'} motion`);
    api.win.webContents.debugger.attach('1.3');
    await motion(true);
    await off(600);

    // 1. nothing running
    let s = await snap('1-off');
    check(s, 'the lamp is unlit', lit(s) === 'off', s.page.classes);
    check(s, 'the bundled font loaded', s.page.font === true, s.page.font);
    check(s, 'the page fills the window', s.page.inner.w === s.main.bounds.width && s.page.inner.h === s.main.bounds.height, s.page.inner);
    check(s, 'nothing on it is moving', s.page.moving === 0, s.page.moving);
    clear(s, 'the window away from the lamp', 150, 150);
    clear(s, "the window's far corner", 4, 4);
    const lamp = mid(s.page.lamp);
    painted(s, "the lamp's housing", lamp.x, lamp.y - 13 * s.main.scale, 'shell');

    // 2. a session starts work, and Claude Code's status line reports usage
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
    check(s, 'only its hand moves while it is shut', s.page.moving === 1, s.page.moving);
    const turned = await handOver();
    check(s, 'and it turns smoothly, a little in each frame', new Set(turned).size >= 4, turned);
    await motion(false);
    await wait(100);
    const quiet = await snap('2-working-still');
    check(quiet, 'with motion turned off it stands still', quiet.page.moving === 0 && new Set(await handOver()).size === 1, quiet.page.moving);
    painted(quiet, 'and the light', lamp.x, lamp.y, 'amber');
    await motion(true);
    await wait(100);
    painted(s, 'the light', lamp.x, lamp.y, 'amber');
    check(s, 'the tray icon shows the same', api.trayShows() === 'working', api.trayShows());
    api.setPointer(lamp);
    await wait(1700); // a pose is held a moment before the next replaces it
    s = await snap('2-working-open');
    check(s, 'the panel is open, and main knows', s.page.open && s.main.live.open === true, s.main.live);
    check(s, 'one row, with what it is doing', s.page.rows.length === 1 && /^alpha <1m Edit: main\.js$/.test(s.page.rows[0].text), s.page.rows);
    check(s, 'the foot says Working', s.page.status === 'Working', s.page.status);
    {
      const k = s.main.scale;
      const panel = s.page.panelBox;
      const centre = mid(s.page.lamp);
      check(s, 'the opened lamp is in the corner of the panel, as far from one edge as from the other', Math.abs(panel.x + panel.w - centre.x - 30 * k) <= 1 && Math.abs(panel.y + panel.h - centre.y - 30 * k) <= 1, [panel, centre]);
      check(s, 'two usage figures, each on a track of its own', s.page.gauges.length === 2 && /^5h 42% /.test(s.page.gauges[0]) && /^Week 61% /.test(s.page.gauges[1]) && s.page.tracks.length === 2, s.page.gauges);
      check(s, 'and whose they are is said', s.page.heads.length === 1 && s.page.heads[0].name === 'Claude' && s.page.heads[0].square === false, s.page.heads);
      check(s, 'how each stands against its pace, in its colour', JSON.stringify(s.page.paces) === JSON.stringify([['\u221218%', 'pace under'], ['+4%', 'pace over']]), s.page.paces);
      // One needle through them all: a track is slid until now is under it, so
      // the one within its pace is filled short of it, and the one ahead of its
      // pace is filled past it.
      const needle = s.page.needle ? s.page.needle.x + s.page.needle.w / 2 : NaN;
      const [fiveHours, week] = s.page.tracks;
      check(s, 'the needle runs down through both tracks', Boolean(s.page.needle) && s.page.tracks.every((t) => t.from < needle && t.to > needle) && s.page.needle.h >= 38 * k, [s.page.needle, s.page.tracks]);
      check(s, 'a track is in the parts of its window: five hours, seven days', fiveHours.blocks === 5 && week.blocks === 7, s.page.tracks);
      check(s, 'the limit within its pace is filled short of the needle', fiveHours.filledTo < needle - 20 * k, [fiveHours, needle]);
      check(s, 'and only the one past its pace is filled beyond it', week.filledTo > needle && week.filledTo < needle + 12 * k && s.page.overs === 1, [week, needle, s.page.overs]);
    }
    check(s, 'the opened lamp has a light for the session, in its colour', s.page.lightsShown && s.page.lights.join() === 'working:round', s.page.lights);
    check(s, 'the widget is dragged by the lamp', s.page.drag === 'drag', s.page.drag);
    painted(s, 'the panel', s.page.panelBox.x + 6, s.page.panelBox.y + s.page.panelBox.h / 2, 'shell');

    // 3. the pointer on the usage: the plate beside it has the pace and what
    // Claude Code's transcripts add up to. The run writes one: a reply of
    // 1,500 tokens, written down twice as replies are, and one of 250.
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
    api.setPointer(mid(s.page.usageBox));
    await wait(400);
    s = await snap('3-usage');
    check(s, 'the plate says how each stands against its pace', /5h \u00b7 42% 18% under pace/.test(s.page.plate) && /Week \u00b7 61% 4% over pace\s*Runs out in /.test(s.page.plate), s.page.plate);
    check(s, 'and it stands over the panel, as wide as it is', s.page.plateBox && Math.abs(s.page.plateBox.w - s.page.panelBox.w) < 1 && Math.abs(s.page.plateBox.x - s.page.panelBox.x) < 1 && s.page.plateBox.y + s.page.plateBox.h <= s.page.panelBox.y, [s.page.plateBox, s.page.panelBox]);
    check(s, 'with no column of it cut off', s.page.plateColumns.length === 3 && s.page.plateColumns.every((c) => c.tall <= c.shown + 1), s.page.plateColumns);
    check(s, 'and what was used, each reply counted once', /24 hours 1\.8K 1 7 days 1\.8K 1 30 days 1\.8K 1( |$)/.test(s.page.plate), s.page.plate);
    check(s, 'and a bar for each of the last fourteen days, only today\'s with anything in it', s.page.bars.length === 14 && s.page.bars.slice(0, 13).every((h) => h === 0) && s.page.bars[13] > 20, s.page.bars);
    check(s, 'which says how tall the tallest is', /Tokens a day 1\.8K at most/.test(s.page.plate), s.page.plate);
    check(s, 'the plate keeps inside the window', s.page.plateBox && s.page.plateBox.y >= 0 && s.page.plateBox.y + s.page.plateBox.h <= s.page.inner.h, s.page.plateBox);
    check(s, "the agent's part of the usage is what is lit", s.page.heads[0].hot === true, s.page.heads);
    painted(s, 'the part under the pointer', s.page.heads[0].box.x + 14 * s.main.scale, s.page.heads[0].box.y + s.page.heads[0].box.h / 2, 'hot');
    if (s.page.plateBox) {
      const under = s.page.plateBox.y + s.page.plateBox.h;
      clear(s, 'the gap between the plate and the panel', s.page.panelBox.x + s.page.panelBox.w / 2, (under + s.page.panelBox.y) / 2);
    }

    // 4. Its turn ends while subagents it launched are still at work: it is
    // working until the last of them has reported, and never once anything
    // else. The plate shows them, and lets each go as it finishes.
    const lamps = new Set();
    const step = async (name, payload) => {
      await event(a, name, payload);
      await wait(60);
      const now = await api.win.webContents.executeJavaScript(`document.getElementById('root').className`);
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
    check(s, 'the row says what it is waiting for', /Waiting for 2 agents/.test(row(s, 'alpha').text), s.page.rows);
    check(s, 'the plate has both, and what they are doing', /look at one <1m Explore \u00b7 Bash: npm run lint look at two <1m Explore/.test(s.page.plate), s.page.plate);
    check(s, 'the subagents are not rows of their own', s.page.rows.length === 1, s.page.rows);
    check(s, 'and what it was asked', /You asked go/.test(s.page.plate), s.page.plate);
    check(s, 'nothing is marked finished', s.page.rows[0].unread === false, s.page.rows);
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
    check(s, 'how full its context is, and the model', /Opus 5\.6 Context 86%/.test(s.page.plate), s.page.plate);
    check(s, 'nearly full, the row says so too', row(s, 'alpha').count === 'Context 86%', s.page.rows);
    await step('SubagentStop', agent('two'));
    await wait(400);
    await step('UserPromptSubmit', NOTICE);
    check('4-agents', 'the lamp was amber throughout', [...lamps].join() === 'working', [...lamps]);
    // compacting in the middle of the turn changes nothing either
    await step('SessionStart', { source: 'compact' });
    check('4-agents', 'and through a compaction', [...lamps].join() === 'working', [...lamps]);

    // 5. a second session needs permission
    const b = session('beta');
    await event(b, 'SessionStart', { source: 'startup' });
    await event(b, 'UserPromptSubmit', { prompt: 'go' });
    await event(b, 'PermissionRequest', bash('npm publish --access public'));
    await off();
    const shown = [];
    for (let i = 0; i < 44; i++) {
      const word = await api.win.webContents.executeJavaScript(`document.getElementById('word').textContent`);
      if (shown[shown.length - 1] !== word) shown.push(word);
      await wait(70);
    }
    s = await snap('5-needs-rest');
    check(s, 'the lamp is red', lit(s) === 'permission', s.page.classes);
    check(s, 'the wait beside it misses no second', shown.length >= 3 && shown.every((w, i) => !i || parseInt(w, 10) === parseInt(shown[i - 1], 10) + 1), shown);
    painted(s, 'the light', lamp.x, lamp.y, 'red');
    clear(s, 'where the panel was', lamp.x - 60 * s.main.scale, lamp.y - 60 * s.main.scale);
    check(s, 'main knows how far the lamp reaches', s.main.live.open === false && s.main.live.rects[0].w > s.main.live.rects[0].h, s.main.live);
    api.setPointer(lamp);
    await wait(500);
    s = await snap('5-needs-open');
    check(s, 'the one that needs the user is nearest the lamp', /^beta .*Allow Bash\? npm publish --access public$/.test(s.page.rows[0].text) && s.page.rows[0].box.y > s.page.rows[1].box.y, s.page.rows);
    check(s, 'the foot says Needs you', s.page.status === 'Needs you', s.page.status);

    // A prompt that can be answered here: its hook has not returned, and what
    // it is given is the answer. Which session it is and what it was started
    // from is in Claude Code's own list.
    const d = session('delta');
    const listed = path.join(api.registry, `${process.pid}.json`);
    const list = (entrypoint) => fs.writeFileSync(listed, JSON.stringify({ pid: process.pid, sessionId: d.session_id, cwd: d.cwd, startedAt: Date.now(), entrypoint }));
    fs.mkdirSync(api.registry, { recursive: true });
    list('cli');
    await wait(1100); // (the list is read at most once a second)
    const ask = (payload) => {
      const body = Buffer.from(JSON.stringify(Object.assign({}, d, payload)));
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
      const button = row(s, 'delta')[which];
      check(s, 'the row has the buttons', Boolean(button) && /npm run deploy Allow Deny$/.test(row(s, 'delta').text), s.page.rows);
      if (!button) break;
      api.setPointer(mid(button));
      await click(mid(button));
      check(s, 'a button that has only just appeared does nothing', (await soonest(held)) === 'still waiting');
      await click(mid(button));
      const got = await soonest(held);
      check(s, 'and then gives its answer', got[0] === 200 && JSON.parse(got[1]).hookSpecificOutput.decision.behavior === answers[which], got);
      await wait(500);
      s = await snap(`5-answered-${which}`);
      check(s, 'and the session is back at work', /delta .*(Thinking|Bash)/.test(row(s, 'delta').text) && !row(s, 'delta').yes, s.page.rows);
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
      check(s, 'the three fit the row', row(s, 'delta').no.x + row(s, 'delta').no.w <= row(s, 'delta').box.x + row(s, 'delta').box.w - 8 * s.main.scale, row(s, 'delta'));
      api.setPointer(mid(ever));
      await wait(700);
      s = await snap('5-ask-always-plate');
      check(s, 'the plate says what it would allow from now on', /Always allow Bash\(npm run deploy:\*\) in this project/.test(s.page.plate), s.page.plate);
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
    check(s, 'the row says why', /Stopped: rate limit/.test(row(s, 'alpha').text), s.page.rows);
    await off();
    s = await snap('6-seen-rest');
    check(s, 'nothing moves while Claude is idle', s.page.moving === 0, s.page.moving);
    check(s, 'once seen, the lamp is green and says nothing', lit(s) === 'ready' && !s.page.word, [s.page.classes, s.page.word]);
    painted(s, 'the light', lamp.x, lamp.y, 'green');
    check(s, 'and the notification has gone', api.toasts().length === 0, api.toasts());

    // A session is taken off with the cross on its row. The panel stays open,
    // the row keeps its place and says so, and a click takes it back.
    const offered = api.menuLabels(b.session_id);
    check('6-removed', 'a right-click on a session offers only what concerns it', offered[0] === 'Go to its window' && offered[offered.length - 1] === 'Remove from the list' && offered.includes('Copy the command to resume it') && !offered.includes('Quit'), offered);
    const tray = api.menuLabels();
    check('6-removed', "the tray's menu lists the sessions, with what each is doing", tray.includes('alpha \u00b7 ready') && tray.includes('beta \u00b7 ready') && tray.includes('Snooze notifications') && tray.includes('Quit'), tray);
    // The foot: the state in a word, and beside it the day's work.
    api.setPointer(lamp);
    await wait(500);
    s = await snap('6-foot-open');
    api.setPointer({ x: Math.round(s.page.footBox.x + 60 * s.main.scale), y: Math.round(s.page.footBox.y + s.page.footBox.h / 2) });
    await wait(500);
    s = await snap('6-today');
    check(s, "beside the foot, the day's work", /^Today Turns finished 1 Time worked .* Waited for you \d+ \u00d7 .*Stopped on an error 1 .*Last 7 days Turns finished 1 /.test(s.page.plate || ''), s.page.plate);
    check(s, 'and where the tokens went', /By project, 7 days alpha /.test(s.page.plate || ''), s.page.plate);
    painted(s, 'the foot under the pointer', s.page.footBox.x + 6, s.page.footBox.y + 6, 'hot');
    check(s, 'the plate keeps inside the window', s.page.plateBox && s.page.plateBox.y >= 0 && s.page.plateBox.y + s.page.plateBox.h <= s.page.inner.h, s.page.plateBox);
    // Up to the plate, slowly: the plate stands over the panel, so the way to
    // it from the lamp's end is across the sessions and the usage. Neither is
    // what the pointer is after, and the plate is still the day's work when it
    // gets there; and so it is across the gap between the two, which is nothing.
    if (s.page.plateBox) {
      const from = { x: Math.round(s.page.footBox.x + 60 * s.main.scale), y: Math.round(s.page.footBox.y + s.page.footBox.h / 2) };
      const to = { x: Math.round(s.page.plateBox.x + s.page.plateBox.w * 0.4), y: Math.round(s.page.plateBox.y + s.page.plateBox.h - 20) };
      const steps = 14;
      for (let i = 1; i <= steps; i++) {
        api.setPointer({ x: Math.round(from.x + ((to.x - from.x) * i) / steps), y: Math.round(from.y + ((to.y - from.y) * i) / steps) });
        await wait(40);
      }
      await wait(700);
      s = await snap('6-on-plate');
      check(s, 'the pointer can cross to the plate and read it', s.page.open && /^Today /.test(s.page.plate || ''), [s.page.open, s.page.plate]);
      // but stopped on the way, on something else, it is that it is shown
      api.setPointer(mid(s.page.heads[0].box));
      await wait(900);
      s = await snap('6-stopped-short');
      check(s, 'and resting on the usage instead, it is the usage it shows', /^Claude /.test(s.page.plate || '') && s.page.heads[0].hot, [s.page.plate, s.page.heads]);
    }
    await off();
    api.setPointer(lamp);
    await wait(500);
    s = await snap('6-open');
    const at = row(s, 'beta').box;
    const other = row(s, 'alpha').box;
    const k = s.main.scale;
    const cross = { x: Math.round(at.x + at.w - 15 * k), y: Math.round(at.y + 31 * k) };
    api.setPointer(cross);
    await click(cross);
    s = await snap('6-removed');
    check(s, 'it is off the widget, and its row says so', row(s, 'beta').gone === true && /Click to undo/.test(row(s, 'beta').text), s.page.rows);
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
    api.setPointer(cross);
    await wait(100);
    api.setPointer(lamp);
    await wait(500);
    api.setPointer(cross);
    // Taken off again, it stays off through the tail of what it was doing, and
    // comes back when it is given a new prompt.
    await click(cross);
    await off();
    await event(b, 'Notification', { notification_type: 'idle_prompt' });
    await event(b, 'Stop', { background_tasks: [] });
    await wait(200);
    s = await snap('6-gone');
    check(s, 'the panel shut, it has gone, and it stays off', s.page.rows.length === 1 && /alpha/.test(s.page.rows[0].text), s.page.rows);
    await event(b, 'UserPromptSubmit', { prompt: 'again' });
    await wait(200);
    s = await snap('6-back');
    check(s, 'it is back when it is put to use', s.page.rows.length === 2, s.page.rows);

    // 7. More sessions than there is room for, all finished. The rows meet and
    // do not overlap, whichever the pointer is on, and only those that have
    // been in view count as seen.
    const many = Array.from({ length: 14 }, (_, i) => session(`many-${i}`));
    for (const m of many) {
      await event(m, 'UserPromptSubmit', { prompt: 'go' });
      await event(m, 'Stop', { background_tasks: [] });
    }
    await event(b, 'Stop', { background_tasks: [] });
    await wait(300);
    s = await snap('7-many-rest');
    check(s, 'fifteen finished turns', s.page.word === '15 done', s.page.word);
    api.setPointer(lamp);
    await wait(500);
    // Two abreast, all the same size, none over another; and laid out from the
    // lamp outward, so the first is the one nearest it.
    const meet = (at) => {
      const list = at.page.rows.map((r) => r.box);
      const over = (p, q) => p.x < q.x + q.w - 0.5 && q.x < p.x + p.w - 0.5 && p.y < q.y + q.h - 0.5 && q.y < p.y + p.h - 0.5;
      check(at, 'no session lies over another', list.every((p, i) => list.every((q, j) => i >= j || !over(p, q))), list);
      check(at, 'they are all the same size, two abreast', new Set(list.map((r) => `${Math.round(r.w)}x${Math.round(r.h)}`)).size === 1 && new Set(list.map((r) => Math.round(r.x))).size === 2, list.map((r) => [r.x, r.w, r.h]));
      const centre = mid(at.page.lamp);
      const far = (r) => Math.hypot(r.x + r.w / 2 - centre.x, r.y + r.h / 2 - centre.y);
      check(at, 'and the most urgent is the one nearest the lamp', list.every((r) => far(list[0]) <= far(r) + 0.5), list.map(far));
    };
    s = await snap('7-many-open');
    meet(s);
    check(s, 'the panel keeps inside the window', s.page.panelBox.y >= 0 && s.page.panelBox.h <= s.page.inner.h, s.page.panelBox);
    check(s, 'the rest can be scrolled to', s.page.list.tall > s.page.list.shown, s.page.list);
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
    await wait(300);
    await off();
    s = await snap('7-many-left');
    const looked = inView.filter((r) => r.unread).length;
    check(s, 'the ones never in view are still marked', s.page.word === `${15 - looked} done`, [s.page.word, looked]);
    // Scrolled, the list stays where it was put: it is drawn again every
    // second, and that must not send it back to its start.
    api.toggle();
    await wait(500);
    const inList = (js) => api.win.webContents.executeJavaScript(`(() => { const l = document.getElementById('list'); ${js} })()`);
    await inList("l.scrollTop = getComputedStyle(l).flexWrap === 'wrap-reverse' ? -44 : 44;");
    const put = await inList('return l.scrollTop;');
    await wait(2200);
    const kept = await inList('return l.scrollTop;');
    check('7-many-scrolled', 'a list that has been scrolled stays where it was put', put !== 0 && kept === put, [put, kept]);
    api.toggle();
    await wait(500);
    for (const m of many) await event(m, 'SessionEnd', { reason: 'other' });

    // 8. the tray icon opens it for the keyboard; Esc shuts it
    api.toggle();
    await wait(400);
    s = await snap('8-pinned');
    check(s, 'it is open and held open', s.page.open && s.main.live.pinned === true, s.main.live);
    check(s, 'with the keyboard on the first row', /\brow\b/.test(s.page.focus || ''), s.page.focus);
    api.win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await wait(400);
    s = await snap('8-shut');
    check(s, 'Esc has shut it', !s.page.open && s.main.live.open === false, s.main.live);

    // With the computer's own mouse, on a build machine: what a click does
    // when it comes by way of Windows, with clicks let through an idle lamp and
    // without.
    if (process.platform === 'win32' && process.env.CI) {
      const mouse = realMouse(api.win);
      api.followCursor(true);
      for (const through of [false, true]) {
        const name = `8-mouse${through ? '-through' : ''}`;
        api.clickThrough(through);
        await mouse.move({ x: 20, y: 20 });
        await wait(600);
        await mouse.move(lamp);
        await wait(900);
        s = await snap(`${name}-open`);
        check(s, 'the panel opens for it', s.page.open && row(s, 'beta').box.h > 0, s.main.live);
        const r = row(s, 'beta').box;
        await mouse.move({ x: r.x + r.w - 15 * s.main.scale, y: r.y + 31 * s.main.scale });
        await mouse.press();
        s = await snap(`${name}-removed`);
        check(s, 'the cross takes the session off', row(s, 'beta').gone === true && s.page.open, s.page.rows);
        await mouse.move({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
        await mouse.press();
        s = await snap(`${name}-undone`);
        check(s, 'and a click takes that back', row(s, 'beta').gone === false, s.page.rows);
        await mouse.press('right');
        check(s, 'a right-click on a session has its menu', (api.menuItems() || []).includes('Remove from the list') && !(api.menuItems() || []).includes('Quit'), api.menuItems());
        api.closeMenu();
        await wait(400);
        await mouse.move({ x: s.page.footBox.x + 30 * s.main.scale, y: lamp.y });
        await mouse.press('right');
        check(s, 'and one on the foot has the widget\'s', (api.menuItems() || []).includes('Quit'), api.menuItems());
        api.closeMenu();
        await wait(400);
      }

      // Ctrl and minus, with the keyboard on the panel, leave the page at its
      // own size: zoomed, it is not where the pointer is looked for.
      await mouse.move({ x: 20, y: 20 });
      await wait(600);
      await mouse.move(lamp);
      await wait(900);
      await mouse.move({ x: s.page.footBox.x + 30 * s.main.scale, y: lamp.y });
      await mouse.press();
      const keyboard = await api.win.webContents.executeJavaScript('document.hasFocus()');
      await mouse.ctrl(0xbd);
      await mouse.ctrl(0xbd);
      s = await snap('8-ctrl-minus');
      check(s, 'the panel has the keyboard', keyboard === true, keyboard);
      check(s, 'Ctrl and minus do not zoom the page', s.page.inner.w === s.main.bounds.width, [s.page.inner, s.main.bounds]);
      api.win.webContents.setZoomLevel(0);

      // Beside the lamp the window is empty, and the mouse belongs to whatever
      // is beneath: when the panel has just shut, and after news that changes
      // nothing on the widget, so that it is not drawn again.
      const below = await openBeneath(api.win);
      const beside = { x: 100, y: 100 };
      const reaches = async (name, when) => {
        await mouse.move(beside);
        await mouse.press();
        await mouse.scroll();
        const took = await below.took();
        const near = (at, colour) => below.onScreen(at).every((c, i) => Math.abs(c - colour[i]) <= 10);
        const housing = { x: lamp.x, y: lamp.y - 13 * s.main.scale };
        check(name, `${when}, the lamp is on the screen`, near(housing, s.colours.shell), below.onScreen(housing));
        check(name, `${when}, the window beneath shows beside it`, near(beside, below.colour), below.onScreen(beside));
        check(name, `${when}, a click beside the lamp reaches the window beneath`, took.clicks === 1, took);
        check(name, `${when}, and so does the wheel`, took.wheels >= 1, took);
      };
      for (const through of [false, true]) {
        const name = `8-beneath${through ? '-through' : ''}`;
        api.clickThrough(through);
        await mouse.move(lamp);
        await wait(900);
        await mouse.move(beside);
        await wait(900);
        await reaches(name, 'with the panel shut again');
        await event(a, 'Notification', { notification_type: 'idle_prompt' });
        await wait(300);
        await reaches(name, 'after news that changes nothing');
      }
      api.clickThrough(false);
      await wait(300);
      await reaches('8-beneath-back', 'with the setting turned off again');
      below.close();
      await mouse.move({ x: 20, y: 20 });
      api.followCursor(false);
      await off();
    }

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
    check(s, 'with no window to be found, the row says so', /could not be found/.test(row(s, 'gamma').text), s.page.rows);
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
      check('8-jump', 'and brought forward', api.desk.focus({ pid }) === true);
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
    api.setPointer(mid(s.page.lamp));
    await wait(500);
    s = await snap('9-top-left-open');
    check(s, 'the panel opens downwards', s.page.open && s.page.usageBox.y > s.page.lamp.y, s.page.usageBox);
    check(s, 'with the lamp in its own corner of it', Math.abs(mid(s.page.lamp).x - s.page.panelBox.x - 30 * s.main.scale) <= 1 && Math.abs(mid(s.page.lamp).y - s.page.panelBox.y - 30 * s.main.scale) <= 1, [s.page.lamp, s.page.panelBox]);
    // here the lamp's end is at the top left, and the plate stands under the panel
    api.setPointer({ x: Math.round(s.page.footBox.x + s.page.footBox.w - 40 * s.main.scale), y: Math.round(s.page.footBox.y + s.page.footBox.h / 2) });
    await wait(500);
    s = await snap('9-top-left-today');
    check(s, 'the plate opens under the panel, inside the window', s.page.plateBox && s.page.plateBox.y >= s.page.panelBox.y + s.page.panelBox.h && s.page.plateBox.y + s.page.plateBox.h <= s.page.inner.h && s.page.plateBox.x >= 0, s.page.plateBox);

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
    wrote(
      'event_msg',
      {
        type: 'token_count',
        info: { last_token_usage: { total_tokens: 51000 }, total_token_usage: { total_tokens: 51000 }, model_context_window: 258400 },
        rate_limits: { limit_id: 'codex', primary: { used_percent: 12, window_minutes: 300, resets_at: secs + 3.5 * 3600 }, secondary: { used_percent: 33, window_minutes: 10080, resets_at: secs + 4 * 86400 }, plan_type: 'plus' },
      },
      2900
    );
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
    check(s, 'its session is on the list, with what it is doing, read from its file', /^gamma .*Shell: npm test$/.test(gamma().text) && !gamma().wide, s.page.rows);
    check(s, 'marked as Codex\'s: square, where Claude\'s are round', gamma().square === true && row(s, 'alpha').square === false && s.page.lights.includes('working:square'), [s.page.rows.map((r) => r.square), s.page.lights]);
    check(s, 'its usage is on the scale under Claude\'s, each with its name', s.page.heads.length === 2 && s.page.heads[0].name === 'Claude' && s.page.heads[1].name === 'Codex' && s.page.heads[1].square === true && s.page.heads[1].plan === 'Plus', s.page.heads);
    check(s, 'all four limits under the one needle', s.page.gauges.length === 4 && /^5h 12% /.test(s.page.gauges[2]) && /^Week 33% /.test(s.page.gauges[3]) && s.page.tracks.every((t) => t.from < s.page.needle.x && t.to > s.page.needle.x), s.page.gauges);
    check(s, 'the panel keeps inside the window', s.page.panelBox.y >= 0 && s.page.panelBox.y + s.page.panelBox.h <= s.page.inner.h, s.page.panelBox);
    api.setPointer(mid(s.page.heads[1].box));
    await wait(500);
    s = await snap('12-codex-usage');
    check(s, 'the plate over its usage is its own', /^Codex Plus 5h \u00b7 12% .* under pace/.test(s.page.plate || '') && !/Claude/.test(s.page.plate || ''), s.page.plate);
    api.setPointer(mid(gamma().box));
    await wait(500);
    s = await snap('12-codex-session');
    check(s, 'and the one over its session has what it was asked, and its model', /You asked run the tests/.test(s.page.plate || '') && /GPT-6 Luna Context \d+%/.test(s.page.plate || '') && /Agent Codex/.test(s.page.plate || ''), s.page.plate);
    // It is about to ask for permission: the one thing its hook tells. With no
    // window of its to be found, the hook is answered at once, with nothing,
    // so that Codex asks in its own; and the session waits on the user here.
    const leave = await told('codex/PermissionRequest', { session_id: thread, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } });
    check('12-codex', 'its hook is answered at once, with nothing', leave[0] === 204 && leave[1] === '', leave);
    await wait(300);
    s = await snap('12-codex-asks');
    check(s, 'the session waits on the user, and says what for, across the whole width', /^gamma .*Allow Shell\? npm test$/.test(gamma().text) && gamma().wide && !gamma().yes && lit(s) === 'permission', s.page.rows);
    check(s, 'the plate says where it is to be answered', /Codex is asking in its own window/.test(s.page.plate || ''), s.page.plate);
    wrote('response_item', { type: 'function_call_output', call_id: 'c1', output: 'ok' });
    await cx.look();
    await wait(300);
    s = await snap('12-codex-answered');
    check(s, 'answered there, the file says so, and it is back at work', /^gamma .*Shell: npm test$/.test(gamma().text) && !gamma().wide && lit(s) === 'working', s.page.rows);
    wrote('event_msg', { type: 'task_complete', turn_id: 't1', last_agent_message: 'All 12 tests pass.' });
    await cx.look();
    await wait(300);
    s = await snap('12-codex-finished');
    check(s, 'and its turn over, it has finished', /^gamma .*Finished$/.test(gamma().text) && gamma().unread === true, s.page.rows);
    check(s, 'with what it said on its plate', /Codex said All 12 tests pass\./.test(s.page.plate || ''), s.page.plate);
    // Its lock let go of, the session is over, however it ended.
    fs.unlinkSync(`${lock}.held`);
    await cx.look();
    await wait(300);
    s = await snap('12-codex-gone');
    check(s, 'its lock let go of, it has gone from the list', !s.page.rows.some((r) => /gamma/.test(r.text)), s.page.rows);
    check(s, 'and can be taken up again, as Codex resumes one', api.resumable()[0] === 'gamma' && api.resumeCommands()[0] === `codex resume ${thread}`, [api.resumable(), api.resumeCommands()]);
    check(s, "while its usage stays, beside Claude's", s.page.heads.length === 2, s.page.heads);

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
    settings.close();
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
  const report = { ok: failures.length === 0, failures, remarks, extra: api.extra(), steps };
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  api.quit(report.ok ? 0 : 1);
};
