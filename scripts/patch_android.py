# -*- coding: utf-8 -*-
"""构建前补丁：为 Capacitor 生成的安卓工程注入
1) arm64-v8a splits
2) 明文网络 + 旧版 Android 存储权限
3) 原生下载插件 XingheDownloadPlugin（目录选择 + 保存到本地）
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
if changed:
    open(m, 'w', encoding='utf-8').write(x)

# ---------------------------------------------------------------- 3. 原生下载插件
plugin_src = os.path.join(ROOT, '..', 'android-plugins', 'XingheDownloadPlugin.java')
if not os.path.exists(plugin_src):
    plugin_src = os.path.join(os.getcwd(), 'android-plugins', 'XingheDownloadPlugin.java')

main_activities = glob.glob(os.path.join(APP, 'src', 'main', 'java', '**', 'MainActivity.java'), recursive=True)
if not main_activities:
    print('警告: 未找到 MainActivity.java，跳过插件注入')
else:
    java_dir = os.path.dirname(main_activities[0])
    if os.path.exists(plugin_src):
        shutil.copyfile(plugin_src, os.path.join(java_dir, 'XingheDownloadPlugin.java'))
        print('已复制原生下载插件 ->', java_dir)
    else:
        print('警告: 未找到 android-plugins/XingheDownloadPlugin.java')

    ma = main_activities[0]
    src = open(ma, encoding='utf-8').read()
    if 'XingheDownloadPlugin' not in src:
        if 'super.onCreate(savedInstanceState);' in src:
            src = src.replace(
                'super.onCreate(savedInstanceState);',
                'registerPlugin(XingheDownloadPlugin.class);\n        super.onCreate(savedInstanceState);', 1)
            if 'import android.os.Bundle;' not in src:
                src = src.replace('import com.getcapacitor.BridgeActivity;',
                                  'import android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;')
        else:
            src = re.sub(
                r'public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{',
                'public class MainActivity extends BridgeActivity {\n'
                '    @Override\n'
                '    public void onCreate(Bundle savedInstanceState) {\n'
                '        registerPlugin(XingheDownloadPlugin.class);\n'
                '        super.onCreate(savedInstanceState);\n'
                '    }',
                src, count=1)
            if 'import android.os.Bundle;' not in src:
                src = src.replace('import com.getcapacitor.BridgeActivity;',
                                  'import android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;')
        open(ma, 'w', encoding='utf-8').write(src)
        print('已在 MainActivity 注册 XingheDownloadPlugin')
    else:
        print('原生下载插件已注册，跳过')

print('patch_android 完成')
