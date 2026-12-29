/* 星河音乐 · 前端逻辑（Vue 3）· 落雪风格 */
const { createApp, ref, computed, onMounted, watch, nextTick } = Vue

// 版本号（发布新版本时与 package.json / 服务端 / 内嵌引擎同步修改）
const APP_VERSION = '3.8.7'
// 合规模式：不内置任何音源（含第三方聚合脚本与内置直连源），仅允许用户自行导入合法音源
const COMPLIANCE_MODE = true
const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/hfhzzdx/xinghe-music/main/update.json'
const GH_PROXY_PREFIX = 'https://gh-proxy.org/'
// 更新清单多线路：避免单个加速线路 CDN 缓存旧版本清单导致「检查更新」延迟
const UPDATE_MANIFEST_MIRRORS = ['https://gh-proxy.org/', 'https://gh-proxy.com/', 'https://ghproxy.net/']

// ---------- SVG 图标组件（替代 emoji，避免 Windows 下变蓝底方块） ----------
const ICONS = {
  play: [{ d: 'M8 5.2v13.6L19 12z', fill: true }],
  pause: [{ d: 'M6.5 5.2h3.6v13.6H6.5z', fill: true }, { d: 'M13.9 5.2h3.6v13.6h-3.6z', fill: true }],
  prev: [{ d: 'M6 5.5h2.2v13H6z', fill: true }, { d: 'M19 5.5v13L9.2 12z', fill: true }],
  next: [{ d: 'M15.8 5.5H18v13h-2.2z', fill: true }, { d: 'M5 5.5v13L14.8 12z', fill: true }],
  heart: ['M12 20.2s-7.2-4.4-7.2-9.7A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 7.2 2.9c0 5.3-7.2 9.7-7.2 9.7z'],
  volume: ['M4 9.5h3.5L12 5.5v13l-4.5-4H4z', 'M15.5 9a4.2 4.2 0 0 1 0 6', 'M18 6.5a7.5 7.5 0 0 1 0 11'],
  mute: ['M4 9.5h3.5L12 5.5v13l-4.5-4H4z', 'M15.5 9.5l5.5 5.5', 'M21 9.5l-5.5 5.5'],
  download: ['M12 4v10.5', 'M7.5 10.5L12 15l4.5-4.5', 'M5 20h14'],
  hall: ['M9 18V6l11-2v12', 'M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z', 'M20 16.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z'],
  repeat: ['M17 2.5l3.5 3.5L17 9.5', 'M3.5 11V9.5A3.5 3.5 0 0 1 7 6h13.5', 'M7 21.5L3.5 18 7 14.5', 'M20.5 13v1.5A3.5 3.5 0 0 1 17 18H3.5'],
  one: ['M17 2.5l3.5 3.5L17 9.5', 'M3.5 11V9.5A3.5 3.5 0 0 1 7 6h13.5', 'M7 21.5L3.5 18 7 14.5', 'M20.5 13v1.5A3.5 3.5 0 0 1 17 18H3.5', 'M11 9.8l1.8-1.2v7.4'],
  order: ['M4 12h15', 'M13.5 6.5L19 12l-5.5 5.5'],
  chevron: ['M6 9l6 6 6-6']
}
const Icon = {
  props: { name: String, size: [Number, String], fill: Boolean },
  computed: {
    ps() { return (ICONS[this.name] || []).map(x => typeof x === 'string' ? { d: x } : x) },
    px() { return Number(this.size) || 20 }
  },
  template: `<svg class="ico" :width="px" :height="px" viewBox="0 0 24 24" aria-hidden="true">
    <path v-for="(p,i) in ps" :key="i" :d="p.d"
      :fill="(p.fill || fill) ? 'currentColor' : 'none'"
      :stroke="p.fill ? 'none' : 'currentColor'"
      stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`
}

