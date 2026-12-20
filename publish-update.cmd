@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================================
echo   Duo Sanctuary - Publish New Release to GitHub OTA
echo ========================================================

call npm run typecheck || exit /b 1
call npm test || exit /b 1
call npx tsx scripts/publish-github-release.ts %* || exit /b 1

endlocal
