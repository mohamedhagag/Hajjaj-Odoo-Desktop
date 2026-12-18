'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settings', {
  get: () => ipcRenderer.invoke('settings:get'),
  save: (patch) => ipcRenderer.invoke('settings:save', patch),
  cacheInfo: () => ipcRenderer.invoke('settings:cache-info'),
  clearCache: () => ipcRenderer.invoke('settings:clear-cache'),
  close: () => ipcRenderer.send('settings:close'),
  hwList: () => ipcRenderer.invoke('settings:list'),
  hwStatus: () => ipcRenderer.invoke('settings:status'),
  hwTest: (what) => ipcRenderer.invoke('settings:test', what),
  passwords: () => ipcRenderer.invoke('settings:passwords'),
  passwordRemove: (profileId, login) => ipcRenderer.invoke('settings:password-remove', profileId, login),
  passwordNever: (profileId, never) => ipcRenderer.invoke('settings:password-never', profileId, never),
});
