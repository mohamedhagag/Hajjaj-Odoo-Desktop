'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('address', {
  // where: 'new' (Enter: new tab) | 'current' (Alt+Enter: this tab)
  go: (text, where) => ipcRenderer.send('address:go', String(text), where === 'current' ? 'current' : 'new'),
  hide: () => ipcRenderer.send('address:hide'),
  onShow: (fn) => ipcRenderer.on('address:show', (_e, state) => fn(state)),
});
