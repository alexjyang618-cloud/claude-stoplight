const $ = (id) => document.getElementById(id);

// How the status line stands, said under its checkbox.
const STATUS_LINE_NOTE = {
  plain: 'Claude Code sends it with every reply in a terminal.',
  wrap: 'Your own status line is kept and still runs. Turning this off puts your entry back as it was.',
  kept: 'Your own status line could not be wrapped safely, so it was left alone. Usage is updated less often.',
  off: 'Claude Code sends it with every reply. A status line of your own is kept.',
};

// What is said under each agent: followed or not, and whether it is there to
// be followed at all.
const AGENT_NOTE = {
  claude: { on: 'Each session tells Telltale what it is doing, through hooks in its settings.', off: 'Its sessions are not shown. The hooks and the status line command have been taken out of its settings.', absent: 'It was not found on this computer.' },
  codex: { on: 'Each session is followed from the file Codex keeps of it.', off: 'Its sessions are not shown. The hook has been taken out of its settings.', absent: 'It was not found on this computer.' },
};

// How Codex's hook stands, said beside it. Codex runs a hook only once its
// user has agreed to it.
const CODEX_HOOK_NOTE = {
  none: 'Not installed. Telltale cannot tell when Codex is waiting for your permission.',
  untrusted: 'Installed, and waiting for you to trust it. Codex asks the next time it starts; in the Codex app it is under Settings, Hooks.',
  trusted: 'Installed, and trusted. The lamp turns red when Codex is waiting for your permission.',
  disabled: 'Installed, but turned off in Codex.',
};

// What is said of Codex's cloud sessions: what turning them on agrees to, or
// that there is no sign-in to ask with.
const CODEX_CLOUD_NOTE = {
  ready: "Those that run on OpenAI's servers. Off until you turn it on, because OpenAI is asked for their list with Codex's own sign-in, which Telltale otherwise never reads. OpenAI does not say how a turn ended, so one is shown as finished only if it was seen at work.",
  signedOut: 'Codex is not signed in on this computer, so there is nothing to ask OpenAI with.',
};

// each control, and the setting it is
const FIELDS = {
  size: 'sizePct',
  dim: 'dimIdle',
  ghost: 'clickThroughIdle',
  hideFull: 'hideFullscreen',
  autostart: 'autostart',
  notify: 'notify',
  notifyAfter: 'notifyAfterSec',
  notifyDone: 'notifyDone',
  notifyUsage: 'notifyUsage',
  notifySound: 'notifySound',
  push: 'pushUrl',
  statusLine: 'statusLine',
  statusLineShow: 'statusLineShow',
  usageRenew: 'usageRenew',
  claudeOn: 'claude',
  codexOn: 'codex',
  claudeCloud: 'claudeCloud',
  codexCloud: 'codexCloud',
  answer: 'answer',
  idle: 'idleHours',
  prune: 'pruneHours',
  port: 'port',
};

const SAID_MS = 4000; // how long a button's answer stays up

let settings = null;

const agentOn = (s, id) => Boolean(s[id]) && (s.agents || []).some((a) => a.id === id && a.present);

// ------------------------------------------------------------------ the groups

const tabs = [...document.querySelectorAll('[role=tab]')];

function choose(tab) {
  for (const t of tabs) {
    t.setAttribute('aria-selected', t === tab);
    t.tabIndex = t === tab ? 0 : -1;
    $(t.getAttribute('aria-controls')).classList.toggle('shown', t === tab);
  }
  $('pane').scrollTop = 0;
  sessionStorage.setItem('group', tab.id);
}

// Where a key goes in a row of choices, of which only the chosen one is a stop
// for Tab; null for a key that goes nowhere.
function step(list, from, key) {
  const n = list.length;
  const i = list.indexOf(from);
  if (key === 'ArrowDown' || key === 'ArrowRight') return list[(i + 1) % n];
  if (key === 'ArrowUp' || key === 'ArrowLeft') return list[(i + n - 1) % n];
  if (key === 'Home') return list[0];
  if (key === 'End') return list[n - 1];
  return null;
}
function choices(list, pick) {
  for (const b of list) {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const to = step(list, b, e.key);
      if (!to) return;
      e.preventDefault();
      pick(to);
      to.focus();
    });
  }
}

choices(tabs, choose);
choose(tabs.find((t) => t.id === sessionStorage.getItem('group')) || tabs[0]);

// --------------------------------------------------------------- what is shown

const written = {}; // what was last put in each field to be typed in

// A field being typed in is left alone, whatever has changed behind it, and so
// are an address that is still to be put right and a slider being moved.
function busy(id) {
  if (id === 'size') return moving || Boolean(sizing);
  return $(id) === document.activeElement || $(id).getAttribute('aria-invalid') === 'true';
}
function write(id) {
  const value = settings[FIELDS[id]];
  written[id] = $(id).value = value === undefined ? '' : value;
}

