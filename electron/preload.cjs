const { contextBridge, ipcRenderer } = require('electron');
const invoke = (action, ...args) => ipcRenderer.invoke('tadomngr', action, ...args);
contextBridge.exposeInMainWorld('tado', Object.freeze({
  status: () => invoke('status'),
  login: remember => invoke('login', 'web', remember === true),
  deviceStart: () => invoke('deviceStart'),
  deviceWait: remember => invoke('deviceWait', remember === true),
  quota: () => invoke('quota'),
  setReserve: value => invoke('setReserve', value),
  estimate: (action, args) => invoke('estimate', action, args),
  logout: () => invoke('logout'),
  localStatus: () => invoke('localStatus'),
  live: homeId => invoke('live', homeId),
  about: () => invoke('about'),
  theme: () => invoke('theme'),
  themeSet: theme => invoke('themeSet', theme),
  localDiscover: () => invoke('localDiscover'),
  localPair: (target, pin) => invoke('localPair', target, pin),
  localStart: () => invoke('localStart'),
  localForget: () => invoke('localForget'),
  copySchedules: homeId => invoke('copy', homeId),
  autopilot: () => invoke('autopilot'),
  autopilotSet: patch => invoke('autopilotSet', patch),
  startup: () => invoke('startup'),
  connectivity: () => invoke('connectivity'),
  reconcile: () => invoke('reconcile'),
  reconcileDone: () => invoke('reconcileDone'),
  background: () => invoke('background'),
  backgroundSet: on => invoke('backgroundSet', on),
  // Main-process notices, from a closed list; no data travels with them.
  onEvent: callback => ipcRenderer.on('tadomngr-event', (_event, type) => {
    if (['outage', 'online', 'online-login', 'live'].includes(type)) callback(type);
  }),
  homes: () => invoke('homes'),
  snapshot: (homeId, generation) => invoke('snapshot', homeId, generation),
  history: (homeId, generation, date) => invoke('history', homeId, generation, date),
  featureRead: (homeId, generation, resource, params) => invoke('featureRead', homeId, generation, resource, params),
  featureWrite: (homeId, generation, resource, params) => invoke('featureWrite', homeId, generation, resource, params),
  command: (homeId, generation, roomId, command) =>
    invoke('command', homeId, generation, roomId, command),
  homeAction: (homeId, generation, kind) => invoke('homeAction', homeId, generation, kind),
  identify: (homeId, generation, serial) => invoke('identify', homeId, generation, serial),
  schedule: (homeId, generation, roomId) => invoke('schedule', homeId, generation, roomId),
}));
