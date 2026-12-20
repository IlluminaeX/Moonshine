const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('moonshineTray', {
  onItems: (cb) => ipcRenderer.on('traymenu:items', (_e, items) => cb(items)),
  size: (height) => ipcRenderer.send('traymenu:size', height),
  click: (id) => ipcRenderer.send('traymenu:click', id),
  close: () => ipcRenderer.send('traymenu:close'),
});
