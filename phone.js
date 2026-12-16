'use strict';
const $ = s => document.querySelector(s);
const login = $('#login'), controller = $('#controller'), pin = $('#pin');
const sticks = [...document.querySelectorAll('[data-stick]')];
const touches = new Map();
const joyconTouches = new Map();
const apexPointers = new Set();
const apexTopPointers = new Map();
let socket, active = false, timer, state = Array(8).fill(0), scheduled;
let playerSlot = 1;
let apexRaf = 0, apexPendingSend = false, gyroAttached = false;
let joyconGyroActive = false, joyconCalibrating = false, joyconCalTimer = 0;
let joyconCalSamples = [], joyconCalAccelZ = [];
let joyconGyroBias = {x: 0, y: 0, z: 0};
let joyconAccelSign = 1, joyconAccelSignLocked = false;
let joyconMotion = [0, 0, 0, 0, 0, 0];
let lastMotionSendAt = 0;
const DEG_TO_RAD = Math.PI / 180;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finiteOrZero = v => Number.isFinite(v) ? v : 0;
const cleanZero = v => Object.is(v, -0) ? 0 : v;
function isAppleMobile() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function buildPayload() {
  const base = state.slice(0, 8);
  if (isJoycon() && joyconGyroActive) {
    return [
      base[0], base[1], base[2], base[3], base[4], base[5], base[6], base[7],
      joyconMotion[0], joyconMotion[1], joyconMotion[2],
      joyconMotion[3], joyconMotion[4], joyconMotion[5]
    ];
  }
  return base;
}
function send() {
  if (!active || socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount >= 2048) {
    socket.close();
    return;
  }
  socket.send(JSON.stringify(buildPayload()));
}
function resetJoyconVisuals() {
  for (const t of joyconTouches.values()) clearTimeout(t.delay);
  joyconTouches.clear();
  joyconStickZone?.classList.remove('active');
  if (joyconStickBase) {
    joyconStickBase.style.left = '50%';
    joyconStickBase.style.top = '50%';
  }
  if (joyconStickKnob) {
    joyconStickKnob.style.left = '50%';
    joyconStickKnob.style.top = '50%';
  }
  joyconButtons?.forEach(b => b.classList.remove('down', 'held'));
}
function center(reason = 'reset') {
  for (const t of touches.values()) clearTimeout(t.delay);
  touches.clear();
  contacts.clear();
  pendingTouches.clear();
  apexPointers.clear();
  apexTopPointers.clear();
  resetJoyconVisuals();
  if (isApex() && apexEngine) {
    sticks.forEach(s=>s.firstElementChild.style.transform = '');
    document.querySelectorAll('.down,.held').forEach(b=>b.classList.remove('down','held'));
    apexEngine.reset(reason);
    renderApex();
    return;
  }
  apexEngine?.reset(reason);
  state = Array(8).fill(0);
  if (reason === 'disconnect' || reason === 'timeout' || reason === 'pagehide' || reason === 'visibilitychange') {
    joyconMotion = [0, 0, 0, 0, 0, 0];
  }
  sticks.forEach(s=>s.firstElementChild.style.transform = '');
  document.querySelectorAll('.down,.held').forEach(b=>b.classList.remove('down','held'));
  if (isJoycon()) paintJoycon();
  else paint();
  send();
}
function offline(message, reason = 'disconnect') {
  clearTimeout(timer);
  center(reason);
  active = false;
  resetJoyconGyro();
  setPlayerSlot(1);
  stopApexLoop();
  stopScanner();
  cancelCalibration();
  area.close();
  drawer.close();
  wake?.release().catch(()=>{});
  wake = null;
  $('#rtt').textContent = '— ms';
  const old = socket;
  socket = null;
  old?.close();
  controller.hidden = true;
  login.hidden = false;
  $('#go').disabled = false;
  $('#status').textContent = '待配对';
  $('#message').textContent = message;
  document.body.classList.remove('paired');
}
function connect(code) {
  if (socket) return;
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return offline('请核对 8 位配对码。');
  setPlayerSlot(1);
  pin.value = '';
  $('#go').disabled = true;
  $('#status').textContent = '连接中';
  const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = socket = new WebSocket(protocol + location.host + '/input');
  timer = setTimeout(()=>offline('连接超时，请检查网络后重新配对。','timeout'),5000);
  ws.onopen = () => { if (socket === ws) ws.send(code); };
  ws.onmessage = e => {
    if (socket !== ws) return;
    if (typeof e.data === 'string' && e.data.startsWith('rtt ')) {
      $('#rtt').textContent = e.data.slice(4)+' ms';
      return;
    }
    if (typeof e.data === 'string' && /^slot [1-4]$/.test(e.data)) {
      setPlayerSlot(Number(e.data.slice(5)));
      return;
    }
    if (e.data !== 'ready') return;
    clearTimeout(timer);
    active = true;
    keepAwake();
    controller.hidden = false;
    login.hidden = true;
    $('#status').textContent = '已连接';
    document.body.classList.add('paired');
    build();
    center('connect');
  };
  ws.onclose = e => {
    if (socket === ws) offline(e.code === 4001 ? '配对码无效或已有连接，请查看电脑接收页。' : '连接已断开，请重新扫码或输入新码。','disconnect');
  };
}
const drawer = $('#drawer'), surface = $('#surface'), apexSurface = $('#apex-surface'), joyconSurface = $('#joycon-surface');
const joyconBadgeText = $('#joycon-badge-text');
const joyconStickZone = $('#joycon-stick-zone'), joyconStickBase = $('#joycon-stick-base'), joyconStickKnob = $('#joycon-stick-knob');
const joyconDiamond = $('#joycon-diamond');
const joyconFaces = [...joyconSurface.querySelectorAll('[data-jc="face"]')];
const joyconButtons = [...joyconSurface.querySelectorAll('[data-jc-bit]')];
const joyconGyroBtn = $('#joycon-gyro-btn'), joyconGyroLabel = $('#joycon-gyro-label');
const joyconGyroHint = $('#joycon-gyro-hint');
const joyconAxisFills = [$('#joycon-axis-x'), $('#joycon-axis-y'), $('#joycon-axis-z')];
const joyconAxisVals = [$('#joycon-val-x'), $('#joycon-val-y'), $('#joycon-val-z')];
const apexTopbar = $('#apex-topbar');
const apexTopButtons = [...apexTopbar.querySelectorAll('[data-top]')];
const apexModeBtn = $('#apex-mode');
const apexRest = $('#apex-rest'), apexFire = $('#apex-fire');
const apexFireLabel = $('#apex-fire-label'), apexFireVal = $('#apex-fire-val'), apexFireFill = $('#apex-fire-fill');
const apexLeft = $('#apex-left'), apexLeftTag = $('#apex-left-tag');
const apexStickBase = $('#apex-stick-base'), apexStickKnob = $('#apex-stick-knob'), apexSprintBadge = $('#apex-sprint-badge');
const apexDpad = $('#apex-dpad'), apexDpadArms = [...apexDpad.querySelectorAll('[data-dir]')];
const apexRightTag = $('#apex-right-tag'), apexTrackDot = $('#apex-track-dot');
const apexWheel = $('#apex-wheel'), apexWheelSectors = [...apexWheel.querySelectorAll('[data-sector]')];
const apexCapsule = $('#apex-capsule'), apexCapsuleKey = $('#apex-capsule-key'), apexCapsuleSub = $('#apex-capsule-sub');
const apexDial = $('#apex-dial'), apexDialSegs = [...apexDial.querySelectorAll('[data-dial]')];
const apexDialYSub = $('#apex-dial-y-sub'), apexDialXSub = $('#apex-dial-x-sub');
const apexDialASub = $('#apex-dial-a-sub'), apexDialBSub = $('#apex-dial-b-sub');
const apexDialRbKey = $('#apex-dial-rb-key'), apexDialRbSub = $('#apex-dial-rb-sub');
const apexThrottle = $('#apex-throttle'), apexCruiseSlot = $('#apex-cruise-slot');
const apexThrottleFill = $('#apex-throttle-fill'), apexThrottleVal = $('#apex-throttle-val');
const apexGyroHint = $('#apex-gyro-hint');
const keys = [...surface.querySelectorAll('[data-bit]')];
const faces = [...surface.querySelectorAll('.diamond button')];
const hat = $('#hat'), triggers = [...surface.querySelectorAll('.trigger')];
const settings = {};
const isApex = () => settings.layout === 'apex';
const isGrid = () => settings.layout === 'grid';
const isJoycon = () => settings.layout === 'joycon';
function setPlayerSlot(slot) {
  const n = Number.isInteger(slot) && slot >= 1 && slot <= 4 ? slot : 1;
  playerSlot = n;
  if (joyconSurface) joyconSurface.dataset.slot = String(n);
  if (joyconBadgeText) joyconBadgeText.textContent = n + 'P';
}
setPlayerSlot(1);
const APEX_TOP_BITS = {LB: 1, View: 256, Menu: 512, L3: 64, R3: 128};
const APEX_DIAL_BITS = {A: 16, Y: 4, RB: 32, X: 2, B: 8};
const APEX_BTN_BITS = {...APEX_TOP_BITS, ...APEX_DIAL_BITS};
const apexEngine = window.ApexEngine?.createEngine({
  onFrame(nextState, immediate) {
    if (!isApex()) return;
    state = nextState;
    renderApex();
    if (immediate) {
      apexPendingSend = false;
      send();
    } else {
      apexPendingSend = true;
    }
  }
});
function setGyroHint(text) {
  apexGyroHint.textContent = text;
  apexGyroHint.hidden = !text;
}
function rotateScreenAxes(x, y, z, angle) {
  const a = ((Number(angle) || 0) % 360 + 360) % 360;
  if (a === 90) return [-y, x, z];
  if (a === 270) return [y, -x, z];
  if (a === 180) return [-x, -y, z];
  return [x, y, z];
}
function setJoyconGyroUi(modeState, label, hint) {
  joyconGyroBtn.dataset.state = modeState;
  joyconGyroBtn.setAttribute('aria-pressed', String(modeState === 'ready' || modeState === 'calibrating'));
  joyconGyroLabel.textContent = label;
  joyconGyroHint.textContent = hint;
  joyconGyroHint.classList.toggle('warn', modeState === 'blocked');
}
function renderJoyconMeter() {
  const [gx, gy, gz, ax, ay] = joyconMotion;
  const bars = [
    Math.abs(gx) > 0.25 ? clamp(gx / 6, -1, 1) : clamp(ax / 12, -1, 1),
    Math.abs(gy) > 0.25 ? clamp(gy / 6, -1, 1) : clamp(ay / 12, -1, 1),
    clamp(gz / 6, -1, 1)
  ];
  const nums = [gx, gy, gz];
  for (let i = 0; i < 3; i++) {
    const fill = joyconAxisFills[i];
    const pct = bars[i] * 50;
    fill.style.left = (pct >= 0 ? 50 : 50 + pct).toFixed(1) + '%';
    fill.style.width = Math.abs(pct).toFixed(1) + '%';
    joyconAxisVals[i].textContent = nums[i].toFixed(1);
  }
}
function resetJoyconGyro() {
  clearTimeout(joyconCalTimer);
  joyconCalTimer = 0;
  joyconCalibrating = false;
  joyconCalSamples = [];
  joyconCalAccelZ = [];
  joyconGyroActive = false;
  joyconGyroBias = {x: 0, y: 0, z: 0};
  joyconAccelSign = isAppleMobile() ? 1 : -1;
  joyconAccelSignLocked = false;
  joyconMotion = [0, 0, 0, 0, 0, 0];
  syncMotionListener();
  setJoyconGyroUi('idle', '开启陀螺仪', '点击上方按钮启用 6 轴体感');
  renderJoyconMeter();
}
function startJoyconCalibration() {
  clearTimeout(joyconCalTimer);
  joyconCalibrating = true;
  joyconCalSamples = [];
  joyconCalAccelZ = [];
  setJoyconGyroUi('calibrating', '正在静止校准…', '请平放手机保持静止（300ms 去零偏）…');
  joyconCalTimer = setTimeout(() => {
    joyconCalTimer = 0;
    joyconCalibrating = false;
    if (!joyconGyroActive) return;
    if (joyconCalSamples.length > 0) {
      const n = joyconCalSamples.length;
      let sx = 0, sy = 0, sz = 0;
      for (const [x, y, z] of joyconCalSamples) { sx += x; sy += y; sz += z; }
      joyconGyroBias = {x: sx / n, y: sy / n, z: sz / n};
      if (joyconCalAccelZ.length > 0) {
        const avgZ = joyconCalAccelZ.reduce((sum, v) => sum + v, 0) / joyconCalAccelZ.length;
        joyconAccelSign = avgZ > 0 ? -1 : 1;
        joyconAccelSignLocked = true;
      }
      setJoyconGyroUi('ready', '陀螺仪已就绪 · 回中校准', '回中校准完成 · 已扣除零偏');
    } else {
      joyconGyroBias = {x: 0, y: 0, z: 0};
      setJoyconGyroUi('ready', '陀螺仪已就绪 · 回中校准', '回中校准完成 · 倾斜或挥动手机即可体感');
    }
  }, 300);
}
async function toggleOrCalibrateJoyconGyro() {
  if (!active || !isJoycon()) return;
  if (joyconGyroActive) {
    startJoyconCalibration();
    return;
  }
  if (typeof DeviceMotionEvent === 'undefined') {
    setJoyconGyroUi('blocked', '开启陀螺仪', '请扫电脑端 HTTPS 安全二维码以解锁陀螺仪');
    return;
  }
  if (!window.isSecureContext && location.hostname !== '127.0.0.1') {
    setJoyconGyroUi('blocked', '开启陀螺仪', '请扫电脑端 HTTPS 安全二维码以解锁陀螺仪');
    return;
  }
  if (typeof DeviceMotionEvent.requestPermission === 'function') {
    try {
      const result = await DeviceMotionEvent.requestPermission();
      if (result !== 'granted') {
        setJoyconGyroUi('blocked', '开启陀螺仪', '请扫电脑端 HTTPS 安全二维码以解锁陀螺仪');
        return;
      }
    } catch {
      setJoyconGyroUi('blocked', '开启陀螺仪', '请扫电脑端 HTTPS 安全二维码以解锁陀螺仪');
      return;
    }
  }
  joyconGyroActive = true;
  joyconGyroBias = {x: 0, y: 0, z: 0};
  joyconAccelSign = isAppleMobile() ? 1 : -1;
  joyconAccelSignLocked = false;
  joyconMotion = [0, 0, 0, 0, 0, 0];
  syncMotionListener();
  setJoyconGyroUi('ready', '陀螺仪已就绪 · 回中校准', '6 轴体感已开启 · 再次点击可 300ms 回中校准');
  renderJoyconMeter();
  send();
}
function onDeviceMotion(e) {
  if (!active) return;
  const angle = screen.orientation?.angle ?? window.orientation ?? 0;
  if (isJoycon() && joyconGyroActive) {
    const r = e.rotationRate;
    const a = e.accelerationIncludingGravity;
    if (!r && !a) return;
    const rawGx = finiteOrZero(r?.beta) * DEG_TO_RAD;
    const rawGy = finiteOrZero(r?.gamma) * DEG_TO_RAD;
    const rawGz = finiteOrZero(r?.alpha) * DEG_TO_RAD;
    const [rotGx, rotGy, rotGz] = rotateScreenAxes(rawGx, rawGy, rawGz, angle);
    const rawAx = finiteOrZero(a?.x);
    const rawAy = finiteOrZero(a?.y);
    const rawAz = finiteOrZero(a?.z);
    if (!joyconAccelSignLocked && Math.abs(rawAz) > 6.5 && Math.hypot(rawAx, rawAy) < 5) {
      joyconAccelSign = rawAz > 0 ? -1 : 1;
      joyconAccelSignLocked = true;
    }
    if (joyconCalibrating) {
      joyconCalSamples.push([rotGx, rotGy, rotGz]);
      if (Math.abs(rawAz) > 6.5 && Math.hypot(rawAx, rawAy) < 5) joyconCalAccelZ.push(rawAz);
    }
    const [ax, ay, az] = rotateScreenAxes(
      rawAx * joyconAccelSign, rawAy * joyconAccelSign, rawAz * joyconAccelSign, angle
    );
    joyconMotion = [
      cleanZero(round(clamp(rotGx - joyconGyroBias.x, -35, 35))),
      cleanZero(round(clamp(rotGy - joyconGyroBias.y, -35, 35))),
      cleanZero(round(clamp(rotGz - joyconGyroBias.z, -35, 35))),
      cleanZero(round(clamp(ax, -80, 80))),
      cleanZero(round(clamp(ay, -80, 80))),
      cleanZero(round(clamp(az, -80, 80)))
    ];
    renderJoyconMeter();
    const now = performance.now();
    if (now - lastMotionSendAt >= 16) {
      lastMotionSendAt = now;
      schedule();
    }
    return;
  }
  if (!isApex() || !settings['apex-gyro'] || !apexEngine) return;
  const r = e.rotationRate;
  if (!r) return;
  const flip = angle === 270 || angle === -90 ? -1 : 1;
  const rawX = Number.isFinite(r.beta) ? r.beta : 0;
  const rawY = Number.isFinite(r.gamma) ? r.gamma : 0;
  apexEngine.setGyro((rawX * flip) / 180, (-rawY * flip) / 180);
}
function attachGyro() {
  if (gyroAttached) return;
  gyroAttached = true;
  window.addEventListener('devicemotion', onDeviceMotion);
}
function detachGyro() {
  if (!gyroAttached) return;
  gyroAttached = false;
  window.removeEventListener('devicemotion', onDeviceMotion);
}
function syncMotionListener() {
  if ((isApex() && settings['apex-gyro']) || (isJoycon() && joyconGyroActive)) attachGyro();
  else detachGyro();
}
function syncApexConfig() {
  if (!apexEngine) return;
  const deadzone = (settings.apexDeadzone ?? 18) / 100;
  const gamma = (settings.apexGamma ?? 16) / 10;
  apexEngine.setConfig({
    deadzone,
    aimDeadzone: deadzone,
    gamma,
    aimGamma: gamma,
    gyroEnabled: Boolean(settings['apex-gyro']),
    doubleTapFire: Boolean(settings['apex-dtap']),
    preset: settings.apexPreset === 'gta5' ? 'gta5' : 'gta6'
  });
}
async function applyApexGyro(enabled, fromUser = false) {
  if (!enabled) {
    syncMotionListener();
    apexEngine?.setGyro(0, 0);
    setGyroHint('');
    syncApexConfig();
    return;
  }
  if (typeof DeviceMotionEvent === 'undefined') {
    setGyroHint('当前浏览器不支持陀螺仪传感器，开镜仍可使用触控精瞄。');
    syncApexConfig();
    return;
  }
  if (fromUser && typeof DeviceMotionEvent.requestPermission === 'function') {
    try {
      const result = await DeviceMotionEvent.requestPermission();
      if (result !== 'granted') {
        settings['apex-gyro'] = false;
        $('#apex-gyro').checked = false;
        try { localStorage.setItem('pad.apex-gyro', false); } catch {}
        setGyroHint('未获得陀螺仪权限，已保持关闭。');
        syncMotionListener();
        apexEngine?.setGyro(0, 0);
        syncApexConfig();
        return;
      }
    } catch {
      settings['apex-gyro'] = false;
      $('#apex-gyro').checked = false;
      try { localStorage.setItem('pad.apex-gyro', false); } catch {}
      setGyroHint(window.isSecureContext
        ? '陀螺仪权限请求未通过，已保持关闭。'
        : '当前为 HTTP 非加密连接，系统限制陀螺仪权限，已降级为触控精瞄。');
      syncMotionListener();
      apexEngine?.setGyro(0, 0);
      syncApexConfig();
      return;
    }
  }
  syncMotionListener();
  setGyroHint(window.isSecureContext ? '' : '当前为 HTTP 连接，部分移动浏览器可能限制陀螺仪数据。');
  syncApexConfig();
}
function startApexLoop() {
  if (apexRaf || !active || !isApex() || !apexEngine) return;
  const step = () => {
    apexRaf = 0;
    if (!active || !isApex() || !apexEngine) return;
    apexEngine.tick(performance.now());
    if (apexPendingSend) {
      apexPendingSend = false;
      send();
    }
    renderApex();
    apexRaf = requestAnimationFrame(step);
  };
  apexRaf = requestAnimationFrame(step);
}
function stopApexLoop() {
  if (apexRaf) { cancelAnimationFrame(apexRaf); apexRaf = 0; }
  apexPendingSend = false;
}
function renderApex() {
  if (!apexEngine) return;
  const v = apexEngine.getVisualState();
  const s = apexEngine.getState();
  const drive = v.mode === 'drive';
  const preset = v.preset || 'gta6';
  const gta6 = preset === 'gta6';
  const sprintBtn = v.sprintButton || (gta6 ? 'L3' : 'A');
  const driveFireBtn = v.driveFireButton || (gta6 ? 'RB' : 'LB');
  const driveFireBit = APEX_BTN_BITS[driveFireBtn] || 32;
  const handbrakeBtn = v.driveHandbrakeButton || (gta6 ? 'A' : 'RB');
  const handbrakeBit = APEX_BTN_BITS[handbrakeBtn] || 16;

  apexSurface.dataset.mode = v.mode;
  apexSurface.dataset.preset = preset;
  apexSurface.classList.toggle('weapon-wheel', v.weaponWheel);
  apexSurface.classList.toggle('inertia', v.inertia);
  apexSurface.classList.toggle('braking', v.brake);
  apexSurface.classList.toggle('cruising', v.cruise);

  apexModeBtn.textContent = drive ? '驾驶' : '步行';
  apexModeBtn.setAttribute('aria-pressed', String(drive));
  const heldTopIds = new Set(apexTopPointers.values());
  for (const btn of apexTopButtons) {
    const id = btn.dataset.top;
    if (id === 'Mode') continue;
    const bit = APEX_TOP_BITS[id] || 0;
    const isDown = heldTopIds.has(id) || (id === 'LB' ? (!(drive && driveFireBtn === 'LB') && Boolean(s[6] & bit)) : Boolean(s[6] & bit));
    btn.classList.toggle('down', isDown);
    if (id === 'LB') btn.classList.toggle('wheel', v.weaponWheel);
  }

  const trigPtr = v.pointers.find(p => p.role === 'triggerIsland');
  apexRest.classList.toggle('active', Boolean(trigPtr && trigPtr.y < ApexEngine.ZONES.triggerIsland.restBottom));
  const fireVal = drive ? s[4] : s[5];
  apexFireLabel.textContent = drive ? 'LT 刹车' : 'RT';
  apexFireVal.textContent = Math.round(fireVal * 100) + '%';
  apexFireFill.style.width = (fireVal * 100).toFixed(1) + '%';
  apexFire.classList.toggle('active', fireVal > 0);
  apexFire.classList.toggle('braking', v.brake);

  const leftPtr = v.pointers.find(p => p.role === 'leftStick');
  apexLeftTag.textContent = drive ? '水平转向轨' : (sprintBtn === 'L3' ? '移动 · 85% 冲刺(LS)' : '移动 · 85% 冲刺(A)');
  apexLeft.classList.toggle('active', Boolean(leftPtr));
  apexLeft.classList.toggle('sprinting', v.sprint);
  apexSprintBadge.hidden = !v.sprint;
  if (v.leftOrigin) {
    const z = ApexEngine.ZONES.leftStick;
    const ox = Math.min(100, Math.max(0, (v.leftOrigin.x - z.x1) / (z.x2 - z.x1) * 100));
    const oy = Math.min(100, Math.max(0, (v.leftOrigin.y - z.y1) / (z.y2 - z.y1) * 100));
    apexStickBase.style.left = ox.toFixed(2) + '%';
    apexStickBase.style.top = oy.toFixed(2) + '%';
  } else {
    apexStickBase.style.left = '50%';
    apexStickBase.style.top = '50%';
  }
  apexStickKnob.style.left = (50 + s[0] * 50).toFixed(2) + '%';
  apexStickKnob.style.top = (drive ? 50 : 50 + s[1] * 50).toFixed(2) + '%';

  const dpadPtr = v.pointers.some(p => p.role === 'dpad');
  apexDpad.classList.toggle('active', dpadPtr || s[7] !== 0);
  for (const arm of apexDpadArms) arm.classList.toggle('on', Boolean(s[7] & (+arm.dataset.dir)));

  apexRightTag.textContent = v.weaponWheel ? '武器轮盘 · 8 向选区'
    : v.inertia ? '惯性滑行' : drive ? '车载视角' : '视角画布';
  const trackPtr = v.pointers.find(p => p.role === 'trackpad');
  apexTrackDot.classList.toggle('visible', Boolean(trackPtr));
  if (trackPtr) {
    const rz = ApexEngine.ZONES.rightCanvas;
    apexTrackDot.style.left = ((trackPtr.x - rz.x1) / (rz.x2 - rz.x1) * 100).toFixed(2) + '%';
    apexTrackDot.style.top = ((trackPtr.y - rz.y1) / (rz.y2 - rz.y1) * 100).toFixed(2) + '%';
  }
  apexWheel.hidden = !v.weaponWheel;
  const activeSector = v.weaponWheel && Math.hypot(s[2], s[3]) > 0.1
    ? (Math.round(Math.atan2(s[3], s[2]) * 4 / Math.PI) + 8) % 8 : -1;
  for (const dot of apexWheelSectors) dot.classList.toggle('on', +dot.dataset.sector === activeSector);

  apexCapsuleKey.textContent = drive ? driveFireBtn : 'LT';
  apexCapsuleSub.textContent = drive ? '开火' : '开镜';
  const capActive = v.pointers.some(p => p.role === 'capsule') ||
    (drive ? Boolean(s[6] & driveFireBit) : s[4] > 0);
  apexCapsule.classList.toggle('active', capActive);

  apexDialYSub.textContent = drive ? '长按' : (gta6 ? '互动' : '');
  apexDialXSub.textContent = drive ? '切枪' : (gta6 ? '换弹' : '');
  apexDialASub.textContent = drive ? '' : (gta6 ? '跳跃' : '');
  apexDialBSub.textContent = drive ? '低头' : (gta6 ? '蹲伏' : '');
  apexDialRbKey.textContent = drive ? handbrakeBtn : 'RB';
  apexDialRbSub.textContent = drive ? '手刹' : (gta6 ? '掩体' : '');
  const dialPtr = v.pointers.find(p => p.role === 'dial');
  let dialDir = null;
  if (dialPtr) {
    const dx = dialPtr.x - dialPtr.downX, dy = dialPtr.y - dialPtr.downY;
    if (Math.hypot(dx, dy) < 12) dialDir = 'A';
    else if (Math.abs(dx) >= Math.abs(dy)) dialDir = dx < 0 ? 'X' : 'B';
    else dialDir = dy < 0 ? 'Y' : 'RB';
  }
  apexDial.classList.toggle('active', Boolean(dialPtr));
  for (const seg of apexDialSegs) {
    const name = seg.dataset.dial;
    seg.classList.toggle('aim', dialDir === name);
    let lit = false;
    if (drive && name === 'RB') {
      lit = Boolean(s[6] & handbrakeBit) && (handbrakeBtn !== 'A' || dialDir === 'RB');
    } else if (drive && name === 'A' && handbrakeBtn === 'A' && dialDir === 'RB') {
      lit = false;
    } else {
      lit = Boolean(s[6] & APEX_DIAL_BITS[name]);
    }
    seg.classList.toggle('lit', lit);
  }

  apexThrottle.hidden = !drive;
  const thrVal = drive ? s[5] : 0;
  apexThrottle.classList.toggle('armed', v.throttleArmed);
  apexThrottle.classList.toggle('cruising', v.cruise);
  apexThrottle.classList.toggle('blocked', v.brake);
  apexThrottle.classList.toggle('has-fill', thrVal > 0);
  apexCruiseSlot.classList.toggle('locked', v.cruise);
  apexThrottleFill.style.height = (thrVal * 100).toFixed(1) + '%';
  apexThrottleVal.textContent = v.cruise ? '巡航' : Math.round(thrVal * 100) + '%';
}
for (const el of drawer.querySelectorAll('input, select')) {
  const key = 'pad.'+el.id;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null) {
      if (el.type === 'checkbox') el.checked = saved === 'true';
      else if (!el.options || [...el.options].some(o=>o.value===saved)) el.value = saved;
    }
  } catch {}
  function update() {
    const value = settings[el.id] = el.type === 'checkbox' ? el.checked :
      el.type === 'range' ? +el.value : el.value;
    if (el.type === 'range') {
      el.nextElementSibling.textContent = el.id === 'apexGamma' ? (value / 10).toFixed(1) : value + '%';
    }
    if (el.id === 'size') surface.style.setProperty('--size',value/100);
  }
  update();
  el.oninput = () => {
    update();
    try { localStorage.setItem(key,settings[el.id]); } catch {}
    if (el.id === 'layout') center('layout');
    if (el.id === 'apex-gyro') applyApexGyro(settings['apex-gyro'], true);
    else if (el.id === 'apexPreset' || el.id === 'apexDeadzone' || el.id === 'apexGamma' || el.id === 'apex-dtap') syncApexConfig();
    build();
  };
}
function applyUrlMode(mode) {
  if (mode === 'joycon') settings.layout = $('#layout').value = 'joycon';
}
applyUrlMode(new URLSearchParams(location.search).get('mode'));
syncApexConfig();
if (settings['apex-gyro']) applyApexGyro(true, false);
renderJoyconMeter();
const grid=$('#grid'), pulse=$('#pulse'), area=$('#area');
const controls = Object.fromEntries(['LB','X','Y','B','A','RB','L3','R3','View','Menu','Guide']
  .map((id,i)=>[id,keys.find(k=>+k.dataset.bit===i)]));
