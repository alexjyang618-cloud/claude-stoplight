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

module.exports = { listen, takeOver };
