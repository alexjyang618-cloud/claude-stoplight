// What the page works out for itself, apart from the drawing of it, so that it
// can be tested.
//
// Shared by the page and the tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetPage = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // What a session's light says: needing the user, stopped by an error nobody
  // has looked at, at work, or ready.
  const lightOf = (s) => (s.wait ? 'permission' : s.failure && s.unread ? 'failed' : s.state);

  // The sessions the lamp's spoken label names: those that make it what it is.
  // (One that stopped on an error keeps the error once it has been looked at,
  // and is then as ready as any other.)
  const lampNames = (lamp, sessions) => sessions.filter((s) => (lamp === 'failed' ? lightOf(s) === 'failed' : s.state === lamp)).map((s) => s.label);

  // A folder as it is said: the user's own folder is written ~, so a path on
  // show says no more about them than it must. (C:\Users\name\dev\x is
  // ~\dev\x.) `home` is their folder as main has it: another's, or
  // C:\Users\Public, is not theirs and is said as it is.
  function tildePath(cwd, home) {
    const path = String(cwd || '');
    const own = String(home || '').replace(/[\\/]+$/, '');
    if (!own) return path;
    // (Windows takes either slash, and either case, for the same folder)
    const written = (p) => (/^[A-Za-z]:/.test(own) ? p.replace(/\//g, '\\').toLowerCase() : p);
    const rest = path.slice(own.length);
    return written(path.slice(0, own.length)) === written(own) && /^($|[\\/])/.test(rest) ? `~${rest}` : path;
  }

  // A finished turn is seen once its row has been in view for this long.
  const SEEN_MS = 800;

  // Looks again at which unread rows are in view: `shown`, a Set of ids.
  // `inView` (a Map, kept between looks) says since when each has been. Returns
  // the ids that are to be said to have been seen, each of them once: those
  // that have now been in view long enough, among them one that has just left
  // it. One that left sooner counts from the beginning should it come back.
  function look(inView, shown, now) {
    const seen = [];
    for (const [id, row] of inView) {
      if (!row.told && now - row.since >= SEEN_MS) {
        row.told = true;
        seen.push(id);
      }
      if (!shown.has(id)) inView.delete(id);
    }
    for (const id of shown) if (!inView.has(id)) inView.set(id, { since: now, told: false });
    return seen;
  }

  // The order the rows stand in: main's (the most urgent first, by rank and
  // then by how long), except that a finished turn seen while the panel is open
  // stays where it was till the panel shuts: a row must not move off because it
  // was looked at. `seen`: id -> { rank, since }, as the session was then.
  function rowOrder(sessions, seen) {
    const rank = (s) => {
      const was = seen.get(s.id);
      // (4 is a ready session with nothing new to see: lib/sessions.js)
      return was && was.since === s.since && s.rank === 4 ? was.rank : s.rank;
    };
    return [...sessions].sort((a, b) => rank(a) - rank(b) || a.since - b.since);
  }

  return { SEEN_MS, lightOf, lampNames, tildePath, look, rowOrder };
});
