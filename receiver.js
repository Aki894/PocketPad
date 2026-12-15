const $ = s => document.querySelector(s);
const feed = new EventSource('/events');
let deadline = 0;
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
  $('#count').textContent = count + ' 帧';
}
function tick() {
  const s = Math.max(0,Math.ceil((deadline-Date.now())/1000));
  $('#clock').textContent = s ? s + ' 秒后自动换码' : '正在换码…';
}
feed.addEventListener('pair', e => {
  const {connected,url,code,picture,seconds} = JSON.parse(e.data);
  $('#offline').hidden = true;
  $('#live').hidden = !connected;
  $('#waiting').hidden = connected;
  $('#status').textContent = connected ? '已连接' : '等待手机';
  document.body.classList.toggle('paired', connected);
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
});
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
  $('#waiting').hidden = $('#live').hidden = true;
  $('#offline').hidden = false;
  document.body.classList.remove('paired');
  $('#status').textContent = '接收器离线';
  display(Array(8).fill(0),0);
};
$('#disconnect').onclick = () => fetch('/disconnect',{method:'POST'}).catch(()=>{});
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
