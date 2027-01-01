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

  return { lightOf, lampNames };
});
