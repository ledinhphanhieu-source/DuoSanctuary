$ErrorActionPreference = "Continue"
$Root = "c:\Users\LOQ\Documents\Code app nhắn tin"
$Mgr = "C:\Program Files\Netease\MuMuPlayer\nx_main\MuMuManager.exe"
$NxMain = "C:\Program Files\Netease\MuMuPlayer\nx_main\MuMuNxMain.exe"
$Adb = "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe\platform-tools\adb.exe"
$Apk = Join-Path $Root "DuoSanctuary.apk"
$TmpApk = Join-Path $env:TEMP "DuoSanctuary.apk"
$VivoSerial = "10CEAQ0N150044U"

Write-Output "=== [1/4] Launching MuMuPlayer Android 15 VM 0 ==="
Start-Process -FilePath $NxMain -ArgumentList "-v","0"

$AdbPort = 16384
$Started = $false
for ($i = 0; $i -lt 45; $i++) {
  Start-Sleep -Seconds 2
  try {
    $info = & $Mgr info -v 0 2>$null | ConvertFrom-Json
    if ($info.adb_port) { $AdbPort = $info.adb_port }
    if ($i % 5 -eq 0) {
      Write-Output "  Poll $i : state=$($info.player_state) android=$($info.is_android_started) port=$AdbPort"
    }
    if ($info.is_android_started -eq $true) {
      $Started = $true
      Write-Output "  MuMu Android 15 booted! port=$AdbPort"
      break
    }
  } catch {}
}

if (-not $Started) {
  Write-Output "[ERROR] MuMuPlayer failed to boot within 90s."
  & $Mgr info -v 0
  exit 1
}

$MumuSerial = "127.0.0.1:$AdbPort"
Write-Output "=== [2/4] Connecting ADB to $MumuSerial ==="
& $Adb connect $MumuSerial
for ($i = 0; $i -lt 25; $i++) {
  $boot = & $Adb -s $MumuSerial shell getprop sys.boot_completed 2>$null
  if ($boot -and $boot.Trim() -eq "1") {
    Write-Output "  sys.boot_completed=1"
    break
  }
  Start-Sleep -Seconds 2
}

Write-Output "=== [3/4] Installing latest DuoSanctuary.apk onto MuMuPlayer ==="
Copy-Item -Force $Apk $TmpApk
& $Adb -s $MumuSerial install -r $TmpApk
$InstExit = $LASTEXITCODE
Remove-Item -Force $TmpApk -ErrorAction SilentlyContinue
if ($InstExit -ne 0) {
  Write-Output "[ERROR] MuMu install failed with exit code $InstExit"
  exit $InstExit
}

& $Adb devices -l

Write-Output "=== [4/4] Running 10-feature dual-Android E2E backtest ==="
Push-Location $Root
npx tsx scripts/backtest-dual-android.ts $VivoSerial $MumuSerial
$TestExit = $LASTEXITCODE
Pop-Location

Write-Output "=== Shutting down MuMuPlayer VM 0 cleanly ==="
& $Mgr control -v 0 shutdown | Out-Null

exit $TestExit
