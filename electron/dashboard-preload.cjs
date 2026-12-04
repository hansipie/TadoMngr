const { contextBridge, ipcRenderer } = require('electron');
// The dashboard window's bridge: its summary (read-only, no request to tado°) and opening the main window. Nothing else.
const invoke = action => ipcRenderer.invoke('tadomngr-dashboard', action);
contextBridge.exposeInMainWorld('dashboard', Object.freeze({
  summary: () => invoke('summary'),
  openApp: () => invoke('open'),
  // A notice without data: the page asks for its summary again.
  onUpdate: callback => ipcRenderer.on('tadomngr-dashboard-update', () => callback()),
}));
