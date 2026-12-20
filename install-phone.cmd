@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

if not exist "DuoSanctuary.apk" (
  echo Chua co DuoSanctuary.apk - dang chay build-apk.cmd...
  call build-apk.cmd || exit /b 1
)

set "ADB_BIN=%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe\platform-tools\adb.exe"
if not exist "%ADB_BIN%" (
  set "ADB_BIN=adb"
)

echo Dang kiem tra dien thoai Android ket noi USB...
"%ADB_BIN%" devices
echo.

rem Copy to pure ASCII %TEMP% path so adb.exe never fails on Unicode Vietnamese folder names
set "TMP_APK=%TEMP%\DuoSanctuary.apk"
copy /Y "DuoSanctuary.apk" "%TMP_APK%" >nul || exit /b 1

echo Dang cai dat DuoSanctuary.apk len dien thoai...
"%ADB_BIN%" install -r "%TMP_APK%"
set "INSTALL_EXIT=%ERRORLEVEL%"
del /F /Q "%TMP_APK%" >nul 2>&1

if not "%INSTALL_EXIT%"=="0" (
  echo [ERROR] Cai dat that bai voi ma %INSTALL_EXIT%.
  exit /b %INSTALL_EXIT%
)

"%ADB_BIN%" shell pm grant com.duosanctuary.privateapp android.permission.CAMERA >nul 2>&1
"%ADB_BIN%" shell pm grant com.duosanctuary.privateapp android.permission.RECORD_AUDIO >nul 2>&1
"%ADB_BIN%" shell am start -W -n com.duosanctuary.privateapp/.MainActivity >nul 2>&1

echo [SUCCESS] Da cai dat va mo Duo Sanctuary tren dien thoai!
endlocal
