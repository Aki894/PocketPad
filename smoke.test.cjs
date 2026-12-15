'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const WS = require('ws');
const { start, chooseNetwork } = require('./server.cjs');

test('LAN pairing and fail-safe input', {timeout:12000}, async t=>{
  for (const ip of ['0.0.0.0','127.0.0.1','8.8.8.8','::']) assert.throws(()=>chooseNetwork(ip));
  const {frame, isPublishedLine} = require('./mac-pad.cjs');
  assert.equal(isPublishedLine('正在发布 GameControllerCompatible 虚拟游戏手柄…请将帧写入 stdin；结束输入或按 Control-C 即可停止。'), true);
  assert.equal(isPublishedLine('Publishing GameControllerCompatible virtual gamepad...'), true);
  assert.equal(isPublishedLine('error[E2006]: Input Monitoring denied for GameControllerCompatible'), false);
  assert.equal(isPublishedLine('服务正在运行。'), false);
  const frames = [];
  const output = {
    send(input) { frames.push(JSON.parse(frame(input))); },
    close() { frames.push('closed'); }
  };
  const app = start({output,open:false,port:18765,ttl:1800});
  t.after(app.stop);
  await once(app.mobile,'listening');
  const {url,screen} = app;
  assert.equal(app.monitor.address().address,'127.0.0.1');
  assert.equal(app.mobile.address().address,chooseNetwork().address);
  assert.equal((await fetch(url+'voronoi.js')).status,200);
  assert.equal((await fetch(url+'events')).status,404);
  assert.equal((await fetch(url+'receiver.js')).status,404);
  assert.equal((await fetch(screen+'disconnect',{method:'POST'})).status,405);
  assert.equal((await fetch(url,{headers:{Origin:'http://invalid.example'}})).status,403);
  const reader = (await fetch(screen+'events')).body.getReader();
  t.after(()=>reader.cancel());
  let buffer = '';
  async function next(name) {
    for (;;) {
      while (!buffer.includes('\n\n')) {
        const {done,value} = await reader.read();
        if (done) throw Error('unexpected end');
        buffer += Buffer.from(value).toString();
      }
      const end = buffer.indexOf('\n\n'), frame = buffer.slice(0,end);
      buffer = buffer.slice(end+2);
      if (frame.startsWith('event: '+name+'\n')) return JSON.parse(frame.split('\ndata: ')[1]);
    }
  }
  const ws = (origin=url.slice(0,-1))=>new WS(url.replace('http:','ws:')+'input',{origin});
  async function auth(pin,ok=true) {
    const socket = ws();
    await once(socket,'open');
    socket.send(pin);
    if (ok) {
      assert.equal((await once(socket,'message'))[0].toString(),'ready');
      assert.ok((await next('pair')).connected);
    } else assert.equal((await once(socket,'close'))[0],4001);
    return socket;
  }
  const {code} = await next('pair');
  assert.deepEqual((await next('pad')).input,Array(8).fill(0));
  await assert.rejects(once(ws('http://invalid.example'),'open'));
  await auth('00000000',false);
  const fresh = (await next('pair')).code;
  assert.notEqual(code,fresh);
  await auth(code,false);
  const held = await auth(fresh);
  await auth(fresh,false);
  const input = [.25,-.8,.3,.9,.35,1,2047,9];
  held.send(JSON.stringify(input));
  assert.deepEqual((await next('pad')).input,input);
  assert.deepEqual(frames.at(-1), {
    axes:{LeftStickX:.25,LeftStickY:-.8,RightStickX:.3,RightStickY:.9,LeftTrigger:.35,RightTrigger:1},
    dpad:['DpadUp','DpadRight'],
    buttons:['LeftShoulder','West','North','East','South','RightShoulder','LeftStickClick','RightStickClick','Back','Start','Guide']
  });
  const latency = await next('rtt');
  assert.ok(Number.isFinite(latency) && latency >= 0);
  await sleep(180);
  assert.equal(held.readyState,WS.OPEN);
  await once(held,'close');
  const afterTimeout = (await next('pair')).code;
  assert.deepEqual((await next('pad')).input,Array(8).fill(0));
  assert.deepEqual(frames.at(-1),JSON.parse(frame(Array(8).fill(0))));
  await auth(fresh,false);
  const invalid = await auth(afterTimeout);
  invalid.send('[0,1,5,0,0,0,99,0]');
  await once(invalid,'close');
  const nextCode = (await next('pair')).code;
  assert.deepEqual((await next('pad')).input,Array(8).fill(0));
  const last = await auth(nextCode);
  const before=frames.length;
  last.send(JSON.stringify({cal:V.prompt(1)}));
  assert.deepEqual(await next('cal'),V.prompt(1));
  last.send(JSON.stringify(Array(8).fill(0)));
  last.send(JSON.stringify({cal:null}));
  assert.equal(await next('cal'),null);
  assert.equal(frames.length,before);
  const closed = once(last,'close');
  assert.equal((await fetch(screen+'disconnect',{method:'POST',headers:{Origin:screen.slice(0,-1)}})).status,204);
  await closed;
  assert.deepEqual((await next('pad')).input,Array(8).fill(0));
  app.stop();
  assert.equal(frames.at(-1),'closed');
});

