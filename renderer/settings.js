const $ = (id) => document.getElementById(id);

// How the status line stands, said under its checkbox.
const STATUS_LINE_NOTE = {
  plain: 'Claude Code sends it with every reply in a terminal.',
  wrap: 'Your own status line is kept and still runs. Turning this off puts your entry back as it was.',
  kept: 'Your own status line could not be wrapped safely, so it was left alone. Usage is updated less often.',
  off: 'Claude Code sends it with every reply. A status line of your own is kept.',
};

// each control: the setting it is, and what kind of value it holds
const FIELDS = {
  size: 'sizePct',
  dim: 'dimIdle',
  ghost: 'clickThroughIdle',
  notify: 'notify',
  notifyAfter: 'notifyAfterSec',
  notifyDone: 'notifyDone',
  notifySound: 'notifySound',
  statusLine: 'statusLine',
  usageRenew: 'usageRenew',
  answer: 'answer',
  prune: 'pruneHours',
  port: 'port',
};

let settings = null;

function show(s) {
  settings = s;
  $('size').min = s.sizeMin;
  $('size').max = s.sizeMax;
  for (const [id, key] of Object.entries(FIELDS)) {
    if ($(id).type === 'checkbox') $(id).checked = s[key];
    else $(id).value = s[key];
  }
  $('sizeVal').textContent = `${s.sizePct}%`;
  $('statusLineNote').textContent = STATUS_LINE_NOTE[s.statusLine ? s.statusLineState : 'off'] || STATUS_LINE_NOTE.off;
  $('ver').textContent = s.version;
  showShortcut();
  syncNotify();
}

// the delay means something only with the notification it delays, and the sound
// only with either
function syncNotify() {
  $('notifyAfter').disabled = !$('notify').checked;
  $('notifySound').disabled = !$('notify').checked && !$('notifyDone').checked;
}

// --- the shortcut: click it, then press the keys

const KEY_NAMES = { Control: 'Ctrl', Super: 'Win' };
let waiting = false;

function showShortcut() {
  $('shortcut').classList.toggle('waiting', waiting);
  $('shortcut').textContent = waiting ? 'Press the keys' : settings.shortcut ? settings.shortcut.split('+').map((k) => KEY_NAMES[k] || k).join(' + ') : 'None';
  $('shortcutNote').textContent = waiting
    ? 'With Ctrl, Alt or Win. Backspace for none, Esc to leave it.'
    : settings.shortcutTaken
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
  window.stoplight.choosingShortcut(on); // so that pressing the present one does not set it off
  showShortcut();
}

$('shortcut').addEventListener('click', () => waitForKeys(!waiting));
$('shortcut').addEventListener('blur', () => waitForKeys(false));
$('shortcut').addEventListener('keydown', async (e) => {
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
  settings = Object.assign({}, settings, { shortcut: none ? '' : [...held, key].join('+') });
  waitForKeys(false);
  settings = Object.assign(settings, await window.stoplight.saveSettings(settings));
  showShortcut();
});

// A change is kept as it is made. A number out of range is put back to what it
// was rather than bent into one nobody chose.
function keep(id) {
  const e = $(id);
  const key = FIELDS[id];
  if (e.type === 'number' && (e.value === '' || !e.validity.valid)) {
    e.value = settings[key];
    return;
  }
  const value = e.type === 'checkbox' ? e.checked : Number(e.value);
  if (value === settings[key]) return;
  settings = Object.assign({}, settings, { [key]: value });
  window.stoplight.saveSettings(settings);
}

for (const id of Object.keys(FIELDS)) $(id).addEventListener('change', () => keep(id));
$('notify').addEventListener('change', syncNotify);
$('notifyDone').addEventListener('change', syncNotify);

// the widget follows the slider as it moves, a few times a second
let sizing = null;
$('size').addEventListener('input', () => {
  $('sizeVal').textContent = `${$('size').value}%`;
  if (sizing) return;
  sizing = setTimeout(() => {
    sizing = null;
    keep('size');
  }, 80);
});

// Return keeps what has been typed, and Esc closes the window: a number still
// being typed is kept too, as it would be on leaving the field any other way.
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter' && e.target.type === 'number') keep(e.target.id);
  if (e.key === 'Escape') {
    if (e.target.type === 'number') keep(e.target.id);
    window.close();
  }
});

window.stoplight.getSettings().then((s) => {
  show(s);
  window.stoplight.settingsHeight(Math.ceil(document.querySelector('main').getBoundingClientRect().height));
});
