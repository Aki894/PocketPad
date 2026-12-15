'use strict';
const { spawn, execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const readline = require('node:readline');
const { start, chooseNetwork } = require('./server.cjs');

const keys = [
  'LeftShoulder',
  'West',
  'North',
  'East',
  'South',
  'RightShoulder',
  'LeftStickClick',
  'RightStickClick',
  'Back',
  'Start',
  'Guide',
];
const directions = ['DpadUp', 'DpadDown', 'DpadLeft', 'DpadRight'];
const VIGEM_INSTALL_URL = 'https://github.com/nefarius/ViGEmBus/releases';
const VIGEM_GUIDANCE =
  '请下载并安装 ViGEmBus 驱动（ViGEmBusSetup_x64.msi）：' + VIGEM_INSTALL_URL;

function toInt16(value) {
  const num = Number.isFinite(value) ? value : 0;
  const clamped = Math.max(-1, Math.min(1, num));
  const scaled = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  return scaled === 0 ? 0 : scaled;
}

function toByte(value) {
  const num = Number.isFinite(value) ? value : 0;
  const clamped = Math.max(0, Math.min(1, num));
  return Math.round(clamped * 255);
}

/**
 * Convert 8-element PocketPad input array [lx, ly, rx, ry, lt, rt, mask, hat]
 * into a newline-delimited JSON frame for win-pad-helper.exe.
 * Phone/server +Y is down; Xbox 360 +Y is up, so ly and ry are inverted.
 */
function frame(input = []) {
  const [
    lx = 0,
    ly = 0,
    rx = 0,
    ry = 0,
    lt = 0,
    rt = 0,
    rawMask = 0,
    rawHat = 0,
  ] = Array.isArray(input) ? input : [];

  const mask = Number.isInteger(rawMask) ? rawMask & 0x7ff : 0;
  const hat = Number.isInteger(rawHat) ? rawHat & 0x0f : 0;

  return (
    JSON.stringify({
      axes: {
        lx: toInt16(lx),
        ly: toInt16(-ly),
        rx: toInt16(rx),
        ry: toInt16(-ry),
        lt: toByte(lt),
        rt: toByte(rt),
      },
      dpad: directions.filter((_, index) => (hat & (1 << index)) !== 0),
      buttons: keys.filter((_, index) => (mask & (1 << index)) !== 0),
    }) + '\n'
  );
}

function resolveHelperPath(customPath, existsFn = existsSync) {
  if (customPath) return customPath;
  if (process.env.POCKETPAD_WIN_HELPER) return process.env.POCKETPAD_WIN_HELPER;

  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(join(process.resourcesPath, 'win-pad-helper.exe'));
    candidates.push(join(process.resourcesPath, 'native', 'win-pad', 'out', 'win-pad-helper.exe'));
  }
  const localPath = join(__dirname, 'native', 'win-pad', 'out', 'win-pad-helper.exe');
  candidates.push(localPath);

  for (const candidate of candidates) {
    if (existsFn(candidate)) return candidate;
  }
  return candidates[0] || localPath;
}

function parseJsonLine(text) {
  if (!text) return null;
  const lines = String(text)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    try {
      return JSON.parse(line);
    } catch {
      // Ignore non-JSON lines.
    }
  }
  return null;
}

function checkDriver(options = {}) {
  const platform = options.platform ?? process.platform;
  const existsFn = options.existsSyncFn ?? existsSync;
  const execFn = options.execFileSyncFn ?? execFileSync;
  const helperPath = resolveHelperPath(options.helperPath, existsFn);
  const helperExists = existsFn(helperPath);

  if (platform !== 'win32') {
    return {
      ok: false,
      platform,
      driver: 'ViGEmBus',
      helperPath,
      helperExists,
      reason: 'not_windows',
      message: 'ViGEmBus 仅支持 Windows 平台',
      guidance: null,
      installUrl: VIGEM_INSTALL_URL,
      raw: null,
    };
  }

  if (!helperExists) {
    return {
      ok: false,
      platform,
      driver: 'ViGEmBus',
      helperPath,
      helperExists: false,
      reason: 'helper_missing',
      message: `找不到 Windows 手柄桥接程序：${helperPath}`,
      guidance: '请先构建 win-pad-helper.exe，或重新安装完整的 PocketPad Windows 安装包。',
      installUrl: VIGEM_INSTALL_URL,
      raw: null,
    };
  }

  try {
    const stdout = execFn(helperPath, ['--check'], {
      timeout: 5000,
      encoding: 'utf8',
      windowsHide: true,
    });
    const raw = parseJsonLine(stdout);
    if (raw && raw.ready === true) {
      return {
        ok: true,
        platform,
        driver: 'ViGEmBus',
        helperPath,
        helperExists: true,
        reason: null,
        message: 'ViGEmBus 驱动已就绪（Xbox 360 虚拟手柄）',
        guidance: null,
        installUrl: VIGEM_INSTALL_URL,
        raw,
      };
    }
    return {
      ok: false,
      platform,
      driver: 'ViGEmBus',
      helperPath,
      helperExists: true,
      reason: raw?.reason || 'driver_missing',
      message: raw?.error || '未检测到 ViGEmBus 虚拟手柄驱动',
      guidance: VIGEM_GUIDANCE,
      installUrl: VIGEM_INSTALL_URL,
      raw,
    };
  } catch (error) {
    const raw = parseJsonLine(error?.stdout) || parseJsonLine(error?.stderr);
    const reason = raw?.reason || 'driver_missing';
    return {
      ok: false,
      platform,
      driver: 'ViGEmBus',
      helperPath,
      helperExists: true,
      reason,
      message: raw?.error || error?.message || 'ViGEmBus 驱动检测失败',
      guidance: VIGEM_GUIDANCE,
      installUrl: VIGEM_INSTALL_URL,
      raw,
    };
  }
}

