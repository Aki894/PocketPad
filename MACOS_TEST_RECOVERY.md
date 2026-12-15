# PocketPad 在 macOS 上的实测与恢复

2026-12-14，Apple Silicon，Darwin 27.3.0。以下命令在本机终端执行。

```sh
cd /Users/nanao/Documents/code/PocketPad
```

## 测试结果与方案

- NX2Apple 1.5.2 的 NSPortBuilder 是构建工具。随包的游戏运行时代码在 /Applications/NX2Apple.app/Contents/Resources/engine/dm/host/。controllers_mac.m 读取 GCController.extendedGamepad。pad_hid_mac.h 的通用 HID 回退会排除带 GCSyntheticDevice 标志的设备，并检查 GameController 是否已接管。详见同一 engine 下的 docs/mac-controllers.md。已生成游戏可能使用不同版本的运行时。
- Moonlight Enhanced 1.3.9 (1726) 的可执行文件包含 acceptsGCController:、attachGCController:via:、extendedGamepad 和 GCExtendedGamepad 回调。两者共用的首选验证接口为 Apple GameController。使用独立输入栈的本地游戏还要逐款测试。
- mac-pad.cjs 通过签名校验后以 ojd 名称调用 OpenJoystickDriver 0.8.0 的 service start 和 virtual feed --as game-controller-compatible。按 L、X、Y、B、A、R 顺序映射两肩键和西北东南四键。手机和 feed 的 Y 正方向都向下，GameController 检查器显示向上为正。当前没有方向键、扳机、菜单或摇杆按压。
- sudo -n true 返回需要密码。实际测试以普通用户运行。原生 Swift 直接创建失败。已有 DMG 校验通过，应用签名团队 9PQP6CDMQT，含 com.apple.developer.hid.virtual.device。服务成功启动，发布失败 E2006，提示 Input Monitoring denied。系统日志 IOServiceOpen 0xe00002e2 对应 kIOReturnNotPermitted。ojd status 显示输入监控 unknown，发布数 0。该应用在创建失败后根据权限状态生成提示，须授权后复测具体原因。独立 Swift 读取 12 秒，设备数 0。
- npm test 通过，覆盖 WebSocket 配对、超时、断开、输出帧映射与归零。权限失败复测时服务入口提前退出，未开放扫码页。系统级读回、游戏内操作、串流和延迟均待实测。

## 本轮改动与清理

1. 临时以只读方式挂载原有 .macos-test/research/OJD.dmg 至 .macos-test/ojd-volume。直接运行卷内应用。service stop 超时，TERM 后仍在，核对可执行路径后仅结束本轮实例。已弹出卷并移除挂载点。保留原有 research 目录，.gitignore 排除整个 .macos-test。
2. 应用首次启动生成的 ~/Library/Application Support/OpenJoystickDriver（含设置和本地密钥）、~/Library/Logs/OpenJoystickDriver 和 ~/Library/Preferences/com.openjoystickdriver.plist 已清理。未安装应用、全局 ojd 或系统扩展，未批准隐私权限，未修改 SIP、游戏配置或登录项。系统统一日志和系统管理的缓存随系统保留。
3. 测试用端口 8865、8866、18765、18766 已释放。原有 127.0.0.1:8765 Python 服务与测试无关。项目代码保留，切回默认模式运行 npm start。macOS 输出仅由 npm run start:mac 或 node mac-test.cjs 启用。

以下检查本轮结束时均无匹配，重复检查时无输出为预期。

```sh
pgrep -x OpenJoystickDriver
hdiutil info | rg 'ojd-volume|OJD.dmg'
test -e .macos-test/ojd-volume && echo '挂载目录仍在'
lsof -nP -iTCP:8865 -iTCP:8866 -iTCP:18765 -iTCP:18766
systemextensionsctl list | rg -i 'OpenJoystickDriver|PocketPad'
hidutil list | rg -i 'OpenJoystickDriver|PocketPad'
find ~/Library/{Caches,Preferences,Logs,Application\ Support,Saved\ Application\ State,HTTPStorages,LaunchAgents} -maxdepth 1 -iname '*joystick*'
ls -d /Applications/OpenJoystickDriver.app /usr/local/bin/ojd 2>/dev/null
```

