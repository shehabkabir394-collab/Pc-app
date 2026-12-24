const { app, BrowserWindow, dialog, ipcMain, Menu, shell, session } = require('electron');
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
  // Force X11/XWayland + pure CPU compositing on Linux.
  // Electron 35's native Wayland backend + disableHardwareAcceleration() or GPU rasterization/zero-copy
  // causes blank/invisible-text windows and broken maximize/fullscreen on many Linux desktops.
  app.commandLine.appendSwitch('ozone-platform', 'x11');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  app.commandLine.appendSwitch('disable-dev-shm-usage');
  if (process.env.MSBD_SANDBOX !== '1') {
    app.commandLine.appendSwitch('no-sandbox');
  }
  if (process.env.MSBD_ENABLE_GPU !== '1') {
    app.disableHardwareAcceleration();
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

app.whenReady().then(async () => {
  buildAppMenu();
  createSplashWindow();

  registerUpdateIpc();

  // Ensure standard browser downloads save cleanly to the Windows/Linux Downloads folder
  session.defaultSession.on('will-download', (_event, item) => {
    const downloadsDir = app.getPath('downloads');
    const safeName = path.basename(item.getFilename() || 'MovieStreamBD-video.mp4');
    item.setSavePath(path.join(downloadsDir, safeName));
  });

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
  stopEmbeddedServer();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  stopEmbeddedServer();
  app.quit();
});
