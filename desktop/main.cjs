const { app, BrowserWindow, dialog, Menu, shell, session } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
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

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = address && typeof address === 'object' ? address.port : 3000;
      srv.close(() => resolve(port));
    });
  });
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
    stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-2000);
  });

  child.on('exit', (code) => {
    if (!isQuitting && code && code !== 0 && !mainWindow?.isVisible()) {
      console.error('Embedded server exited early:', code, stderrBuf);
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
      sandbox: true,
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
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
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
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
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
    autoHideMenuBar: true,
    backgroundColor: '#050711',
    title: 'MovieStream BD',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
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

  win.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    win.show();
    win.focus();
  });

  win.on('closed', () => {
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

app.whenReady().then(async () => {
  buildAppMenu();
  createSplashWindow();

  // Allow video playback without requiring a click for HLS streams
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

  // Ensure standard browser downloads save cleanly to the Windows Downloads folder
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
