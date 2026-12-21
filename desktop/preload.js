/* Electron 预加载：安全暴露有限的桌面能力给前端 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopAPI', {
  isElectron: true,
  setPref: (pref) => ipcRenderer.send('set-pref', pref)
})
