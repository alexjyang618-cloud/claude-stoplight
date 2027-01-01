// Installing an update that has been downloaded.
//
// The updater is asked to quit and run the installer. When it cannot (the
// installer is not where it was put, say) it reports that as an error, before
// it returns, and does not quit. The user has asked for a restart and sees
// none, so they are told why.

// The start of what an error says, for a sentence.
const reason = (err) => (String((err && err.message) || err || '').split('\n')[0].trim() || 'no reason was given').slice(0, 120);

// Returns null when the app is on its way out to install it, or why it is not.
function install(updater) {
  let why = null;
  const failed = (err) => {
    why = reason(err);
  };
  updater.on('error', failed);
  try {
    updater.quitAndInstall();
  } catch (err) {
    failed(err);
  } finally {
    updater.removeListener('error', failed);
  }
  return why;
}

module.exports = { install };
