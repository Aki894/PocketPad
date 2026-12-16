'use strict';
const http = require('node:http');
const https = require('node:https');
const { networkInterfaces } = require('node:os');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocketServer } = require('ws');
const qr = require('qrcode-generator');
const {ensureLanCert} = require('./tls-cert.cjs');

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
const neutral = (length = 8) => Array(length).fill(0);
const within = (value, limit) => Number.isFinite(value) && Math.abs(value) <= limit;
const valid = a => Array.isArray(a) && (a.length === 8 || a.length === 14) &&
  [0,1,2,3].every(i => within(a[i], 1)) &&
  [4,5].every(i => Number.isFinite(a[i]) && a[i] >= 0 && a[i] <= 1) &&
  Number.isInteger(a[6]) && a[6] >= 0 && a[6] <= 2047 &&
  [0,1,2,4,8,5,6,9,10].includes(a[7]) &&
  (a.length === 8 || ([8,9,10].every(i => within(a[i], 35)) &&
    [11,12,13].every(i => within(a[i], 80))));

function start({
  ip, port = 8765, open = true, ttl = 120000, output = null, outputFactory = null,
  maxPlayers = output ? 1 : outputFactory ? 4 : 1, https: useHttps = false,
  driverStatus = null, onDriverRecheck = null, autoPick = false, softZeroMs = 120,
} = {}) {
  const {address, permits} = chooseNetwork(ip, {autoPick});
  if (!Number.isInteger(port) || port < 1024 || port > 65534) throw Error('端口需在 1024 至 65534 之间');
  if (![1,2,3,4].includes(maxPlayers)) throw Error('玩家人数需在 1 至 4 之间');
  const lan = address + ':' + port;
  const local = '127.0.0.1:' + (port + 1);
  const secureLan = address + ':' + (port + 2);
  const httpUrl = 'http://' + lan + '/';
  const screen = 'http://' + local + '/';
  const credentials = port <= 65533 ? ensureLanCert(address) : null;
  let httpsUrl = credentials ? 'https://' + secureLan + '/' : null;
  const viewers = new Set();
  const slots = Array.from({length:4}, (_, slot) => ({
    slot, ws:null, input:neutral(), count:0, rtt:null, last:null, watchdog:null,
    softZero:null, cal:null, output:slot === 0 ? output : null, pendingOutput:null,
  }));
  let fixedOutput = output;
  let currentDriver = driverStatus ?? (output || outputFactory
    ? {ok:true, active:true, driver: process.platform === 'darwin' ? 'OpenJoystickDriver' : process.platform === 'win32' ? 'ViGEmBus' : 'virtual', message:'虚拟手柄输出已启用'}
    : {ok:false, active:false, driver:'none', reason:'monitor_only', message:'仅监控模式（未连接虚拟手柄驱动）'});
  let expires, code, picture, attempts = 0;
  let stopping = false;
  const url = () => (useHttps && httpsUrl) || httpUrl;
  const freeSlot = () => slots.find(player => player.slot < maxPlayers && !player.ws);
  const hasOutput = () => Boolean(fixedOutput || outputFactory);

  function event(name, data, target) {
    const frame = 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const res of target ? [target] : viewers) {
      if (res.writableLength > 65536) res.destroy();
      else res.write(frame);
    }
  }
  function pairing(target) {
    event('pair', freeSlot()
      ? {connected:false, url:url(), code, picture, seconds:Math.max(0,Math.ceil((expires-performance.now()) / 1000))}
      : {connected:true}, target);
  }
  function slotState(target) {
    event('slots', {
      maxPlayers, partyMode:maxPlayers > 1, useHttps, httpUrl, httpsUrl,
      slots: slots.map(({slot, ws, rtt, count, input}) => ({
        slot:slot + 1, connected:Boolean(ws), rtt, count, input, hasMotion:input.length === 14,
      })),
    }, target);
  }
  function state(player = slots[0], target) {
    const {input, count, rtt} = player;
    event('pad', {input,count,rtt}, target);
    slotState(target);
  }
  function rotate() {
    const previousCode = code;
    do {
      code = Array.from(randomBytes(8), x => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x & 31]).join('');
    } while (code === previousCode);
    expires = performance.now() + ttl;
    const image = qr(0,'M');
    image.addData(url() + (maxPlayers > 1 ? '?mode=joycon' : '') + '#' + code);
    image.make();
    picture = image.createDataURL(7,28);
    pairing();
  }
  function clearSoftZero(player) {
    clearTimeout(player.softZero);
    player.softZero = null;
  }
  function refreshSoftZero(player) {
    if (!player.input.some(Boolean)) return clearSoftZero(player);
    if (player.softZero) return player.softZero.refresh();
    player.softZero = setTimeout(() => {
      player.softZero = null;
      if (player.ws && player.input.some(Boolean)) {
        player.input = neutral(player.input.length);
        player.output?.send(player.input);
        state(player);
      }
    }, softZeroMs);
  }
  function clearPlayer(player) {
    clearTimeout(player.watchdog);
    clearSoftZero(player);
    const {ws, input, output} = player;
    Object.assign(player, {
      ws:null, input:neutral(), count:0, rtt:null, last:null, watchdog:null, cal:null, pendingOutput:null,
    });
    output?.send(neutral(input.length));
    if (output && output !== fixedOutput) {
      player.output = null;
      output.close();
    }
    ws?.terminate();
  }
  function reset(players) {
    for (const player of players) clearPlayer(player);
    if (!stopping) {
      if (players.includes(slots[0])) event('cal',null);
      rotate();
      state();
    }
  }
  function assignOutput(player, ws) {
    if (!outputFactory || player.output || player.pendingOutput) return;
    player.pendingOutput = ws;
    Promise.resolve().then(() => {
      if (player.ws === ws) return outputFactory(player.slot);
    }).then(next => {
      if (!next) return;
      if (player.ws !== ws || player.output) {
        next.close();
        return;
      }
      player.output = next;
      next.send(player.cal ? neutral(player.input.length) : player.input);
    }).catch(err => console.warn('虚拟手柄启动失败', err.message)).finally(() => {
      if (player.pendingOutput === ws) player.pendingOutput = null;
    });
  }
  function updateParty(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
        Object.keys(options).some(key => key !== 'maxPlayers' && key !== 'https') ||
        ('maxPlayers' in options && ![1,4].includes(options.maxPlayers)) ||
        ('https' in options && typeof options.https !== 'boolean')) return false;
    const nextPlayers = options.maxPlayers ?? maxPlayers;
    const nextHttps = options.https ?? useHttps;
    if (nextPlayers === maxPlayers && nextHttps === useHttps) return true;
    for (const player of slots.slice(nextPlayers, maxPlayers)) clearPlayer(player);
    maxPlayers = nextPlayers;
    useHttps = nextHttps;
    rotate();
    state();
    return true;
  }
  rotate();
  function site(isScreen, tls) {
    const host = isScreen ? local : tls ? secureLan : lan;
    const origin = (tls ? 'https://' : 'http://') + host;
    const page = isScreen ? 'receiver' : 'phone';
    const paths = new Map([
      ['/', ['text/html', page + '.html']],
      ['/style.css', ['text/css', 'style.css']],
      ['/' + page + '.js', ['text/javascript', page + '.js']]
    ]);
    if (!isScreen) {
      paths.set("/voronoi.js",["text/javascript","voronoi.js"]);
      paths.set('/apex-engine.js', ['text/javascript', 'apex-engine.js']);
      paths.set("/jsQR.js",["text/javascript",join("node_modules","jsqr","dist","jsQR.js")]);
    }
    const server = (tls ? https : http).createServer({headersTimeout:5000,requestTimeout:10000, ...tls}, (req,res) => {
      function reject(n) { res.writeHead(n).end(); }
      if (req.headers.host !== host ||
          (!isScreen && !permits(req.socket.remoteAddress)) ||
          (req.headers.origin && req.headers.origin !== origin)) return reject(403);
      const [path, query] = req.url.split('?', 2);
      res.setHeader('Cache-Control','no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');
      const connect = isScreen ? "'self'" : 'ws://' + lan + (httpsUrl ? ' wss://' + secureLan : '');
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; img-src data:; style-src 'self'; connect-src " +
        connect + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      if (isScreen && req.method === 'POST' && req.headers.origin === origin) {
        if (path === '/disconnect') {
          const params = new URLSearchParams(query);
          const requested = params.get('slot');
          if (requested !== null && !/^[1-4]$/.test(requested)) return reject(400);
          reset(requested === null ? slots.slice(0, maxPlayers) : [slots[Number(requested) - 1]]);
          return reject(204);
        }
        if (path === '/party') {
          let size = 0;
          const chunks = [];
          req.on('data', chunk => {
            size += chunk.length;
            if (size <= 1024) chunks.push(chunk);
          });
          req.on('end', () => {
            if (size > 1024) return reject(413);
            let options;
            try { options = JSON.parse(Buffer.concat(chunks).toString()); }
            catch { return reject(400); }
            return reject(updateParty(options) ? 204 : 400);
          });
          return;
        }
      }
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
        event('mode', {virtual:hasOutput()}, res);
        event('driver', currentDriver, res);
        pairing(res); state(slots[0], res); event('cal',slots[0].cal,res);
        return;
      }
      if (!paths.has(path)) return reject(404);
      const [type,file] = paths.get(path);
      res.writeHead(200,{'Content-Type':type + '; charset=utf-8'});
      res.end(readFileSync(join(__dirname,file)));
    });
    server.maxConnections = 32;
    return server;
  }
  const monitor = site(true), mobile = site(false);
  let mobileHttps = null;
  if (credentials) {
    try { mobileHttps = site(false, {key:credentials.key, cert:credentials.cert}); }
    catch { httpsUrl = null; rotate(); }
  }
  const sockets = new WebSocketServer({noServer:true,maxPayload:512,perMessageDeflate:false});
  function acceptInput(server, baseUrl) {
    const {host, origin} = new URL(baseUrl);
    server.on('upgrade', (req,socket,head) => {
      socket.on('error', () => socket.destroy());
      if (req.headers.host !== host || req.headers.origin !== origin ||
          req.url !== '/input' || !permits(socket.remoteAddress) ||
          sockets.clients.size >= 8 || attempts >= 12) return socket.destroy();
      attempts++;
      sockets.handleUpgrade(req,socket,head, ws => {
        const timer = setTimeout(() => ws.terminate(), 3000);
        let player, quota = 300, windowStart = performance.now();
        // Protocol pings measure transport latency. Only input refreshes the watchdog.
        let pingAt = -Infinity, nonce;
        ws.on('pong', data => {
          if (player?.ws !== ws || !nonce || !data.equals(nonce)) return;
          nonce = null;
          player.rtt = Math.round((performance.now() - pingAt)*10)/10;
          ws.send('rtt ' + player.rtt);
          event('rtt', player.rtt);
          slotState();
        });
        ws.on('error', () => ws.terminate());
        ws.on('close', () => {
          clearTimeout(timer);
          if (player?.ws === ws) reset([player]);
        });
        ws.on('message', (data,binary) => {
          const now = performance.now();
          if (binary) return ws.terminate();
          if (!player) {
            const available = freeSlot();
            if (!available || now >= expires || data.length !== 8 || !timingSafeEqual(data,Buffer.from(code))) {
              return ws.close(4001,'pair again');
            }
            clearTimeout(timer);
            player = available;
            player.ws = ws;
            player.watchdog = setTimeout(() => reset([player]),800);
            player.last = now;
            ws.send('ready');
            if (maxPlayers > 1) ws.send('slot ' + (player.slot + 1));
            rotate();
            slotState();
            assignOutput(player, ws);
            return;
          }
          if (player.ws !== ws) return;
          if (now - windowStart >= 1000) { windowStart = now; quota = 300; }
          if (--quota < 0 || now - player.last >= 800) return reset([player]);
          let value;
          try { value = JSON.parse(data.toString()); } catch { return reset([player]); }
          if (validCalibration(value)) {
            if (value.cal && !player.cal) {
              clearSoftZero(player);
              if (player.input.some(Boolean)) player.output?.send(neutral(player.input.length));
              player.input = neutral(player.input.length);
              state(player);
            }
            player.cal = value.cal;
            if (player.slot === 0) event('cal',player.cal);
            return;
          }
          if (!valid(value) || (player.cal && value.some(Boolean))) return reset([player]);
          player.watchdog.refresh();
          player.input = value;
          refreshSoftZero(player);
          if (!player.cal) player.output?.send(value);
          player.last = now;
          if (now - pingAt >= 1000) {
            pingAt = now;
            nonce = randomBytes(4);
            ws.ping(nonce);
          }
          player.count++;
          state(player);
        });
      });
    });
  }
  acceptInput(mobile, httpUrl);
  if (mobileHttps) acceptInput(mobileHttps, httpsUrl);
  const watch = setInterval(() => {
    if (freeSlot() && performance.now() >= expires) rotate();
  },50);
  const bucket = setInterval(() => {attempts = 0;},10000);
  function setOutput(nextOutput, nextDriver) {
    if (stopping) return;
    const first = slots[0];
    if (first.output && first.output !== nextOutput) {
      try { first.output.close(); } catch {}
    }
    first.output = fixedOutput = nextOutput || null;
    if (nextDriver) currentDriver = nextDriver;
    if (fixedOutput) fixedOutput.send(first.cal ? neutral(first.input.length) : first.input);
    else if (first.ws) assignOutput(first, first.ws);
    event('mode', {virtual:hasOutput()});
    event('driver', currentDriver);
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    reset(slots);
    fixedOutput?.close();
    clearInterval(watch); clearInterval(bucket);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    for (const res of viewers) res.end();
    for (const server of [monitor,mobile,mobileHttps]) {
      server?.close();
      server?.closeAllConnections();
    }
  }
  for (const server of [monitor,mobile]) server.on('error', err => {
    console.error('启动失败',err.message,'请检查网络或用 --port 选择两个连续空闲端口。');
    process.exitCode = 1;
    stop();
  });
  mobileHttps?.on('error', err => {
    console.warn('HTTPS 启动失败，继续使用 HTTP',err.message);
    mobileHttps = null;
    httpsUrl = null;
    if (!stopping) { rotate(); slotState(); }
  });
  monitor.listen(port + 1, '127.0.0.1', () => {
    if (stopping) return;
    mobileHttps?.listen(port + 2, address);
    mobile.listen(port, address, () => {
      console.log('电脑接收页',screen,'\n手机手输',url(),'\n请在电脑接收页查看二维码和配对码。Ctrl+C 停止。');
      if (open) {
        const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
        spawn(cmd,[screen],{stdio:'ignore'}).on('error',()=>console.warn('请手动打开',screen)).unref();
      }
    });
  });
  return {
    stop, monitor, mobile, screen, httpUrl, setOutput,
    get url() { return url(); },
    get httpsUrl() { return httpsUrl; },
    get mobileHttps() { return mobileHttps; },
  };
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
