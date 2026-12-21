# -*- coding: utf-8 -*-
"""构建前补丁：为 Capacitor 生成的安卓工程配置 arm64 ABI 拆分 + 明文网络。
在 android/ 目录下运行：python ../scripts/patch_android.py
"""
import os

# 1. build.gradle 注入 splits（仅 arm64-v8a + universal 兜底）
p = os.path.join('app', 'build.gradle')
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
        open(p, 'w', encoding='utf-8').write(s)
        print('已注入 arm64-v8a splits')
    else:
        print('警告: 未找到 android { 块')
else:
    print('splits 已存在，跳过')

# 2. AndroidManifest 允许明文 HTTP（连接局域网/公网代理所需）
m = os.path.join('app', 'src', 'main', 'AndroidManifest.xml')
x = open(m, encoding='utf-8').read()
if 'usesCleartextTraffic' not in x:
    x = x.replace('<application ', '<application android:usesCleartextTraffic="true" ', 1)
    open(m, 'w', encoding='utf-8').write(x)
    print('已启用明文网络')
else:
    print('明文网络已配置，跳过')
