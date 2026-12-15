'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { join } = require('node:path');
const {
  frame,
  checkDriver,
  createOutput,
  resolveHelperPath,
  VIGEM_INSTALL_URL,
} = require('./win-pad.cjs');

function parseFrame(input) {
  const raw = frame(input);
  assert.equal(raw.endsWith('\n'), true);
  return JSON.parse(raw);
}

function createMockChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = signal => {
    child.killed = signal || 'SIGTERM';
    queueMicrotask(() => child.emit('close', null, child.killed));
  };
  return child;
}

test('frame() converts neutral input to zeroed Xbox 360 frame', () => {
  const parsed = parseFrame([0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(parsed, {
    axes: { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 },
    dpad: [],
    buttons: [],
  });
});

test('frame() applies Xbox 360 axis scaling and Y-axis inversion', () => {
  // Phone/server +Y is down; Xbox 360 +Y is up.
  const downRight = parseFrame([1, 1, -1, -1, 0, 0, 0, 0]);
  assert.deepEqual(downRight.axes, {
    lx: 32767,
    ly: -32768,
    rx: -32768,
    ry: 32767,
    lt: 0,
    rt: 0,
  });

  const clamped = parseFrame([2.5, -2.5, NaN, Infinity, 1.5, -0.5, 0, 0]);
  assert.deepEqual(clamped.axes, {
    lx: 32767,
    ly: 32767,
    rx: 0,
    ry: 0,
    lt: 255,
    rt: 0,
  });
});

test('frame() scales triggers LT and RT to 0..255', () => {
  const half = parseFrame([0, 0, 0, 0, 0.5, 1, 0, 0]);
  assert.equal(half.axes.lt, 128);
  assert.equal(half.axes.rt, 255);
});

test('frame() maps all 11 buttons individually and combined', () => {
  const expectedButtons = [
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

  expectedButtons.forEach((name, bit) => {
    const parsed = parseFrame([0, 0, 0, 0, 0, 0, 1 << bit, 0]);
    assert.deepEqual(parsed.buttons, [name]);
  });

  const all = parseFrame([0, 0, 0, 0, 0, 0, 2047, 0]);
  assert.deepEqual(all.buttons, expectedButtons);
});

test('frame() maps all 8 D-pad combinations plus neutral', () => {
  const cases = [
    [0, []],
    [1, ['DpadUp']],
    [2, ['DpadDown']],
    [4, ['DpadLeft']],
    [8, ['DpadRight']],
    [5, ['DpadUp', 'DpadLeft']],
    [6, ['DpadDown', 'DpadLeft']],
    [9, ['DpadUp', 'DpadRight']],
    [10, ['DpadDown', 'DpadRight']],
  ];

  for (const [hat, expected] of cases) {
    const parsed = parseFrame([0, 0, 0, 0, 0, 0, 0, hat]);
    assert.deepEqual(parsed.dpad, expected);
  }
});

test('resolveHelperPath() checks packaged Electron resourcesPath and local out/', () => {
  const originalResourcesPath = process.resourcesPath;
  try {
    Object.defineProperty(process, 'resourcesPath', {
      value: '/app/resources',
      configurable: true,
    });
    const packagedTarget = join('/app/resources', 'win-pad-helper.exe');
    assert.equal(
      resolveHelperPath(undefined, p => p === packagedTarget),
      packagedTarget
    );

    const localTarget = join(__dirname, 'native', 'win-pad', 'out', 'win-pad-helper.exe');
    assert.equal(
      resolveHelperPath(undefined, p => p === localTarget),
      localTarget
    );
  } finally {
    Object.defineProperty(process, 'resourcesPath', {
      value: originalResourcesPath,
      configurable: true,
    });
  }
});

test('checkDriver() reports non-windows, missing helper, missing ViGEmBus, and ready states', () => {
  const nonWin = checkDriver({ platform: 'darwin', existsSyncFn: () => false });
  assert.equal(nonWin.ok, false);
  assert.equal(nonWin.reason, 'not_windows');

  const missingHelper = checkDriver({
    platform: 'win32',
    helperPath: 'C:\\missing\\win-pad-helper.exe',
    existsSyncFn: () => false,
  });
  assert.equal(missingHelper.ok, false);
  assert.equal(missingHelper.reason, 'helper_missing');
  assert.ok(missingHelper.guidance);

  const missingDriver = checkDriver({
    platform: 'win32',
    helperPath: 'C:\\app\\win-pad-helper.exe',
    existsSyncFn: () => true,
    execFileSyncFn: () => {
      const err = new Error('exit 1');
      err.stdout = JSON.stringify({
        ready: false,
        driver: 'ViGEmBus',
        reason: 'driver_missing',
        error: 'ViGEmBus not found',
      });
      throw err;
    },
  });
  assert.equal(missingDriver.ok, false);
  assert.equal(missingDriver.reason, 'driver_missing');
  assert.equal(missingDriver.installUrl, VIGEM_INSTALL_URL);
  assert.ok(missingDriver.guidance.includes('ViGEmBus'));

  const ready = checkDriver({
    platform: 'win32',
    helperPath: 'C:\\app\\win-pad-helper.exe',
    existsSyncFn: () => true,
    execFileSyncFn: () =>
      JSON.stringify({ ready: true, driver: 'ViGEmBus', device: 'Xbox 360' }) + '\n',
  });
  assert.equal(ready.ok, true);
  assert.equal(ready.reason, null);
  assert.equal(ready.raw.device, 'Xbox 360');
});

test('createOutput() spawns helper, sends frames, and zeros on close()', async () => {
  const child = createMockChild();
  const written = [];
  child.stdin.on('data', chunk => written.push(chunk.toString('utf8')));

  let spawnArgs;
  const outputPromise = createOutput({
    helperPath: 'C:\\app\\win-pad-helper.exe',
    spawnFn: (cmd, args) => {
      spawnArgs = { cmd, args };
      queueMicrotask(() => {
        child.stdout.write('{"ready":true,"device":"Xbox 360"}\n');
      });
      return child;
    },
  });

  const output = await outputPromise;
  assert.equal(spawnArgs.cmd, 'C:\\app\\win-pad-helper.exe');
  assert.deepEqual(spawnArgs.args, ['--feed']);

  output.send([0.5, -1, 0, 0, 1, 0, 16, 1]);
  await new Promise(r => setTimeout(r, 10));

  const closePromise = output.close();
  child.stdin.on('end', () => {
    child.emit('close', 0, null);
  });
  await closePromise;

  const lines = written
    .join('')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].axes.lx, 16384);
  assert.equal(lines[0].axes.ly, 32767);
  assert.equal(lines[0].axes.lt, 255);
  assert.deepEqual(lines[0].buttons, ['South']);
  assert.deepEqual(lines[0].dpad, ['DpadUp']);

  // Final frame sent on close() must be zeroed neutral.
  assert.deepEqual(lines[1], {
    axes: { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 },
    dpad: [],
    buttons: [],
  });
});

test('createOutput() rejects on early exit and invokes onError on runtime failure', async () => {
  await assert.rejects(
    createOutput({
      helperPath: 'C:\\app\\win-pad-helper.exe',
      spawnFn: () => {
        const child = createMockChild();
        queueMicrotask(() => {
          child.stderr.write('{"ready":false,"reason":"driver_missing","error":"no vigem"}\n');
          child.emit('exit', 1, null);
        });
        return child;
      },
    }),
    /no vigem/
  );

  const errors = [];
  const child = createMockChild();
  const output = await createOutput({
    helperPath: 'C:\\app\\win-pad-helper.exe',
    onError: err => errors.push(err),
    spawnFn: () => {
      queueMicrotask(() => {
        child.stdout.write('{"ready":true,"device":"Xbox 360"}\n');
      });
      return child;
    },
  });

  child.emit('exit', 1, null);
  child.emit('close', 1, null);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /虚拟手柄输出中断/);
  await output.close();
});
