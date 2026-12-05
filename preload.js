const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('claudeManager', {
  launch: (name) => ipcRenderer.send('launch-claude', name),
  getInstanceState: () => ipcRenderer.invoke('get-instance-state'),
  deleteInstance: (id) => ipcRenderer.invoke('delete-instance', id)
});
