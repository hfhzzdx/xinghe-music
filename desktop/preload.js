/* Electron 预加载：安全暴露有限的桌面能力给前端 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopAPI', {
  isElectron: true,
  setPref: (pref) => ipcRenderer.send('set-pref', pref),
  chooseDownloadDir: () => ipcRenderer.invoke('choose-download-dir'),
  getDownloadDir: () => ipcRenderer.invoke('get-download-dir'),
  setDownloadDir: (dir) => ipcRenderer.invoke('set-download-dir', dir),
  openDownloadDir: () => ipcRenderer.invoke('open-download-dir'),
  saveDownload: (task) => ipcRenderer.invoke('save-download', task),
  storeGetAll: () => ipcRenderer.sendSync('store-get-all'),
  storeSet: (key, value) => ipcRenderer.send('store-set', key, value),
  setPlaying: (playing) => ipcRenderer.send('set-playing', !!playing)
})
