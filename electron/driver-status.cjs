'use strict';

const { spawn, execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const readline = require('node:readline');
const { frame, isPublishedLine } = require('../mac-pad.cjs');
const winPad = require('../win-pad.cjs');

const OJD_INSTALL_URL = 'https://github.com/openjoystickdriver/OpenJoystickDriver/releases';
const MAC_PRIVACY_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent';

function macAppPath() {
  return process.env.POCKETPAD_OJD_APP || '/Applications/OpenJoystickDriver.app';
}

function macBinaryPath() {
  return join(macAppPath(), 'Contents/MacOS/OpenJoystickDriver');
}

function detectMacStatus() {
  const app = macAppPath();
  const binary = macBinaryPath();
  if (!existsSync(binary)) {
    return {
      ok: false,
      active: false,
      platform: 'darwin',
      driver: 'OpenJoystickDriver',
      reason: 'driver_missing',
      message: '未检测到 OpenJoystickDriver.app（当前为仅监控模式）',
      guidance:
        '请安装 OpenJoystickDriver.app 到 /Applications，并授予“输入监控”权限后点击“重新检测”。',
      installUrl: OJD_INSTALL_URL,
      settingsUrl: MAC_PRIVACY_URL,
    };
  }
  try {
    execFileSync(
      '/usr/bin/codesign',
      [
        '--verify',
        '--deep',
        '--strict',
        '-R=anchor apple generic and certificate leaf[subject.OU] = "9PQP6CDMQT" and identifier "com.openjoystickdriver"',
        app,
      ],
      { timeout: 8000, stdio: 'ignore' }
    );
  } catch {
    return {
      ok: false,
      active: false,
      platform: 'darwin',
      driver: 'OpenJoystickDriver',
      reason: 'codesign_failed',
      message: 'OpenJoystickDriver 签名校验未通过（当前为仅监控模式）',
      guidance: '请重新下载官方签名的 OpenJoystickDriver.app 并安装到 /Applications。',
      installUrl: OJD_INSTALL_URL,
      settingsUrl: MAC_PRIVACY_URL,
    };
  }
  return {
    ok: true,
    active: false,
    platform: 'darwin',
    driver: 'OpenJoystickDriver',
    reason: null,
    message: 'OpenJoystickDriver 已安装，准备就绪',
    guidance: null,
    installUrl: OJD_INSTALL_URL,
    settingsUrl: MAC_PRIVACY_URL,
  };
}

function detectDriverStatus() {
  if (process.platform === 'darwin') {
    return detectMacStatus();
  }
  if (process.platform === 'win32') {
    const res = winPad.checkDriver();
    return {
      ok: Boolean(res.ok),
      active: false,
      platform: 'win32',
      driver: 'ViGEmBus',
      reason: res.reason || null,
      message: res.ok
        ? 'ViGEmBus 驱动已就绪'
        : res.message || '未检测到 ViGEmBus 驱动（当前为仅监控模式）',
      guidance: res.ok
        ? null
        : res.guidance || '请下载并安装 ViGEmBus 驱动后点击“重新检测”。',
      installUrl: res.installUrl || winPad.VIGEM_INSTALL_URL,
      settingsUrl: null,
    };
  }
  return {
    ok: false,
    active: false,
    platform: process.platform,
    driver: 'none',
    reason: 'unsupported_platform',
    message: '当前平台仅支持实时输入监控',
    guidance: null,
    installUrl: null,
    settingsUrl: null,
  };
}

function attachMacOutput({ onUnexpectedExit } = {}) {
  const precheck = detectMacStatus();
  if (!precheck.ok) {
    return Promise.resolve({ ok: false, output: null, status: precheck });
  }

  const binary = macBinaryPath();
  try {
    execFileSync(binary, ['service', 'start'], {
      argv0: 'ojd',
      timeout: 8000,
      stdio: 'ignore',
    });
  } catch (err) {
    return Promise.resolve({
      ok: false,
      output: null,
      status: {
        ...precheck,
        ok: false,
        active: false,
        reason: 'service_start_failed',
        message: 'OpenJoystickDriver 服务启动失败（当前为仅监控模式）',
        guidance: `请检查 OpenJoystickDriver 权限或运行状态（${err.message}）。`,
      },
    });
  }

  return new Promise(resolve => {
    const feed = spawn(binary, ['virtual', 'feed', '--as', 'game-controller-compatible'], {
      argv0: 'ojd',
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let settled = false;
    let closing = false;
    let permissionDenied = false;
    const lines = readline.createInterface({ input: feed.stderr });

    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(result);
    };

    const output = {
      send(input) {
        if (closing || feed.killed || feed.stdin.destroyed) return;
        try {
          feed.stdin.write(frame(input));
        } catch {
          // Ignore write errors during teardown
        }
      },
      close() {
        if (closing) return;
        closing = true;
        clearTimeout(deadline);
        try {
          if (!feed.stdin.destroyed) {
            feed.stdin.end(frame(Array(8).fill(0)));
          }
        } catch {
          // Ignore close errors
        }
        const timer = setTimeout(() => {
          try {
            feed.kill('SIGKILL');
          } catch {
            // Ignore
          }
        }, 2000);
        timer.unref();
        feed.once('close', () => clearTimeout(timer));
      },
    };

    const deadline = setTimeout(() => {
      output.close();
      finish({
        ok: false,
        output: null,
        status: {
          ...precheck,
          ok: false,
          active: false,
          reason: permissionDenied ? 'input_monitoring_denied' : 'timeout',
          message: permissionDenied
            ? '需要授予“输入监控”权限（当前为仅监控模式）'
            : '虚拟手柄启动超时（当前为仅监控模式）',
          guidance: permissionDenied
            ? '请在“系统设置 → 隐私与安全性 → 输入监控”中启用 OpenJoystickDriver，然后点击“重新检测”。'
            : '请确认 OpenJoystickDriver 服务正常后点击“重新检测”。',
        },
      });
    }, 8000);

    lines.on('line', line => {
      if (line.includes('E2006') || line.includes('Input Monitoring')) {
        permissionDenied = true;
      }
      if (!settled && isPublishedLine(line)) {
        finish({
          ok: true,
          output,
          status: {
            ...precheck,
            ok: true,
            active: true,
            reason: null,
            message: '虚拟手柄输出已启用（OpenJoystickDriver）',
            guidance: null,
          },
        });
      }
    });

    feed.on('error', err => {
      if (!settled) {
        finish({
          ok: false,
          output: null,
          status: {
            ...precheck,
            ok: false,
            active: false,
            reason: 'spawn_error',
            message: `虚拟手柄启动失败：${err.message}`,
            guidance: '请检查 OpenJoystickDriver 安装是否完整。',
          },
        });
      } else if (!closing) {
        onUnexpectedExit?.({
          ...precheck,
          ok: false,
          active: false,
          reason: 'process_error',
          message: `虚拟手柄输出中断（已切换为仅监控模式）`,
          guidance: '请检查 OpenJoystickDriver 后点击“重新检测”。',
        });
      }
    });

    feed.on('exit', (code, signal) => {
      if (!settled) {
        finish({
          ok: false,
          output: null,
          status: {
            ...precheck,
            ok: false,
            active: false,
            reason: permissionDenied ? 'input_monitoring_denied' : 'exit_early',
            message: permissionDenied
              ? '需要授予“输入监控”权限（当前为仅监控模式）'
              : `虚拟手柄进程退出（${signal || code}），已切换为仅监控模式`,
            guidance: permissionDenied
              ? '请在“系统设置 → 隐私与安全性 → 输入监控”中启用 OpenJoystickDriver，然后点击“重新检测”。'
              : '请检查 OpenJoystickDriver 权限与服务状态后点击“重新检测”。',
          },
        });
      } else if (!closing) {
        onUnexpectedExit?.({
          ...precheck,
          ok: false,
          active: false,
          reason: 'exited',
          message: `虚拟手柄输出中断（${signal || code}），已切换为仅监控模式`,
          guidance: '请检查 OpenJoystickDriver 后点击“重新检测”。',
        });
      }
    });
  });
}

async function attachWindowsOutput({ onUnexpectedExit } = {}) {
  const precheck = detectDriverStatus();
  if (!precheck.ok) {
    return { ok: false, output: null, status: precheck };
  }
  try {
    const rawOutput = await winPad.createOutput({
      onError: err => {
        onUnexpectedExit?.({
          ...precheck,
          ok: false,
          active: false,
          reason: 'helper_error',
          message: `虚拟手柄输出中断：${err?.message || '未知错误'}（已切换为仅监控模式）`,
          guidance: precheck.guidance || '请确认 ViGEmBus 驱动正常后点击“重新检测”。',
        });
      },
      onExit: (code, signal) => {
        onUnexpectedExit?.({
          ...precheck,
          ok: false,
          active: false,
          reason: 'helper_exited',
          message: `虚拟手柄进程退出（${signal || code}），已切换为仅监控模式`,
          guidance: '请确认 ViGEmBus 驱动正常后点击“重新检测”。',
        });
      },
    });
    const output = {
      send(input) {
        rawOutput.send(input);
      },
      close() {
        rawOutput.close();
      },
    };
    return {
      ok: true,
      output,
      status: {
        ...precheck,
        ok: true,
        active: true,
        reason: null,
        message: '虚拟手柄输出已启用（Xbox 360 / ViGEmBus）',
        guidance: null,
      },
    };
  } catch (err) {
    return {
      ok: false,
      output: null,
      status: {
        ...precheck,
        ok: false,
        active: false,
        reason: 'attach_failed',
        message: `无法连接 ViGEmBus 虚拟手柄：${err.message}`,
        guidance: '请确认已安装 ViGEmBus 驱动后点击“重新检测”。',
      },
    };
  }
}

async function attachDriverOutput(options = {}) {
  if (process.platform === 'darwin') {
    return attachMacOutput(options);
  }
  if (process.platform === 'win32') {
    return attachWindowsOutput(options);
  }
  return { ok: false, output: null, status: detectDriverStatus() };
}

module.exports = {
  detectDriverStatus,
  attachDriverOutput,
  OJD_INSTALL_URL,
  MAC_PRIVACY_URL,
};
