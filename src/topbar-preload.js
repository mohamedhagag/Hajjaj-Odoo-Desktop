'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('topbar', {
  switchTo: (id) => ipcRenderer.send('topbar:switch', id),
  closeTab: (id) => ipcRenderer.send('topbar:close', id),
  openSettings: () => ipcRenderer.send('topbar:settings'),
  windowAction: (action) => ipcRenderer.send('topbar:window', action), // minimize | maximize | close
  onState: (fn) => {
    ipcRenderer.on('topbar:state', (_e, state) => fn(state));
    ipcRenderer.send('topbar:ready');
  },
});
