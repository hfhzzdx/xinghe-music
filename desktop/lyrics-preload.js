/* Electron 桌面歌词窗口预加载：仅暴露歌词数据接收与播放控制指令 */
const { contextBridge, ipcRenderer } = require('electron')

let dataCb = null
ipcRenderer.on('lyrics-data', (_e, data) => {
  if (typeof dataCb === 'function') {
    try { dataCb(data) } catch (e) { /* 忽略渲染异常 */ }
  }
})

contextBridge.exposeInMainWorld('lyricsAPI', {
  onData: (cb) => {
    dataCb = typeof cb === 'function' ? cb : null
    try { ipcRenderer.send('lyrics-ready') } catch (e) {}
  },
  action: (action) => { ipcRenderer.send('lyrics-command', String(action || '')) },
  disable: () => { ipcRenderer.send('lyrics-disable') }
})
