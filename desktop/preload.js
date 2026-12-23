/* Electron 预加载：安全暴露有限的桌面能力给前端 */
const { contextBridge, ipcRenderer } = require('electron')

let preloadUpdateHandler = null
let preloadLyricsCmdHandler = null
let preloadLyricsStateHandler = null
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
  setPlaying: (playing) => ipcRenderer.send('set-playing', !!playing),
  installUpdate: (opts) => ipcRenderer.invoke('install-update', opts),
  onUpdateProgress: (cb) => {
    if (preloadUpdateHandler) ipcRenderer.removeListener('update-progress', preloadUpdateHandler)
    preloadUpdateHandler = (_e, p) => { try { cb(p) } catch (e) {} }
    ipcRenderer.on('update-progress', preloadUpdateHandler)
  },
  offUpdateProgress: () => {
    if (preloadUpdateHandler) { ipcRenderer.removeListener('update-progress', preloadUpdateHandler); preloadUpdateHandler = null }
  },
  // 桌面歌词
  lyricsToggle: (open) => ipcRenderer.send('lyrics-toggle', !!open),
  lyricsUpdate: (payload) => ipcRenderer.send('lyrics-update', payload || {}),
  onLyricsCommand: (cb) => {
    if (preloadLyricsCmdHandler) ipcRenderer.removeListener('lyrics-command', preloadLyricsCmdHandler)
    preloadLyricsCmdHandler = (_e, action) => { try { cb(action) } catch (e) {} }
    ipcRenderer.on('lyrics-command', preloadLyricsCmdHandler)
  },
  onLyricsState: (cb) => {
    if (preloadLyricsStateHandler) ipcRenderer.removeListener('lyrics-state', preloadLyricsStateHandler)
    preloadLyricsStateHandler = (_e, on) => { try { cb(!!on) } catch (e) {} }
    ipcRenderer.on('lyrics-state', preloadLyricsStateHandler)
  }
})
