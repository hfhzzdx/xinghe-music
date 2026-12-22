# 星河音乐 · Xinghe Music

参考落雪音乐（LX Music）架构与界面设计的跨平台音乐客户端。**v2.4.2**。Windows amd64 安装包与 Android arm64 已签名 APK 均已发布，**双端安装后直接使用，无需启动任何代理服务、无需填写任何代理地址**。

## 界面（落雪风格）

- 左侧图标导航栏：**音乐馆** / 搜索 / 排行榜 / 收藏 / **历史** / 下载 / 设置
- **无菜单栏**：已移除 Electron 默认 File/Edit/View/Window/Help 工具栏
- 顶部搜索框 + 聚合搜索（自动合并网易云 / 酷我结果并去重），右上角「歌曲/列表」切换
- 歌曲表格：序号 / 歌名（音质标签）/ 艺术家 / 专辑 / 时长 / 收藏下载
- 音乐馆：最热（按播放次数倒序）/ 最新（按发布时间倒序）+ 分类标签筛选 + 列表卡片 + 「打开列表」弹窗
- 排行榜：66 个官方榜单，点击看曲目
- 收藏：我的收藏列表 / 我喜欢的音乐 / 试听列表
- **历史**：最近播放（200 首）/ 最近打开的列表（50 个），可清空
- 下载管理：任务列表 + 下载目录设置 + 打开目录 + 失败重试
- 设置：基本 / 自定义源 / 播放 / 音质 / 网络 / 关于（完整分栏）
- 底部播放器 + 全屏播放页：封面模糊氛围背景、**滚动歌词同步高亮**、SVG 图标控制条、点击歌词跳转
- **自定义背景图**：本地图片（自动压缩，避免超出本地存储）或 URL，半透明遮罩，配合主题呈现不同氛围

## 功能

- 🔍 **搜索**：网易云 + 酷我**聚合搜索**（同时搜索并按名次交替合并去重）；支持「歌曲 / 列表」双视图（列表搜索 type=1000，点击直接打开列表）；自动过滤 KTV / 翻唱 / 伴奏 / 钢琴版 / DJ 版等翻录结果
- 📋 **列表导入**：支持**网易云 / QQ音乐 / 汽水音乐 / 喜马拉雅**分享链接（汽水音乐已支持解析）（含 `163cn.tv` 短链、QQ 新版 `i2.y.qq.com/n3/.../playlist.html?id=` 与 `y.qq.com/n/ryqq_v2/playlist/{id}` 链接；QQ 走 musicu.fcg `uniform_get_Dissinfo`，支持 1000+ 首列表分页补全）自动识别；网易完整曲目补全（实测「我喜欢的音乐」511 首、「日推」70 首），喜马拉雅专辑曲目的实测可解析
- 📀 **音乐馆 / 排行榜**：精选列表广场分类浏览（最热按播放次数倒序、最新按发布时间倒序）、66 个官方榜单
- ▶️ **播放**：flac/320k/128k 音质降级、多源兜底、真实直链解析、播放模式记忆；**断线/缓冲自动换源续播**——播放中网络中断、直链失效或缓冲卡住超过 8 秒时标记当前音源失败并**切换其他音源**，从原进度续播（不会从头重播）；换源 3 次仍失败或音源耗尽则自动切下一首
- 🎤 **歌词**：网易歌词（按歌曲 ID 直取，无 ID 时自动按歌名/歌手匹配），LRC 解析、时间同步、滚动高亮、点击歌词行跳转；**外语歌词可显示中文译文**（设置 → 播放设置 → 「外语歌词显示中文译文」，开启后原文 + 译文双行显示，关闭仅显示原文）
- ♥ **收藏 / 列表保存**：本地持久化（桌面端落盘到用户数据目录，升级/重启不丢失）
- ◷ **历史**：最近播放/最近打开的列表自动记录
- ⇩ **下载**：桌面端**直接保存到指定目录**（主进程 fetch 音频写文件，不弹浏览器另存对话框），支持过期直链自动刷新重试、批量下载、失败重试
- 🎚️ **自定义音源**：支持**在线 URL 导入**与**离线 JS 文件导入**（落雪协议），导入后自动参与播放链接解析，可启用/禁用/删除，重启后持久化
- 🎨 **主题 + 背景**：6 套配色（绿/蓝/紫/粉/橙/暗）+ 自定义背景图片
- ⚙️ **播放/音质设置**：自动播放、音量记忆、播放模式、播放音质、下载音质分开配置

## 开箱即用（重要）

**桌面端 exe 已内置代理服务**：Electron 主进程启动时自动拉起一个随机端口的本地代理，前端与 API 同源加载。用户双击 exe 即可，完全感知不到代理的存在——和落雪一样。



## 架构

