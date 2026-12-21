/* 星河音乐 · 前端逻辑（Vue 3）· 落雪风格 */
const { createApp, ref, computed, onMounted, watch } = Vue

// ---------- 歌曲表格组件 ----------
const SongTable = {
  props: { songs: Array, current: Object, favorites: Array },
  emits: ['play', 'fav', 'download'],
  template: `
    <div class="song-table">
      <div class="st-head"><span>#</span><span>歌曲名</span><span>艺术家</span><span>专辑名</span><span>时长</span><span>操作</span></div>
      <div class="st-row" v-for="(s,i) in songs" :key="(s.id||'')+'_'+s.name+'_'+i"
           :class="{playing: current && current.name===s.name && current.id===s.id}"
           @click="$emit('play', s, songs)">
        <span class="st-idx">{{ current && current.name===s.name && current.id===s.id ? '♪' : i+1 }}</span>
        <span class="st-name">
          <span class="st-name-txt">{{ s.name }}</span>
          <span class="q-tag" v-if="s.platform==='kw' || s.id===''">SQ</span>
        </span>
        <span class="st-artist">{{ s.artists || '未知' }}</span>
        <span class="st-album">{{ s.album || '-' }}</span>
        <span class="st-dur">{{ fmt(s.duration) }}</span>
        <span class="st-ops">
          <button :class="{on: isFav(s)}" @click.stop="$emit('fav', s)" :title="isFav(s)?'取消收藏':'收藏'">{{ isFav(s)?'♥':'♡' }}</button>
          <button @click.stop="$emit('download', s)" title="下载">⇩</button>
        </span>
      </div>
      <div class="empty" v-if="!songs || !songs.length">列表为空</div>
    </div>
  `,
  setup(props) {
    function fmt(s) { s = Math.floor(s || 0); return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0') }
    function isFav(s) { return (props.favorites || []).some(x => x.name === s.name && x.id === s.id) }
    return { fmt, isFav }
  }
}

createApp({
  components: { SongTable },
  setup() {
    // ---------- 导航 ----------
    const tab = ref('search')
    const sources = [
      { key: 'wy', label: '小蜗音乐' }, { key: 'kw', label: '小枸音乐' },
      { key: 'wy2', label: '小秋音乐' }, { key: 'kw2', label: '小若音乐' }, { key: 'wy3', label: '小蜜音乐' }
    ]
    const curSource = ref('wy')
    const searchView = ref('song')
    const keyword = ref(''); const lastKeyword = ref('')
    const searched = ref(false); const searching = ref(false)
    const searchResults = ref([])
    const shareUrl = ref(''); const importMsg = ref(''); const importErr = ref(false)
    const importing = ref(false)
    const toast = ref(''); let toastTimer

    // 音乐馆
    const hallSort = ref('hot'); const hallCat = ref('全部')
    const hallPlaylists = ref([]); const showCats = ref(false)
    const categories = ref({})
    // 排行榜
    const ranks = ref([]); const curRank = ref(null); const rankSongs = ref([])
    // 收藏
    const favView = ref('fav')
    const favorites = ref(loadLS('favorites', []))
    const savedPlaylists = ref(loadLS('playlists', []))
    // 下载
    const downloads = ref(loadLS('downloads', [])); const dlFilter = ref('all')
    // 设置
    const settingGroups = [
      { title: '基本', key: 'g1', items: [{key:'basic',label:'基本设置'},{key:'source',label:'自定义源'}] },
      { title: '播放', key: 'g2', items: [{key:'play',label:'播放设置'},{key:'quality',label:'音质设置'}] },
      { title: '网络', key: 'g3', items: [{key:'network',label:'网络设置'}] },
      { title: '关于', key: 'g4', items: [{key:'about',label:'关于 星河音乐'}] }
    ]
    const curSetting = ref('basic')
    const curSettingLabel = computed(() => { for (const g of settingGroups) { const it=g.items.find(x=>x.key===curSetting.value); if(it) return it.label } return '' })
    const builtinSources = [
      { name: '溯音酷我 · 聚合音源', desc: '全平台搜歌兜底，FLAC/320K/128K 多码率', status: '初始化成功' },
      { name: '酷我官方 · 直链源', desc: '搜索→rid→convert 官方链路', status: '可用' },
      { name: '溯音163 · 网易源', desc: '网易云免费歌曲直链', status: '可用' }
    ]
    const themes = [
      { key: 'green', label: '绿意盎然', color: '#3ec98a' },
      { key: 'blue', label: '海阔天空', color: '#4a90e2' },
      { key: 'purple', label: '紫气东来', color: '#9b7ede' },
      { key: 'dark', label: '深邃夜空', color: '#2c3230' }
    ]
    const theme = ref(loadLS('theme', 'green'))
    const showAnim = ref(true); const minToTray = ref(false)
    const quality = ref(loadLS('quality', 'flac'))
    const _themeColors = { blue: '#4a90e2', purple: '#9b7ede' }

    // 代理
    const serverUrl = ref(''); const serverOk = ref(false); const showSettings = ref(false)

    // 播放
    const audio = new Audio()
    const current = ref(null); const queue = ref([])
    const playing = ref(false); const curTime = ref(0); const duration = ref(0)
    const progress = computed(() => duration.value ? (curTime.value/duration.value*100) : 0)
    const volume = ref(0.8); const muted = ref(false); const seekVal = ref(0)
    const showFull = ref(false); const resolvedQuality = ref('')
    const modes = ['list','loop','single']; const modeIdx = ref(0)
    const modeIcon = computed(() => ['🔁','🔂','1️⃣'][modeIdx.value])
    const modeLabel = computed(() => ['列表循环','单曲循环','单曲播放'][modeIdx.value])
    const detailPlaylist = ref(null)

    function loadLS(k,def){try{const v=localStorage.getItem('xinghe_'+k);return v?JSON.parse(v):def}catch(e){return def}}
    function saveLS(k,v){try{localStorage.setItem('xinghe_'+k,JSON.stringify(v))}catch(e){}}
    function showToast(t){toast.value=t;clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.value='',2200)}
    function applyTheme(){
      document.documentElement.style.setProperty('--green', theme.value==='blue'?'#4a90e2':theme.value==='purple'?'#9b7ede':'#3ec98a')
      document.documentElement.style.setProperty('--green-d', theme.value==='blue'?'#3a7bc8':theme.value==='purple'?'#8569c9':'#2fb37a')
      document.documentElement.style.setProperty('--green-l', theme.value==='blue'?'#eaf2fd':theme.value==='purple'?'#f2edfd':'#eafaf2')
      document.documentElement.style.setProperty('--green-l2', theme.value==='blue'?'#f5f9fe':theme.value==='purple'?'#faf7fe':'#f4fdf8')
    }
    function setTheme(t){theme.value=t;saveLS('theme',t);applyTheme();showToast('主题已切换')}
    function saveCfg(){saveLS('quality',quality.value)}
    function notifyDesktop(){
      try{ if(window.desktopAPI && window.desktopAPI.isElectron) window.desktopAPI.setPref({minToTray:minToTray.value}) }catch(e){}
    }

    // ---------- API ----------
    function apiBase(){ return serverUrl.value ? serverUrl.value.replace(/\/$/,'') : '' }
    async function api(path, params){
      const u = new URL(apiBase()+path, location.href)
      Object.entries(params||{}).forEach(([k,v])=>{if(v!==undefined&&v!==null)u.searchParams.set(k,v)})
      const r = await fetch(u.toString(), { signal: AbortSignal.timeout(40000) })
      return await r.json()
    }
    function proxyImg(url){
      if(!url) return ''
      if(url.startsWith('http://')) url=url.replace(/^http:/,'https:')
      return apiBase()+'/api/img?url='+encodeURIComponent(url)
    }
    async function checkServer(){
      try{const r=await fetch(apiBase()+'/api/health',{signal:AbortSignal.timeout(5000)});const d=await r.json();serverOk.value=d.code===0}
      catch(e){serverOk.value=false}
    }
    function saveSettings(){saveLS('server',serverUrl.value);showSettings.value=false;checkServer();showToast('设置已保存')}

    function go(t){
      tab.value=t
      if(t==='hall' && !hallPlaylists.value.length) loadPlaylists()
      if(t==='rank' && !ranks.value.length) loadRanks()
    }
    function switchSource(k){curSource.value=k;if(keyword.value.trim())doSearch()}

    // ---------- 搜索 ----------
    async function doSearch(){
      const kw=keyword.value.trim(); if(!kw) return
      if(/https?:\/\//i.test(kw)){shareUrl.value=kw;return importShare()}
      lastKeyword.value=kw; searched.value=true; searching.value=true; searchResults.value=[]
      try{
        const src = ['kw','kw2'].includes(curSource.value) ? 'kw' : 'wy'
        const d=await api('/api/search',{q:kw,limit:30,source:src})
        if(d.code===0){searchResults.value=d.data.songs;serverOk.value=true}
        else showToast(d.message||'搜索失败')
      }catch(e){showToast('连接服务失败');serverOk.value=false}
      finally{searching.value=false}
    }

    // ---------- 歌单导入 ----------
    async function importShare(){
      const raw=shareUrl.value.trim()
      if(!raw){importMsg.value='请先粘贴分享链接';importErr.value=true;return}
      importing.value=true;importMsg.value='正在解析歌单…'
      try{
        const d=await api('/api/playlist',{url:raw})
        if(d.code===0){
          detailPlaylist.value={...d.data}
          tab.value='search';searched.value=false
          importMsg.value='已导入 '+d.data.songs.length+' 首';importErr.value=false
          showToast('歌单导入成功')
        }else{importMsg.value=d.message||'导入失败';importErr.value=true}
      }catch(e){importMsg.value='连接服务失败';importErr.value=true;serverOk.value=false}
      finally{importing.value=false}
    }
    function saveDetailPlaylist(){
      const pl=detailPlaylist.value;if(!pl)return
      const item={id:pl.id,name:pl.name,platform:pl.platform,cover:pl.cover,description:pl.description,songs:pl.songs}
      const idx=savedPlaylists.value.findIndex(x=>x.id===item.id&&x.platform===item.platform)
      if(idx>=0)savedPlaylists.value[idx]=item;else savedPlaylists.value.unshift(item)
      saveLS('playlists',savedPlaylists.value);showToast('歌单已收藏到「我的歌单」')
    }
    function loadSaved(pl){detailPlaylist.value={...pl};showToast('已打开歌单')}
    function delSaved(id){savedPlaylists.value=savedPlaylists.value.filter(x=>String(x.id)!==String(id));saveLS('playlists',savedPlaylists.value);showToast('已删除')}

    // ---------- 音乐馆 ----------
    async function loadPlaylists(){
      try{
        const d=await api('/api/playlists',{cat:hallCat.value,order:hallSort.value,limit:30})
        if(d.code===0)hallPlaylists.value=d.data.list
      }catch(e){showToast('加载歌单失败')}
      try{const c=await api('/api/categories');if(c.code===0)categories.value=c.data}catch(e){}
    }
    function openPlaylist(pl){
      api('/api/playlist',{id:pl.id,platform:'wy'}).then(d=>{
        if(d.code===0)detailPlaylist.value=d.data
        else showToast('打开歌单失败')
      }).catch(()=>showToast('连接服务失败'))
    }

    // ---------- 排行榜 ----------
    async function loadRanks(){
      try{
        const d=await api('/api/toplist');if(d.code===0)ranks.value=d.data.list
        if(ranks.value.length) openRank(ranks.value[0])
      }catch(e){showToast('加载榜单失败')}
    }
    function openRank(r){
      curRank.value=r;rankSongs.value=[]
      api('/api/playlist',{id:r.id,platform:'wy'}).then(d=>{if(d.code===0)rankSongs.value=d.data.songs}).catch(()=>{})
    }

    // ---------- 收藏 ----------
    function isFav(s){return favorites.value.some(x=>x.name===s.name&&x.id===s.id)}
    function toggleFav(s){
      const idx=favorites.value.findIndex(x=>x.name===s.name&&x.id===s.id)
      if(idx>=0){favorites.value.splice(idx,1);showToast('已取消收藏')}
      else{favorites.value.unshift({id:s.id,name:s.name,artists:s.artists,album:s.album,pic:s.pic,duration:s.duration,platform:s.platform});showToast('已收藏')}
      saveLS('favorites',favorites.value)
    }

    // ---------- 下载 ----------
    const filteredDownloads = computed(()=>downloads.value.filter(d=>dlFilter.value==='all'||d.status===dlFilter.value))
    function downloadSong(s){
      const q=quality.value
      const href='/api/download?id='+encodeURIComponent(s.id||'')+'&name='+encodeURIComponent(s.name)+'&artists='+encodeURIComponent(s.artists||'')+'&platform='+encodeURIComponent(s.platform||'wy')+'&quality='+q
      const item={key:Date.now(),name:s.name,artists:s.artists||'',quality:q,status:'downloading',statusText:'准备中…',href}
      downloads.value.unshift(item);saveLS('downloads',downloads.value)
      showToast('开始下载：'+s.name)
      // 触发下载（浏览器/electron 会另存）
      const a=document.createElement('a');a.href=href;a.download=s.name;document.body.appendChild(a);a.click();a.remove()
      setTimeout(()=>{item.status='done';item.statusText='已完成';saveLS('downloads',downloads.value)},3000)
    }

    // ---------- 播放 ----------
    async function playSong(s,list){
      current.value=s;queue.value=list||[s];showFull.value=false
      await resolveAndPlay(s)
    }
    async function resolveAndPlay(s){
      resolvedQuality.value='正在解析音源…'
      try{
        const d=await api('/api/url',{
          id:s.id||'',name:s.name,artists:s.artists||'',album:s.album||'',
          platform:(s.platform==='kw'?'kw':'wy'),
          quality:quality.value
        })
        if(d.code===0&&d.data.url){
          audio.src=d.data.url;audio.volume=muted.value?0:volume.value
          await audio.play();playing.value=true
          resolvedQuality.value=(d.data.quality||'').toUpperCase()+' · '+d.data.source
          serverOk.value=true
        }else{resolvedQuality.value='解析失败';showToast(d.message||'无法解析播放链接')}
      }catch(e){resolvedQuality.value='解析失败';showToast('连接服务失败');serverOk.value=false}
    }
    function togglePlay(){
      if(!current.value)return
      if(playing.value){audio.pause();playing.value=false}
      else audio.play().then(()=>playing.value=true).catch(()=>{})
    }
    function next(){
      if(!queue.value.length)return
      const i=queue.value.findIndex(x=>x.name===current.value.name&&x.id===current.value.id)
      let n
      if(modeIdx.value===1)n=queue.value[i>=0?i:0]
      else n=queue.value[(i+1)%queue.value.length]
      if(n)playSong(n,queue.value)
    }
    function prev(){
      if(!queue.value.length)return
      const i=queue.value.findIndex(x=>x.name===current.value.name&&x.id===current.value.id)
      const n=queue.value[(i-1+queue.value.length)%queue.value.length]
      if(n)playSong(n,queue.value)
    }
    function cycleMode(){modeIdx.value=(modeIdx.value+1)%modes.length;showToast('播放模式：'+modeLabel.value)}
    function onSeek(){if(duration.value){audio.currentTime=seekVal.value;curTime.value=seekVal.value}}
    function onSeekClick(e){if(!duration.value)return;const r=e.currentTarget.getBoundingClientRect();const p=(e.clientX-r.left)/r.width;audio.currentTime=p*duration.value}
    function applyVolume(){audio.volume=muted.value?0:volume.value}

    audio.addEventListener('timeupdate',()=>{curTime.value=audio.currentTime;seekVal.value=Math.floor(audio.currentTime)})
    audio.addEventListener('loadedmetadata',()=>{duration.value=audio.duration||0})
    audio.addEventListener('ended',()=>{if(modeIdx.value===2){audio.currentTime=0;audio.play()}else next()})
    audio.addEventListener('error',()=>{if(current.value)showToast('音频加载失败')})

    function fmtTime(s){s=Math.floor(s||0);return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')}
    function fmtCount(n){n=Number(n)||0;return n>=10000?(n/10000).toFixed(1)+'万':String(n)}

    onMounted(()=>{
      const saved=loadLS('server','')
      if(saved)serverUrl.value=saved
      applyTheme();checkServer()
      setInterval(checkServer,30000)
    })

    return {
      tab, go, sources, curSource, searchView, keyword, lastKeyword, searched, searching, searchResults,
      shareUrl, importMsg, importErr, importing, toast,
      hallSort, hallCat, hallPlaylists, showCats, categories,
      ranks, curRank, rankSongs,
      favView, favorites, savedPlaylists,
      downloads, dlFilter, filteredDownloads,
      settingGroups, curSetting, curSettingLabel, builtinSources, themes, theme, showAnim, minToTray, quality,
      serverUrl, serverOk, showSettings,
      current, queue, playing, curTime, duration, progress, volume, muted, seekVal, showFull, resolvedQuality,
      modeIcon, modeLabel, detailPlaylist,
      apiBase, proxyImg, checkServer, saveSettings, saveCfg, setTheme, switchSource, notifyDesktop,
      doSearch, importShare, saveDetailPlaylist, loadSaved, delSaved, loadPlaylists, openPlaylist, loadRanks, openRank,
      isFav, toggleFav, downloadSong, playSong, togglePlay, next, prev, cycleMode, onSeek, onSeekClick, applyVolume,
      fmtTime, fmtCount
    }
  }
}).mount('#app')
