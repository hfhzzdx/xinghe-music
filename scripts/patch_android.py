# -*- coding: utf-8 -*-
"""构建前补丁：为 Capacitor 生成的安卓工程注入
1) arm64-v8a splits
2) 明文网络 + 旧版 Android 存储权限
3) 原生插件：XingheDownloadPlugin（下载保存）、XingheMediaPlugin（媒体会话）、
   XingheLocalPlugin（本地音乐文件夹选择/递归扫描/回环流式播放）
4) Release 签名配置（keystore 由 CI 从 GitHub Secrets 还原）

在 android/ 目录下运行：python ../scripts/patch_android.py
"""
import glob
import os
import re
import shutil

ROOT = os.getcwd()          # android/
APP = os.path.join(ROOT, 'app')

# ---------------------------------------------------------------- 1. build.gradle
p = os.path.join(APP, 'build.gradle')
s = open(p, encoding='utf-8').read()

if 'splits {' not in s:
    inject = (
        '    splits {\n'
        '        abi {\n'
        '            enable true\n'
        '            reset()\n'
        '            include "arm64-v8a"\n'
        '            universalApk true\n'
        '        }\n'
        '    }\n'
    )
    idx = s.find('android {')
    if idx >= 0:
        at = idx + len('android {')
        s = s[:at] + '\n' + inject + s[at:]
        print('已注入 arm64-v8a splits')
    else:
        print('警告: 未找到 android { 块')
else:
    print('splits 已存在，跳过')

if 'XINGHE_KEYSTORE_PATH' not in s:
    signing_block = '''
// ---- 星河音乐: Release 签名配置（keystore 由 CI 从 Secrets 还原）----
android {
    signingConfigs {
        release {
            def ksPath = System.getenv("XINGHE_KEYSTORE_PATH") ?: "release.keystore"
            storeFile file(ksPath)
            storePassword System.getenv("XINGHE_KEYSTORE_PASSWORD") ?: ""
            keyAlias System.getenv("XINGHE_KEY_ALIAS") ?: "xinghe"
            keyPassword System.getenv("XINGHE_KEY_PASSWORD") ?: ""
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
            minifyEnabled false
        }
    }
}
'''
    s = s + '\n' + signing_block
    print('已注入 Release 签名配置')
else:
    print('签名配置已存在，跳过')


# ---- 星河音乐: 版本号与 package.json 保持一致（Capacitor 默认只有 1.0）----
import json as _json

_pkg_path = os.path.join(ROOT, '..', 'package.json')
if os.path.exists(_pkg_path):
    _pkg_ver = _json.load(open(_pkg_path, encoding='utf-8')).get('version', '2.4.0')
    _nums = [int(x) for x in re.findall(r'\d+', _pkg_ver)[:3]]
    while len(_nums) < 3:
        _nums.append(0)
    _vcode = _nums[0] * 10000 + _nums[1] * 100 + _nums[2]
    if 'versionName' in s:
        s = re.sub(r'versionName\s+"[^"]*"', 'versionName "%s"' % _pkg_ver, s)
        s = re.sub(r'versionCode\s+\d+', 'versionCode %d' % _vcode, s)
    else:
        s = s.replace('defaultConfig {', 'defaultConfig {\n            versionName "%s"\n            versionCode %d' % (_pkg_ver, _vcode), 1)
    print('版本号设置为 %s (versionCode %d)' % (_pkg_ver, _vcode))

open(p, 'w', encoding='utf-8').write(s)

# ---------------------------------------------------------------- 2. AndroidManifest
m = os.path.join(APP, 'src', 'main', 'AndroidManifest.xml')
x = open(m, encoding='utf-8').read()
changed = False
if 'usesCleartextTraffic' not in x:
    x = x.replace('<application ', '<application android:usesCleartextTraffic="true" ', 1)
    changed = True
    print('已启用明文网络')
else:
    print('明文网络已配置，跳过')

if 'WRITE_EXTERNAL_STORAGE' not in x:
    perm = '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />'
    if 'android.permission.INTERNET' in x:
        x = re.sub(r'(<uses-permission[^>]*android\.permission\.INTERNET[^>]*/>)',
                   r'\1\n    ' + perm, x, count=1)
    else:
        x = x.replace('<application ', perm + '\n    <application ', 1)
    changed = True
    print('已添加旧版存储权限(maxSdkVersion=28)')

