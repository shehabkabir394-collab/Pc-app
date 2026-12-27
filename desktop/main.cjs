const { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, shell, session } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

if (process.platform === 'linux' && typeof app.setDesktopName === 'function') {
  app.setDesktopName('moviestream-bd.desktop');
}

let mainWindow = null;
let splashWindow = null;
let serverProcess = null;
let appPort = 0;
let isQuitting = false;
let activeUpdateReq = null;
let activeUpdateFileStream = null;
let activeUpdatePath = '';
let rendererCrashRetries = 0;

const isLinux = process.platform === 'linux';

// Must be called BEFORE app.whenReady() so Chromium honors all rendering flags.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'Translate,MediaRouter');

if (isLinux) {
  // Keep X11/XWayland for reliable fullscreen/maximize across Linux desktops,
  // and enable GPU compositing + VA-API video decoding so HD video playback stays smooth.
  // Users on VMs or broken GPU drivers can opt out with MSBD_DISABLE_GPU=1.
  app.commandLine.appendSwitch('ozone-platform', 'x11');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  app.commandLine.appendSwitch('disable-dev-shm-usage');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  if (process.env.MSBD_SANDBOX !== '1') {
    app.commandLine.appendSwitch('no-sandbox');
  }
  if (process.env.MSBD_DISABLE_GPU === '1') {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-font-subpixel-positioning');
  } else {
    app.commandLine.appendSwitch('enable-gpu-rasterization');
    app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecodeLinuxGL,VaapiVideoDecoder');
    app.commandLine.appendSwitch('disable-font-subpixel-positioning');
  }
} else {
  // Keep hardware GPU rasterization on Windows without forced zero-copy (which causes frame stutter on many drivers)
  app.commandLine.appendSwitch('enable-gpu-rasterization');
}

function writeDebugLog(line) {
  try {
    const logPath = path.join(app.getPath('userData'), 'startup.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // ignore log write failures
  }
}

const recentConsoleErrors = [];
let serverStderrTail = '';

const ALLOWED_UPDATE_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

function readDesktopBuildInfo() {
  const version = String(app.getVersion() || '1.0.1').replace(/^v/i, '');
  const fallbackMatch = version.match(/\.(\d+)$/);
  const fallbackBuild = fallbackMatch ? parseInt(fallbackMatch[1], 10) || 1 : 1;
  try {
    const infoPath = path.join(resolveAppDataRoot(), 'build-info.json');
    if (fs.existsSync(infoPath)) {
      const parsed = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
      const buildNumber = Number(parsed?.buildNumber || 0);
      return {
        version: String(parsed?.version || version).replace(/^v/i, ''),
        buildNumber: Number.isFinite(buildNumber) && buildNumber > 0 ? Math.floor(buildNumber) : fallbackBuild,
        platform: process.platform,
      };
    }
  } catch {
    // fall back to app.getVersion()
  }
  return { version, buildNumber: fallbackBuild, platform: process.platform };
}

function isAllowedUpdateUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    if (parsed.protocol !== 'https:') return false;
    return (
      ALLOWED_UPDATE_HOSTS.has(parsed.hostname) ||
      parsed.hostname.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

function sendUpdateProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('msbd:update-progress', payload);
  }
}

function cancelActiveUpdateDownload() {
  if (activeUpdateReq) {
    try {
      activeUpdateReq.destroy();
    } catch {
      // ignore
    }
    activeUpdateReq = null;
  }
  if (activeUpdateFileStream) {
    try {
      activeUpdateFileStream.destroy();
    } catch {
      // ignore
    }
    activeUpdateFileStream = null;
  }
  if (activeUpdatePath) {
    try {
      if (fs.existsSync(activeUpdatePath)) fs.unlinkSync(activeUpdatePath);
    } catch {
      // ignore
    }
    activeUpdatePath = '';
  }
}

