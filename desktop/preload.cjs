const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('MovieStreamDesktop', {
  isDesktopApp: true,
  platform: process.platform,
  getAppInfo: () => ipcRenderer.invoke('msbd:get-app-info'),
  downloadAndInstallUpdate: (url, filename) =>
    ipcRenderer.invoke('msbd:download-install-update', { url, filename }),
  cancelUpdateDownload: () => ipcRenderer.invoke('msbd:cancel-update-download'),
  onUpdateProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('msbd:update-progress', handler);
    return () => ipcRenderer.removeListener('msbd:update-progress', handler);
  },
  onWindowFocused: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const handler = () => cb();
    ipcRenderer.on('msbd:window-focused', handler);
    return () => ipcRenderer.removeListener('msbd:window-focused', handler);
  },
});
