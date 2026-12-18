'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('topbar', {
  switchTo: (id) => ipcRenderer.send('topbar:switch', id),
  openSettings: () => ipcRenderer.send('topbar:settings'),
  onState: (fn) => {
    ipcRenderer.on('topbar:state', (_e, state) => fn(state));
    ipcRenderer.send('topbar:ready');
  },
});
