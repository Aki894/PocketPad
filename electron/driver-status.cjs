'use strict';

const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { createMacSlotOutput, macAppPath, macBinaryPath } = require('../mac-pad.cjs');
const winPad = require('../win-pad.cjs');

const OJD_INSTALL_URL = 'https://github.com/openjoystickdriver/OpenJoystickDriver/releases';
const MAC_PRIVACY_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent';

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

function startMacService() {
  execFileSync(macBinaryPath(), ['service', 'start'], {
    argv0: 'ojd',
    timeout: 8000,
    stdio: 'ignore',
  });
}

async function attachMacOutput({ onUnexpectedExit } = {}) {
  const precheck = detectMacStatus();
  if (!precheck.ok) return { ok: false, output: null, status: precheck };

  try {
    startMacService();
  } catch (err) {
    return {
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
    };
  }

  try {
    const output = createMacSlotOutput({
      profile: 'game-controller-compatible',
      onUnexpectedExit: err => onUnexpectedExit?.({
        ...precheck,
        ok: false,
        active: false,
        reason: err.reason,
        message: `虚拟手柄输出中断（${err.message}），已切换为仅监控模式`,
        guidance: '请检查 OpenJoystickDriver 后点击“重新检测”。',
      }),
    });
    await output.ready;
    return {
      ok: true,
      output,
      status: {
        ...precheck,
        active: true,
        reason: null,
        message: '虚拟手柄输出已启用（OpenJoystickDriver）',
        guidance: null,
      },
    };
  } catch (err) {
    const permissionDenied = err.reason === 'input_monitoring_denied';
    return {
      ok: false,
      output: null,
      status: {
        ...precheck,
        ok: false,
        active: false,
        reason: err.reason || 'spawn_error',
        message: permissionDenied
          ? '需要授予“输入监控”权限（当前为仅监控模式）'
          : `虚拟手柄启动失败：${err.message}（当前为仅监控模式）`,
        guidance: permissionDenied
          ? '请在“系统设置 → 隐私与安全性 → 输入监控”中启用 OpenJoystickDriver，然后点击“重新检测”。'
          : '请检查 OpenJoystickDriver 权限与服务状态后点击“重新检测”。',
      },
    };
  }
}

function createMacSlotOutputFactory() {
  let serviceStarted = false;
  return async () => {
    if (!serviceStarted) {
      const status = detectMacStatus();
      if (!status.ok) throw Error(status.message);
      startMacService();
      serviceStarted = true;
    }
    const output = createMacSlotOutput();
    try {
      await output.ready;
      return output;
    } catch (error) {
      if (error.reason === 'input_monitoring_denied') throw error;
      const fallback = createMacSlotOutput({ profile: 'game-controller-compatible' });
      await fallback.ready;
      return fallback;
    }
  };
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
  createMacSlotOutputFactory,
  OJD_INSTALL_URL,
  MAC_PRIVACY_URL,
};