function downloadFileWithRedirects(url, destPath, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    if (!isAllowedUpdateUrl(url)) {
      reject(new Error('Invalid update download host.'));
      return;
    }
    if (redirectsLeft < 0) {
      reject(new Error('Too many redirects while downloading update.'));
      return;
    }

    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'MovieStreamBD-Desktop/' + app.getVersion(),
          Accept: 'application/octet-stream,*/*',
        },
        timeout: 30000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(downloadFileWithRedirects(nextUrl, destPath, redirectsLeft - 1));
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${status}.`));
          return;
        }

        const totalBytes = Number(res.headers['content-length'] || 0) || 0;
        let receivedBytes = 0;
        let lastEmitAt = 0;
        const tmpPath = destPath + '.part';
        activeUpdatePath = tmpPath;
        const out = fs.createWriteStream(tmpPath);
        activeUpdateFileStream = out;

        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          const now = Date.now();
          if (now - lastEmitAt >= 120 || (totalBytes > 0 && receivedBytes >= totalBytes)) {
            lastEmitAt = now;
            const percent = totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : -1;
            sendUpdateProgress({
              status: 'downloading',
              receivedBytes,
              totalBytes,
              percent,
            });
          }
        });

        res.pipe(out);

        out.on('finish', () => {
          out.close(() => {
            activeUpdateReq = null;
            activeUpdateFileStream = null;
            try {
              if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
              fs.renameSync(tmpPath, destPath);
              activeUpdatePath = '';
              resolve(destPath);
            } catch (err) {
              reject(err);
            }
          });
        });

        const onErr = (err) => {
          res.destroy();
          cancelActiveUpdateDownload();
          reject(err);
        };
        res.on('error', onErr);
        out.on('error', onErr);
      }
    );

    activeUpdateReq = req;
    req.on('timeout', () => {
      req.destroy(new Error('Update download timed out.'));
    });
    req.on('error', (err) => {
      cancelActiveUpdateDownload();
      reject(err);
    });
  });
}

function registerUpdateIpc() {
  ipcMain.handle('msbd:get-app-info', () => readDesktopBuildInfo());

  ipcMain.handle('msbd:cancel-update-download', () => {
    cancelActiveUpdateDownload();
    sendUpdateProgress({ status: 'idle', receivedBytes: 0, totalBytes: 0, percent: 0 });
    return { ok: true };
  });

  ipcMain.handle('msbd:download-install-update', async (_event, payload) => {
    const rawUrl = payload && typeof payload.url === 'string' ? payload.url : '';
    const rawName = payload && typeof payload.filename === 'string' ? payload.filename : '';
    if (!isAllowedUpdateUrl(rawUrl)) {
      return { ok: false, error: 'Invalid update download URL.' };
    }

    const defaultName =
      process.platform === 'win32'
        ? 'MovieStreamBD-Setup.exe'
        : 'MovieStreamBD-Linux.AppImage';
    const safeName = path.basename(rawName || defaultName).replace(/[^A-Za-z0-9._-]/g, '_') || defaultName;
    const updatesDir = path.join(app.getPath('downloads'), 'MovieStreamBD-Updates');
    try {
      fs.mkdirSync(updatesDir, { recursive: true });
    } catch {
      // ignore if exists
    }
    const destPath = path.join(updatesDir, safeName);

    cancelActiveUpdateDownload();
    sendUpdateProgress({ status: 'downloading', receivedBytes: 0, totalBytes: 0, percent: 0 });

    try {
      await downloadFileWithRedirects(rawUrl, destPath);
      sendUpdateProgress({ status: 'installing', receivedBytes: 1, totalBytes: 1, percent: 100 });

      if (process.platform === 'win32') {
        const installer = spawn(destPath, [], {
          detached: true,
          stdio: 'ignore',
        });
        installer.unref();
        setTimeout(() => {
          isQuitting = true;
          stopEmbeddedServer();
          app.quit();
        }, 700);
        return { ok: true, filePath: destPath, action: 'launched_installer' };
      }

      if (safeName.toLowerCase().endsWith('.appimage')) {
        fs.chmodSync(destPath, 0o755);
        const child = spawn(destPath, [], {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
        setTimeout(() => {
          isQuitting = true;
          stopEmbeddedServer();
          app.quit();
        }, 700);
        return { ok: true, filePath: destPath, action: 'launched_appimage' };
      }

      // Linux .deb or other installer: open with default OS installer & reveal in folder
      const openErr = await shell.openPath(destPath);
      if (openErr) {
        shell.showItemInFolder(destPath);
      }
      return { ok: true, filePath: destPath, action: 'opened_package' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendUpdateProgress({ status: 'error', error: msg, receivedBytes: 0, totalBytes: 0, percent: 0 });
      return { ok: false, error: msg };
    }
  });
}

const AUTH_POPUP_HOSTS = new Set([
  'accounts.google.com',
  'apis.google.com',
  'ssl.gstatic.com',
  'southern-fort-4c43l.firebaseapp.com',
]);

function resolveAppDataRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app-data');
  }
  const bundled = path.join(__dirname, 'app-data');
  if (fs.existsSync(path.join(bundled, 'server.cjs'))) {
    return bundled;
  }
  return path.resolve(__dirname, '..');
}

const PREFERRED_LOCAL_PORTS = [37419, 37420, 37421, 37422, 37423, 0];

function tryBindPort(port) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      const address = srv.address();
      const boundPort = address && typeof address === 'object' ? address.port : port || 37419;
      srv.close(() => resolve(boundPort));
    });
  });
}

async function getFreePort() {
  for (const candidate of PREFERRED_LOCAL_PORTS) {
    try {
      return await tryBindPort(candidate);
    } catch {
      // try next fallback port
    }
  }
  return tryBindPort(0);
}

function waitForServer(port, timeoutMs = 20000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const probe = () => {
      if (isQuitting) {
        reject(new Error('App is closing'));
        return;
      }
      const req = http.get(
        {
          hostname: '127.0.0.1',
          port,
          path: '/',
          timeout: 1500,
        },
        (res) => {
          res.resume();
          if (res.statusCode && res.statusCode < 500) {
            resolve();
          } else {
            retry();
          }
        }
      );
      req.on('error', retry);
      req.on('timeout', () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error('Local server timed out while starting.'));
        return;
      }
      setTimeout(probe, 200);
    };

    probe();
  });
}

function startEmbeddedServer(port) {
  const appDataRoot = resolveAppDataRoot();
  const bundledServer = path.join(appDataRoot, 'server.cjs');

  if (!fs.existsSync(bundledServer)) {
    throw new Error(
      `Bundled server file not found at:\n${bundledServer}\n\nPlease rebuild the desktop app.`
    );
  }

  let stderrBuf = '';
  const child = spawn(process.execPath, [bundledServer], {
    cwd: appDataRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      MSBD_APP_ROOT: appDataRoot,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });

  child.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    stderrBuf = (stderrBuf + text).slice(-2000);
    serverStderrTail = stderrBuf;
    writeDebugLog(`SERVER STDERR: ${text.trim()}`);
  });

  child.on('exit', (code) => {
    if (!isQuitting && code && code !== 0) {
      writeDebugLog(`SERVER EXIT code=${code} stderr=${stderrBuf.slice(-500)}`);
      if (!mainWindow?.isVisible()) {
        console.error('Embedded server exited early:', code, stderrBuf);
      }
    }
  });

  serverProcess = child;
}

function stopEmbeddedServer() {
  if (!serverProcess) return;
  const proc = serverProcess;
  serverProcess = null;
  try {
    proc.kill();
  } catch {
    // ignore
  }
}

function createSplashWindow() {
  const iconPath = path.join(__dirname, 'icon.png');
  const win = new BrowserWindow({
    width: 440,
    height: 300,
    frame: false,
    transparent: false,
    resizable: false,
    center: true,
    show: true,
    backgroundColor: '#050711',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !isLinux,
    },
  });

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    height: 100%;
    background: radial-gradient(ellipse 80% 60% at 50% 20%, rgba(239,68,68,0.18), transparent 70%), #050711;
    color: #f3f5f8;
    font-family: "Segoe UI", "Ubuntu", "Noto Sans", "DejaVu Sans", "Liberation Sans", system-ui, -apple-system, sans-serif;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    user-select: none;
    overflow: hidden;
    border: 1px solid rgba(248, 113, 113, 0.25);
    box-sizing: border-box;
  }
  .logo {
    width: 64px;
    height: 64px;
    border-radius: 18px;
    background: linear-gradient(135deg, #ef4444, #991b1b);
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 800;
    font-size: 28px;
    box-shadow: 0 10px 30px rgba(239, 68, 68, 0.35);
    margin-bottom: 18px;
  }
  h1 {
    margin: 0 0 6px;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  p {
    margin: 0 0 22px;
    font-size: 13px;
    color: #98a2b3;
  }
  .bar {
    width: 180px;
    height: 4px;
    border-radius: 999px;
    background: rgba(255,255,255,0.1);
    overflow: hidden;
  }
  .bar-fill {
    width: 45%;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #ef4444, #fb7185);
    animation: slide 1.15s ease-in-out infinite;
  }
  @keyframes slide {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(260%); }
  }
</style>
</head>
<body>
  <div class="logo">▶</div>
  <h1>MovieStream BD</h1>
  <p>Starting desktop player...</p>
  <div class="bar"><div class="bar-fill"></div></div>
</body>
</html>`;

  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  splashWindow = win;
}

function shouldAllowInAppPopup(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === '127.0.0.1' && Number(parsed.port) === appPort) {
      return true;
    }
    if (AUTH_POPUP_HOSTS.has(parsed.hostname)) {
      return true;
    }
    if (parsed.hostname.endsWith('.firebaseapp.com')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function openExternalSafely(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      shell.openExternal(parsed.toString());
    }
  } catch {
    // ignore invalid URLs
  }
}

function buildAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.reload(),
        },
        {
          label: 'Toggle Fullscreen',
          accelerator: 'F11',
          click: () => {
            if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen());
          },
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        {
          label: 'Toggle Developer Tools',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => mainWindow?.webContents?.toggleDevTools(),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow(port) {
  const iconPath = path.join(__dirname, 'icon.png');
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    resizable: true,
    maximizable: true,
    fullscreenable: true,
    autoHideMenuBar: true,
    backgroundColor: '#050711',
    title: 'MovieStream BD',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !isLinux,
      spellcheck: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (shouldAllowInAppPopup(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: '#050711',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    openExternalSafely(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    try {
      const parsed = new URL(url);
      if (parsed.hostname === '127.0.0.1' && Number(parsed.port) === port) {
        return;
      }
      if (AUTH_POPUP_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith('.firebaseapp.com')) {
        return;
      }
    } catch {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    openExternalSafely(url);
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    } else if (input.type === 'keyDown' && input.key === 'F12') {
      event.preventDefault();
      win.webContents.toggleDevTools();
    } else if (
      input.type === 'keyDown' &&
      input.control &&
      input.shift &&
      String(input.key || '').toLowerCase() === 'i'
    ) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    } else if (input.type === 'keyDown' && input.key === 'F5') {
      event.preventDefault();
      win.reload();
    } else if (
      input.type === 'keyDown' &&
      input.key === 'Escape' &&
      win.isFullScreen()
    ) {
      win.setFullScreen(false);
    }
  });

  win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 2) {
      const entry = `[console:${level}] ${message} (${sourceId}:${line})`;
      recentConsoleErrors.push(entry);
      if (recentConsoleErrors.length > 20) recentConsoleErrors.shift();
      writeDebugLog(entry);
    }
  });

  let hasShown = false;
  const revealMainWindow = () => {
    if (hasShown || win.isDestroyed()) return;
    hasShown = true;
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    win.show();
    if (isLinux) {
      win.maximize();
      setTimeout(() => {
        if (!win.isDestroyed() && !win.isMaximized() && !win.isFullScreen()) {
          win.maximize();
        }
      }, 250);
    }
    win.focus();
  };

  const revealFallbackTimer = setTimeout(revealMainWindow, 6000);

  win.once('ready-to-show', () => {
    clearTimeout(revealFallbackTimer);
    revealMainWindow();
  });

  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      if (win.isDestroyed() || isQuitting) return;
      win.webContents
        .executeJavaScript(
          '(() => { const r = document.getElementById("root"); const cs = r ? getComputedStyle(r) : null; return { count: r ? r.childElementCount : -1, textLen: document.body ? (document.body.innerText || "").trim().length : 0, font: cs ? cs.fontFamily : "", color: cs ? cs.color : "", fonts: document.fonts ? document.fonts.size : 0, href: location.href }; })()'
        )
        .then((info) => {
          writeDebugLog(`DOM CHECK: ${JSON.stringify(info)}`);
          if (!info || info.count <= 0) {
            revealMainWindow();
            const details = [
              `URL: ${info?.href || 'unknown'}`,
              recentConsoleErrors.length
                ? `Console:\n${recentConsoleErrors.slice(-5).join('\n')}`
                : 'No console errors captured.',
              serverStderrTail ? `Server:\n${serverStderrTail.slice(-400)}` : '',
            ]
              .filter(Boolean)
              .join('\n\n');
            dialog.showMessageBox(win, {
              type: 'warning',
              title: 'MovieStream BD — Blank Screen Detected',
              message: 'The app interface did not render any content.',
              detail: `${details}\n\nLog file: ${path.join(app.getPath('userData'), 'startup.log')}`,
              buttons: ['Reload', 'Open DevTools', 'Close'],
            }).then((res) => {
              if (res.response === 0 && !win.isDestroyed()) win.reload();
              if (res.response === 1 && !win.isDestroyed()) win.webContents.openDevTools();
            }).catch(() => {});
          }
        })
        .catch((err) => {
          writeDebugLog(`DOM CHECK ERROR: ${err instanceof Error ? err.message : String(err)}`);
        });
    }, 2500);
  });

  let loadRetries = 0;
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || isQuitting) return;
    // Ignore aborted navigations (-3)
    if (errorCode === -3) return;
    console.error('Main window failed to load:', errorCode, errorDescription, validatedURL);
    if (loadRetries < 3 && !win.isDestroyed()) {
      loadRetries += 1;
      setTimeout(() => {
        if (!win.isDestroyed() && !isQuitting) {
          win.loadURL(`http://127.0.0.1:${port}/`);
        }
      }, 600 * loadRetries);
    } else {
      revealMainWindow();
      dialog.showErrorBox(
        'MovieStream BD failed to load',
        `Could not load the local app interface (${errorDescription || errorCode}).`
      );
    }
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting || win.isDestroyed()) return;
    console.error('Renderer process exited:', details?.reason, details?.exitCode);
    if (rendererCrashRetries < 2) {
      rendererCrashRetries += 1;
      setTimeout(() => {
        if (!win.isDestroyed() && !isQuitting) {
          win.loadURL(`http://127.0.0.1:${port}/`);
        }
      }, 500);
    } else {
      revealMainWindow();
      dialog.showErrorBox(
        'MovieStream BD renderer stopped',
        `The app window crashed (${details?.reason || 'unknown'}). Please restart the app.`
      );
    }
  });

  win.on('focus', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('msbd:window-focused');
    }
  });

  win.on('closed', () => {
    clearTimeout(revealFallbackTimer);
    mainWindow = null;
  });

  win.loadURL(`http://127.0.0.1:${port}/`);
  mainWindow = win;
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('child-process-gone', (_event, details) => {
  if (!isQuitting) {
    console.error('Child process exited:', details?.type, details?.reason, details?.exitCode);
  }
});

// --- Native PC Download Manager (Windows & Linux) — Multi-Connection Parallel Engine ---
const DM_MAX_HISTORY = 120;
const DM_PARALLEL_CONNECTIONS = 6;
const DM_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB dynamic work-stealing chunks
const DM_MIN_MULTIPART_SIZE = 2 * 1024 * 1024; // Use multipart when total >= 2 MB
const DM_MAX_CHUNK_RETRIES = 5;
const DM_STALL_TIMEOUT_MS = 30_000;
const DM_CONNECT_TIMEOUT_MS = 20_000;
const DM_WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const DM_KNOWN_EXT_RE = /\.(mp4|mkv|webm|mov|avi|m4v|zip|rar|7z|tar|gz)$/i;

const dmHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 32,
  maxFreeSockets: 16,
  scheduling: 'fifo',
});
const dmHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 32,
  maxFreeSockets: 16,
  scheduling: 'fifo',
});

let pcDownloadDir = '';
let pcDownloads = [];
const activeDownloadItems = new Map(); // Legacy Chromium DownloadItem fallback
const activeEngineJobs = new Map(); // Multi-connection native jobs
const downloadSpeedState = new Map();
const pendingDownloadMeta = new Map();
const autoResumeAttempts = new Map();
const autoResumeTimers = new Map();
const lastProgressCheckpoint = new Map();
let powerBlockerId = null;
let lastDmBroadcastAt = 0;
let lastDmPersistAt = 0;

function clearAutoResumeTimer(id) {
  const timer = autoResumeTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    autoResumeTimers.delete(id);
  }
}

function updatePowerSaveBlocker() {
  const hasActive = pcDownloads.some((it) => it.status === 'downloading');
  try {
    if (hasActive) {
      if (powerBlockerId === null || !powerSaveBlocker.isStarted(powerBlockerId)) {
        powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      }
    } else if (powerBlockerId !== null) {
      if (powerSaveBlocker.isStarted(powerBlockerId)) {
        powerSaveBlocker.stop(powerBlockerId);
      }
      powerBlockerId = null;
    }
  } catch {
    // ignore powerSaveBlocker failures on unsupported Linux environments
  }
}

function releasePowerSaveBlocker() {
  for (const timer of autoResumeTimers.values()) clearTimeout(timer);
  autoResumeTimers.clear();
  for (const job of activeEngineJobs.values()) {
    job.abort('quit');
  }
  activeEngineJobs.clear();
  try {
    if (powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)) {
      powerSaveBlocker.stop(powerBlockerId);
    }
  } catch {
    // ignore
  }
  powerBlockerId = null;
}

function getDmStatePath() {
  return path.join(app.getPath('userData'), 'pc-downloads.json');
}

function getDefaultDownloadDir() {
  try {
    return app.getPath('downloads');
  } catch {
    return app.getPath('home');
  }
}

function getDownloadDir() {
  if (pcDownloadDir && typeof pcDownloadDir === 'string') {
    try {
      fs.mkdirSync(pcDownloadDir, { recursive: true });
      return pcDownloadDir;
    } catch {
      // fall back to default Downloads folder
    }
  }
  const fallback = getDefaultDownloadDir();
  try {
    fs.mkdirSync(fallback, { recursive: true });
  } catch {
    // ignore
  }
  return fallback;
}

function isAllowedPcDownloadUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizeDownloadFilename(rawName, fallback = 'MovieStreamBD-video.mp4') {
  const base = path.basename(String(rawName || fallback));
  let cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  if (!cleaned || DM_WINDOWS_RESERVED.test(cleaned)) {
    cleaned = fallback;
  }
  if (cleaned.length > 160) {
    const ext = path.extname(cleaned).slice(0, 12);
    const stem = cleaned.slice(0, 160 - ext.length).trim();
    cleaned = `${stem}${ext}`;
  }
  return cleaned;
}

function extractFilenameFromContentDisposition(cd) {
  if (!cd || typeof cd !== 'string') return '';
  const utf8 = cd.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  if (utf8 && utf8[1]) {
    try {
      return decodeURIComponent(utf8[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utf8[1].trim().replace(/^["']|["']$/g, '');
    }
  }
  const plain = cd.match(/filename\s*=\s*"([^"]+)"/i) || cd.match(/filename\s*=\s*([^;\r\n]+)/i);
  return plain && plain[1] ? plain[1].trim().replace(/^["']|["']$/g, '') : '';
}

function inferExtensionFromMeta(contentType, cdHeader, urlStr) {
  const cdName = extractFilenameFromContentDisposition(cdHeader);
  const cdMatch = cdName.match(DM_KNOWN_EXT_RE);
  if (cdMatch) return cdMatch[0].toLowerCase();

  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('zip')) return '.zip';
  if (ct.includes('x-rar') || ct.includes('vnd.rar')) return '.rar';
  if (ct.includes('7z-compressed')) return '.7z';
  if (ct.includes('matroska') || ct.includes('mkv')) return '.mkv';
  if (ct.includes('webm')) return '.webm';
  if (ct.includes('quicktime')) return '.mov';
  if (ct.includes('x-msvideo') || ct.includes('avi')) return '.avi';
  if (ct.includes('mp4')) return '.mp4';

  try {
    const pathname = new URL(urlStr).pathname;
    const pMatch = pathname.match(DM_KNOWN_EXT_RE);
    if (pMatch) return pMatch[0].toLowerCase();
  } catch {
    // ignore
  }
  return '';
}

function resolveUniqueSavePath(dir, filename, excludeId = '') {
  const safeName = sanitizeDownloadFilename(filename);
  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  const reservedPaths = new Set();
  for (const rec of pcDownloads) {
    if (rec.id !== excludeId && rec.savePath && (rec.status === 'downloading' || rec.status === 'paused' || rec.status === 'interrupted')) {
      reservedPaths.add(path.resolve(rec.savePath).toLowerCase());
    }
  }
  for (let i = 0; i < 500; i++) {
    const candidateName = i === 0 ? safeName : `${stem} (${i})${ext}`;
    const candidatePath = path.join(dir, candidateName);
    const normalized = path.resolve(candidatePath).toLowerCase();
    if (!reservedPaths.has(normalized) && !fs.existsSync(candidatePath) && !fs.existsSync(`${candidatePath}.msbdpart`)) {
      return candidatePath;
    }
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`);
}

function serializePcDownloads() {
  return {
    downloadDir: getDownloadDir(),
    items: pcDownloads.map((item) => ({
      id: item.id,
      url: item.url,
      title: item.title,
      filename: item.filename,
      savePath: item.savePath,
      poster: item.poster || '',
      quality: item.quality || '',
      status: item.status,
      receivedBytes: item.receivedBytes || 0,
      totalBytes: item.totalBytes || 0,
      speedBps: item.speedBps || 0,
      canResume: Boolean(item.canResume),
      error: item.error || '',
      createdAt: item.createdAt || Date.now(),
      updatedAt: item.updatedAt || Date.now(),
    })),
  };
}

function persistPcDownloads(force = false) {
  const now = Date.now();
  if (!force && now - lastDmPersistAt < 1500) return;
  lastDmPersistAt = now;
  try {
    const statePath = getDmStatePath();
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const trimmed = pcDownloads.slice(0, DM_MAX_HISTORY).map((item) => ({
      ...item,
      speedBps: 0,
      canResume: Boolean(item.partPath && fs.existsSync(item.partPath) && item.metaPath && fs.existsSync(item.metaPath)),
    }));
    const tmpPath = `${statePath}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ downloadDir: pcDownloadDir || getDefaultDownloadDir(), items: trimmed }, null, 2),
      'utf8'
    );
    fs.renameSync(tmpPath, statePath);
  } catch {
    // ignore persistence errors
  }
}

function loadPcDownloads() {
  try {
    const statePath = getDmStatePath();
    if (!fs.existsSync(statePath)) return;
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (raw && typeof raw.downloadDir === 'string' && raw.downloadDir.trim()) {
      pcDownloadDir = raw.downloadDir.trim();
    }
    if (Array.isArray(raw?.items)) {
      pcDownloads = raw.items
        .filter((it) => it && typeof it.id === 'string' && typeof it.url === 'string')
        .slice(0, DM_MAX_HISTORY)
        .map((it) => {
          const hasResumablePart = Boolean(
            it.partPath && fs.existsSync(it.partPath) && it.metaPath && fs.existsSync(it.metaPath)
          );
          return {
            ...it,
            status:
              it.status === 'downloading'
                ? 'interrupted'
                : it.status === 'paused'
                  ? 'paused'
                  : it.status,
            speedBps: 0,
            canResume: hasResumablePart,
          };
        });
    }
  } catch {
    pcDownloads = [];
  }
}

function broadcastPcDownloads(force = false) {
  const now = Date.now();
  if (!force && now - lastDmBroadcastAt < 220) return;
  lastDmBroadcastAt = now;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('msbd:dm-updated', serializePcDownloads());
  }
}

function takePendingMeta(item) {
  const candidates = [];
  try {
    candidates.push(item.getURL());
  } catch {
    // ignore
  }
  try {
    const chain = item.getURLChain();
    if (Array.isArray(chain)) {
      for (const u of chain) {
        if (u) candidates.push(u);
      }
    }
  } catch {
    // ignore
  }
  for (const url of candidates) {
    if (pendingDownloadMeta.has(url)) {
      const meta = pendingDownloadMeta.get(url);
      pendingDownloadMeta.delete(url);
      return meta;
    }
  }
  const cutoff = Date.now() - 120_000;
  for (const [k, v] of pendingDownloadMeta.entries()) {
    if (!v || (v.createdAt || 0) < cutoff) {
      pendingDownloadMeta.delete(k);
    }
  }
  return null;
}

function findTrackedDownload(id) {
  if (typeof id !== 'string' || !id) return null;
  return pcDownloads.find((it) => it.id === id) || null;
}

function removeFileQuietly(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}

