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
  // Windows keeps full GPU acceleration
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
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

// --- Native PC Download Manager (Windows & Linux) ---
const DM_MAX_HISTORY = 120;
const DM_WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
let pcDownloadDir = '';
let pcDownloads = [];
const activeDownloadItems = new Map();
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

function resolveUniqueSavePath(dir, filename, excludeId = '') {
  const safeName = sanitizeDownloadFilename(filename);
  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  const reservedPaths = new Set();
  for (const rec of pcDownloads) {
    if (rec.id !== excludeId && rec.savePath && (rec.status === 'downloading' || rec.status === 'paused')) {
      reservedPaths.add(path.resolve(rec.savePath).toLowerCase());
    }
  }
  for (let i = 0; i < 500; i++) {
    const candidateName = i === 0 ? safeName : `${stem} (${i})${ext}`;
    const candidatePath = path.join(dir, candidateName);
    const normalized = path.resolve(candidatePath).toLowerCase();
    if (!reservedPaths.has(normalized) && !fs.existsSync(candidatePath)) {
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
      canResume: false,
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
        .map((it) => ({
          ...it,
          status:
            it.status === 'downloading'
              ? 'interrupted'
              : it.status === 'paused'
                ? 'interrupted'
                : it.status,
          speedBps: 0,
          canResume: false,
        }));
    }
  } catch {
    pcDownloads = [];
  }
}

