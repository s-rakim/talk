const { contextBridge, ipcRenderer } = require('electron');

const tell = (name) => (...args) => ipcRenderer.send(name, ...args);
const nothing = () => {};

// The same functions the Android app offers, so the pages don't care which one
// they're running in.
contextBridge.exposeInMainWorld('FalaNative', {
  desktop: true,
  ready: nothing,
  copy: tell('copy'),
  look: tell('look'),
  share: (name, data) => ipcRenderer.invoke('save', name, data),
  floatPill: tell('pill:open'),
  canHearApps: () => process.platform === 'win32',
  blurs: () => false,
  size: tell('pill:size'),
  openApp: tell('home:open'),
  close: tell('pill:close'),
});