```
Windows 桌面端：
┌─────────────────────────────────────────┐
│  Web 前端 (Vue 3)  web/                │
│  搜索/音乐馆/排行榜/收藏/下载/设置/播放   │
└──────────────┬──────────────────────────┘
               │ HTTP（同源）
┌──────────────▼──────────────────────────┐
│  内置代理服务 (Node 零依赖)  server/     │
│  列表/搜索/排行榜/列表广场/播放链接/歌词   │
└─────────────────────────────────────────┘

安卓端（无需代理 / 无需服务器）：
┌─────────────────────────────────────────┐
│  Web 前端 (Vue 3)  web/                │
│        │ 直接调用（同进程函数调用）        │
│  内嵌解析引擎  web/embedded-api.js       │
│  列表/搜索/排行榜/列表广场/播放链接/歌词   │
│        │ window.fetch（被 CapacitorHttp  │
│        │ 接管为原生 HTTP，绕过跨域）       │
└─────────────────────────────────────────┘
```

- **Windows 端**：Electron 壳自动拉起内置代理（随机端口），开箱即用。
- **安卓端**：Capacitor 打包的 APK，内嵌解析引擎直接运行在客户端内（协议与 server 完全一致），并由 CapacitorHttp 原生 HTTP 绕过跨域。**安装后直接搜索、播放列表内容，无需任何代理地址/服务器设置**（与落雪一致）。

## 安卓版（arm64 / universal）安装与使用

**下载已签名 APK**：

- 安卓端仓库 Releases：<https://github.com/hfhzzdx/xinghe-music-android/releases>
- （本仓库 Releases 只发布 **Windows 桌面端** 产物，不含安卓包）

下载 `XingheMusic-2.4.2-android-arm64.apk`（arm64，高通8/现代安卓手机通用）或 `XingheMusic-2.4.2-android-universal.apk` 通用包，传到手机安装即可（如提示请允许「安装未知来源应用」）。

**功能（与桌面端一致，开箱即用）**：

- 音乐馆 / 搜索 / 排行榜 / 打开列表 / 播放 / 滚动歌词 / 收藏 / 历史 / 自定义音源（在线 URL + 离线 JS 导入）
- **下载到本地并可选下载目录**：
  - 默认保存到 `内部存储/Download/星河音乐`（Android 10+ 通过 MediaStore 保存，无需存储权限）
  - 在「下载管理 → 下载目录」点「选择目录」，用系统文件夹选择器指定任意目录（SAF 持久授权），之后下载自动保存到该目录
  - 点「恢复默认」可切回 `Download/星河音乐`
  - 原生下载（`XingheDownloadPlugin`）直接写入文件，不经过浏览器下载对话框；直链过期会自动刷新重试
- 手机界面已做响应式适配：列表详情全屏弹层 + 紧凑头部 + 三列歌曲表（歌名/艺术家/操作）+ 精简底部播放器；歌曲行**单击即播放**

说明：

- APK 使用自签名 Release 密钥（keystore 保存在本机 `.signing/` 与 GitHub Secrets），每次构建签名一致，可直接覆盖升级；
- 应用已开启明文流量与混合内容允许（`usesCleartextTraffic` + `allowMixedContent`），http 音频直链可直接播放；
- 安卓端不显示「网络设置」（内嵌解析引擎，无代理概念）。
- **车载蓝牙歌词（安卓端）**：设置 → 播放设置 → 开启「连接汽车车机时在车机屏显示当前歌词」。原生 `XingheMediaPlugin` 通过 `MediaSession` 发布元数据，开启时把当前歌词写入 AVRCP TITLE 位（车机标题栏即显示歌词），关闭时显示歌名/歌手；同时支持车机/蓝牙按键控制播放、暂停、上一曲、下一曲。

## 快速开始（本机开发预览）

需要 Node 22+。

```bash
cd 星河音乐
node server/index.js 8765
```

浏览器打开 <http://127.0.0.1:8765>。验证：`curl http://127.0.0.1:8765/api/health`

## 导入分享列表

在「音乐馆 → 打开列表」里粘贴任意一种：

- `https://music.163.com/m/playlist?id=558741684&creatorId=393678666`
- `https://163cn.tv/bmMW5N2c`（短链自动跳转）
- `https://y.qq.com/n/ryqq_v2/playlist/7709482046`（QQ 音乐新版链接）
- `https://i2.y.qq.com/n3/other/pages/details/playlist.html?platform=11&id=778429904`（QQ 音乐 App 分享链接）
- `https://qishui.douyin.com/s/i46REpYK/`（汽水音乐分享链接，解析分享页 SSR 数据，支持曲目 + 视频条目）
- 完整分享文本「分享xxx: https://... (来自@网易云音乐)」

## 升级方法

升级不会丢失收藏、导入的列表、历史记录、主题/播放设置与自定义音源——这些数据保存在用户数据目录：

- `%APPDATA%\xinghe-music\store.json`（收藏、导入的列表、历史、设置等）
- `%APPDATA%\xinghe-music\pref.json`（下载目录、托盘偏好）
- 已下载的音频文件保留在你设置的下载目录中

**安装版（`XingheMusic-<版本>-win-x64.exe`）升级**

1. 完全退出正在运行的星河音乐（任务栏托盘图标右键 → 退出）。
2. 运行新版本安装包，安装到原目录（或任意目录，同一台电脑共用上述用户数据目录）。
3. 启动新版本即可，原有数据自动保留。

