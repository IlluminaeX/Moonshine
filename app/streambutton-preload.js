const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('moonshineButton', {
  onState: (cb) => ipcRenderer.on('streambutton:state', (_e, state) => cb(state)),
  expand: invoke('streambutton:expand'),
  mute: invoke('streambutton:mute'),
  deafen: invoke('streambutton:deafen'),
  hangup: invoke('streambutton:hangup'),
  call: invoke('streambutton:call'),
  boost: invoke('streambutton:boost'),
  control: invoke('streambutton:control'),
  open: invoke('streambutton:open'),
  end: invoke('streambutton:end'),
  interactive: invoke('streambutton:interactive'),
  drag: invoke('streambutton:drag'),
  dragEnd: invoke('streambutton:dragEnd'),
  hide: invoke('streambutton:hide'),
  avatar: invoke('streambutton:avatar'),
  resetSpot: invoke('streambutton:resetSpot'),
});
