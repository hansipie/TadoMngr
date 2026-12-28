const { contextBridge, ipcRenderer } = require('electron');
/* Demo preload for the README screenshots (scripts/screenshots/main.mjs): the same API as electron/preload.cjs and
   electron/dashboard-preload.cjs, answered with invented data by the demo main process. Never used by the app. */
const invoke = (action, ...args) => ipcRenderer.invoke('demo', action, ...args);
const names = ['status', 'login', 'deviceStart', 'deviceWait', 'quota', 'traffic', 'trafficDetail', 'setReserve', 'estimate', 'logout', 'localStatus',
  'live', 'about', 'theme', 'themeSet', 'language', 'localDiscover', 'localPair', 'localStart', 'localForget', 'copySchedules',
  'autopilot', 'autopilotRange', 'autopilotSet', 'startup', 'connectivity', 'reconcile', 'reconcileDone', 'background', 'backgroundSet',
  'homes', 'snapshot', 'history', 'featureRead', 'featureWrite', 'command', 'homeAction', 'identify', 'schedule', 'roomProgramGet',
  'weather'];
const api = Object.fromEntries(names.map(name => [name, (...args) => invoke(name, ...args)]));
contextBridge.exposeInMainWorld('tado', Object.freeze({ ...api, onEvent: () => {} }));
contextBridge.exposeInMainWorld('dashboard', Object.freeze({
  summary: () => invoke('summary'), openApp: () => invoke('open'), onUpdate: () => {},
}));
// The page's clock follows that of the demo main process, set before any script of the page runs.
const shift = Number(process.argv.find(arg => arg.startsWith('--clock-shift='))?.split('=')[1] || 0);
contextBridge.executeInMainWorld({ args: [shift], func: ms => {
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...args) { if (args.length) super(...args); else super(Real.now() + ms); }
    static now() { return Real.now() + ms; }
  };
} });
