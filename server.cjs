'use strict';
const http = require('node:http');
const { networkInterfaces } = require('node:os');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocketServer } = require('ws');
const qr = require('qrcode-generator');

const privateIP = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const num = ip => ip.split('.').reduce((n, byte) => (n << 8) | Number(byte), 0);
const VIRTUAL_NIC = /(vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|tailscale|zerotier|wireguard|clash|mihomo|sing-box|meta|radmin|hamachi|loopback|npcap|本地连接\*|^utun|^tun|^tap)/i;

function listNetworks(interfacesOverride) {
  const source = interfacesOverride || networkInterfaces();
  return Object.entries(source).flatMap(([name, list]) =>
    (list || [])
      .filter(a => a && a.family === 'IPv4' && !a.internal && privateIP(a.address))
      .map(a => ({
        name,
        address: a.address,
        netmask: a.netmask,
        virtual: VIRTUAL_NIC.test(name),
      }))
  );
}

function scoreNetwork(nic) {
  let score = 0;
  if (nic.address.startsWith('192.168.')) score += 30;
  else if (nic.address.startsWith('10.')) score += 20;
  else score += 10;
  if (/(wi-fi|wlan|无线局域网|wlp|^en0$)/i.test(nic.name)) score += 5;
  else if (/(ethernet|以太网|eth|enp)/i.test(nic.name)) score += 4;
  return score;
}

function chooseNetwork(requested, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const platform = opts.platform ?? process.platform;
  const autoPick = Boolean(opts.autoPick);
  const all = listNetworks(opts.interfaces);
  let allowed;
  if (requested) {
    allowed = all.filter(a => a.address === requested);
  } else {
    const physical = all.filter(a => !a.virtual);
    if (platform === 'darwin') {
      const en0 = physical.filter(a => a.name === 'en0');
      allowed = en0.length === 1 ? en0 : physical.filter(a => /^en\d+$/.test(a.name));
    } else {
      const lanRx = /^(wi-fi|wlan|ethernet|以太网|无线局域网)(\s*\d+)?$/i;
      const linuxRx = /^(wlp\S+|eth\d+|enp\S+|wlan\d+)$/i;
      allowed = physical.filter(a => lanRx.test(a.name) || linuxRx.test(a.name));
      if (allowed.length === 0) allowed = physical;
    }
  }
  let picked;
  if (allowed.length === 1) {
    picked = allowed[0];
  } else if (!requested && autoPick && allowed.length > 1) {
    picked = [...allowed].sort((a, b) => scoreNetwork(b) - scoreNetwork(a))[0];
  } else {
    throw Error('请连接 Wi-Fi / 有线局域网，或用 --ip 指定唯一的局域网 IPv4。可选地址 ' +
      all.map(a => a.name + ' ' + a.address).join('，'));
  }
  const {address, netmask} = picked;
  return {address, permits: ip => privateIP(ip) && ((num(ip) ^ num(address)) & num(netmask)) === 0};
}

const {prompt: calibrationPrompt} = require('./voronoi.js');
function validCalibration(value) {
  if (!value || !Object.hasOwn(value,'cal') || Object.keys(value).length!==1) return false;
  const c = value.cal;
  if (c===null) return true;
  if (!Number.isInteger(c.step) || c.step<1 || c.step>26) return false;
  const expected = calibrationPrompt(c.step);
  return Object.keys(c).length===Object.keys(expected).length &&
    Object.entries(expected).every(([key,v])=>c[key]===v);
}
const neutral = () => Array(8).fill(0);
const valid = a => Array.isArray(a) && a.length === 8 &&
  a.slice(0,4).every(x => Number.isFinite(x) && Math.abs(x) <= 1) &&
  a.slice(4,6).every(x => Number.isFinite(x) && x >= 0 && x <= 1) &&
  Number.isInteger(a[6]) && a[6] >= 0 && a[6] <= 2047 &&
  [0,1,2,4,8,5,6,9,10].includes(a[7]); // up, down, left, right, no opposites

