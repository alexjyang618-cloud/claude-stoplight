const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// the colours of each theme, by name: the light one is said first, and the dark one over it
const [light, dark] = css.split('@media (prefers-color-scheme: dark)').map((part) => Object.fromEntries([...part.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/g)].map((m) => [m[1], m[2]])));

// how far apart two colours are to the eye, from 1 (the same) to 21 (black on white): WCAG's contrast ratio
function contrast(a, b) {
  const light = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [more, less] = [light(a), light(b)].sort((x, y) => y - x);
  return (more + 0.05) / (less + 0.05);
}

test('what is written in either ink, or in amber or red, reads on the part under the pointer too', () => {
  for (const [name, theme] of [['light', light], ['dark', Object.assign({}, light, dark)]]) {
    for (const ink of ['ink', 'ink-2', 'amber-ink', 'red-ink']) {
      for (const ground of ['shell', 'press']) assert.ok(contrast(theme[ink], theme[ground]) >= 4.5, `${name}: ${ink} on ${ground} is ${contrast(theme[ink], theme[ground]).toFixed(2)}`);
    }
  }
});

test('amber as a fill is the lamp\'s amber where that is dark enough to write with, and a lighter one than the ink where it is not', () => {
  assert.equal(dark['amber-fill'], dark.amber);
  assert.equal(dark['amber-fill'], dark['amber-ink']);
  assert.ok(contrast(light['amber-fill'], light.shell) > 3);
  assert.ok(contrast(light['amber-fill'], light.shell) < contrast(light['amber-ink'], light.shell));
});
