// How a usage figure stands against an even pace: the pace that would use
// exactly 100% of a window by the time it resets. Halfway through the week an
// even pace has used 50%; a figure reading 60% then is 10 points over it and
// will run out before the reset if it goes on as it has, and one reading 40%
// is 10 points under it, on course to end the week at 80%.
//
// From that, the two things the widget says about a limit: where it is heading
// (what it will have reached by its reset, or when it runs out before that),
// and how much attention that wants.
//
// Shared by the page, which draws it, and the tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WidgetPace = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const HOUR = 60 * 60 * 1000;
  // how long each figure's window is, by its key (lib/usage.js), for a figure
  // that does not say so itself (lib/codex-usage.js's do)
  const WINDOW_MS = { session: 5 * HOUR, weekly: 7 * 24 * HOUR, model: 7 * 24 * HOUR };
  // a reset time may be a little further off than a whole window (it is
  // rounded by whoever reports it); any more and it is not this window's
  const SLACK_MS = 5 * 60 * 1000;
  // Figures are whole percents, so in a window's first moments one reply reads
  // as a pace that would empty it in minutes. Until this much of the window
  // has passed, nothing is said of where a figure leads.
  const SETTLED = 0.02;
  // For the same reason a point or two either side of an even pace is on it:
  // that much is one reply, and nothing to act on.
  const TOLERANCE = 3;
  const NEAR = 90; // a figure this high is nearly at its limit

  // How long a figure's window is, in ms; 0 when there is no telling.
  const span = (bar) => (bar && (bar.windowMs > 0 ? bar.windowMs : WINDOW_MS[bar.key])) || 0;

  // bar: { key, percent, resetsAt, windowMs }. Returns null when there is no telling: a
  // window with no reset time (one that has not begun), or one that has reset.
  //
  //   expected   what an even pace would have used by now, 0 to 100
  //   elapsed    how much of the window has passed, 0 to 1
  //   points     percent - expected, rounded: above 0 is over the pace
  //   state      'over' or 'under' by TOLERANCE points or more, else 'even':
  //              by the difference as it is, not as it is said (2.6 points
  //              over are said as three, and are on the pace)
  //   settled    whether enough of the window has passed to say where it leads
  //   projected  the percent it reaches by the reset going on as it has (it
  //              may be more than 100); null until settled
  //   runsOutAt  when it reaches 100% going on as it has, if it is over the
  //              pace and that is before the reset; null otherwise, once it is
  //              already there, and until settled
  function of(bar, now) {
    const windowMs = span(bar);
    if (!windowMs || !bar.resetsAt || !Number.isFinite(bar.percent)) return null;
    const left = bar.resetsAt - now;
    if (!(left > 0) || left > windowMs + SLACK_MS) return null;
    const passed = windowMs - Math.min(left, windowMs);
    const elapsed = passed / windowMs;
    const expected = elapsed * 100;
    // (half a point either way is a point, over as under)
    const apart = bar.percent - expected;
    const points = Math.sign(apart) * Math.round(Math.abs(apart)) || 0;
    const state = apart >= TOLERANCE ? 'over' : apart <= -TOLERANCE ? 'under' : 'even';
    const settled = elapsed >= SETTLED;
    const projected = settled ? Math.round(bar.percent / elapsed) : null;
    let runsOutAt = null;
    if (state === 'over' && bar.percent < 100 && settled) {
      const at = bar.resetsAt - windowMs + (passed * 100) / bar.percent;
      if (at < bar.resetsAt) runsOutAt = Math.max(now, Math.round(at));
    }
    return { expected, elapsed, points, state, settled, projected, runsOutAt };
  }

  // How much attention a figure wants, by where it is heading and not by how
  // full it is: 95% with three minutes of its window left is no worry, and 40%
  // a tenth of the way in is one.
  //   'red'    it is at its limit, or nearly there and over the pace
  //   'amber'  going on as it has, it runs out before it resets
  //   ''       it lasts
  // One with no pace to judge it by (a limit with no window) is amber once it
  // is nearly gone, since nothing better can be said.
  function tone(percent, pace) {
    if (percent >= 100) return 'red';
    if (!pace) return percent >= NEAR ? 'amber' : '';
    if (pace.state !== 'over') return '';
    if (percent >= NEAR) return 'red';
    return pace.runsOutAt ? 'amber' : '';
  }

  // A figure read this long ago is too old to go by: on the panel it is drawn
  // dim, with when it was read.
  const STALE_MS = 15 * 60 * 1000;

  // Is this figure ({ percent, resetsAt, asOf }) too old to go by? One read
  // `after` or longer ago, with one exception: an agent at its limit stops
  // replying, and its figures stop coming, so one that is full stays as it
  // was read until its window resets. That takes a reset to wait for. A full
  // one with none (a spending cap may have none) cannot roll over by the
  // clock either, and would read as reached, at red, for as long as it was
  // kept, whatever had been done about it since: it grows old like any other.
  // One whose window has reset since it was read is shown as nothing used,
  // and that is not an old figure.
  function stale(bar, now, after = STALE_MS) {
    if (!bar || (bar.resetsAt && now >= bar.resetsAt)) return false;
    if (now - (bar.asOf || 0) < after) return false;
    return !(bar.percent >= 100 && bar.resetsAt > now);
  }

  // Codex's further limits, each some model's own, are keyed "<limit>:<window>"
  // (lib/codex-usage.js); the plan's own have no colon.
  const isFurther = (key) => String(key).includes(':');

  // Which of one agent's figures ([{ key, percent, resetsAt, windowMs }]) are
  // held by another: for each, the place in the list of the one that holds it,
  // or -1. A limit over a longer window that is reached holds those over
  // shorter ones that reset before it does (or have not begun): with the week
  // used up, what is left of the five hours cannot be used and cannot run out,
  // and its own reset brings nothing back. Held by two, it is held by the one
  // that resets last, which is the one being waited for. One model's limit and
  // a limit on spend are measured by something else, and neither hold nor are
  // held.
  function holders(list, now) {
    const all = list || [];
    const plain = (b) => Boolean(b) && !isFurther(b.key) && b.key !== 'model' && b.key !== 'spend' && span(b) > 0;
    return all.map((b, i) => {
      let by = -1;
      if (!plain(b)) return by;
      all.forEach((l, j) => {
        if (j === i || !plain(l) || !(l.percent >= 100) || !(l.resetsAt > now) || !(span(l) > span(b))) return;
        if (b.resetsAt && !(b.resetsAt < l.resetsAt)) return;
        if (by < 0 || l.resetsAt > all[by].resetsAt) by = j;
      });
      return by;
    });
  }

  // The one of these figures ([{ percent, pace, held }]) that binds first. It
  // is what the lamp's ring shows. One at its limit comes before any that is
  // not; then the one that runs out soonest, of those that run out before
  // they reset; then the fullest, whatever its colour. One that is held by another (see holders)
  // gives way to every one that is not: it is the other that binds. How old a
  // figure is does not come into it: what is used of a window only grows
  // until it resets, so an old 71% still binds before a new 9%. Returns null
  // when there are none.
  function tightest(list) {
    const all = (list || []).filter((r) => r && Number.isFinite(r.percent));
    // [how pressing, and among those as pressing, which first]
    const weigh = (r) => {
      if (r.held) return [-1, r.percent];
      if (r.percent >= 100) return [2, 0];
      if (r.pace && r.pace.runsOutAt) return [1, -r.pace.runsOutAt];
      return [0, r.percent];
    };
    let best = null;
    let most = null;
    for (const r of all) {
      const w = weigh(r);
      if (!most || w[0] > most[0] || (w[0] === most[0] && w[1] > most[1])) {
        most = w;
        best = r;
      }
    }
    return best;
  }

  // The one of these figures that most wants saying aloud: the most pressing
  // (as tightest has it) of those at red, whether or not it is the one that
  // binds first. Half an hour into five hours, 80% of them runs out soonest
  // and is what the dial shows, in amber; a week at 92% and over its pace is
  // the one at red. One that is held by another is at nothing. Returns null
  // when none is at red.
  //
  // Of several that are used up, one whose line has not been looked at yet is
  // news, and comes first (`looked` says of one whether it has). One with no
  // reset to wait for cannot be looked at and give way, so any that can is said
  // before it. With all of them looked at there is a timer and no line
  // (page.js: timed), and it is for the agent that can be used again first:
  // of one agent's own it is the one tightest has, as on the dial.
  function reddest(list, looked = (r) => r.looked) {
    const red = (list || []).filter((r) => r && !r.held && tone(r.percent, r.pace) === 'red');
    const usedUp = red.filter((r) => r.percent >= 100);
    if (!usedUp.length) return tightest(red);
    const news = usedUp.filter((r) => !looked(r));
    if (news.length) return tightest(news.filter((r) => r.resetsAt)) || tightest(news);
    const each = usedUp.filter((r, i) => usedUp.findIndex((o) => o.provider === r.provider) === i);
    return each.reduce((a, b) => (b.resetsAt < a.resetsAt ? b : a));
  }

  // What a limit is called: the length of its window, and whose it is when it
  // is one model's. (lib/usage.js and lib/codex-usage.js name them shortly: 5h,
  // Week, and the model alone.)
  function limitName(bar) {
    if (bar.key === 'session' && bar.label === '5h') return '5 hours';
    if (bar.key === 'model') return `Week \u00b7 ${bar.label}`;
    return bar.label;
  }

  // The names of one agent's limits, as they are shown. A further limit may
  // have two windows, and both go by the model's name: where two would read
  // alike, each is said with its window (its title, lib/codex-usage.js).
  function limitNames(bars) {
    const names = (bars || []).map(limitName);
    return names.map((name, i) => {
      const alike = names.indexOf(name) !== names.lastIndexOf(name);
      return (alike && bars[i].title) || name;
    });
  }

  // A limit as it is named in a sentence, where the panel's column of names is
  // not there to say what "5 hours" are: "5-hour limit", "week", and one
  // model's by the model, "Fable week". `lim` has its name as shown. A model's
  // name keeps its capital wherever it stands.
  function limitSpoken(lim) {
    if (lim.key === 'model') return `${lim.label} week`;
    if (lim.key === 'session' && lim.label === '5h') return '5-hour limit';
    if (isFurther(lim.key)) return lim.name;
    return `${lim.name.charAt(0).toLowerCase()}${lim.name.slice(1)}`;
  }

  // Which limit the lamp's ring shows is the user's to choose (Settings, Plan
  // usage): AUTO, the one that binds first, or one limit by name, written
  // "<agent>:<key>" ("claude:weekly").
  const AUTO = 'auto';
  const choiceOf = (agent, key) => `${agent}:${key}`;
  const isChoice = (v) => typeof v === 'string' && (v === AUTO || /^[a-z]{1,20}:[\w.:-]{1,48}$/.test(v));

  // What there is to choose from, for the settings page: [{ value, label }],
  // the one that binds first and then every limit of every agent followed.
  //   agents     [{ id, name }], the ones followed
  //   providers  [{ id, bars }], the figures there are just now
  //   chosen     what is chosen now
  // An agent's two usual limits are offered whether or not it has figures yet,
  // so the choice can be made before the first reply; and what is chosen stays
  // on the list while it has none, so it is not lost to sight.
  const USUAL = [
    { key: 'session', label: '5h' },
    { key: 'weekly', label: 'Week' },
  ];
  const WINDOW_SAID = { session: '5h', daily: 'Day', weekly: 'Week', monthly: 'Month', annual: 'Year' };
  // what a chosen limit that has no figure is called, from its key alone
  function lostName(key) {
    if (key === 'model') return 'Week, one model';
    if (!isFurther(key)) return key;
    const [limit, window] = key.split(':');
    return `${limit.replace(/[_-]+/g, ' ')}, ${WINDOW_SAID[window] || window}`;
  }
  function choices({ agents = [], providers = [], chosen = AUTO } = {}) {
    const out = [{ value: AUTO, label: 'The limit that binds first' }];
    for (const agent of agents) {
      const own = (providers.find((p) => p.id === agent.id) || {}).bars || [];
      const bars = [...USUAL.filter((u) => !own.some((b) => b.key === u.key)), ...own];
      // (the usual two first, in their order, then whatever else it has)
      const rank = (b) => {
        const i = USUAL.findIndex((u) => u.key === b.key);
        return i < 0 ? USUAL.length : i;
      };
      bars.sort((a, b) => rank(a) - rank(b));
      const names = limitNames(bars);
      bars.forEach((b, i) => out.push({ value: choiceOf(agent.id, b.key), label: `${agent.name}: ${names[i]}` }));
    }
    if (isChoice(chosen) && !out.some((c) => c.value === chosen)) {
      // (a further limit's key has a colon of its own: the agent ends at the first)
      const id = chosen.slice(0, chosen.indexOf(':'));
      const agent = agents.find((a) => a.id === id);
      out.push({ value: chosen, label: `${agent ? agent.name : id}: ${lostName(chosen.slice(id.length + 1))} (no figures now)` });
    }
    return out;
  }

  // The one of these figures ([{ provider, key }]) that was chosen for the
  // ring, or null: when the choice is the one that binds first, and when the
  // chosen limit has no figure just now (the ring then shows what binds first,
  // rather than nothing).
  function chosen(list, choice) {
    if (!isChoice(choice) || choice === AUTO) return null;
    return (list || []).find((r) => r && choiceOf(r.provider, r.key) === choice) || null;
  }

  return { WINDOW_MS, TOLERANCE, NEAR, STALE_MS, AUTO, span, of, tone, stale, holders, tightest, reddest, limitName, limitNames, limitSpoken, isChoice, choices, chosen };
});
