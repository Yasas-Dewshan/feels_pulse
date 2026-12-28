const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('feelsAPI', {
  getState: () => ipcRenderer.invoke('get-state'),
  syncNow: () => ipcRenderer.invoke('sync-now'),
  saveCredentials: (creds) => ipcRenderer.invoke('save-credentials', creds),
  clearCredentials: () => ipcRenderer.invoke('clear-credentials'),
  saveGmailCredentials: (creds) => ipcRenderer.invoke('save-gmail-credentials', creds),
  clearGmailCredentials: () => ipcRenderer.invoke('clear-gmail-credentials'),
  dismissNotice: (id) => ipcRenderer.invoke('dismiss-notice', id),
  updateSettings: (settings) => ipcRenderer.invoke('update-settings', settings),
  toggleDone: (id) => ipcRenderer.invoke('toggle-done', id),
  setRemoved: (id, removed) => ipcRenderer.invoke('set-removed', { id, removed }),
  addCustomTask: (task) => ipcRenderer.invoke('add-custom-task', task),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('toggle-always-on-top'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  hideWindow: () => ipcRenderer.invoke('hide-window'),
  quitApp: () => ipcRenderer.invoke('quit-app'),
  onStateUpdated: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('state-updated', handler);
    return () => ipcRenderer.removeListener('state-updated', handler);
  },
});
