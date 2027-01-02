const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => ipcRenderer.on(channel, (_event, data) => cb(data));

contextBridge.exposeInMainWorld('telltale', {
  // widget
  onState: on('state'),
  onConfig: on('config'),
  onUsage: on('usage'),
  // tokens and sessions over the last day, week and 30 days (lib/activity.js),
  // and the day's work (lib/stats.js)
  onActivity: on('activity'),
  onReact: on('react'),
  // whether the pointer is on the widget, and while the panel is open, where
  onHover: on('hover'),
  onPointer: on('pointer'),
  // the tray icon was clicked: open the panel and keep it open, or close it
  onToggle: on('toggle'),
  // what the widget is right now: { open, pinned, usage, rects }
  live: (region) => ipcRenderer.send('widget:live', region),
  // finished turns that have been in view for a moment, or (`opened`) that the
  // panel was opened on: [{ id, at }], the session and which turn of it
  seen: (turns, opened) => ipcRenderer.send('widget:seen', turns, opened === true),
  // the line that says for how long a limit is used up has been looked at:
  // { agent, key, resetsAt }
  looked: (limit) => ipcRenderer.send('widget:looked', limit),
  focusSession: (id) => ipcRenderer.send('widget:focus-session', id),
  // a right-click on a session
  sessionMenu: (id) => ipcRenderer.send('widget:session-menu', id),
  // allow or deny what a session is asking for; `always`: a yes that holds
  // from now on, by the rule Claude Code suggested for it
  answer: (ask, allow, always) => ipcRenderer.send('widget:answer', ask, allow, always === true),
  // take a session off the widget, and take that back
  remove: (id) => ipcRenderer.send('widget:remove', id),
  restore: (id) => ipcRenderer.send('widget:restore', id),
  // one was taken off: { id, label }
  onRemoved: on('removed'),
  // something to say on a session's row: { id, text }
  onNote: on('note'),
  // a menu is up over the panel, which stays as it is until it has gone
  onHold: on('hold'),
  // the panel is to shut (Alt+F4 with the keyboard on it)
  onShut: on('shut'),
  // settings page
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  // they have changed behind the page's back (a status line install has settled, an update is ready)
  onSettings: on('settings'),
  // one of the page's buttons: resolves to { note }
  settingsAction: (name) => ipcRenderer.invoke('settings:action', name),
  choosingShortcut: (on) => ipcRenderer.send('settings:choosing', on),
  settingsHeight: (px) => ipcRenderer.send('settings:height', px),
});