## 回到电脑后复测

1. 验证现有镜像。SHA-256 应为 369e9d23c34886e1cfda10f5eac9dc800b1fceffc054d51247acd965af225693。

```sh
shasum -a 256 .macos-test/research/OJD.dmg
codesign --verify --verbose=2 .macos-test/research/OJD.dmg
open .macos-test/research/OJD.dmg
```

2. 在 Finder 将 OpenJoystickDriver.app 拖到「应用程序」，如系统要求则在系统界面认证。弹出镜像。打开应用一次。测试只使用虚拟输出，可跳过 USB 扩展、全局 CLI 和开机启动。
3. 在「系统设置 → 隐私与安全性 → 输入监控」添加或启用 /Applications/OpenJoystickDriver.app。此权限允许读取其他应用使用期间的输入。按提示退出并重新打开应用。仅在复测明确提示 Accessibility denied 时，再决定是否在「辅助功能」给同一应用授权。记录授权前状态。
4. 关闭游戏和串流，暂时断开其他手柄。以下测试会自动发送按键。每条命令完成后再执行下一条。

```sh
cd /Users/nanao/Documents/code/PocketPad
npm test
node mac-test.cjs
```

mac-test.cjs 用本机 WebSocket 客户端发测试帧，独立 Swift 进程读取 extendedGamepad。观察六个单键、全按、超时归零、重配后反向输入、断开归零。退出码 0 表示读回断言通过。若仍报错，保留终端输出并查看最近日志。

```sh
/usr/bin/log show --last 5m --style compact --predicate 'process == "OpenJoystickDriver" AND subsystem == "com.apple.iohid"'
```

5. 启动手机实测，保持终端运行。

```sh
npm run start:mac
```

在 http://127.0.0.1:8866/ 扫码。另一终端可在项目目录运行 swift mac-check.swift，12 秒内推动双摇杆并操作六键。确认同一设备有变化且松手归零。

- NX2Apple 生成的游戏中按键加入，打开 Controllers → Button Mapping 检查设备。默认 Nintendo Positions 右侧为 A，Xbox Labels 下方为 A。若切换，记录并恢复旧映射，该游戏的其他手柄也可能受影响。
- Moonlight Enhanced 在手柄发布后开始串流，在远端 Windows 按 Win+R 运行 joy.cpl，打开控制器属性测试轴和键，再进游戏。若本机读回通过而远端无设备，检查客户端手柄转发和主机虚拟手柄设置。
- Mac 本地游戏中确认设备、左右方向、上下方向和按键。三种场景分别测试锁屏、后台、断网约一秒后归零、新码重连和重复设备。记录游戏名和结果。

## 后续复测的恢复步骤

1. 在 PocketPad 终端按 Control+C 结束输出。OJD 是独立服务，若由本次测试启动，在其菜单中退出。若卡住，用下方命令核对当前路径和 PID，再在活动监视器退出对应进程。仅在正常退出无效时强制退出。不要沿用历史 PID。

```sh
ps -ax -o pid,command | rg '/OpenJoystickDriver.app/Contents/MacOS/OpenJoystickDriver'
```

2. 若项目内只读挂载仍存在，先核对 hdiutil info 的路径，再执行以下命令。Finder 打开的卷可在 Finder 弹出。

```sh
hdiutil detach "$PWD/.macos-test/ojd-volume"
```

3. 在系统设置中将输入监控、辅助功能恢复到测试前状态。若应用仅为本轮安装，退出后移到废纸篓。若今后启用了 USB 扩展，先通过应用卸载扩展并用 systemextensionsctl list 检查。
4. 仅当确认无其他 OJD 配置需要保留时，在 Finder 用 Command+Shift+G 逐一定位上面列出的 Application Support、Logs 和 Preferences 三项，将对应项目移至废纸篓。重新执行本页检查命令。若原先已安装或已有配置，保留原数据。
