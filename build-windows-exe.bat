@echo off
setlocal
title Build MovieStream BD Windows EXE
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed. Please install Node.js 22+ from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/5] Installing web dependencies...
  call npm install --legacy-peer-deps
  if errorlevel 1 (
    echo [ERROR] Failed to install web dependencies.
    pause
    exit /b 1
  )
)

echo [2/5] Building frontend (dist/)...
call npm run build
if errorlevel 1 (
  echo [ERROR] Frontend build failed.
  pause
  exit /b 1
)

echo [3/5] Preparing desktop app-data bundle...
if exist "desktop\app-data" rmdir /s /q "desktop\app-data"
mkdir "desktop\app-data"
mkdir "desktop\app-data\data"
xcopy /e /i /y "dist" "desktop\app-data\dist" >nul
copy /y "data\mlbd-archive.json.gz" "desktop\app-data\data\mlbd-archive.json.gz" >nul
copy /y "public\images\pwa-512x512.png" "desktop\icon.png" >nul

echo [4/5] Bundling server.ts into desktop\app-data\server.cjs...
call npx esbuild server.ts --bundle --platform=node --target=node20 --format=cjs --external:vite --outfile=desktop/app-data/server.cjs
if errorlevel 1 (
  echo [ERROR] Server bundle failed.
  pause
  exit /b 1
)

echo [5/5] Installing Electron & packaging Windows EXE...
pushd desktop
if not exist "node_modules" (
  call npm install --legacy-peer-deps
  if errorlevel 1 (
    popd
    echo [ERROR] Failed to install Electron build dependencies.
    pause
    exit /b 1
  )
)
call npm run dist:win
set BUILD_ERR=%errorlevel%
popd

if not "%BUILD_ERR%"=="0" (
  echo [ERROR] Windows EXE packaging failed.
  pause
  exit /b %BUILD_ERR%
)

echo.
echo [DONE] Your Windows PC/Laptop EXE files are ready in:
echo   desktop\release\MovieStreamBD-Setup.exe
echo   desktop\release\MovieStreamBD-Portable.exe
echo.
if exist "desktop\release" explorer "desktop\release"
pause
