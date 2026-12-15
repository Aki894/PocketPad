'use strict';
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: sleep} = require('node:timers/promises');
const assert = require('node:assert/strict');
const WS = require('ws');

async function check() {
  const server = spawn(process.execPath,['mac-pad.cjs','--no-open',...process.argv.slice(2),'--port','18865'],{stdio:['ignore','inherit','inherit','ipc']});
  const stopped = once(server,'exit');
  let reader, probe, socket;
  try {
    const ready = await Promise.race([
      once(server,'message',{signal:AbortSignal.timeout(32000)}).then(([message])=>message),
      stopped.then(()=>'stopped')
    ]);
    assert.equal(ready,'ready','虚拟设备启动失败，请检查上方 OJD 输出');
    const response = await fetch('http://127.0.0.1:18866/events',{signal:AbortSignal.timeout(30000)});
    assert.ok(response?.ok,'接收页启动失败');
    reader = response.body.getReader();
    let buffer = '';
    async function pair() {
      while (!buffer.match(/event: pair\ndata: (.+)\n\n/)) {
        const {value,done} = await reader.read();
        assert.ok(!done);
        buffer += Buffer.from(value).toString();
      }
      const match = buffer.match(/event: pair\ndata: (.+)\n\n/);
      buffer = buffer.slice(match.index + match[0].length);
      return JSON.parse(match[1]);
    }
    async function connect() {
      const {url,code} = await pair();
      socket = new WS(url.replace('http:','ws:')+'input',{origin:url.slice(0,-1),handshakeTimeout:2000});
      await once(socket,'open');
      socket.send(code);
      assert.equal((await once(socket,'message'))[0].toString(),'ready');
      assert.equal((await pair()).connected,true);
    }
    probe = spawn('swift',['mac-check.swift'],{stdio:['ignore','pipe','inherit']});
    const result = once(probe,'exit');
    let log = '';
    probe.stdout.on('data',chunk=>{log+=chunk; process.stdout.write(chunk);});
    await once(probe.stdout,'data',{signal:AbortSignal.timeout(15000)});
    await sleep(800); // allow GCController discovery before the first press
    await connect();
    const expected = [];
    for (let i=0; i<10; i++) {
      const mask = 1 << i, hat = [1,2,4,8,5,6,9,10,0,0][i];
      const bits = n => Array.from({length:n},(_,j)=>j);
      expected.push('[100, 0, 0, -100, 25, 75] ' +
        bits(10).map(j=>+(j===i)).join('')+' '+bits(4).map(j=>+!!(hat & (1<<j))).join(''));
      socket.send(JSON.stringify([1,0,0,1,.25,.75,mask,hat]));
      await sleep(240);
    }
    await once(socket,'close',{signal:AbortSignal.timeout(2000)});
    await sleep(500);
    await connect();
    socket.send(JSON.stringify([0,1,-1,0,1,1,1023,9]));
    await sleep(400);
    socket.close();
    assert.equal((await result)[0],0);
    const zero = '[0, 0, 0, 0, 0, 0] 0000000000 0000';
    expected.push(zero,'[0, -100, -100, 0, 100, 100] 1111111111 1001',zero);
    const device = log.match(/ObjectIdentifier\([^)]*\)(?= \[100, 0, 0, -100, 25, 75\])/);
    assert.ok(device);
    let offset = 0;
    for (const state of expected) {
      const index = log.indexOf(device[0]+' '+state,offset);
      assert.ok(index>=0,'未读到 '+state);
      offset = index + device[0].length + 1 + state.length;
    }
    console.log('PASS GCController controls, timeout and disconnect');
  } finally {
    socket?.terminate();
    await reader?.cancel().catch(()=>{});
    probe?.kill();
    server.kill('SIGTERM');
    await stopped;
  }
}
check().catch(error=>{console.error(error); process.exitCode=1;});
