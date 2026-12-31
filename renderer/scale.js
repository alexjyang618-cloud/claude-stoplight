// A usage figure drawn on a scale that it shares with the others.
//
// A limit is so much to use in so much time, and what matters about it is how
// the one stands against the other. So each is drawn as a track the length of
// its window, and every track is slid along until the present moment in it is
// under one needle, which they all share. Left of the needle is the part of
// the window that has passed, and right of it the part still to come. The
// track is filled from its start as far as what has been used: a filling that
// stops short of the needle is in hand, and one that runs past it has been
// used ahead of an even pace, which is the part drawn in amber. One look down
// the needle says how every limit stands.
//
// A track is in blocks, the window's own parts: the hours of five, the days of
// a week. What has passed is drawn as blocks, and what is to come as a line:
// there is nothing in it yet.
//
// Shared by the page, which draws it, and the tests. Lengths are in the page's
// own units; nothing here knows about colours, only which part is which.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetScale = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const HOUR = 60 * 60 * 1000;
  const LENGTH = 150; // a track: any window, whatever its length in time
  const ZONE = 2 * LENGTH; // room for a track that has only begun, and for one about to end
  const NEEDLE = LENGTH; // where the needle is in that room
  const HEIGHT = 6;
  const GAP = 2; // between two blocks
  const AHEAD = 2; // how thick the part of a track still to come is drawn

  // How many blocks a window is in: its hours when it is hours long, its days
  // when it is a week, its weeks when it is a month.
  function partsFor(windowMs) {
    const hours = windowMs / HOUR;
    if (!(hours > 0)) return 4;
    if (hours <= 12) return Math.max(2, Math.round(hours));
    if (hours <= 36) return 6;
    if (hours <= 8 * 24) return 7;
    if (hours <= 45 * 24) return 4;
    return 12;
  }

  const clamp = (v) => Math.max(0, Math.min(1, v));

  // The pieces of one track: [{ x, w, kind }], kind being 'track' (a block of
  // it, or the part of one, that has passed), 'ahead' (the same, still to
  // come), 'used' (filled, within an even pace) or 'over' (filled, beyond it).
  //   used     0 to 1
  //   elapsed  how much of the window has passed, 0 to 1; null when there is
  //            no telling (a window that has not begun, or one whose length is
  //            not known): its filling then ends at the needle, since nothing
  //            can be said of it either way
  //   parts    how many blocks
  // Every x and w is a whole number, so that a block's edges are sharp.
  function track({ used, elapsed, parts }) {
    const u = clamp(used);
    const known = elapsed !== null && elapsed !== undefined;
    const e = known ? clamp(elapsed) : u;
    // (so that the present moment in it is under the needle, to the pixel)
    const start = NEEDLE - Math.round(e * LENGTH);
    const at = (t) => start + Math.round(t * LENGTH);
    const n = Math.max(1, Math.floor(parts) || 1);
    const pace = known && u > e ? at(e) : at(u);
    const end = at(u);
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = at(i / n) + (i ? GAP / 2 : 0);
      const b = at((i + 1) / n) - (i < n - 1 ? GAP / 2 : 0);
      if (b <= a) continue;
      // what of it has passed, and what is still to come: the needle parts them
      const past = Math.min(b, Math.max(a, NEEDLE));
      if (past > a) out.push({ x: a, w: past - a, kind: 'track' });
      if (b > past) out.push({ x: past, w: b - past, kind: 'ahead' });
      const usedTo = Math.min(b, pace);
      if (usedTo > a) out.push({ x: a, w: usedTo - a, kind: 'used' });
      const from = Math.max(a, pace);
      const to = Math.min(b, end);
      if (to > from) out.push({ x: from, w: to - from, kind: 'over' });
    }
    return out;
  }

  // The same as the inside of an svg ZONE wide and `height` high.
  function draw(spec, height) {
    return track(spec)
      .map((p) => {
        // (what is to come is a line, not a block: there is nothing in it yet)
        const h = p.kind === 'ahead' ? AHEAD : HEIGHT;
        return `<rect class="s-${p.kind}" x="${p.x}" y="${(height - h) / 2}" width="${p.w}" height="${h}"/>`;
      })
      .join('');
  }

  return { LENGTH, ZONE, NEEDLE, HEIGHT, GAP, partsFor, track, draw };
});