// `back`: the last change could not be saved, so what it put in a field that is
// still being used goes too (unless more has been done there since).
function show(s, back) {
  settings = s;
  $('size').min = s.sizeMin;
  $('size').max = s.sizeMax;
  // (it goes by fives, and a slider shows nothing between its steps: a size
  // given in the settings file that is none of them is shown by ones)
  if (!busy('size')) $('size').step = s.sizePct % 5 ? 1 : 5;
  for (const [id, key] of Object.entries(FIELDS)) {
    if ($(id).type === 'checkbox') $(id).checked = Boolean(s[key]);
    else if (!busy(id) || (back && $(id).value === String(written[id]))) write(id);
  }
  $('sizeVal').textContent = `${$('size').value}%`;
  // why a port asked for was not taken, and the field back to the one in use
  if ($('port-said').textContent !== (s.portNote || '')) {
    $('port-said').textContent = s.portNote || '';
    if (s.portNote) write('port');
  }
  $('unsaved').textContent = s.saveNote || '';
  showDial(s, back);
  for (const b of themes) {
    const on = b.value === (s.theme || 'system');
    b.setAttribute('aria-checked', on);
    b.tabIndex = on ? 0 : -1;
  }

  // the delay means something only with the notification it delays, and the
  // sound only with one of the three
  $('notifyAfter').disabled = !s.notify;
  $('notifySound').disabled = !s.notify && !s.notifyDone && !s.notifyUsage;
  $('pushTest').disabled = !canAct || !addressIn();

  $('statusLine-note').textContent = STATUS_LINE_NOTE[s.statusLine ? s.statusLineState : 'off'] || STATUS_LINE_NOTE.off;
  $('statusLineShow').disabled = !agentOn(s, 'claude') || !s.statusLine || s.statusLineState === 'wrap' || s.statusLineState === 'kept';

  $('version').textContent = s.version;
  $('update').textContent = s.updateReady ? `Restart to install ${s.updateReady}` : 'Check for updates';
  $('update').dataset.does = s.updateReady ? 'install-update' : 'check-updates';
  $('update-note').textContent = s.updateReady ? 'It is downloaded, and installs when Telltale next quits if not before.' : 'Telltale also looks by itself, once a day.';
  // the agents: one that is not on this computer cannot be followed
  const agents = Object.fromEntries((s.agents || []).map((a) => [a.id, a]));
  for (const id of ['claude', 'codex']) {
    const a = agents[id] || { present: false };
    const on = Boolean(a.present && s[id]);
    $(`${id}On`).disabled = !a.present;
    $(`${id}On`).checked = on;
    $(`${id}On-note`).textContent = AGENT_NOTE[id][!a.present ? 'absent' : on ? 'on' : 'off'];
  }
  const claudeOn = Boolean(agents.claude && agents.claude.present && s.claude);
  const codexOn = Boolean(agents.codex && agents.codex.present && s.codex);
  $('hooks-row').hidden = !claudeOn;
  $('hooks').textContent = s.hooksInstalled ? 'Remove' : 'Install';
  $('hooks-note').textContent = s.hooksInstalled ? 'Installed. Claude Code reports to Telltale.' : 'Not installed. Telltale hears nothing from Claude Code.';
  $('hooks-note').classList.toggle('warn', !s.hooksInstalled);
  $('codexHook-row').hidden = !codexOn;
  $('codexHook').textContent = s.codexHook ? 'Remove' : 'Install';
  $('codexHook-note').textContent = CODEX_HOOK_NOTE[s.codexHook ? s.codexTrust : 'none'] || CODEX_HOOK_NOTE.none;
  $('codexHook-note').classList.toggle('warn', !s.codexHook || s.codexTrust === 'untrusted' || s.codexTrust === 'disabled');
  // each one's cloud sessions, which mean something only while it is followed.
  // Codex's need its sign-in: with none they cannot be turned on, though what
  // was turned on before can still be turned off.
  $('claudeCloud-row').hidden = !claudeOn;
  $('codexCloud-row').hidden = !codexOn;
  $('codexCloud').disabled = !s.codexSignedIn && !s.codexCloud;
  $('codexCloud-note').textContent = CODEX_CLOUD_NOTE[s.codexSignedIn ? 'ready' : 'signedOut'];
  // what is only Claude Code's to offer
  for (const id of ['statusLine', 'usageRenew']) $(id).disabled = !claudeOn;

  showShortcut();
  measure();
}