function start({ip, port = 8765, open = true, ttl = 120000, output = null, driverStatus = null, onDriverRecheck = null, autoPick = false} = {}) {
  const {address, permits} = chooseNetwork(ip, {autoPick});
  if (!Number.isInteger(port) || port < 1024 || port > 65534) throw Error('端口需在 1024 至 65534 之间');
  const lan = address + ':' + port;
  const local = '127.0.0.1:' + (port + 1);
  const url = 'http://' + lan + '/';
  const screen = 'http://' + local + '/';
  const viewers = new Set();
  let currentOutput = output;
  let currentDriver = driverStatus ?? (output
    ? {ok:true, active:true, driver: process.platform === 'darwin' ? 'OpenJoystickDriver' : process.platform === 'win32' ? 'ViGEmBus' : 'virtual', message:'虚拟手柄输出已启用'}
    : {ok:false, active:false, driver:'none', reason:'monitor_only', message:'仅监控模式（未连接虚拟手柄驱动）'});
  let rtt = null, phone, expires, code, picture, last, attempts = 0, input = neutral(), count = 0;
  let stopping = false;
  function event(name, data, target) {
    const frame = 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const res of target ? [target] : viewers) {
      if (res.writableLength > 65536) res.destroy();
      else res.write(frame);
    }
  }
  function pairing(target) {
    event('pair', phone ? {connected:true} :
      {connected:false, url, code, picture, seconds:Math.max(0,Math.ceil((expires-performance.now()) / 1000))}, target);
  }
  function state(target) { event('pad', {input,count,rtt}, target); }
  function rotate() {
    code = Array.from(randomBytes(8), x => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x & 31]).join('');
    expires = performance.now() + ttl;
    const image = qr(0,'M');
    image.addData(url + '#' + code);
    image.make();
    picture = image.createDataURL(7,28);
    pairing();
  }
  let watchdog, cal=null;
  function reset() {
    clearTimeout(watchdog);
    cal=null;
    event('cal',null);
    const previous = phone;
    phone = null;
    rtt = null;
    input = neutral();
    count = 0;
    currentOutput?.send(input);
    previous?.terminate();
    if (!stopping) { rotate(); state(); }
  }
  rotate();
  function site(isScreen) {
    const page = isScreen ? 'receiver' : 'phone';
    const paths = new Map([
      ['/', ['text/html', page + '.html']],
      ['/style.css', ['text/css', 'style.css']],
      ['/' + page + '.js', ['text/javascript', page + '.js']]
    ]);
    if (!isScreen) {
      paths.set("/voronoi.js",["text/javascript","voronoi.js"]);
      paths.set("/jsQR.js",["text/javascript",join("node_modules","jsqr","dist","jsQR.js")]);
    }
    const server = http.createServer({headersTimeout:5000,requestTimeout:10000}, (req,res) => {
      function reject(n) { res.writeHead(n).end(); }
      if (req.headers.host !== (isScreen ? local : lan) ||
          (!isScreen && !permits(req.socket.remoteAddress)) ||
          (req.headers.origin && req.headers.origin !== (isScreen ? screen : url).slice(0,-1))) return reject(403);
      res.setHeader('Cache-Control','no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; img-src data:; style-src 'self'; connect-src " +
        (isScreen ? "'self'" : 'ws://' + lan) + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      if (isScreen && req.url === '/disconnect' && req.method === 'POST' &&
          req.headers.origin === screen.slice(0,-1)) { reset(); return reject(204); }
      if (isScreen && req.url === '/driver/recheck' && req.method === 'POST' &&
          req.headers.origin === screen.slice(0,-1)) {
        Promise.resolve(onDriverRecheck ? onDriverRecheck() : currentDriver).then(status => {
          if (status) { currentDriver = status; event('driver', currentDriver); }
          res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'});
          res.end(JSON.stringify(currentDriver));
        }).catch(err => {
          res.writeHead(500, {'Content-Type':'application/json; charset=utf-8'});
          res.end(JSON.stringify({ok:false, active:false, message:err.message}));
        });
        return;
      }
      if (req.method !== 'GET') return reject(405);
      if (isScreen && req.url === '/events') {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        viewers.add(res);
        res.on('close', () => viewers.delete(res));
        event('mode', {virtual: Boolean(currentOutput)}, res);
        event('driver', currentDriver, res);
        pairing(res); state(res); event('cal',cal,res);
        return;
      }
      if (!paths.has(req.url)) return reject(404);
      const [type,file] = paths.get(req.url);
      res.writeHead(200,{'Content-Type':type + '; charset=utf-8'});
      res.end(readFileSync(join(__dirname,file)));
    });
    server.maxConnections = 32;
    return server;
  }
  const monitor = site(true), mobile = site(false);
  const sockets = new WebSocketServer({noServer:true,maxPayload:256,perMessageDeflate:false});
  mobile.on('upgrade', (req,socket,head) => {
    socket.on('error', () => socket.destroy());
    if (req.headers.host !== lan || req.headers.origin !== url.slice(0,-1) ||
        req.url !== '/input' || !permits(socket.remoteAddress) ||
        sockets.clients.size >= 8 || attempts >= 12) return socket.destroy();
    attempts++;
    sockets.handleUpgrade(req,socket,head, ws => {
      const timer = setTimeout(() => ws.terminate(), 3000);
      let quota = 180, windowStart = performance.now();
      // Browser WebSockets answer protocol pings even when JS is busy.
      // Only input frames refresh the watchdog.
      let pingAt = -Infinity, nonce;
      ws.on('pong', data => {
        if (ws !== phone || !nonce || !data.equals(nonce)) return;
        nonce = null;
        rtt = Math.round((performance.now() - pingAt)*10)/10;
        ws.send('rtt ' + rtt);
        event('rtt', rtt);
      });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        clearTimeout(timer);
        if (ws === phone) reset();
      });
      ws.on('message', (data,binary) => {
        const now = performance.now();
        if (binary) return ws.terminate();
        if (ws !== phone) {
          if (phone || now >= expires || data.length !== 8 || !timingSafeEqual(data,Buffer.from(code))) {
            return ws.close(4001,'pair again');
          }
          clearTimeout(timer);
          phone = ws;
          watchdog = setTimeout(reset,800);
          last = now;
          code = picture = null;
          pairing();
          ws.send('ready');
          return;
        }
        if (now - windowStart >= 1000) { windowStart = now; quota = 180; }
        if (--quota < 0 || now - last >= 800) return reset();
        let value;
        try { value = JSON.parse(data.toString()); } catch { return reset(); }
        if (validCalibration(value)) {
          if (value.cal && !cal) {
            if (input.some(Boolean)) currentOutput?.send(neutral());
            input=neutral();
            state();
          }
          cal=value.cal;
          event('cal',cal);
          return;
        }
        if (!valid(value) || (cal && value.some(Boolean))) return reset();
        watchdog.refresh();
        input = value;
        if (!cal) currentOutput?.send(input);
        last = now;
        if (now - pingAt >= 1000) {
          pingAt = now;
          nonce = randomBytes(4);
          ws.ping(nonce);
        }
        count++;
        state();
      });
    });
  });
  const watch = setInterval(() => {
    const now = performance.now();
    if (!phone && now >= expires) rotate();

  },50);
  const bucket = setInterval(() => {attempts = 0;},10000);
  function setOutput(nextOutput, nextDriver) {
    if (currentOutput && currentOutput !== nextOutput) {
      try { currentOutput.close(); } catch {}
    }
    currentOutput = nextOutput || null;
    if (nextDriver) currentDriver = nextDriver;
    if (currentOutput) currentOutput.send(cal ? neutral() : input);
    event('mode', {virtual: Boolean(currentOutput)});
    event('driver', currentDriver);
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    reset();
    currentOutput?.close();
    clearInterval(watch); clearInterval(bucket);
    for (const ws of sockets.clients) ws.terminate();
    for (const res of viewers) res.end();
    for (const server of [monitor,mobile]) { server.close(); server.closeAllConnections(); }
  }
  for (const server of [monitor,mobile]) server.on('error', err => {
    console.error('启动失败',err.message,'请检查网络或用 --port 选择两个连续空闲端口。');
    process.exitCode = 1;
    stop();
  });
  monitor.listen(port + 1, '127.0.0.1', () => mobile.listen(port, address, () => {
    console.log('电脑接收页',screen,'\n手机手输',url,'\n请在电脑接收页查看二维码和配对码。Ctrl+C 停止。');
    if (open) {
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
      spawn(cmd,[screen],{stdio:'ignore'}).on('error',()=>console.warn('请手动打开',screen)).unref();
    }
  }));
  return {stop,monitor,mobile,screen,url,setOutput};
}

module.exports = {start, chooseNetwork, listNetworks, valid, validCalibration};
if (require.main === module) {
  const args = process.argv.slice(2);
  const option = key => {
    if (!args.includes(key)) return;
    const value = args[args.indexOf(key)+1];
    if (!value) throw Error(key + ' 需要参数');
    return value;
  };
  try {
    const {stop} = start({ip:option('--ip'), port:Number(option('--port') ?? 8765),open:!args.includes('--no-open')});
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