function broadcastPcDownloads(force = false) {
  const now = Date.now();
  if (!force && now - lastDmBroadcastAt < 250) return;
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
  // Clean up expired entries older than 2 minutes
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

function registerDownloadManagerIpc() {
  ipcMain.handle('msbd:dm-list', () => serializePcDownloads());

  ipcMain.handle('msbd:dm-start', (_event, payload) => {
    const rawUrl = payload && typeof payload.url === 'string' ? payload.url.trim() : '';
    if (!isAllowedPcDownloadUrl(rawUrl)) {
      return { ok: false, error: 'Invalid download URL.' };
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, error: 'App window is not ready.' };
    }
    const rawFilename =
      payload && typeof payload.filename === 'string' ? payload.filename.trim() : '';
    const title = payload && typeof payload.title === 'string' ? payload.title.trim() : '';
    const poster = payload && typeof payload.poster === 'string' ? payload.poster.trim() : '';
    const quality = payload && typeof payload.quality === 'string' ? payload.quality.trim() : '';

    pendingDownloadMeta.set(rawUrl, {
      filename: rawFilename,
      title,
      poster,
      quality,
      createdAt: Date.now(),
    });
    mainWindow.webContents.downloadURL(rawUrl);
    return { ok: true };
  });

  ipcMain.handle('msbd:dm-pause', (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const record = findTrackedDownload(id);
    const dlItem = activeDownloadItems.get(id);
    if (!record || !dlItem) return { ok: false, error: 'Download is not active.' };
    try {
      clearAutoResumeTimer(id);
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
        // fall through to restart
      }
    }
    if (!isAllowedPcDownloadUrl(record.url)) {
      return { ok: false, error: 'Download link is no longer valid.' };
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, error: 'App window is not ready.' };
    }
    pendingDownloadMeta.set(record.url, {
      resumeTargetId: record.id,
      filename: record.filename,
      title: record.title,
      poster: record.poster,
      quality: record.quality,
      createdAt: Date.now(),
    });
    mainWindow.webContents.downloadURL(record.url);
    return { ok: true, mode: 'restarted' };
  });

  ipcMain.handle('msbd:dm-cancel', (_event, payload) => {
    const id = payload && typeof payload.id === 'string' ? payload.id : '';
    const record = findTrackedDownload(id);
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
  session.defaultSession.on('will-download', (_event, item) => {
    const meta = takePendingMeta(item);
    const downloadsDir = getDownloadDir();
    const rawName = meta?.filename || item.getFilename() || 'MovieStreamBD-video.mp4';
    const existingName = item.getFilename() || '';
    const rawExt = path.extname(sanitizeDownloadFilename(rawName));
    const existingExt = path.extname(sanitizeDownloadFilename(existingName));
    const finalRawName =
      !rawExt && existingExt ? `${sanitizeDownloadFilename(rawName)}${existingExt}` : rawName;

    const resumeTarget = meta?.resumeTargetId ? findTrackedDownload(meta.resumeTargetId) : null;
    const id =
      resumeTarget?.id || `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const savePath = resolveUniqueSavePath(downloadsDir, finalRawName, id);
    const safeFilename = path.basename(savePath);

    try {
      item.setSavePath(savePath);
    } catch {
      // ignore if Chromium already fixed path
    }

    const originalUrl = (() => {
      try {
        const chain = item.getURLChain();
        return (Array.isArray(chain) && chain[0]) || item.getURL();
      } catch {
        return item.getURL();
      }
    })();

    let record = resumeTarget;
    if (record) {
      record.filename = safeFilename;
      record.savePath = savePath;
      record.status = 'downloading';
      record.receivedBytes = 0;
      record.totalBytes = item.getTotalBytes() || record.totalBytes || 0;
      record.speedBps = 0;
      record.canResume = false;
      record.error = '';
      record.updatedAt = Date.now();
    } else {
      record = {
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
    }

    activeDownloadItems.set(id, item);
    downloadSpeedState.set(id, {
      bytes: item.getReceivedBytes() || 0,
      time: Date.now(),
      speed: 0,
    });
    lastProgressCheckpoint.set(id, item.getReceivedBytes() || 0);
    autoResumeAttempts.set(id, 0);

    updatePowerSaveBlocker();
    persistPcDownloads(true);
    broadcastPcDownloads(true);

    item.on('updated', (_ev, state) => {
      const now = Date.now();
      const received = item.getReceivedBytes() || 0;
      const total = item.getTotalBytes() || 0;
      record.receivedBytes = received;
      if (total > 0) record.totalBytes = total;
      record.canResume = item.canResume();
      record.updatedAt = now;

      // Reset auto-resume counter after meaningful forward progress (+64 KB)
      const checkpoint = lastProgressCheckpoint.get(id) || 0;
      if (received - checkpoint >= 64 * 1024) {
        lastProgressCheckpoint.set(id, received);
        autoResumeAttempts.set(id, 0);
      }

      if (state === 'interrupted') {
        record.status = 'interrupted';
        record.speedBps = 0;
        const attempts = autoResumeAttempts.get(id) || 0;
        if (item.canResume() && attempts < 5 && !isQuitting && activeDownloadItems.has(id)) {
          const nextAttempt = attempts + 1;
          autoResumeAttempts.set(id, nextAttempt);
          const delayMs = Math.min(15_000, 2000 * nextAttempt);
          record.error = `Connection dropped — auto-resuming (${nextAttempt}/5)…`;
          clearAutoResumeTimer(id);
          const timer = setTimeout(() => {
            autoResumeTimers.delete(id);
            const liveItem = activeDownloadItems.get(id);
            if (!isQuitting && liveItem && liveItem.canResume()) {
              try {
                liveItem.resume();
                record.status = 'downloading';
                record.error = '';
                record.updatedAt = Date.now();
                updatePowerSaveBlocker();
                broadcastPcDownloads(true);
              } catch {
                record.error = 'Download interrupted. Click Retry to resume.';
                broadcastPcDownloads(true);
              }
            }
          }, delayMs);
          autoResumeTimers.set(id, timer);
        } else {
          record.error = 'Download interrupted. Click Retry to resume.';
        }
        updatePowerSaveBlocker();
        persistPcDownloads(true);
        broadcastPcDownloads(true);
        return;
      }

      if (item.isPaused()) {
        record.status = 'paused';
        record.speedBps = 0;
        updatePowerSaveBlocker();
        persistPcDownloads(true);
        broadcastPcDownloads(true);
        return;
      }

      const prev = downloadSpeedState.get(id);
      if (prev) {
        const dt = (now - prev.time) / 1000;
        if (dt >= 0.4) {
          const instant = Math.max(0, (received - prev.bytes) / dt);
          const smoothed = prev.speed > 0 ? prev.speed * 0.65 + instant * 0.35 : instant;
          record.speedBps = Math.round(smoothed);
          downloadSpeedState.set(id, { bytes: received, time: now, speed: smoothed });
        }
      } else {
        downloadSpeedState.set(id, { bytes: received, time: now, speed: 0 });
      }

      record.status = 'downloading';
      updatePowerSaveBlocker();
      persistPcDownloads(false);
      broadcastPcDownloads(false);
    });

    item.once('done', (_ev, state) => {
      clearAutoResumeTimer(id);
      autoResumeAttempts.delete(id);
      lastProgressCheckpoint.delete(id);
      activeDownloadItems.delete(id);
      downloadSpeedState.delete(id);
      record.receivedBytes = item.getReceivedBytes() || record.receivedBytes;
      const total = item.getTotalBytes() || 0;
      if (total > 0) record.totalBytes = total;
      record.speedBps = 0;
      record.canResume = false;
      record.updatedAt = Date.now();

      if (state === 'completed') {
        let diskSize = record.receivedBytes;
        try {
          if (record.savePath && fs.existsSync(record.savePath)) {
            diskSize = fs.statSync(record.savePath).size;
          }
        } catch {
          // keep receivedBytes
        }
        const isTruncated =
          diskSize <= 0 || (record.totalBytes > 0 && diskSize < record.totalBytes);
        if (isTruncated) {
          record.receivedBytes = diskSize;
          record.status = 'interrupted';
          record.error = 'Download stopped early before finishing. Click Retry to download the full file.';
        } else {
          record.receivedBytes = Math.max(diskSize, record.totalBytes);
          record.status = 'completed';
          record.error = '';
        }
      } else if (state === 'cancelled') {
        record.status = 'cancelled';
        record.error = '';
      } else {
        record.status = 'failed';
        record.error = 'Download failed. Please retry or try another server.';
      }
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
