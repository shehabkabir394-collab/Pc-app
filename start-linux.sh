#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js is not installed. Please install Node.js 22+ (https://nodejs.org/)."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
fi

if [ ! -f "dist/index.html" ]; then
  echo "Building MovieStream BD for production..."
  npm run build
fi

PORT="${PORT:-3000}"
URL="http://localhost:${PORT}"
echo ""
echo "Starting MovieStream BD on ${URL}"
echo "Press Ctrl+C to stop."
echo ""

if command -v xdg-open >/dev/null 2>&1; then
  (sleep 2 && xdg-open "${URL}" >/dev/null 2>&1 || true) &
elif command -v open >/dev/null 2>&1; then
  (sleep 2 && open "${URL}" >/dev/null 2>&1 || true) &
fi

export NODE_ENV=production
node server.ts || npx tsx server.ts
