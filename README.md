# PocketPad v1.0

在同一可信局域网里，用手机浏览器作为双摇杆、双扳机、八向十字键和 11 个按键的无线手柄，支持电脑端桌面应用（Electron）实时显示输入并映射为系统虚拟手柄。

## 桌面应用使用方式（v1.0）

1. 在电脑端启动 **PocketPad** 桌面应用（macOS 为 `PocketPad.app`，Windows 为 `PocketPad-Setup-x64.exe` 或绿色版 `PocketPad-Portable-x64.exe`）。
2. 电脑和手机连接同一个可信 Wi-Fi，应用会自动启动内置局域网服务并显示接收界面与配对二维码。
3. 用 iPhone 或 Android 相机扫码（或在手机浏览器输入页面显示的局域网地址及 8 位配对码）即可连接，无需在手机安装任何 App。
4. 推荐横屏使用，默认支持 Voronoi 盲操与指腹压感，可在手机端设置中完成 26 次轻点校准或切换经典分区；手势与布局设计见 [横屏设计笔记](GAMEPAD_UX_RESEARCH.md)。
5. 桌面端内置驱动状态卡片，会自动检测本机虚拟手柄驱动：
   - **驱动就绪**：自动挂载虚拟手柄，将手机输入实时映射为系统手柄（退出应用时自动归零并卸载）。
   - **驱动未就绪**：自动降级为仅显示输入的监控模式（Monitor-only），并在界面提供安装指引与一键重新检测（Recheck）。
6. 如需更换手机，点击界面上的「断开并换码」即可。

## 虚拟手柄驱动准备

### macOS（arm64）

- 使用签名的 **OpenJoystickDriver.app**（0.8.0）输出完整 Xbox 布局。
- 首次使用需安装 `OpenJoystickDriver.app` 并在「系统设置 → 隐私与安全性 → 输入监控（Input Monitoring）」中授予权限。
- 详细安装、复测、NX2Apple / Moonlight Enhanced 验收与清理步骤见 [MACOS_TEST_RECOVERY.md](MACOS_TEST_RECOVERY.md)。

### Windows（x64）

- 需要安装 **ViGEmBus** 虚拟总线驱动：从 [ViGEmBus Releases](https://github.com/nefarius/ViGEmBus/releases) 下载并安装 `ViGEmBusSetup_x64.msi`。
- 正式打包的 Windows 安装包与便携版已内置 `win-pad-helper.exe`（基于 .NET 8 与 `Nefarius.ViGEm.Client`），安装 ViGEmBus 后在桌面端点击重新检测或重启应用即可生效。
- 如在 Windows 从源码运行或本地打包，需先安装 .NET 8 SDK 并编译原生辅助程序：

```powershell
dotnet publish native/win-pad/WinPadHelper.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o native/win-pad/out
```

## 开发与测试命令

环境要求：**Node.js >= 22**。先安装依赖：

```sh
npm ci
```

常用运行与打包命令：

- `npm run start:electron`：以开发模式启动 Electron 桌面应用。
- `npm start`：以纯 CLI 输入监控模式启动（默认监听 `8765` / `8766`，不挂载虚拟手柄；也可用 `启动手柄.command` 或 `start.cmd`）。
- `npm run start:mac`：以 CLI macOS 虚拟手柄模式启动（监听 `8865` / `8866`）。
- `CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac`：本地打包 macOS arm64 安装包（生成 `dist/PocketPad-macOS-arm64.dmg` 与 `dist/PocketPad-macOS-arm64.zip`）。
- `npm run dist:win`：本地打包 Windows x64 安装包（需先编译 `native/win-pad/out/win-pad-helper.exe`，生成 `dist/PocketPad-Setup-x64.exe` 与 `dist/PocketPad-Portable-x64.exe`）。

回归测试命令（运行前请先停止占用对应测试端口的 PocketPad 实例）：

- `npm test`：运行 `smoke.test.cjs`（接口、来源校验、配对过期、重放与并发、超时归零、主动断开，使用端口 `18765` / `18766`）。
- `node --test win-pad.test.cjs`：运行 `win-pad.test.cjs`（Xbox 360 帧转换、Y 轴反转、11 个按键与 8 向十字键、helper 生命周期及缺失驱动状态）。
- `npm run test:ui`：运行 `ui.test.cjs`（使用本机 Chrome 进行 Playwright 无头 UI 测试，使用端口 `19765` / `19766`）。
- `node mac-test.cjs`：macOS GameController 回读验证（使用端口 `18865` / `18866`）。

## GitHub Actions 自动构建与发布

仓库包含 [`.github/workflows/build.yml`](.github/workflows/build.yml)，支持双平台自动化构建与发布：

- **触发方式**：支持手动触发（`workflow_dispatch`）、推送到 `main` 分支，以及推送 `v*` 版本标签（如 `v1.0.0`）。
- **`build-macos`（`macos-14`）**：使用 Node.js 22 执行 `npm ci`、`npm test`、`node --test win-pad.test.cjs` 与 `CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac`，生成 `SHA256SUMS-macos.txt` 并上传 `PocketPad-macOS-arm64.dmg`、`PocketPad-macOS-arm64.zip` 及校验文件。
- **`build-windows`（`windows-latest`）**：安装 .NET 8 并编译 `native/win-pad/out/win-pad-helper.exe`，使用 Node.js 22 执行 `npm ci`、`node --test win-pad.test.cjs` 与 `npm run dist:win`，生成 `SHA256SUMS-windows.txt` 并上传 `PocketPad-Setup-x64.exe`、`PocketPad-Portable-x64.exe` 及校验文件。
- **`release`（仅 `v*` 标签触发）**：汇总两个平台的构建产物与 `SHA256SUMS-*.txt`，自动创建并发布 GitHub Release。

## 网络与配对安全机制

- macOS 优先选择 `en0` 上唯一的 RFC 1918 IPv4 地址，缺失或不唯一时尝试 `en*` 网卡；其他平台按常见 Wi-Fi 或以太网接口名选择。也可手动指定：`npm start -- --ip 192.168.0.5 --port 8765`（仅接受本机已有私网地址）。
- 手机 HTTP/WebSocket 共用所选地址与端口，限制同子网访客并校验 `Host` 与 `Origin`。电脑接收页仅绑定 `127.0.0.1`（端口为手机端口 + 1），手机端无法访问配对码、电脑事件流或服务器文件。
- 8 位随机配对码拥有 40 位熵，每 120 秒轮换，一次仅接受一台手机。10 秒内最多接受 12 次握手，配对后销毁旧码，断开或重启后需重新配对。
- 输入帧格式为 `[左X, 左Y, 右X, 右Y, LT, RT, 按键位图, 十字键位图]`：摇杆范围 `-1..1`（手机/服务端正方向向右、向下；Windows Xbox 360 映射时已自动反转 Y 轴），扳机范围 `0..1`；按键位 `0..10` 依次为 `LB, X, Y, B, A, RB, L3, R3, View, Menu, Guide`；十字键位 `0..3` 为 `上, 下, 左, 右`。手机每 125ms 补发状态，接收器 800ms 未收到有效输入即归零并断开。
- 若手机无法打开页面，请确认处于同一 Wi-Fi、无访客网络隔离或 VPN 干扰，并检查系统防火墙入站规则；若端口冲突，可通过 `--port` 指定另一对连续端口。
