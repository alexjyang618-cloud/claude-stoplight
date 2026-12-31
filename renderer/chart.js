// The arithmetic of what the plates draw and list: shares of a whole, the days
// of a fortnight as bars, and a folder's path in the room there is for it.
//
// Shared by the page, which draws it, and the tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetChart = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DAYS_LEAST = 7; // a chart of fewer days than this would not read as one
  const SHOWS = 2; // the least a bar is drawn, when there is anything in it

  // How much of a whole a part is, in words. Something is never "0%", and never
  // "100%" while there is anything else.
  function share(part, all) {
    if (!(part > 0) || !(all > 0)) return '0%';
    const percent = (part / all) * 100;
    if (percent < 1) return '<1%';
    return `${part < all ? Math.min(99, Math.round(percent)) : 100}%`;
  }

  // And as a bar, in whole pixels, `full` being the length of all of it.
  function length(part, all, full) {
    if (!(part > 0) || !(all > 0)) return 0;
    return Math.max(SHOWS, Math.min(full, Math.round((part / all) * full)));
  }

  // The tokens of each of the last days ([{ at, tokens }], today last), drawn
  // to the tallest of them: { peak, bars: [{ at, tokens, h }] }, peak being
  // that day (the latest, of two the same) and h how high each stands. The
  // days before there was anything are left out, down to a week. Returns null
  // when there is nothing in any.
  function days(list, high) {
    const all = list || [];
    const most = Math.max(0, ...all.map((d) => d.tokens));
    if (!most) return null;
    const first = all.findIndex((d) => d.tokens > 0);
    const kept = all.slice(Math.min(first, Math.max(0, all.length - DAYS_LEAST)));
    return {
      peak: kept.filter((d) => d.tokens === most).pop(),
      bars: kept.map((d) => ({ at: d.at, tokens: d.tokens, h: length(d.tokens, most, high) })),
    };
  }

  // Which of these places along a line is nearest to x; -1 when there are none.
  // (A day with next to nothing in it is as easy to point at as a full one, and
  // so is the gap between two.)
  function nearest(x, places) {
    let best = -1;
    places.forEach((p, i) => {
      if (best < 0 || Math.abs(p - x) < Math.abs(places[best] - x)) best = i;
    });
    return best;
  }

  // A path in `most` characters or so. What tells one folder from another is
  // its end, and whose it is its start: it is folders in the middle that go.
  function fold(path, most) {
    const text = String(path || '');
    if (text.length <= most) return text;
    const sep = text.includes('\\') ? '\\' : '/';
    const parts = text.split(sep);
    if (parts.length < 2) return text;
    const last = parts.pop();
    // (a path from the root of a disk begins with nothing, and one on a network with two)
    const lead = parts.findIndex((p) => p) + 1;
    const from = parts.splice(0, lead);
    while (parts.length && [...from, '\u2026', ...parts, last].join(sep).length > most) parts.shift();
    return [...from, '\u2026', ...parts, last].join(sep);
  }

  return { DAYS_LEAST, share, length, days, nearest, fold };
});