// The window is as tall as the tallest group, or as the display allows. It is
// first shown when it has been told, so not before the type is there to measure.
let ready = false;
let told = 0;
function measure() {
  if (!ready) return;
  const height = Math.ceil($('groups').getBoundingClientRect().height);
  if (height === told) return;
  told = height;
  window.telltale.settingsHeight(height);
}

// -------------------------------------------------------------------- changing

// A change is kept as it is made, and what is shown is then what the main
// process made of it: a note may say something else now. Only the answer to the
// last change counts, and something it sent of its own accord while one was on
// its way may be older than the change, so that is asked for again.
let changes = 0;
let saving = null;
let missed = false;

function save(change) {
  show(Object.assign({}, settings, change));
  const mine = ++changes;
  const done = (async () => {
    let s = await window.telltale.saveSettings(settings).catch(() => null);
    if (mine === changes && (!s || missed)) {
      missed = false;
      s = await window.telltale.getSettings().catch(() => null);
    }
    if (mine !== changes) return;
    saving = null;
    show(Object.assign({}, settings, s), Boolean(s && s.saveNote));
  })();
  saving = done;
  return done;
}

async function refresh() {
  if (saving) {
    missed = true;
    return;
  }
  const at = changes;
  const s = await window.telltale.getSettings().catch(() => null);
  if (s && at === changes) show(Object.assign({}, settings, s));
}

// A number out of range is put back to what it was rather than bent into one
// nobody chose. An address that is not one stays, marked, to be put right.
function keep(id) {
  const e = $(id);
  const key = FIELDS[id];
  if (e.type === 'checkbox') {
    save({ [key]: e.checked });
    return;
  }
  if (e.value === String(written[id])) {
    if (id === 'push') mark(false); // typed back to what it was
    return;
  }
  let value;
  if (id === 'push') {
    value = e.value.trim();
    mark(Boolean(value) && !addressIn());
    if (wrong()) return;
  } else {
    if (e.value === '' || !e.validity.valid) {
      write(id);
      return;
    }
    value = Number(e.value);
  }
  written[id] = value;
  if (e.type !== 'range') e.value = value;
  // (what was said of the last port asked for goes with the asking of another)
  if (value !== settings[key]) save(id === 'port' ? { port: value, portNote: '' } : { [key]: value });
}

for (const id of Object.keys(FIELDS)) {
  $(id).addEventListener('change', () => keep(id));
  // (what was held back while it was being typed in)
  if ($(id).type === 'number' || $(id).type === 'text') {
    $(id).addEventListener('blur', () => {
      if (settings && !(id === 'push' && wrong())) write(id);
    });
  }
}

// the widget follows the slider as it moves, a few times a second
let sizing = null;
let moving = false;
$('size').addEventListener('input', () => {
  $('sizeVal').textContent = `${$('size').value}%`;
  moving = true;
  if (sizing) return;
  sizing = setTimeout(() => {
    sizing = null;
    keep('size');
  }, 80);
});
$('size').addEventListener('change', () => (moving = false));
document.addEventListener('pointerup', () => (moving = false)); // (let go where it began, it has not changed)

// Which limit the lamp's ring shows: the list is main's (every limit of every
// agent followed), and is drawn again only when it has changed, so that it is
// not pulled from under a pointer that is choosing from it.
let dialList = '';
function showDial(s, back) {
  const list = s.dialChoices || [];
  const key = JSON.stringify(list);
  if (key !== dialList) {
    dialList = key;
    $('dial').replaceChildren(
      ...list.map((c) => {
        const o = document.createElement('option');
        o.value = c.value;
        o.textContent = c.label;
        return o;
      })
    );
  }
  if (back || $('dial') !== document.activeElement || $('dial').value === '') $('dial').value = s.dial || 'auto';
}
$('dial').addEventListener('change', () => {
  if ($('dial').value !== settings.dial) save({ dial: $('dial').value });
});

const themes = [...$('theme').children];
choices(themes, (b) => {
  if (b.value !== (settings.theme || 'system')) save({ theme: b.value });
});

// ---------------------------------------------------------- the phone's address

