const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => ipcRenderer.on(channel, (_event, data) => cb(data));

contextBridge.exposeInMainWorld('stoplight', {
  // widget
  onState: on('state'),
  onConfig: on('config'),
  onUsage: on('usage'),
  // tokens and sessions over the last day, week and 30 days (lib/activity.js)
  onActivity: on('activity'),
  onReact: on('react'),
  // whether the pointer is on the widget, and while the panel is open, where
  onHover: on('hover'),
  onPointer: on('pointer'),
  // the tray icon was clicked: open the panel and keep it open, or close it
  onToggle: on('toggle'),
  // what the widget is right now: { open, pinned, usage, rects }
  live: (region) => ipcRenderer.send('widget:live', region),
  // finished turns that have been in view for a moment
  seen: (ids) => ipcRenderer.send('widget:seen', ids),
  focusSession: (id) => ipcRenderer.send('widget:focus-session', id),
  // a right-click on a session
  sessionMenu: (ids) => ipcRenderer.send('widget:session-menu', ids),
  // settings page
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.send('settings:save', s),
  settingsHeight: (px) => ipcRenderer.send('settings:height', px),
});
