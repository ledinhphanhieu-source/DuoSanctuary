@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================================
echo   Duo Sanctuary - E2EE Private Couple Messenger Launcher
echo ========================================================

if not exist "node_modules" (
  echo [1/3] Dang cai dat dependencies lan dau...
  call npm install || exit /b 1
)

if not exist "dist\index.html" (
  echo [2/3] Dang build giao dien production...
  call npm run build || exit /b 1
)

echo [3/3] Dang khoi dong may chu HTTP + HTTPS LAN...
call npm start
endlocal
