'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {readFileSync} = require('node:fs');
const http = require('node:http');
const vm = require('node:vm');
const {WebSocketServer} = require('ws');
const {valid, start} = require('./server.cjs');
const {LOGICAL_WIDTH, LOGICAL_HEIGHT, ZONES, PRESETS, toLogical, hitZone, createEngine} = require('./apex-engine.js');

const ZERO = Array(8).fill(0);
const LB = 1, X = 2, Y = 4, B = 8, A = 16, RB = 32, L3 = 1 << 6;
const point = (pointerId, clientX, clientY, extra) => ({pointerId, clientX, clientY, ...extra});

function clock({runCanceled = false} = {}) {
  let time = 0;
  let sequence = 0;
  const tasks = new Map();
  return {
    now: () => time,
    schedule(fn, ms) {
      const id = ++sequence;
      tasks.set(id, {fn, due: time + ms});
      return id;
    },
    cancel(id) {
      if (!runCanceled) tasks.delete(id);
    },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...tasks].filter(([, task]) => task.due <= end)
          .sort((a, b) => a[1].due - b[1].due || b[0] - a[0])[0];
        if (!next) break;
        const [id, task] = next;
        tasks.delete(id);
        time = task.due;
        task.fn();
      }
      time = end;
    }
  };
}

function fixture({config, runCanceled, onFrame} = {}) {
  const timer = clock({runCanceled});
  const frames = [];
  const engine = createEngine({
    ...timer, config,
    onFrame(frame, immediate) {
      assert.ok(valid(frame), JSON.stringify(frame));
      frames.push({frame, immediate, time: timer.now()});
      onFrame?.(frame);
    }
  });
  return {
    ...engine, frames,
    down: (id, x, y, extra) => engine.pointerDown(point(id, x, y, extra)),
    move: (id, x, y) => engine.pointerMove(point(id, x, y)),
    up: (id, x, y) => engine.pointerUp(point(id, x, y)),
    advance(ms) { timer.advance(ms); engine.tick(timer.now()); },
    now: timer.now,
    dial(button, id = 5) {
      const directions = {A: [0, 0], X: [-24, 0], B: [24, 0], Y: [0, -24], RB: [0, 24]};
      const [dx, dy] = directions[button];
      engine.pointerDown(point(id, 760, 310));
      engine.pointerMove(point(id, 760 + dx, 310 + dy));
      engine.pointerUp(point(id, 760 + dx, 310 + dy));
    }
  };
}

function random(seed) {
  return limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  };
}

const rightMagnitude = engine => Math.hypot(...engine.getState().slice(2, 4));

test('logical geometry, boundaries and standalone browser export', () => {
  assert.deepEqual([LOGICAL_WIDTH, LOGICAL_HEIGHT], [844, 390]);
  const disjoint = (a, b) => a.x2 < b.x1 || b.x2 < a.x1 || a.y2 < b.y1 || b.y2 < a.y1;
  const outer = ['topbar', 'triggerIsland', 'leftStick', 'dpad', 'rightCanvas'];
  const inner = ['capsule', 'dial', 'throttle'];
  for (const names of [outer, inner]) {
    names.forEach((name, i) => {
      for (const other of names.slice(i + 1)) assert.ok(disjoint(ZONES[name], ZONES[other]), name + '/' + other);
    });
  }
  for (const name of inner) {
    const {x1, x2, y1, y2} = ZONES[name];
    for (const [x, y] of [[x1, y1], [x2, y2], [x1, y2], [x2, y1]]) assert.equal(hitZone(x, y, 'drive'), name);
  }
  assert.equal(ZONES.dial.y1 - ZONES.throttle.y2, 16);
  assert.equal(hitZone(760, 234, 'foot'), 'trackpad');
  assert.equal(hitZone(760, 235, 'drive'), 'trackpad');
  assert.equal(hitZone(760, 249, 'drive'), 'trackpad');
  assert.equal(hitZone(420, 330, 'drive'), null);
  assert.deepEqual(toLogical(432, 215, {left: 10, top: 20, width: 844, height: 390}), {x: 422, y: 195});
  const browser = {window: {}};
  vm.runInNewContext(readFileSync(require.resolve('./apex-engine.js'), 'utf8'), browser);
  assert.equal(browser.window.ApexEngine.hitZone(424, 236), 'capsule');
  assert.equal(typeof browser.window.ApexEngine.createEngine, 'function');
  assert.equal(browser.window.ApexEngine.PRESETS.gta6.sprintButton, 'L3');
  const e = fixture();
  assert.equal(e.getConfig().preset, 'gta6');
  const {preset, sprintButton, rollButton, driveFireButton, driveHandbrakeButton} = e.getVisualState();
  assert.deepEqual({preset, sprintButton, rollButton, driveFireButton, driveHandbrakeButton}, {
    preset: 'gta6', sprintButton: 'L3', rollButton: 'A', driveFireButton: 'RB', driveHandbrakeButton: 'A'
  });
});