// ---------- 歌曲表格组件 ----------
const SongTable = {
  props: { songs: Array, current: Object, favorites: Array, touch: Boolean },
  emits: ['play', 'fav', 'download'],
  template: `
    <div class="song-table">
      <div class="st-head"><span class="st-h-idx">#</span><span>歌曲名</span><span>艺术家</span><span class="st-h-album">专辑名</span><span class="st-h-dur">时长</span><span class="st-h-ops">操作</span></div>
      <div class="st-row" v-for="(s,i) in songs" :key="(s.id||'')+'_'+s.name+'_'+i"
           :class="{playing: current && current.name===s.name && current.id===s.id}"
           @dblclick="$emit('play', s, songs)" @click.left="rowClick(s, songs, i)">
        <span class="st-idx">{{ current && current.name===s.name && current.id===s.id ? '♪' : i+1 }}</span>
        <span class="st-name">
          <span class="st-name-txt">{{ s.name }}</span>
          <span class="q-tag plat-tag" v-if="s.platform && s.platform!=='wy'">{{ pShort(s.platform) }}</span>
          <span class="q-tag" v-if="s.platform==='kw' || s.id===''">SQ</span>
        </span>
        <span class="st-artist">{{ s.artists || '未知' }}</span>
        <span class="st-album">{{ s.album || '-' }}</span>
        <span class="st-dur">{{ fmt(s.duration) }}</span>
        <span class="st-ops">
          <button :class="{on: isFav(s)}" @click.stop="$emit('fav', s)" :title="isFav(s)?'取消收藏':'收藏'"><Icon name="heart" :size="15" :fill="isFav(s)"/></button>
          <button @click.stop="$emit('download', s)" title="下载"><Icon name="download" :size="15"/></button>
        </span>
      </div>
      <div class="empty" v-if="!songs || !songs.length">列表为空</div>
    </div>
  `,
  setup(props, { emit }) {
    function fmt(s) { s = Math.floor(s || 0); return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0') }
    function isFav(s) { return (props.favorites || []).some(x => x.name === s.name && x.id === s.id) }
    function pShort(p) { return ({ qq: 'QQ', qishui: '汽水', ximalaya: '喜马', kw: '酷我', local: '本地' }[p]) || String(p || '').toUpperCase() }
    let lastClick = { t: 0, i: -1 }
    function rowClick(s, list, i) {
      // 触屏设备单击即播放；桌面端单击选中、双击播放（300ms 内二次点击模拟双击）
      if (props.touch) { emit('play', s, list); return }
      const now = Date.now()
      if (now - lastClick.t < 320 && lastClick.i === i) { emit('play', s, list); lastClick.t = 0 }
      else { lastClick.t = now; lastClick.i = i }
    }
    return { fmt, isFav, rowClick, pShort }
  }
}

const app = createApp({
  components: { SongTable },
  setup() {
    // 桌面端用主进程持久化的 store.json（随机端口下 localStorage 无法跨次启动保留），安卓端仍用 localStorage
    const nativeStore = (window.desktopAPI && window.desktopAPI.isElectron && typeof window.desktopAPI.storeGetAll === 'function') ? (window.desktopAPI.storeGetAll() || {}) : null
    // ---------- 导航 ----------
    const tab = ref('hall')
    const searchView = ref('song')
    const keyword = ref(''); const lastKeyword = ref('')
    const searched = ref(false); const searching = ref(false)
    const searchResults = ref([])
    const searchPlaylists = ref([])
    const searchPlatform = ref('all')
    const searchPlatforms = [
      { key: 'all', label: '聚合大全' },
      { key: 'wy', label: '网易云音乐' },
      { key: 'qq', label: 'QQ音乐' },
      { key: 'qishui', label: '汽水音乐' }
    ]
    const searchCategory = ref('original')
    const searchCategories = [
      { key: 'original', label: '原曲' },
      { key: 'accompaniment', label: '伴奏' },
      { key: 'all', label: '全部' }
    ]
    const displaySearchSongs = computed(() => searchPlatform.value === 'all' ? searchResults.value : searchResults.value.filter(s => (s.platform || 'wy') === searchPlatform.value))
    const displaySearchPlaylists = computed(() => searchPlatform.value === 'all' ? searchPlaylists.value : searchPlaylists.value.filter(s => (s.platform || 'wy') === searchPlatform.value))
    const shareUrl = ref(''); const importMsg = ref(''); const importErr = ref(false)
    const importing = ref(false); const showImportModal = ref(false)
    const toast = ref(''); let toastTimer
    const showLegal = ref(false)
    const complianceMode = COMPLIANCE_MODE
    // 版本更新状态
    const showUpdate = ref(false)
    const updateInfo = ref(null)
    const updateChecking = ref(false)
    const updateDownloading = ref(false)
    const updateProgress = ref(0)
    const updateError = ref('')
    let updateDismissedVersion = ''
    let updateProgressUnsub = null

    // 音乐馆
    const hallSort = ref('hot'); const hallCat = ref('全部')
    const hallPlatform = ref(loadLS('hallPlatform', 'wy'))
    const hallPlatforms = [
      { key: 'wy', label: '网易云音乐' },
      { key: 'qq', label: 'QQ音乐' },
      { key: 'qishui', label: '汽水音乐' }
    ]
    const hallPlaylists = ref([]); const showCats = ref(false); const hallLoading = ref(false)
    const categories = ref({})
    // 音频缓存（听过的歌曲优先读取本地缓存；安卓内嵌引擎暂不支持）
    const cacheEnabled = ref(loadLS('cacheEnabled', true))
    const cacheMaxMB = ref(loadLS('cacheMaxMB', 1024))
    const cacheStats = ref({ usedBytes: 0, files: 0, maxMB: cacheMaxMB.value, enabled: cacheEnabled.value })
    const cacheUsedText = computed(()=>{
      const b = Number(cacheStats.value.usedBytes) || 0
      if(b >= 1073741824) return (b/1073741824).toFixed(2)+' GB'
      return (b/1048576).toFixed(1)+' MB'
    })
    // 排行榜
    const ranks = ref([]); const curRank = ref(null); const rankSongs = ref([])
    const rankPlatform = ref(loadLS('rankPlatform', 'wy'))
    const rankPlatforms = [
      { key: 'wy', label: '网易云音乐' },
      { key: 'qq', label: 'QQ音乐' },
      { key: 'qishui', label: '汽水音乐' }
    ]
    const rankGroups = ref([])
    // 收藏
    const favView = ref('fav')
    const favorites = ref(loadLS('favorites', []))
    const savedPlaylists = ref(loadLS('playlists', []))
    // 历史（新增）
    const hisView = ref('song')
    const historySongs = ref(loadLS('historySongs', []))
    const historyPlaylists = ref(loadLS('historyPlaylists', []))
    // 下载（新增桌面直接保存）
    const downloads = ref(loadLS('downloads', [])); const dlFilter = ref('all')
    const dlQueueRunning = ref(false); const dlQueuePaused = ref(false); const dlCurrentKey = ref('')
    // 本地音乐库（扫描终端本地文件，离线播放）
    const localSongs = ref([]); const localScanning = ref(false); const localScanMsg = ref('')
    const localKeyword = ref(''); const localDirName = ref('')
    const localDirInput = ref(null); const localFileInput = ref(null)
    // 安卓原生本地音乐插件（XingheLocal）：SAF 选文件夹/多选文件、递归扫描音频与 .lrc、本机回环流式播放
    const nativeLocal = (function(){
      try{
        const C = window.Capacitor
        if(!C || typeof C.isNativePlatform !== 'function' || !C.isNativePlatform()) return null
        if(typeof C.isPluginAvailable === 'function' && !C.isPluginAvailable('XingheLocal')) return null
        if(C.Plugins && C.Plugins.XingheLocal) return C.Plugins.XingheLocal
        if(typeof C.registerPlugin === 'function') return C.registerPlugin('XingheLocal')
      }catch(e){}
      return null
    })()
    const localPickerSupported = !!(nativeLocal || (window.XingheLocal && window.XingheLocal.supportsDirectoryPicker()))
    const localRememberSupported = !!(nativeLocal || localPickerSupported)
    const localFileMap = new Map() // localPath -> {handle|file, lyricHandle|lyricFile, url?, lyricText?, fileName?}
    let localRescanTried = false
    const displayLocalSongs = computed(() => {
      const kw = localKeyword.value.trim().toLowerCase()
      if (!kw) return localSongs.value
      return localSongs.value.filter(x => (x.name + ' ' + x.artists + ' ' + (x.album || '')).toLowerCase().includes(kw))
    })
    const downloadDir = ref('正在获取…')
    // 听歌识曲（麦克风 / 音频文件 → 指纹匹配）
    const showRecognize = ref(false)
    const recogState = ref('idle') // idle | recording | recognizing | result | error
    const recogSec = ref(10); const recogLevel = ref(0)
    const recogMsg = ref(''); const recogResult = ref(null)
    const recogFileInput = ref(null)
    let recogAbort = false
    // 自定义音源（新增）
    const customSources = ref(loadLS('customSources', []))
    const sourceUrl = ref(''); const sourceMsg = ref(''); const sourceErr = ref(false); const srcImporting = ref(false)

    // 安卓端（Capacitor）：使用内嵌解析引擎，无需任何代理服务
    const isNativeCap = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform())
    const isEmbedded = isNativeCap && !!window.XingheEmbedded
    // 触屏设备（手机）：歌曲行单击即播放
    const isTouch = isNativeCap || !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)
    // 安卓原生下载插件（自定义 Capacitor 插件 XingheDownload）
    function nativeDownloadPlugin(){
      const C = window.Capacitor
      if(!C) return null
      try{
        if(C.Plugins && C.Plugins.XingheDownload) return C.Plugins.XingheDownload
        if(typeof C.registerPlugin === 'function') return C.registerPlugin('XingheDownload')
      }catch(e){}
      return null
    }
    const androidDlName = ref(loadLS('androidDlName',''))

    // 安卓原生媒体会话插件（XingheMedia）：向系统发布媒体元数据，蓝牙车机即可显示歌名/歌词
    function nativeMediaPlugin(){
      const C = window.Capacitor
      if(!C) return null
      try{
        if(C.Plugins && C.Plugins.XingheMedia) return C.Plugins.XingheMedia
        if(typeof C.registerPlugin === 'function') return C.registerPlugin('XingheMedia')
      }catch(e){}
      return null
    }
    let lastMediaKey = ''
    function publishMedia(force){
      // 桌面端：播放期间阻止系统休眠/后台冻结，保证卡顿后看门狗仍能自动换源续播
      try{ if(window.desktopAPI && typeof window.desktopAPI.setPlaying === 'function') window.desktopAPI.setPlaying(!!wantPlaying) }catch(e){}
      syncDesktopLyric(false)
      if(!isNativeCap || !current.value) return
      const p = nativeMediaPlugin()
      if(!p || typeof p.update !== 'function') return
      const s = current.value
      let lyric = ''
      if(carLyric.value && lyrics.value.length){
        const idx = lyricIndex.value
        if(idx >= 0) lyric = lyrics.value[idx].text || ''
      }
      const payload = {
        title: s.name || '', artist: s.artists || '', album: s.album || '',
        songName: s.name || '', lyric: lyric, hasCarLyric: !!carLyric.value,
        // 用「是否处于播放意图」而非实际出声状态：缓冲卡住的瞬间也要保持原生唤醒/心跳，避免熄屏后被冻结
        isPlaying: !!wantPlaying,
        position: Math.floor((audio.currentTime || 0) * 1000),
        duration: Math.floor((duration.value || 0) * 1000)
      }
      const key = [payload.title, payload.artist, payload.lyric, payload.hasCarLyric, payload.isPlaying].join('|')
      if(!force && key === lastMediaKey) return
      lastMediaKey = key
      try{
        const ret = p.update(payload)
        if(ret && typeof ret.catch === 'function') ret.catch(()=>{})
      }catch(e){}
    }

    // 设置
    const allSettingGroups = [
      { title: '基本', key: 'g1', items: [{key:'basic',label:'基本设置'},{key:'source',label:'音源管理'}] },
      { title: '播放', key: 'g2', items: [{key:'play',label:'播放设置'},{key:'quality',label:'音质设置'}] },
      { title: '网络', key: 'g3', items: [{key:'network',label:'网络设置'}] },
      { title: '关于', key: 'g4', items: [{key:'about',label:'关于 星河音乐'}] }
    ]
    // 安卓端不显示「网络设置」（内置解析引擎，无代理地址概念）
    const settingGroups = computed(() => isEmbedded ? allSettingGroups.filter(g => g.key !== 'g3') : allSettingGroups)
    const curSetting = ref('basic')
    const srcPrefs = ref(loadLS('srcPrefs', {}))
    // 合规模式：内置音源列表为空（仅允许自行导入的合法音源）
    const builtinSources = ref(COMPLIANCE_MODE ? [] : [
      { key: 'qq', name: 'QQ 音乐 · 官方直链', desc: 'QQ 官方接口解析，仅免费曲目可用；按歌曲 ID 精准对应原曲', enabled: srcPrefs.value.qq !== false },
      { key: 'wy', name: '网易云音乐 · 直连 / 精确匹配', desc: '网易云免费曲目直连；其他列表按歌名 + 歌手 + 时长精确匹配原曲', enabled: srcPrefs.value.wy !== false },
      { key: 'kw', name: '溯音酷我 · 全平台兜底', desc: '第三方接口按歌名 + 歌手 + 时长校验原曲，支持 FLAC / 320K / 128K', enabled: srcPrefs.value.kw !== false }
    ])
    function hasAnySourceEnabled(){
      return builtinSources.value.some(s => s.enabled) || customSources.value.some(s => s.enabled)
    }
    function onBuiltinSourceChange(s, e){
      if(!hasAnySourceEnabled()){
        s.enabled = true
        if(e && e.target) e.target.checked = true
        showToast('至少保留一个启用的音源')
        return
      }
      const p = {}
      builtinSources.value.forEach(x => { p[x.key] = !!x.enabled })
      saveLS('srcPrefs', p)
      showToast(s.enabled ? ('已启用：' + s.name) : ('已禁用：' + s.name))
    }
    function buildUseList(){
      const list = []
      if(!COMPLIANCE_MODE) builtinSources.value.forEach(s => { if(s.enabled) list.push(s.key) })
      customSources.value.forEach(s => { if(s.enabled) list.push('custom:' + s.id) })
      return list
    }
    const themes = [
      { key: 'green', label: '绿意盎然', color: '#3ec98a' },
      { key: 'blue', label: '海阔天空', color: '#4a90e2' },
      { key: 'purple', label: '紫气东来', color: '#9b7ede' },
      { key: 'pink', label: '浪漫樱粉', color: '#ec6ea8' },
      { key: 'orange', label: '暖阳橙', color: '#f0933a' },
      { key: 'dark', label: '深邃夜空', color: '#2c3230' }
    ]
    const theme = ref(loadLS('theme', 'green'))
    const curThemeLabel = computed(() => { const t = themes.find(x=>x.key===theme.value); return t ? t.label : '' })
    const showAnim = ref(loadLS('showAnim', true))
    const minToTray = ref(loadLS('minToTray', false))
    const quality = ref(loadLS('quality', 'flac'))
    const dlQuality = ref(loadLS('dlQuality', 'flac'))
    const playMode = ref(loadLS('playMode', 0))
    const desktopLyricOn = ref(loadLS('desktopLyricOn', false))
    const desktopLyricSize = ref(Math.min(48, Math.max(16, Math.round(Number(loadLS('desktopLyricSize', 26)) || 26))))
    const desktopLyricColor = ref(/^#[0-9a-fA-F]{3,8}$/.test(String(loadLS('desktopLyricColor', '') || '')) ? loadLS('desktopLyricColor', '') : '')
    const lyricColorPresets = ['#3ec98a', '#4a90e2', '#a78bfa', '#f472b6', '#fb923c', '#22d3ee', '#f87171', '#facc15']
    const desktopLyricOpacity = ref(Math.min(1, Math.max(0.2, Number(loadLS('desktopLyricOpacity', 1)) || 1)))
    const playCfg = ref(Object.assign({ autoplay:false, rememberVolume:true, showLyric:true, showTrans:true, autoNextOnError:true, defaultVolume:0.8 }, loadLS('playCfg', {})))
    // 车载蓝牙歌词：开启后通过 MediaSession 把当前歌词写入标题位，供蓝牙车机显示
    const carLyric = ref(loadLS('carLyric', false))
    const qualityCfg = ref(Object.assign({ allowFallback:true, preferLossless:true }, loadLS('qualityCfg', {})))
    const qualityLabel = computed(() => ({flac:'无损 FLAC', '320k':'高品 320K', '128k':'标准 128K'}[quality.value] || quality.value))

    // 背景图
    const bgImage = ref(loadLS('bgImage', ''))
    const bgUrl = ref('')
    const bgStyle = computed(() => bgImage.value ? { '--bg-img': 'url("'+bgImage.value+'")' } : {})

    // 代理
    const serverUrl = ref(''); const serverOk = ref(false)
    const isElectron = !!(window.desktopAPI && window.desktopAPI.isElectron)

    // 播放
    const audio = new Audio()
    const current = ref(null); const queue = ref([])
    const playing = ref(false); const curTime = ref(0); const duration = ref(0)
    const progress = computed(() => duration.value ? (curTime.value/duration.value*100) : 0)
    const volume = ref(playCfg.value.rememberVolume ? playCfg.value.defaultVolume : 0.8)
    const muted = ref(false); const seekVal = ref(0)
    const showFull = ref(false); const resolvedQuality = ref('')
    const modes = ['list','loop','single']; const modeIdx = ref(playMode.value)
    const modeIconName = computed(() => ['repeat','one','order'][modeIdx.value] || 'repeat')
    const modeLabel = computed(() => ['列表循环','单曲循环','顺序播放'][modeIdx.value])
    const detailPlaylist = ref(null)
    // 文件选择器（模板 ref，避免查询 DOM 时机问题）
    const bgFileInput = ref(null); const sourceFileInput = ref(null)

    function loadLS(k,def){
      try{
        const key='xinghe_'+k
        if(nativeStore){
          if(Object.prototype.hasOwnProperty.call(nativeStore,key)) return JSON.parse(nativeStore[key])
          return def
        }
        const v=localStorage.getItem(key); return v?JSON.parse(v):def
      }catch(e){return def}
    }
    function saveLS(k,v){
      const key='xinghe_'+k; let raw
      try{ raw=JSON.stringify(v) }catch(e){ return }
      try{ localStorage.setItem(key,raw) }catch(e){}
      try{
        if(window.desktopAPI && window.desktopAPI.isElectron && typeof window.desktopAPI.storeSet === 'function'){
          if(nativeStore) nativeStore[key]=raw
          window.desktopAPI.storeSet(key, raw)
        }
      }catch(e){}
    }
    function showToast(t){toast.value=t;clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.value='',2200)}
    function applyTheme(){
      const r = document.documentElement.style
      const colors = {
        green:['#3ec98a','#2fb37a','#eafaf2','#f4fdf8'],
        blue:['#4a90e2','#3a7bc8','#eaf2fd','#f5f9fe'],
        purple:['#9b7ede','#8569c9','#f2edfd','#faf7fe'],
        pink:['#ec6ea8','#d45590','#fdeaf3','#fef5f9'],
        orange:['#f0933a','#d97b25','#fdf1e6','#fef8f1']
      }
      const c = colors[theme.value] || colors.green
      r.setProperty('--green',c[0]); r.setProperty('--green-d',c[1]); r.setProperty('--green-l',c[2]); r.setProperty('--green-l2',c[3])
    }
    function setTheme(t){theme.value=t;saveLS('theme',t);applyTheme();showToast('主题已切换：'+curThemeLabel.value)}
    function saveAllCfg(){
      saveLS('showAnim',showAnim.value); saveLS('minToTray',minToTray.value)
      saveLS('quality',quality.value); saveLS('dlQuality',dlQuality.value)
      saveLS('playCfg',playCfg.value); saveLS('qualityCfg',qualityCfg.value); saveLS('playMode',playMode.value)
      saveLS('carLyric',carLyric.value)
    }
    function notifyDesktop(){
      try{ if(window.desktopAPI && window.desktopAPI.isElectron) window.desktopAPI.setPref({minToTray:minToTray.value}) }catch(e){}
    }

    // ---------- 背景图 ----------
    function pickBgFile(){
      const el = bgFileInput.value
      if(!el){ showToast('页面未就绪，请稍后重试'); return }
      el.value = ''; el.click()
    }
    function pickSourceFile(){
      const el = sourceFileInput.value
      if(el){ el.value = ''; el.click() }
    }
    function compressImage(file){
      return new Promise((resolve)=>{
        const reader = new FileReader()
        reader.onerror = () => resolve('')
        reader.onload = () => {
          const raw = String(reader.result || '')
          const img = new Image()
          img.onload = () => {
            try{
              const max = 1600
              const scale = Math.min(1, max / Math.max(img.width, img.height))
              const w = Math.max(1, Math.round(img.width * scale))
              const h = Math.max(1, Math.round(img.height * scale))
              const c = document.createElement('canvas'); c.width = w; c.height = h
              c.getContext('2d').drawImage(img, 0, 0, w, h)
              const out = c.toDataURL('image/jpeg', 0.85)
              resolve(out.length < raw.length ? out : raw)
            }catch(err){ resolve(raw) }
          }
          img.onerror = () => resolve(raw)
          img.src = raw
        }
        reader.readAsDataURL(file)
      })
    }
    async function onBgFile(e){
      const f = e.target && e.target.files && e.target.files[0]
      if(!f) return
      if(f.type && !/^image\//.test(f.type)){ showToast('请选择图片文件'); return }
      try{
        const data = await compressImage(f)
        if(!data){ showToast('图片读取失败'); return }
        bgImage.value = data
        try{ saveLS('bgImage', data); showToast('背景已设置') }
        catch(err){ showToast('背景已应用（图片较大，可能未保存）') }
        if(e.target) e.target.value = ''
      }catch(err){ showToast('选择图片失败：' + (err.message || err)) }
    }
    function applyBgUrl(){
      const u=bgUrl.value.trim(); if(!u){showToast('请输入图片URL');return}
      bgImage.value=u; saveLS('bgImage',u); showToast('背景已应用')
    }
    function clearBg(){ bgImage.value=''; saveLS('bgImage',''); showToast('已清除背景') }

    // ---------- API ----------
    function apiBase(){ return serverUrl.value ? serverUrl.value.replace(/\/$/,'') : '' }
    async function api(path, params){
      // 安卓端：直接调用内嵌解析引擎（不走 HTTP，无代理）
      if(isEmbedded && window.XingheEmbedded.has(path)){
        return await window.XingheEmbedded.call(path, params || {})
      }
      const u = new URL(apiBase()+path, location.href)
      Object.entries(params||{}).forEach(([k,v])=>{if(v!==undefined&&v!==null)u.searchParams.set(k,v)})
      // 音源解析/歌词接口限时 20s：服务端内部已有 12~15s 上限，避免极端网络下前端干等 60s
      const timeoutMs = (path === '/api/url' || path === '/api/lyric') ? 20000 : 60000
      const r = await fetch(u.toString(), { signal: AbortSignal.timeout(timeoutMs) })
      return await r.json()
    }
    async function apiPost(path, body){
      if(isEmbedded && window.XingheEmbedded.has(path)){
        return await window.XingheEmbedded.call(path, body || {})
      }
      const r = await fetch(new URL(apiBase()+path, location.href).toString(), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
        signal: AbortSignal.timeout(60000)
      })
      return await r.json()
    }
    function proxyImg(url){
      if(!url) return ''
      if(url.startsWith('http://')) url=url.replace(/^http:/,'https:')
      if(isEmbedded) return url   // 安卓端图片可直接加载，无需代理
      return apiBase()+'/api/img?url='+encodeURIComponent(url)
    }
    async function checkServer(){
      try{
        if(isEmbedded){ const d = await window.XingheEmbedded.call('/api/health', {}); serverOk.value = d.code === 0; return }
        const r=await fetch(apiBase()+'/api/health',{signal:AbortSignal.timeout(5000)});const d=await r.json();serverOk.value=d.code===0
      }
      catch(e){serverOk.value=false}
    }
    function saveSettings(){saveLS('server',serverUrl.value);checkServer();showToast('设置已保存')}

    function go(t){
      tab.value=t
      if(t==='hall' && !hallPlaylists.value.length) loadPlaylists()
      if(t==='rank' && !ranks.value.length) loadRanks()
      if(t==='download') refreshDownloadDir()
      if(t==='local') ensureLocalLibrary()
    }
    function pickCat(c){hallCat.value=c;showCats.value=false;loadPlaylists()}

    // ---------- 搜索（输入即自动搜索，清空即回到初始状态） ----------
    let searchSeq = 0, searchTimer = null
    async function doSearch(){
      clearTimeout(searchTimer)
      const kw = keyword.value.trim()
      if(!kw){
        searchSeq++
        lastKeyword.value=''; searched.value=false; searching.value=false; searchResults.value=[]; searchPlaylists.value=[]
        return
      }
      if(tab.value!=='search') tab.value='search'
      const seq = ++searchSeq
      lastKeyword.value=kw; searched.value=true; searching.value=true
      try{
        // 聚合搜索：歌曲（内置网易源）与列表并行搜索
        const [songRes, plRes] = await Promise.all([
          api('/api/search',{q:kw,limit:30,source:'all',platform:'all',category:searchCategory.value}).catch(e=>({code:-1,message:'连接服务失败'})),
          api('/api/search',{q:kw,type:'playlist',limit:30,platform:'all'}).catch(()=>({code:-1}))
        ])
        if(seq!==searchSeq) return
        if(songRes.code===0){ searchResults.value=songRes.data.songs; serverOk.value=true }
        else { searchResults.value=[]; showToast(songRes.message||'搜索失败') }
        searchPlaylists.value = (plRes.code===0 && plRes.data && Array.isArray(plRes.data.list)) ? plRes.data.list : []
      }catch(e){
        if(seq===searchSeq){showToast('连接服务失败');serverOk.value=false}
      }
      finally{ if(seq===searchSeq) searching.value=false }
    }
    function switchSearchCategory(c){
      if(searchCategory.value===c) return
      searchCategory.value=c
      if(keyword.value.trim()) doSearch()
    }
    function onKeywordInput(e){
      const kw = String((e && e.target ? e.target.value : keyword.value) || '').trim()
      clearTimeout(searchTimer)
      if(!kw){ doSearch(); return }
      searchTimer = setTimeout(()=>{ if(tab.value==='search') doSearch() }, 420)
    }

    // ---------- 歌单导入 ----------
    function platformLabel(p){return {wy:'网易云音乐',qq:'QQ音乐',ximalaya:'喜马拉雅',qishui:'汽水音乐',kw:'酷我'}[p]||'未知平台'}
    async function doImport(){
      const raw=shareUrl.value.trim()
      if(!raw){importMsg.value='请先粘贴分享链接';importErr.value=true;return}
      importing.value=true;importMsg.value='正在解析歌单…'
      try{
        const d=await api('/api/playlist',{url:raw})
        if(d.code===0){
          detailPlaylist.value={...d.data}
          showImportModal.value=false
          tab.value='search';searched.value=false
          importMsg.value='已导入 '+d.data.songs.length+' 首（'+platformLabel(d.data.platform)+'）';importErr.value=false
          addHistoryPlaylist(d.data)
          showToast('歌单导入成功：'+d.data.songs.length+' 首')
        }else{importMsg.value=d.message||'导入失败';importErr.value=true;showToast(d.message||'导入失败')}
      }catch(e){importMsg.value='连接服务失败';importErr.value=true;serverOk.value=false}
      finally{importing.value=false}
    }
    function importShare(){ tab.value='search'; doImport() }
    function importShareModal(){ doImport() }
    function saveDetailPlaylist(){
      const pl=detailPlaylist.value;if(!pl)return
      const item={id:pl.id,name:pl.name,platform:pl.platform,cover:pl.cover,description:pl.description,songs:pl.songs}
      const idx=savedPlaylists.value.findIndex(x=>x.id===item.id&&x.platform===item.platform)
      if(idx>=0)savedPlaylists.value[idx]=item;else savedPlaylists.value.unshift(item)
      saveLS('playlists',savedPlaylists.value);showToast('歌单已收藏到「我的歌单」')
    }
    function loadSaved(pl){detailPlaylist.value={...pl};addHistoryPlaylist(pl);showToast('已打开歌单')}
    function delSaved(id){savedPlaylists.value=savedPlaylists.value.filter(x=>String(x.id)!==String(id));saveLS('playlists',savedPlaylists.value);showToast('已删除')}

    // ---------- 历史 ----------
    function addHistorySong(s){
      if(!s||!s.name)return
      historySongs.value=historySongs.value.filter(x=>!(x.name===s.name&&x.id===s.id))
      historySongs.value.unshift({id:s.id,name:s.name,artists:s.artists,album:s.album,pic:s.pic,duration:s.duration,platform:s.platform,local:!!s.local,localPath:s.localPath||''})
      if(historySongs.value.length>200)historySongs.value=historySongs.value.slice(0,200)
      saveLS('historySongs',historySongs.value)
    }
    function addHistoryPlaylist(pl){
      if(!pl||!pl.name)return
      historyPlaylists.value=historyPlaylists.value.filter(x=>!(x.id===pl.id&&x.platform===pl.platform))
      historyPlaylists.value.unshift({id:pl.id,name:pl.name,platform:pl.platform,cover:pl.cover,songs:pl.songs,at:Date.now()})
      if(historyPlaylists.value.length>50)historyPlaylists.value=historyPlaylists.value.slice(0,50)
      saveLS('historyPlaylists',historyPlaylists.value)
    }
    function removeHistoryPl(pl){historyPlaylists.value=historyPlaylists.value.filter(x=>x!==pl);saveLS('historyPlaylists',historyPlaylists.value)}
    function clearHistory(){historySongs.value=[];historyPlaylists.value=[];saveLS('historySongs',[]);saveLS('historyPlaylists',[]);showToast('历史已清空')}
    function fmtDate(ts){const d=new Date(ts);return (d.getMonth()+1)+'/'+d.getDate()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')}

    // ---------- 音乐馆 ----------
    function switchHallPlatform(p){
      if(hallPlatform.value===p) return
      hallPlatform.value=p; saveLS('hallPlatform',p)
      showCats.value=false; hallCat.value='全部'; categories.value={}
      hallPlaylists.value=[]
      loadPlaylists()
    }
    async function loadPlaylists(){
      hallLoading.value=true
      const pf = hallPlatform.value
      try{
        const d=await api('/api/playlists',{platform:pf,cat:hallCat.value,order:hallSort.value,limit:30})
        if(pf!==hallPlatform.value) return
        if(d.code===0)hallPlaylists.value=d.data.list
        else { hallPlaylists.value=[]; showToast(d.message||'加载歌单失败') }
      }catch(e){ if(pf===hallPlatform.value){ hallPlaylists.value=[]; showToast('加载歌单失败') } }
      finally{if(pf===hallPlatform.value)hallLoading.value=false}
      try{
        const c=await api('/api/categories',{platform:pf})
        if(c.code===0 && pf===hallPlatform.value) categories.value=c.data||{}
      }catch(e){}
    }
    function openPlaylist(pl){
      api('/api/playlist',{id:pl.id,platform:pl.platform||'wy'}).then(d=>{
        if(d.code===0){detailPlaylist.value=d.data;addHistoryPlaylist(d.data)}
        else showToast('打开歌单失败：'+(d.message||''))
      }).catch(()=>showToast('连接服务失败'))
    }

    // ---------- 排行榜（网易云 / QQ 音乐 / 汽水音乐） ----------
    function switchRankPlatform(p){
      if(rankPlatform.value===p) return
      rankPlatform.value=p; saveLS('rankPlatform',p)
      ranks.value=[]; rankGroups.value=[]; curRank.value=null; rankSongs.value=[]
      loadRanks()
    }
    async function loadRanks(){
      const pf = rankPlatform.value
      try{
        const d=await api('/api/toplist',{platform:pf})
        if(pf!==rankPlatform.value) return
        if(d.code===0){
          const list = (d.data && d.data.list) || []
          ranks.value=list
          rankGroups.value=(d.data && Array.isArray(d.data.groups) && d.data.groups.length) ? d.data.groups : (list.length ? [{ name:'', list }] : [])
          if(ranks.value.length) openRank(ranks.value[0])
        } else { ranks.value=[]; rankGroups.value=[]; showToast(d.message||'加载榜单失败') }
      }catch(e){ if(pf===rankPlatform.value) showToast('加载榜单失败') }
    }
    function openRank(r){
      if(!r) return
      curRank.value=r;rankSongs.value=[]
      const pf = rankPlatform.value || r.platform || 'wy'
      api('/api/rank',{id:r.id,platform:pf}).then(d=>{
        if(d.code===0 && curRank.value===r) rankSongs.value=d.data.songs||[]
      }).catch(()=>{})
    }

    // ---------- 收藏 ----------
    function isFav(s){return favorites.value.some(x=>x.name===s.name&&x.id===s.id)}
    function toggleFav(s){
      const idx=favorites.value.findIndex(x=>x.name===s.name&&x.id===s.id)
      if(idx>=0){favorites.value.splice(idx,1);showToast('已取消收藏')}
      else{favorites.value.unshift({id:s.id,name:s.name,artists:s.artists,album:s.album,pic:s.pic,duration:s.duration,platform:s.platform,local:!!s.local,localPath:s.localPath||''});showToast('已收藏')}
      saveLS('favorites',favorites.value)
    }

    // ---------- 下载（桌面端/安卓端均直接保存到目录） ----------
    const filteredDownloads = computed(()=>downloads.value.filter(d=>{
      if(dlFilter.value==='all') return true
      if(dlFilter.value==='downloading') return d.status==='queued' || d.status==='downloading'
      return d.status===dlFilter.value
    }))
    const dlCounts = computed(()=>{
      const c = { all: downloads.value.length, queued: 0, downloading: 0, done: 0, error: 0, active: 0 }
      downloads.value.forEach(d=>{ if(c[d.status] !== undefined) c[d.status]++ })
      c.active = c.queued + c.downloading
      return c
    })
    const dlCurrentName = computed(()=>{
      const it = downloads.value.find(d=>d.key === dlCurrentKey.value)
      return it ? it.name : ''
    })
    async function refreshDownloadDir(){
      if(isElectron){
        try{ downloadDir.value=await window.desktopAPI.getDownloadDir() }
        catch(e){ downloadDir.value='默认下载目录' }
      }else if(isEmbedded){
        const plugin = nativeDownloadPlugin()
        if(plugin && typeof plugin.getDirectory === 'function'){
          try{
            const d = await plugin.getDirectory()
            if(d && d.name){ downloadDir.value = d.name; androidDlName.value = d.custom ? d.name : ''; saveLS('androidDlName', androidDlName.value) }
          }catch(e){ downloadDir.value = androidDlName.value || '下载/星河音乐' }
        }else{
          downloadDir.value = androidDlName.value || '下载/星河音乐'
        }
      }
      else{ downloadDir.value='浏览器模式（走下载链接）' }
    }
    async function chooseDownloadDir(){
      if(isElectron){
        const dir=await window.desktopAPI.chooseDownloadDir()
        if(dir){downloadDir.value=dir;showToast('下载目录已设为：'+dir)}
      }else if(isEmbedded){
        const plugin = nativeDownloadPlugin()
        if(!plugin || typeof plugin.chooseDirectory !== 'function'){ showToast('当前版本不支持选择目录，请更新 APK'); return }
        try{
          const d = await plugin.chooseDirectory()
          if(d && d.name){
            downloadDir.value = d.name; androidDlName.value = d.name; saveLS('androidDlName', d.name)
            showToast('下载目录已设为：'+d.name)
          }
        }catch(e){
          const msg = (e && (e.message || e.errorMessage)) || ''
          if(!/取消|cancel/i.test(msg)) showToast('选择目录失败：'+(msg||'未知错误'))
        }
      }else{showToast('浏览器模式不支持选择目录，请使用桌面端或安卓端')}
    }
    async function resetDownloadDir(){
      if(!isEmbedded) return
      const plugin = nativeDownloadPlugin()
      try{
        if(plugin && typeof plugin.resetDirectory === 'function') await plugin.resetDirectory()
        downloadDir.value = '下载/星河音乐'; androidDlName.value = ''; saveLS('androidDlName','')
        showToast('已恢复默认下载目录：下载/星河音乐')
      }catch(e){ showToast('恢复默认失败') }
    }
    function openDownloadDir(){
      if(isElectron){ window.desktopAPI.openDownloadDir() }
      else if(isEmbedded){ showToast('文件保存在：' + (downloadDir.value || '下载/星河音乐')) }
    }

    // ---------- 听歌识曲（仅上传音频指纹，不上传原始录音；仅手机端/浏览器提供，桌面端已移除入口避免白屏） ----------
    function openRecognize(){
      if(isElectron){ showToast('听歌识曲请在手机端使用（桌面版暂不支持）'); return }
      recogAbort = true
      showRecognize.value = true; recogState.value = 'idle'
      recogMsg.value = ''; recogResult.value = null; recogLevel.value = 0; recogSec.value = 10
    }
    function closeRecognize(){ recogAbort = true; showRecognize.value = false }
    async function recognizePcmPayload(pcm){
      recogState.value = 'recognizing'; recogMsg.value = '正在匹配歌曲…'
      try{
        const d = await apiPost('/api/recognize', {
          pcm: window.XingheRecognize.int16ToBase64(pcm), sampleRate: 16000, channels: 1
        })
        if(recogAbort || !showRecognize.value) return
        if(d.code !== 0) throw new Error(d.message || '识别失败')
        if(d.data && d.data.matched){
          recogResult.value = d.data; recogState.value = 'result'; recogMsg.value = ''
        }else{
          recogState.value = 'error'; recogMsg.value = '没听出来，请靠近音源或换一段副歌再试'
        }
      }catch(e){
        if(recogAbort || !showRecognize.value) return
        recogState.value = 'error'; recogMsg.value = (e && (e.message || e.errorMessage)) || '识别失败，请检查网络'
      }
    }
    async function startRecognizeMic(){
      if(isElectron || !window.XingheRecognize) return
      recogAbort = false
      recogState.value = 'recording'; recogResult.value = null
      recogMsg.value = '正在聆听周围音乐…'; recogLevel.value = 0; recogSec.value = 10
      try{
        const pcm = await window.XingheRecognize.captureMic(10,
          v => { recogLevel.value = v },
          s => { recogSec.value = s },
          () => recogAbort)
        if(recogAbort || !showRecognize.value) return
        await recognizePcmPayload(pcm)
      }catch(e){
        if(recogAbort || !showRecognize.value) return
        recogState.value = 'error'; recogMsg.value = (e && e.message) || '无法录音'
      }
    }
    async function onRecognizeFile(ev){
      const f = ev && ev.target && ev.target.files && ev.target.files[0]
      if(ev && ev.target) ev.target.value = ''
      if(isElectron || !f || !window.XingheRecognize) return
      recogAbort = false
      recogState.value = 'recognizing'; recogResult.value = null; recogMsg.value = '正在解析音频…'
      try{
        const pcm = await window.XingheRecognize.fileToPcm(f)
        if(recogAbort || !showRecognize.value) return
        await recognizePcmPayload(pcm)
      }catch(e){
        if(recogAbort || !showRecognize.value) return
        recogState.value = 'error'; recogMsg.value = (e && e.message) || '文件识别失败'
      }
    }
    function normRecogText(s){ return String(s || '').toLowerCase().replace(/[\s\-_()（）\[\]【】,，.·'"：:]/g, '') }
    async function playRecognizedResult(){
      const r = recogResult.value
      if(!r) return
      const q = (r.title + ' ' + r.artist).trim()
      closeRecognize()
      try{
        const d = await api('/api/search', { keyword: q, limit: 12, platform: 'all' })
        const list = (d && d.code === 0 && d.data && d.data.songs) || []
        const nt = normRecogText(r.title), na = normRecogText(r.artist)
        const best = list.find(s => normRecogText(s.name) === nt && (!na || normRecogText(s.artists).includes(na) || na.includes(normRecogText(s.artists))))
          || list.find(s => normRecogText(s.name).includes(nt) || nt.includes(normRecogText(s.name)))
        if(best){ playSong(best, [best]); showToast('已找到并播放：' + best.name); return }
      }catch(e){}
      keyword.value = q; lastKeyword.value = q; searched.value = true; tab.value = 'search'; doSearch()
      showToast('已为你搜索：' + q)
    }
    function searchRecognizedResult(){
      const r = recogResult.value
      if(!r) return
      const q = (r.title + ' ' + r.artist).trim()
      closeRecognize()
      keyword.value = q; lastKeyword.value = q; searched.value = true; tab.value = 'search'; doSearch()
    }

    // 获取可写入 .lrc 的歌词文本：本地歌曲优先同目录同名 .lrc，否则在线获取；失败返回空串（不影响音频下载）
    async function fetchDownloadLyric(s){
      if(!s || !s.name) return ''
      if(s.local){
        try{
          const t = await getLocalLyricText(s)
          if(t && /\[\d{1,3}:\d{1,2}/.test(t)) return t
        }catch(e){}
      }
      try{
        const d = await api('/api/lyric',{id:s.id||'',name:s.name,artists:s.artists||'',platform:s.platform==='local'?'wy':(s.platform||'wy'),duration:s.duration||0})
        if(d && d.code===0 && d.data){
          const t = String(d.data.lyric || d.data.tlyric || '')
          if(/\[\d{1,3}:\d{1,2}/.test(t)) return t
        }
      }catch(e){}
      return ''
    }
    function arrayBufferToDataUrl(buf, mime){
      const bytes = new Uint8Array(buf)
      let bin = ''
      for(let i=0;i<bytes.length;i+=8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i+8192))
      return 'data:' + mime + ';base64,' + btoa(bin)
    }
    // ---------- 下载队列管理：顺序下载、暂停/继续、删除、失败重试，退出重进可恢复队列 ----------
    // 下载文件名 → {歌曲名, 艺术家} 映射：纠正旧版安卓下载（文件名「歌名 - 歌手」）被本地扫描解析反的问题
    function dlBaseFromPath(p){
      const s = String(p || '').replace(/^file:\/+/i, '').replace(/\\/g, '/')
      return (s.split('/').pop() || '').toLowerCase()
    }
    function dlNameMapLoad(){ return loadLS('dlNameMap', {}) || {} }
    function registerDlName(path, name, artists){
      if(!path || !name) return
      const base = dlBaseFromPath(path)
      if(!base) return
      const map = dlNameMapLoad()
      map[base] = [String(name), String(artists || '')]
      const keys = Object.keys(map)
      if(keys.length > 8000){ for(const k of keys.slice(0, keys.length - 8000)) delete map[k] }
      saveLS('dlNameMap', map)
    }
    function fixLocalSongMeta(songs){
      if(!songs || !songs.length) return
      const map = dlNameMapLoad()
      let dirty = false
      // 旧下载历史兜底（v3.8.5 及以前下载的任务没有写入映射，这里按任务 path 的文件名补齐）
      downloads.value.forEach(d=>{
        if(!d || !d.path || !d.name) return
        const b = dlBaseFromPath(d.path)
        if(b && !map[b]){ map[b] = [String(d.name), String(d.artists || '')]; dirty = true }
      })
      if(dirty) saveLS('dlNameMap', map)
      // 反置索引（歌手|歌名）：个别旧文件名与记录不完全一致（例如系统加了重名后缀）时，
      // 若解析结果恰好是某条下载记录的「歌名↔歌手」反置，也能纠正回来
      const rev = new Map()
      Object.keys(map).forEach(k=>{
        const v = map[k]
        if(v && v[0] && v[1]) rev.set(String(v[1]).toLowerCase() + '|' + String(v[0]).toLowerCase(), v)
      })
      let changed = false
      songs.forEach(s=>{
        let m = map[dlBaseFromPath(s.localPath)]
        if(!m && s.artists){
          m = rev.get(String(s.name || '').toLowerCase() + '|' + String(s.artists).toLowerCase())
        }
        if(!m) return
        const nm = String(m[0] || ''), ar = String(m[1] || '')
        if(nm && (s.name !== nm || (ar && s.artists !== ar))){
          s.name = nm; if(ar) s.artists = ar; changed = true
        }
      })
      if(changed && window.XingheLocal && window.XingheLocal.sortSongs) window.XingheLocal.sortSongs(songs)
    }
    // 启动时处理上次退出被中断的下载任务：从「下载中」退回排队（已暂停），不自动消耗流量，等用户点「继续下载」
    function normalizeDownloadsOnStart(){
      let touched = false, mapDirty = false
      const map = dlNameMapLoad()
      downloads.value.forEach(d=>{
        if(!d) return
        if(d.status === 'downloading'){ d.status = 'queued'; d.statusText = '已暂停'; touched = true }
        else if(d.status === 'queued' && !d.statusText){ d.statusText = '排队中…'; touched = true }
        if(d.path && d.name){
          const b = dlBaseFromPath(d.path)
          if(b && !map[b]){ map[b] = [String(d.name), String(d.artists || '')]; mapDirty = true }
        }
      })
      if(touched) saveLS('downloads', downloads.value)
      if(mapDirty){
        const keys = Object.keys(map)
        if(keys.length > 8000){ for(const k of keys.slice(0, keys.length - 8000)) delete map[k] }
        saveLS('dlNameMap', map)
      }
    }
    function dlSongKey(s){ return String(s.id || '') + '|' + String(s.platform || 'wy') + '|' + String(s.name || '') + '|' + String(s.artists || '') }
    function makeDownloadItem(s, quality){
      return {
        key: Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        id: s.id || '', name: s.name, artists: s.artists || '', album: s.album || '',
        platform: s.platform || 'wy', quality: quality || dlQuality.value,
        status: 'queued', statusText: '排队中…', href: '', path: '',
        lyric: '', lyricPath: '', local: !!s.local, localPath: s.localPath || '',
        duration: s.duration || 0, err: ''
      }
    }
    // 批量加入队列（同曲已在排队/下载中则跳过），按入队顺序依次下载
    function enqueueDownloads(songs, quality){
      const pending = new Set(downloads.value.filter(d=>d.status === 'queued' || d.status === 'downloading').map(d=>dlSongKey(d)))
      const batch = []
      for(const s of (songs || [])){
        if(!s || !s.name) continue
        const k = dlSongKey(s)
        if(pending.has(k)) continue
        pending.add(k)
        batch.push(makeDownloadItem(s, quality))
      }
      if(batch.length){ downloads.value.unshift(...batch); saveLS('downloads', downloads.value) }
      return batch.length
    }
    async function runDownloadQueue(){
      if(dlQueueRunning.value) return
      dlQueuePaused.value = false
      dlQueueRunning.value = true
      let processed = 0
      try{
        while(true){
          if(dlQueuePaused.value) break
          const next = downloads.value.find(d=>d.status === 'queued')
          if(!next) break
          dlCurrentKey.value = next.key
          next.status = 'downloading'; next.statusText = '解析音源…'; next.err = ''
          saveLS('downloads', downloads.value)
          await saveDownloadTask(next)
          processed++
          dlCurrentKey.value = ''
          const alive = downloads.value.some(d=>d.key === next.key)
          if(alive){
            if(next.status === 'done') showToast('下载完成：' + next.name + (next.lyric === 'yes' ? '（含歌词）' : ''))
            else if(next.status === 'error') showToast('下载失败：' + next.name + ' - ' + next.statusText)
          }
          saveLS('downloads', downloads.value)
        }
      }finally{
        dlQueueRunning.value = false
        dlCurrentKey.value = ''
        if(!dlQueuePaused.value && processed > 0 && !downloads.value.some(d=>d.status === 'queued')){
          showToast('下载队列已全部完成')
        }
      }
    }
    function pauseDownloadQueue(){
      if(!dlQueueRunning.value) return
      dlQueuePaused.value = true
      showToast('当前任务完成后暂停队列')
    }
    function resumeDownloadQueue(){
      dlQueuePaused.value = false
      if(dlQueueRunning.value) return
      if(!downloads.value.some(d=>d.status === 'queued')) return
      runDownloadQueue()
    }
    function removeDownload(d){
      if(!d) return
      const idx = downloads.value.findIndex(x=>x.key === d.key)
      if(idx < 0) return
      const wasDownloading = d.status === 'downloading' && d.key === dlCurrentKey.value
      downloads.value.splice(idx, 1)
      saveLS('downloads', downloads.value)
      if(wasDownloading) showToast('已取消任务（正在进行的请求可能仍会保存该文件）')
      else if(d.status === 'done') showToast('已删除任务记录（不删除已下载的文件）')
      else showToast('已删除任务')
    }
    function clearDownloads(status){
      if(status !== 'done' && status !== 'error') return
      const n = downloads.value.filter(d=>d.status === status).length
      if(!n) return
      downloads.value = downloads.value.filter(d=>d.status !== status)
      saveLS('downloads', downloads.value)
      showToast('已清空' + (status === 'done' ? '已完成' : '失败') + '记录（不删除已下载的文件）')
    }

    function dlLyricQuery(s){
      return 'id='+encodeURIComponent(s.id||'')+'&name='+encodeURIComponent(s.name)+'&artists='+encodeURIComponent(s.artists||'')+'&duration='+encodeURIComponent(s.duration||0)+'&platform='+encodeURIComponent(s.platform==='local'?'wy':(s.platform||'wy'))
    }
    // 把解析出的直链交给桌面主进程 / 安卓原生插件保存；返回 { ok, path, trial, duration, error, ... }
    async function trySaveFromUrl(item, s, d, lyricText, quality, fresh, useKey){
      if(isElectron){
        item.statusText = '正在下载…'; saveLS('downloads', downloads.value)
        return await window.desktopAPI.saveDownload({
          url:d.data.url, name:s.name, artists:s.artists, id:s.id||'', platform:s.platform||'wy',
          quality:d.data.quality||quality, lyricText, filename:'', raw:null, duration:s.duration||0
        })
      }
      const plugin = nativeDownloadPlugin()
      if(!plugin || typeof plugin.download !== 'function') throw new Error('当前客户端版本不支持下载，请安装新版 APK')
      const realQ = d.data.quality || quality
      const ext = /flac|ape|wav|lossless/i.test(realQ) ? '.flac' : '.mp3'
      const safe = String(s.name||'歌曲').replace(/[\\/:*?"<>|]/g,'_')
      const artist = String(s.artists||s.artist||'').replace(/[\\/:*?"<>|]/g,'_').slice(0,40)
      const filename = (artist ? artist + ' - ' : '') + safe + ext
      const mime = ext === '.flac' ? 'audio/flac' : 'audio/mpeg'
      const lyricFilename = filename.replace(/\.[^.]+$/, '') + '.lrc'
      const payload = { url:d.data.url, filename, mime, lyricText, lyricFilename, duration:s.duration||0 }
      item.statusText = '正在下载…'; saveLS('downloads', downloads.value)
      let res
      try{
        res = await plugin.download(payload)
      }catch(err1){
        if(fresh) throw err1
        // 直链可能过期（410），强制刷新当前音源直链后重试一次
        let d2 = null
        try{
          d2 = await api('/api/url',{id:s.id,name:s.name,artists:s.artists,album:s.album,duration:s.duration,platform:s.platform,quality,refresh:'1',use:useKey||''})
        }catch(e2){}
        if(!d2 || d2.code!==0 || !d2.data || !d2.data.url) throw err1
        res = await plugin.download(Object.assign({}, payload, { url:d2.data.url }))
      }
      if(res && res.ok){ res.path = res.path || filename; return res }
      return res || { ok:false, error:'保存失败' }
    }
    async function saveDownloadTask(item){
      const quality = item.quality
      const s = { id: item.id || '', name: item.name || '', artists: item.artists || '', album: item.album || '', platform: item.platform || 'wy', duration: item.duration || 0, local: !!item.local, localPath: item.localPath || '' }
      try{
        // 歌词与音源解析并行获取，不额外增加批量下载耗时
        const lyricPromise = fetchDownloadLyric(s).catch(()=> '')
        let localFile = null, localRaw = null, localFilename = ''
        if(s.local){
          localFile = await getLocalFile(s)
          if(!localFile) throw new Error('本地文件未就绪，请重新扫描')
          localFilename = localFile.name
          localRaw = await localFile.arrayBuffer()
        }
        const lyricText = await lyricPromise

        // ⓪ 本地歌曲导出：保存原文件，不走音源解析/试听校验
        if(localFile){
          if(isElectron){
            item.statusText = '正在下载…'; saveLS('downloads', downloads.value)
            const res = await window.desktopAPI.saveDownload({
              url:'', name:s.name, artists:s.artists, quality, lyricText, filename:localFilename, raw:localRaw, duration:s.duration||0
            })
            if(res && res.ok){
              item.status='done';item.statusText='已完成';item.path=res.path;item.lyric=res.lyricOk?'yes':'no';item.lyricPath=res.lyricPath||''
              registerDlName(res.path, s.name, s.artists)
            }else{item.status='error';item.statusText=(res && res.error)||'保存失败'}
          }else if(isEmbedded){
            const plugin = nativeDownloadPlugin()
            if(!plugin || typeof plugin.download !== 'function') throw new Error('当前客户端版本不支持下载，请安装新版 APK')
            const mime = /flac|ape|wav|lossless/i.test(localFilename) ? 'audio/flac' : 'audio/mpeg'
            const payload = { url:'', filename:localFilename, mime, lyricText, lyricFilename:localFilename.replace(/\.[^.]+$/, '') + '.lrc', duration:s.duration||0, data:arrayBufferToDataUrl(localRaw, mime) }
            item.statusText = '正在下载…'; saveLS('downloads', downloads.value)
            const res = await plugin.download(payload)
            if(res && res.ok){
              item.status='done';item.statusText='已完成'
              item.path = res.path || localFilename
              item.lyric = res.lyricOk ? 'yes' : 'no'
              item.lyricPath = res.lyricPath || ''
              item.href = ''
              registerDlName(item.path, s.name, s.artists)
            }else{item.status='error';item.statusText=(res && res.error)||'保存失败'}
          }else{
            const objUrl = URL.createObjectURL(localFile)
            const a=document.createElement('a');a.href=objUrl;a.download=localFilename;document.body.appendChild(a);a.click();a.remove()
            setTimeout(()=>URL.revokeObjectURL(objUrl), 60000)
            if(lyricText){
              const a2=document.createElement('a');a2.href='/api/lyric/download?'+dlLyricQuery(s);a2.download=s.name+'.lrc';document.body.appendChild(a2);a2.click();a2.remove()
            }
            item.status='done';item.statusText='点击下载';item.lyric=lyricText?'yes':'no'
          }
          saveLS('downloads', downloads.value)
          return
        }

        // ① 浏览器模式：只生成下载链接，由浏览器确认保存（无法在本地校验音频时长）
        if(!isElectron && !isEmbedded){
          const use = buildUseList().join(',')
          item.statusText = '解析音源…'; saveLS('downloads', downloads.value)
          const d = await api('/api/url',{id:s.id,name:s.name,artists:s.artists,album:s.album,duration:s.duration,platform:s.platform,quality,use})
          if(!d || d.code!==0 || !d.data || !d.data.url) throw new Error((d && d.message) || '无法解析链接')
          const lyricQuery = dlLyricQuery(s)
          item.href='/api/download?'+lyricQuery+'&quality='+encodeURIComponent(quality)+'&use='+encodeURIComponent(use)
          const a=document.createElement('a');a.href=item.href;a.download=s.name;document.body.appendChild(a);a.click();a.remove()
          if(lyricText){
            const a2=document.createElement('a');a2.href='/api/lyric/download?'+lyricQuery;a2.download=s.name+'.lrc';document.body.appendChild(a2);a2.click();a2.remove()
          }
          item.status='done';item.statusText='点击下载';item.lyric=lyricText?'yes':'no'
          saveLS('downloads', downloads.value)
          return
        }

        // ② 桌面端 / 安卓端：按启用的音源逐个尝试；音源只返回试听片段（时长不足 60 秒）时丢弃并换下一个音源
        let plan = buildSourcePlan()
        if(!plan.length && !COMPLIANCE_MODE) plan = [{ use: buildUseList().join(','), name: '全部音源' }]
        if(!plan.length) throw new Error('未启用任何音源：合规模式已关闭内置音源，请在「音源管理」导入并启用合法音源')
        let lastErr = '', trialOnly = true
        for(let si = 0; si < plan.length; si++){
          const cur = plan[si]
          item.statusText = plan.length > 1 ? ('尝试音源 ' + (si + 1) + '/' + plan.length + '：' + cur.name) : '解析音源…'
          saveLS('downloads', downloads.value)
          let d
          try{
            d = await api('/api/url',{id:s.id,name:s.name,artists:s.artists,album:s.album,duration:s.duration,platform:s.platform,quality,use:cur.use,refresh:si > 0 ? '1' : ''})
          }catch(e){ lastErr = errMsg(e) || '网络异常'; trialOnly = false; continue }
          if(!d || d.code!==0 || !d.data || !d.data.url){ lastErr = (d && d.message) || '无法解析下载链接'; trialOnly = false; continue }
          let res
          try{ res = await trySaveFromUrl(item, s, d, lyricText, quality, si > 0, cur.use) }
          catch(e){ lastErr = errMsg(e) || '下载失败'; trialOnly = false; continue }
          if(res && res.ok){
            item.status='done';item.statusText='已完成'
            item.path = res.path || ''
            item.lyric = res.lyricOk ? 'yes' : 'no'
            item.lyricPath = res.lyricPath || ''
            item.href = ''
            if(item.path) registerDlName(item.path, s.name, s.artists)
            saveLS('downloads', downloads.value)
            return
          }
          if(res && res.trial){
            lastErr = res.error || '音源仅返回试听片段，未下载完整歌曲'
            continue
          }
          lastErr = (res && (res.error || res.message)) || '下载失败'
          trialOnly = false
        }
        if(!lastErr) lastErr = '所有已启用音源均无法下载完整歌曲'
        else if(trialOnly) lastErr += '，未下载完整歌曲'
        throw new Error(lastErr)
      }catch(e){
        item.status='error';item.statusText=errMsg(e) || '下载失败';item.err=item.statusText
      }
      saveLS('downloads',downloads.value)
    }
    function downloadSong(s){
      if(!s || !s.name) return
      const k = dlSongKey(s)
      if(downloads.value.some(d=>(d.status === 'queued' || d.status === 'downloading') && dlSongKey(d) === k)){
        showToast('已在下载队列中：' + s.name); return
      }
      downloads.value.unshift(makeDownloadItem(s, dlQuality.value))
      saveLS('downloads', downloads.value)
      showToast('已加入下载队列：' + s.name)
      resumeDownloadQueue()
    }
    function retryDownload(d){
      if(!d) return
      if(d.status === 'queued' || d.status === 'downloading') return
      d.status='queued'; d.statusText='排队中…'; d.err=''; d.path=''; d.href=''; d.lyric=''; d.lyricPath=''
      saveLS('downloads', downloads.value)
      resumeDownloadQueue()
    }
    function downloadAll(){
      const pl=detailPlaylist.value; if(!pl||!pl.songs.length)return
      const n = enqueueDownloads(pl.songs, dlQuality.value)
      if(!n){ showToast('所选歌曲均已在下载队列中'); return }
      showToast('已加入下载队列 ' + n + ' 首（含歌词，后台顺序进行）')
      resumeDownloadQueue()
    }

    // ---------- 自定义音源导入 ----------
    function srcMsg(t,err){sourceMsg.value=t;sourceErr.value=!!err}
    async function registerSource(code,label){
      srcImporting.value=true;srcMsg('正在验证音源脚本…')
      try{
        const res=await apiPost('/api/source/register',{code,label})
        if(res.code===0){
          const s={id:res.data.id,name:res.data.name,version:res.data.version,platforms:res.data.platforms,enabled:true}
          const idx=customSources.value.findIndex(x=>x.id===s.id)
          if(idx>=0)customSources.value[idx]=s;else customSources.value.unshift(s)
          saveLS('customSources',customSources.value)
          srcMsg('导入成功：'+s.name+'（'+(s.platforms||[]).join('/')+'）',false)
          showToast('音源已导入：'+s.name)
        }else{srcMsg(res.message||'导入失败',true)}
      }catch(e){srcMsg('导入失败：'+e.message,true)}
      finally{srcImporting.value=false}
    }
    function confirmSourceRisk(){
      try{ return window.confirm('自定义音源脚本会在本机执行并可发起网络请求，请仅导入你信任的来源。继续吗？') }
      catch(e){ return true }
    }
    async function importSourceUrl(){
      const u=sourceUrl.value.trim(); if(!u){srcMsg('请输入在线音源URL',true);return}
      if(!confirmSourceRisk()) return
      srcImporting.value=true;srcMsg('正在获取在线音源…')
      try{
        const d=await api('/api/source/fetch',{url:u})
        if(d.code!==0||!d.data.text)throw new Error(d.message||'获取失败')
        srcImporting.value=false
        await registerSource(d.data.text, u.split('/').pop()||'在线音源')
      }catch(e){srcMsg('在线导入失败：'+e.message,true);srcImporting.value=false}
    }
    function onSourceFile(e){
      const f=e.target.files[0]; if(!f)return
      if(!confirmSourceRisk()){ e.target.value=''; return }
      const reader=new FileReader()
      reader.onload=()=>registerSource(reader.result,f.name.replace(/\.js$/i,''))
      reader.readAsText(f)
      e.target.value=''
    }
    async function toggleSource(s, e){
      if(!COMPLIANCE_MODE && !s.enabled && !hasAnySourceEnabled()){
        s.enabled = true
        if(e && e.target) e.target.checked = true
        showToast('至少保留一个启用的音源')
        return
      }
      try{await apiPost('/api/source/toggle',{id:s.id,enabled:s.enabled})}
      catch(e){}
      saveLS('customSources',customSources.value);showToast(s.enabled?'已启用':'已禁用')
    }
    async function removeSource(s){
      try{await apiPost('/api/source/remove',{id:s.id})}catch(e){}
      customSources.value=customSources.value.filter(x=>x.id!==s.id)
      saveLS('customSources',customSources.value);showToast('已删除音源')
    }
    async function syncSources(){
      // 把本地保存的音源列表同步到后端（后端重启后持久化在 data/custom_sources.json）
      try{const d=await api('/api/source/list');if(d.code===0){
        const remote=d.data
        const merged=remote.map(r=>{
          const local=customSources.value.find(x=>x.id===r.id)
          return Object.assign({},r,{enabled:local?local.enabled:r.enabled})
        })
        customSources.value=merged;saveLS('customSources',merged)
      }}catch(e){}
    }

    // ---------- 本地音乐库（扫描终端本地文件，离线播放；不走音源解析） ----------
    async function applyLocalScan(result, dirName){
      localFileMap.clear()
      result.files.forEach((rec, rel) => localFileMap.set(rel, rec))
      fixLocalSongMeta(result.songs)
      localSongs.value = result.songs
      localDirName.value = dirName || ''
      localScanMsg.value = result.songs.length
        ? ('共 ' + result.songs.length + ' 首本地歌曲' + (dirName ? ' · ' + dirName : '') + '，断网也可播放')
        : '没有扫描到音乐文件（支持 mp3 / flac / m4a / aac / ogg / opus / wav 等）'
      probeLocalDurations(result.songs)
    }
    // 原生插件返回 entries（path/size/mtime/url/lyricText）→ 与 scanFileList 同构结果
    function nativeScanToResult(res){
      const files = new Map(); const songs = []
      const entries = (res && res.entries) || []
      entries.forEach(e => {
        if(!e || !e.path || !window.XingheLocal || !window.XingheLocal.isAudioFile(e.path)) return
        const s = window.XingheLocal.songFromPath(e.path, e.size, e.mtime)
        songs.push(s)
        files.set(e.path, {
          url: e.url || '',
          fileName: String(e.path).split('/').pop() || e.path,
          lyricText: e.lyricText || ''
        })
      })
      if(window.XingheLocal && window.XingheLocal.sortSongs) window.XingheLocal.sortSongs(songs)
      return { songs: songs, files: files, scanned: entries.length }
    }
    function errMsg(e){ return (e && (e.message || e.errorMessage)) || String(e || '') }
    async function nativePickFolder(){
      if(!nativeLocal || localScanning.value) return
      localScanning.value = true; localScanMsg.value = '正在选择音乐文件夹…'
      try{
        const res = await nativeLocal.pickFolder()
        const result = nativeScanToResult(res)
        await applyLocalScan(result, (res && res.name) || localDirName.value)
        if(result.songs.length) showToast('本地音乐扫描完成：' + result.songs.length + ' 首')
        else showToast('没有扫描到音乐文件（支持 mp3 / flac / m4a / wav 等）')
      }catch(e){
        const msg = errMsg(e)
        if(!/取消/.test(msg)){ localScanMsg.value = '选择文件夹失败：' + msg; showToast('选择文件夹失败：' + msg) }
        else if(!localSongs.value.length) localScanMsg.value = ''
      }finally{ localScanning.value = false }
    }
    async function nativeScanSaved(opts){
      opts = opts || {}
      if(!nativeLocal || localScanning.value) return
      localScanning.value = true
      if(!opts.silent) localScanMsg.value = '正在扫描本地音乐…'
      try{
        const res = await nativeLocal.scanFolder()
        const result = nativeScanToResult(res)
        await applyLocalScan(result, (res && res.name) || localDirName.value)
        if(!opts.silent){
          if(result.songs.length) showToast('本地音乐扫描完成：' + result.songs.length + ' 首')
          else showToast('没有扫描到音乐文件（支持 mp3 / flac / m4a / wav 等）')
        }
      }catch(e){
        const msg = errMsg(e)
        if(/尚未选择|NO_FOLDER/.test(msg)){
          if(opts.fallbackPick){ localScanning.value = false; await nativePickFolder(); return }
          if(!opts.silent) localScanMsg.value = '还没有选择音乐文件夹，请先点「选择音乐文件夹」'
        }else{
          if(!opts.silent){ localScanMsg.value = '扫描失败：' + msg; showToast('扫描失败：' + msg) }
          // 目录被移动/授权失效 → 引导重新选择文件夹
          if(opts.fallbackPick){ localScanning.value = false; await nativePickFolder(); return }
        }
      }finally{ localScanning.value = false }
    }
    async function nativePickFiles(){
      if(!nativeLocal || localScanning.value) return
      localScanning.value = true; localScanMsg.value = '正在导入本地文件…'
      try{
        const res = await nativeLocal.pickFiles()
        const result = nativeScanToResult(res)
        await applyLocalScan(result, (res && res.name) || localDirName.value)
        const added = Number(res && res.added) || 0
        if(added > 0) showToast('已导入 ' + added + ' 个文件' + (result.songs.length ? '，本地库共 ' + result.songs.length + ' 首' : ''))
        else if(result.songs.length) showToast('未发现新的音频文件（已选文件可能已在本地库）')
        else showToast('所选文件中没有音频文件（支持 mp3 / flac / m4a / wav 等）')
      }catch(e){
        const msg = errMsg(e)
        if(!/取消/.test(msg)){ localScanMsg.value = '导入文件失败：' + msg; showToast('导入文件失败：' + msg) }
        else if(!localSongs.value.length) localScanMsg.value = ''
      }finally{ localScanning.value = false }
    }
    async function pickLocalFiles(){
      if(nativeLocal){ await nativePickFiles(); return }
      if(localFileInput.value) localFileInput.value.click()
    }
    async function scanLocalHandle(handle){
      localScanning.value = true; localScanMsg.value = '正在扫描本地音乐…'
      try{
        const result = await window.XingheLocal.scanDirectoryHandle(handle, n => { localScanMsg.value = '正在扫描本地音乐… 已检查 ' + n + ' 个文件' })
        await applyLocalScan(result, handle.name || '')
        if(result.songs.length) showToast('本地音乐扫描完成：' + result.songs.length + ' 首')
      }catch(e){
        localScanMsg.value = '扫描失败：' + ((e && e.message) || e)
      }finally{ localScanning.value = false }
    }
    async function pickLocalDir(){
      if(!window.XingheLocal) return
      if(nativeLocal){ await nativePickFolder(); return }
      if(!localPickerSupported){ if(localDirInput.value) localDirInput.value.click(); return }
      try{
        const handle = await window.showDirectoryPicker()
        try{ await window.XingheLocal.saveRootHandle(handle) }catch(e){}
        localRescanTried = true
        await scanLocalHandle(handle)
      }catch(e){ if(e && e.name !== 'AbortError') showToast('选择文件夹失败：' + (e.message || e)) }
    }
    // 打开本地页/启动时：有已保存目录则自动重扫（安卓原生目录授权持久化；浏览器需已授权）
    async function ensureLocalLibrary(){
      if(localRescanTried || localSongs.value.length || !window.XingheLocal) return
      localRescanTried = true
      if(nativeLocal){ await nativeScanSaved({ silent: true, fallbackPick: false }); return }
      try{
        const handle = await window.XingheLocal.loadRootHandle()
        if(!handle) return
        localDirName.value = handle.name || ''
        if(await window.XingheLocal.queryPermission(handle) === 'granted') await scanLocalHandle(handle)
        else localScanMsg.value = '已记住上次的音乐文件夹「' + (handle.name || '') + '」，点「重新扫描」授权后即可离线播放'
      }catch(e){}
    }
    async function rescanLocal(){
      if(!window.XingheLocal) return
      if(nativeLocal){ await nativeScanSaved({ silent: false, fallbackPick: true }); return }
      try{
        const handle = await window.XingheLocal.loadRootHandle()
        if(handle){
          if(await window.XingheLocal.requestPermission(handle) === 'granted'){ await scanLocalHandle(handle); return }
          showToast('未获得文件夹读取授权')
          return
        }
      }catch(e){}
      pickLocalDir()
    }
    async function onLocalFilesChosen(ev){
      const files = ev && ev.target ? ev.target.files : null
      if(!files || !files.length || !window.XingheLocal) return
      localScanning.value = true
      try{
        const result = window.XingheLocal.scanFileList(files)
        await applyLocalScan(result, '')
        if(result.songs.length) showToast('已导入 ' + result.songs.length + ' 首本地歌曲')
        else showToast('所选文件中没有音频文件（支持 mp3 / flac / m4a / wav 等）')
      }finally{
        localScanning.value = false
        if(ev.target) ev.target.value = ''
      }
    }
    async function clearLocalLibrary(){
      localSongs.value = []; localFileMap.clear(); localDirName.value = ''; localScanMsg.value = ''; localKeyword.value = ''
      if(window.XingheLocal) await window.XingheLocal.clearRootHandle()
      if(nativeLocal && typeof nativeLocal.clearLibrary === 'function'){
        try{ await nativeLocal.clearLibrary() }catch(e){}
      }
      showToast('本地音乐库已清空（不删除你的音乐文件）')
    }
    async function getLocalFile(s){
      const rec = s && localFileMap.get(s.localPath)
      if(!rec) return null
      if(rec.file) return rec.file
      if(rec.handle) return await rec.handle.getFile()
      if(rec.url){
        // 原生插件本机回环 URL：下载本地歌曲时读回字节并包装成 File（播放不走这里，直接流式播放）
        const r = await fetch(rec.url)
        if(!r.ok) throw new Error('读取本地文件失败')
        const blob = await r.blob()
        const fname = rec.fileName || (String(s.localPath || '').split('/').pop() || 'local')
        try{ return new File([blob], fname, { type: blob.type || 'application/octet-stream' }) }
        catch(e){ try{ blob.name = fname }catch(e2){} return blob }
      }
      return null
    }
    // 本地歌曲的可播放 URL：原生直接回环流式地址（支持 Range 拖动）；浏览器/桌面用 Blob URL
    async function getLocalPlayUrl(s){
      const rec = s && localFileMap.get(s.localPath)
      if(rec && rec.url) return { url: rec.url, revoke: false }
      const f = await getLocalFile(s)
      if(!f) return null
      return { url: URL.createObjectURL(f), revoke: true }
    }
    async function getLocalLyricText(s){
      const rec = s && localFileMap.get(s.localPath)
      if(!rec) return ''
      if(rec.lyricText) return rec.lyricText
      try{
        const f = rec.lyricFile || (rec.lyricHandle ? await rec.lyricHandle.getFile() : null)
        if(!f) return ''
        return window.XingheLocal && window.XingheLocal.readFileText ? await window.XingheLocal.readFileText(f) : await f.text()
      }catch(e){ return '' }
    }
    function playAllLocal(){
      if(displayLocalSongs.value.length) playSong(displayLocalSongs.value[0], displayLocalSongs.value)
    }
    // 后台逐首读取时长（本地文件读取很快，并发 3 首，避免大曲库卡界面）
    function probeLocalDurations(songs){
      const list = (songs || []).filter(x => !x.duration)
      let idx = 0
      const worker = async () => {
        while(idx < list.length){
          const s = list[idx++]
          try{
            const play = await getLocalPlayUrl(s)
            if(!play || !play.url) continue
            const url = play.url
            const dur = await new Promise(resolve => {
              const a = new Audio()
              const done = v => { try{ a.removeAttribute('src'); a.load() }catch(e){} resolve(v) }
              a.preload = 'metadata'
              a.onloadedmetadata = () => done(a.duration)
              a.onerror = () => done(0)
              setTimeout(() => done(0), 4000)
              a.src = url
            })
            if(play.revoke) URL.revokeObjectURL(url)
            if(isFinite(dur) && dur > 0) s.duration = Math.round(dur)
          }catch(e){}
        }
      }
      for(let i = 0; i < 3; i++) worker()
    }

    // ---------- 音频缓存（桌面端/自建服务；缓存命中直接本地播放，未命中再走音源解析） ----------
    function songCacheKey(s){
      if(!s || !s.name) return ''
      return [s.platform||'wy', s.id||'', s.name||'', s.artists||'', quality.value||'flac'].join('|')
    }
    async function refreshCacheStats(){
      if(isEmbedded) return
      try{
        const d = await api('/api/cache/stats')
        if(d.code===0 && d.data){
          cacheStats.value = d.data
          if(typeof d.data.enabled === 'boolean' && d.data.enabled !== cacheEnabled.value) cacheEnabled.value = d.data.enabled
          if(d.data.maxMB && d.data.maxMB !== cacheMaxMB.value) cacheMaxMB.value = d.data.maxMB
        }
      }catch(e){}
    }
    async function applyCacheConfig(){
      cacheEnabled.value = !!cacheEnabled.value
      const n = Math.min(20480, Math.max(64, Math.round(Number(cacheMaxMB.value)||1024)))
      if(n !== cacheMaxMB.value) cacheMaxMB.value = n
      saveLS('cacheEnabled', cacheEnabled.value); saveLS('cacheMaxMB', n)
      if(isEmbedded) return
      try{
        const d = await apiPost('/api/cache/config',{ enabled: cacheEnabled.value, maxMB: n })
        if(d.code===0 && d.data){ cacheStats.value = d.data; showToast('缓存设置已保存') }
      }catch(e){ showToast('缓存设置保存失败') }
    }
    async function clearAudioCache(){
      if(isEmbedded) return
      try{
        const d = await apiPost('/api/cache/clear',{})
        if(d.code===0 && d.data){ cacheStats.value = d.data; showToast('音频缓存已清空') }
      }catch(e){ showToast('清空缓存失败') }
    }
    function maybeCacheAudio(s, data){
      if(isEmbedded || !cacheEnabled.value || !s || !data || !data.url) return
      if(/\/api\/cache\/audio\?/.test(data.url)) return
      const key = songCacheKey(s)
      if(!key) return
      apiPost('/api/cache/save',{ key, url:data.url, quality:quality.value, source:data.source||'', name:s.name||'', artists:s.artists||'', platform:s.platform||'wy', id:s.id||'' })
        .then(()=>setTimeout(refreshCacheStats, 1200)).catch(()=>{})
    }

    // ---------- 播放（轮询全部已启用音源，全部无结果才下一首；断线/缓冲自动换源续播） ----------
    const STALL_MS = 8000
    const buffering = ref(false); const bufferingText = ref('')
    let playGen = 0, wantPlaying = false, retryTimer = null
    let loadingMedia = false
    let playingFromCache = false
    let localObjectUrl = ''
    let currentSourceName = ''
    let lastPos = 0, lastProgressAt = 0
    let pendingSwitchPos = 0
    // 本轮播放的音源轮询顺序（按「音源管理」启用顺序逐个尝试）与当前索引
    let srcOrder = [], srcIdx = 0
    // 临时播放（搜索结果单曲）：记录原来的播放上下文，播完/失败后恢复原列表
    let tempActive = false, tempReturn = null
    let autoSkipCount = 0, autoSkipping = false
    let lastStateSaveAt = 0

    function setBuffering(on, text){ buffering.value = !!on; bufferingText.value = text || '' }
    function clearRetryTimer(){ retryTimer = null; pendingSwitchPos = 0 }
    function sourceLabel(key){
      const b = builtinSources.value.find(x => x.key === key)
      if (b) return b.name.split(' · ')[0]
      const c = customSources.value.find(x => 'custom:' + x.id === key)
      return c ? c.name : key
    }
    function buildSourcePlan(){
      const list = []
      builtinSources.value.forEach(s => { if (s.enabled) list.push({ use: s.key, name: sourceLabel(s.key) }) })
      customSources.value.forEach(s => { if (s.enabled) list.push({ use: 'custom:' + s.id, name: s.name }) })
      return list
    }
    function resetSourcePlan(){
      srcOrder = buildSourcePlan()
      if (!srcOrder.length && !COMPLIANCE_MODE) srcOrder = [{ use: buildUseList().join(','), name: '全部音源' }]
      srcIdx = 0
      currentSourceName = ''
    }
    // 待执行的换源（原 setTimeout 在后台/熄屏时会被系统限流甚至冻结，改为由看门狗与原生心跳驱动）
    function runPendingSwitch(){
      if(!retryTimer || Date.now() < retryTimer) return false
      retryTimer = null
      const s = current.value
      const pos = pendingSwitchPos; pendingSwitchPos = 0
      if(!wantPlaying || !s) return false
      startPlay(s, { resumeAt: pos, silent: true, switching: true })
      return true
    }
    function buildUrlParams(s, opts){
      opts = opts || {}
      const p = { id:s.id||'', name:s.name, artists:s.artists||'', album:s.album||'', duration:s.duration||0, platform:s.platform||'wy', quality:quality.value }
      if(opts.refresh) p.refresh = '1'
      p.use = opts.use || buildUseList().join(',')
      return p
    }

    // ---------- 播放状态持久化（重启/升级后恢复「正在播放」与播放列表） ----------
    function playStateSnapshot(){
      const base = (tempActive && tempReturn) ? tempReturn : null
      const q = base ? base.queue : queue.value
      const c = base ? base.current : current.value
      const livePos = (audio && !isNaN(audio.currentTime) && audio.currentTime > 0) ? audio.currentTime : lastPos
      const pos = base ? (base.lastPos || 0) : (livePos || 0)
      const dur = base ? (base.duration || 0) : (duration.value || (c && c.duration) || 0)
      const ql = base ? (base.resolvedQuality || '') : resolvedQuality.value
      if (!c || !c.name) return null
      return { v:1, queue: Array.isArray(q) ? q.slice(0, 2000) : [c], current: c, pos: Math.round((Number(pos)||0) * 10) / 10, duration: Number(dur) || 0, mode: modeIdx.value, quality: ql, updated: Date.now() }
    }
    function savePlayState(){
      try{
        const snap = playStateSnapshot()
        if (!snap) return
        saveLS('playState', snap)
        lastStateSaveAt = Date.now()
      }catch(e){}
    }
    function restorePlayState(){
      try{
        const st = loadLS('playState', null)
        if (!st || !st.current || !st.current.name) return false
        queue.value = Array.isArray(st.queue) && st.queue.length ? st.queue : [st.current]
        current.value = st.current
        if (st.mode === 0 || st.mode === 1 || st.mode === 2) { modeIdx.value = st.mode; playMode.value = st.mode }
        lastPos = Number(st.pos) || 0
        curTime.value = lastPos
        seekVal.value = Math.floor(lastPos) || 0
        duration.value = Number(st.duration) || Number(st.current.duration) || 0
        resolvedQuality.value = st.quality || '已暂停'
        wantPlaying = false; playing.value = false
        lastProgressAt = Date.now()
        loadLyric(st.current)
        return true
      }catch(e){ return false }
    }

    function giveUpPlayback(s, err){
      clearRetryTimer(); setBuffering(false)
      wantPlaying = false; playing.value = false
      resolvedQuality.value = '播放失败'
      publishMedia(true)
      savePlayState()
      showToast((err && err.message) ? ('播放失败：' + err.message) : '播放失败')
      try{ audio.pause() }catch(e){}
      try{ audio.removeAttribute('src'); audio.load() }catch(e){}
      srcOrder = []; srcIdx = 0; currentSourceName = ''; playingFromCache = false
      // 临时播放失败 → 回到原来的播放列表继续
      if(tempActive){
        if(tempReturn){
          const r = tempReturn; tempReturn = null; tempActive = false
          queue.value = r.queue; current.value = r.current
          lastPos = r.lastPos || 0; curTime.value = lastPos; duration.value = r.duration || 0
          resolvedQuality.value = r.resolvedQuality || ''
          loadLyric(r.current)
          resetSourcePlan()
          startPlay(r.current, { resumeAt: r.lastPos || 0 })
        } else {
          tempActive = false
        }
        return
      }
      // 全部已启用音源都失败 → 自动切下一首（队列只有一首时不循环重播；整张列表都失败过一轮则停止避免死循环）
      // 连续 3 首都失败就停止：避免每首解析超时叠加，静默连跳几十首、拖 1 分钟以上
      if(playCfg.value.autoNextOnError && queue.value.length > 1){
        autoSkipCount++
        if(autoSkipCount >= queue.value.length || autoSkipCount >= 3){ autoSkipCount = 0; autoSkipping = false; return }
        const i = queue.value.findIndex(x => x.name === s.name && x.id === s.id)
        const isLast = i === queue.value.length - 1
        if(!(isLast && modeIdx.value === 2)){ autoSkipping = true; next() }
      }
    }
    function switchSourceForPlay(s, err, resumeAt){
      if(!wantPlaying || !s || current.value !== s) return
      if(s.local){ giveUpPlayback(s, err || new Error('本地文件播放失败')); return }
      if(retryTimer || loadingMedia) return
      // 当前音源失败/卡顿 → 轮询下一个已启用音源；全部音源都失败才放弃本曲（自动下一首）
      if(playingFromCache){
        // 本地缓存播放中途异常 → 从头按音源顺序解析
        playingFromCache = false
        srcIdx = 0
        currentSourceName = ''
      } else {
        if(srcIdx < 0) srcIdx = 0
        srcIdx++
        currentSourceName = ''
      }
      if(srcIdx >= srcOrder.length){
        giveUpPlayback(s, err || new Error('所有已启用音源均无法播放该歌曲'))
        return
      }
      const pos = resumeAt != null ? resumeAt : (lastPos || 0)
      setBuffering(true, '当前音源异常，正在切换音源（' + (srcIdx + 1) + '/' + srcOrder.length + '）：' + (srcOrder[srcIdx] ? srcOrder[srcIdx].name : '') + '…')
      pendingSwitchPos = pos
      retryTimer = Date.now() + 500
    }
    async function startPlay(s, opts){
      opts = opts || {}
      const gen = ++playGen
      clearRetryTimer()
      playingFromCache = false
      wantPlaying = true
      lastProgressAt = Date.now()
      const resumeAt = opts.resumeAt != null ? opts.resumeAt : 0
      // 立即停掉并卸载旧音频：解析/缓冲新歌期间绝不让上一首继续出声
      // （否则会出现「界面和桌面歌词已切到下一首，声音还在放旧歌，直到新歌解析完才切换」）
      loadingMedia = true
      if(localObjectUrl){ try{ URL.revokeObjectURL(localObjectUrl) }catch(e){} localObjectUrl = '' }
      try{ audio.pause() }catch(e){}
      try{ audio.removeAttribute('src'); audio.load() }catch(e){}
      playing.value = false
      lastPos = resumeAt
      curTime.value = resumeAt
      seekVal.value = Math.floor(resumeAt)
      if(!opts.silent){ resolvedQuality.value = '正在解析音源…'; setBuffering(false) }
      if(!srcOrder.length) resetSourcePlan()
      publishMedia(true)
      let lastErr = ''
      // 尝试用某个 URL 起播并做试听片段校验；返回 'ok' | 'blocked' | 'fail' | 'abort'
      const tryPlayUrl = async (url, cacheMode) => {
        audio.src = url
        audio.volume = muted.value ? 0 : volume.value
        if(resumeAt > 0.4){
          const seekTo = resumeAt
          const onMeta = () => {
            if(gen !== playGen) return
            try{ if(!isFinite(audio.duration) || seekTo < audio.duration - 0.5) audio.currentTime = seekTo }catch(e){}
          }
          audio.addEventListener('loadedmetadata', onMeta, { once:true })
        }
        try{
          await audio.play()
        }catch(err){
          if(gen !== playGen) return 'abort'
          if(err && err.name === 'NotAllowedError'){
            wantPlaying = false; playing.value = false; setBuffering(false)
            resolvedQuality.value = '点击播放'
            return 'blocked'
          }
          lastErr = (err && err.message) || '音频加载失败'
          return 'fail'
        }
        if(gen !== playGen) return 'abort'
        // 试听片段识别：原曲时长正常（≥80 秒或未知）但实际音频不足 60 秒 → 判定为试听片段，换下一个音源
        const expectDur = Number(s.duration) || 0
        let gotDur = audio.duration
        if(!isFinite(gotDur) || gotDur <= 0){
          gotDur = await new Promise((resolve) => {
            let done = false
            const finish = (v) => {
              if(done) return
              done = true
              clearTimeout(tm)
              try{ audio.removeEventListener('loadedmetadata', onM); audio.removeEventListener('durationchange', onM) }catch(e){}
              resolve(v)
            }
            const onM = () => { if(isFinite(audio.duration) && audio.duration > 0) finish(audio.duration) }
            const tm = setTimeout(() => finish(audio.duration), 2500)
            audio.addEventListener('loadedmetadata', onM)
            audio.addEventListener('durationchange', onM)
          })
        }
        if(gen !== playGen) return 'abort'
        if(!s.local && isFinite(gotDur) && gotDur > 0 && gotDur < 60 && (!expectDur || expectDur >= 80)){
          try{ audio.pause() }catch(e){}
          try{ audio.removeAttribute('src'); audio.load() }catch(e){}
          lastErr = cacheMode ? '缓存音频不完整' : ('音源仅返回试听片段（' + Math.round(gotDur) + ' 秒）')
          return 'fail'
        }
        playing.value = true
        autoSkipCount = 0
        lastPos = audio.currentTime || resumeAt
        lastProgressAt = Date.now()
        setBuffering(false)
        savePlayState()
        return 'ok'
      }
      try{
        // ⓪ 本地音乐：直接读终端本地文件播放，断网可用，不走音源解析
        if(s.local){
          let play = null
          try{ play = await getLocalPlayUrl(s) }catch(e){}
          if(gen !== playGen) return
          // 启动自动扫描可能尚未完成：等待正在进行的扫描，必要时触发一次扫描后再试
          if(!play && nativeLocal){
            for(let i = 0; i < 40 && localScanning.value; i++) await new Promise(r => setTimeout(r, 150))
            if(gen !== playGen) return
            play = await getLocalPlayUrl(s)
            if(!play && !localScanning.value){
              try{ await nativeScanSaved({ silent: true, fallbackPick: false }); play = await getLocalPlayUrl(s) }catch(e){}
            }
          }
          if(gen !== playGen) return
          if(!play || !play.url){
            giveUpPlayback(s, new Error('本地文件未就绪，请到「本地」页重新扫描音乐文件夹'))
            return
          }
          currentSourceName = '本地文件'
          resolvedQuality.value = (String(s.localPath || '').split('.').pop() || '').toUpperCase() + ' · 本地文件'
          const url = play.url
          localObjectUrl = play.revoke ? url : ''
          const r = await tryPlayUrl(url, true)
          if(r === 'ok'){ playingFromCache = false; return }
          if(play.revoke){ URL.revokeObjectURL(url); localObjectUrl = '' }
          if(r === 'blocked' || r === 'abort') return
          giveUpPlayback(s, new Error(lastErr || '本地文件无法播放（格式可能不受支持）'))
          return
        }
        // ① 先查本地缓存：听过的歌曲直接读取缓存播放，不再从头换源
        if(!isEmbedded && cacheEnabled.value){
          const cacheKey = songCacheKey(s)
          if(cacheKey){
            let hit = null
            try{
              const cr = await api('/api/cache/lookup', { key: cacheKey })
              if(gen !== playGen) return
              if(cr && cr.code === 0 && cr.data && cr.data.hit && cr.data.url) hit = cr.data
            }catch(e){}
            if(hit){
              currentSourceName = '本地缓存'
              resolvedQuality.value = ((hit.quality || quality.value || '').toUpperCase()) + ' · 本地缓存'
              const r = await tryPlayUrl(hit.url, true)
              if(r === 'ok'){ playingFromCache = true; return }
              if(r === 'blocked' || r === 'abort') return
              // 缓存不可用（文件损坏/不完整）→ 停掉并继续走正常音源解析
              try{ audio.pause() }catch(e){}
              try{ audio.removeAttribute('src'); audio.load() }catch(e){}
              playing.value = false
              currentSourceName = ''
              resolvedQuality.value = '正在解析音源…'
            }
          }
        }
        if(COMPLIANCE_MODE && !srcOrder.length){
          loadingMedia = false
          wantPlaying = false; playing.value = false
          resolvedQuality.value = '未配置音源'
          setBuffering(false)
          publishMedia(true)
          savePlayState()
          showToast('未启用任何音源，请先在「音源管理」导入并启用合法音源')
          return
        }
        // ② 缓存未命中 → 按启用的音源顺序逐个解析并尝试播放
        while(srcIdx < srcOrder.length){
          const cur = srcOrder[srcIdx]
          if(srcOrder.length > 1) setBuffering(true, '正在尝试音源（' + (srcIdx + 1) + '/' + srcOrder.length + '）：' + cur.name + '…')
          lastProgressAt = Date.now()
          let d
          try{
            d = await api('/api/url', buildUrlParams(s, { use: cur.use, refresh: (opts.refresh || srcIdx > 0) ? '1' : '' }))
          }catch(e){ d = { code: -1, message: (e && e.message) || '网络异常' } }
          if(gen !== playGen) return
          if(d.code !== 0 || !d.data || !d.data.url){
            lastErr = (d && d.message) || '无法解析播放链接'
            srcIdx++; continue
          }
          currentSourceName = d.data.source || cur.name
          resolvedQuality.value = (d.data.quality||'').toUpperCase() + ' · ' + (d.data.source||'')
          serverOk.value = true
          const r = await tryPlayUrl(d.data.url, false)
          if(r === 'ok'){ playingFromCache = false; maybeCacheAudio(s, d.data); return }
          if(r === 'blocked' || r === 'abort') return
          srcIdx++; continue
        }
      } finally {
        if(gen === playGen) loadingMedia = false
      }
      if(gen !== playGen) return
      // 所有已启用音源都无结果 → 放弃本曲（自动下一首）
      giveUpPlayback(s, new Error(lastErr || '所有已启用音源均无法播放该歌曲'))
    }
    async function playSong(s,list){
      if(!autoSkipping) autoSkipCount = 0
      autoSkipping = false
      tempActive = false; tempReturn = null
      current.value=s;queue.value=list||[s]
      currentSourceName = ''; lastPos = 0; srcOrder = []; srcIdx = 0
      curTime.value = 0; seekVal.value = 0; duration.value = Number(s.duration) || 0
      addHistorySong(s)
      loadLyric(s)
      resetSourcePlan()
      await startPlay(s, { resumeAt: 0 })
    }
    // 搜索结果单曲「临时播放」：不覆盖原播放列表，播完/失败/下一首时回到原来的列表
    async function playTemp(s){
      if(!tempActive){
        tempReturn = (current.value && queue.value && queue.value.length) ? {
          queue: queue.value.slice(), current: current.value,
          lastPos: Math.max(0, lastPos || (audio.currentTime || 0)),
          duration: duration.value || current.value.duration || 0,
          resolvedQuality: resolvedQuality.value || ''
        } : null
        showToast(tempReturn ? '临时播放，播完继续原列表' : '临时播放')
      }
      tempActive = true
      current.value = s; queue.value = [s]
      currentSourceName = ''; lastPos = 0; srcOrder = []; srcIdx = 0
      curTime.value = 0; seekVal.value = 0; duration.value = Number(s.duration) || 0
      addHistorySong(s)
      loadLyric(s)
      resetSourcePlan()
      await startPlay(s, { resumeAt: 0 })
    }
    // 从临时播放回到原播放列表：mode = 'resume'（原曲续播）| 'next' | 'prev'
    function leaveTempPlayback(mode){
      const r = tempReturn
      tempReturn = null; tempActive = false
      if(!r || !r.current || !r.queue || !r.queue.length) return false
      if(mode === 'next' || mode === 'prev'){
        const i = r.queue.findIndex(x => x.name === r.current.name && x.id === r.current.id)
        const n = mode === 'next' ? r.queue[(i + 1) % r.queue.length] : r.queue[(i - 1 + r.queue.length) % r.queue.length]
        if(n) playSong(n, r.queue)
        return true
      }
      queue.value = r.queue; current.value = r.current
      lastPos = r.lastPos || 0; curTime.value = lastPos; duration.value = r.duration || 0
      resolvedQuality.value = r.resolvedQuality || ''
      loadLyric(r.current)
      resetSourcePlan()
      startPlay(r.current, { resumeAt: r.lastPos || 0 })
      return true
    }
    function togglePlay(){
      if(!current.value)return
      if(wantPlaying){
        wantPlaying=false; playing.value=false
        clearRetryTimer(); setBuffering(false)
        try{ audio.pause() }catch(e){}
        publishMedia(true)
        savePlayState()
      }else{
        wantPlaying=true; playing.value=true
        if(audio.src && !audio.error){
          audio.play().catch(()=>{ startPlay(current.value, { resumeAt: lastPos || audio.currentTime || 0, silent:true }) })
        }else{
          startPlay(current.value, { resumeAt: lastPos || 0 })
        }
        publishMedia(true)
      }
    }
    function next(){
      if(tempActive && tempReturn){ leaveTempPlayback('next'); return }
      if(!queue.value.length)return
      const i=queue.value.findIndex(x=>x.name===current.value.name&&x.id===current.value.id)
      let n
      if(modeIdx.value===1)n=queue.value[i>=0?i:0]
      else if(modeIdx.value===2)n=queue.value[(i+1)%queue.value.length]
      else n=queue.value[(i+1)%queue.value.length]
      if(n)playSong(n,queue.value)
    }
    function prev(){
      if(tempActive && tempReturn){ leaveTempPlayback('prev'); return }
      if(!queue.value.length)return
      const i=queue.value.findIndex(x=>x.name===current.value.name&&x.id===current.value.id)
      const n=queue.value[(i-1+queue.value.length)%queue.value.length]
      if(n)playSong(n,queue.value)
    }
    function cycleMode(){modeIdx.value=(modeIdx.value+1)%modes.length;playMode.value=modeIdx.value;saveAllCfg();savePlayState();showToast('播放模式：'+modeLabel.value)}
    function onSeek(){if(duration.value){audio.currentTime=seekVal.value;curTime.value=seekVal.value;lastPos=seekVal.value;lastProgressAt=Date.now();savePlayState();syncDesktopLyric(true)}}
    function onSeekClick(e){if(!duration.value)return;const r=e.currentTarget.getBoundingClientRect();const p=(e.clientX-r.left)/r.width;const t=p*duration.value;audio.currentTime=t;lastPos=t;lastProgressAt=Date.now();savePlayState();syncDesktopLyric(true)}
    function applyVolume(){audio.volume=muted.value?0:volume.value;if(playCfg.value.rememberVolume){playCfg.value.defaultVolume=volume.value;saveLS('playCfg',playCfg.value)}}

    audio.addEventListener('timeupdate',()=>{
      if(loadingMedia || !audio.getAttribute('src')) return // 解析/换源期间音频被卸载：忽略归零的 currentTime，保留续播进度
      curTime.value=audio.currentTime;seekVal.value=Math.floor(audio.currentTime)
      // 播放中且进度确实推进 → 认为当前音源正常
      if(wantPlaying && !audio.paused && !audio.seeking){
        if(Math.abs(audio.currentTime-lastPos) > 0.05 || Date.now()-lastProgressAt > 2000){
          lastPos=audio.currentTime;lastProgressAt=Date.now()
          if(buffering.value && !retryTimer && !loadingMedia) setBuffering(false)
          // 定时落盘播放位置，应用被关掉/重启后仍能恢复「正在播放」
          if(Date.now() - lastStateSaveAt > 6000) savePlayState()
        }
      }
    })
    audio.addEventListener('loadedmetadata',()=>{duration.value=audio.duration||0})
    audio.addEventListener('playing',()=>{ if(!retryTimer && !loadingMedia){ setBuffering(false); if(wantPlaying){ playing.value=true; publishMedia(true) } } })
    audio.addEventListener('canplay',()=>{ if(!retryTimer && !loadingMedia) setBuffering(false) })
    audio.addEventListener('waiting',()=>{ if(wantPlaying && !retryTimer && !loadingMedia) setBuffering(true,'缓冲中…') })
    audio.addEventListener('ended',()=>{
      if(tempActive){
        // 临时单曲播完：回到原播放列表继续播放（原曲接续）；没有原列表则停止
        if(!leaveTempPlayback('resume')){
          tempActive = false; tempReturn = null
          wantPlaying = false; playing.value = false
          resolvedQuality.value = '播放结束'
          publishMedia(true)
          savePlayState()
        }
        return
      }
      if(modeIdx.value===1){audio.currentTime=0;audio.play()}else next()
    })
    audio.addEventListener('error',()=>{
      if(!current.value || !wantPlaying) return
      if(loadingMedia || !audio.getAttribute('src')) return // 解析/尝试音源阶段或已卸载音频由 startPlay 内部处理
      const code = audio.error && audio.error.code
      if(code === 1) return // 切歌/暂停导致的 abort，忽略
      switchSourceForPlay(current.value, new Error(code === 4 ? '音频地址失效' : '音频加载失败'), lastPos)
    })

    // 看门狗：播放中进度超过 8 秒不推进（缓冲卡死/断网/直链失效）→ 换源并从原进度续播
    // 注意：不依赖 setTimeout 定时器链（安卓后台/熄屏会被 WebView 限流或冻结），
    // 由下面的 setInterval + 安卓原生前台服务心跳（window.__xhTick）共同驱动。
    let prevTickAt = Date.now()
    function watchdogTick(){
      const now = Date.now()
      const gap = now - prevTickAt
      prevTickAt = now
      // 定时器被系统休眠/后台冻结后恢复：本次只校准时间，不误判为卡顿
      if(gap > 5000){ lastProgressAt = now; return }
      if(retryTimer){
        if(now >= retryTimer) runPendingSwitch()
        return
      }
      if(!wantPlaying || !current.value) return
      if(loadingMedia) return
      if(audio.paused || audio.ended) return
      const idle = now - lastProgressAt
      if(idle > STALL_MS){
        switchSourceForPlay(current.value, new Error('缓冲超时'), lastPos)
      } else if(idle > 2500 && !buffering.value){
        setBuffering(true, '缓冲中…')
      }
    }
    // 安卓端由原生插件（XingheMedia）在后台/熄屏时定时调用，保证卡顿后仍能自动换源续播
    window.__xhTick = watchdogTick
    setInterval(watchdogTick, 1500)
    document.addEventListener('visibilitychange', ()=>{
      if(document.hidden) savePlayState()
      else { watchdogTick(); syncDesktopLyric(false); if(!isElectron) checkUpdate() }
    })

    // ---------- 歌词 ----------
    const lyrics = ref([]); const lyricLoading = ref(false); const lrcBox = ref(null)
    let lrcEls = []; let lyricReq = 0
    function setLrcEl(el,i){ if(el) lrcEls[i]=el; else lrcEls[i]=undefined }
    const lyricIndex = computed(()=>{
      const arr=lyrics.value, t=curTime.value
      let idx=-1
      for(let i=0;i<arr.length;i++){ if(arr[i].t<=t+0.2) idx=i; else break }
      return idx
    })
    // 估算一句歌词的“实际演唱结束时间”（剔除句尾间奏/留白）：用全曲正常歌词行的中位字速 × 当前行字数
    let lyricSpeedCache = { arr: null, med: 0 }
    function lyricCharCount(text){ return Array.from(String(text||'').replace(/\s+/g,'')).length }
    function lyricIsSungLine(text){
      const s = String(text||'').trim()
      return !!s && !/^(♪+|…+|\.{3,}|-+|作词|作曲|编曲|制作人|词[:：]|曲[:：]|OP[:：]|SP[:：])/.test(s)
    }
    function lyricMedianSpeed(arr){
      if(lyricSpeedCache.arr === arr) return lyricSpeedCache.med
      const sp = []
      for(let k=0;k+1<arr.length;k++){
        const a=arr[k], b=arr[k+1]
        if(!a || !b || !lyricIsSungLine(a.text)) continue
        const d = Number(b.t) - Number(a.t)
        if(!(d >= 1 && d <= 12)) continue
        const c = lyricCharCount(a.text)
        if(c < 2) continue
        sp.push(c / d)
      }
      let med = 0
      if(sp.length){ sp.sort((x,y)=>x-y); med = sp[Math.floor(sp.length/2)] }
      lyricSpeedCache = { arr, med }
      return med
    }
    function estimateLineSingEnd(arr, i, start, end){
      const dur = end - start
      if(!(dur > 0.2)) return end
      const cur = arr[i]
      if(!cur || !lyricIsSungLine(cur.text)) return end
      const n = lyricCharCount(cur.text)
      if(!n) return end
      const med = lyricMedianSpeed(arr)
      if(!(med > 0)) return end
      const est = n / med
      // 下限避免独字/短句一闪而过；上限不超过到下一句的整段时间
      const lo = Math.min(dur, Math.max(0.9, n * 0.16))
      return start + Math.min(dur, Math.max(lo, est))
    }
    let lastDesktopLyricKey = ''
    function syncDesktopLyric(force){
      if(!isElectron || !window.desktopAPI || typeof window.desktopAPI.lyricsUpdate !== 'function') return
      const s = current.value
      let payload
      if(!s){
        payload = { active:false, song:'', artist:'', line:'', trans:'', next:'', playing:false, syncing:false, accent: desktopLyricColor.value || themeAccent(), size: desktopLyricSize.value, opacity: desktopLyricOpacity.value, time:0, lineStart:0, lineEnd:0, lineSingEnd:0, lineIndex:0 }
      }else{
        const i = lyricIndex.value
        const cur = i>=0 ? lyrics.value[i] : null
        const nxt = i>=0 ? lyrics.value[i+1] : (lyrics.value[0] || null)
        const lineStart = cur ? Number(cur.t) || 0 : 0
        let lineEnd = 0
        if(cur){
          if(nxt && Number(nxt.t) > lineStart) lineEnd = Number(nxt.t)
          else if(duration.value && duration.value > lineStart) lineEnd = duration.value
          else lineEnd = lineStart + 6
        }
        const lineSingEnd = cur ? Math.round(estimateLineSingEnd(lyrics.value, i, lineStart, lineEnd) * 100) / 100 : 0
        // 切歌/换源/缓冲期间 audio 已卸载（currentTime 归零或非有限值），用 lastPos 续接进度，避免桌面歌词进度条丢失
        const liveT = audio.currentTime
        const timeVal = (loadingMedia || !Number.isFinite(liveT) || liveT <= 0) ? (Number(lastPos) || 0) : liveT
        payload = {
          active:true, song:s.name||'', artist:s.artists||'',
          line: cur ? (cur.text||'') : (lyricLoading.value ? '歌词加载中…' : (lyrics.value.length ? '♪' : '暂无歌词')),
          trans: (cur && playCfg.value.showTrans) ? (cur.trans||'') : '',
          next: nxt ? (nxt.text||'') : '',
          playing: !!wantPlaying, syncing: !!loadingMedia, accent: desktopLyricColor.value || themeAccent(), size: desktopLyricSize.value,
          opacity: desktopLyricOpacity.value,
          time: Math.round((Number.isFinite(timeVal) ? timeVal : 0) * 100) / 100, lineStart, lineEnd, lineSingEnd, lineIndex: i >= 0 ? i : 0
        }
      }
      const key = JSON.stringify(payload)
      if(!force && key === lastDesktopLyricKey) return
      lastDesktopLyricKey = key
      try{ window.desktopAPI.lyricsUpdate(payload) }catch(e){}
    }
    function themeAccent(){
      const t = themes.find(x => x.key === theme.value)
      return (t && t.color) || '#3ec98a'
    }
    // 歌词元信息行（作词/作曲/编曲/制作人等）过滤：避免歌曲前奏阶段把这些非演唱行当歌词显示
    const LRC_META_RE = /^(作词|作詞|作曲|编曲|編曲|填词|填詞|词|曲|词曲|制作人|製作人|制作|監製|监制|出品人|出品|发行|發行|混音|母带|母帶|录音|錄音|吉他|贝斯|貝斯|鼓|键盘|鍵盤|弦乐|弦樂|和声|和聲|和音|人声编辑|配唱|策划|統籌|统筹|企划|企劃|宣传|宣傳|封面|后期|後期|OP|SP|ISRC|Producer|Composer|Lyricist|Arranger|Mixing|Mastering|Vocal|Guitar|Bass|Drums?|Recorded|Published|Program|混音师|录音师|录音室|母带工程师|音乐总监|监制人)\s*[:：\/]/i
    const LRC_META_EN_RE = /^(produced|written|composed|arranged|mixed|mastered|recorded|lyrics?|music|production)\s+(by|:)/i
    function parseLrc(text){
      if(!text) return []
      const out=[]; const re=/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
      String(text).split(/\r?\n/).forEach(line=>{
        const times=[]; let m; re.lastIndex=0
        while((m=re.exec(line))){
          const min=+m[1], sec=+m[2]
          let frac=0
          if(m[3]) frac = m[3].length>=3 ? +m[3]/1000 : +m[3]/100
          times.push(min*60+sec+frac)
        }
        const txt=line.replace(re,'').trim()
        if(!txt||!times.length) return
        if(LRC_META_RE.test(txt)||LRC_META_EN_RE.test(txt)) return
        times.forEach(t=>out.push({t,text:txt}))
      })
      out.sort((a,b)=>a.t-b.t)
      // 歌词文件首行常为「歌名 - 歌手」标题行（如 龙卷风 (混音) - 周杰伦/G.E.M.邓紫棋），前奏阶段不应作为歌词显示
      const filtered=out.filter((x,idx)=>!(idx<2 && x.t<=8 && /^[^-–—]{1,60}\s[-–—]\s[^-–—]{1,60}$/.test(x.text)))
      const res=[]
      for(const x of filtered){ if(res.length && Math.abs(res[res.length-1].t-x.t)<0.02) continue; res.push(x) }
      return res
    }
    async function loadLyric(s){
      const rid=++lyricReq
      lyrics.value=[]; lrcEls=[]
      if(lrcBox.value) lrcBox.value.scrollTop=0
      if(!s||!s.name){ lyricLoading.value=false; return }
      lyricLoading.value=true
      try{
        if(s.local){
          const text = await getLocalLyricText(s)
          if(rid!==lyricReq) return
          const localLines = text ? parseLrc(text).map(l=>({t:l.t,text:l.text,trans:''})) : []
          if(localLines.length){
            lyrics.value = localLines
            publishMedia(true)
            return
          }
        }
        const d=await api('/api/lyric',{id:s.id||'',name:s.name,artists:s.artists||'',platform:s.platform||'wy',duration:s.duration||0})
        if(rid!==lyricReq) return
        if(d.code===0&&d.data){
          const main=parseLrc(d.data.lyric||'')
          const trans=parseLrc(d.data.tlyric||'')
          let arr=[]
          if(main.length){
            arr = main.map(l=>({t:l.t,text:l.text,trans:''}))
            if(trans.length){
              for(const l of arr){
                let best='', bd=0.45
                for(const tr of trans){
                  const dd=Math.abs(tr.t-l.t)
                  if(dd<bd){bd=dd;best=tr.text}
                }
                if(best && best!==l.text) l.trans=best
              }
              // 两边时间轴对不上（不同来源译文）时：行数一致则按行顺序对齐
              const matched = arr.filter(x => x.trans).length
              if(matched < Math.max(1, Math.floor(arr.length * 0.3)) && trans.length === arr.length){
                for(let i = 0; i < arr.length; i++){
                  const tr = trans[i].text
                  if(tr && tr !== arr[i].text) arr[i].trans = tr
                }
              }
            }
          }else if(trans.length){
            arr = trans.map(l=>({t:l.t,text:l.text,trans:''}))
          }
          lyrics.value=arr
        }
        publishMedia(true)
      }catch(e){ /* 无歌词 */ }
      finally{ if(rid===lyricReq) lyricLoading.value=false }
    }
    function seekLyric(l){
      if(!l) return
      const t = (duration.value && duration.value>0) ? Math.min(l.t, Math.max(0, duration.value-0.2)) : l.t
      audio.currentTime=t; curTime.value=t; lastPos=t; lastProgressAt=Date.now()
    }
    function scrollToLyric(i,smooth){
      const box=lrcBox.value, el=lrcEls[i]
      if(!box||!el) return
      const top=el.offsetTop-box.clientHeight/2+el.offsetHeight/2
      box.scrollTo({top:Math.max(0,top), behavior: smooth===false?'auto':'smooth'})
    }
    watch(lyricIndex, i=>{
      syncDesktopLyric(false)
      if(carLyric.value) publishMedia(false)
      if(!showFull.value||i<0) return
      nextTick(()=>scrollToLyric(i))
    })
    watch(carLyric, v=>{
      saveLS('carLyric', v)
      lastMediaKey = ''
      publishMedia(true)
    })
    watch(showFull, v=>{
      if(!v) return
      setTimeout(()=>{
        if(lyricIndex.value>=0) scrollToLyric(lyricIndex.value,false)
        else if(lrcBox.value) lrcBox.value.scrollTop=0
      }, 80)
    })

    function fmtTime(s){s=Math.floor(s||0);return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')}
    function fmtCount(n){n=Number(n)||0;return n>=10000?(n/10000).toFixed(1)+'万':String(n)}

    watch(bgImage, v => saveLS('bgImage',v))
    watch(playMode, v => { modeIdx.value = v })
    watch(theme, () => syncDesktopLyric(true))
    watch(desktopLyricSize, v => {
      const n = Math.min(48, Math.max(16, Math.round(Number(v) || 26)))
      saveLS('desktopLyricSize', n)
      if(n !== v) desktopLyricSize.value = n
      syncDesktopLyric(true)
    })
    watch(desktopLyricColor, v => { saveLS('desktopLyricColor', v || ''); syncDesktopLyric(true) })
    watch(desktopLyricOpacity, v => {
      const n = Math.min(1, Math.max(0.2, Number(v) || 1))
      saveLS('desktopLyricOpacity', n)
      if(n !== v) desktopLyricOpacity.value = n
      syncDesktopLyric(true)
    })
    watch(desktopLyricOn, v => {
      saveLS('desktopLyricOn', !!v)
      if(isElectron && window.desktopAPI && typeof window.desktopAPI.lyricsToggle === 'function'){
        try{ window.desktopAPI.lyricsToggle(!!v) }catch(e){}
      }
      lastDesktopLyricKey = ''
      if(v) setTimeout(()=>syncDesktopLyric(true), 60)
    })

    function acceptLegal(){
      showLegal.value=false
      saveLS('legalAccepted', true)
      showToast('请仅用于个人学习研究，尊重版权，支持正版')
    }

    // ---------- 版本更新：出口 IP 线路探测、新版本弹窗、用户确认更新 ----------
    function normVersion(v){ return String(v || '').replace(/^v/i, '').trim() }
    function cmpVersion(a, b){
      const pa = normVersion(a).split('.').map(x => parseInt(x, 10) || 0)
      const pb = normVersion(b).split('.').map(x => parseInt(x, 10) || 0)
      for(let i = 0; i < 3; i++){
        const x = pa[i] || 0, y = pb[i] || 0
        if(x !== y) return x > y ? 1 : -1
      }
      return 0
    }
    function fetchTimeout(url, ms, opts){
      const ctrl = new AbortController()
      const tm = setTimeout(() => { try { ctrl.abort() } catch(e){} }, ms)
      return fetch(url, Object.assign({ signal: ctrl.signal, cache: 'no-store' }, opts || {})).finally(() => clearTimeout(tm))
    }
    // 探测出口 IP 归属：国内 → 走 gh-proxy；国外 → 直连 GitHub；结果缓存 12 小时
    async function detectUpdateRegion(){
      const cached = loadLS('updateRegion', null)
      if(cached && cached.exp > Date.now() && (cached.region === 'cn' || cached.region === 'global')) return cached.region
      const parseJson = (t) => {
        try {
          const j = JSON.parse(t)
          const cc = String(j.country_code || j.country || j.countryCode || '').toUpperCase()
          if(cc) return cc === 'CN' ? 'cn' : 'global'
        } catch(e){}
        return ''
      }
      const probe = async (url, parse) => {
        try {
          const r = await fetchTimeout(url, 4500)
          if(!r.ok) return ''
          return parse(await r.text())
        } catch(e){ return '' }
      }
      let region = ''
      region = await probe('https://ipinfo.io/json', parseJson)
      if(!region) region = await probe('https://api.ip.sb/geoip', parseJson)
      if(!region) region = await probe('https://myip.ipip.net', t => /中国/.test(t) ? 'cn' : (/当前\s*IP|来自于/.test(t) ? 'global' : ''))
      if(!region) region = 'cn'
      saveLS('updateRegion', { region, exp: Date.now() + 12 * 3600 * 1000 })
      return region
    }
    function routeUpdateUrl(url, region){
      if(region === 'cn'){
        try{
          const u = new URL(url)
          if(u.protocol === 'https:' && (u.hostname === 'github.com' || u.hostname === 'raw.githubusercontent.com' || u.hostname === 'api.github.com')) return GH_PROXY_PREFIX + url
        }catch(e){}
      }
      return url
    }
    // 给清单请求加时间戳参数，绕过 GitHub Raw / 加速线路 CDN 的旧版本缓存（缓存时长可达数分钟）
    function withManifestBust(u){
      const sep = String(u).indexOf('?') >= 0 ? '&' : '?'
      return String(u) + sep + '_ts=' + Date.now()
    }
    async function fetchViaUpdateRoute(url, region){
      const first = routeUpdateUrl(url, region)
      const second = first === url ? (GH_PROXY_PREFIX + url) : url
      let lastErr = null
      for(const base of [first, second]){
        const u = withManifestBust(base)
        try {
          const r = await fetchTimeout(u, 12000)
          if(!r.ok) throw new Error('HTTP ' + r.status)
          return await r.text()
        } catch(e){ lastErr = e }
      }
      throw lastErr || new Error('网络异常')
    }
    // 同时请求多个线路（直连 + 各加速镜像），取版本号最高的更新清单：
    // 某个线路 CDN 即使缓存了旧版本，只要其他线路已刷新就能立即发现新版本
    async function fetchBestManifest(region){
      const bases = []
      if(region === 'cn'){
        UPDATE_MANIFEST_MIRRORS.forEach(p => bases.push(p + UPDATE_MANIFEST_URL))
      } else {
        bases.push(UPDATE_MANIFEST_URL)
        UPDATE_MANIFEST_MIRRORS.forEach(p => bases.push(p + UPDATE_MANIFEST_URL))
      }
      const platform = isEmbedded ? 'android' : 'windows'
      const jobs = bases.map(base => new Promise(resolve => {
        fetchTimeout(withManifestBust(base), 6000)
          .then(r => { if(!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
          .then(t => {
            const info = JSON.parse(t)
            const p = info[platform] || {}
            const ver = normVersion(p.version || info.latest)
            if(!ver) throw new Error('清单缺少版本号')
            resolve({ info, ver })
          }).catch(() => resolve(null))
      }))
      const results = []
      // 首个线路成功后最多再等 2 秒收集其他线路（避免慢/失效线路拖长检查时间）
      await new Promise(resolve => {
        let pending = jobs.length, done = false, graceTimer = null, firstOk = false
        const finish = () => { if(done) return; done = true; clearTimeout(graceTimer); resolve() }
        jobs.forEach(j => j.then(r => {
          results.push(r)
          pending--
          if(r && !firstOk){ firstOk = true; graceTimer = setTimeout(finish, 2000) }
          if(pending === 0) finish()
        }))
      })
      let best = null
      for(const r of results){
        if(!r) continue
        if(!best || cmpVersion(r.ver, best.ver) > 0) best = r
      }
      if(!best) throw new Error('获取更新清单失败：网络异常或线路不可用')
      return JSON.stringify(best.info)
    }
    async function checkUpdate(opts){
      opts = opts || {}
      if(updateChecking.value || updateDownloading.value) return
      if(showUpdate.value && updateInfo.value && updateInfo.value.forced) return
      updateChecking.value = true
      try {
        const region = await detectUpdateRegion()
        const raw = await fetchBestManifest(region)
        const info = JSON.parse(raw)
        const platform = isEmbedded ? 'android' : 'windows'
        const p = info[platform] || {}
        const remoteVer = normVersion(p.version || info.latest)
        if(!remoteVer || cmpVersion(remoteVer, APP_VERSION) <= 0){
          if(opts.verbose) showToast('当前已是最新版本 v' + APP_VERSION)
          return
        }
        if(!opts.force && updateDismissedVersion === remoteVer) return
        const minVer = normVersion(info.minVersion || p.minVersion || '')
        const forced = !!minVer && cmpVersion(APP_VERSION, minVer) < 0
        updateInfo.value = {
          version: remoteVer, notes: info.notes || p.notes || '',
          url: p.url || '', sha256: p.sha256 || '',
          platform, region, forced, current: APP_VERSION
        }
        updateError.value = ''
        showUpdate.value = true
      } catch(e) {
        if(opts.verbose) showToast('检查更新失败：' + ((e && e.message) || '网络异常'))
      } finally { updateChecking.value = false }
    }
    function dismissUpdate(){
      const u = updateInfo.value
      if(u && u.forced){ showToast('当前版本需要更新后才能继续使用'); return }
      updateDismissedVersion = u ? u.version : ''
      showUpdate.value = false
    }
    async function doUpdate(){
      const u = updateInfo.value
      if(!u) return
      if(!u.url){ updateError.value = '更新信息缺少下载地址'; showToast(updateError.value); return }
      const dlUrl = routeUpdateUrl(u.url, u.region)
      updateError.value = ''
      // 安卓端：通过系统浏览器下载 APK（国内自动使用 gh-proxy 加速链接）
      if(isEmbedded){
        const p = nativeDownloadPlugin()
        try {
          if(p && typeof p.openUrl === 'function') await p.openUrl({ url: dlUrl })
          else window.open(dlUrl, '_blank')
          showToast('已打开下载链接，下载完成后安装即可')
        } catch(e) {
          updateError.value = '打开下载链接失败：' + ((e && e.message) || e)
          showToast(updateError.value)
        }
        return
      }
      // 桌面端：由主进程下载更新包并校验 sha256 后启动安装程序
      if(isElectron && window.desktopAPI && typeof window.desktopAPI.installUpdate === 'function'){
        if(updateDownloading.value) return
        updateDownloading.value = true; updateProgress.value = 0
        try {
          if(window.desktopAPI.onUpdateProgress){
            updateProgressUnsub = window.desktopAPI.onUpdateProgress((p) => { updateProgress.value = Number(p) || 0 })
          }
          const res = await window.desktopAPI.installUpdate({
            url: dlUrl, filename: 'XingheMusic-' + u.version + '-win-x64.exe', sha256: u.sha256 || ''
          })
          if(res && res.ok){
            updateProgress.value = 100
            showToast(u.forced ? '更新包已就绪，正在启动安装程序…' : '更新包已下载，正在启动安装程序…')
          } else {
            updateError.value = (res && res.error) || '下载更新失败'
            showToast(updateError.value)
          }
        } catch(e) {
          updateError.value = '更新失败：' + ((e && e.message) || e)
          showToast(updateError.value)
        } finally {
          if(typeof updateProgressUnsub === 'function'){ try { updateProgressUnsub() } catch(e){} }
          updateProgressUnsub = null
          if(window.desktopAPI && window.desktopAPI.offUpdateProgress){ try { window.desktopAPI.offUpdateProgress() } catch(e){} }
          updateDownloading.value = false
        }
        return
      }
      // 浏览器预览：直接打开下载地址
      window.open(dlUrl, '_blank')
    }

    onMounted(()=>{
      // 首次启动展示版权与使用声明（需用户确认）
      if(!loadLS('legalAccepted', false)) showLegal.value=true
      const saved=loadLS('server','')
      if(saved)serverUrl.value=saved
      applyTheme();checkServer()
      normalizeDownloadsOnStart()
      refreshDownloadDir();syncSources();refreshCacheStats();ensureLocalLibrary()
      // 恢复上次「正在播放」状态（列表、当前歌曲、播放位置、播放模式），默认暂停不自动出声
      if(restorePlayState()) showToast('已恢复上次播放，点击播放继续')
      if(tab.value==='hall') loadPlaylists()
      setInterval(checkServer,30000)
      // 桌面歌词逐字进度：播放中每 500ms 同步一次播放时间（歌词窗本地插值刷新逐字高亮）
      // 桌面歌词：只要开关开着就每 500ms 同步（暂停时也保持校准，payload 未变化时 syncDesktopLyric 内部自动跳过，不发 IPC）
      setInterval(() => { if(desktopLyricOn.value) syncDesktopLyric(false) }, 500)
      // 启动后延迟检查更新（不阻塞界面），之后每 6 小时检查一次
      setTimeout(() => { checkUpdate() }, 2500)
      setInterval(() => { checkUpdate() }, 6 * 3600 * 1000)
      // 桌面歌词：同步歌词窗口指令（上一曲/播放暂停/下一曲）与开关状态
      if(isElectron && window.desktopAPI){
        try{
          if(typeof window.desktopAPI.onLyricsCommand === 'function'){
            window.desktopAPI.onLyricsCommand((action)=>{
              if(action === 'prev') prev()
              else if(action === 'next') next()
              else if(action === 'toggle') togglePlay()
            })
          }
          if(typeof window.desktopAPI.onLyricsState === 'function'){
            window.desktopAPI.onLyricsState((on)=>{ if(!on) desktopLyricOn.value = false })
          }
        }catch(e){}
        if(desktopLyricOn.value && typeof window.desktopAPI.lyricsToggle === 'function'){
          try{ window.desktopAPI.lyricsToggle(true) }catch(e){}
          setTimeout(()=>syncDesktopLyric(true), 300)
        }
      }
      // 蓝牙/车机媒体按键（上一曲/下一曲/播放/暂停）回调
      if(isNativeCap){
        const mp = nativeMediaPlugin()
        if(mp && typeof mp.addListener === 'function'){
          try{
            mp.addListener('mediaAction', (ev)=>{
              const a = ev && ev.action
              if(a === 'play'){ if(!wantPlaying) togglePlay() }
              else if(a === 'pause'){ if(wantPlaying) togglePlay() }
              else if(a === 'next') next()
              else if(a === 'prev') prev()
            })
          }catch(e){}
        }
      }
    })

    return {
      appVersion: APP_VERSION, tab, go, searchView, keyword, lastKeyword, searched, searching, searchResults, searchPlaylists,
      searchPlatform, searchPlatforms, searchCategory, searchCategories, switchSearchCategory, displaySearchSongs, displaySearchPlaylists,
      shareUrl, importMsg, importErr, importing, showImportModal, toast, platformLabel,
      hallSort, hallCat, hallPlatform, hallPlatforms, switchHallPlatform, hallPlaylists, showCats, hallLoading, categories, pickCat,
      ranks, curRank, rankSongs, rankPlatform, rankPlatforms, switchRankPlatform, rankGroups, favView, favorites, savedPlaylists,
      cacheEnabled, cacheMaxMB, cacheStats, cacheUsedText, applyCacheConfig, clearAudioCache, refreshCacheStats,
      hisView, historySongs, historyPlaylists, clearHistory, removeHistoryPl, fmtDate,
      downloads, dlFilter, filteredDownloads, dlCounts, dlQueueRunning, dlQueuePaused, dlCurrentName, downloadDir, androidDlName, refreshDownloadDir, chooseDownloadDir, resetDownloadDir, openDownloadDir, retryDownload, downloadAll, pauseDownloadQueue, resumeDownloadQueue, removeDownload, clearDownloads,
      localSongs, displayLocalSongs, localScanning, localScanMsg, localKeyword, localDirName, localDirInput, localFileInput, localPickerSupported,
      pickLocalDir, pickLocalFiles, rescanLocal, onLocalFilesChosen, clearLocalLibrary, playAllLocal, localRememberSupported,
      showRecognize, recogState, recogSec, recogLevel, recogMsg, recogResult, recogFileInput,
      openRecognize, closeRecognize, startRecognizeMic, onRecognizeFile, playRecognizedResult, searchRecognizedResult,
      settingGroups, curSetting, builtinSources, onBuiltinSourceChange, themes, theme, curThemeLabel, showAnim, minToTray, quality, dlQuality, desktopLyricOn, desktopLyricSize, desktopLyricColor, lyricColorPresets, desktopLyricOpacity,
      playMode, playCfg, qualityCfg, qualityLabel, customSources, sourceUrl, sourceMsg, sourceErr, srcImporting, carLyric,
      showLegal, acceptLegal, complianceMode, showUpdate, updateInfo, updateChecking, updateDownloading, updateProgress, updateError, checkUpdate, dismissUpdate, doUpdate, importSourceUrl, onSourceFile, toggleSource, removeSource,
      bgImage, bgUrl, bgStyle, pickBgFile, onBgFile, applyBgUrl, clearBg, bgFileInput, sourceFileInput, pickSourceFile,
      serverUrl, serverOk, isElectron, isEmbedded, isNativeCap, isTouch, androidDlName,
      current, queue, playing, curTime, duration, progress, volume, muted, seekVal, showFull, resolvedQuality, buffering, bufferingText,
      modeIconName, modeLabel, detailPlaylist,
      lyrics, lyricLoading, lyricIndex, lrcBox, setLrcEl, seekLyric,
      apiBase, proxyImg, checkServer, saveSettings, saveAllCfg, setTheme, notifyDesktop,
      doSearch, onKeywordInput, importShare, importShareModal, saveDetailPlaylist, loadSaved, delSaved, loadPlaylists, openPlaylist, loadRanks, openRank,
      isFav, toggleFav, downloadSong, playSong, playTemp, togglePlay, next, prev, cycleMode, onSeek, onSeekClick, applyVolume,
      fmtTime, fmtCount
    }
  }
})
app.component('Icon', Icon)
app.mount('#app')
