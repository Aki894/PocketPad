# PocketPad 横屏手柄设计笔记

目标场景是手机横握、视线留在 Mac 上，Moonlight Enhanced 负责画面，iPhone 经有线热点发送手柄状态。原型已经通过识别和低延迟实测。当前优先级是让手指少离开常用位置、允许多键并发，并在失去触控时立即释放。

## 从串流手柄借鉴什么

| 参考 | 观察 | PocketPad 的选择 |
| --- | --- | --- |
| [Xbox Cloud Gaming · Touch Adaptation Kit 设计指南](https://learn.microsoft.com/en-us/xbox/gdk/docs/features/common/game-streaming/building-touch-layouts/game-streaming-tak-designers-guide) | 根据拇指舒适区、食指位置和高频组合安排触点。 | 左杆与 ABXY 靠外，右杆落在右下，食指可压顶端扳机。低频系统键居中，避免抢占拇指落区。 |
| [Moonlight iOS 输入管理](https://github.com/moonlight-stream/moonlight-ios/blob/master/Limelight/Input/ControllerSupport.m) 和 [Android 屏控选项](https://github.com/moonlight-stream/moonlight-android/blob/master/app/src/main/res/values/strings.xml) | iOS 根据输入设备调整屏控，Android 可调透明度。 | 手机是专用输入面板，保留全部游戏键，深色实底提高余光辨识。收起配对头部，顶栏只留连接、RTT、全屏和设置。 |
| [Steam Link Touch Controller 社区图解](https://steamcommunity.com/sharedfiles/filedetails/?id=1888830141) 和 [Steam Input 输入模式](https://partner.steamgames.com/doc/features/steam_controller/input_source_modes?language=english) | 可调整控件位置与大小，区分按下、移动、释放时的行为。 | 设置持久化。摇杆和扳机捕获初始指针，滑出仍可调节。ABXY 在组内可换键，不同手指分别计入按键状态。 |
| [PS Remote Play 移动端说明](https://remoteplay.dl.playstation.net/remoteplay/lang/en/ps5_mobile.html) | 双点摇杆触发 L3/R3，设置和退出可折叠。 | 沿用折叠工具区。将 L3/R3 拆成独立按钮，推杆过程中可用另一指触发，避免重复落指引发误按。 |

## GTA 系列的动作组合

用 [GTA VI Explorer 标准布局](https://six.mics.dev/extras/controls) 和 [GTAVIWiki Xbox 键表](https://www.gtaviwiki.net/guides/gta-6-controls-ps5-xbox) 对照常用动作。下表按标准布局设计，其他作品、预设和主机端重映射以游戏内提示为准。PocketPad 始终发送 Xbox 键值，步行和驾驶由游戏切换。

| 场景 | 原型痛点 | 操作设计与验证方法 |
| --- | --- | --- |
| 驾车、刹停、手刹、鸣笛 | L/R 只有开关量，缺少扳机和按杆键。 | 左杆转向，RT 油门，LT 刹车或倒车。默认加大指腹接触面积补压。下滑模式落指满压，向下滑过 4 px 后连续减压，向上回推补压。保持转向时点 A 手刹或 L3 鸣笛。接收页可核对半压值。 |
| 步行、跑动、交互 | 中央 A 离拇指远，切换面键容易丢按。 | 左杆控制步幅，A 位于右侧菱形下端，可滑向 X 或 Y，也可两指同按。滑出面键区释放，滑回可重新触发。 |
| 武器轮盘、举枪、瞄准、射击 | 只有六键，右杆细微偏移直接放大为镜头运动。 | LB 保持轮盘，右杆选择。LT 和 RT 可分别按住，右杆小幅微调，左杆仍能移动。右杆默认精准曲线，推到底保留全速转向。 |
| 手机、菜单和方向互动 | 缺少十字键。 | D-Pad 上打开手机，滑动切换八方向，中心 20% 半径区归零。服务端拒绝同时上下或左右。 |
| 视角、地图与暂停 | 缺少 View/Menu/R3，中央断开紧挨面键。 | View 和 Menu 分置中央两侧，R3 可独立按住查看后方。Guide 长按 600 ms，断开放入设置，打开设置即释放全部输入。 |

## 参数和验收

- 默认浮动模式将落指处设为本次零点。固定模式以圆盘中心为零点。左、右径向死区默认 8% 和 6%，先将剩余行程重映射至 0–1，右杆精准模式再取 1.7 次幂并乘灵敏度。半程输入在去死区后约输出 31%。镜头微调过快先调低灵敏度，想保持快速转身可优先用精准曲线。参数是本轮设计起点。
- 按键缩放 85%–110%。横屏双列设置便于直接切换驾驶和触感。避开系统安全区，竖屏保留全部输入。选择「开关满压」后，按住始终满压，适合只需要点按的游戏。
- 每 125 ms 补发全状态。失焦、旋转和打开设置清零，隐藏或离页清零并断开。传输意外中断由服务端在 800 ms 无有效输入时兜底。原生 WebSocket ping/pong 约每秒一次，独立于输入保活。RTT 只覆盖手机与 Mac 间的往返，串流主机、渲染和解码耗时需另测。
- [Screen Wake Lock](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API) 需要安全上下文。当前局域网 HTTP 下建议实机检查自动锁屏时间。Safari 无网页全屏入口时可添加到主屏幕后手输配对码。不支持振动时保留视觉反馈。
- 实机复核时先在接收页确认零漂、半压和斜向，再进 Moonlight Enhanced 检查低速过弯、跑动转视角、移动瞄准和菜单返回。最后按住油门锁屏，检查 Mac 归零并换码。浏览器回归和 GCController 回读覆盖至 Mac 系统输入层，游戏内手感留给实际串流验证。

## 盲操网格与手型校准

设置中的「布局」可切回经典分区。默认布局把安全区和顶栏以外的矩形分给 16 个控件。每个 SVG 多边形内部都有输入响应。浮动摇杆从落点起算，外环和球限制在本格内，跨界拖动继续控制原杆。ABXY 可并按、滑切，十字键按与中心的夹角分八个扇区。Guide 保留 600 ms 长按门槛。

`voronoi.js` 用 CSS 像素计算 Power Diagram。对种子 i，从画布四角开始，用 Sutherland–Hodgman 逐个裁剪半平面

`2(s_j − s_i) · p ≤ (|s_j|² − w_j²) − (|s_i|² − w_i²)`

SVG polygon 自动连接末点与首点。命中时遍历 16 个种子取最小幂距离，公共边等值时取顺序靠前的种子。摇杆和十字键权重最大，扳机与面键次之。每个权重最多取最近邻间距的 71%，让相邻小键也能保住中心区域。缩放设置改变网格图标大小，边界由锚点和权重决定。

1. 保持平日握姿，打开「盲操手型校准」，视线移到 Mac 接收页。每个目标在手机上凭感觉轻点两次，26 次通常约半分钟，可随时取消。旋转屏幕会取消本轮。
2. 手机取两次位置的均值，限制在边界以内。碰撞时向附近空位修正，活动锚点与其他键至少相隔短边的 13.5% 或 46 px，取较小值。View、Guide、Menu 固定。横竖屏分别按比例记在本机当前站点的 `pad.voronoiSeeds`，恢复默认布局会清除两种方向的记录。
3. 进入时立即归零，此后每 125 ms 继续发送全零八元帧，接收器暂停转发给 OJD。独立的 `cal` 消息只含步骤、总数、目标、名称和轮次信息，按预定义的 26 步校验后经同名 SSE 事件同步，接收页重载也能继续显示。结束或取消发 `{"cal":null}`。坐标留在手机。校准消息不刷新 800 ms 看门狗。

## 指腹面积扳机

在「压感校准」中轻触采样区、松开并点「轻点记录」，再加力按压、松开并点「重压记录」。五秒倒计时供观察半径，记录和重置都可直接操作。LT、RT 共用 `pad.areaMin` 和 `pad.areaMax` 两个阈值，默认 12 和 26 CSS px。两指分别维护自己的接触数据、起点和 EMA 状态。

- 被动 TouchEvent 监听器按 identifier 跟踪半径和 force，初次按坐标关联 PointerEvent 的 pointerId。指针宽高各除以二可提供备用半径，同时记录 pressure。映射使用等效半径 √(rx × ry)，无需 HTTPS 或压力传感器。
- 首样本直接使用，后续按新值 65%、旧值 35% 平滑。下限及以下输出 28%，上限及以上输出 100%，中间线性插值。松手立即归零。
- 无半径或半径 ≤ 1.5 px 时自动使用下滑线性。若浏览器报告固定的大半径，可手动选「下滑线性」。落指满压，下移超过 4 px 后用画布高度的四分之一（最多 96 px）走完全程。「开关满压」始终按满。

## 原生触感与验证范围

默认开启触感反馈。提供 Vibration API 的设备请求 9 ms。苹果移动设备检测 [WebKit 在 Safari 17.4 引入的 switch](https://webkit.org/blog/15054/an-html-switch-control/)，按 [iOS 26.5 的直接触摸实践](https://github.com/lochie/web-haptics/issues/41) 保留原生外观，以透明 switch 覆盖触控区。用户直接轻点切换开关，避免依赖脚本 click。固定视口和 touch-action: none 限制滚动。手柄走独立指针捕获和几何命中，关闭触感时移除覆盖层。

系统决定是否产生触感。拖动、并指和长按可能没有轻点反馈，始终以亮格、进度或 Mac 提示为准。Chromium 自动化检查透明开关的真实点击、多指输入和关闭路径。iPhone 真机验收时应分别检查 Safari 和主屏幕模式下的轻点、连续校准、双扳机与摇杆并用、无滚动和关闭触感后的表现。