test('trigger rest ledge, palm rejection and Schmitt boundaries', () => {
  const e = fixture();
  e.down(1, 80, 110, {radius: 28.01});
  assert.deepEqual(e.getState(), ZERO);
  e.move(1, 80, 120);
  assert.deepEqual(e.getState(), ZERO);
  e.down(2, 80, 44, {radius: 28});
  e.move(2, 80, 77.99);
  assert.equal(e.getState()[5], 0);
  e.move(2, 80, 78);
  assert.equal(e.getState()[5], 1);
  assert.equal(e.frames.at(-1).immediate, true);
  e.move(2, 80, 72);
  assert.equal(e.getState()[5], 1);
  e.move(2, 80, 71.99);
  assert.equal(e.getState()[5], 0);
  e.up(2);
  e.setMode('drive');
  e.down(3, 80, 78);
  assert.equal(e.getState()[4], 0.3);
  e.move(3, 80, 94);
  assert.ok(Math.abs(e.getState()[4] - 0.65) < 1e-10);
  e.move(3, 80, 110);
  assert.equal(e.getState()[4], 1);
});

test('P0-01: 1000 seeded brake/throttle interleavings', () => {
  const rnd = random(0xA9E1);
  for (let i = 0; i < 1000; i++) {
    const e = fixture({runCanceled: true, onFrame(frame) {
      assert.ok(!frame[4] || !frame[5], 'brake/throttle overlap at iteration ' + i);
    }});
    e.setMode('drive');
    const throttleFirst = rnd(2);
    if (throttleFirst) {
      e.down(1, 760 + rnd(60), 60 + rnd(170));
      e.move(1, 780, 44 + rnd(16));
      e.advance(rnd(300));
    }
    e.down(2, 60 + rnd(90), 78 + rnd(60));
    if (!throttleFirst) e.down(1, 780, 60 + rnd(150));
    for (let j = 0; j < 5; j++) {
      e.move(1, 720 + rnd(110), 44 + rnd(195));
      e.move(2, 110, 72 + rnd(80));
      e.advance(rnd(130));
      assert.equal(e.getVisualState().cruise, false);
    }
    if (rnd(2)) e.up(2);
    else e.move(2, 80, 70);
    if (rnd(2)) e.down(3, 780, 125);
    e.move(1, 780, 45);
    e.advance(301 + rnd(70));
    e.move(1, 780, 110);
    assert.equal(e.getState()[5], 0, 'stale throttle revived at iteration ' + i);
    assert.equal(e.getVisualState().cruise, false);
    e.up(1);
    e.up(3);
    e.down(4, 780, 105);
    assert.equal(e.getVisualState().throttleArmed, true);
    assert.ok(e.getState()[5] > 0);
    e.up(4);
    assert.equal(e.getState()[5], 0);
  }
});

test('cruise only latches after a continuous 300 ms slide-in and clears synchronously', () => {
  const e = fixture({runCanceled: true});
  e.setMode('drive');
  e.down(1, 760, 59);
  e.advance(400);
  e.move(1, 760, 99);
  e.move(1, 760, 59);
  e.advance(400);
  assert.equal(e.getVisualState().cruise, false);
  e.up(1);
  e.down(2, 760, 234);
  e.move(2, 760, 146.5);
  assert.equal(e.getState()[5], 0.5);
  e.move(2, 730, 146.5);
  assert.equal(e.getState()[5], 0);
  e.move(2, 760, 59);
  e.advance(200);
  e.move(2, 760, 60);
  e.move(2, 760, 59);
  e.advance(299);
  assert.equal(e.getVisualState().cruise, false);
  e.advance(1);
  assert.equal(e.getVisualState().cruise, true);
  e.up(2);
  assert.equal(e.getState()[5], 1);
  e.down(3, 90, 78);
  assert.equal(e.getVisualState().cruise, false);
  assert.deepEqual(e.getState().slice(4, 6), [0.3, 0]);
  e.pointerCancel(point(3));
  assert.deepEqual(e.getState(), ZERO);
});

