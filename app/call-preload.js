// The hidden voice window (renderer/call.html): it only talks to lib/calls.js.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('moonshineCall', {
  onCommand: (cb) => ipcRenderer.on('call:cmd', (_e, cmd) => cb(cmd)),
  send: (event) => ipcRenderer.send('call:engine', event),
});
