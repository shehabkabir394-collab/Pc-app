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
  downloadManager: {
    list: () => ipcRenderer.invoke('msbd:dm-list'),
    start: (payload) => ipcRenderer.invoke('msbd:dm-start', payload),
    pause: (id) => ipcRenderer.invoke('msbd:dm-pause', { id }),
    resume: (id) => ipcRenderer.invoke('msbd:dm-resume', { id }),
    cancel: (id) => ipcRenderer.invoke('msbd:dm-cancel', { id }),
    remove: (id, deleteFile = false) =>
      ipcRenderer.invoke('msbd:dm-remove', { id, deleteFile }),
    clearCompleted: () => ipcRenderer.invoke('msbd:dm-clear-completed'),
    openFile: (id) => ipcRenderer.invoke('msbd:dm-open-file', { id }),
    showInFolder: (id) => ipcRenderer.invoke('msbd:dm-show-in-folder', { id }),
    chooseDir: () => ipcRenderer.invoke('msbd:dm-choose-dir'),
    openDir: () => ipcRenderer.invoke('msbd:dm-open-dir'),
    onUpdate: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const handler = (_event, payload) => cb(payload);
      ipcRenderer.on('msbd:dm-updated', handler);
      return () => ipcRenderer.removeListener('msbd:dm-updated', handler);
    },
  },
});