test('P0-02: 10000 seeded out-of-order sequences with stale callbacks and independent A owners', () => {
  const rnd = random(0xA9E2);
  for (let i = 0; i < 10000; i++) {
    const e = fixture({runCanceled: true});
    e.down(1, 570, 130);
    e.advance(4 + rnd(25));
    e.move(1, 770, 115);
    e.move(1, 770, 310);
    e.move(1, 490, 270);
    assert.equal(e.getVisualState().pointers[0].role, 'trackpad');
    assert.deepEqual(e.getState().slice(4), [0, 0, 0, 0]);
    e.up(1);
    e.down(2, 490, 270);
    e.advance(rnd(30));
    e.move(2, 760, 310);
    assert.equal(e.getState()[4], 1);
    e.up(2);
    e.advance(rnd(220));
    const bridgeStart = e.frames.length;
    e.dial('A');
    assert.deepEqual(e.getState().slice(4, 7), [1, 0, 0]);
    const remaining = rnd(100);
    const route = rnd(4);
    e.advance(remaining);
    if (route === 0) e.setMode('drive');
    if (route === 1) e.reset('blur');
    if (route === 2) e.pointerCancel(point(1));
    if (route < 3) {
      assert.deepEqual(e.getState(), ZERO, String(i));
      assert.equal(e.frames.at(-1).immediate, true);
    }
    const lateEvents = [() => e.pressTopbar('A', true), () => e.up(1), () => e.up(2), () => e.move(99, 760, 310)];
    if (route === 3) lateEvents.push(() => e.dial('A'));
    while (lateEvents.length) lateEvents.splice(rnd(lateEvents.length), 1)[0]();
    e.advance(400);
    assert.deepEqual(e.getState(), [0, 0, 0, 0, 0, 0, A, 0], String(i));
    assert.equal(e.getVisualState().epoch, route < 3 ? 1 : 0);
    e.pressTopbar('A', false);
    e.dial('A');
    assert.deepEqual(e.getState().slice(4, 7), [0, 0, A]);
    e.advance(60);
    assert.deepEqual(e.getState(), ZERO);
    const bridgeFrames = e.frames.slice(bridgeStart);
    assert.equal(bridgeFrames.filter(({frame}, j) => frame[4] && !bridgeFrames[j - 1]?.frame[4]).length, 1);
  }
});

test('roll bridge timing, consumption, expiry and interruption by LT, RT and wheel', () => {
  const e = fixture({runCanceled: true});
  const releaseAim = () => { e.down(1, 480, 260); e.up(1); };
  releaseAim();
  e.advance(219);
  e.dial('A');
  assert.deepEqual(e.getState().slice(4, 7), [1, 0, 0]);
  e.advance(39);
  assert.deepEqual(e.getState().slice(4, 7), [1, 0, 0]);
  e.advance(1);
  assert.deepEqual(e.getState().slice(4, 7), [1, 0, A]);
  e.advance(59);
  assert.deepEqual(e.getState().slice(4, 7), [1, 0, A]);
  e.advance(1);
  assert.deepEqual(e.getState(), ZERO);
  releaseAim();
  e.dial('A');
  e.advance(100);
  e.dial('A');
  assert.deepEqual(e.getState().slice(4, 7), [0, 0, A]);
  e.advance(60);
  releaseAim();
  e.advance(220);
  e.dial('A');
  assert.deepEqual(e.getState().slice(4, 7), [0, 0, A]);
  e.advance(60);
  for (const interrupt of [
    () => { e.down(3, 100, 99); e.up(3); },
    () => { e.pressTopbar('LB', true); e.advance(141); e.pressTopbar('LB', false); }
  ]) {
    releaseAim();
    interrupt();
    e.dial('A');
    assert.deepEqual(e.getState().slice(4, 7), [0, 0, A]);
    e.advance(60);
  }
  releaseAim();
  e.dial('A');
  e.advance(25);
  e.down(1, 480, 260);
  e.advance(100);
  assert.deepEqual(e.getState().slice(4, 7), [1, 0, 0]);
});

