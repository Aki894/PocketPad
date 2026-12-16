# PocketPad Windows 端开发交接指南（Handoff for Windows AGY）

> 本文档面向 **Windows 端 Antigravity**。请先阅读全文再动手改代码；所有设计与改动不得破坏 macOS 端已有功能与现有 5 套自动化测试。

---

## 一、项目当前基线与同步前提

- **仓库地址**：`https://github.com/Aki894/PocketPad.git`（分支 `main`，远端上一个已提交 commit 为 `b6e6c66`）。
- **重要同步前提**：Mac 端刚刚完成了 **PocketPad Apex v1.0（GTA 6 默认预设）**、**4 人派对单边 Joy-Con**、**iOS/Android/鸿蒙 6 轴陀螺仪** 与 **本地自签 HTTPS/WSS** 的全部实现。开始 Windows 开发前，请先确认用户已将 Mac 端工作区改动 `commit & push` 到 `origin/main`，并在 Windows 本地执行 `git pull`。
- **Mac 侧已验证全绿的 5 套测试基线**：
  - `npm test`（`smoke.test.cjs`）：6/6 通过
  - `npm run test:apex`（`apex.test.cjs`）：17/17 通过
  - `npm run test:party`（`party.test.cjs`）：5/5 通过
  - `node --test win-pad.test.cjs`：9/9 通过
  - `npm run test:ui`（`ui.test.cjs`）：10/10 阶段通过

---

## 二、Windows 端现状准确判断

### 1. 目前已可用的部分
- **单人 1P 核心游玩链路已通**：`win-pad.cjs` + `native/win-pad/Program.cs`（ViGEmBus Xbox 360 虚拟手柄）+ `server.cjs`（虚拟网卡过滤与 `autoPick`）+ Web 端 **Apex v1.0（GTA 6 默认键位）**，在安装 `ViGEmBusSetup_x64.msi` 并编译出 `native/win-pad/out/win-pad-helper.exe` 后可直接用于单人串流/本地游玩。

### 2. Windows 端必须补齐的 5 个缺口（按 P0 → P2 排序）

#### [P0-1] `tls-cert.cjs` 在 Windows 无 `openssl` 时 HTTPS 失效（导致三端陀螺仪无法解锁）
- **现状问题**：`tls-cert.cjs` 第 39 行直接通过 `execFileSync('openssl', ...)` 生成局域网 IP SAN 自签证书。绝大多数 Windows 开发/用户机器的 `PATH` 中没有 `openssl`，会直接返回 `null` 降级回纯 HTTP，导致 iOS / 部分移动端浏览器无法授权 `DeviceMotionEvent`。
- **改造要求**：
  1. 在 `tls-cert.cjs` 增加 Windows 兼容路径：优先探测 Git for Windows 自带路径（如 `C:\Program Files\Git\usr\bin\openssl.exe`、`C:\Program Files (x86)\Git\usr\bin\openssl.exe`）；
  2. 若无 `openssl.exe`，使用 PowerShell `New-SelfSignedCertificate`（带 `-TextExtension @("2.5.29.17={text}IPAddress=<ip>")`）导出 PFX 再转为 PEM，或用纯 Node 生成自签 X.509 IP SAN 证书缓存到 `~/.pocketpad/tls-<ip>.key|crt`，确保 `party.test.cjs` 中的 `X509Certificate.checkIP(ip)` 与 `checkPrivateKey()` 校验通过。

#### [P0-2] `electron/main.cjs`、`electron/driver-status.cjs` 与 `win-pad.cjs` 接入 4 人派对 `outputFactory`
- **现状问题**：
  - `electron/main.cjs:145` 调用 `start(...)` 时只传了单个 `output: driverOutput`，没有传 `outputFactory`，导致桌面端切换到 **4 人派对** 时 `2P–4P` 没有独立的虚拟手柄输出；
  - `win-pad.cjs` 的 `launch()` 也只拉起单路 `createOutput()`，不支持 `--players 4` 和 `--https`。
- **改造要求**：
  1. 在 `win-pad.cjs` 与 `electron/driver-status.cjs` 新增并导出 **`createWindowsSlotOutputFactory()`**：按槽位（`1P..4P`）按需调用 `winPad.createOutput()` 拉起独立 ViGEmBus Xbox 360 虚拟手柄，并在玩家断开或退出时正确 `close()` 释放；
  2. 为 `win-pad.cjs` 的 `launch()` 增加 `--players 1..4` 与 `--https` 参数支持（对齐 `mac-pad.cjs`）；
  3. 在 `electron/main.cjs` 中根据 `process.platform` 将 `outputFactory`（macOS 用已写好的 `createMacSlotOutputFactory()`，Windows 用 `createWindowsSlotOutputFactory()`）传给 `server.start()`，并确保 `shutdownAll()` / `recheckAndAttachDriver()` 正确清理所有槽位实例。

#### [P1-1] Windows 真机编译与实测 `win-pad-helper.exe`（1P Apex 与 4P 并发）
- **编译命令**（需要 .NET 8 SDK）：
  ```powershell
  dotnet publish native/win-pad/WinPadHelper.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o native/win-pad/out
  ```
