@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
set "ANDROID_SDK_ROOT=%LOCALAPPDATA%\Android\Sdk"

echo ========================================================
echo   Duo Sanctuary - Build Signed Android Release APK
echo ========================================================

echo [1/4] Building web assets...
call npm run build || exit /b 1

echo [2/4] Syncing Capacitor Android project...
call npx cap sync android || exit /b 1

if not exist "android\app\duo-release.keystore" (
  echo [3/4] Generating release signing keystore...
  keytool -genkeypair -v -keystore "android\app\duo-release.keystore" -storepass duosanctuary2026 -keypass duosanctuary2026 -alias duosanctuary -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Duo Sanctuary, OU=Private E2EE, O=DuoSanctuary, L=VN, ST=VN, C=VN" || exit /b 1
) else (
  echo [3/4] Reusing existing release keystore...
)

rem Map workspace to a temporary ASCII drive letter so Java/Gradle/aapt2 handle Unicode folder names cleanly
set "BUILD_DRIVE="
for %%D in (X Y Z W V) do (
  if not exist "%%D:\" (
    set "BUILD_DRIVE=%%D:"
    goto :drive_found
  )
)
:drive_found
if not defined BUILD_DRIVE (
  echo [ERROR] No free drive letter available for ASCII build mapping.
  exit /b 1
)

subst %BUILD_DRIVE% "%cd%" || exit /b 1

echo [4/4] Compiling signed Release APK with Gradle via %BUILD_DRIVE%\android ...
pushd %BUILD_DRIVE%\android
call gradlew.bat assembleRelease --no-daemon
set "GRADLE_EXIT=%ERRORLEVEL%"
popd

subst %BUILD_DRIVE% /D >nul 2>&1

if not "%GRADLE_EXIT%"=="0" (
  echo [ERROR] Gradle build failed with code %GRADLE_EXIT%.
  exit /b %GRADLE_EXIT%
)

copy /Y "android\app\build\outputs\apk\release\app-release.apk" "DuoSanctuary.apk" >nul || exit /b 1

echo.
echo [SUCCESS] Created: %cd%\DuoSanctuary.apk
endlocal