test('dynamic tether, sprint thresholds and d-pad micro swipes', () => {
  const e = fixture();
  e.down(1, 120, 230);
  e.move(1, 158.99, 230);
  e.advance(180);
  assert.equal(e.getState()[6], 0);
  e.move(1, 167, 230);
  assert.equal(e.getState()[0], 1);
  assert.deepEqual(e.getVisualState().leftOrigin, {x: 121, y: 230});
  e.advance(179);
  assert.equal(e.getState()[6], 0);
  e.advance(1);
  assert.equal(e.getState()[6], L3);
  e.move(1, 145, 230);
  assert.equal(e.getState()[6], L3);
  e.move(1, 140, 230);
  assert.equal(e.getState()[6], 0);

  e.move(1, 167, 230);
  e.advance(180);
  e.dial('A');
  assert.equal(e.getState()[6], L3 | A);
  e.down(2, 90, 90);
  assert.equal(e.getVisualState().sprint, false);
  assert.equal(e.getState()[6], A);
  e.advance(60);
  assert.equal(e.getState()[6], 0);
  e.up(2);
  e.advance(180);
  assert.equal(e.getState()[6], L3);
  e.up(1);
  assert.equal(e.getState()[6], 0);

  e.setMode('drive');
  e.down(3, 120, 240);
  e.move(3, 220, 320);
  assert.deepEqual(e.getState().slice(0, 2), [1, 0]);
  assert.deepEqual(e.getVisualState().leftOrigin, {x: 144, y: 240});
  e.move(3, 182, 160);
  assert.deepEqual(e.getState().slice(0, 2), [0.5, 0]);
  e.down(4, 380, 326);
  for (const [x, y, bit] of [[380, 316, 1], [380, 336, 2], [370, 326, 4], [390, 326, 8]]) {
    e.move(4, x, y);
    assert.equal(e.getState()[7], bit);
  }
  e.up(4);
  assert.equal(e.getState()[7], 0);
});

test('drive dial handbrake holds, Y requires 350 ms, and both cut cruise', () => {
  const e = fixture({runCanceled: true});
  e.setMode('drive');
  const cruise = id => {
    e.down(id, 780, 100);
    e.move(id, 780, 59);
    e.advance(300);
    e.up(id);
    assert.equal(e.getVisualState().cruise, true);
  };
  cruise(1);
  e.down(2, 760, 310);
  e.move(2, 760, 335);
  assert.equal(e.getState()[6], A);
  assert.equal(e.getVisualState().cruise, false);
  assert.equal(e.getState()[5], 0);
  e.down(5, 780, 100);
  e.move(5, 780, 59);
  e.advance(500);
  assert.equal(e.getVisualState().cruise, false);
  e.up(5);
  assert.equal(e.getState()[6], A);
  e.up(2);
  assert.equal(e.getState()[6], 0);
  cruise(3);
  e.dial('Y');
  e.advance(350);
  assert.equal(e.getState()[6], 0);
  assert.equal(e.getVisualState().cruise, true);
  e.down(4, 760, 310);
  e.move(4, 760, 285);
  e.advance(349);
  assert.equal(e.getState()[6], 0);
  e.advance(1);
  assert.equal(e.getState()[6], Y);
  assert.equal(e.getVisualState().cruise, false);
  assert.equal(e.getState()[5], 0);
  e.advance(500);
  assert.equal(e.getState()[6], 0);
  e.up(4);
  e.setMode('foot');
  for (const [button, bit] of [['A', A], ['Y', Y], ['RB', RB], ['X', X], ['B', B]]) {
    e.dial(button);
    assert.equal(e.getState()[6], bit);
    e.advance(60);
    assert.equal(e.getState()[6], 0);
  }
});