Object.assign(controls,{LeftStick:sticks[0],RightStick:sticks[1],Dpad:hat,LT:triggers[0],RT:triggers[1]});
const nativePulse = !navigator.vibrate && 'switch' in pulse.firstElementChild &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1));
let board, calibration, profiles={}, min=12, max=26;
try {
  profiles=JSON.parse(localStorage.getItem('pad.voronoiSeeds')) || {};
  if (typeof profiles!=='object' || Array.isArray(profiles)) profiles={};
  const a=+localStorage.getItem('pad.areaMin'), b=+localStorage.getItem('pad.areaMax');
  if (a>1.5 && b>a && Number.isFinite(b)) { min=a; max=b; }
} catch {}
const orientation=()=>surface.clientWidth>=surface.clientHeight?'wide':'tall';
function svg(parent,name,attrs={},text='') {
  const node=document.createElementNS('http://www.w3.org/2000/svg',name);
  for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,v);
  node.textContent=text;
  parent.append(node);
  return node;
}
function build() {
  const apex=isApex(), mesh=isGrid(), joycon=isJoycon();
  controller.classList.toggle('apex',apex);
  controller.classList.toggle('mesh',mesh);
  controller.classList.toggle('joycon',joycon);
  drawer.classList.toggle('apex-mode',apex);
  drawer.classList.toggle('joycon-mode',joycon);
  (apex?apexSurface:joycon?joyconSurface:surface).append(pulse);
  pulse.hidden=!(nativePulse && settings.haptic);
  syncMotionListener();
  if (!active) {
    stopApexLoop();
    if (apex) renderApex();
    if (joycon) { paintJoycon(); renderJoyconMeter(); }
    return;
  }
  if (!pulse.hidden) {
    // Safari may enforce the intrinsic switch dimensions. Scale its real tap target.
    const input=pulse.firstElementChild;
    input.style.transform='scale('+pulse.clientWidth/(input.offsetWidth||1)+','+
      pulse.clientHeight/(input.offsetHeight||1)+')';
  }
  if (apex) {
    syncApexConfig();
    renderApex();
    startApexLoop();
    return;
  }
  stopApexLoop();
  if (joycon) {
    paintJoycon();
    renderJoyconMeter();
    return;
  }
  if (!mesh) return;
  const {width:w,height:h}=surface.getBoundingClientRect();
  if (!w || !h) return;
  grid.replaceChildren();
  board=Voronoi.diagram(w,h,Voronoi.sites(w,h,profiles[orientation()]));
  for (const c of board.cells) {
    const {id,points}=c, el=controls[id];
    const g=c.g=svg(grid,'g',{'data-key':id});
    g.style.setProperty('--accent',getComputedStyle(el).getPropertyValue('--key')||'#8ce3c6');
    svg(g,'polygon',{points:points.join(' '),'aria-label':id});
    // Blend site and vertex mean (both inside), fit a glyph to the nearest edge.
    const mean=i=>points.reduce((sum,p)=>sum+p[i],0)/points.length;
    const x=c.cx=.45*c.x+.55*mean(0);
    const system=['View','Guide','Menu'].includes(id);
    const y=c.cy=system ? c.y : .45*c.y+.55*mean(1);
    const dist=Math.min(...points.map(([a,b],i)=>{
      const [u,v]=points[(i+1)%points.length];
      return Math.abs((u-a)*(y-b)-(v-b)*(x-a))/(Math.hypot(u-a,v-b)||1);
    }));
    const r=Math.min(dist*.87,Math.min(w,h)*.16)*settings.size/100;
    c.radius=r;
    const clip=svg(g,'clipPath',{id:'clip'+id});
    svg(clip,'path',{d:'M'+points.join('L')+'Z'});
    const clipped=svg(g,'g',{'clip-path':'url(#clip'+id+')'});
    const mark=c.mark=svg(clipped,'g',{transform:'translate('+x+' '+y+')'});
    if (el.dataset.stick!=null) {
      svg(mark,'circle',{r,class:'ring'});
      svg(mark,'circle',{r:r*.87,class:'ticks'});
      c.ball=svg(mark,'circle',{r:r*.45,class:'ball'});
      svg(mark,'text',{'font-size':r*.39},id[0]);
    } else if (el===hat) {
      for (const deg of [0,180,270,90])
        svg(mark,'path',{transform:'rotate('+deg+') scale('+r/50+')',d:'M-11 -15V-46H11V-15L0 -5Z'});
    } else if (el.dataset.trigger) {
      const size=Math.min(20,r*.62);
      svg(mark,'text',{y:-size*.38,'font-size':size},id);
      c.percent=svg(mark,'text',{y:size*.58,'font-size':size*.62,class:'pct'},'0%');
      svg(mark,'rect',{x:-r,y:r*.77,width:2*r,height:3,rx:1.5});
      c.fill=svg(mark,'rect',{x:-r,y:r*.77,width:0,height:3,rx:1.5,class:'fill'});
    } else {
      const face=faces.includes(el);
      if (face) svg(mark,'circle',{r:Math.min(24,r*.85),class:'badge'});
      svg(mark,'text',{'font-size':face?Math.min(26,r):Math.min(id.length>2?13:19,r*2.4/id.length),
        class:face?'letter':''},id);
    }
  }
  paint();
}
function illuminate() {
  if (!isGrid() || !board) return;
  for (const c of board.cells) {
    const el=controls[c.id], t=[...touches.values()].find(t=>t.el===el);
    c.g.classList.toggle('lit',el.classList.contains('down') || el.classList.contains('held'));
    if (c.ball) {
      c.mark.setAttribute('transform','translate('+(t?t.x-t.left:c.cx)+' '+(t?t.y-t.top:c.cy)+')');
      c.ball.setAttribute('cx',t?.dx||0);
      c.ball.setAttribute('cy',t?.dy||0);
      c.mark.lastChild.style.opacity=t?0:1;
    }
    if (el===hat) [...c.mark.children].forEach((p,i)=>p.classList.toggle('on',!!(state[7]&(1<<i))));
    if (c.fill) {
      const amount=state[el.dataset.trigger];
      c.fill.setAttribute('width',amount*c.radius*2);
      c.percent.textContent=Math.round(amount*100)+'%';
    }
  }
}
function chooseLayout(value) {
  settings.layout=$('#layout').value=value;
  try { localStorage.setItem('pad.layout',value); } catch {}
  center('layout');
  build();
}
function guide() {
  const c=calibration && Voronoi.prompt(calibration.samples.length+1);
  $('#cue').hidden=!c;
  $('#bar').hidden=!!c;
  controller.classList.toggle('learning',!!c);
  if (c) $('#cue output').textContent=c.label+' · '+c.round+'/2　'+c.step+'/26';
  if (socket?.readyState===WebSocket.OPEN) socket.send(JSON.stringify({cal:c||null}));
}
function cancelCalibration() {
  if (!calibration) return;
  calibration=null;
  guide();
  chooseLayout(calibrationLayout);
}
let calibrationLayout;
$('#calibrate').onclick=()=>{
  center('calibrate');
  drawer.close();
  calibrationLayout=settings.layout;
  settings.layout='grid';
  build();
  calibration={samples:[]};
  guide();
};
$('#cancel').onclick=cancelCalibration;
$('#reset').onclick=()=>{
  profiles={};
  try { localStorage.removeItem('pad.voronoiSeeds'); } catch {}
  chooseLayout('grid');
  drawer.close();
};
function sample(e) {
  const {left,top,width,height}=surface.getBoundingClientRect();
  const {samples}=calibration;
  samples.push([(e.clientX-left)/width,(e.clientY-top)/height]);
  buzz();
  if (samples.length<26) return guide();
  const raw={};
  Voronoi.targets.forEach((id,i)=>raw[id]=samples[i*2].map((n,j)=>(n+samples[i*2+1][j])/2));
  const safe=Voronoi.sites(width,height,raw).filter(s=>Voronoi.targets.includes(s.id));
  profiles[orientation()]=Object.fromEntries(safe.map(s=>[s.id,[s.x/width,s.y/height]]));
  try { localStorage.setItem('pad.voronoiSeeds',JSON.stringify(profiles)); } catch {}
  calibration=null;
  guide();
  chooseLayout('grid');
}
function radius(p) {
  const rx=p.radiusX??p.width/2, ry=p.radiusY??p.height/2;
  return rx>0 && ry>0 ? Math.sqrt(rx*ry) : 0;
}
let lastRadius=0, countdown;
function showRange(note='') {
  $('#range').textContent=min+' → '+max+' px　'+note;
}
function saveRange(a,b) {
  if (!(a>1.5 && b>a)) return showRange('请保持轻点值小于重压值');
  clearInterval(countdown);
  min=a; max=b;
  try { localStorage.setItem('pad.areaMin',min); localStorage.setItem('pad.areaMax',max); } catch {}
  showRange('已保存');
}
$('#pressure').onclick=()=>{
  drawer.close();
  area.showModal();
  lastRadius=0;
  $('#radius').textContent='在此按压';
  showRange();
};
$('#finish').onclick=()=>{area.close();drawer.showModal();};
$('#clearArea').onclick=()=>saveRange(12,26);
$('#light').onclick=()=>saveRange(lastRadius,max);
$('#heavy').onclick=()=>lastRadius?saveRange(min,lastRadius):showRange('请先按压');
area.onclose=()=>clearInterval(countdown);
function measure(p) {
  const r=radius(p);
  if (r>1.5 || !lastRadius) {
    lastRadius=r>1.5?Math.round(r*10)/10:0;
    $('#radius').textContent=lastRadius?lastRadius+' px':'无半径数据 · 已启用下滑';
  }
}
$('#radius').onpointerdown=e=>{
  lastRadius=0;
  e.currentTarget.setPointerCapture(e.pointerId);
  measure(e);
  clearInterval(countdown);
  let left=5;
  showRange('采样中 · 5 s');
  countdown=setInterval(()=>{
    showRange(--left?'采样中 · '+left+' s':'可记录当前半径');
    if (!left) clearInterval(countdown);
  },1000);
};
$('#radius').onpointermove=e=>{if (e.buttons) measure(e);};
function squeeze(t,r) {
  t.r=r>1.5?(t.r ? .35*t.r+.65*r : r):0;
  state[t.el.dataset.trigger]=round(Voronoi.trigger(settings.mode,t.r,t.py-t.start,
    Math.min(96,surface.clientHeight*.25),min,max));
}
function schedule() {
  if (!scheduled) scheduled=requestAnimationFrame(()=>{scheduled=null;send();});
}
// Pointer IDs and Touch identifiers are different namespaces. Bind once at contact.
const contacts=new Map(), pendingTouches=new Map();
function bindContact(t,p) {
  t.touchId=p.identifier;
  t.touchForce=p.force;
  t.touchRadius=radius(p);
  contacts.set(p.identifier,t);
  pendingTouches.delete(p.identifier);
}
for (const type of ['touchstart','touchmove','touchend','touchcancel']) {
  document.addEventListener(type,e=>{
    for (const p of e.changedTouches) {
      if (type==='touchend' || type==='touchcancel') { contacts.delete(p.identifier); pendingTouches.delete(p.identifier); continue; }
      if (p.target===$('#radius')) { measure(p); continue; }
      if (!surface.contains(p.target) || calibration) continue;
      if (type==='touchstart') {
        const candidates=[...touches.values()].filter(t=>t.touchId==null);
        const distance=t=>Math.hypot(t.px-p.clientX,t.py-p.clientY);
        const match=candidates.sort((a,b)=>distance(a)-distance(b))[0];
        if (!match || distance(match)>5) {
          pendingTouches.set(p.identifier,p);
          continue;
        }
        bindContact(match,p);
      }
      const t=contacts.get(p.identifier);
      if (!t || touches.get(t.id)!==t) continue;
      t.touchForce=p.force;
      t.touchRadius=radius(p);
      if (t.el.dataset.trigger) {
        t.py=p.clientY;
        squeeze(t,t.touchRadius>1.5?t.touchRadius:t.pointerRadius);
        paint(); schedule();
      }
    }
  },{passive:true});
}
function hitAt(e) {
  const b=surface.getBoundingClientRect();
  if (isGrid()) return board.pickCell(e.clientX-b.left,e.clientY-b.top);
  return document.elementsFromPoint(e.clientX,e.clientY).find(el=>el.matches('#surface button,.dial,.hat,.diamond'));
}

