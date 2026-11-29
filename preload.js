const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stoplight', {
  // widget
  onState: (cb) => ipcRenderer.on('state', (_event, data) => cb(data)),
  onConfig: (cb) => ipcRenderer.on('config', (_event, data) => cb(data)),
  onHover: (cb) => ipcRenderer.on('hover', (_event, data) => cb(data)),
  onReact: (cb) => ipcRenderer.on('react', (_event, data) => cb(data)),
  onUsage: (cb) => ipcRenderer.on('usage', (_event, data) => cb(data)),
  // tokens and sessions over the last day, week and 30 days (lib/activity.js)
  onActivity: (cb) => ipcRenderer.on('activity', (_event, data) => cb(data)),
  // the tile of the opened tray the pointer is on: usage | card | pill | stats | lamp | null
  onHot: (cb) => ipcRenderer.on('hot', (_event, data) => cb(data)),
  // which part of the window is the widget right now: { open, reach, stats }
  live: (region) => ipcRenderer.send('widget:live', region),
  focusSession: (id) => ipcRenderer.send('widget:focus-session', id),
  // a right-click on a session, or on the line that counts the ones not shown
  sessionMenu: (ids) => ipcRenderer.send('widget:session-menu', ids),
  // settings page
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.send('settings:save', s),
});
