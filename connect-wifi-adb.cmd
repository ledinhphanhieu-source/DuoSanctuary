@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "ADB_BIN=%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe\platform-tools\adb.exe"
if not exist "%ADB_BIN%" (
  set "ADB_BIN=adb"
)

if not "%~1"=="" if not "%~2"=="" (
  echo Dang ghep noi Wireless ADB toi %~1 ...
  "%ADB_BIN%" pair %~1 %~2 || exit /b 1
  if not "%~3"=="" (
    echo Dang ket noi Wireless ADB toi %~3 ...
    "%ADB_BIN%" connect %~3 || exit /b 1
  )
  "%ADB_BIN%" devices -l
  exit /b 0
)

echo ========================================================
echo   Duo Sanctuary - Ket noi Wireless ADB (Go loi qua Wi-Fi)
echo ========================================================
echo Tren dien thoai Android: Cai dat -^> Tuy chon nha phat trien
echo -^> Go loi khong day -^> Ghep noi thiet bi bang ma ghep noi
echo.
set /p PAIR_ADDR="Nhap IP:PORT ghep noi (vd 192.168.1.10:41235): "
set /p PAIR_CODE="Nhap ma ghep noi 6 so: "
"%ADB_BIN%" pair %PAIR_ADDR% %PAIR_CODE% || exit /b 1
echo.
set /p CONNECT_ADDR="Nhap IP:PORT ket noi (dong tren man hinh Go loi khong day): "
"%ADB_BIN%" connect %CONNECT_ADDR% || exit /b 1
"%ADB_BIN%" devices -l
endlocal