let wake;
async function keepAwake() {
  if (!active || wake || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!active || wake) return await lock.release();
    wake = lock;
    lock.onrelease = ()=>{ if (wake===lock) wake=null; };
  } catch {}
}
function paint() {
  state[6] = 0;
  for (const t of touches.values()) if (t.bit != null) state[6] |= 1<<t.bit;
  keys.forEach(b=>b.classList.toggle('down',!!(state[6] & (1<<b.dataset.bit))));
  [...hat.children].forEach((b,i)=>b.classList.toggle('down',!!(state[7] & (1<<i))));
  illuminate();
  triggers.forEach((b,i)=>b.firstElementChild.style.width = state[i+4]*72+'%');
}
function buzz() {
  if (settings.haptic) { try { navigator.vibrate?.(9); } catch {} }
}
const round = x => Math.round(1000*x)/1000;
function stick(t,e) {
  const dx = e.clientX-t.x, dy = e.clientY-t.y;
  const distance = Math.hypot(dx,dy);
  const radius = t.rect.width*.32;
  const unit = Math.min(1,distance/radius);
  const dead = (t.axis ? settings.right : settings.left)/100;
  let amount = Math.max(0,(unit-dead)/(1-dead));
  if (t.axis) {
    if (settings.curve==='fine') amount **= 1.7;
    amount = Math.min(1,amount*settings.gain/100);
  }
  const x = dx/(distance||1), y = dy/(distance||1);
  state[t.axis] = round(x*amount);
  state[t.axis+1] = round(y*amount);
  t.dx=x*unit*radius; t.dy=y*unit*radius;
  t.el.firstElementChild.style.transform = 'translate('+x*unit*radius+'px,'+y*unit*radius+'px)';
}
function move(e) {
  const t = touches.get(e.pointerId);
  if (!t) return;
  const {el,rect} = t;
  if (t.axis != null) stick(t,e);
  else if (el===hat) {
    const x = e.clientX-t.x, y = e.clientY-t.y;
    const sector = (Math.round(Math.atan2(y,x)*4/Math.PI)+8)%8;
    state[7] = Math.hypot(x,y)<rect.width*.1 ? 0 : [8,10,2,6,4,5,1,9][sector];
  } else if (el.dataset.trigger) {
    t.py=e.clientY;
    t.pressure=e.pressure;
    t.pointerRadius=radius(e);
    if (!(t.touchRadius>1.5)) squeeze(t,t.pointerRadius);
    else if (e.type==='pointerdown' || settings.mode!=='area') squeeze(t,t.touchRadius);
  } else if (t.face) {
    const previous = t.bit;
    const cell=hitAt(e);
    const hit=isGrid()?controls[cell?.id]:cell;
    if (faces.includes(hit)) t.bit = +hit.dataset.bit;
    else if (hit!==el.parentElement) t.bit = null;
    if (previous===t.bit) return;
    if (t.bit!=null) buzz();
  } else return;
  paint();
  // Allow touchstart to supply a missing pointer radius before sending full pressure.
  if (e.type==='pointerdown' && el.dataset.trigger && settings.mode==='area' &&
      e.pointerType==='touch' && !t.r) schedule();
  else if (e.type==='pointerdown' || t.face) send();
  else schedule();
}
function release(e) {
  const t = touches.get(e.pointerId);
  if (!t) return;
  clearTimeout(t.delay);
  touches.delete(e.pointerId);
  if (t.axis != null) {
    state[t.axis] = state[t.axis+1] = 0;
    t.el.firstElementChild.style.transform = '';
  }
  if (t.el.dataset.trigger) state[+t.el.dataset.trigger] = 0;
  if (t.el===hat) state[7] = 0;
  t.el.classList.remove('held');
  paint();
  send();
}
function apexEvent(e) {
  return {
    pointerId: e.pointerId,
    clientX: e.clientX,
    clientY: e.clientY,
    rect: apexSurface.getBoundingClientRect(),
    radius: radius(e),
    pointerType: e.pointerType
  };
}
for (const btn of apexTopButtons) {
  const id = btn.dataset.top;
  btn.onpointerdown = e => {
    if (!active || !isApex() || !apexEngine || drawer.open || area.open || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try { btn.setPointerCapture(e.pointerId); } catch {}
    apexTopPointers.set(e.pointerId, id);
    apexEngine.pressTopbar(id, true);
    buzz();
    renderApex();
  };
  const endTop = e => {
    if (!apexTopPointers.has(e.pointerId)) return;
    const heldId = apexTopPointers.get(e.pointerId);
    apexTopPointers.delete(e.pointerId);
    if (!active || !isApex() || !apexEngine) return;
    apexEngine.pressTopbar(heldId, false);
    renderApex();
  };
  btn.onpointerup = endTop;
  btn.onlostpointercapture = endTop;
  btn.onpointercancel = () => {
    apexTopPointers.clear();
    apexPointers.clear();
    if (!active || !isApex() || !apexEngine) return;
    apexEngine.pointerCancel();
    renderApex();
  };
  btn.onclick = e => {
    if (e.detail !== 0 || !active || !isApex() || !apexEngine || drawer.open || area.open) return;
    apexEngine.pressTopbar(id, true);
    apexEngine.pressTopbar(id, false);
    renderApex();
  };
}
apexSurface.onpointerdown = e => {
  if (!active || !isApex() || !apexEngine || drawer.open || area.open || e.button !== 0) return;
  if (e.target.closest('#apex-topbar')) return;
  if (pulse.hidden) e.preventDefault();
  try { e.target.setPointerCapture(e.pointerId); } catch {}
  apexPointers.add(e.pointerId);
  const ev = apexEvent(e);
  apexEngine.pointerDown(ev);
  const {x, y} = ApexEngine.toLogical(ev.clientX, ev.clientY, ev.rect);
  const role = ApexEngine.hitZone(x, y, apexEngine.getMode());
  if (role === 'capsule' || role === 'dial' ||
      (role === 'triggerIsland' && y >= ApexEngine.ZONES.triggerIsland.restBottom && ev.radius <= 28)) {
    buzz();
  }
  renderApex();
};
apexSurface.onpointermove = e => {
  if (!active || !isApex() || !apexEngine || !apexPointers.has(e.pointerId)) return;
  apexEngine.pointerMove(apexEvent(e));
  renderApex();
};
function apexPointerEnd(e) {
  if (!apexPointers.delete(e.pointerId)) return;
  if (!active || !isApex() || !apexEngine) return;
  apexEngine.pointerUp(apexEvent(e));
  renderApex();
}
apexSurface.onpointerup = apexPointerEnd;
apexSurface.onlostpointercapture = apexPointerEnd;
apexSurface.onpointercancel = () => {
  apexPointers.clear();
  apexTopPointers.clear();
  if (!active || !isApex() || !apexEngine) return;
  apexEngine.pointerCancel();
  renderApex();
};
function paintJoycon() {
  let mask = 0;
  for (const t of joyconTouches.values()) {
    if (t.bit != null) mask |= 1 << t.bit;
  }
  state[6] = mask;
  for (const btn of joyconButtons) {
    btn.classList.toggle('down', Boolean(mask & (1 << Number(btn.dataset.jcBit))));
  }
}
function pickJoyconFace(clientX, clientY) {
  const direct = document.elementsFromPoint(clientX, clientY)
    .find(el => el.matches('#joycon-diamond [data-jc="face"]'));
  if (direct) return direct;
  const dr = joyconDiamond.getBoundingClientRect();
  if (!dr.width || !dr.height) return null;
  const pad = 12;
  if (clientX < dr.left - pad || clientX > dr.right + pad ||
      clientY < dr.top - pad || clientY > dr.bottom + pad) return null;
  const cx = dr.left + dr.width / 2, cy = dr.top + dr.height / 2;
  if (Math.hypot(clientX - cx, clientY - cy) < dr.width * 0.1) return null;
  let best = null, bestDist = Infinity;
  for (const btn of joyconFaces) {
    const r = btn.getBoundingClientRect();
    const d = Math.hypot(clientX - (r.left + r.width / 2), clientY - (r.top + r.height / 2));
    if (d < bestDist) { bestDist = d; best = btn; }
  }
  return bestDist <= dr.width * 0.44 ? best : null;
}
function updateJoyconStick(t, clientX, clientY) {
  const dx = clientX - t.originX;
  const dy = clientY - t.originY;
  const dist = Math.hypot(dx, dy);
  const scale = 1 / Math.max(t.travelR, dist);
  const rawX = dx * scale;
  const rawY = dy * scale;
  const unit = Math.min(1, dist / t.travelR);
  if (dist > t.travelR) {
    t.originX = clientX - rawX * t.travelR;
    t.originY = clientY - rawY * t.travelR;
  }
  const dead = 0.08;
  const mag = Math.hypot(rawX, rawY);
  const amount = mag <= dead ? 0 : Math.min(1, (mag - dead) / (1 - dead));
  state[0] = cleanZero(round((rawX / (mag || 1)) * amount));
  state[1] = cleanZero(round((rawY / (mag || 1)) * amount));
  const ox = clamp((t.originX - t.rect.left) / (t.rect.width || 1) * 100, 18, 82);
  const oy = clamp((t.originY - t.rect.top) / (t.rect.height || 1) * 100, 22, 78);
  joyconStickBase.style.left = ox.toFixed(2) + '%';
  joyconStickBase.style.top = oy.toFixed(2) + '%';
  joyconStickKnob.style.left = (50 + rawX * unit * 42).toFixed(2) + '%';
  joyconStickKnob.style.top = (50 + rawY * unit * 42).toFixed(2) + '%';
}
joyconGyroBtn.onclick = () => {
  toggleOrCalibrateJoyconGyro().catch(() => {
    setJoyconGyroUi('blocked', '开启陀螺仪', '请扫电脑端 HTTPS 安全二维码以解锁陀螺仪');
  });
};
joyconSurface.onpointerdown = e => {
  if (!active || !isJoycon() || drawer.open || area.open || e.button !== 0) return;
  if (e.target.closest('#joycon-gyro-btn')) return;
  const stack = document.elementsFromPoint(e.clientX, e.clientY);
  const hitStick = stack.find(el => el === joyconStickZone);
  const hitFace = stack.find(el => el.matches('#joycon-diamond [data-jc="face"]'));
  const hitDiamond = stack.find(el => el === joyconDiamond);
  const hitBtn = !hitFace && stack.find(el => el.matches('#joycon-surface [data-jc-bit]'));
  if (!hitStick && !hitFace && !hitDiamond && !hitBtn) return;
  if (pulse.hidden) e.preventDefault();
  try { joyconSurface.setPointerCapture(e.pointerId); } catch {}
  if (hitStick) {
    if ([...joyconTouches.values()].some(t => t.kind === 'stick')) return;
    const rect = joyconStickZone.getBoundingClientRect();
    const travelR = clamp(Math.min(rect.width, rect.height) * 0.22, 30, 48);
    const t = {kind: 'stick', rect, originX: e.clientX, originY: e.clientY, travelR};
    joyconTouches.set(e.pointerId, t);
    joyconStickZone.classList.add('active');
    updateJoyconStick(t, e.clientX, e.clientY);
    schedule();
    return;
  }
  if (hitFace || hitDiamond) {
    const face = hitFace || pickJoyconFace(e.clientX, e.clientY);
    if (!face) return;
    const t = {kind: 'face', bit: Number(face.dataset.jcBit)};
    joyconTouches.set(e.pointerId, t);
    paintJoycon();
    send();
    buzz();
    return;
  }
  if (hitBtn) {
    if ([...joyconTouches.values()].some(t => t.el === hitBtn)) return;
    const bit = Number(hitBtn.dataset.jcBit);
    const t = {kind: 'button', el: hitBtn, bit: bit === 10 ? null : bit};
    joyconTouches.set(e.pointerId, t);
    hitBtn.classList.add('held');
    if (bit === 10) {
      paintJoycon();
      t.delay = setTimeout(() => {
        if (joyconTouches.get(e.pointerId) !== t) return;
        t.bit = 10;
        paintJoycon();
        send();
        buzz();
      }, 600);
    } else {
      paintJoycon();
      send();
      buzz();
    }
  }
};
joyconSurface.onpointermove = e => {
  const t = joyconTouches.get(e.pointerId);
  if (!t || !active || !isJoycon()) return;
  if (t.kind === 'stick') {
    updateJoyconStick(t, e.clientX, e.clientY);
    schedule();
    return;
  }
  if (t.kind === 'face') {
    const hit = pickJoyconFace(e.clientX, e.clientY);
    const nextBit = hit ? Number(hit.dataset.jcBit) : null;
    if (nextBit === t.bit) return;
    t.bit = nextBit;
    paintJoycon();
    send();
    if (nextBit != null) buzz();
  }
};
function joyconPointerEnd(e) {
  const t = joyconTouches.get(e.pointerId);
  if (!t) return;
  clearTimeout(t.delay);
  joyconTouches.delete(e.pointerId);
  if (t.kind === 'stick') {
    state[0] = state[1] = 0;
    joyconStickZone.classList.remove('active');
    joyconStickBase.style.left = '50%';
    joyconStickBase.style.top = '50%';
    joyconStickKnob.style.left = '50%';
    joyconStickKnob.style.top = '50%';
  }
  if (t.el) t.el.classList.remove('held');
  paintJoycon();
  send();
}
joyconSurface.onpointerup = joyconSurface.onpointercancel = joyconSurface.onlostpointercapture = joyconPointerEnd;
surface.onpointerdown = e => {
  if (!active || isApex() || isJoycon() || drawer.open || area.open || e.button!==0) return;
  if (calibration) {
    if (e.isPrimary) sample(e);
    return;
  }
  const cell=hitAt(e);
  const el=isGrid()?controls[cell?.id]:cell;
  if (!el || el.matches('.diamond')) return;
  if (pulse.hidden) e.preventDefault();
  const face = faces.includes(el);
  if (!face && [...touches.values()].some(t=>t.el===el)) return;
  try { e.target.setPointerCapture(e.pointerId); } catch {}
  const {left,top}=surface.getBoundingClientRect();
  const rect = isGrid()?{left:left+cell.cx-cell.radius,top:top+cell.cy-cell.radius,
    width:cell.radius*2,height:cell.radius*2}:el.getBoundingClientRect();
  const t = {el,face,rect,x:rect.left+rect.width/2,y:rect.top+rect.height/2,start:e.clientY,
    id:e.pointerId,px:e.clientX,py:e.clientY,left,top};
  touches.set(e.pointerId,t);
  if (e.pointerType==='touch' && pendingTouches.size) {
    const distance=p=>Math.hypot(t.px-p.clientX,t.py-p.clientY);
    const p=[...pendingTouches.values()].sort((a,b)=>distance(a)-distance(b))[0];
    if (distance(p)<=5) bindContact(t,p);
  }
  if (!face) el.classList.add('held');
  if (el.dataset.stick) {
    t.axis = +el.dataset.stick*2;
    if (settings.origin==='float') { t.x=e.clientX; t.y=e.clientY; }
  }
  if (el.dataset.bit) {
    if (el.dataset.bit==='10') {
      paint();
      t.delay = setTimeout(()=>{ t.bit=10; paint(); send(); buzz(); },600);
      return;
    }
    t.bit = +el.dataset.bit;
    paint();
    send();
  } else move(e);
  if (t.axis==null) buzz();
};
surface.onpointermove = move;
surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = release;
controller.oncontextmenu = e => e.preventDefault();
$('#settings').onclick = ()=>{center('settings'); drawer.showModal();};
$('#done').onclick = ()=>drawer.close();
$('#full').onclick = async ()=>{
  center('fullscreen');
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { window.alert('请在 Safari 分享菜单中选择“添加到主屏幕”，从主屏幕打开后输入配对码。'); }
};
window.addEventListener('blur',()=>center('blur'));
window.addEventListener('focus',keepAwake);
window.addEventListener('resize',()=>{center('resize');cancelCalibration();build();});
function leave(reason = 'disconnect') { if (socket) offline('已断开，请重新扫码或输入新码。', reason); }
window.addEventListener('pagehide',()=>leave('pagehide'));
document.addEventListener('visibilitychange',()=>{if (document.hidden) leave('visibilitychange'); else keepAwake();});
$('#end').onclick = ()=>leave('disconnect');
const scanner = $('#scanner'), scanVideo = $('#scan-video'), scanFile = $('#scan-file');
const scanCanvas = document.createElement('canvas'), scanCtx = scanCanvas.getContext('2d', {willReadFrequently:true});
let scanStream = null, scanTimer = 0;
function parseScanned(text) {
  const raw = String(text || '').trim();
  if (/^[A-HJ-NP-Z2-9]{8}$/i.test(raw)) return {code:raw.toUpperCase()};
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const code = u.hash.slice(1).toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return null;
    if (!/^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(u.hostname)) return null;
    const mode = u.searchParams.get('mode');
    return u.origin === location.origin ? {code, mode} : {code, mode, redirect:u.href};
  } catch { return null; }
}
function decodeImageSource(source, sw, sh) {
  if (!window.jsQR || !sw || !sh) return null;
  const run = (sx, sy, cw, ch, maxDim) => {
    const s = Math.min(1, maxDim / Math.max(cw, ch));
    const w = Math.max(1, Math.round(cw * s)), h = Math.max(1, Math.round(ch * s));
    scanCanvas.width = w; scanCanvas.height = h;
    scanCtx.drawImage(source, sx, sy, cw, ch, 0, 0, w, h);
    const img = scanCtx.getImageData(0, 0, w, h);
    return window.jsQR(img.data, w, h, {inversionAttempts:'attemptBoth'});
  };
  const full = run(0, 0, sw, sh, 1280);
  if (full) return full;
  if (sw >= 400 && sh >= 400) return run(sw * 0.2, sh * 0.2, sw * 0.6, sh * 0.6, 960);
  return null;
}
function applyScanned(result) {
  if (!result) return false;
  if (result.redirect) location.href = result.redirect;
  else {
    if (result.mode) applyUrlMode(result.mode);
    connect(result.code);
  }
  return true;
}
function stopScanner() {
  clearTimeout(scanTimer);
  scanTimer = 0;
  scanStream?.getTracks().forEach(t=>t.stop());
  scanStream = null;
  scanVideo.srcObject = null;
  if (scanner?.open) scanner.close();
}
$('#scan-close').onclick = stopScanner;
scanner.addEventListener('close', stopScanner);
$('#scan').onclick = async () => {
  if (socket) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.jsQR) return scanFile.click();
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    scanVideo.srcObject = scanStream;
    scanner.showModal();
    await scanVideo.play();
    const tick = () => {
      if (!scanStream) return;
      if (scanVideo.readyState >= 2) {
        const hit = decodeImageSource(scanVideo, scanVideo.videoWidth, scanVideo.videoHeight);
        const parsed = hit && parseScanned(hit.data);
        if (parsed) { stopScanner(); applyScanned(parsed); return; }
      }
      scanTimer = setTimeout(tick, 150);
    };
    tick();
  } catch {
    stopScanner();
    scanFile.click();
  }
};
scanFile.onchange = async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || socket) return;
  $('#message').textContent = '正在识别二维码…';
  try {
    let hit = null;
    if (window.createImageBitmap) {
      const bmp = await createImageBitmap(file);
      try { hit = decodeImageSource(bmp, bmp.width, bmp.height); } finally { bmp.close(); }
    } else {
      const url = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = rej;
        r.readAsDataURL(file);
      });
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
      hit = decodeImageSource(img, img.naturalWidth, img.naturalHeight);
    }
    const parsed = hit && parseScanned(hit.data);
    if (!applyScanned(parsed)) $('#message').textContent = '未识别到有效配对二维码，请靠近屏幕重拍或手动输入配对码。';
  } catch {
    $('#message').textContent = '二维码读取失败，请重试或手动输入配对码。';
  }
};
login.onsubmit = e => {e.preventDefault(); connect(pin.value.trim().toUpperCase());};
setInterval(send,50);
function readCode() {
  const mode = new URLSearchParams(location.search).get('mode');
  if (mode) applyUrlMode(mode);
  if (!location.hash) return;
  const code = location.hash.slice(1);
  history.replaceState(null,'',location.pathname + location.search);
  connect(code);
}
window.addEventListener('hashchange',readCode);
readCode();