test('P0-03: 8 px micro swipe, speed-space filtering, hysteresis and aim config', () => {
  const e = fixture();
  e.down(1, 550, 140);
  e.advance(100);
  e.move(1, 558, 140);
  const mag = (80 / 1000) * -Math.expm1(-100 / 12);
  assert.ok(Math.abs(rightMagnitude(e) - (0.18 + 0.82 * mag ** (1 / 1.6))) < 1e-10);
  assert.ok(rightMagnitude(e) >= 0.18);
  e.advance(18);
  assert.ok(rightMagnitude(e) >= 0.18);
  e.advance(5);
  assert.equal(rightMagnitude(e), 0);

  e.up(1);
  e.setConfig({gyroEnabled: true, aimDeadzone: 0.23, aimGamma: 2});
  e.down(2, 475, 260);
  e.setGyro(0.024, 0);
  assert.equal(rightMagnitude(e), 0);
  e.setGyro(0.025, 0);
  assert.ok(Math.abs(rightMagnitude(e) - (0.23 + 0.77 * Math.sqrt(0.025))) < 1e-10);
  e.setGyro(0.012, 0);
  assert.ok(rightMagnitude(e) >= 0.23);
  e.setGyro(0.0119, 0);
  assert.equal(rightMagnitude(e), 0);
  e.setGyro(-mag, 0);
  e.advance(100);
  e.move(2, 483, 260);
  assert.equal(rightMagnitude(e), 0, 'gyro and filtered touch cancel before the deadzone');
  e.setGyro(0.04, 0);
  assert.ok(rightMagnitude(e) > 0);
  const releaseTime = e.now();
  e.up(2);
  assert.equal(rightMagnitude(e), 0);
  assert.equal(e.frames.at(-1).time, releaseTime);
  assert.equal(e.frames.at(-1).immediate, true);
});

test('P0-03: 160 ms inertia cutoff, new-contact reset and 60 s of idle output', () => {
  const e = fixture();
  const swipe = () => {
    e.down(1, 550, 130);
    e.advance(10);
    e.move(1, 630, 130);
    assert.ok(rightMagnitude(e) > 0);
    e.up(1);
  };
  swipe();
  assert.equal(e.getVisualState().inertia, true);
  e.advance(159);
  assert.ok(rightMagnitude(e) > 0);
  e.advance(1);
  assert.equal(rightMagnitude(e), 0);
  assert.equal(e.getVisualState().inertia, false);
  swipe();
  e.down(2, 110, 260);
  assert.equal(rightMagnitude(e), 0);
  assert.equal(e.frames.at(-1).immediate, true);
  e.up(2);
  const before = e.frames.length;
  for (let i = 0; i < 3600; i++) e.advance(1000 / 60);
  assert.deepEqual(e.getState(), ZERO);
  assert.ok(e.frames.length > before);
  assert.ok(e.frames.slice(before).every(({frame, immediate}) => !frame.some(Boolean) && !immediate));
});

test('tick sends a 60 ms heartbeat while input is held', () => {
  const e = fixture();
  e.pressTopbar('Menu', true);
  e.advance(59);
  assert.equal(e.frames.length, 1);
  e.advance(1);
  assert.deepEqual(e.frames.at(-1), {frame: [0, 0, 0, 0, 0, 0, 512, 0], immediate: false, time: 60});
});

test('P0-03: aim, fire, wheel and vehicle precision pitch never coast', () => {
  for (const scene of ['aim', 'fire', 'wheel', 'vehicle', 'vehicle-button', 'throttle']) {
    const e = fixture();
    const useCapsule = scene === 'aim' || scene === 'vehicle';
    if (scene.startsWith('vehicle') || scene === 'throttle') e.setMode('drive');
    if (scene === 'vehicle-button') e.pressTopbar('RB', true);
    if (scene === 'throttle') e.down(2, 760, 140);
    if (scene === 'fire') e.down(2, 100, 100);
    if (scene === 'wheel') {
      e.pressTopbar('LB', true);
      e.advance(140);
      assert.equal(e.getVisualState().weaponWheel, false);
      e.advance(1);
      assert.equal(e.getVisualState().weaponWheel, true);
    }
    const x = useCapsule ? 480 : 550, y = useCapsule ? 260 : 130;
    e.down(1, x, y);
    if (scene === 'vehicle') assert.equal(e.getState()[6], RB);
    e.advance(8);
    e.move(1, x + 80, y - 60);
    assert.ok(rightMagnitude(e) > 0, scene);
    if (scene === 'wheel') {
      assert.ok(Math.abs(e.getState()[2] - Math.SQRT1_2) < 1e-10);
      assert.ok(Math.abs(e.getState()[3] + Math.SQRT1_2) < 1e-10);
    }
    e.up(1);
    assert.equal(rightMagnitude(e), 0, scene);
    assert.equal(e.getVisualState().inertia, false, scene);
    assert.equal(e.frames.at(-1).time, e.now());
    assert.equal(e.frames.at(-1).immediate, true);
  }
});

