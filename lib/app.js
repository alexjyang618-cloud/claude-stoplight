// What the widget is called, and what it was called before.
//
// Up to 2.0 it was Clawd, in a package named claude-stoplight. Those names are
// in files it shares with other programs (the hooks and the status line command
// in Claude Code's settings.json) and in where it kept its own, so they are
// still recognised wherever something of ours has to be found, replaced or
// taken out. Nothing new is ever written under them.

const NAME = 'Telltale';
const SLUG = 'telltale'; // in paths, routes and file names

// The first part of every route the widget listens on, and the mark by which a
// command of ours is told from anyone else's.
const ROUTE = `/${SLUG}`;

const LEGACY = {
  name: 'Clawd',
  slug: 'claude-stoplight',
  route: '/claude-stoplight',
  dataDir: '.claude-stoplight', // in the user's home folder
  wrapper: 'clawd-statusline.ps1',
  updaterCache: 'claude-stoplight-updater', // in %LOCALAPPDATA%: installers an update had downloaded
};

module.exports = { NAME, SLUG, ROUTE, LEGACY };