**免安装版（`XingheMusic-<版本>-win-x64-portable.zip`）升级**

1. 完全退出正在运行的星河音乐（任务栏托盘图标右键 → 退出，确保任务管理器中没有残留的 `星河音乐.exe`）。
2. 下载新版本 `XingheMusic-<版本>-win-x64-portable.zip`，解压到一个临时目录。
3. 把解压出的文件**覆盖**到旧版所在目录（或删除旧版目录后把新目录放到原位置；**不要**删除 `%APPDATA%\xinghe-music` 目录）。
4. 双击新目录中的 `星河音乐.exe` 启动；收藏、导入的列表、历史、设置会从用户数据目录自动恢复。

**备份 / 重置**

- 备份：退出应用后复制整个 `%APPDATA%\xinghe-music` 目录即可。
- 重置：退出应用后删除 `%APPDATA%\xinghe-music` 目录（会清空收藏、导入的列表、历史与设置）。

## 打包 Windows exe (amd64)

**本机**（已配好依赖）：

```bash
npm run build:win       # 产物在 dist/，含安装包
```

**云端**：项目已推送到 GitHub，Actions 里手动触发 `构建 Windows exe (x64)`，从 Artifacts 下载。

## GitHub 仓库 & Releases

- 主仓库（桌面端 + 全量代码）：<https://github.com/hfhzzdx/xinghe-music>
  - Releases（**仅 Windows 产物**）：<https://github.com/hfhzzdx/xinghe-music/releases>
    - `XingheMusic-<版本>-win-x64.exe` — 安装包（NSIS 安装向导，可选安装目录、创建桌面快捷方式）
    - `XingheMusic-<版本>-win-x64-portable.zip` — 免安装版（解压即用，双击 `星河音乐.exe`）
- 安卓端仓库：<https://github.com/hfhzzdx/xinghe-music-android> · Releases（安卓签名 APK）：<https://github.com/hfhzzdx/xinghe-music-android/releases>

## 项目结构

```
星河音乐/
├── server/index.js           # 零依赖代理服务（Windows 端 / Web 开发预览用）
├── web/                      # Vue3 前端（落雪风格）
│   ├── index.html / app.js / style.css
│   ├── embedded-api.js       # 内嵌解析引擎（安卓端直接运行，无需服务器）
│   └── vendor/vue.global.prod.js
├── desktop/main.js           # Electron 主进程（内嵌代理）
├── android-plugins/XingheDownloadPlugin.java  # 安卓原生下载插件（SAF 选目录 + 保存到本地）
├── android-plugins/XingheMediaPlugin.java     # 安卓原生媒体会话插件（蓝牙车机歌名/歌词 + 媒体按键）
├── scripts/patch_android.py  # 安卓构建补丁（arm64 splits + 明文网络 + 下载插件 + 签名配置）
├── capacitor.config.json     # 安卓配置（Capacitor 6 + CapacitorHttp）
├── .github/workflows/        # 云端构建（Windows / Android）
├── package.json
└── 启动星河音乐.bat          # 开发预览用（非 exe 方式）
```

## 接口一览

桌面端（Windows / 开发预览）通过 `http://127.0.0.1:<port>/api/*` 调用；安卓端由内嵌引擎 `XingheEmbedded.call('/api/...', params)` 提供**同名同协议**的方法，无需 HTTP 层。

| 接口 | 说明 |
|---|---|
| `GET /api/health` | 健康检查 |
| `GET /api/share?url=` | 解析分享链接 |
| `GET /api/playlist?url=` 或 `?id=&platform=` | 导入列表完整曲目 |
| `GET /api/search?q=&source=wy\|kw&limit=` | 搜索歌曲（网易/酷我，自动过滤 KTV/翻唱/试听等） |
| `GET /api/search?q=&type=playlist&limit=` | 搜索列表（网易云） |
| `GET /api/toplist` | 官方排行榜列表 |
| `GET /api/categories` | 列表分类标签 |
| `GET /api/playlists?cat=&order=&limit=&offset=` | 列表广场 |
| `GET /api/url?id=&name=&artists=&platform=&quality=&exclude=` | 播放直链（`exclude` 为已失败音源名，逗号分隔，用于换源） |
| `GET /api/lyric?id=&name=&artists=&platform=` | 歌词（LRC） |
| `GET /api/source/*` | 自定义音源管理（落雪协议） |
| `GET /api/download?...` | 下载音频流（仅桌面/浏览器） |
| `GET /api/img?url=` | 图片代理（仅桌面/浏览器；安卓直接加载原图） |

## 音源说明

只保留实测可用源（2026-12 验证）：溯音酷我（主力，flac/128k）、酷我官方（128k）、溯音163（网易免费歌）。已剔除失效源。迁移 musicdl 经验：健康探测、音质降级、多源兜底、双层缓存。

## 注意事项

- 第三方音源稳定性与音质无法保证，请尊重版权、支持正版。
- 本项目仅供技术学习交流。
