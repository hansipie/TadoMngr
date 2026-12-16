const { contextBridge, ipcRenderer } = require('electron');
/* Demo preload for the README screenshots (scripts/screenshots/main.mjs): the same API as electron/preload.cjs and
   electron/dashboard-preload.cjs, answered with invented data by the demo main process. Never used by the app. */
const invoke = (action, ...args) => ipcRenderer.invoke('demo', action, ...args);
const names = ['status', 'login', 'deviceStart', 'deviceWait', 'quota', 'traffic', 'trafficDetail', 'setReserve', 'estimate', 'logout', 'localStatus',
  'live', 'about', 'theme', 'themeSet', 'language', 'localDiscover', 'localPair', 'localStart', 'localForget', 'copySchedules',
  'autopilot', 'autopilotRange', 'autopilotSet', 'startup', 'connectivity', 'reconcile', 'reconcileDone', 'background', 'backgroundSet',
  'homes', 'snapshot', 'history', 'featureRead', 'featureWrite', 'command', 'homeAction', 'identify', 'schedule', 'roomProgramGet'];
const api = Object.fromEntries(names.map(name => [name, (...args) => invoke(name, ...args)]));
contextBridge.exposeInMainWorld('tado', Object.freeze({ ...api, onEvent: () => {} }));
contextBridge.exposeInMainWorld('dashboard', Object.freeze({
  summary: () => invoke('summary'), openApp: () => invoke('open'), onUpdate: () => {},
}));
