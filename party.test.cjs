'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { X509Certificate } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, rmSync, statSync } = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const { join } = require('node:path');
const { setImmediate: nextTurn, setTimeout: sleep } = require('node:timers/promises');
const qr = require('qrcode-generator');
const WebSocket = require('ws');
const { frame, isPublishedLine } = require('./mac-pad.cjs');
const { start, chooseNetwork, valid } = require('./server.cjs');
const { ensureLanCert } = require('./tls-cert.cjs');

const zero = Array(8).fill(0);
const motion = [...zero, 35, -35, 0.125, -80, 80, 9.81];

test('motion frames enforce length, finite numbers and per-axis limits', () => {
  assert.ok(valid(zero));
  assert.ok(valid(motion));
  assert.ok(valid([...zero, -35, 35, -35, 80, -80, 80]));
  assert.ok(!valid(motion.slice(0, -1)));
  assert.ok(!valid([...motion, 0]));
  assert.ok(!valid(motion.with(7, 3)));
  for (let axis = 8; axis < 14; axis++) {
    const limit = axis < 11 ? 35 : 80;
    for (const value of [limit + 0.001, -limit - 0.001, Infinity, -Infinity, NaN, null, false, '0']) {
      assert.equal(valid(motion.with(axis, value)), false, 'axis ' + axis + ', value ' + value);
    }
    const sparse = motion.slice();
    delete sparse[axis];
    assert.equal(valid(sparse), false);
  }
});

test('Mac feed preserves legacy frames and emits 6-axis motion for DualSense', () => {
  const legacy = JSON.parse(frame(zero));
  assert.equal(Object.hasOwn(legacy, 'motion'), false);
  assert.deepEqual(JSON.parse(frame(motion)), {
    ...legacy, motion: {gyro:{x:35, y:-35, z:0.125}, accel:{x:-80, y:80, z:9.81}},
  });
  for (const profile of ['DualSenseCompatible', 'dual-sense-compatible', 'GameControllerCompatible', 'game-controller-compatible']) {
    assert.ok(isPublishedLine('Publishing ' + profile));
    assert.ok(!isPublishedLine('error[E2006]: ' + profile));
  }
});

function temporaryHome(t) {
  const home = mkdtempSync(join(os.tmpdir(), 'pocketpad-test-'));
  t.mock.method(os, 'homedir', () => home);
  t.after(() => rmSync(home, {recursive:true, force:true}));
  return home;
}

function checkedCertificate(t, ip, home) {
  const files = ensureLanCert(ip);
  assert.ok(files, 'openssl must generate a LAN certificate');
  assert.equal(files.keyPath, join(home, '.pocketpad', 'tls-' + ip + '.key'));
  assert.equal(files.certPath, join(home, '.pocketpad', 'tls-' + ip + '.crt'));
  const cert = new X509Certificate(files.cert);
  assert.equal(cert.checkIP(ip), ip);
  assert.equal(Date.parse(cert.validTo) - Date.parse(cert.validFrom), 365 * 24 * 60 * 60 * 1000);
  const mtime = statSync(files.certPath).mtimeMs;
  assert.deepEqual(ensureLanCert(ip), files);
  assert.equal(statSync(files.certPath).mtimeMs, mtime);
  return files;
}