function createOutput(options = {}) {
  const spawnFn = options.spawnFn ?? spawn;
  const existsFn = options.existsSyncFn ?? existsSync;
  const timeoutMs = options.timeoutMs ?? 10000;
  const helperPath = resolveHelperPath(options.helperPath, existsFn);

  if (!options.spawnFn && !existsFn(helperPath)) {
    return Promise.reject(new Error(`找不到 win-pad-helper.exe (${helperPath})`));
  }

  return new Promise((resolve, reject) => {
    const child = spawnFn(helperPath, ['--feed'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let settled = false;
    let closing = false;
    let exited = false;
    let closePromise = null;
    let stderrText = '';

    const deadline = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // Ignore kill error on timeout.
      }
      reject(new Error('等待 Xbox 360 虚拟手柄就绪超时'));
    }, timeoutMs);
    deadline.unref?.();

    const fail = err => {
      clearTimeout(deadline);
      const error = err instanceof Error ? err : new Error(String(err));
      if (!settled) {
        settled = true;
        reject(error);
        return;
      }
      if (!closing) {
        options.onError?.(error);
      }
    };

    child.on('error', fail);
    child.stdin?.on('error', err => {
      if (!closing) fail(err);
    });
    child.stderr?.on('data', chunk => {
      stderrText += String(chunk);
    });

    child.on('exit', (code, signal) => {
      exited = true;
      if (!settled) {
        const parsed = parseJsonLine(stderrText);
        const detail = parsed?.error || stderrText.trim() || String(signal ?? code ?? 'unknown');
        fail(new Error(`win-pad-helper 退出: ${detail}`));
      } else if (!closing) {
        fail(new Error(`虚拟手柄输出中断 (${signal ?? code})`));
      }
    });
    child.on('close', () => {
      exited = true;
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      const msg = parseJsonLine(line);
      if (settled || !msg) return;
      if (msg.ready === true) {
        settled = true;
        clearTimeout(deadline);

        const output = {
          child,
          send(input) {
            if (closing || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return;
            try {
              child.stdin.write(frame(input));
            } catch (err) {
              if (!closing) options.onError?.(err);
            }
          },
          close() {
            if (closePromise) return closePromise;
            closing = true;
            if (exited) {
              try {
                if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
                  child.stdin.end();
                }
              } catch {
                // Ignore stdin end errors after exit.
              }
              closePromise = Promise.resolve();
              return closePromise;
            }
            closePromise = new Promise(done => {
              const killTimer = setTimeout(() => {
                try {
                  child.kill('SIGKILL');
                } catch {
                  // Ignore kill errors.
                }
                done();
              }, 2500);
              killTimer.unref?.();

              child.once('close', () => {
                clearTimeout(killTimer);
                done();
              });

              try {
                if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
                  child.stdin.end(frame(Array(8).fill(0)));
                } else {
                  child.kill();
                }
              } catch {
                try {
                  child.kill();
                } catch {
                  clearTimeout(killTimer);
                  done();
                }
              }
            });
            return closePromise;
          },
        };

        resolve(output);
      }
    });
  });
}

function option(args, key) {
  if (!args.includes(key)) return;
  const value = args[args.indexOf(key) + 1];
  if (!value) throw Error(key + ' 需要参数');
  return value;
}

async function launch(args = process.argv.slice(2)) {
  if (process.platform !== 'win32') {
    throw Error('需要 Windows');
  }
  const status = checkDriver();
  if (!status.ok) {
    throw Error(status.guidance ? `${status.message}\n${status.guidance}` : status.message);
  }
  const ip = chooseNetwork(option(args, '--ip')).address;
  let appServer = null;
  let stopping = false;

  const output = await createOutput({
    onError(error) {
      if (stopping) return;
      console.error('虚拟手柄输出中断', error.message);
      process.exitCode = 1;
      stop();
    },
  });

  function stop() {
    if (stopping) return;
    stopping = true;
    if (appServer) appServer.stop();
    else output.close();
  }

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  appServer = start({
    ip,
    port: Number(option(args, '--port') ?? 8865),
    open: !args.includes('--no-open'),
    output,
  });
  appServer.mobile.once('listening', () => process.send?.('ready'));
  return { appServer, output, stop };
}

if (require.main === module) {
  launch().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  frame,
  checkDriver,
  createOutput,
  launch,
  resolveHelperPath,
  VIGEM_INSTALL_URL,
};
