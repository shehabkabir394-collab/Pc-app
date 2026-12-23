# MovieStream BD (Web Edition)

MovieStream BD is a full-stack React + TypeScript + Express web application rewritten from the original Android (Kotlin + Jetpack Compose) project. It provides movie, web series, K-Drama, and anime discovery alongside a custom HLS/MP4 watch page, live sports streaming, vertical Reels & ShortTV, and local watchlist/offline download management.

## Key Features

- **Home Discovery**: Quick-nav category pills, auto-advancing hero spotlight carousel, streaming platform strip (Chorki, Bongo, Hoichoi, Zee5, Netflix, Prime Video, Disney+, Apple TV+, Max, Crunchyroll, Viu, Hulu), live sports preview cards, vertical Reels/ShortTV previews, 24h updates, bilingual explore categories, Top 10 ranked shelf, curated sections, coming soon shelf, latest grid, and title request CTA.
- **Full A–Z Catalog & Platform Views**: Debounced search, ranking charts, category filters, A–Z letter bar, advanced filter modal (type, language, genre, sort), pagination, and per-platform catalog switching.
- **Watch Page & Player**: Custom 16:9 HTML5 + `hls.js` player with auto-hiding controls, quality/server switcher, playback speed (`0.5x`–`2x`), subtitle track selector, Picture-in-Picture, fullscreen, double-click & keyboard seek shortcuts (`Space`, `←`/`→`, `F`), automatic resume & progress saving, multi-season episode tabs, audio/dubbing switcher, cast & crew, viewer reviews, and related recommendations.
- **Live Sports**: Integrated live HLS/MP4 stage with multi-channel switching, league filters, match scorecards, and local match reminders.
- **Reels & ShortTV**: Fullscreen vertical snap-scroll player with `All` / `Trailers` / `ShortTV` tabs, language selector, tap-to-pause, mute toggle, Up Next queue sheet, and keyboard navigation (`↑`/`↓`).
- **Saved Library & Offline Downloads**: Favorites and Watch Later folders, JSON backup export/import, and in-app offline MP4 caching in IndexedDB with pause/resume/delete controls.
- **Library & Settings**: Local storage summary stats, catalog language picker, Family Safe Mode (18+ filter), default stream quality (`High Quality` vs `Data Saver`), GitHub release update check, watch history with progress bars, sports reminders, recent searches, and movie request log.
- **Bundled Archive Backend (`server.ts`)**: Proxies `/api/*` requests to `moviestreambd.fun` with timeout/cooldown handling and automatically falls back to the bundled 10,916-title archive (`data/mlbd-archive.json.gz`) when upstream is unavailable.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 6, Tailwind CSS v4, `hls.js`, `lucide-react`
- **Backend**: Node.js 22, Express 5 (`server.ts`)
- **Persistence**: Browser `localStorage` (preferences, watchlist, history, reminders, search history, requests) & IndexedDB (cached offline video blobs)

## Development & Build

Works on **Windows**, **Linux**, and **macOS** (Node.js 22+ recommended):

```bash
npm install
npm run dev     # Starts Express + Vite dev server on http://0.0.0.0:3000
npm run lint    # Runs TypeScript type-check and ESLint
npm run build   # Builds production frontend bundle to dist/
npm start       # Runs production Express server on port 3000
```

### One-Click Launchers (PC / Laptop)

- **Windows 10/11**: Double-click `start-windows.bat` to install dependencies, build if needed, start the server, and open `http://localhost:3000`.
- **Linux / macOS**: Run `./start-linux.sh` to install dependencies, build if needed, start the server, and open your browser.
- **Install as a Desktop App (PWA)**: Open MovieStream BD in Chrome, Edge, or Brave on Windows, Linux, or macOS and click **Install** in the top bar (or in **Me → Desktop & Laptop App**) to pin it to your taskbar, desktop, or app launcher.