# 后台播放保活所需权限：唤醒锁、前台服务（mediaPlayback）、通知
extra_perms = [
    'android.permission.WAKE_LOCK',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.RECORD_AUDIO',  # 听歌识曲麦克风采集
    'android.permission.MODIFY_AUDIO_SETTINGS',  # Capacitor WebView 请求音频采集时同时校验该权限
]
perm_lines = ''
for pn in extra_perms:
    if pn.split('.')[-1] not in x:
        perm_lines += '    <uses-permission android:name="%s" />\n' % pn
if perm_lines:
    if 'android.permission.INTERNET' in x:
        x = re.sub(r'(<uses-permission[^>]*android\.permission\.INTERNET[^>]*/>)',
                   lambda m: m.group(1) + '\n' + perm_lines.rstrip('\n'), x, count=1)
    else:
        x = x.replace('<application ', perm_lines + '    <application ', 1)
    changed = True
    print('已添加后台播放保活权限')

# 前台播放服务声明（XinghePlayService）
if 'XinghePlayService' not in x:
    svc = ('    <service android:name=".XinghePlayService" android:exported="false" '
           'android:foregroundServiceType="mediaPlayback" />\n')
    if '</application>' in x:
        x = x.replace('</application>', svc + '    </application>', 1)
        changed = True
        print('已声明前台播放服务 XinghePlayService')
    else:
        print('警告: 未找到 </application>，跳过服务声明')
if changed:
    open(m, 'w', encoding='utf-8').write(x)

# ---------------------------------------------------------------- 3. 原生插件（下载 + 媒体会话/车载歌词）
plugins_dir = os.path.join(ROOT, '..', 'android-plugins')
if not os.path.isdir(plugins_dir):
    plugins_dir = os.path.join(os.getcwd(), 'android-plugins')

main_activities = glob.glob(os.path.join(APP, 'src', 'main', 'java', '**', 'MainActivity.java'), recursive=True)
if not main_activities:
    print('警告: 未找到 MainActivity.java，跳过插件注入')
else:
    java_dir = os.path.dirname(main_activities[0])
    for cls in ('XingheDownloadPlugin', 'XingheMediaPlugin', 'XinghePlayService', 'XingheLocalPlugin'):
        p_src = os.path.join(plugins_dir, cls + '.java')
        if os.path.exists(p_src):
            shutil.copyfile(p_src, os.path.join(java_dir, cls + '.java'))
            print('已复制原生插件', cls, '->', java_dir)
        else:
            print('警告: 未找到 android-plugins/%s.java' % cls)

    ma = main_activities[0]
    src = open(ma, encoding='utf-8').read()
    missing = [c for c in ('XingheDownloadPlugin', 'XingheMediaPlugin', 'XingheLocalPlugin') if c not in src]
    if missing:
        reg = ''.join('        registerPlugin(%s.class);\n' % c for c in missing)
        if 'super.onCreate(savedInstanceState);' in src:
            src = src.replace('super.onCreate(savedInstanceState);', reg + '        super.onCreate(savedInstanceState);', 1)
        else:
            src = re.sub(
                r'public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{',
                'public class MainActivity extends BridgeActivity {\n'
                '    @Override\n'
                '    public void onCreate(Bundle savedInstanceState) {\n' + reg +
                '        super.onCreate(savedInstanceState);\n'
                '    }',
                src, count=1)
        if 'import android.os.Bundle;' not in src:
            src = src.replace('import com.getcapacitor.BridgeActivity;',
                              'import android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;')
        open(ma, 'w', encoding='utf-8').write(src)
        print('已在 MainActivity 注册插件:', ', '.join(missing))
    else:
        print('原生插件均已注册，跳过')

    # 关闭 WebView 的 HTTP 缓存：覆盖安装新 APK 后立即加载新版前端资源，避免仍显示旧版本界面
    src = open(ma, encoding='utf-8').read()
    if 'LOAD_NO_CACHE' not in src:
        no_cache = (
            '        try {\n'
            '            if (getBridge() != null && getBridge().getWebView() != null) {\n'
            '                getBridge().getWebView().getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);\n'
            '            }\n'
            '        } catch (Exception e) {}\n'
        )
        if 'super.onCreate(savedInstanceState);' in src:
            src = src.replace('super.onCreate(savedInstanceState);\n',
                              'super.onCreate(savedInstanceState);\n' + no_cache, 1)
            open(ma, 'w', encoding='utf-8').write(src)
            print('已关闭 WebView 缓存（升级后立即生效新版界面）')
        else:
            print('警告: 未找到 super.onCreate，跳过 WebView 缓存设置')

print('patch_android 完成')
