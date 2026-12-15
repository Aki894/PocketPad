'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pocketpad', {
  isElectron: true,
  platform: process.platform,
  recheckDriver: () => ipcRenderer.invoke('pocketpad:recheck-driver'),
  openExternal: url => ipcRenderer.invoke('pocketpad:open-external', url),
  retryStart: ip => ipcRenderer.invoke('pocketpad:retry-start', ip),
});
