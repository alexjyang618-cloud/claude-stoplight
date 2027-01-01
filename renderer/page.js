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

  return { lightOf, lampNames, tildePath };
});
