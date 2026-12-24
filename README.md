# MovieStream BD — Desktop Edition (Windows & Linux)

MovieStream BD is a desktop-first React + TypeScript + Express streaming app packaged with Electron for **Windows 10/11 (`.exe`)** and **Linux (`.AppImage` & `.deb`)**. It bundles the production frontend and Express API/proxy server (including the local catalog archive) so the packaged desktop app runs with no Node.js installation required.

## Key Features

- **Desktop App Shell**: Full-height left sidebar navigation (`Home`, `Explore Catalog`, `Movies`, `Web Series`, `Anime`, `Live Sports`, `Reels & Trailers`, `Watchlist & Saved`, `Offline Downloads`, `Settings`), wide search bar (`Ctrl+K`), keyboard back (`Alt+←`), and native fullscreen (`F11`).
- **Watch Player**: Custom 16:9 HTML5 + `hls.js` player with server/quality switcher, playback speed (`0.5x`–`2x`), subtitles, Picture-in-Picture, fullscreen, keyboard shortcuts (`Space`, `←`/`→`, `F`), automatic resume, and episode tabs.
- **Live Sports & Reels**: Multi-channel live HLS/MP4 sports stage with league filters and match reminders, plus vertical Reels & ShortTV view.
- **Library & Local Storage**: Favorites, Watch Later, watch history, JSON backup export/import, offline MP4 caching, and PIN app lock stored locally on your PC.
- **Bundled Backend (`server.ts`)**: Runs embedded on `127.0.0.1` inside Electron (`ELECTRON_RUN_AS_NODE=1`) with zero external dependencies or firewall prompts.

## Download Desktop Builds (GitHub Releases)

Automated workflows build only PC/laptop packages (no Android APK) and publish to the **`pc-latest`** GitHub Release:

- **Windows**: `MovieStreamBD-Setup.exe` (installer) & `MovieStreamBD-Portable.exe` (single portable file)
- **Linux**: `MovieStreamBD-Linux.deb` (Ubuntu / Debian / Mint / Pop!_OS) & `MovieStreamBD-Linux.AppImage` (universal Linux)

### Install on Linux

```bash
# Ubuntu / Debian / Linux Mint / Pop!_OS
sudo apt install ./MovieStreamBD-Linux.deb

# Any other Linux distro (AppImage)
chmod +x ./MovieStreamBD-Linux.AppImage
./MovieStreamBD-Linux.AppImage
```

## Build Locally from Source

Requires Node.js 22+:

- **Windows `.exe`**: Double-click `build-windows-exe.bat` (outputs to `desktop\release\`)
- **Linux `.AppImage` & `.deb`**: Run `./build-linux.sh` (outputs to `desktop/release/`)

## Run Directly Without Packaging

```bash
npm install
npm run dev     # Express + Vite dev server on http://localhost:3000
npm run lint    # TypeScript type-check & ESLint
npm run build   # Production frontend bundle
npm start       # Production server
```

Or use the one-click launchers:
- **Windows**: Double-click `start-windows.bat`
- **Linux**: Run `./start-linux.sh`

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` (`⌘K`) | Quick Search |
| `Alt+←` | Navigate Back |
| `F11` | Toggle Fullscreen |
| `F5` / `Ctrl+R` | Reload App |
| `Space` | Play / Pause (Watch player) |
| `←` / `→` | Seek backward / forward (Watch player) |
| `F` | Video fullscreen (Watch player) |
