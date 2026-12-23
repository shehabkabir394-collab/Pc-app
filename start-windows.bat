@echo off
setlocal
title MovieStream BD Server
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed. Please install Node.js 22+ from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] Failed to install dependencies.
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo Building MovieStream BD for production...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
)

echo.
echo Starting MovieStream BD on http://localhost:3000
echo Keep this window open while using the app. Press Ctrl+C to stop.
echo.
start "" "http://localhost:3000"

set "NODE_ENV=production"
node server.ts
if errorlevel 1 (
  echo Falling back to tsx runner...
  npx tsx server.ts
)
pause
