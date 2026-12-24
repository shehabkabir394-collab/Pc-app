const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('MovieStreamDesktop', {
  isDesktopApp: true,
  platform: process.platform,
});
