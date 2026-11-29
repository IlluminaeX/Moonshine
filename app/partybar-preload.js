const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('moonshineBar', {
  onState: (cb) => ipcRenderer.on('partybar:state', (_e, state) => cb(state)),
  typing: (on) => ipcRenderer.invoke('partybar:typing', on),
  say: (text) => ipcRenderer.invoke('partybar:say', text),
  leave: () => ipcRenderer.invoke('partybar:leave'),
  report: (user) => ipcRenderer.invoke('partybar:report', user),
});
