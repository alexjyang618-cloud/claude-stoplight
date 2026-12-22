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
  notifySound: 'notifySound',
  statusLine: 'statusLine',
  usageRenew: 'usageRenew',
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
  syncNotify();
}

// the delay and the sound only mean something while notifications are on
function syncNotify() {
  $('notifyAfter').disabled = !$('notify').checked;
  $('notifySound').disabled = !$('notify').checked;
}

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
