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
    assert.deepEqual(errors,[]);
  } finally {
    if (browser) await browser.close();
    child.kill('SIGTERM');
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