test('LAN certificate is generated with an IP SAN and reused from cache', t => {
  const home = temporaryHome(t);
  const files = checkedCertificate(t, '192.168.44.12', home);
  assert.equal(ensureLanCert('invalid'), null);
  const path = process.env.PATH;
  try {
    process.env.PATH = home;
    assert.deepEqual(ensureLanCert('192.168.44.12'), files);
    assert.equal(ensureLanCert('192.168.44.13'), null);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});

async function canListen(t) {
  const probe = net.createServer();
  try {
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    await new Promise(resolve => probe.close(resolve));
    return true;
  } catch (err) {
    if (err.code !== 'EPERM' && err.code !== 'EACCES') throw err;
    t.skip('TCP listen unavailable: ' + err.code);
    return false;
  }
}

async function watch(app) {
  const response = await fetch(app.screen + 'events');
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  let buffer = '';
  return async (name, predicate = () => true) => {
    for (;;) {
      while (!buffer.includes('\n\n')) {
        const {value, done} = await reader.read();
        assert.ok(!done, 'SSE closed while waiting for ' + name);
        buffer += Buffer.from(value).toString();
      }
      const end = buffer.indexOf('\n\n');
      const message = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (message.startsWith('event: ' + name + '\n')) {
        const data = JSON.parse(message.split('\ndata: ')[1]);
        if (predicate(data)) return data;
      }
    }
  };
}

function post(app, path, body) {
  return fetch(app.screen + path, {
    method:'POST', headers:{Origin:new URL(app.screen).origin, 'Content-Type':'application/json'},
    body:body === undefined ? undefined : JSON.stringify(body),
  });
}

async function pair(t, base, code, expectedSlot) {
  const endpoint = base.replace(/^http/, 'ws') + 'input';
  const ws = new WebSocket(endpoint, {origin:new URL(base).origin, rejectUnauthorized:false});
  t.after(() => ws.terminate());
  const messages = [];
  ws.on('message', data => messages.push(data.toString()));
  await once(ws, 'open');
  if (expectedSlot === false) {
    const closed = once(ws, 'close');
    ws.send(code);
    assert.equal((await closed)[0], 4001);
    return;
  }
  const ready = new Promise(resolve => {
    ws.on('message', () => {
      if (messages.length === (expectedSlot ? 2 : 1)) resolve();
    });
  });
  ws.send(code);
  await ready;
  assert.deepEqual(messages, expectedSlot ? ['ready', 'slot ' + expectedSlot] : ['ready']);
  return ws;
}

function assertQr(pairing, query = '') {
  const image = qr(0, 'M');
  image.addData(pairing.url + query + '#' + pairing.code);
  image.make();
  assert.equal(pairing.picture, image.createDataURL(7, 28));
}

test('four independent slots, rotating codes, soft zero and party switches', {timeout:10000}, async t => {
  if (!await canListen(t)) return;
  temporaryHome(t);
  const frames = Array.from({length:4}, () => []);
  const closedOutputs = [];
  const created = [];
  let pendingOutput;
  function outputFactory(index) {
    created.push(index);
    if (index === 1 && pendingOutput) return pendingOutput.promise;
    const output = {
      send(input) { frames[index].push({input, time:performance.now()}); },
      close() { closedOutputs.push(index); },
    };
    return index % 2 ? Promise.resolve(output) : output;
  }
  const app = start({open:false, autoPick:true, outputFactory, port:18865});
  t.after(app.stop);
  await once(app.mobile, 'listening');
  const next = await watch(app);
  let invite = await next('pair');
  assert.equal(invite.url, app.httpUrl);
  assertQr(invite, '?mode=joycon');
  const initial = await next('slots');
  assert.deepEqual([initial.maxPlayers, initial.partyMode, initial.useHttps], [4, true, false]);
  assert.deepEqual(initial.slots.map(s => [s.slot, s.connected]), [[1,false],[2,false],[3,false],[4,false]]);

  const phones = [];
  for (let slot = 1; slot <= 4; slot++) {
    phones.push(await pair(t, invite.url, invite.code, slot));
    const replacement = await next('pair');
    if (slot < 4) {
      assert.notEqual(replacement.code, invite.code);
      assertQr(replacement, '?mode=joycon');
      if (slot === 1) await pair(t, invite.url, invite.code, false);
    } else {
      assert.deepEqual(replacement, {connected:true});
    }
    invite = replacement;
  }
  assert.deepEqual(created, [0,1,2,3]);
  await next('slots', data => data.slots.every(slot => slot.connected));

  const inputs = [[...zero, ...motion.slice(8)], zero.with(0, 0.2), zero.with(0, 0.3), zero.with(0, 0.4)];
  phones[0].send(JSON.stringify(inputs[0]));
  await next('slots', data => data.slots[0].hasMotion);
  await sleep(50);
  for (let i = 1; i < phones.length; i++) phones[i].send(JSON.stringify(inputs[i]));
  const active = await next('slots', data => data.slots.every(slot => slot.input.some(Boolean)));
  assert.deepEqual(active.slots.map(s => s.input), inputs);
  assert.deepEqual(active.slots.map(s => s.hasMotion), [true,false,false,false]);
  const firstSlotNeutral = Array(14).fill(0);
  const firstCentered = await next('slots', data => !data.slots[0].input.some(Boolean));
  assert.deepEqual(firstCentered.slots.map(s => s.input), [firstSlotNeutral, ...inputs.slice(1)]);
  const centered = await next('slots', data => data.slots.every(s => s.count > 0 && !s.input.some(Boolean)));
  assert.deepEqual(centered.slots.map(s => s.count), active.slots.map(s => s.count));
  assert.ok(centered.slots.every(s => s.connected));
  for (const [i, log] of frames.entries()) {
    const activeFrame = log.findIndex(entry => JSON.stringify(entry.input) === JSON.stringify(inputs[i]));
    assert.ok(activeFrame >= 0);
    const zeroFrame = log[activeFrame + 1];
    assert.deepEqual(zeroFrame.input, i === 0 ? firstSlotNeutral : zero);
    assert.ok(zeroFrame.time - log[activeFrame].time >= 115);
  }

  const disconnected = once(phones[1], 'close');
  assert.equal((await post(app, 'disconnect?slot=2')).status, 204);
  await disconnected;
  const reopened = await next('pair');
  assertQr(reopened, '?mode=joycon');
  const remaining = await next('slots', data => !data.slots[1].connected);
  assert.deepEqual(remaining.slots.map(s => s.connected), [true,false,true,true]);
  assert.deepEqual(closedOutputs, [1]);
  const second = await pair(t, reopened.url, reopened.code, 2);
  const removed = Promise.all([second, ...phones.slice(2)].map(ws => once(ws, 'close')));
  for (const ws of [phones[0], second, ...phones.slice(2)]) ws.send(JSON.stringify(zero.with(0, 1)));
  await next('slots', data => data.slots.every(s => s.input[0] === 1));
  assert.equal((await post(app, 'party', {maxPlayers:2})).status, 400);
  assert.equal((await post(app, 'party', {maxPlayers:1})).status, 204);
  await removed;
  const single = await next('slots', data => data.maxPlayers === 1);
  assert.equal(single.partyMode, false);
  assert.deepEqual(single.slots.map(s => s.connected), [true,false,false,false]);
  assert.deepEqual(closedOutputs, [1,1,2,3]);
  for (const i of [1,2,3]) assert.deepEqual(frames[i].at(-1).input, zero);

  assert.equal((await post(app, 'party', {maxPlayers:4})).status, 204);
  const partyInvite = await next('pair', event => Boolean(event.code));
  await next('slots', data => data.maxPlayers === 4);
  const delayed = Promise.withResolvers();
  pendingOutput = delayed;
  const oldSecond = await pair(t, partyInvite.url, partyInvite.code, 2);
  await nextTurn();
  pendingOutput = null;
  assert.equal(created.at(-1), 1);
  const oldSecondClosed = once(oldSecond, 'close');
  assert.equal((await post(app, 'disconnect?slot=2')).status, 204);
  await oldSecondClosed;
  const newInvite = await next('pair', event => event.code && event.code !== partyInvite.code);
  // Both pairing and disconnect rotate the code while other slots are free.
  const afterDisconnect = await next('pair', event => event.code && event.code !== newInvite.code);
  const newSecond = await pair(t, afterDisconnect.url, afterDisconnect.code, 2);
  let lateOutputClosed = false;
  delayed.resolve({
    send() { assert.fail('output for a disconnected session received a frame'); },
    close() { lateOutputClosed = true; },
  });
  await nextTurn();
  assert.ok(lateOutputClosed);
  newSecond.send(JSON.stringify(inputs[1]));
  await next('slots', data => data.slots[1].input[0] === inputs[1][0]);
  assert.deepEqual(frames[1].at(-1).input, inputs[1]);

  const allClosed = Promise.all([phones[0], newSecond].map(ws => once(ws, 'close')));
  assert.equal((await post(app, 'disconnect')).status, 204);
  await allClosed;
  const empty = await next('slots', data => data.slots.every(s => !s.connected));
  assert.deepEqual(empty.slots.map(s => s.count), [0,0,0,0]);
});

test('HTTPS QR serves the phone and WSS delivers 14-element frames', {timeout:10000}, async t => {
  if (!await canListen(t)) return;
  const home = temporaryHome(t);
  const {address} = chooseNetwork(undefined, {autoPick:true});
  const cached = checkedCertificate(t, address, home);
  const frames = [];
  const output = {send(input) { frames.push(input); }, close() {}};
  const app = start({ip:address, open:false, output, port:18965});
  t.after(app.stop);
  assert.ok(app.mobileHttps);
  await Promise.all([once(app.mobile, 'listening'), once(app.mobileHttps, 'listening')]);
  assert.equal(app.httpsUrl, 'https://' + address + ':18967/');
  const next = await watch(app);
  const plain = await next('pair');
  assert.equal(plain.url, app.httpUrl);
  assert.equal((await post(app, 'party', {https:true})).status, 204);
  const secure = await next('pair', pair => pair.url === app.httpsUrl);
  assert.equal(app.url, app.httpsUrl);
  assertQr(secure);
  const tlsState = await next('slots', data => data.useHttps);
  assert.equal(tlsState.httpsUrl, app.httpsUrl);

  const page = await new Promise((resolve, reject) => {
    https.get(app.httpsUrl + '?mode=joycon', {rejectUnauthorized:false}, res => {
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.socket.getPeerCertificate().raw, new X509Certificate(cached.cert).raw);
      res.setEncoding('utf8');
      let html = '';
      res.on('data', chunk => html += chunk);
      res.on('end', () => resolve({html, csp:res.headers['content-security-policy']}));
      res.on('error', reject);
    }).on('error', reject);
  });
  assert.match(page.html, /phone\.js/);
  assert.ok(page.csp.includes('ws://' + address + ':18965 wss://' + address + ':18967'));
  await pair(t, app.httpUrl, plain.code, false);
  const ws = await pair(t, secure.url, secure.code);
  ws.send(JSON.stringify(motion));
  const received = await next('slots', data => data.slots[0].hasMotion);
  assert.deepEqual(received.slots[0].input, motion);
  assert.equal(received.slots[0].count, 1);
  assert.deepEqual(frames.at(-1), motion);
  const centered = await next('slots', data => data.slots[0].hasMotion && !data.slots[0].input.some(Boolean));
  assert.deepEqual(centered.slots[0].input, Array(14).fill(0));
  assert.ok(centered.slots[0].connected);
});
