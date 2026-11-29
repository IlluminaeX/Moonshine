const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('moonshineSound', {
  onPlay: (cb) => ipcRenderer.on('sound:play', (_e, id, reverse) => cb(id, reverse)),
});
