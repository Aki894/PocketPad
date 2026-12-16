const $ = s => document.querySelector(s);
const feed = new EventSource('/events');
let deadline = 0;
let lastPair = null;
let partyState = {maxPlayers: 1, partyMode: false, useHttps: false, httpsUrl: null, slots: []};
const partyToggle = $('#party-toggle');
const httpsToggle = $('#https-toggle');
const httpsHint = $('#https-hint');
const singleMonitor = $('#single-monitor');
const partySlots = $('#party-slots');
const slotCards = new Map([...partySlots.querySelectorAll('.slot-card')].map(card => {
  const slot = Number(card.dataset.slot);
  return [slot, {
    card,
    status: card.querySelector('.slot-status'),
    rtt: card.querySelector('.slot-rtt'),
    count: card.querySelector('.slot-count'),
    kick: card.querySelector('.slot-kick'),
    stickBall: card.querySelector('.slot-stick-ball'),
    stickVal: card.querySelector('.slot-stick-val'),
    keys: [...card.querySelectorAll('.slot-key')].map(el => ({el, bit: Number(el.dataset.slotBit)})),
    motionBadge: card.querySelector('.motion-badge'),
    motionLabel: card.querySelector('.motion-label'),
    motionReadout: card.querySelector('.motion-readout'),
  }];
}));
function display(input, count) {
  document.querySelectorAll('.deck > div:not(.hat)').forEach((el,i) => {
    const [x,y] = input.slice(i*2);
    el.querySelector('b').style.transform = 'translate(' + (x*100) + '%, ' + (y*100) + '%)';
    el.querySelector('output').textContent = 'X ' + x.toFixed(2) + '   Y ' + y.toFixed(2);
  });
  document.querySelectorAll('.keys b').forEach((b,i)=>b.classList.toggle('down',!!(input[6] & (1<<i))));
  document.querySelectorAll('.meters label').forEach((el,i)=>{
    el.querySelector('progress').value = input[4+i];
    el.querySelector('output').textContent = Math.round(input[4+i]*100)+'%';
  });
  document.querySelectorAll('.hat b').forEach((b,i)=>b.classList.toggle('down',!!(input[7] & (1<<i))));
  if (!partyState.partyMode) $('#count').textContent = count + ' 帧';
}
function renderChrome() {
  const {partyMode, useHttps, httpsUrl, slots} = partyState;
  const connectedCount = slots.filter(s => s.connected).length;
  document.body.classList.toggle('party-mode', partyMode);
  partyToggle.setAttribute('aria-pressed', String(partyMode));
  partyToggle.dataset.mode = partyMode ? 'party' : 'single';
  partyToggle.textContent = partyMode ? '4 人派对 (Joy-Con) · 切回单人 1P' : '单人 1P · 切换 4 人派对 (Joy-Con)';
  httpsToggle.checked = Boolean(useHttps);
  httpsToggle.disabled = !httpsUrl && !useHttps;
  httpsHint.hidden = !useHttps;
  singleMonitor.hidden = partyMode;
  partySlots.hidden = !partyMode;
  $('#monitor-title').textContent = partyMode ? '4 人派对监控台' : '实时输入';
  if (!lastPair) return;
  const full = Boolean(lastPair.connected);
  $('#offline').hidden = true;
  $('#live').hidden = !full;
  $('#waiting').hidden = full;
  if (partyMode) {
    $('#waiting-title').textContent = connectedCount > 0 ? '扫码加入派对（' + connectedCount + '/4）' : '扫码加入 4 人派对';
    $('#waiting-sub').textContent = useHttps
      ? 'HTTPS 安全码已开启 · 扫码直进单边 Joy-Con 体感模式'
      : '扫码直进单边 Joy-Con · 开启 HTTPS 安全码可解锁三端陀螺仪';
    $('#live-title').textContent = '4 人已满员';
    $('#live-desc').textContent = '4 名玩家已全部加入，可在右侧槽位卡单独断开任意玩家。';
    $('#disconnect').textContent = '全部断开并换码';
    $('#live-rtt-label').textContent = '1P 延迟 · RTT';
    $('#status').textContent = full ? '4 人已满员' : connectedCount > 0 ? '4 人派对 · ' + connectedCount + '/4 在线' : '4 人派对 · 等待扫码';
    document.body.classList.toggle('paired', connectedCount > 0);
  } else {
    $('#waiting-title').textContent = '扫码连接';
    $('#waiting-sub').textContent = '使用同一可信局域网或 iPhone 有线热点';
    $('#live-title').textContent = '手柄已连接';
    $('#live-desc').textContent = '横握手机，按键或拖动摇杆查看输入。';
    $('#disconnect').textContent = '断开并换码';
    $('#live-rtt-label').textContent = '手机 ↔ 电脑 · RTT';
    $('#status').textContent = full ? '已连接' : '等待手机';
    document.body.classList.toggle('paired', full);
  }
}
function renderSlots(data) {
  partyState = data;
  let totalCount = 0;
  for (const s of data.slots || []) {
    const refs = slotCards.get(s.slot);
    if (!refs) continue;
    const connected = Boolean(s.connected);
    const input = Array.isArray(s.input) ? s.input : Array(8).fill(0);
    totalCount += s.count || 0;
    refs.card.classList.toggle('connected', connected);
    refs.status.textContent = connected ? '在线' : '等待加入';
    refs.rtt.textContent = connected && s.rtt != null ? s.rtt + ' ms' : '— ms';
    refs.count.textContent = (s.count || 0) + ' 帧';
    refs.kick.disabled = !connected;
    const lx = connected ? (input[0] || 0) : 0;
    const ly = connected ? (input[1] || 0) : 0;
    refs.stickBall.style.transform = 'translate(' + (lx * 100).toFixed(1) + '%, ' + (ly * 100).toFixed(1) + '%)';
    refs.stickVal.textContent = lx.toFixed(2) + ', ' + ly.toFixed(2);
    const mask = data.partyMode && connected ? (input[6] || 0) : 0;
    for (const {el, bit} of refs.keys) {
      el.classList.toggle('down', Boolean(mask & (1 << bit)));
    }
    const motionOn = connected && Boolean(s.hasMotion) && input.length === 14;
    refs.motionBadge.classList.toggle('active', motionOn);
    if (motionOn) {
      const [gx, gy, gz, ax, ay, az] = input.slice(8, 14);
      const roll = Math.round(Math.atan2(ax, Math.hypot(ay, az) || 1) * 180 / Math.PI);
      const pitch = Math.round(Math.atan2(ay, Math.hypot(ax, az) || 1) * 180 / Math.PI);
      refs.motionLabel.textContent = '陀螺仪已激活';
      refs.motionReadout.textContent = 'ω ' + gx.toFixed(1) + '/' + gy.toFixed(1) + '/' + gz.toFixed(1) + ' · 倾 ' + roll + '°/' + pitch + '°';
    } else {
      refs.motionLabel.textContent = connected ? '陀螺仪未启用' : '陀螺仪待机';
      refs.motionReadout.textContent = '';
    }
  }
  if (data.partyMode) $('#count').textContent = totalCount + ' 帧';
  renderChrome();
}
function tick() {
  const s = Math.max(0,Math.ceil((deadline-Date.now())/1000));
  $('#clock').textContent = s ? s + ' 秒后自动换码' : '正在换码…';
}
feed.addEventListener('pair', e => {
  const data = JSON.parse(e.data);
  lastPair = data;
  const {connected,url,code,picture,seconds} = data;
  if (!connected) {
    $('#qr').src = picture;
    $('#url').textContent = url;
    $('#code').textContent = code;
    deadline = Date.now()+1000*seconds;
    tick();
  } else {
    $('#qr').removeAttribute('src');
    $('#code').textContent = '';
  }
  renderChrome();
});
feed.addEventListener('slots', e => renderSlots(JSON.parse(e.data)));
function latency(ms) { $('#rtt').textContent = (ms ?? '—')+' ms'; }
feed.addEventListener('rtt', e => latency(JSON.parse(e.data)));
feed.addEventListener('pad', e => {
  const {input,count,rtt} = JSON.parse(e.data);
  display(input,count);
  latency(rtt);
});
function coach(c) {
  $('#coach').hidden=!c;
  $('#monitor').hidden=!!c;
  if (!c) return;
  $('#coach h1').textContent=c.label;
  $('#coach output').textContent='轻点第 '+c.round+' 次 / 2　 ·　 '+c.step+' / 26';
  $('#coach b').style.width=c.step/26*100+'%';
}
feed.addEventListener('cal',e=>coach(JSON.parse(e.data)));
feed.onerror = () => {
  coach(null);
  lastPair = null;
  $('#waiting').hidden = $('#live').hidden = true;
  $('#offline').hidden = false;
  document.body.classList.remove('paired');
  $('#status').textContent = '接收器离线';
  display(Array(8).fill(0),0);
  for (const refs of slotCards.values()) {
    refs.card.classList.remove('connected');
    refs.status.textContent = '等待加入';
    refs.rtt.textContent = '— ms';
    refs.count.textContent = '0 帧';
    refs.kick.disabled = true;
    refs.stickBall.style.transform = '';
    refs.stickVal.textContent = '0.00, 0.00';
    refs.keys.forEach(({el}) => el.classList.remove('down'));
    refs.motionBadge.classList.remove('active');
    refs.motionLabel.textContent = '陀螺仪待机';
    refs.motionReadout.textContent = '';
  }
};
$('#disconnect').onclick = () => fetch('/disconnect',{method:'POST'}).catch(()=>{});
async function postParty(payload) {
  const res = await fetch('/party', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
  return res.ok;
}
partyToggle.onclick = async () => {
  partyToggle.disabled = true;
  try {
    await postParty({maxPlayers: partyState.partyMode ? 1 : 4});
  } catch {}
  partyToggle.disabled = false;
};
httpsToggle.onchange = async () => {
  const desired = httpsToggle.checked;
  httpsToggle.disabled = true;
  try {
    const ok = await postParty({https: desired});
    if (!ok) httpsToggle.checked = Boolean(partyState.useHttps);
  } catch {
    httpsToggle.checked = Boolean(partyState.useHttps);
  }
  httpsToggle.disabled = !partyState.httpsUrl && !partyState.useHttps;
};
for (const [slot, refs] of slotCards) {
  refs.kick.onclick = () => fetch('/disconnect?slot=' + slot, {method: 'POST'}).catch(()=>{});
}
setInterval(tick,250);
display(Array(8).fill(0),0);

let driverActionUrl = null;
function renderDriver(d) {
  if (!d) return;
  const card = $('#driver-card');
  const badge = $('#driver-badge');
  const title = $('#driver-title');
  const msg = $('#driver-msg');
  const hint = $('#driver-hint');
  const guide = $('#driver-guide');
  const active = Boolean(d.active);
  card.classList.toggle('ready', active);
  badge.textContent = active ? '已启用' : '仅监控';
  title.textContent = d.driver && d.driver !== 'none' ? d.driver : '虚拟手柄驱动';
  msg.textContent = d.message || (active ? '虚拟手柄输出已启用' : '仅显示网页手柄输入，未接入系统或游戏。');
  if (d.guidance && !active) {
    hint.textContent = d.guidance;
    hint.hidden = false;
  } else {
    hint.textContent = '';
    hint.hidden = true;
  }
  driverActionUrl = !active ? (d.reason === 'input_monitoring_denied' && d.settingsUrl ? d.settingsUrl : d.installUrl || d.settingsUrl || null) : null;
  if (driverActionUrl && window.pocketpad?.openExternal) {
    guide.textContent = d.reason === 'input_monitoring_denied' ? '打开系统设置' : '下载驱动';
    guide.hidden = false;
  } else {
    guide.hidden = true;
  }
}

feed.addEventListener('mode', e => {
  if (JSON.parse(e.data).virtual) {
    $('#driver-card').classList.add('ready');
    $('#driver-badge').textContent = '已启用';
    if ($('#driver-msg').textContent === '仅显示网页手柄输入，未接入系统或游戏。') {
      $('#driver-msg').textContent = '正在向虚拟手柄发送输入';
    }
  }
});
feed.addEventListener('driver', e => renderDriver(JSON.parse(e.data)));

$('#driver-guide').onclick = () => {
  if (driverActionUrl) window.pocketpad?.openExternal?.(driverActionUrl);
};
$('#driver-recheck').onclick = async () => {
  const btn = $('#driver-recheck');
  btn.disabled = true;
  btn.textContent = '检测中…';
  try {
    const res = await fetch('/driver/recheck', { method: 'POST' });
    if (res.ok) renderDriver(await res.json());
  } catch {}
  btn.disabled = false;
  btn.textContent = '重新检测';
};