test('switching to gta5 restores sprint, roll, vehicle fire and handbrake', () => {
  const e = fixture({runCanceled: true});
  e.down(1, 120, 230);
  e.move(1, 167, 230);
  e.advance(100);
  e.setConfig({preset: 'gta5'});
  assert.equal(e.getVisualState().preset, 'gta5');
  for (const [action, button] of Object.entries(PRESETS.gta5)) {
    assert.equal(e.getVisualState()[action], button);
  }
  assert.equal(fixture({config: {preset: 'gta5'}}).getConfig().preset, 'gta5');
  for (const preset of ['gta4', 'constructor', ['gta6']]) e.setConfig({preset});
  assert.equal(e.getConfig().preset, 'gta5');
  e.advance(179);
  assert.equal(e.getState()[6], 0);
  e.advance(1);
  assert.equal(e.getState()[6], A);
  e.setConfig({preset: 'gta5'});
  assert.equal(e.getState()[6], A);
  e.up(1);

  e.down(2, 480, 260);
  e.up(2);
  e.dial('X');
  assert.deepEqual(e.getState().slice(4, 7), [1, 0, 0]);
  e.advance(40);
  assert.deepEqual(e.getState().slice(4, 7), [1, 0, X]);
  e.advance(60);
  assert.deepEqual(e.getState(), ZERO);

  e.setMode('drive');
  e.down(3, 780, 100);
  e.move(3, 780, 59);
  e.advance(300);
  e.up(3);
  assert.equal(e.getVisualState().cruise, true);
  e.down(4, 480, 260);
  assert.equal(e.getState()[6], LB);
  assert.equal(e.getVisualState().cruise, true);
  e.down(5, 760, 310);
  e.move(5, 760, 335);
  assert.equal(e.getState()[6], LB | RB);
  assert.equal(e.getVisualState().cruise, false);
  assert.equal(e.getState()[5], 0);
  e.setConfig({preset: 'gta6'});
  assert.equal(e.getState()[6], RB | A);
  e.up(4);
  e.up(5);
  assert.deepEqual(e.getState(), ZERO);
});

test('preset changes clear active sprint, queued roll and both bridge phases', () => {
  const e = fixture({runCanceled: true});
  e.down(1, 120, 230);
  e.move(1, 167, 230);
  e.advance(180);
  assert.equal(e.getState()[6], L3);
  e.setConfig({preset: 'gta5'});
  assert.equal(e.getState()[6], 0);
  assert.equal(e.getVisualState().sprint, false);
  e.up(1);

  for (const bridgeDelay of [null, 20, 40]) {
    e.setConfig({preset: 'gta6'});
    e.down(2, 480, 260);
    e.up(2);
    if (bridgeDelay !== null) {
      e.dial('A');
      e.advance(bridgeDelay);
      assert.deepEqual(e.getState().slice(4, 7), [1, 0, bridgeDelay === 40 ? A : 0]);
    }
    e.setConfig({preset: 'gta5'});
    assert.deepEqual(e.getState(), ZERO);
    e.dial('X');
    assert.deepEqual(e.getState().slice(4, 7), [0, 0, X]);
    const afterSwitch = e.frames.length;
    e.advance(100);
    assert.deepEqual(e.getState(), ZERO);
    assert.ok(e.frames.slice(afterSwitch).every(({frame}) => !frame[4] && !frame[6]));
  }
});

test('double-tap fire defaults off, enforces gesture boundaries and owns its timer', () => {
  const e = fixture({runCanceled: true});
  const tap = (duration, distance = 0) => {
    e.down(1, 560, 140);
    e.advance(duration);
    if (distance) e.move(1, 560 + distance, 140);
    e.up(1);
  };
  tap(60);
  e.down(2, 565, 140);
  e.advance(45);
  assert.deepEqual(e.getState().slice(4, 6), [0, 0]);
  e.up(2);
  e.setConfig({doubleTapFire: true});
  for (const [duration, travel, gap, offset] of [[140, 0, 20, 5], [60, 8, 20, 5], [60, 0, 170, 5], [60, 0, 20, 26]]) {
    e.reset();
    tap(duration, travel);
    e.advance(gap);
    e.down(2, 560 + offset, 140);
    assert.deepEqual(e.getState().slice(4, 6), [0, 0]);
  }
  e.reset();
  tap(139, 7);
  e.advance(169);
  e.down(2, 585, 140);
  assert.deepEqual(e.getState().slice(4, 6), [1, 0]);
  e.advance(44);
  assert.deepEqual(e.getState().slice(4, 6), [1, 0]);
  e.advance(1);
  assert.deepEqual(e.getState().slice(4, 6), [1, 1]);
  e.down(3, 90, 100);
  e.up(2);
  assert.deepEqual(e.getState().slice(4, 6), [0, 1]);
  e.up(3);
  e.reset();
  tap(10);
  e.down(2, 560, 140);
  e.setMode('drive');
  e.advance(46);
  assert.deepEqual(e.getState(), ZERO);
});

