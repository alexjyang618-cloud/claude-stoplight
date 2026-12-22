// A keyboard shortcut as Electron writes it ("Control+Alt+J"), or '' for none.
//
// It works from anywhere, so it has to hold down Ctrl, Alt or the Windows key:
// anything less would take an ordinary key away from every program.
const HOLD = /^(Control|Alt|Shift|Super)$/;
const KEY = /^([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert)$/;

function valid(v) {
  if (typeof v !== 'string') return false;
  const parts = v.split('+');
  const key = parts.pop();
  return KEY.test(key) && parts.every((p) => HOLD.test(p)) && new Set(parts).size === parts.length && parts.some((p) => p !== 'Shift');
}

const shortcutOf = (v, otherwise) => (v === '' || valid(v) ? v : otherwise);

module.exports = { shortcutOf };
