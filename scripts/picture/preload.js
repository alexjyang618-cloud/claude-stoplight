// Stands in for preload.js when the widget's page is loaded by picture.js with no
// main process behind it. Every `onX` keeps the page's callback in window.__cb
// under its name in lower case (onState -> __cb.state); everything else is
// recorded in window.__calls and does nothing.
const cb = {};
const calls = [];
window.__cb = cb;
window.__calls = calls;
window.telltale = new Proxy(
  {},
  {
    get(_t, name) {
      if (typeof name !== 'string') return undefined;
      if (/^on[A-Z]/.test(name)) {
        return (fn) => {
          cb[name[2].toLowerCase() + name.slice(3)] = fn;
        };
      }
      return (...args) => {
        if (name === 'live') window.__live = args[0];
        else calls.push([name, ...args]);
      };
    },
  }
);
