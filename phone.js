'use strict';
const $ = s => document.querySelector(s);
const login = $('#login'), controller = $('#controller'), pin = $('#pin');
const sticks = [...document.querySelectorAll('[data-stick]')];
const touches = new Map();
let socket, active = false, timer, state = Array(8).fill(0), scheduled;
function send() {
  if (!active || socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount >= 2048) {
    socket.close();
    return;
  }
  socket.send(JSON.stringify(state));
}
function center() {
  for (const t of touches.values()) clearTimeout(t.delay);
  touches.clear();
  contacts.clear();
  pendingTouches.clear();
  state = Array(8).fill(0);
  sticks.forEach(s=>s.firstElementChild.style.transform = '');
  document.querySelectorAll('.down,.held').forEach(b=>b.classList.remove('down','held'));
  paint();
  send();
}
function offline(message) {
  clearTimeout(timer);
  center();
  active = false;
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
  pin.value = '';
  $('#go').disabled = true;
  $('#status').textContent = '连接中';
  const ws = socket = new WebSocket('ws://' + location.host + '/input');
  timer = setTimeout(()=>offline('连接超时，请检查网络后重新配对。'),5000);
  ws.onopen = () => { if (socket === ws) ws.send(code); };
  ws.onmessage = e => {
    if (socket !== ws) return;
    if (e.data.startsWith('rtt ')) {
      $('#rtt').textContent = e.data.slice(4)+' ms';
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
    center();
  };
  ws.onclose = e => {
    if (socket === ws) offline(e.code === 4001 ? '配对码无效或已有连接，请查看电脑接收页。' : '连接已断开，请重新扫码或输入新码。');
  };
}
const drawer = $('#drawer'), surface = $('#surface');
const keys = [...surface.querySelectorAll('[data-bit]')];
const faces = [...surface.querySelectorAll('.diamond button')];
const hat = $('#hat'), triggers = [...surface.querySelectorAll('.trigger')];
const settings = {};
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
    if (el.type === 'range') el.nextElementSibling.textContent = value+'%';
    if (el.id === 'size') surface.style.setProperty('--size',value/100);
  }
  update();
  el.oninput = () => {
    update();
    build();
    try { localStorage.setItem(key,settings[el.id]); } catch {}
  };
}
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
const isGrid=()=>settings.layout==='grid';
const orientation=()=>surface.clientWidth>=surface.clientHeight?'wide':'tall';
function svg(parent,name,attrs={},text='') {
  const node=document.createElementNS('http://www.w3.org/2000/svg',name);
  for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,v);
  node.textContent=text;
  parent.append(node);
  return node;
}
function build() {
  controller.classList.toggle('mesh',isGrid());
  pulse.hidden=!(nativePulse && settings.haptic);
  if (!active) return;
  if (!pulse.hidden) {
    // Safari may enforce the intrinsic switch dimensions. Scale its real tap target.
    const input=pulse.firstElementChild;
    input.style.transform='scale('+pulse.clientWidth/(input.offsetWidth||1)+','+
      pulse.clientHeight/(input.offsetHeight||1)+')';
  }
  if (!isGrid()) return;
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
  center();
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
surface.onpointerdown = e => {
  if (!active || drawer.open || area.open || e.button!==0) return;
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
  e.target.setPointerCapture(e.pointerId);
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
$('#settings').onclick = ()=>{center(); drawer.showModal();};
$('#done').onclick = ()=>drawer.close();
$('#full').onclick = async ()=>{
  center();
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { window.alert('请在 Safari 分享菜单中选择“添加到主屏幕”，从主屏幕打开后输入配对码。'); }
};
window.addEventListener('blur',center);
window.addEventListener('focus',keepAwake);
window.addEventListener('resize',()=>{center();cancelCalibration();build();});
function leave() { if (socket) offline('已断开，请重新扫码或输入新码。'); }
window.addEventListener('pagehide',leave);
document.addEventListener('visibilitychange',()=>{if (document.hidden) leave(); else keepAwake();});
$('#end').onclick = leave;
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
    return u.host === location.host ? {code} : {code, redirect:u.href};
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
  else connect(result.code);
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
setInterval(send,125);
function readCode() {
  if (!location.hash) return;
  const code = location.hash.slice(1);
  history.replaceState(null,'','/');
  connect(code);
}
window.addEventListener('hashchange',readCode);
readCode();
