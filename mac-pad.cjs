'use strict';
const {spawn, execFileSync} = require('node:child_process');
const {existsSync} = require('node:fs');
const {join} = require('node:path');
const {start, chooseNetwork} = require('./server.cjs');

const keys = ['LeftShoulder','West','North','East','South','RightShoulder',
  'LeftStickClick','RightStickClick','Back','Start','Guide'];
const directions = ['DpadUp','DpadDown','DpadLeft','DpadRight'];
const profile = 'game-controller-compatible';
const profileName = 'GameControllerCompatible';
function isPublishedLine(line) {
  return !line.includes('error[') && (line.includes(profileName) || line.includes(profile));
}
function frame([LeftStickX, LeftStickY, RightStickX, RightStickY, LeftTrigger, RightTrigger, mask, hat]) {
  return JSON.stringify({
    axes: {LeftStickX, LeftStickY, RightStickX, RightStickY, LeftTrigger, RightTrigger},
    dpad: directions.filter((_, index) => hat & (1 << index)),
    buttons: keys.filter((_, index) => mask & (1 << index))
  }) + '\n';
}

function option(args, key) {
  if (!args.includes(key)) return;
  const value = args[args.indexOf(key) + 1];
  if (!value) throw Error(key + ' 需要参数');
  return value;
}

function launch(args = process.argv.slice(2)) {
  if (process.platform !== 'darwin') throw Error('需要 macOS');
  const ip = chooseNetwork(option(args, '--ip')).address;
  const app = process.env.POCKETPAD_OJD_APP || '/Applications/OpenJoystickDriver.app';
  const binary = join(app, 'Contents/MacOS/OpenJoystickDriver');
  if (!existsSync(binary)) throw Error('找不到 OpenJoystickDriver，请查看 MACOS_TEST_RECOVERY.md');
  execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict','-R=anchor apple generic and certificate leaf[subject.OU] = "9PQP6CDMQT" and identifier "com.openjoystickdriver"',app], {timeout:10000});
  execFileSync(binary, ['service','start'], {argv0:'ojd', timeout:10000, stdio:'inherit'});
  const feed = spawn(binary,['virtual','feed','--as',profile],
    {argv0:'ojd', stdio:['pipe','ignore','pipe']});
  let closing = false;
  let appServer;
  function failed(error) {
    if (closing) return;
    console.error('虚拟手柄输出中断', error);
    process.exitCode = 1;
    stop();
  }
  feed.on('error',failed);
  feed.stdin.on('error',failed);
  feed.on('exit',(code,signal)=>failed(signal || code));
  const output = {
    send(input) {
      if (closing) return;
      if (!feed.stdin.write(frame(input))) {
        queueMicrotask(()=>failed('输出积压'));
      }
    },
    close() {
      clearTimeout(deadline);
      closing = true;
      feed.stdin.end(frame(Array(8).fill(0)));
      const timer = setTimeout(()=>feed.kill('SIGKILL'),2500);
      timer.unref();
      feed.once('close',()=>clearTimeout(timer));
    }
  };
  function stop() {
    if (appServer) appServer.stop();
    else if (!closing) output.close();
  }
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  const deadline = setTimeout(()=>failed('等待虚拟手柄超时'),10000);
  // OJD 0.8 reports successful publication with profile.rawValue (GameControllerCompatible) on stderr.
  const lines = require('node:readline').createInterface({input:feed.stderr});
  lines.on('line', line => {
    console.error(line);
    if (closing || appServer || !isPublishedLine(line)) return;
    clearTimeout(deadline);
    appServer = start({ip, port:Number(option(args,'--port') ?? 8865), open:!args.includes('--no-open'), output});
    appServer.mobile.once('listening',()=>process.send?.('ready'));
  });
}
if (require.main === module) {
  try { launch(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = {frame, isPublishedLine};