// The address in the field, or '' if there is none that would do: a server and
// the name of a topic on it, as main.js will judge it (lib/push.js), so that
// nothing is typed here, taken for kept, and quietly not kept.
function addressIn() {
  const text = $('push').value.trim();
  if (/\s/.test(text) || text.length > 500 || !/^https?:\/\//i.test(text)) return '';
  try {
    const url = new URL(text);
    const topic = url.pathname.split('/').filter(Boolean).pop();
    if (!topic || !/^[-_A-Za-z0-9]{1,64}$/.test(topic)) return '';
    // (a name or password with a stray % in it cannot be read)
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    return text;
  } catch {
    return '';
  }
}
const wrong = () => $('push').getAttribute('aria-invalid') === 'true';
function mark(isWrong) {
  if (isWrong === wrong()) return;
  $('push').setAttribute('aria-invalid', isWrong);
  say('push-said', isWrong ? 'This is not an ntfy address, so it was not kept. One looks like https://ntfy.sh/your-topic' : '');
}
// It is judged once it has been typed, but put right as soon as it is right.
$('push').addEventListener('input', () => {
  $('pushTest').disabled = !canAct || !addressIn();
  if (wrong() && (addressIn() || !$('push').value.trim())) mark(false);
});

// ----------------------------------------------------------------- the buttons

const canAct = Boolean(window.telltale.settingsAction);
const saidTimers = {};

function say(id, text, ms) {
  clearTimeout(saidTimers[id]);
  $(id).textContent = text;
  if (text && ms) saidTimers[id] = setTimeout(() => say(id, ''), ms);
  measure();
}

for (const b of document.querySelectorAll('[data-does]')) {
  b.disabled = !canAct;
  let running = false;
  b.addEventListener('click', async () => {
    if (running) return;
    running = true;
    let note;
    try {
      await saving; // it is to work with what has just been typed
      const answer = await window.telltale.settingsAction(b.dataset.does);
      note = answer && answer.note;
    } catch {
      note = 'That did not work.';
    }
    say(b.dataset.says, note || '', SAID_MS);
    // The button may now do the opposite (Install has become Remove): it takes
    // no second click until it has said so for a moment, as the panel's
    // buttons take none until they have been in sight for one.
    try {
      await refresh();
    } catch {}
    setTimeout(() => {
      running = false;
    }, 600);
  });
}

// --------------------------------------- the shortcut: click it, then press the keys

const KEY_NAMES = { Control: 'Ctrl', Super: 'Win' };
let waiting = false;

function showShortcut() {
  const taken = !waiting && Boolean(settings.shortcutTaken);
  $('shortcut').classList.toggle('waiting', waiting);
  $('shortcut').textContent = waiting ? 'Press the keys' : settings.shortcut ? settings.shortcut.split('+').map((k) => KEY_NAMES[k] || k).join(' + ') : 'None';
  $('shortcut-note').classList.toggle('warn', taken);
  $('shortcut-note').textContent = waiting
    ? 'With Ctrl, Alt or Win. Backspace for none, Esc to leave it.'
    : taken
      ? 'Another program is using these keys. Choose others.'
      : 'Press it again for the next one.';
}

// a key as Electron names it, whatever the keyboard's layout; null for others
function keyOf(e) {
  let m = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code);
  if (m) return m[1] || m[2];
  if (/^F\d{1,2}$/.test(e.code)) return e.code;
  m = /^Arrow(\w+)$/.exec(e.code);
  if (m) return m[1];
  return ['Space', 'Home', 'End', 'PageUp', 'PageDown', 'Insert'].includes(e.code) ? e.code : null;
}

function waitForKeys(on) {
  if (on === waiting) return;
  waiting = on;
  window.telltale.choosingShortcut(on); // so that pressing the present one does not set it off
  showShortcut();
}

$('shortcut').addEventListener('click', () => waitForKeys(!waiting));
$('shortcut').addEventListener('blur', () => waitForKeys(false));
$('shortcut').addEventListener('keydown', (e) => {
  if (!waiting) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') {
    waitForKeys(false);
    return;
  }
  const none = e.key === 'Backspace' || e.key === 'Delete';
  const key = keyOf(e);
  const held = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  if (!none && (!key || !(e.ctrlKey || e.altKey || e.metaKey))) return; // not all of it yet
  waitForKeys(false);
  save({ shortcut: none ? '' : [...held, key].join('+') });
});

// -------------------------------------------------------------------- the keys

// Return keeps what has been typed, and Esc closes the window: what is still
// being typed is kept too, as it would be on leaving the field any other way.
const typedIn = (e) => Boolean(e) && ['number', 'text', 'range'].includes(e.type);
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (settings && (e.key === 'Enter' || e.key === 'Escape') && typedIn(e.target)) keep(e.target.id);
  if (e.key === 'Escape') window.close();
});
// Closed with its X, the window goes with the field never left, and no change
// is ever said of it: what is in it is kept on the way out.
window.addEventListener('beforeunload', () => {
  if (settings && typedIn(document.activeElement)) keep(document.activeElement.id);
});

// ------------------------------------------------------------------- beginning

if (window.telltale.onSettings) {
  window.telltale.onSettings((s) => {
    if (saving) missed = true;
    else if (settings) show(Object.assign({}, settings, s));
  });
}

window.telltale.getSettings().then(async (s) => {
  show(s);
  await document.fonts.load('13px Inter').catch(() => {});
  ready = true;
  measure();
  new ResizeObserver(measure).observe($('groups'));
});
