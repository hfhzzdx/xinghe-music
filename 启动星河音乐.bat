@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   星河音乐 · 本地服务启动器
echo ============================================
echo.
echo 正在启动代理服务...
echo 启动后请在浏览器打开: http://127.0.0.1:8765
echo 关闭此窗口即停止服务。
echo.
node server/index.js 8765
pause