- **实机验证项**（需安装 `ViGEmBusSetup_x64.msi`）：
  1. 用 Windows `joy.cpl` / 游戏内控制器测试验证 1P **Apex（GTA 6 默认键位）**：左摇杆外环 85% 触发 `LS/L3`、右触控板逆死区、`Hold LT` 释放 220ms 内点 `A` 翻滚、驾驶态胶囊 `RB` 开火与下拨 `A` 手刹；
  2. 验证同时拉起 4 个 `win-pad-helper.exe --feed` 进程向 ViGEmBus 插入 4 个 Xbox 360 手柄是否稳定、句柄清理是否干净；若 ViGEmBus 多进程并发存在延迟或句柄冲突，将 `native/win-pad/Program.cs` 扩展为单进程多槽位 `--slots 4` 复用同一个 `ViGEmClient`。

#### [P1-2] Windows 6 轴陀螺仪桥接（若 Windows 端模拟器/Steam 也需要接收陀螺仪）
- **现状问题**：Xbox 360 协议本身没有陀螺仪通道，`win-pad-helper.exe` 目前只消费 8 元常规输入，丢弃 14 元帧的后 6 轴 `[gx, gy, gz, ax, ay, az]`。
- **改造建议**：若用户需要在 Windows 上用模拟器（如 Ryujinx / Yuzu / Cemu）或 Steam 接收 1P–4P 陀螺仪，可在 Node 侧新增纯 JS **Cemuhook DSU UDP Server（`127.0.0.1:26760`）**，零 C# 驱动依赖，直接把 `server.cjs` 收到的 14 元帧 6 轴数据按槽位广播给 Windows 模拟器。

#### [P2] Windows 防火墙、CI 与安装包打包验收
- **防火墙实测**：确认 Windows Defender 防火墙入站规则允许 Node / Electron 监听局域网 TCP `8765`（HTTP）与 `8767`（HTTPS，或 `win-pad.cjs` 的 `8865`/`8867`），实测 iOS / Android / 鸿蒙真机局域网扫码连通；
- **CI 补齐**：在 `.github/workflows/build.yml` 的 `build-macos` / `build-windows` 中补上 `npm run test:apex` 与 `npm run test:party`；
- **打包验证**：执行 `npm run dist:win` 生成 `dist/PocketPad-Setup-x64.exe` 与 `dist/PocketPad-Portable-x64.exe`，实机启动验证不再出现“网络未就绪”且可正常拉起虚拟手柄。

---

## 三、关键文件索引与架构红线

### 核心文件清单
- `apex-engine.js`：Apex v1.0 无 DOM 状态机引擎（默认 `preset: 'gta6'`，含 `PRESETS`、`ZONES`、P0-01/02/03 仲裁、逆死区）。
- `server.cjs`：HTTP + HTTPS(`port+2`) + WebSocket(`/input`) + 1P..4P 多槽位 + 120ms 软归零 + `POST /party` + `POST /disconnect?slot=N` + SSE `slots`。
- `tls-cert.cjs`：局域网 IP SAN 自签证书生成与缓存（`~/.pocketpad/tls-<ip>.*`）。
- `win-pad.cjs` & `native/win-pad/Program.cs`：Windows ViGEmBus Xbox 360 虚拟手柄桥接。
- `mac-pad.cjs`：macOS OpenJoystickDriver 1P–4P DualSense（含 6 轴 `motion`）参考实现。
- `electron/main.cjs` & `electron/driver-status.cjs`：桌面端 Electron 入口与驱动生命周期管理。
- `phone.html` / `phone.js` / `receiver.html` / `receiver.js` / `style.css`：移动端（Apex / 单边 Joy-Con + 三端陀螺仪 / Voronoi / Classic）与桌面端 4 人监控台。

### 输入帧协议（`server.cjs` `valid()`）
- **8 元常规帧**：`[lx, ly, rx, ry, lt, rt, buttonsBitmask, dpadBitmask]`
  - `buttonsBitmask` bits: `0:LB, 1:X, 2:Y, 3:B, 4:A, 5:RB, 6:L3, 7:R3, 8:View, 9:Menu, 10:Guide`
  - `dpadBitmask`: `1:Up, 2:Down, 4:Left, 8:Right`
- **14 元 6 轴帧**（`joycon` 开启陀螺仪时）：`[...8, gx, gy, gz, ax, ay, az]`（`gx,gy,gz ∈ [-35,35]` rad/s；`ax,ay,az ∈ [-80,80]` m/s²，已归一化对齐 CoreMotion `z ≈ -9.81`）。

### 开发红线
1. 保持项目极简、零冗余重依赖的风格，绝不破坏 `server.cjs` 现有 8 元/14 元校验、`120ms` 软归零与 `800ms` 看门狗；
2. 每次修改后必须确保全部 5 套测试 0 失败：`npm test`、`npm run test:apex`、`npm run test:party`、`node --test win-pad.test.cjs`、`npm run test:ui`。
