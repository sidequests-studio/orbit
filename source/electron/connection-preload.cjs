const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexusConnection', {
  state: () => ipcRenderer.invoke('nexus-connection:state'),
  chooseLocal: () => ipcRenderer.invoke('nexus-connection:choose', { mode: 'local' }),
  chooseRemote: (url) => ipcRenderer.invoke('nexus-connection:choose', { mode: 'remote', url }),
  discover: () => ipcRenderer.invoke('nexus-connection:discover'),
  onNearby: (callback) => {
    ipcRenderer.on('nexus-connection:nearby', (_event, servers) => {
      if (Array.isArray(servers)) callback(servers);
    });
  },
  onNearbyDone: (callback) => ipcRenderer.on('nexus-connection:nearby-done', callback),
  onNearbyError: (callback) => {
    ipcRenderer.on('nexus-connection:nearby-error', (_event, message) => {
      if (typeof message === 'string') callback(message);
    });
  },
  onStartDiscovery: (callback) => ipcRenderer.on('nexus-connection:start-discovery', callback),
  onError: (callback) => {
    ipcRenderer.on('nexus-connection:error', (_event, message) => {
      if (typeof message === 'string') callback(message);
    });
  },
});
