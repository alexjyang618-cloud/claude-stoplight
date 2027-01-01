// What picture.js and strip.js share.

// The command line's options: --name value, or --name alone for true.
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

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// To be run in the page in the same breath as it opens the panel: stops it as
// it is `ms` after that. Every transition is put at that moment of itself and
// held there, and the lamp's division (app.js: drawSplit) is drawn at that
// frame and no further. What repeats for ever, a light's breathing, is held
// where it is.
const freeze = (ms) => `
  for (const a of document.getAnimations()) {
    a.pause();
    if (a.effect.getComputedTiming().iterations !== Infinity) a.currentTime = ${Number(ms)};
  }
  if (split) {
    cancelAnimationFrame(split.frame);
    drawSplit(${Number(ms)});
  }`;

module.exports = { args, wait, freeze };
