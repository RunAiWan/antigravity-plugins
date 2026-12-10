@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js ^(建议 v18+^) 后重试。
  pause
  exit /b 1
)
node "%~dp0install.mjs" %*
echo.
pause
