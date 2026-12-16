'use strict';

(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window === 'object') window.ApexEngine = api;
})(function () {
  const LOGICAL_WIDTH = 844;
  const LOGICAL_HEIGHT = 390;
  const VIEWPORT = {left: 0, top: 0, width: LOGICAL_WIDTH, height: LOGICAL_HEIGHT};
  const ZONES = Object.freeze({
    topbar: Object.freeze({x1: 196, y1: 8, x2: 696, y2: 38}),
    triggerIsland: Object.freeze({x1: 24, y1: 44, x2: 188, y2: 144, restBottom: 78, releaseY: 72}),
    leftStick: Object.freeze({x1: 24, y1: 150, x2: 336, y2: 366}),
    dpad: Object.freeze({x1: 344, y1: 286, x2: 416, y2: 366}),
    rightCanvas: Object.freeze({x1: 424, y1: 44, x2: 820, y2: 366}),
    capsule: Object.freeze({x1: 424, y1: 236, x2: 536, y2: 336}),
    dial: Object.freeze({x1: 704, y1: 250, x2: 820, y2: 366}),
    throttle: Object.freeze({x1: 736, y1: 44, x2: 820, y2: 234, cruiseMaxY: 59})
  });
  const BUTTONS = Object.freeze({LB: 1, X: 2, Y: 4, B: 8, A: 16, RB: 32, L3: 64, R3: 128, View: 256, Menu: 512, Guide: 1024});
  const PRESETS = Object.freeze({
    gta6: Object.freeze({sprintButton: 'L3', rollButton: 'A', driveFireButton: 'RB', driveHandbrakeButton: 'A'}),
    gta5: Object.freeze({sprintButton: 'A', rollButton: 'X', driveFireButton: 'LB', driveHandbrakeButton: 'RB'})
  });
  const DEFAULT_CONFIG = Object.freeze({
    deadzone: 0.18, gamma: 1.6, aimDeadzone: 0.18, aimGamma: 1.6,
    gyroEnabled: false, doubleTapFire: false, preset: 'gta6'
  });
  const INERTIA_MIN_SPEED = 550;
  const SPEED_SCALE = 1000;
  const DIAL_THRESHOLD = 12;
  const DPAD_THRESHOLD = 8;
  const PULSE_MS = 60;
  const HEARTBEAT_MS = 60;
  const neutral = () => Array(8).fill(0);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const contains = (zone, x, y) => x >= zone.x1 && x <= zone.x2 && y >= zone.y1 && y <= zone.y2;

  function toLogical(clientX, clientY, rect = VIEWPORT) {
    return {
      x: (clientX - rect.left) * LOGICAL_WIDTH / rect.width,
      y: (clientY - rect.top) * LOGICAL_HEIGHT / rect.height
    };
  }

  function hitZone(x, y, mode = 'foot') {
    for (const role of ['topbar', 'triggerIsland', 'leftStick', 'dpad']) {
      if (contains(ZONES[role], x, y)) return role;
    }
    if (!contains(ZONES.rightCanvas, x, y)) return null;
    if (contains(ZONES.capsule, x, y)) return 'capsule';
    if (contains(ZONES.dial, x, y)) return 'dial';
    if (mode === 'drive' && contains(ZONES.throttle, x, y)) return 'throttle';
    return 'trackpad';
  }

  function sector(x, y) {
    return (Math.round(Math.atan2(y, x) * 4 / Math.PI) + 8) % 8;
  }

  function dialDirection(dx, dy) {
    if (Math.hypot(dx, dy) < DIAL_THRESHOLD) return 'A';
    if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'X' : 'B';
    return dy < 0 ? 'Y' : 'RB';
  }

  function createEngine({
    now = () => performance.now(),
    schedule = (fn, ms) => setTimeout(fn, ms),
    cancel = id => clearTimeout(id),
    onFrame = () => {},
    config: initialConfig
  } = {}) {
    const config = {...DEFAULT_CONFIG};
    const contacts = new Map();
    const sources = new Map();
    const timers = new Map();
    let state = neutral();
    let lastFrameAt = now();
    let mode = 'foot';
    let epoch = 0;
    let resetReason = null;
    let modePressed = false;
    let left, right, hat, throttle;
    let cruise = false;
    let throttleArmed = false;
    let weaponWheel = false;
    let rollUntil = -Infinity;
    let firstTap;
    let gyroX = 0, gyroY = 0;
    let velocityX = 0, velocityY = 0, velocityAt = 0, rawSpeed = 0;
    let inertia;
    let rightActive = false;
    let precision = 0;

    function setSource(source, {buttons = 0, lt = 0, rt = 0} = {}) {
      if (buttons || lt || rt) sources.set(source, {buttons, lt, rt});
      else sources.delete(source);
    }

    function aggregate() {
      let buttons = 0, lt = 0, rt = 0;
      for (const [name, source] of sources) {
        if (name === 'sprint') continue;
        buttons |= source.buttons;
        lt = Math.max(lt, source.lt);
        rt = Math.max(rt, source.rt);
      }
      return {buttons, lt, rt};
    }

    function clearTimer(key) {
      const timer = timers.get(key);
      if (!timer) return;
      timers.delete(key);
      cancel(timer.id);
    }

    function runTimer(key, timer, time) {
      if (timer.epoch !== epoch || timers.get(key) !== timer) return;
      if (time < timer.due || (timer.strict && time === timer.due)) {
        timer.id = schedule(() => runTimer(key, timer, now()), Math.max(1, timer.due - time));
        return;
      }
      clearTimer(key);
      timer.fn(time);
    }

    function after(key, due, fn, time, strict = false) {
      clearTimer(key);
      const timer = {epoch, due, fn, strict};
      timers.set(key, timer);
      timer.id = schedule(() => runTimer(key, timer, now()), Math.max(0, due - time));
    }

    function clearCamera(time) {
      velocityX = velocityY = rawSpeed = 0;
      velocityAt = time;
      rightActive = false;
      inertia = null;
    }

    function camera(time, lt, suppressGyro) {
      if (weaponWheel) {
        if (!right) return [0, 0];
        const dx = right.x - right.wheelX, dy = right.y - right.wheelY;
        if (Math.hypot(dx, dy) < DPAD_THRESHOLD) return [0, 0];
        const angle = sector(dx, dy) * Math.PI / 4;
        const clean = axis => Math.abs(axis) < 1e-10 ? 0 : axis;
        return [clean(Math.cos(angle)), clean(Math.sin(angle))];
      }
      if (inertia && time - inertia.start >= 160) clearCamera(time);
      const decay = inertia ? Math.exp(-Math.max(0, time - inertia.start) / 45)
        : Math.exp(-Math.max(0, time - velocityAt) / 12);
      let x = velocityX * decay, y = velocityY * decay;
      const aiming = mode === 'foot' && lt > 0;
      if (aiming && config.gyroEnabled && !suppressGyro) {
        x += gyroX;
        y += gyroY;
      }
      const magnitude = Math.hypot(x, y);
      rightActive = magnitude >= (rightActive ? 0.012 : 0.025);
      if (!rightActive) return [0, 0];
      const d = aiming ? config.aimDeadzone : config.deadzone;
      const gamma = aiming ? config.aimGamma : config.gamma;
      const amount = d + (1 - d) * Math.min(1, magnitude) ** (1 / gamma);
      return [x / magnitude * amount, y / magnitude * amount];
    }

    function publish(time, immediate, force = false, suppressGyro = false) {
      const {buttons, lt, rt} = aggregate();
      const newPrecision = Number(lt > 0) | (Number(rt > 0) << 1) |
        (Number(mode === 'drive' && !!(buttons & BUTTONS[PRESETS[config.preset].driveFireButton])) << 2);
      if (newPrecision !== precision) clearCamera(time);
      precision = newPrecision;
      updateSprint(time, lt || rt);
      const [rx, ry] = camera(time, lt, suppressGyro);
      const next = [
        left?.lx ?? 0, left?.ly ?? 0, rx, ry, lt, rt,
        buttons | (sources.get('sprint')?.buttons ?? 0),
        hat?.dpad ?? 0
      ];
      if (force || next.some((value, i) => value !== state[i])) {
        state = next;
        lastFrameAt = time;
        onFrame(next.slice(), immediate);
      }
    }

    function updateSprint(time, triggerActive) {
      if (mode !== 'foot' || !left || triggerActive || left.unit < 0.45) {
        clearTimer('sprint');
        setSource('sprint');
        return;
      }
      if (left.unit < 0.85) clearTimer('sprint');
      else if (!sources.has('sprint') && !timers.has('sprint')) {
        after('sprint', time + 180, at => {
          if (left?.unit >= 0.85 && !aggregate().lt && !aggregate().rt) {
            setSource('sprint', {buttons: BUTTONS[PRESETS[config.preset].sprintButton]});
          }
          publish(at, true);
        }, time);
      }
    }

    function moveLeft(touch, x, y) {
      const radius = mode === 'drive' ? 76 : 46;
      const dx = x - touch.originX;
      const dy = mode === 'drive' ? 0 : y - touch.originY;
      const distance = Math.hypot(dx, dy);
      const scale = 1 / Math.max(radius, distance);
      touch.lx = dx * scale;
      touch.ly = dy * scale;
      touch.unit = Math.min(1, distance / radius);
      if (distance > radius) {
        touch.originX = x - touch.lx * radius;
        if (mode === 'foot') touch.originY = y - touch.ly * radius;
      }
    }

    function clearRoll() {
      rollUntil = -Infinity;
      clearTimer('roll-bridge');
      setSource('roll-bridge');
    }

    function pulse(source, button, time) {
      setSource(source, {buttons: BUTTONS[button]});
      after(source, time + PULSE_MS, at => {
        setSource(source);
        publish(at, true);
      }, time);
    }

    function rollOrPulse(button, time) {
      const {rollButton} = PRESETS[config.preset];
      if (button !== rollButton || mode !== 'foot' || time >= rollUntil || weaponWheel || aggregate().lt || aggregate().rt) {
        pulse('dial-' + button, button, time);
        return;
      }
      rollUntil = -Infinity;
      setSource('roll-bridge', {lt: 1});
      after('roll-bridge', time + 40, at => {
        setSource('roll-bridge', {lt: 1, buttons: BUTTONS[rollButton]});
        after('roll-bridge', at + 60, end => {
          setSource('roll-bridge');
          publish(end, true);
        }, at);
        publish(at, true);
      }, time);
    }

    function stopCruise() {
      cruise = false;
      setSource('cruise');
      clearTimer('cruise');
      if (throttle?.inSlot) {
        throttle.slotBlocked = true;
        setSource(throttle.source);
      }
    }

    function moveTrigger(touch, y) {
      const {restBottom, releaseY} = ZONES.triggerIsland;
      if (!touch.active && y >= restBottom) {
        touch.active = true;
        if (mode === 'drive') {
          stopCruise();
          if (throttle) setSource(throttle.source);
          throttle = null;
          throttleArmed = false;
        } else {
          clearRoll();
        }
      } else if (touch.active && y < releaseY) {
        touch.active = false;
      }
      if (!touch.active) setSource(touch.source);
      else if (mode === 'drive') {
        setSource(touch.source, {lt: clamp(0.30 + 0.70 * (y - restBottom) / 32, 0.30, 1)});
      } else {
        setSource(touch.source, {rt: 1});
      }
    }

    function cruiseInterlocked() {
      return !!(aggregate().buttons & (BUTTONS[PRESETS[config.preset].driveHandbrakeButton] | BUTTONS.Y));
    }

    function moveThrottle(touch, x, y, time) {
      const zone = ZONES.throttle;
      if (throttle !== touch || !throttleArmed || aggregate().lt) return;
      if (!contains(zone, x, y)) {
        clearTimer('cruise');
        touch.inSlot = touch.slotBlocked = false;
        setSource(touch.source);
        return;
      }
      if (y > zone.cruiseMaxY) {
        clearTimer('cruise');
        touch.inSlot = touch.slotBlocked = false;
        setSource(touch.source, {rt: (zone.y2 - y) / (zone.y2 - zone.cruiseMaxY)});
        return;
      }
      if (!touch.inSlot && touch.y0 > zone.cruiseMaxY && !cruise && !cruiseInterlocked()) {
        after('cruise', time + 300, at => {
          if (throttle === touch && throttleArmed && touch.inSlot && !aggregate().lt && !cruiseInterlocked()) {
            cruise = true;
            setSource('cruise', {rt: 1});
            publish(at, true);
          }
        }, time);
      }
      touch.inSlot = true;
      setSource(touch.source, {rt: touch.y0 > zone.cruiseMaxY && !touch.slotBlocked ? 1 : 0});
    }

    function moveDial(touch, direction, time) {
      if (direction === touch.direction) return;
      touch.direction = direction;
      if (mode !== 'drive') return;
      clearTimer('dial-Y-hold');
      setSource(touch.source);
      if (direction !== 'A') touch.dialMoved = true;
      if (direction === 'RB') {
        setSource(touch.source, {buttons: BUTTONS[PRESETS[config.preset].driveHandbrakeButton]});
        stopCruise();
      }
      if (direction === 'Y' && !touch.yFired) {
        after('dial-Y-hold', time + 350, at => {
          touch.yFired = true;
          stopCruise();
          pulse('dial-Y', 'Y', at);
          publish(at, true);
        }, time);
      }
    }

    function beginRight(touch, time) {
      right = touch;
      right.sampleAt = time;
      right.sampleX = right.wheelX = touch.x;
      right.sampleY = right.wheelY = touch.y;
      clearCamera(time);
    }

    function moveRight(touch, time) {
      if (right !== touch || weaponWheel) return;
      const dt = time - touch.sampleAt;
      if (dt <= 0) return;
      const dx = (touch.x - touch.sampleX) * 1000 / dt;
      const dy = (touch.y - touch.sampleY) * 1000 / dt;
      rawSpeed = Math.hypot(dx, dy);
      const blend = clamp((rawSpeed - 120) / (550 - 120), 0, 1);
      const gain = 1 + 1.8 * blend * blend * (3 - 2 * blend);
      const alpha = -Math.expm1(-dt / 12);
      velocityX += alpha * (dx * gain / SPEED_SCALE - velocityX);
      velocityY += alpha * (dy * gain / SPEED_SCALE - velocityY);
      velocityAt = touch.sampleAt = time;
      touch.sampleX = touch.x;
      touch.sampleY = touch.y;
    }

    function beginTrackpad(touch, time) {
      const tap = firstTap;
      firstTap = null;
      if (!config.doubleTapFire || mode !== 'foot' || weaponWheel || !tap ||
          time - tap.upAt >= 170 || Math.hypot(touch.x - tap.x, touch.y - tap.y) >= 26 ||
          aggregate().lt || aggregate().rt) return;
      clearRoll();
      touch.doubleTap = true;
      setSource('double-tap', {lt: 1});
      after('double-tap', time + 45, at => {
        setSource('double-tap', {lt: 1, rt: 1});
        publish(at, true);
      }, time);
    }

    function pointerDown(ev) {
      if (ev.pointerId == null || contacts.has(ev.pointerId)) return;
      const {x, y} = toLogical(ev.clientX, ev.clientY, ev.rect);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const time = now();
      const role = hitZone(x, y, mode);
      if (inertia) clearCamera(time);
      if (!role || role === 'topbar' || (role === 'triggerIsland' && ev.radius > 28) ||
          (role !== 'throttle' && [...contacts.values()].some(touch => touch.role === role))) {
        publish(time, true);
        return;
      }
      const touch = {
        role, rect: ev.rect, x, y, x0: x, y0: y, downAt: time, travel: 0,
        source: 'phys:' + ev.pointerId
      };
      const oldThrottle = role === 'throttle' && [...contacts.values()].some(t => t.role === 'throttle');
      contacts.set(ev.pointerId, touch);
      switch (role) {
        case 'leftStick':
          left = touch;
          Object.assign(touch, {originX: x, originY: y, unit: 0});
          break;
        case 'triggerIsland':
          moveTrigger(touch, y);
          break;
        case 'throttle':
          if (!oldThrottle && !aggregate().lt) {
            throttle = touch;
            throttleArmed = true;
            moveThrottle(touch, x, y, time);
          }
          break;
        case 'dpad':
          hat = touch;
          break;
        case 'capsule':
          firstTap = null;
          clearRoll();
          setSource(touch.source, mode === 'foot' ? {lt: 1} : {buttons: BUTTONS[PRESETS[config.preset].driveFireButton]});
          beginRight(touch, time);
          break;
        case 'trackpad':
          if (right?.role !== 'capsule') {
            beginRight(touch, time);
            beginTrackpad(touch, time);
          }
          break;
      }
      publish(time, true);
    }

    function updatePosition(touch, ev) {
      const {x, y} = toLogical(ev.clientX, ev.clientY, ev.rect ?? touch.rect);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      touch.x = x;
      touch.y = y;
      touch.travel = Math.max(touch.travel, Math.hypot(x - touch.x0, y - touch.y0));
      return true;
    }

    function pointerMove(ev) {
      const touch = contacts.get(ev.pointerId);
      if (!touch || !updatePosition(touch, ev)) return;
      const {x, y, x0, y0, role} = touch;
      const time = now();
      switch (role) {
        case 'leftStick': moveLeft(touch, x, y); break;
        case 'triggerIsland': moveTrigger(touch, y); break;
        case 'throttle': moveThrottle(touch, x, y, time); break;
        case 'dial': moveDial(touch, dialDirection(x - x0, y - y0), time); break;
        case 'dpad':
          touch.dpad = Math.hypot(x - x0, y - y0) < DPAD_THRESHOLD
            ? 0 : [8, 10, 2, 6, 4, 5, 1, 9][sector(x - x0, y - y0)];
          break;
        case 'capsule':
        case 'trackpad': moveRight(touch, time); break;
      }
      publish(time, true);
    }

    function finishRight(touch, time) {
      if (touch.doubleTap) {
        clearTimer('double-tap');
        setSource('double-tap');
      }
      if (right !== touch) return false;
      right = [...contacts.values()].find(other => other.role === 'trackpad');
      if (right) {
        beginRight(right, time);
      } else if (!precision && !weaponWheel && touch.role === 'trackpad' &&
          rawSpeed >= INERTIA_MIN_SPEED && time - velocityAt <= 45) {
        const decay = Math.exp(-(time - velocityAt) / 12);
        velocityX *= decay;
        velocityY *= decay;
        inertia = {start: time};
      } else {
        clearCamera(time);
      }
      return true;
    }

    function pointerUp(ev) {
      const touch = contacts.get(ev.pointerId);
      if (!touch) return;
      updatePosition(touch, ev);
      const {role, source, x, y, x0, y0} = touch;
      const time = now();
      contacts.delete(ev.pointerId);
      setSource(source);
      let suppressGyro = false;
      switch (role) {
        case 'leftStick': left = null; break;
        case 'dpad': hat = null; break;
        case 'throttle':
          if (throttle === touch) {
            throttle = null;
            throttleArmed = false;
            clearTimer('cruise');
          }
          break;
        case 'dial': {
          clearTimer('dial-Y-hold');
          const direction = dialDirection(x - x0, y - y0);
          if (mode === 'foot' || direction === 'X' || direction === 'B' || (direction === 'A' && !touch.dialMoved)) {
            rollOrPulse(direction, time);
          }
          break;
        }
        case 'capsule':
          if (mode === 'foot' && !weaponWheel && !aggregate().rt && !aggregate().lt) rollUntil = time + 220;
          suppressGyro = finishRight(touch, time);
          break;
        case 'trackpad':
          if (right === touch && !touch.doubleTap && mode === 'foot' && config.doubleTapFire &&
              !weaponWheel && touch.travel < 8 && time - touch.downAt < 140) {
            firstTap = {x: x0, y: y0, upAt: time};
          }
          suppressGyro = finishRight(touch, time);
          break;
      }
      publish(time, true, false, suppressGyro);
    }

    function reset(reason) {
      epoch++;
      resetReason = reason ?? null;
      for (const key of timers.keys()) clearTimer(key);
      contacts.clear();
      sources.clear();
      left = right = hat = throttle = null;
      cruise = throttleArmed = weaponWheel = modePressed = false;
      rollUntil = -Infinity;
      firstTap = null;
      gyroX = gyroY = 0;
      precision = 0;
      lastFrameAt = now();
      clearCamera(lastFrameAt);
      state = neutral();
      onFrame(state.slice(), true);
    }

    function setMode(nextMode) {
      if ((nextMode !== 'foot' && nextMode !== 'drive') || nextMode === mode) return;
      mode = nextMode;
      reset('mode');
    }

    function pressTopbar(id, down) {
      if (id === 'Mode') {
        if (down && !modePressed) setMode(mode === 'foot' ? 'drive' : 'foot');
        modePressed = Boolean(down);
        return;
      }
      if (!Object.hasOwn(BUTTONS, id)) return;
      const source = 'topbar-' + id;
      if (down === sources.has(source)) return;
      const time = now();
      if (down && inertia) clearCamera(time);
      setSource(source, {buttons: down ? BUTTONS[id] : 0});
      if (mode === 'drive' && down && (id === PRESETS[config.preset].driveHandbrakeButton || id === 'Y')) stopCruise();
      if (id === 'LB') {
        if (down) {
          after('weapon-wheel', time + 140, at => {
            weaponWheel = true;
            clearRoll();
            firstTap = null;
            clearTimer('double-tap');
            setSource('double-tap');
            if (right) beginRight(right, at);
            else clearCamera(at);
            publish(at, true);
          }, time, true);
        } else {
          clearTimer('weapon-wheel');
          if (weaponWheel) {
            weaponWheel = false;
            if (right) beginRight(right, time);
            else clearCamera(time);
          }
        }
      }
      publish(time, true);
    }

    function tick(time = now()) {
      const due = [...timers.entries()].filter(([, timer]) => timer.strict ? timer.due < time : timer.due <= time);
      due.sort((a, b) => a[1].due - b[1].due);
      for (const [key, timer] of due) runTimer(key, timer, time);
      publish(time, false, time - lastFrameAt >= HEARTBEAT_MS);
    }

    function updateConfig(partial) {
      if (!partial) return;
      for (const key of ['deadzone', 'aimDeadzone']) {
        if (Number.isFinite(partial[key])) config[key] = clamp(partial[key], 0, 1);
      }
      for (const key of ['gamma', 'aimGamma']) {
        if (Number.isFinite(partial[key]) && partial[key] > 0) config[key] = partial[key];
      }
      for (const key of ['gyroEnabled', 'doubleTapFire']) {
        if (typeof partial[key] === 'boolean') config[key] = partial[key];
      }
      const {preset} = partial;
      if ((preset === 'gta6' || preset === 'gta5') && preset !== config.preset) {
        config.preset = preset;
        clearTimer('sprint');
        setSource('sprint');
        clearRoll();
        if (mode === 'drive') {
          const {driveFireButton, driveHandbrakeButton} = PRESETS[preset];
          for (const touch of contacts.values()) {
            if (touch.role === 'capsule') setSource(touch.source, {buttons: BUTTONS[driveFireButton]});
            if (touch.role === 'dial' && touch.direction === 'RB') {
              setSource(touch.source, {buttons: BUTTONS[driveHandbrakeButton]});
            }
          }
          if (cruiseInterlocked()) stopCruise();
        }
      }
    }
    updateConfig(initialConfig);

    return {
      setMode,
      getMode: () => mode,
      setConfig(partial) {
        updateConfig(partial);
        if (!config.doubleTapFire) {
          firstTap = null;
          clearTimer('double-tap');
          setSource('double-tap');
        }
        publish(now(), true);
      },
      getConfig: () => ({...config}),
      reset,
      pointerDown,
      pointerMove,
      pointerUp,
      pointerCancel: () => reset('pointercancel'),
      tick,
      setGyro(vx, vy) {
        gyroX = Number.isFinite(vx) ? clamp(vx, -1, 1) : 0;
        gyroY = Number.isFinite(vy) ? clamp(vy, -1, 1) : 0;
        publish(now(), false);
      },
      pressTopbar,
      getState: () => state.slice(),
      getVisualState: () => ({
        mode, epoch, resetReason, cruise, throttleArmed, weaponWheel, inertia: Boolean(inertia),
        preset: config.preset,
        ...PRESETS[config.preset],
        brake: mode === 'drive' && state[4] > 0,
        sprint: sources.has('sprint'),
        leftOrigin: left ? {x: left.originX, y: left.originY} : null,
        pointers: Array.from(contacts, ([pointerId, {role, x, y, x0, y0}]) => ({pointerId, role, x, y, downX: x0, downY: y0}))
      })
    };
  }

  return {LOGICAL_WIDTH, LOGICAL_HEIGHT, ZONES, PRESETS, toLogical, hitZone, createEngine};
});
