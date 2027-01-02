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

  // A colour part of the way from one to another, each as [red, green, blue]:
  // `k` is how far, from 0 to 1. (What the one light is drawn in as the red
  // housing leaves it: app.js, drawSplit.)
  const mix = (from, to, k) => from.map((c, i) => Math.round(c + (to[i] - c) * Math.max(0, Math.min(1, k))));

  // And from one of a light's colours to another, by way of the colours
  // between them round the wheel, not straight across it: from red to green
  // it goes through amber, as a traffic light would, and is never the brown
  // that red and green make mixed. (A light that comes from the one light's
  // colour to its own.) A colour with no hue in it is mixed straight.
  function tint(from, to, k) {
    // a colour as where it is round the wheel (in sixths), how strong, and how light
    const wheel = (c) => {
      const [r, g, b] = c.map((v) => v / 255);
      const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
      const span = most - least;
      const light = (most + least) / 2;
      const hue = !span ? 0 : most === r ? ((g - b) / span + 6) % 6 : most === g ? (b - r) / span + 2 : (r - g) / span + 4;
      return [hue, span ? span / (1 - Math.abs(2 * light - 1)) : 0, light];
    };
    const [a, b] = [wheel(from), wheel(to)];
    if (a[1] < 0.1 || b[1] < 0.1) return mix(from, to, k);
    const far = Math.max(0, Math.min(1, k));
    const turn = ((b[0] - a[0] + 9) % 6) - 3; // the short way round
    const hue = (a[0] + turn * far + 6) % 6;
    const strong = a[1] + (b[1] - a[1]) * far;
    const light = a[2] + (b[2] - a[2]) * far;
    const span = (1 - Math.abs(2 * light - 1)) * strong;
    const part = (at) => {
      const x = (at + hue) % 6;
      return Math.round((light - span / 2 + span * Math.max(0, Math.min(1, Math.min(x, 4 - x)))) * 255);
    };
    return [part(2), part(0), part(4)];
  }

  // The sessions the lamp's spoken label names: those that make it what it is.
  // (One that stopped on an error keeps the error once it has been looked at,
  // and is then as ready as any other.) One that runs in the cloud is said to.
  const lampNames = (lamp, sessions) => sessions.filter((s) => (lamp === 'failed' ? lightOf(s) === 'failed' : s.state === lamp)).map((s) => (s.cloud ? `${s.label} (in the cloud)` : s.label));

  // A session that runs in the cloud (lib/cloud.js) is on its maker's servers
  // and not on this computer, and `cloud` says where it works there; every
  // other session has none. It has no call, folder or prompt to speak of, and
  // can be answered only on its own page.

  // Where it is, in words.
  const whereCloud = (cloud) => (cloud && cloud.repo ? `In the cloud \u00b7 ${cloud.repo}` : 'In the cloud');

  // What its row is about when it asks nothing: what its service says it is
  // doing, or what it ended with when it stopped, and failing that where it is.
  function cloudAbout(s) {
    if (s.state === 'working') return s.subject || 'Working in the cloud';
    return (s.failure && s.said) || whereCloud(s.cloud);
  }

  // Whose a session is, as its plate has it. `name` is its agent's.
  const whoseSaid = (name, s) => (s.cloud ? `${name} \u00b7 in the cloud` : name);

  // And as its mark is labelled for a screen reader: whose it is where there is
  // more than one agent to tell apart (`many`), and that it is in the cloud;
  // '' when there is neither to say.
  const whoseSpoken = (name, s, many) => (s.cloud ? (many ? `${name}, in the cloud` : 'In the cloud') : many ? name : '');

  // What its row's spoken label adds after its name, given what the row says it
  // is about: nothing where that has said it already.
  const cloudSpoken = (s, about) => (s.cloud && !/^(In|Working in) the cloud\b/.test(about) ? 'in the cloud' : '');

  // What a click on it does, as its plate says.
  const cloudOpens = (s) => (s.wait ? 'Answer it on its page: a click opens it in the browser.' : 'A click opens it in the browser.');

  // What the word beside the resting lamp is about, the first of these that
  // there is:
  //   'asked'     the user is waited for
  //   'stopped'   a turn stopped on an error
  //   'finished'  turns have finished and not been looked at (`unread` of them):
  //               said until the panel is opened on it (seenOnOpening)
  //   'wait'      a limit is used up, and it is known when it resets
  //   'limit'     anything else there is to say of a limit at red
  //   ''          nothing
  // `lim` is the limit at red that most wants saying, if any is.
  function restAbout(lamp, unread, lim) {
    if (lamp === 'permission') return 'asked';
    if (lamp === 'failed') return 'stopped';
    if (unread > 0) return 'finished';
    if (!lim) return '';
    return lim.percent >= 100 && lim.resetsAt ? 'wait' : 'limit';
  }

  // Reset times this close are the same window's (lib/limits.js has the same).
  const SAME_WINDOW_MS = 5 * 60 * 1000;

  // That a limit is used up is news once. Its line is said in full until it
  // has been looked at; from then on, for as long as that window lasts, the
  // wait is a timer beside the lamp and no line (which would stand there for
  // hours, or days). Is it the timer now? Only the wait for a reset is ever;
  // and only of a limit whose window's length is known (`span`, in ms), since
  // the timer's ring is the share of it still to wait. `seen` is the reset
  // time of the window in which the line was looked at here, if it was;
  // `lim.looked` is main saying that it was, before this page was loaded.
  function timed(about, lim, seen) {
    return about === 'wait' && lim.span > 0 && lookedAt(lim, seen);
  }

  // Has the line of this limit been looked at, in the window it is in now?
  // (`seen` as for timed)
  function lookedAt(lim, seen) {
    return Boolean(lim.looked) || Math.abs(seen - lim.resetsAt) <= SAME_WINDOW_MS;
  }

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

  // Looks again at which unread rows are in view: `shown`, a Map of each one's
  // session id -> which turn of it the row shows, by when it ended (a
  // session's `unreadAt`). `inView` (a Map, kept between looks) says since
  // when each has been. Returns the turns that are to be said to have been
  // seen, [{ id, at }], each of them once: those that have now been in view
  // long enough, among them one that has just left it. One that left sooner
  // counts from the beginning should it come back.
  //
  // It is a turn that is in view, and not a session: a row that comes to show
  // another turn (a cloud session's that has finished again, or stopped, with
  // nothing seen of it at work in between) has shown that one from then.
  function look(inView, shown, now) {
    const seen = [];
    for (const [id, row] of inView) {
      if (!row.told && now - row.since >= SEEN_MS) {
        row.told = true;
        seen.push({ id, at: row.at });
      }
      if (!shown.has(id) || shown.get(id) !== row.at) inView.delete(id);
    }
    for (const [id, at] of shown) if (!inView.has(id)) inView.set(id, { since: now, told: false, at });
    return seen;
  }

  // That rule is for a turn that finishes while the panel is open. The word
  // beside the resting lamp, "Finished" or "2 finished", is another matter: to
  // open the panel on it is to have seen it, and all it counted, whether or
  // not each one's row came into view and however soon the panel shut again.
  // Which turns those are: every one that had finished and not been looked at,
  // if that is what the word was about (`about`, as restAbout has it) when the
  // panel opened. A turn that stopped on an error is not one of them: its word
  // is "Stopped", and it stays until its row has been looked at.
  //
  // Each is said with which turn it is, [{ id, at }] as look has them: main
  // hears of it a moment later, and the session may have finished another by
  // then, which the word did not count.
  function seenOnOpening(about, sessions) {
    return about === 'finished' ? sessions.filter((s) => s.unread && !s.failure).map((s) => ({ id: s.id, at: s.unreadAt })) : [];
  }

  // The sessions as the open panel shows them: as main has them, except that
  // a turn the opening counted as seen goes on being shown as it stood then,
  // marked and in its place, until the panel shuts. Main was told as the panel
  // opened, so that the word is gone for good by the time the housing is
  // back; the rows must not change at that, with the user just come to read
  // which of them had finished. `seen`: id -> { rank, since, opened } as the
  // session was when it was said to be seen; `opened` is true of one the
  // opening saw. One put to use since, or finished anew, is as main has it.
  function asOpened(sessions, seen) {
    return sessions.map((s) => {
      const was = seen.get(s.id);
      // (4 is a ready session with nothing new to see: lib/sessions.js)
      return was && was.opened && was.since === s.since && s.rank === 4 ? Object.assign({}, s, { unread: true, rank: was.rank }) : s;
    });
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

  // The list of sessions rests only where a row begins at its top (style.css).
  // These are for the two places that has to be worked out. `rows` are
  // [{ top, height }] as they are laid out, in any order, and `room` is how much
  // of the list shows.

  // Where the list has to stand for row `i` to be in sight, all of it, from
  // where it stands now (`from`); null when it is already. Brought into sight as
  // anything else is, flush with the far edge, it would then move to the
  // nearest row's top, which may put it out again.
  function reveal(rows, i, from, room) {
    const row = rows[i];
    if (row.top >= from - 1 && row.top + row.height <= from + room + 1) return null;
    const least = row.top + row.height - room;
    // (one taller than the room, or above it: its own top)
    if (row.top < from || least > row.top) return row.top;
    return Math.min(...rows.map((r) => r.top).filter((top) => top >= least - 1 && top <= row.top));
  }

  // How much space is wanted after the last row of a list that runs downwards,
  // for its end to be a place it can rest: without it, scrolled as far as it
  // goes, the row at its top is cut.
  function endSpace(rows, room) {
    const most = Math.max(...rows.map((r) => r.top + r.height)) - room;
    const next = rows.map((r) => r.top).filter((top) => top >= most - 1);
    return most > 0 && next.length ? Math.max(0, Math.min(...next) - most) : 0;
  }

  return { SEEN_MS, lightOf, mix, tint, lampNames, restAbout, timed, lookedAt, whereCloud, cloudAbout, whoseSaid, whoseSpoken, cloudSpoken, cloudOpens, tildePath, look, seenOnOpening, asOpened, rowOrder, reveal, endSpace };
});