test('frame bounds and impossible D-pad combinations',()=>{
  const {valid} = require('./server.cjs');
  const full = [-1,1,1,-1,1,0,2047,10];
  for (let d=0; d<16; d++) assert.equal(valid([...full.slice(0,7),d]),![3,7,11,12,13,14,15].includes(d));
  for (const bad of [null,{},full.slice(1),[...full,0]]) assert.equal(valid(bad),false);
  for (let i=0;i<8;i++) {
    for (const bad of [null,false,'1',Infinity,NaN,i<4?-1.01:-1,i<6?1.01:i===6?2048:16,...(i>=6?[.5]:[])])
      assert.equal(valid(full.with(i,bad)),false);
  }
});

const V=require('./voronoi.js');
test('power cells tile canvas, contain their site and agree with minimum power',()=>{
  for (const [w,h] of [[816,326],[320,568],[740,240],[1024,704]]) {
    for (const saved of [null,Object.fromEntries(V.targets.map(id=>[id,[-2,4]]))]) {
      const {cells,pickCell}=V.diagram(w,h,V.sites(w,h,saved));
      assert.equal(cells.length,16);
      let area=0;
      for (const c of cells) {
        assert.equal(pickCell(c.x,c.y),c);
        let sum=0;
        c.points.forEach(([x,y],i)=>{
          assert.ok(x>=0 && x<=w && y>=0 && y<=h);
          const [u,v]=c.points[(i+1)%c.points.length];
          sum+=x*v-y*u;
          const power=s=>(x-s.x)**2+(y-s.y)**2-s.w**2;
          for (const other of cells) assert.ok(power(c)<=power(other)+1e-7);
          assert.equal(pickCell(.99*x+.01*c.x,.99*y+.01*c.y),c);
        });
        assert.ok(sum>1);
        area+=sum/2;
      }
      assert.ok(Math.abs(area-w*h)<1e-6);
    }
  }
  const d=V.diagram(100,50,[{x:20,y:25,w:30},{x:80,y:25,w:0}]);
  assert.equal(d.pickCell(57.5,25),d.cells[0]);
  assert.equal(d.pickCell(57.51,25),d.cells[1]);
});
test('trigger area, fallback and switch',()=>{
  for (const [radius,value] of [[2,.28],[12,.28],[19,.64],[26,1],[48,1]])
    assert.equal(V.trigger('area',radius,0,90),value);
  for (const r of [undefined,NaN,0,1.5]) {
    assert.equal(V.trigger('area',r,0,90),1);
    assert.equal(V.trigger('area',r,49,90),.5);
  }
  assert.equal(V.trigger('slide',22,200,90),0);
  assert.equal(V.trigger('full',12,200,90),1);
});
test('strict calibration schema',()=>{
  const {validCalibration}=require('./server.cjs');
  const cal=V.prompt(1);
  assert.ok(validCalibration({cal}) && validCalibration({cal:null}));
  for (const bad of [{cal,x:1},{cal:{}},{cal:{...cal,step:2}},{cal:{...cal,target:'Menu'}},{cal:{...cal,x:2}}])
    assert.equal(validCalibration(bad),false);
});
test('Windows NIC matching, virtual adapter filtering, and autoPick',()=>{
  const {chooseNetwork, listNetworks}=require('./server.cjs');
  const winIfaces = {
    'vEthernet (WSL)': [{family:'IPv4', internal:false, address:'172.25.16.1', netmask:'255.255.240.0'}],
    'VMware Network Adapter VMnet8': [{family:'IPv4', internal:false, address:'192.168.88.1', netmask:'255.255.255.0'}],
    'Clash': [{family:'IPv4', internal:false, address:'198.18.0.1', netmask:'255.255.0.0'}],
    '以太网 2': [{family:'IPv4', internal:false, address:'192.168.1.42', netmask:'255.255.255.0'}],
  };
  const listed = listNetworks(winIfaces);
  assert.equal(listed.length, 3);
  assert.equal(listed.find(n => n.name === 'vEthernet (WSL)').virtual, true);
  assert.equal(listed.find(n => n.name === '以太网 2').virtual, false);
  assert.equal(chooseNetwork(undefined, {platform:'win32', interfaces:winIfaces}).address, '192.168.1.42');

  for (const [name, ip] of [['WLAN 2', '192.168.31.10'], ['Ethernet 2', '10.0.0.15']]) {
    const ifaces = {[name]: [{family:'IPv4', internal:false, address:ip, netmask:'255.255.255.0'}]};
    assert.equal(chooseNetwork(undefined, {platform:'win32', interfaces:ifaces}).address, ip);
  }

  const multi = {
    '以太网 2': [{family:'IPv4', internal:false, address:'10.0.0.5', netmask:'255.255.255.0'}],
    'WLAN 2': [{family:'IPv4', internal:false, address:'192.168.50.8', netmask:'255.255.255.0'}],
    'vEthernet (Default Switch)': [{family:'IPv4', internal:false, address:'172.20.0.1', netmask:'255.255.240.0'}],
  };
  assert.throws(()=>chooseNetwork(undefined, {platform:'win32', interfaces:multi}));
  assert.equal(chooseNetwork(undefined, {platform:'win32', autoPick:true, interfaces:multi}).address, '192.168.50.8');
  assert.equal(chooseNetwork('10.0.0.5', {platform:'win32', interfaces:multi}).address, '10.0.0.5');
});