function receiver(app) {
  const events = [];
  const response = Object.assign(new EventEmitter(), {
    setHeader() {},
    writeHead() {},
    write(frame) { events.push(frame); },
    end() {}
  });
  app.monitor.emit('request', {method: 'GET', url: '/events', headers: {host: new URL(app.screen).host}}, response);
  return name => {
    const frame = events.findLast(item => item.startsWith('event: ' + name + '\n'));
    return frame && JSON.parse(frame.split('\ndata: ')[1]);
  };
}

for (const delay of [120, 75]) {
  test('server soft zero at ' + delay + ' ms preserves pairing and the 800 ms watchdog', t => {
    const time = clock();
    t.mock.method(performance, 'now', time.now);
    t.mock.method(global, 'setTimeout', (fn, ms) => {
      const handle = {
        id: time.schedule(fn, ms),
        refresh() {
          time.cancel(handle.id);
          handle.id = time.schedule(fn, ms);
          return handle;
        }
      };
      return handle;
    });
    t.mock.method(global, 'clearTimeout', handle => time.cancel(handle?.id));
    t.mock.method(http.Server.prototype, 'listen', function (_port, _address, onListen) {
      onListen();
      return this;
    });
    t.mock.method(WebSocketServer.prototype, 'handleUpgrade', (_req, socket, _head, accept) => accept(socket));
    const frames = [];
    const output = {send: frame => frames.push(frame.slice()), close() {}};
    const options = delay === 120 ? {} : {softZeroMs: delay};
    const app = start({open: false, autoPick: true, output, ...options});
    try {
      const event = receiver(app);
      const url = new URL(app.url);
      const pin = event('pair').code;
      const phone = Object.assign(new EventEmitter(), {
        remoteAddress: url.hostname,
        messages: [],
        terminated: false,
        send(message) { this.messages.push(message); },
        ping() {},
        terminate() { this.terminated = true; }
      });
      const route = Object.assign(new EventEmitter(), {
        setHeader() {},
        writeHead(status, headers) { Object.assign(this, {status, headers}); },
        end(body) { this.body = body; }
      });
      app.mobile.emit('request', {
        method: 'GET', url: '/apex-engine.js', headers: {host: url.host}, socket: phone
      }, route);
      assert.equal(route.status, 200);
      assert.match(route.headers['Content-Type'], /^text\/javascript/);
      assert.match(route.body.toString(), /window\.ApexEngine/);
      app.mobile.emit('upgrade', {headers: {host: url.host, origin: url.origin}, url: '/input'}, phone, Buffer.alloc(0));
      phone.emit('message', Buffer.from(pin), false);
      assert.deepEqual(phone.messages, ['ready']);
      assert.equal(event('pair').connected, true);
      const input = [0, 0, 0, 0, 0, 1, 0, 0];
      const send = () => phone.emit('message', Buffer.from(JSON.stringify(input)), false);
      for (let i = 0; i < 299; i++) send();
      time.advance(delay - 1);
      send();
      assert.deepEqual(event('pad'), {input, count: 300, rtt: null});
      time.advance(delay - 1);
      assert.deepEqual(frames.at(-1), input);
      time.advance(1);
      assert.deepEqual(frames.at(-1), ZERO);
      assert.deepEqual(event('pad'), {input: ZERO, count: 300, rtt: null});
      assert.equal(phone.terminated, false);
      time.advance(799 - delay);
      assert.equal(phone.terminated, false);
      time.advance(1);
      assert.equal(phone.terminated, true);
      assert.equal(event('pair').connected, false);
      assert.notEqual(event('pair').code, pin);
    } finally {
      app.stop();
    }
  });
}
