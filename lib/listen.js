// Listening on a port, and moving to another one without giving up the one in
// use until the new one is had: the hooks go on being heard if it cannot be.
// The servers are handed in, so this can be tried with any.

// Resolves to null once `server` is listening on `port`, or to the error that
// says why it cannot.
function listen(server, port) {
  return new Promise((resolve) => {
    server.once('error', resolve);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', resolve);
      resolve(null);
    });
  });
}

// `next` takes over from `server`, on `port`. Resolves to null once it has, with
// `server` closed; or to why it could not, with `server` as it was. `keep`, where
// it is given, is asked once the port is had and before the old one is let go:
// where it says no, the new one is given back.
async function takeOver(server, next, port, keep) {
  const err = await listen(next, port);
  if (err) return err;
  if (keep && !keep()) {
    next.close();
    return Object.assign(new Error('the change of port could not be kept'), { code: 'NOTKEPT' });
  }
  if (server) server.close();
  return null;
}

// Listens on `port` as soon as it can be had: tried at once, and then every
// `every` ms, since whoever has it may let it go. Each try is with a server of
// its own from `make`. `had` is given the one that got it, and `failed` the
// first error, and no later one. Returns what to call when it is no longer wanted.
function insist(make, port, { every, had, failed }) {
  let stopped = false;
  let timer = null;
  let told = false;
  const go = async () => {
    const server = make();
    const err = await listen(server, port);
    if (stopped) {
      if (!err) server.close();
      return;
    }
    if (!err) {
      had(server);
      return;
    }
    timer = setTimeout(go, every);
    if (told) return;
    told = true;
    failed(err);
  };
  go();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

// What the user is told of a port that could not be had at the start, while it
// goes on being tried: { title, body }. `before`: the widget this one replaces,
// which listened on the same port and may still be running.
function missing(err, port, { name, before }) {
  const inUse = err.code === 'EADDRINUSE';
  return {
    title: inUse ? `Port ${port} is already in use` : `Port ${port} could not be opened (${err.code || err.message})`,
    body: `Nothing is heard from the hooks until it can be had. ${name} tries again every half minute. ${inUse ? `Quit ${before} if it is still running, or pick` : 'Or pick'} another port in Settings.`,
  };
}

module.exports = { listen, takeOver, insist, missing };
