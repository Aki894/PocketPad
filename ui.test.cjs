'use strict';
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const jsQR = require('jsqr');
const { once } = require('node:events');

async function run() {
  const child = spawn(process.execPath,['server.cjs','--no-open','--port','19765'], {stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    const line = await Promise.race([
      once(child.stdout,'data').then(([data])=>data.toString()),
      once(child,'exit').then(()=>{throw Error('接收器未启动');})
    ]);
    const [screen, base] = line.match(/http:\/\/[\d.:]+\/?/g);
    browser = await chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server']});
    const desk = await browser.newPage({viewport:{width:1280,height:800}});
    const mobile = await browser.newPage({viewport:{width:844,height:390},hasTouch:true,isMobile:true});
    const errors = [];
    for (const page of [desk,mobile]) {
      page.setDefaultTimeout(5000);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('console',m=>{if (m.type()==='error') console.error(m.text());});
    }
    await desk.goto(screen);
    await desk.waitForFunction(()=>document.querySelector('#qr').naturalWidth>0);
    const {bytes,size} = await desk.locator('#qr').evaluate(el=>{
      const c = document.createElement('canvas');
      c.width = c.height = el.naturalWidth;
      const ctx = c.getContext('2d');
      ctx.drawImage(el,0,0);
      return {bytes:Array.from(ctx.getImageData(0,0,c.width,c.width).data),size:c.width};
    });
    if (process.env.PAD_PREVIEW) await desk.screenshot({path: "test-results/desk.png"});
    const scanned = jsQR(Uint8ClampedArray.from(bytes),size,size).data;
    assert.equal(scanned,base + '#' + await desk.locator('#code').textContent());
    await mobile.goto(scanned);
    await mobile.locator('#controller').waitFor();
    assert.equal(mobile.url(),base);
    await desk.locator('#live').waitFor();
    console.log('PASS QR decoded → browser paired → URL cleared');
    const finger = await mobile.context().newCDPSession(mobile);
    const touch = (type,touchPoints)=>finger.send('Input.dispatchTouchEvent',{type,touchPoints});
    async function point(selector,id,x=0.5,y=0.5) {
      const b = await mobile.locator(selector).boundingBox();
      return {x:b.x+x*b.width, y:b.y+y*b.height,id};
    }
    async function bounds() {
      const issues = await mobile.locator('[data-stick],[data-bit],[data-trigger],#hat,#bar button').evaluateAll(els=>{
        const errors=[];
        for (const [i,el] of els.entries()) {
          const r=el.getBoundingClientRect();
          const x=r.left+r.width/2,y=r.top+r.height/2;
          if (r.left<0 || r.top<0 || r.right>innerWidth+1 || r.bottom>innerHeight+1 ||
              !el.contains(document.elementFromPoint(x,y))) errors.push(el.outerHTML);
          for (const other of els.slice(0,i)) {
            const b=other.getBoundingClientRect();
            if (el.closest('.diamond') && other.closest('.diamond')) {
              if (Math.hypot(x-b.left-b.width/2,y-b.top-b.height/2)>=(r.width+b.width)/2) continue;
            }
            if (r.left<b.right && r.right>b.left && r.top<b.bottom && r.bottom>b.top)
              errors.push([el.outerHTML,other.outerHTML]);
          }
        }
        return errors;
      });
      assert.deepEqual(issues,[],JSON.stringify(mobile.viewportSize())+JSON.stringify(issues));
    }
    await desk.waitForFunction(()=>/^[0-9]/.test(document.querySelector('#rtt').textContent));
    await mobile.waitForFunction(()=>/^[0-9]/.test(document.querySelector('#rtt').textContent));

    const zero = ()=>desk.waitForFunction(()=>!document.querySelector('.down') &&
      [...document.querySelectorAll('.deck output')].every(o=>o.textContent==='X 0.00   Y 0.00') &&
      [...document.querySelectorAll('progress')].every(o=>o.value===0));
    const tap=id=>mobile.locator('#'+id).tap();
    const preview=async(page,name)=>{
      if (process.env.PAD_PREVIEW) await page.screenshot({path:'test-results/'+name+'.png'});
    };
    const apexPt=async(lx,ly,id=1,r=1)=>mobile.evaluate(({lx,ly,id,r})=>{
      const b=document.querySelector('#apex-surface').getBoundingClientRect();
      return {id,x:b.left+lx*b.width/844,y:b.top+ly*b.height/390,radiusX:r,radiusY:r};
    },{lx,ly,id,r});
    async function apexBounds(mode) {
      const selectors=['#apex-topbar','#apex-trigger','#apex-left','#apex-dpad','#apex-capsule','#apex-dial','#bar button'];
      if (mode==='drive') selectors.push('#apex-throttle');
      const issues=await mobile.locator(selectors.join(',')).evaluateAll(els=>{
        const errs=[];
        for (const [i,el] of els.entries()) {
          const r=el.getBoundingClientRect();
          const x=r.left+r.width/2, y=r.top+r.height/2;
          if (r.width<=0 || r.height<=0 || r.left<-0.5 || r.top<-0.5 ||
              r.right>innerWidth+1 || r.bottom>innerHeight+1 ||
              !el.contains(document.elementFromPoint(x,y))) errs.push(el.id||el.outerHTML);
          for (const other of els.slice(0,i)) {
            const b=other.getBoundingClientRect();
            if (r.left<b.right-0.5 && r.right>b.left+0.5 && r.top<b.bottom-0.5 && r.bottom>b.top+0.5)
              errs.push([el.id||el.outerHTML,other.id||other.outerHTML]);
          }
        }
        return errs;
      });
      assert.deepEqual(issues,[],JSON.stringify(mobile.viewportSize())+' '+mode+' '+JSON.stringify(issues));
    }

    // 1. Default Apex layout & multi-viewport geometry
    assert.equal(await mobile.inputValue('#layout'),'apex');
    await mobile.locator('#apex-surface').waitFor();
    assert.equal(await mobile.locator('#apex-surface').getAttribute('data-mode'),'foot');
    for (const [width,height] of [[568,320],[667,375],[812,375],[932,430],[740,300],[1024,768],[844,390]]) {
      await mobile.setViewportSize({width,height});
      await mobile.waitForFunction(()=>document.querySelector('#apex-surface').getBoundingClientRect().width>0);
      await apexBounds('foot');
    }
    await preview(mobile,'apex-foot');

    // 2. Top-left dual-layer trigger island (rest ledge y∈[44,78) -> fire y>=78 -> release y<72)
    await touch('touchStart',[await apexPt(100,60,1)]);
    await mobile.waitForTimeout(40);
    assert.equal(await desk.evaluate(()=>document.querySelectorAll('progress')[1].value),0);
    await touch('touchMove',[await apexPt(100,95,1)]);
    await desk.waitForFunction(()=>document.querySelectorAll('progress')[1].value===1);
    await touch('touchMove',[await apexPt(100,60,1)]);
    await desk.waitForFunction(()=>document.querySelectorAll('progress')[1].value===0);
    await touch('touchEnd',[]);
    await zero();

    // 3. Bottom-left dynamic tether stick + sprint lock (>180ms -> L3 in GTA 6) + LT exit
    await touch('touchStart',[await apexPt(160,260,1)]);
    await touch('touchMove',[await apexPt(220,240,1)]);
    await desk.waitForFunction(()=>document.querySelector('.keys .down')?.textContent==='L3' &&
      !document.querySelector('.deck output').textContent.includes('X 0.00'));
    await touch('touchStart',[await apexPt(220,240,1),await apexPt(480,286,2)]);
    await desk.waitForFunction(()=>document.querySelector('progress').value===1 && !document.querySelector('.keys .down'));
    await touch('touchEnd',[]);
    await zero();

    // 4. Right trackpad 8px micro-swipe + Hold LT + 220ms roll bridge + Dial 5-state + D-pad
    await touch('touchStart',[await apexPt(600,160,1)]);
    await mobile.waitForTimeout(16);
    await touch('touchMove',[await apexPt(608,160,1)]);
    await desk.waitForFunction(()=>document.querySelectorAll('.deck output')[1].textContent!=='X 0.00   Y 0.00');
    await touch('touchEnd',[]);
    await zero();

    await touch('touchStart',[await apexPt(480,286,1)]);
    await desk.waitForFunction(()=>document.querySelector('progress').value===1);
    await mobile.waitForTimeout(16);
    await touch('touchMove',[await apexPt(510,286,1)]);
    await desk.waitForFunction(()=>document.querySelectorAll('.deck output')[1].textContent!=='X 0.00   Y 0.00');
    await touch('touchEnd',[]);
    await zero();

    // Roll bridge (<220ms after releasing capsule LT, tap dial center -> triggers LT + A)
    await touch('touchStart',[await apexPt(762,308,2)]);
    await touch('touchEnd',[]);
    await desk.waitForFunction(()=>document.querySelector('progress').value===1 &&
      [...document.querySelectorAll('.keys .down')].some(el=>el.textContent==='A'));
    await zero();

    // Dial 5-state: tap A, up Y, down RB, left X, right B
    for (const [dx,dy,label] of [[0,0,'A'],[0,-26,'Y'],[0,26,'RB'],[-26,0,'X'],[26,0,'B']]) {
      await touch('touchStart',[await apexPt(762,308,1)]);
      if (dx || dy) await touch('touchMove',[await apexPt(762+dx,308+dy,1)]);
      await touch('touchEnd',[]);
      await desk.waitForFunction(l=>[...document.querySelectorAll('.keys .down')].some(el=>el.textContent===l),label);
      await zero();
    }

    // Apex D-pad diagonal
    await touch('touchStart',[await apexPt(380,326,1)]);
    await touch('touchMove',[await apexPt(400,306,1)]);
    await desk.waitForFunction(()=>document.querySelectorAll('.hat .down').length===2);
    await touch('touchEnd',[]);
    await zero();

    // 5. Drive mode & P0-01 brake suppression + drive dial RB/Y
    await tap('apex-mode');
    assert.equal(await mobile.locator('#apex-surface').getAttribute('data-mode'),'drive');
    await apexBounds('drive');
    await preview(mobile,'apex-drive');

    // Slide throttle into cruise slot and dwell >300ms to lock cruise
    await touch('touchStart',[await apexPt(778,180,1)]);
    await touch('touchMove',[await apexPt(778,50,1)]);
    await desk.waitForFunction(()=>document.querySelectorAll('progress')[1].value===1);
    await mobile.waitForFunction(()=>document.querySelector('#apex-cruise-slot').classList.contains('locked'));
    // Press top-left brake while throttle touch stays on screen -> RT=0, LT>0
    const throttlePt=await apexPt(778,50,1);
    const brakePt=await apexPt(100,95,2);
    await touch('touchStart',[throttlePt,brakePt]);
    await desk.waitForFunction(()=>document.querySelectorAll('progress')[1].value===0 &&
      document.querySelector('progress').value>0);
    // Move old throttle touch and release brake -> RT must strictly stay 0
    await touch('touchMove',[await apexPt(778,52,1),brakePt]);
    await touch('touchEnd',[brakePt]);
    await desk.waitForFunction(()=>document.querySelector('progress').value===0 &&
      document.querySelectorAll('progress')[1].value===0);
    await touch('touchMove',[await apexPt(778,54,1)]);
    await mobile.waitForTimeout(50);
    assert.equal(await desk.evaluate(()=>document.querySelectorAll('progress')[1].value),0);
    await touch('touchEnd',[]);
    await zero();

    // Drive capsule: RB fire in GTA 6
    await touch('touchStart',[await apexPt(480,286,1)]);
    await desk.waitForFunction(()=>document.querySelector('.keys .down')?.textContent==='RB');
    await touch('touchEnd',[]);
    await zero();

    // Drive dial: down holds A handbrake and clears cruise, up <350ms does not fire Y, up >=350ms fires Y
    await touch('touchStart',[await apexPt(778,180,1)]);
    await touch('touchMove',[await apexPt(778,50,1)]);
    await mobile.waitForFunction(()=>document.querySelector('#apex-cruise-slot').classList.contains('locked'));
    await touch('touchEnd',[]);
    await desk.waitForFunction(()=>document.querySelectorAll('progress')[1].value===1);

    await touch('touchStart',[await apexPt(762,308,1)]);
    await touch('touchMove',[await apexPt(762,334,1)]);
    await desk.waitForFunction(()=>document.querySelector('.keys .down')?.textContent==='A' &&
      document.querySelectorAll('progress')[1].value===0);
    assert.equal(await mobile.evaluate(()=>document.querySelector('#apex-cruise-slot').classList.contains('locked')),false);
    await mobile.waitForTimeout(120);
    assert.equal(await desk.evaluate(()=>document.querySelector('.keys .down')?.textContent),'A');
    await touch('touchEnd',[]);
    await zero();

    await touch('touchStart',[await apexPt(762,308,1)]);
    await touch('touchMove',[await apexPt(762,282,1)]);
    await mobile.waitForTimeout(120);
    assert.equal(await desk.evaluate(()=>document.querySelector('.keys .down')),null);
    await touch('touchEnd',[]);
    await zero();

    await touch('touchStart',[await apexPt(762,308,1)]);
    await touch('touchMove',[await apexPt(762,282,1)]);
    await desk.waitForFunction(()=>[...document.querySelectorAll('.keys .down')].some(el=>el.textContent==='Y'));
    await touch('touchEnd',[]);
    await zero();
    await tap('apex-mode');
    assert.equal(await mobile.locator('#apex-surface').getAttribute('data-mode'),'foot');

    // 6. Landscape settings drawer in Apex mode + GTA 6/GTA 5 preset & options persistence
    await tap('settings');
    assert.equal(await mobile.inputValue('#apexPreset'),'gta6');
    assert.ok(await mobile.locator('#drawer').evaluate(drawer=>{
      return drawer.scrollHeight<=drawer.clientHeight+1 &&
        ['layout','apexPreset','apexDeadzone','apexGamma','apex-gyro','apex-dtap','haptic','end','done'].every(id=>{
          const el=document.getElementById(id), r=el.getBoundingClientRect();
          return r.bottom<=innerHeight && el===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        });
    }),'apex landscape settings must fit without scrolling');
    await mobile.locator('#apexDeadzone').fill('22');
    await mobile.locator('#apexGamma').fill('18');
    await mobile.locator('#apex-gyro').check();
    await mobile.locator('#apex-dtap').check();
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.apexDeadzone')),'22');
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.apexGamma')),'18');
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.apex-dtap')),'true');
    await mobile.locator('#apex-gyro').uncheck();
    await mobile.selectOption('#apexPreset','gta5');
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.apexPreset')),'gta5');
    await tap('done');
    await tap('apex-mode');
    await touch('touchStart',[await apexPt(480,286,1)]);
    await desk.waitForFunction(()=>document.querySelector('.keys .down')?.textContent==='LB');
    await touch('touchEnd',[]);
    await zero();
    await tap('apex-mode');
    await tap('settings');
    await mobile.selectOption('#apexPreset','gta6');
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.apexPreset')),'gta6');
    console.log('PASS apex mode geometry, trigger island, sprint, trackpad/LT/roll, dial/dpad, drive P0-01 & drawer');

    // Switch to grid (Voronoi) to run full legacy regression suite
    await mobile.selectOption('#layout','grid');
    await tap('done');
    const key=async(name,id=1,r=1)=>mobile.evaluate(({name,id,r})=>{
      const {left,top}=document.querySelector('#grid').getBoundingClientRect();
      const c=board.cells.find(c=>c.id===name);
      return {id,x:left+c.cx,y:top+c.cy,radiusX:r,radiusY:r};
    },{name,id,r});
    for (const [width,height] of [[568,320],[667,375],[812,375],[932,430],[740,300],[1024,768],[320,568],[375,667],[390,844],[430,932],[360,640],[844,390]]) {
      await mobile.setViewportSize({width,height});
      await mobile.waitForFunction(()=>board.cells.some(c=>c.points.some(([x])=>x===surface.getBoundingClientRect().width)));
      assert.ok(await mobile.evaluate(()=>{
        const r=grid.getBoundingClientRect();
        return r.top>=$('#bar').getBoundingClientRect().bottom-.1 && r.right<=innerWidth && r.bottom<=innerHeight &&
          grid.querySelectorAll('polygon').length===16 && board.cells.every(c=>{
            const p=c.g.querySelector('polygon');
            return p.isPointInFill(new DOMPoint(c.cx,c.cy)) && board.pickCell(c.cx,c.cy)===c &&
              [...p.points].every(q=>q.x>=0 && q.y>=0 && q.x<=r.width+.01 && q.y<=r.height+.01);
          });
      }),width+'x'+height);
      if (width===390) await preview(mobile,'portrait');
    }
    await preview(mobile,'phone');
    const fingers=[await key('LT',1,13.4),await key('RT',2,28),await key('A',3),await key('B',4),await key('LeftStick',5)];
    await touch('touchStart',fingers);
    await desk.waitForFunction(()=>Math.abs(document.querySelector('progress').value-.35)<.03 &&
      document.querySelectorAll('progress')[1].value===1 && document.querySelectorAll('.keys .down').length===2);
    fingers[2]=await key('X',3);
    fingers[4].x+=68;
    await touch('touchMove',fingers);
    await desk.waitForFunction(()=>document.querySelector('.keys .down')?.textContent==='X' &&
      document.querySelector('.deck output').textContent.includes('X 1.00'));
    await preview(desk,'live');
    // A single release must leave the other trigger live.
    await touch('touchEnd',[fingers[0]]);
    await desk.waitForFunction(()=>document.querySelector('progress').value===0 &&
      document.querySelectorAll('progress')[1].value===1);
    await touch('touchEnd',[]);
    await zero();
    const dpad=await key('Dpad');
    await touch('touchStart',[dpad]);
    await touch('touchMove',[{...dpad,x:dpad.x+35,y:dpad.y-35}]);
    await desk.waitForFunction(()=>document.querySelectorAll('.hat .down').length===2);
    await touch('touchEnd',[]);
    await zero();
    await tap('settings');
    await preview(mobile,'settings');
    await tap('pressure');
    await touch('touchStart',[{...await point('#radius',1),radiusX:10,radiusY:10}]);
    await touch('touchEnd',[]);
    await tap('light');
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.areaMin')),'10');
    await touch('touchStart',[{...await point('#radius',1),radiusX:20,radiusY:45}]);
    await touch('touchEnd',[]);
    await tap('heavy');
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.areaMax')),'30');
    await tap('clearArea');
    await tap('finish');
    await tap('calibrate');
    await desk.locator('#coach').waitFor();
    await tap('cancel');
    await desk.locator('#coach').waitFor({state:'hidden'});
    await tap('settings');
    await tap('calibrate');
    const anchors={};
    for (let step=1;step<=26;step++) {
      const {target,label}=require('./voronoi.js').prompt(step);
      await desk.waitForFunction(({step,label})=>!document.querySelector('#coach').hidden &&
        document.querySelector('#coach h1').textContent===label &&
        document.querySelector('#coach output').textContent.endsWith(' '+step+' / 26'),{step,label});
      if (step===11) await preview(desk,'calibrate');
      const p=anchors[target]??=await key(target);
      await touch('touchStart',[{...p,x:p.x+(step%2?4:-4)}]);
      await touch('touchEnd',[]);
      await zero();
    }
    await desk.locator('#coach').waitFor({state:'hidden'});
    assert.equal(await mobile.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('pad.voronoiSeeds')).wide).length),13);
    const saved=await mobile.evaluate(()=>JSON.parse(localStorage.getItem('pad.voronoiSeeds')).wide);
    assert.ok(Math.abs(saved.A[0]*816+14-anchors.A.x)<1);
    await mobile.setViewportSize({width:390,height:844});
    await mobile.waitForFunction(()=>orientation()==='tall');
    await mobile.setViewportSize({width:844,height:390});
    await mobile.waitForFunction(x=>Math.abs(board.cells.find(c=>c.id==='A').x-x)<1,saved.A[0]*816);
    await tap('settings');
    await tap('reset');
    assert.equal(await mobile.evaluate(()=>localStorage.getItem('pad.voronoiSeeds')),null);
    await tap('settings');
    await mobile.selectOption('#layout','classic');
    await tap('done');
    await bounds();
    console.log('PASS power grid, independent pressure, ABXY slide, D-pad, calibration and classic switch');
    const held = [await point('[data-stick="0"]',1,.4),await point('[data-stick="1"]',2,.5,.6),
      await point('[data-bit="4"]',3),await point('[data-trigger="5"]',4),await point('#hat',5,.8,.2)];
    await touch('touchStart',held);
    await desk.waitForFunction(()=>document.querySelectorAll('.hat .down').length===2 &&
      document.querySelectorAll('progress')[1].value===1 && document.querySelector('.keys .down')?.textContent==='A');
    held[0].x+=75; held[1].y-=75; held[3].y+=50;
    held[2]=await point('[data-bit="1"]',3);
    held[4]=await point('#hat',5,.1,.5);
    await touch('touchMove',held);
    await desk.waitForFunction(()=>document.querySelector('.keys .down')?.textContent==='X' &&
      document.querySelector('.hat .down')?.textContent==='◀' &&
      Math.abs(document.querySelectorAll('progress')[1].value-.5)<.05 &&
      document.querySelectorAll('.deck output')[0].textContent.includes('X 1.00') &&
      document.querySelectorAll('.deck output')[1].textContent.includes('Y -1.00'));

    await touch('touchEnd',[]);
    await zero();
    await touch('touchStart',[await point('[data-bit="4"]',1),await point('[data-bit="3"]',2)]);
    await desk.waitForFunction(()=>document.querySelectorAll('.keys .down').length===2);
    await mobile.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await zero();
    await touch('touchEnd',[]);
    console.log('PASS RTT, five touches, slide, analog, hat, AB chord and blur');
    await mobile.locator('#settings').tap();
    assert.ok(await mobile.locator('#drawer').evaluate(drawer=>{
      return drawer.scrollHeight<=drawer.clientHeight+1 &&
        ['mode','haptic','end','calibrate','reset','pressure'].every(id=>{
          const el=document.getElementById(id), r=el.getBoundingClientRect();
          return r.bottom<=innerHeight && el===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        });
    }), 'landscape settings must fit without scrolling');

    await mobile.selectOption('#origin','fixed');
    await mobile.locator('#size').fill('110');
    await mobile.locator('#done').tap();
    for (const [width,height] of [[568,320],[667,375],[812,375],[932,430],[740,300],[1024,768],[320,568],[375,667],[390,844],[430,932],[360,640],[844,390]]) {
      await mobile.setViewportSize({width,height}); await bounds();
      if (process.env.PAD_PREVIEW && width===390) await mobile.screenshot({path:'test-results/classic-portrait.png'});
    }
    await touch('touchStart',[await point('[data-stick="0"]',1,.9)]);
    await desk.waitForFunction(()=>document.querySelector('.deck output').textContent.includes('X 1.00'));
    await touch('touchCancel',[]);
    await zero();
    await mobile.locator('[data-bit="10"]').tap();
    await zero();
    await touch('touchStart',[await point('[data-bit="10"]',1)]);
    await desk.waitForFunction(()=>document.querySelector('.keys .down')?.textContent==='Guide');
    await touch('touchEnd',[]);
    await zero();
    await mobile.locator('#settings').tap();
    await mobile.locator('#end').tap();
    await desk.locator('#waiting').waitFor();
    const next = await desk.locator('#code').textContent();
    assert.notEqual(next,scanned.split('#')[1]);
    await mobile.goto(base);
    assert.equal(await mobile.inputValue('#origin'),'fixed');
    const qrSrc = await desk.locator('#qr').getAttribute('src');
    const qrBuf = Buffer.from(qrSrc.split(',')[1],'base64');
    await mobile.locator('#scan-file').setInputFiles({name:'qr.png',mimeType:'image/png',buffer:qrBuf});
    await desk.locator('#live').waitFor();
    await mobile.locator('#controller').waitFor();
    await mobile.locator('#settings').tap();
    await mobile.locator('#end').tap();
    await desk.locator('#waiting').waitFor();
    const manualCode = await desk.locator('#code').textContent();
    await mobile.locator('#pin').fill(manualCode);
    await mobile.locator('#go').tap();
    await desk.locator('#live').waitFor();
    await mobile.locator('#controller').waitFor();
    await touch('touchStart',[await point('[data-bit="2"]',1)]);
    await desk.locator('.keys .down').waitFor();
    await mobile.evaluate(()=>{
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    await desk.locator('#waiting').waitFor();
    await zero();
    await touch('touchEnd',[]);
    await mobile.goto(base+'#'+await desk.locator('#code').textContent());
    await desk.locator('#live').waitFor();
    await mobile.locator('#controller').waitFor();
    await touch('touchStart',[await point('[data-bit="2"]',1),await point('[data-trigger="4"]',2),
      await point('[data-stick="0"]',3,.9),await point('#hat',4,.8,.2)]);
    await desk.waitForFunction(()=>document.querySelector('progress').value===1 &&
      document.querySelectorAll('.down').length===3 && document.querySelector('.deck output').textContent.includes('X 1.00'));
    await mobile.close();
    await desk.locator('#waiting').waitFor();
    await zero();
    console.log('PASS mobile layouts, manual pairing, tab closed while holding Y, neutral state');
    // Emulate feature detection and native hit surface, not actuator feedback.
    const ios=await browser.newPage({viewport:{width:844,height:390},hasTouch:true,isMobile:true,userAgent:'iPhone Safari'});
    await ios.addInitScript(()=>{
      Object.defineProperty(navigator,'vibrate',{value:undefined});
      Object.defineProperty(HTMLInputElement.prototype,'switch',{value:true});
    });
    await ios.goto(base+'#'+await desk.locator('#code').textContent());
    await ios.locator('#pulse input').waitFor();
    await ios.locator('#settings').tap();
    await ios.selectOption('#layout','grid');
    await ios.locator('#done').tap();
    await ios.locator('#pulse input').waitFor();
    await ios.touchscreen.tap(680,290);
    assert.ok(await ios.locator('#pulse input').isChecked());
    const iosFinger=await ios.context().newCDPSession(ios);
    await iosFinger.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:680,y:290,id:1},{x:777,y:220,id:2}]});
    await desk.waitForFunction(()=>document.querySelectorAll('.keys .down').length===2);
    await iosFinger.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await zero();
    await ios.locator('#settings').tap();
    await ios.locator('#haptic').uncheck();
    assert.ok(await ios.locator('#pulse').isHidden());
    await ios.close();
    console.log('PASS transparent native switch tap, two pointers and opt-out');

    // 7. 4-player Party Mode + HTTPS QR + single Joy-Con + 3-platform 6-axis Gyro + Kick & Rejoin
    const decodeDeskQr = async () => {
      await desk.waitForFunction(() => {
        const el = document.querySelector('#qr');
        return el && el.naturalWidth > 0 && el.getAttribute('src');
      });
      const { bytes, size } = await desk.locator('#qr').evaluate(el => {
        const c = document.createElement('canvas');
        c.width = c.height = el.naturalWidth;
        const ctx = c.getContext('2d');
        ctx.drawImage(el, 0, 0);
        return { bytes: Array.from(ctx.getImageData(0, 0, c.width, c.width).data), size: c.width };
      });
      const decoded = jsQR(Uint8ClampedArray.from(bytes), size, size);
      assert.ok(decoded && decoded.data, 'QR code must decode');
      return decoded.data;
    };

    await desk.locator('#party-toggle').click();
    await desk.locator('#party-slots').waitFor({ state: 'visible' });
    assert.equal(await desk.locator('#party-slots .slot-card').count(), 4);
    for (let s = 1; s <= 4; s++) {
      await desk.locator(`.slot-card[data-slot="${s}"]`).waitFor({ state: 'visible' });
    }

    const httpsToggle = desk.locator('#https-toggle');
    let httpsEnabled = false;
    if (!(await httpsToggle.isDisabled())) {
      await httpsToggle.check();
      await desk.locator('#https-hint').waitFor({ state: 'visible' });
      await desk.waitForFunction(() => document.querySelector('#url')?.textContent.startsWith('https://'));
      httpsEnabled = true;
    }

    const firstPartyQr = await decodeDeskQr();
    assert.match(firstPartyQr, /\?mode=joycon#[A-Z0-9]+$/);
    if (httpsEnabled) assert.ok(firstPartyQr.startsWith('https://'), 'HTTPS QR must use https://');

    const partyContexts = [];
    const partyPages = [];
    const partyCdp = [];
    try {
      const createPartyPhone = async (opts = {}) => {
        const ctx = await browser.newContext({
          viewport: { width: 844, height: 390 },
          hasTouch: true,
          isMobile: true,
          ignoreHTTPSErrors: true,
          ...(opts.userAgent ? { userAgent: opts.userAgent } : {}),
        });
        if (opts.iosGyro) {
          await ctx.addInitScript(() => {
            class MockDeviceMotionEvent extends Event {
              constructor(type, init = {}) {
                super(type, init);
                this.rotationRate = init.rotationRate || null;
                this.accelerationIncludingGravity = init.accelerationIncludingGravity || null;
              }
              static async requestPermission() { return 'granted'; }
            }
            window.DeviceMotionEvent = MockDeviceMotionEvent;
          });
        }
        const page = await ctx.newPage();
        page.setDefaultTimeout(5000);
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => { if (m.type() === 'error') console.error(m.text()); });
        const cdp = await ctx.newCDPSession(page);
        partyContexts.push(ctx);
        partyPages.push(page);
        partyCdp.push(cdp);
        return { ctx, page, cdp };
      };

      const checkJoyconBounds = async (page, slot) => {
        const selectors = [
          '#joycon-sl', '#joycon-sr', '#joycon-stick-zone', '#joycon-l3',
          '#joycon-diamond .jc-face-x', '#joycon-diamond .jc-face-a',
          '#joycon-diamond .jc-face-b', '#joycon-diamond .jc-face-y',
          '#joycon-minus', '#joycon-plus', '#joycon-home', '#joycon-gyro-btn',
        ];
        const issues = await page.locator(selectors.join(',')).evaluateAll(els => {
          const errs = [];
          for (const [i, el] of els.entries()) {
            const r = el.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (r.width <= 0 || r.height <= 0 || r.left < -0.5 || r.top < -0.5 ||
                r.right > innerWidth + 1 || r.bottom > innerHeight + 1 ||
                !el.contains(document.elementFromPoint(x, y))) {
              errs.push(el.id || el.className);
            }
            for (const other of els.slice(0, i)) {
              const b = other.getBoundingClientRect();
              if (r.left < b.right - 0.5 && r.right > b.left + 0.5 && r.top < b.bottom - 0.5 && r.bottom > b.top + 0.5) {
                errs.push([el.id || el.className, other.id || other.className]);
              }
            }
          }
          return errs;
        });
        assert.deepEqual(issues, [], `Joy-Con ${slot}P bounds overlap/out-of-viewport: ${JSON.stringify(issues)}`);
      };

      const seenCodes = new Set();
      const playerConfigs = [
        { slot: 1, iosGyro: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1' },
        { slot: 2, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/124.0 Mobile Safari/537.36' },
        { slot: 3, userAgent: 'Mozilla/5.0 (Phone; OpenHarmony 5.0; HarmonyOS) AppleWebKit/537.36 HuaweiBrowser/15.0 Mobile' },
        { slot: 4 },
      ];

      for (const cfg of playerConfigs) {
        const qrUrl = await decodeDeskQr();
        const qrCode = qrUrl.split('#')[1];
        assert.ok(qrUrl.includes('?mode=joycon#'), `QR must include ?mode=joycon#: ${qrUrl}`);
        assert.ok(!seenCodes.has(qrCode), `QR code must rotate per player, duplicate: ${qrCode}`);
        seenCodes.add(qrCode);

        const { page } = await createPartyPhone(cfg);
        await page.goto(qrUrl);
        await page.locator(`#joycon-surface[data-slot="${cfg.slot}"]`).waitFor({ state: 'visible' });
        assert.equal(await page.inputValue('#layout'), 'joycon');
        assert.equal(await page.locator('#joycon-badge-text').textContent(), `${cfg.slot}P`);
        await desk.locator(`.slot-card[data-slot="${cfg.slot}"].connected`).waitFor();
        await checkJoyconBounds(page, cfg.slot);

        if (cfg.slot < 4) {
          await desk.locator('#waiting').waitFor({ state: 'visible' });
          await desk.waitForFunction(prev => {
            const c = document.querySelector('#code')?.textContent;
            return Boolean(c && c !== prev);
          }, qrCode);
        } else {
          await desk.locator('#live').waitFor({ state: 'visible' });
          assert.equal(await desk.locator('#live-title').textContent(), '4 人已满员');
        }
      }
      console.log('PASS 4-player party pairing (1P..4P), QR rotation, HTTPS QR & Joy-Con layout bounds');

      // Independent Joy-Con inputs per slot without cross-slot interference
      const touchPt = async (page, selector, id, ox = 0.5, oy = 0.5) => {
        const b = await page.locator(selector).boundingBox();
        return { x: b.x + b.width * ox, y: b.y + b.height * oy, id };
      };
      const p1StickStart = await touchPt(partyPages[0], '#joycon-stick-zone', 1, 0.5, 0.5);
      const p1StickEnd = { ...p1StickStart, x: p1StickStart.x + 42 };
      const p1Sl = await touchPt(partyPages[0], '#joycon-sl', 2);
      await partyCdp[0].send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p1StickStart, p1Sl] });
      await partyCdp[0].send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [p1StickEnd, p1Sl] });

      await partyCdp[1].send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await touchPt(partyPages[1], '#joycon-diamond .jc-face-a', 1)] });
      await partyCdp[2].send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await touchPt(partyPages[2], '#joycon-sr', 1)] });
      await partyCdp[3].send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await touchPt(partyPages[3], '#joycon-diamond .jc-face-x', 1)] });

      await desk.waitForFunction(() => {
        const s1 = document.querySelector('.slot-card[data-slot="1"]');
        const s2 = document.querySelector('.slot-card[data-slot="2"]');
        const s3 = document.querySelector('.slot-card[data-slot="3"]');
        const s4 = document.querySelector('.slot-card[data-slot="4"]');
        const downs = el => [...el.querySelectorAll('.slot-key.down')].map(k => k.dataset.slotBit);
        return downs(s1).join(',') === '0' &&
          s1.querySelector('.slot-stick-val')?.textContent !== '0.00, 0.00' &&
          downs(s2).join(',') === '3' &&
          downs(s3).join(',') === '5' &&
          downs(s4).join(',') === '2';
      });

      for (const cdp of partyCdp) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
      await desk.waitForFunction(() => document.querySelectorAll('#party-slots .slot-key.down').length === 0);
      console.log('PASS 4-player independent Joy-Con inputs without cross-slot bleed');

      // Simulate iOS / Android / HarmonyOS 6-axis gyro on 1P / 2P / 3P (4P stays idle)
      const dispatchGyro = async (page, motion) => {
        await page.locator('#joycon-gyro-btn').click();
        await page.locator('#joycon-gyro-btn[data-state="ready"]').waitFor();
        await page.waitForTimeout(25);
        await page.evaluate(m => {
          const ev = new Event('devicemotion');
          Object.defineProperty(ev, 'rotationRate', { value: m.rotationRate });
          Object.defineProperty(ev, 'accelerationIncludingGravity', { value: m.accelerationIncludingGravity });
          window.dispatchEvent(ev);
        }, motion);
      };

      // 1P: iOS Safari (requestPermission granted, z = -9.81)
      await dispatchGyro(partyPages[0], {
        rotationRate: { alpha: 35, beta: 60, gamma: -45 },
        accelerationIncludingGravity: { x: 0.4, y: 0.2, z: -9.81 },
      });
      // 2P: Android Chrome (z = +9.81)
      await dispatchGyro(partyPages[1], {
        rotationRate: { alpha: -25, beta: 45, gamma: 30 },
        accelerationIncludingGravity: { x: -0.3, y: 0.3, z: 9.81 },
      });
      // 3P: HarmonyOS browser (z = +9.81)
      await dispatchGyro(partyPages[2], {
        rotationRate: { alpha: 20, beta: -30, gamma: 55 },
        accelerationIncludingGravity: { x: 0.2, y: -0.4, z: 9.81 },
      });

      await desk.waitForFunction(() => {
        const active = [1, 2, 3].every(s => {
          const badge = document.querySelector(`.slot-card[data-slot="${s}"] .motion-badge`);
          const readout = badge?.querySelector('.motion-readout')?.textContent || '';
          return badge?.classList.contains('active') && /ω\s+-?\d+\.\d+\/-?\d+\.\d+\/-?\d+\.\d+/.test(readout);
        });
        const p4Inactive = !document.querySelector('.slot-card[data-slot="4"] .motion-badge')?.classList.contains('active');
        return active && p4Inactive;
      });
      console.log('PASS iOS / Android / HarmonyOS 6-axis gyro activation & 4P isolation');

      // Kick 2P and verify 1P/3P/4P stay online, QR rotates, and a new device rejoins as 2P
      await desk.locator('.slot-card[data-slot="2"] .slot-kick').click();
      await desk.waitForFunction(() =>
        document.querySelector('.slot-card[data-slot="1"]')?.classList.contains('connected') &&
        !document.querySelector('.slot-card[data-slot="2"]')?.classList.contains('connected') &&
        document.querySelector('.slot-card[data-slot="3"]')?.classList.contains('connected') &&
        document.querySelector('.slot-card[data-slot="4"]')?.classList.contains('connected')
      );
      await desk.locator('#waiting').waitFor({ state: 'visible' });
      const rejoinQr = await decodeDeskQr();
      assert.ok(!seenCodes.has(rejoinQr.split('#')[1]), 'kicking 2P must issue a fresh QR code');
      const { page: p2Rejoin } = await createPartyPhone();
      await p2Rejoin.goto(rejoinQr);
      await p2Rejoin.locator('#joycon-surface[data-slot="2"]').waitFor({ state: 'visible' });
      assert.equal(await p2Rejoin.locator('#joycon-badge-text').textContent(), '2P');
      await desk.locator('.slot-card[data-slot="2"].connected').waitFor();
      await desk.locator('#live').waitFor({ state: 'visible' });
      console.log('PASS kick 2P & slot-2 recovery pairing');
    } finally {
      await Promise.all(partyContexts.map(ctx => ctx.close().catch(() => {})));
    }

    assert.deepEqual(errors,[]);
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
