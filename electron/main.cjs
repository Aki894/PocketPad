'use strict';

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { join } = require('node:path');
const { start } = require('../server.cjs');
const { detectDriverStatus, attachDriverOutput } = require('./driver-status.cjs');

let mainWindow = null;
let appServer = null;
let driverOutput = null;
let driverStatus = detectDriverStatus();
let recheckInFlight = null;
let shuttingDown = false;

const ALLOWED_EXTERNAL_PREFIXES = [
  'https://github.com/openjoystickdriver/',
  'https://github.com/nefarius/ViGEmBus',
  'x-apple.systempreferences:',
];

function isAllowedExternalUrl(url) {
  return (
    typeof url === 'string' &&
    ALLOWED_EXTERNAL_PREFIXES.some(prefix => url.startsWith(prefix))
  );
}

function closeDriverOutput() {
  if (!driverOutput) return;
  const current = driverOutput;
  driverOutput = null;
  try {
    current.close();
  } catch {
    // Ignore errors during teardown
  }
}

function shutdownAll() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (appServer) {
    try {
      appServer.stop();
    } catch {
      // Ignore
    }
    appServer = null;
  }
  closeDriverOutput();
}

async function recheckAndAttachDriver() {
  if (recheckInFlight) return recheckInFlight;
  recheckInFlight = (async () => {
    closeDriverOutput();
    const result = await attachDriverOutput({
      onUnexpectedExit: failedStatus => {
        driverOutput = null;
        driverStatus = failedStatus;
        appServer?.setOutput?.(null, failedStatus);
      },
    });
    driverOutput = result.output || null;
    driverStatus = result.status;
    appServer?.setOutput?.(driverOutput, driverStatus);
    return driverStatus;
  })();

  try {
    return await recheckInFlight;
  } finally {
    recheckInFlight = null;
  }
}

function networkErrorHtml(message) {
  const safe = String(message || '未知网络错误')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  return (
    'data:text/html;charset=utf-8,' +
    encodeURIComponent(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>PocketPad · 网络未就绪</title>
<style>
  :root{color-scheme:dark;--mint:#8ce3c6;--line:#303438;--dim:#a1a8ae;font:16px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#edf0f2;background:#0c0e10}
  body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}
  .card{max-width:540px;background:#141719;border:1px solid var(--line);border-radius:24px;padding:32px}
  h1{margin:0 0 12px;font-size:24px}
  p{margin:0 0 18px;color:var(--dim);line-height:1.6;word-break:break-word}
  button{font:inherit;font-weight:600;border:1px solid #393e42;background:var(--mint);color:#12221e;border-radius:10px;padding:11px 18px;cursor:pointer}
</style></head>
<body><div class="card">
  <h1>无法启动局域网服务</h1>
  <p>${safe}</p>
  <button onclick="window.pocketpad?.retryStart?.()">重新检测网络</button>
</div></body></html>`)
  );
}

async function startBackendAndLoad() {
  if (appServer) return;
  const port = Number(process.env.POCKETPAD_PORT || 8765);
  const ip = process.env.POCKETPAD_IP || undefined;

  const attached = await attachDriverOutput({
    onUnexpectedExit: failedStatus => {
      driverOutput = null;
      driverStatus = failedStatus;
      appServer?.setOutput?.(null, failedStatus);
    },
  });
  driverOutput = attached.output || null;
  driverStatus = attached.status;

  try {
    appServer = start({
      ip,
      port,
      open: false,
      output: driverOutput,
      driverStatus,
      onDriverRecheck: recheckAndAttachDriver,
    });
  } catch (err) {
    closeDriverOutput();
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(networkErrorHtml(err.message));
    }
    return;
  }

  appServer.mobile.once('listening', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (process.env.POCKETPAD_SCREENSHOT_PATH) {
        const outPath = process.env.POCKETPAD_SCREENSHOT_PATH;
        mainWindow.webContents.once('did-finish-load', () => {
          setTimeout(async () => {
            try {
              if (mainWindow && !mainWindow.isDestroyed()) {
                const img = await mainWindow.webContents.capturePage();
                require('node:fs').writeFileSync(outPath, img.toPNG());
              }
            } finally {
              app.quit();
            }
          }, 800);
        });
      }
      mainWindow.loadURL(appServer.screen);
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1160,
    height: 760,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#0c0e10',
    title: 'PocketPad',
    icon: join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName('PocketPad');

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  ipcMain.handle('pocketpad:recheck-driver', () => recheckAndAttachDriver());
  ipcMain.handle('pocketpad:open-external', (_event, url) => {
    if (!isAllowedExternalUrl(url)) return false;
    return shell.openExternal(url).then(() => true, () => false);
  });
  ipcMain.handle('pocketpad:retry-start', async () => {
    await startBackendAndLoad();
    return Boolean(appServer);
  });

  app.whenReady().then(async () => {
    createWindow();
    await startBackendAndLoad();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        if (appServer) mainWindow.loadURL(appServer.screen);
        else startBackendAndLoad();
      }
    });
  });

  app.on('before-quit', () => {
    shutdownAll();
  });

  app.on('window-all-closed', () => {
    shutdownAll();
    app.quit();
  });

  process.once('SIGINT', () => {
    shutdownAll();
    app.quit();
  });
  process.once('SIGTERM', () => {
    shutdownAll();
    app.quit();
  });
}