function dmOpenHttpRequest(rawUrl, headers = {}, redirectsLeft = 8) {
  return new Promise((resolve, reject) => {
    if (redirectsLeft < 0) {
      reject(new Error('Too many redirects'));
      return;
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      reject(new Error('Invalid URL'));
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error('Unsupported protocol'));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        agent: isHttps ? dmHttpsAgent : dmHttpAgent,
        headers: {
          'Accept-Encoding': 'identity',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: '*/*',
          ...headers,
        },
        timeout: DM_CONNECT_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          dmOpenHttpRequest(nextUrl, headers, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        resolve({ req, res, finalUrl: parsed.toString() });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Connection timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

function readPartMeta(metaPath) {
  try {
    if (!metaPath || !fs.existsSync(metaPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePartMeta(metaPath, data) {
  if (!metaPath) return;
  try {
    const tmp = `${metaPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, metaPath);
  } catch {
    // ignore
  }
}

function updateSpeed(record, id, currentBytes) {
  const now = Date.now();
  const prev = downloadSpeedState.get(id);
  if (!prev) {
    downloadSpeedState.set(id, { bytes: currentBytes, time: now, speed: 0 });
    return;
  }
  const dt = (now - prev.time) / 1000;
  if (dt >= 0.35) {
    const instant = Math.max(0, (currentBytes - prev.bytes) / dt);
    const smoothed = prev.speed > 0 ? prev.speed * 0.6 + instant * 0.4 : instant;
    record.speedBps = Math.round(smoothed);
    downloadSpeedState.set(id, { bytes: currentBytes, time: now, speed: smoothed });
  }
}

function startEngineDownload(record, opts = {}) {
  const id = record.id;
  clearAutoResumeTimer(id);

  // Stop any existing job for this record cleanly
  const prevJob = activeEngineJobs.get(id);
  if (prevJob) {
    prevJob.abort('replace');
    activeEngineJobs.delete(id);
  }

  let aborted = false;
  let abortReason = '';
  const activeReqs = new Set();

  const job = {
    abort(reason) {
      if (aborted) return;
      aborted = true;
      abortReason = reason || 'cancel';
      for (const req of activeReqs) {
        try {
          req.destroy(new Error(abortReason));
        } catch {
          // ignore
        }
      }
      activeReqs.clear();
    },
  };
  activeEngineJobs.set(id, job);

  record.status = 'downloading';
  record.error = '';
  record.speedBps = 0;
  record.updatedAt = Date.now();
  downloadSpeedState.set(id, { bytes: record.receivedBytes || 0, time: Date.now(), speed: 0 });
  updatePowerSaveBlocker();
  persistPcDownloads(true);
  broadcastPcDownloads(true);

  const trackReq = (req) => {
    activeReqs.add(req);
    const untrack = () => activeReqs.delete(req);
    req.once('close', untrack);
    req.once('error', untrack);
    return req;
  };

  const fetchBufferChunk = (targetUrl, start, end, expectedEtag, onDelta) =>
    new Promise((resolve, reject) => {
      if (aborted) {
        reject(new Error(abortReason || 'aborted'));
        return;
      }
      const expectedLen = end - start + 1;
      dmOpenHttpRequest(targetUrl, { Range: `bytes=${start}-${end}` })
        .then(({ req, res }) => {
          trackReq(req);
          if (aborted) {
            req.destroy();
            res.destroy();
            reject(new Error(abortReason || 'aborted'));
            return;
          }
          const status = res.statusCode || 0;
          if (status !== 206) {
            res.resume();
            reject(new Error(`Expected HTTP 206, got ${status}`));
            return;
          }
          const cr = String(res.headers['content-range'] || '');
          const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
          if (!m || Number(m[1]) !== start) {
            res.resume();
            reject(new Error('Mismatched Content-Range offset'));
            return;
          }
          const resEtag = String(res.headers.etag || '');
          if (expectedEtag && resEtag && expectedEtag !== resEtag && !resEtag.startsWith('W/')) {
            res.resume();
            reject(new Error('File changed on server'));
            return;
          }

          const parts = [];
          let got = 0;
          let lastDataAt = Date.now();
          const stallCheck = setInterval(() => {
            if (aborted || Date.now() - lastDataAt > DM_STALL_TIMEOUT_MS) {
              clearInterval(stallCheck);
              req.destroy(new Error('Chunk stalled'));
              res.destroy(new Error('Chunk stalled'));
            }
          }, 3000);

          res.on('data', (chunk) => {
            lastDataAt = Date.now();
            if (aborted) {
              clearInterval(stallCheck);
              req.destroy();
              res.destroy();
              return;
            }
            const allowed = expectedLen - got;
            if (allowed <= 0) return;
            const slice = chunk.length > allowed ? chunk.subarray(0, allowed) : chunk;
            parts.push(slice);
            got += slice.length;
            if (typeof onDelta === 'function') {
              onDelta(slice.length);
            }
          });

          res.once('end', () => {
            clearInterval(stallCheck);
            if (aborted) {
              reject(new Error(abortReason || 'aborted'));
              return;
            }
            if (got !== expectedLen) {
              reject(new Error(`Incomplete chunk (${got}/${expectedLen})`));
              return;
            }
            resolve(Buffer.concat(parts, got));
          });

          res.once('error', (err) => {
            clearInterval(stallCheck);
            reject(err);
          });
        })
        .catch(reject);
    });

  (async () => {
    let fh = null;
    try {
      // 1. Probe file headers, range support, total size & real filename
      let probe;
      try {
        probe = await dmOpenHttpRequest(record.url, { Range: 'bytes=0-0' });
      } catch (err) {
        if (aborted) return;
        throw err;
      }
      trackReq(probe.req);
      const probeStatus = probe.res.statusCode || 0;
      const probeCt = String(probe.res.headers['content-type'] || '').toLowerCase();
      const probeCd = String(probe.res.headers['content-disposition'] || '');
      const probeCr = String(probe.res.headers['content-range'] || '');
      const probeCl = Number(probe.res.headers['content-length'] || 0) || 0;
      const probeAr = String(probe.res.headers['accept-ranges'] || '').toLowerCase();
      const probeEtag = String(probe.res.headers.etag || '');
      const effectiveUrl = probe.finalUrl || record.url;
      probe.res.resume();

      if (probeStatus < 200 || (probeStatus >= 300 && probeStatus !== 206)) {
        throw new Error(`Server returned HTTP ${probeStatus}`);
      }
      if (probeCt.includes('text/html') || probeCt.includes('application/json')) {
        throw new Error('Server returned an error page instead of media.');
      }

      const crMatch = probeCr.match(/bytes\s+\d+-\d+\/(\d+)/i);
      const totalBytes = crMatch ? Number(crMatch[1]) : probeStatus === 200 ? probeCl : 0;
      const supportsRange = probeStatus === 206 && totalBytes > 0 && probeAr !== 'none';

      // Ensure final filename preserves the real extension (.zip, .mkv, .mp4, etc.)
      const realExt = inferExtensionFromMeta(probeCt, probeCd, effectiveUrl);
      const cdName = extractFilenameFromContentDisposition(probeCd);
      if (!record.partPath || !fs.existsSync(record.partPath)) {
        let desiredName = sanitizeDownloadFilename(record.filename || cdName || 'MovieStreamBD-video.mp4');
        const currentExt = path.extname(desiredName).toLowerCase();
        if (realExt && (!currentExt || (currentExt === '.mp4' && realExt !== '.mp4'))) {
          const stem = currentExt ? desiredName.slice(0, -currentExt.length) : desiredName;
          desiredName = sanitizeDownloadFilename(`${stem}${realExt}`);
        } else if (!currentExt && !realExt) {
          desiredName = sanitizeDownloadFilename(`${desiredName}.mp4`);
        }
        const savePath = resolveUniqueSavePath(getDownloadDir(), desiredName, id);
        record.savePath = savePath;
        record.filename = path.basename(savePath);
        record.partPath = `${savePath}.msbdpart`;
        record.metaPath = `${savePath}.msbdpart.meta.json`;
      }

      if (totalBytes > 0) record.totalBytes = totalBytes;
      record.canResume = supportsRange;
      persistPcDownloads(true);
      broadcastPcDownloads(true);

      if (aborted) return;

      // 2. FAST PATH: Multi-connection parallel Range engine (6 workers, dynamic 4 MB chunks)
      if (supportsRange && totalBytes >= DM_MIN_MULTIPART_SIZE) {
        const chunkSize = DM_CHUNK_SIZE;
        const totalChunks = Math.ceil(totalBytes / chunkSize);
        let existingMeta = readPartMeta(record.metaPath);
        const metaMatches =
          existingMeta &&
          existingMeta.totalBytes === totalBytes &&
          existingMeta.chunkSize === chunkSize &&
          (!probeEtag || !existingMeta.etag || existingMeta.etag === probeEtag) &&
          fs.existsSync(record.partPath);

        const completedSet = new Set(
          metaMatches && Array.isArray(existingMeta.completed) ? existingMeta.completed : []
        );

        let completedBytes = 0;
        for (const idx of completedSet) {
          const s = idx * chunkSize;
          if (idx >= 0 && idx < totalChunks) {
            completedBytes += Math.min(chunkSize, totalBytes - s);
          } else {
            completedSet.delete(idx);
          }
        }

        // Track live in-flight bytes independently per chunk index for accurate speed & progress
        const inFlightByChunk = new Map();
        const sumInFlight = () => {
          let sum = 0;
          for (const v of inFlightByChunk.values()) sum += v;
          return sum;
        };
        let lastMetaWriteAt = 0;

        record.receivedBytes = completedBytes;
        downloadSpeedState.set(id, { bytes: completedBytes, time: Date.now(), speed: 0 });

        const partExists = metaMatches && fs.existsSync(record.partPath);
        fh = await fs.promises.open(record.partPath, partExists ? 'r+' : 'w+');

        const metaPayload = {
          url: record.url,
          totalBytes,
          chunkSize,
          totalChunks,
          etag: probeEtag,
          completed: [...completedSet],
        };
        if (!partExists) {
          writePartMeta(record.metaPath, metaPayload);
        }

        const pendingQueue = [];
        for (let i = 0; i < totalChunks; i++) {
          if (!completedSet.has(i)) pendingQueue.push(i);
        }

        let fatalError = null;
        const workerCount = Math.min(DM_PARALLEL_CONNECTIONS, Math.max(1, pendingQueue.length));

        const runWorker = async () => {
          while (pendingQueue.length > 0 && !aborted && !fatalError) {
            const chunkIdx = pendingQueue.shift();
            if (chunkIdx === undefined) break;
            const start = chunkIdx * chunkSize;
            const end = Math.min(totalBytes - 1, start + chunkSize - 1);

            let buf = null;
            for (let attempt = 1; attempt <= DM_MAX_CHUNK_RETRIES; attempt++) {
              if (aborted || fatalError) return;
              inFlightByChunk.set(chunkIdx, 0);
              try {
                buf = await fetchBufferChunk(effectiveUrl, start, end, probeEtag, (delta) => {
                  const prev = inFlightByChunk.get(chunkIdx) || 0;
                  inFlightByChunk.set(chunkIdx, prev + delta);
                  const totalNow = Math.min(totalBytes, completedBytes + sumInFlight());
                  record.receivedBytes = totalNow;
                  record.updatedAt = Date.now();
                  updateSpeed(record, id, totalNow);
                  broadcastPcDownloads(false);
                });
                break;
              } catch (err) {
                inFlightByChunk.delete(chunkIdx);
                if (aborted || fatalError) return;
                if (attempt >= DM_MAX_CHUNK_RETRIES) {
                  fatalError = err;
                  job.abort('error');
                  return;
                }
                await new Promise((r) => setTimeout(r, Math.min(5000, 450 * attempt)));
              }
            }

            if (!buf || aborted || fatalError) {
              inFlightByChunk.delete(chunkIdx);
              return;
            }
            await fh.write(buf, 0, buf.length, start);
            inFlightByChunk.delete(chunkIdx);
            completedSet.add(chunkIdx);
            completedBytes += buf.length;
            record.receivedBytes = Math.min(totalBytes, completedBytes + sumInFlight());
            record.updatedAt = Date.now();
            updateSpeed(record, id, record.receivedBytes);

            const now = Date.now();
            if (now - lastMetaWriteAt >= 800 || completedSet.size === totalChunks) {
              lastMetaWriteAt = now;
              metaPayload.completed = [...completedSet];
              writePartMeta(record.metaPath, metaPayload);
              persistPcDownloads(false);
            }
            broadcastPcDownloads(false);
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
        await fh.close();
        fh = null;

        if (aborted && abortReason !== 'error') {
          metaPayload.completed = [...completedSet];
          writePartMeta(record.metaPath, metaPayload);
          return;
        }
        if (fatalError) throw fatalError;
        if (completedSet.size < totalChunks) {
          throw new Error('Download incomplete — click Resume to finish.');
        }

        const stat = fs.statSync(record.partPath);
        if (stat.size !== totalBytes) {
          throw new Error(`Size mismatch (${stat.size} / ${totalBytes} bytes). Click Retry.`);
        }

        removeFileQuietly(record.savePath);
        fs.renameSync(record.partPath, record.savePath);
        removeFileQuietly(record.metaPath);
        record.receivedBytes = totalBytes;
        record.totalBytes = totalBytes;
        record.speedBps = 0;
        record.canResume = false;
        record.status = 'completed';
        record.error = '';
        record.updatedAt = Date.now();
        return;
      }

      // 3. SINGLE-STREAM FAST PATH (for dynamic streaming ZIP packs or servers without Range)
      let received = 0;
      const out = fs.createWriteStream(record.partPath, { highWaterMark: 1024 * 1024 });
      await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err) => {
          if (settled) return;
          settled = true;
          out.end(() => {
            if (err) reject(err);
            else resolve();
          });
        };

        dmOpenHttpRequest(effectiveUrl)
          .then(({ req, res }) => {
            trackReq(req);
            if (aborted) {
              req.destroy();
              res.destroy();
              finish(new Error(abortReason || 'aborted'));
              return;
            }
            const st = res.statusCode || 0;
            if (st < 200 || st >= 300) {
              res.resume();
              finish(new Error(`Server returned HTTP ${st}`));
              return;
            }
            const ct = String(res.headers['content-type'] || '').toLowerCase();
            if (ct.includes('text/html') || ct.includes('application/json')) {
              res.resume();
              finish(new Error('Server returned an invalid response.'));
              return;
            }
            const len = Number(res.headers['content-length'] || 0) || totalBytes || 0;
            if (len > 0) record.totalBytes = len;

            let lastDataAt = Date.now();
            const stallCheck = setInterval(() => {
              if (aborted || Date.now() - lastDataAt > DM_STALL_TIMEOUT_MS * 2) {
                clearInterval(stallCheck);
                req.destroy(new Error('Stream stalled'));
                res.destroy(new Error('Stream stalled'));
              }
            }, 4000);

            res.on('data', (chunk) => {
              lastDataAt = Date.now();
              received += chunk.length;
              record.receivedBytes = received;
              record.updatedAt = Date.now();
              updateSpeed(record, id, received);
              broadcastPcDownloads(false);
              persistPcDownloads(false);
            });
            res.pipe(out, { end: false });
            res.once('end', () => {
              clearInterval(stallCheck);
              if (aborted) {
                finish(new Error(abortReason || 'aborted'));
                return;
              }
              if (len > 0 && received < len) {
                finish(new Error(`Download ended early (${received}/${len} bytes)`));
                return;
              }
              if (received <= 0) {
                finish(new Error('Empty download stream'));
                return;
              }
              finish(null);
            });
            res.once('error', (err) => {
              clearInterval(stallCheck);
              finish(err);
            });
            out.once('error', (err) => {
              clearInterval(stallCheck);
              req.destroy();
              res.destroy();
              finish(err);
            });
          })
          .catch(finish);
      });

      if (aborted) return;

      const diskSize = fs.statSync(record.partPath).size;
      if (diskSize <= 0 || (record.totalBytes > 0 && diskSize < record.totalBytes)) {
        throw new Error('Download ended before completing. Please retry.');
      }

      removeFileQuietly(record.savePath);
      fs.renameSync(record.partPath, record.savePath);
      removeFileQuietly(record.metaPath);
      record.receivedBytes = diskSize;
      if (!record.totalBytes || diskSize > record.totalBytes) record.totalBytes = diskSize;
      record.speedBps = 0;
      record.canResume = false;
      record.status = 'completed';
      record.error = '';
      record.updatedAt = Date.now();
    } catch (err) {
      if (fh) {
        try {
          await fh.close();
        } catch {
          // ignore
        }
      }
      if (aborted && (abortReason === 'pause' || abortReason === 'cancel' || abortReason === 'remove' || abortReason === 'quit' || abortReason === 'replace')) {
        return;
      }
      record.speedBps = 0;
      record.status = 'interrupted';
      record.canResume = Boolean(record.partPath && fs.existsSync(record.partPath) && record.metaPath && fs.existsSync(record.metaPath));
      record.error = err instanceof Error ? err.message : 'Download interrupted. Click Retry to resume.';
      record.updatedAt = Date.now();
    } finally {
      if (activeEngineJobs.get(id) === job) {
        activeEngineJobs.delete(id);
      }
      downloadSpeedState.delete(id);
      updatePowerSaveBlocker();
      persistPcDownloads(true);
      broadcastPcDownloads(true);
    }
  })();
}

function registerDownloadManagerIpc() {
  ipcMain.handle('msbd:dm-list', () => serializePcDownloads());

  ipcMain.handle('msbd:dm-start', (_event, payload) => {
    const rawUrl = payload && typeof payload.url === 'string' ? payload.url.trim() : '';
    if (!isAllowedPcDownloadUrl(rawUrl)) {
      return { ok: false, error: 'Invalid download URL.' };
    }
    const rawFilename =
      payload && typeof payload.filename === 'string' ? payload.filename.trim() : '';
    const title = payload && typeof payload.title === 'string' ? payload.title.trim() : '';
    const poster = payload && typeof payload.poster === 'string' ? payload.poster.trim() : '';
    const quality = payload && typeof payload.quality === 'string' ? payload.quality.trim() : '';

    const downloadsDir = getDownloadDir();
    const safeFilename = sanitizeDownloadFilename(rawFilename || title || 'MovieStreamBD-video.mp4');
    const id = `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const savePath = resolveUniqueSavePath(downloadsDir, safeFilename, id);
    const record = {
      id,
      url: rawUrl,
      title: title || safeFilename.replace(/\.[^.]+$/, ''),
      filename: path.basename(savePath),
      savePath,
      partPath: `${savePath}.msbdpart`,
      metaPath: `${savePath}.msbdpart.meta.json`,
      poster,
      quality,
      status: 'downloading',
      receivedBytes: 0,
      totalBytes: 0,
      speedBps: 0,
      canResume: false,
      error: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    pcDownloads.unshift(record);
    if (pcDownloads.length > DM_MAX_HISTORY) {
      pcDownloads = pcDownloads.slice(0, DM_MAX_HISTORY);
    }
    startEngineDownload(record);
    return { ok: true, id };
  });

  ipcMain.handle('msbd:dm-pause', (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const record = findTrackedDownload(id);
    if (!record) return { ok: false, error: 'Download is not active.' };
    clearAutoResumeTimer(id);

    const engineJob = activeEngineJobs.get(id);
    if (engineJob) {
      engineJob.abort('pause');
      activeEngineJobs.delete(id);
      record.status = 'paused';
      record.speedBps = 0;
      record.canResume = Boolean(record.partPath && fs.existsSync(record.partPath) && record.metaPath && fs.existsSync(record.metaPath));
      record.updatedAt = Date.now();
      updatePowerSaveBlocker();
      persistPcDownloads(true);
      broadcastPcDownloads(true);
      return { ok: true };
    }

    const dlItem = activeDownloadItems.get(id);
    if (!dlItem) return { ok: false, error: 'Download is not active.' };
    try {
      if (!dlItem.isPaused()) dlItem.pause();
      record.status = 'paused';
      record.speedBps = 0;
      record.canResume = dlItem.canResume();
      record.updatedAt = Date.now();
      updatePowerSaveBlocker();
      persistPcDownloads(true);
      broadcastPcDownloads(true);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('msbd:dm-resume', (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const record = findTrackedDownload(id);
    if (!record) return { ok: false, error: 'Download not found.' };
    clearAutoResumeTimer(id);
    autoResumeAttempts.set(id, 0);

    const dlItem = activeDownloadItems.get(id);
    if (dlItem && dlItem.isPaused() && dlItem.canResume()) {
      try {
        dlItem.resume();
        record.status = 'downloading';
        record.error = '';
        record.updatedAt = Date.now();
        downloadSpeedState.set(id, {
          bytes: dlItem.getReceivedBytes(),
          time: Date.now(),
          speed: 0,
        });
        updatePowerSaveBlocker();
        persistPcDownloads(true);
        broadcastPcDownloads(true);
        return { ok: true, mode: 'resumed' };
      } catch {
        // fall through to engine resume
      }
    }

    if (!isAllowedPcDownloadUrl(record.url)) {
      return { ok: false, error: 'Download link is no longer valid.' };
    }
    const hasMeta = Boolean(record.partPath && fs.existsSync(record.partPath) && record.metaPath && fs.existsSync(record.metaPath));
    startEngineDownload(record);
    return { ok: true, mode: hasMeta ? 'resumed' : 'restarted' };
  });

  ipcMain.handle('msbd:dm-cancel', (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const record = findTrackedDownload(id);
    const engineJob = activeEngineJobs.get(id);
    if (engineJob) {
      engineJob.abort('cancel');
      activeEngineJobs.delete(id);
    }
    const dlItem = activeDownloadItems.get(id);
    if (dlItem) {
      try {
        dlItem.cancel();
      } catch {
        // ignore
      }
    }
    clearAutoResumeTimer(id);
    autoResumeAttempts.delete(id);
    lastProgressCheckpoint.delete(id);
    if (record) {
      removeFileQuietly(record.partPath);
      removeFileQuietly(record.metaPath);
      record.status = 'cancelled';
      record.speedBps = 0;
      record.canResume = false;
      record.updatedAt = Date.now();
      activeDownloadItems.delete(id);
      downloadSpeedState.delete(id);
      updatePowerSaveBlocker();
      persistPcDownloads(true);
      broadcastPcDownloads(true);
    }
    return { ok: true };
  });

  ipcMain.handle('msbd:dm-remove', (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const deleteFile = Boolean(payload && payload.deleteFile);
    const record = findTrackedDownload(id);
    if (!record) return { ok: false, error: 'Download not found.' };

    clearAutoResumeTimer(id);
    autoResumeAttempts.delete(id);
    lastProgressCheckpoint.delete(id);
    const engineJob = activeEngineJobs.get(id);
    if (engineJob) {
      engineJob.abort('remove');
      activeEngineJobs.delete(id);
    }
    const dlItem = activeDownloadItems.get(id);
    if (dlItem) {
      try {
        dlItem.cancel();
      } catch {
        // ignore
      }
      activeDownloadItems.delete(id);
    }
    downloadSpeedState.delete(id);
    pcDownloads = pcDownloads.filter((it) => it.id !== id);
    updatePowerSaveBlocker();

    removeFileQuietly(record.partPath);
    removeFileQuietly(record.metaPath);
    if (deleteFile && record.savePath) {
      try {
        if (fs.existsSync(record.savePath) && fs.statSync(record.savePath).isFile()) {
          fs.unlinkSync(record.savePath);
        }
      } catch {
        // ignore file deletion errors
      }
    }
    persistPcDownloads(true);
    broadcastPcDownloads(true);
    return { ok: true };
  });

  ipcMain.handle('msbd:dm-clear-completed', () => {
    pcDownloads = pcDownloads.filter(
      (it) => it.status === 'downloading' || it.status === 'paused'
    );
    persistPcDownloads(true);
    broadcastPcDownloads(true);
    return { ok: true };
  });

  ipcMain.handle('msbd:dm-open-file', async (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const record = findTrackedDownload(id);
    if (!record || !record.savePath) {
      return { ok: false, error: 'File record not found.' };
    }
    if (!fs.existsSync(record.savePath)) {
      return { ok: false, error: 'File was moved or deleted from disk.' };
    }
    const err = await shell.openPath(record.savePath);
    if (err) {
      return { ok: false, error: err };
    }
    return { ok: true };
  });

  ipcMain.handle('msbd:dm-show-in-folder', async (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const record = findTrackedDownload(id);
    if (record && record.savePath && fs.existsSync(record.savePath)) {
      shell.showItemInFolder(record.savePath);
      return { ok: true };
    }
    const err = await shell.openPath(getDownloadDir());
    return err ? { ok: false, error: err } : { ok: true };
  });

  ipcMain.handle('msbd:dm-choose-dir', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, downloadDir: getDownloadDir() };
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Download Folder',
      defaultPath: getDownloadDir(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) {
      return { ok: false, canceled: true, downloadDir: getDownloadDir() };
    }
    const chosen = result.filePaths[0];
    try {
      fs.mkdirSync(chosen, { recursive: true });
      pcDownloadDir = chosen;
      persistPcDownloads(true);
      broadcastPcDownloads(true);
      return { ok: true, downloadDir: chosen };
    } catch (err) {
      return {
        ok: false,
        downloadDir: getDownloadDir(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle('msbd:dm-open-dir', async () => {
    const err = await shell.openPath(getDownloadDir());
    return err ? { ok: false, error: err } : { ok: true };
  });
}

function attachDownloadManagerListener() {
  session.defaultSession.on('will-download', (event, item) => {
    const meta = takePendingMeta(item);
    const originalUrl = (() => {
      try {
        const chain = item.getURLChain();
        return (Array.isArray(chain) && chain[0]) || item.getURL();
      } catch {
        return item.getURL();
      }
    })();

    // Route regular HTTP(S) downloads through our fast multi-connection engine
    if (isAllowedPcDownloadUrl(originalUrl)) {
      event.preventDefault();
      try {
        item.cancel();
      } catch {
        // ignore
      }
      const downloadsDir = getDownloadDir();
      const rawName = meta?.filename || item.getFilename() || 'MovieStreamBD-video.mp4';
      const existingName = item.getFilename() || '';
      const rawExt = path.extname(sanitizeDownloadFilename(rawName));
      const existingExt = path.extname(sanitizeDownloadFilename(existingName));
      const finalRawName =
        !rawExt && existingExt ? `${sanitizeDownloadFilename(rawName)}${existingExt}` : rawName;

      const safeFilename = sanitizeDownloadFilename(finalRawName);
      const id = `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const savePath = resolveUniqueSavePath(downloadsDir, safeFilename, id);
      const record = {
        id,
        url: originalUrl,
        title: meta?.title || safeFilename.replace(/\.[^.]+$/, ''),
        filename: path.basename(savePath),
        savePath,
        partPath: `${savePath}.msbdpart`,
        metaPath: `${savePath}.msbdpart.meta.json`,
        poster: meta?.poster || '',
        quality: meta?.quality || '',
        status: 'downloading',
        receivedBytes: 0,
        totalBytes: item.getTotalBytes() || 0,
        speedBps: 0,
        canResume: false,
        error: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      pcDownloads.unshift(record);
      if (pcDownloads.length > DM_MAX_HISTORY) {
        pcDownloads = pcDownloads.slice(0, DM_MAX_HISTORY);
      }
      startEngineDownload(record);
      return;
    }

    // Legacy fallback for blob:/data: downloads
    const downloadsDir = getDownloadDir();
    const rawName = meta?.filename || item.getFilename() || 'MovieStreamBD-video.mp4';
    const savePath = resolveUniqueSavePath(downloadsDir, rawName);
    const safeFilename = path.basename(savePath);
    try {
      item.setSavePath(savePath);
    } catch {
      // ignore
    }
    const id = `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const record = {
      id,
      url: originalUrl,
      title: meta?.title || safeFilename.replace(/\.[^.]+$/, ''),
      filename: safeFilename,
      savePath,
      poster: meta?.poster || '',
      quality: meta?.quality || '',
      status: 'downloading',
      receivedBytes: item.getReceivedBytes() || 0,
      totalBytes: item.getTotalBytes() || 0,
      speedBps: 0,
      canResume: false,
      error: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    pcDownloads.unshift(record);
    if (pcDownloads.length > DM_MAX_HISTORY) {
      pcDownloads = pcDownloads.slice(0, DM_MAX_HISTORY);
    }
    activeDownloadItems.set(id, item);
    updatePowerSaveBlocker();
    persistPcDownloads(true);
    broadcastPcDownloads(true);

    item.on('updated', (_ev, state) => {
      const received = item.getReceivedBytes() || 0;
      const total = item.getTotalBytes() || 0;
      record.receivedBytes = received;
      if (total > 0) record.totalBytes = total;
      record.status = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'downloading';
      record.updatedAt = Date.now();
      updateSpeed(record, id, received);
      updatePowerSaveBlocker();
      persistPcDownloads(false);
      broadcastPcDownloads(false);
    });

    item.once('done', (_ev, state) => {
      activeDownloadItems.delete(id);
      downloadSpeedState.delete(id);
      record.receivedBytes = item.getReceivedBytes() || record.receivedBytes;
      const total = item.getTotalBytes() || 0;
      if (total > 0) record.totalBytes = total;
      record.speedBps = 0;
      record.canResume = false;
      record.updatedAt = Date.now();
      record.status = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'failed';
      updatePowerSaveBlocker();
      persistPcDownloads(true);
      broadcastPcDownloads(true);
    });
  });
}

app.whenReady().then(async () => {
  buildAppMenu();
  createSplashWindow();

  loadPcDownloads();
  registerUpdateIpc();
  registerDownloadManagerIpc();
  attachDownloadManagerListener();

  try {
    appPort = await getFreePort();
    startEmbeddedServer(appPort);
    await waitForServer(appPort, 20000);
    createMainWindow(appPort);
  } catch (err) {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    dialog.showErrorBox(
      'MovieStream BD failed to start',
      err instanceof Error ? err.message : String(err)
    );
    isQuitting = true;
    stopEmbeddedServer();
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  releasePowerSaveBlocker();
  stopEmbeddedServer();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  releasePowerSaveBlocker();
  stopEmbeddedServer();
  app.quit();
});
