'use strict';
const {spawn, execFileSync} = require('node:child_process');
const {existsSync} = require('node:fs');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {start, chooseNetwork} = require('./server.cjs');

const keys = ['LeftShoulder','West','North','East','South','RightShoulder',
  'LeftStickClick','RightStickClick','Back','Start','Guide'];
const directions = ['DpadUp','DpadDown','DpadLeft','DpadRight'];
const gameController = 'game-controller-compatible';
const dualSense = 'dual-sense-compatible';

function isPublishedLine(line) {
  return !line.includes('error[') &&
    /GameControllerCompatible|game-controller-compatible|DualSenseCompatible|dual-sense-compatible/.test(line);
}

function frame(input) {
  const [LeftStickX, LeftStickY, RightStickX, RightStickY, LeftTrigger, RightTrigger, mask, hat,
    gx, gy, gz, ax, ay, az] = input;
  const value = {
    axes: {LeftStickX, LeftStickY, RightStickX, RightStickY, LeftTrigger, RightTrigger},
    dpad: directions.filter((_, index) => hat & (1 << index)),
    buttons: keys.filter((_, index) => mask & (1 << index))
  };
  if (input.length === 14) {
    value.motion = {gyro: {x:gx, y:gy, z:gz}, accel: {x:ax, y:ay, z:az}};
  }
  return JSON.stringify(value) + '\n';
}

function macAppPath() {
  return process.env.POCKETPAD_OJD_APP || '/Applications/OpenJoystickDriver.app';
}

function macBinaryPath() {
  return join(macAppPath(), 'Contents/MacOS/OpenJoystickDriver');
}

function createMacSlotOutput({profile = dualSense, timeout = 8000, onLine, onUnexpectedExit} = {}) {
  if (![dualSense, gameController].includes(profile)) throw Error('不支持的虚拟手柄 profile');
  const feed = spawn(macBinaryPath(), ['virtual','feed','--as',profile],
    {argv0:'ojd', stdio:['pipe','ignore','pipe']});
  let closing = false;
  let published = false;
  let permissionDenied = false;
  let inputLength = 8;
  const {promise:ready, resolve, reject} = Promise.withResolvers();
  ready.catch(() => {});
  const deadline = setTimeout(() => fail('timeout', '等待虚拟手柄超时'), timeout);

  function close() {
    if (closing) return;
    closing = true;
    clearTimeout(deadline);
    if (!published) reject(Error('虚拟手柄已关闭'));
    if (!feed.stdin.destroyed) feed.stdin.end(frame(Array(inputLength).fill(0)));
    const timer = setTimeout(() => feed.kill('SIGKILL'), 2000);
    timer.unref();
    feed.once('close', () => clearTimeout(timer));
  }
  function fail(reason, message) {
    if (closing) return;
    const error = Object.assign(Error(message), {
      reason: permissionDenied ? 'input_monitoring_denied' : reason,
    });
    if (!published) reject(error);
    close();
    if (published) onUnexpectedExit?.(error);
  }

  const lines = createInterface({input:feed.stderr});
  lines.on('line', line => {
    onLine?.(line);
    if (line.includes('E2006') || line.includes('Input Monitoring')) permissionDenied = true;
    if (closing || published || !isPublishedLine(line)) return;
    published = true;
    clearTimeout(deadline);
    resolve();
  });
  feed.on('error', err => fail(published ? 'process_error' : 'spawn_error', err.message));
  feed.stdin.on('error', err => fail('process_error', err.message));
  feed.on('exit', (code, signal) => fail(published ? 'exited' : 'exit_early', String(signal || code)));
  return {
    ready,
    send(input) {
      if (closing || feed.stdin.destroyed) return;
      inputLength = input.length;
      if (!feed.stdin.write(frame(input))) queueMicrotask(() => fail('process_error', '输出积压'));
    },
    close,
  };
}

function option(args, key) {
  if (!args.includes(key)) return;
  const value = args[args.indexOf(key) + 1];
  if (!value || value.startsWith('--')) throw Error(key + ' 需要参数');
  return value;
}

async function launch(args = process.argv.slice(2)) {
  if (process.platform !== 'darwin') throw Error('需要 macOS');
  const maxPlayers = Number(option(args, '--players') ?? 1);
  if (![1,2,3,4].includes(maxPlayers)) throw Error('--players 需要 1 至 4 的整数');
  const requestedProfile = option(args, '--profile');
  const profile = requestedProfile ?? (maxPlayers > 1 ? dualSense : gameController);
  if (![dualSense, gameController].includes(profile)) throw Error('不支持的虚拟手柄 profile');
  const ip = chooseNetwork(option(args, '--ip')).address;
  const options = {
    ip, maxPlayers, port:Number(option(args,'--port') ?? 8865),
    open:!args.includes('--no-open'), https:args.includes('--https'),
  };

  const app = macAppPath();
  const binary = macBinaryPath();
  if (!existsSync(binary)) throw Error('找不到 OpenJoystickDriver，请查看 MACOS_TEST_RECOVERY.md');
  execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict','-R=anchor apple generic and certificate leaf[subject.OU] = "9PQP6CDMQT" and identifier "com.openjoystickdriver"',app], {timeout:10000});
  execFileSync(binary, ['service','start'], {argv0:'ojd', timeout:10000, stdio:'inherit'});

  let appServer, output, stopping = false;
  function stop() {
    stopping = true;
    if (appServer) appServer.stop();
    else output?.close();
  }
  function createOutput(slotProfile, onUnexpectedExit) {
    return createMacSlotOutput({
      profile:slotProfile, timeout:10000, onLine:line => console.error(line), onUnexpectedExit,
    });
  }
  async function outputFactory() {
    const slotOutput = createOutput(requestedProfile ?? dualSense, error => {
      console.error('虚拟手柄输出中断', error.message);
    });
    await slotOutput.ready;
    return slotOutput;
  }
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  try {
    if (maxPlayers === 1) {
      output = createOutput(profile, error => {
        console.error('虚拟手柄输出中断', error.message);
        process.exitCode = 1;
        stop();
      });
      await output.ready;
    }
    if (stopping) return;
    appServer = start({...options, output, outputFactory});
    appServer.mobile.once('listening',()=>process.send?.('ready'));
  } catch (error) {
    if (!stopping) {
      stop();
      throw error;
    }
  }
}

if (require.main === module) {
  launch().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = {frame, isPublishedLine, createMacSlotOutput, macAppPath, macBinaryPath};
