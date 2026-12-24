#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js is not installed. Please install Node.js 22+ (https://nodejs.org/)."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "[1/5] Installing web dependencies..."
  npm install --legacy-peer-deps
fi

echo "[2/5] Building frontend (dist/)..."
npm run build

echo "[3/5] Preparing desktop app-data bundle..."
rm -rf desktop/app-data
mkdir -p desktop/app-data/data
cp -r dist desktop/app-data/dist
cp data/mlbd-archive.json.gz desktop/app-data/data/mlbd-archive.json.gz
cp public/images/pwa-512x512.png desktop/icon.png

echo "[4/5] Bundling server.ts into desktop/app-data/server.cjs..."
npx esbuild server.ts --bundle --platform=node --target=node20 --format=cjs --external:vite --outfile=desktop/app-data/server.cjs

echo "[5/5] Installing Electron & packaging Linux AppImage + .deb..."
(
  cd desktop
  if [ ! -d "node_modules" ]; then
    npm install --legacy-peer-deps
  fi
  npm run dist:linux
)

echo ""
echo "[DONE] Linux packages created in desktop/release/:"
ls -lh desktop/release/MovieStreamBD-Linux.* 2>/dev/null || ls -lh desktop/release/
echo ""
echo "To install on Ubuntu/Debian/Mint/Pop!_OS:"
echo "  sudo apt install ./desktop/release/MovieStreamBD-Linux.deb"
echo ""
echo "To run AppImage on any Linux distro:"
echo "  chmod +x ./desktop/release/MovieStreamBD-Linux.AppImage"
echo "  ./desktop/release/MovieStreamBD-Linux.AppImage"
