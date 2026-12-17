# 测试

> 目的：说明有哪些测试、提交前跑哪些、哪些断言依赖默认数值。
> 适用读者：开发者。
> 前置条件：开发环境已就绪；跑浏览器测试需要本机 Chrome。
> 最后更新：2026-12-17

## 测试一览

| 测试 | 命令 | 读什么 | 覆盖 |
| --- | --- | --- | --- |
| 文档 | `npm run docs -- --check` | `docs/` | 索引是否最新、相对链接和锚点是否有效 |
| 原生 Rust | `node scripts/core.js test` | 源码 | `sim-core` 的边界条件、M1 拓扑与结算、配方改动、工厂库存与造价（`economy.rs`）、地面、岩体和世界高度（`ground.rs`）、从空库存到第一台低压设备的整条路线和库存对账（`route.rs`） |
| 原生与 WASM 一致 | `node scripts/parity.js` | 现有的 `public/core.wasm` | WASM `experiment` 输出与原生 `m0` 完全相等，数据包倒序加载也一样 |
| 旧游戏界面 | `node scripts/check.js` | 现有的 `dist/` | Playwright 驱动本机 Chrome：校验、手持栏和库存、模式、编辑、冲突、旋转、换层、拖拽铺管、管道连接、装舱室、触控、撤销；会覆盖 `previews/` 下的截图 |
| 开放世界存储 | `node scripts/store.js` | 源码 | 哈希和世界摘要与 Rust 一致，内存后端的故障注入和逐点中断，同一套一致性测试在本机 Chrome 的 IndexedDB 上再跑一遍。`node`、`browser` 参数只跑一半，见[存储测试与探针](open-storage.md) |
| 开放世界存取 | `node scripts/open.js` | 源码，自己构建 WASM | 真实 WASM 加存档：逐个提交点中断后重开并接着玩、恢复点、导出导入、接管、保存节奏、静止时不写盘，再用本机 Chrome 的两个真实 Worker 跑一遍。`node`、`browser` 参数只跑一半，见[开放世界的存储](open-storage.md) |
| 开放世界长局和故障 | `node scripts/open-story.js`、`node scripts/open-real.js` | 源码，自己构建 WASM | 从空手到青铜板的固定路线，WASM 和原生逐段摘要相同，七处中断后重开；本机 Chrome 里正式的两个 Worker 在写页、发布、压实、回收途中被结束，两个标签页接管，升级受阻，配额不足，取消导出。见[提交与恢复实现](../architecture/open-world-store.md) |
| 开放世界视口 | `node scripts/open-view.js` | 源码，自己构建 WASM | 生成器的固定向量在 WASM 里和原生相同，核心编的块和摘要与客户端的假数据源布局一致，丢包、乱序、跳转之后客户端的块等于整块重取，走过一万块内存不涨。后面写 `gen fake play save walk cost` 只跑那几项 |
| 开放世界画面 | `node scripts/view.js` | `dist/` | 本机 Chrome 里用假数据源：远近、负坐标和坐标尽头画面相同，换原点不跳，拾取命中绝对坐标，走过一万块后显存和块数回到上限以内，乱序和丢包不画旧内容。后面写名字只跑那几项，`BLOCKS=1500` 缩短往返那项 |
| 开放世界试玩 | `node scripts/open-play.js` | `dist/` | 本机 Chrome 里用真实的界面操作，4 项同时跑（`PLAY_LANES` 改），每项一个独立的浏览器上下文。玩法在 `open-play-game.js`：从空手到锅炉出汽，负坐标和十万格外建造，没载入的地方，后期机器、舱室和端口，交付任务和撤单，沙盒，竖屏、横屏和触屏手势。存档在 `open-play-saves.js`：恢复点，导入导出，各种损坏，两个窗口，藏到后台，离开、存不上、核心出错，导出提醒，本机设置坏了，旧游戏没保存的进度。共用的手和冒充存储出事的开关在 `open-play-kit.js`。后面写名字只跑那几项，截图在 `target/open-play/`。入口和共用操作见下文 |

`npm test` 依次跑全部：文档检查、原生测试、`npm run build`、`parity.js`、`store.js`、`open.js`、`open-story.js`、`open-real.js`、`open-view.js`、`view.js`、`open-play.js`、`check.js`。

单独跑某个 Rust 测试：

```powershell
node scripts/core.js test -p sim-core --test live bypass_across_three_layers
node scripts/core.js test -p sim-core --test production
```

`npm run build` 要先配置 `FACTORY_SOUNDS`，只跑测试设成 `none` 就行，见[生产构建](../getting-started/build-and-run.md#生产构建)。`parity.js` 和 `check.js` 不会自己构建：前者读现有的 `public/core.wasm`，后者读现有的 `dist/`。

## 提交前跑什么

只跑和改动相关的测试，只构建这些测试需要的产物。全量 `npm test` 和 `npm run desktop` 留到发布版本前。

| 改了什么 | 提交前跑 |
| --- | --- |
| 文档 | `npm run docs -- --check` |
| 模拟规则、内容格式（Rust） | 相关的 `node scripts/core.js test -p sim-core --test …`；可能影响 M0 输出时，再 `node scripts/core.js` 重建 WASM 并跑 `parity.js` |
| `check.js` 覆盖的 JS：元素 id、文案、镜头、输入流程、铺管 | `npm run build` + `node scripts/check.js` |
| `public/` 的默认数值 | 依赖它的 Rust 测试、`parity.js` 和 `check.js`，见下文 |
| 开放世界的存储后端、哈希（`src/runtime/store/`、`open/hash.rs`） | `node scripts/store.js`，动了提交、压实或恢复再加 `node scripts/open.js`，动了哈希再加 `node scripts/core.js test -p sim-core --lib open::hash`。探针 `scripts/probe.js` 只在改了提交写法或换设备时跑 |
| 开放世界内容升级 | `node scripts/core.js test -p sim-core --test open_upgrade`，再跑全部 `open_*`。用 `node scripts/open.js upgrade` 对照原生升级结果的每个字节、检查文件、恢复点、名签和发布前后中断重试。构建后用 `node scripts/open-play.js 难办的存档 升级并继续` 检查卡片、继续按钮和文件导入。发布步骤见[内容包](../guides/content-pack.md#发布开放世界内容) |
| 开放世界的地形生成（`crates/sim-core/src/open/gen/`） | `node scripts/core.js test -p sim-core --test open_gen` 和 `--lib open::gen`，再按[地形生成](../architecture/open-world-terrain.md#测量和看图)画一张俯视图看地貌。改了算法要升生成器版本 |
| `src/render/` 的区块、坐标、镜头、取块 | `npm run build`、`BLOCKS=1500 node scripts/view.js` 和 `check.js`。改之前先把旧的 `dist/` 另存一份，改完用 `node scripts/view.js old <旧构建目录> dist` 确认旧游戏逐像素不变 |
| 开放世界的入口、存档界面、两种世界共用的界面（`src/open/`、`open-worker.js`、`main.js`） | `npm run build`、`node scripts/open-play.js`；动了共用的部分再加 `check.js` |
| 开放世界里可能变慢的改动：结算、拓扑、载入、保存节奏、视口 | 上面对应的测试，再构建后跑 `node scripts/open-bench.js`，和[测到的数字](open-bench.md#数字)比。它只报数，不算测试，`npm test` 不跑 |
| 纯画面：颜色、着色器、样式 | 在开着的开发服务（5180 端口）里看效果，不跑测试，提交说明里写明没跑 |
| 发布版本 | 换过依赖或素材就先 `npm run licenses`，再跑全量 `npm test`，再 `npm run desktop` |

JS 改动的 `npm run build` 只花一两秒，WASM 没变时 cargo 不重编；慢的是 `check.js` 本身。`check.js` 改写的 `previews/` 截图随提交一起进仓库。

## 依赖默认数值的断言

`public/` 中的默认数值是回归基准。这些断言依赖它们：

- `crates/sim-core/tests/*`
- `scripts/parity.js`，如 `press` 批次 = 75
- `scripts/check.js`，如 `铜板 150 件`、`新建 10 格`

有意调整平衡时，在同一次改动里更新这些断言。

## 两种首页和共用操作

`node scripts/open-play.js 旧首页 列表首页` 在测试页的 HTML 响应里分别设置 `legacy` 和 `worlds`，同一份构建跑两套网址。正式配置仍是 `legacy`。完整验收跑 `node scripts/open-play.js` 和 `node scripts/check.js`。旧画面对照用 `node scripts/view.js old <旧构建目录> dist`，开局地图显式指定 `?world=start`。

- `open-play-entry.js` 测入口优先级、旧档隔离和往返、继续记录、启动故障和手机布局。「升级并继续」还在 360×640 竖屏检查长清单、取消、确认、返回列表和再次打开已有副本。
- `open-play-edit.js` 测沙盒手持栏、换层、铺管和冲突、圆盘、端口、舱室及撤销。
- `open-play-bag.js` 测创造库存、重开排法、工作台任务和采集动画。

新世界按实际拾取找像素，用绝对坐标检查结果，等可见状态变化。固定车间的数值、手动存读档和版本号仍由旧游戏测试负责。

## check.js 怎么操作界面

它先打开 `?world=workshop` 的沙盒车间，不扣料、全解锁，断言这个场景的默认数值。再用 `?creative` 测库存和采集。手动试后期内容用 `?creative`，物品随意拿，见[创造模式](../guides/play-m1.md#创造模式)。

浏览器上下文设了 `reducedMotion:'reduce'`，动画开关因此默认关，流体和闪灯停在第 0 跳，`previews/` 的截图每次一样。

它通过元素 id、中文按钮名（含格子的 aria-label）和按镜头公式算出的画布坐标操作界面；铺管和拨连接圆盘用鼠标拖拽加键盘、滚轮模拟。改镜头、布局或 `index.html` / `src/` 中的文案，通常要同步修改它。跨层铺管的回归路线见 [M1 实时车间](../guides/play-m1.md#一次跨层铺管)。

## 复现画面问题：镜头参数

画面问题（闪烁、转镜头时颜色跳变）往往只在某个角度出现。网址加 `?debug`（如 `http://localhost:5180/?debug`）后，左上角显示当前镜头的转角、俯角、缩放、镜头中心的格坐标，以及画布尺寸和设备像素比；点一下复制成一行。

把复制的 `pose=…` 接到网址上（`?debug&pose=转角,俯角,缩放,x,y`）打开，镜头就还原到那一帧。画面还取决于画布尺寸，复现时窗口大小要对上读数里的「画布」。

读数下面是每帧各遍的开销，一遍一行：

- **编号缓冲**：机器和管道的编号和深度，描边、拾取、提亮、叠红和接触压暗都读它。
- **阴影图**：只在需要时重画，没重画的帧写「未重画」，最后一行是打开页面以来的重画次数。指针扫过和原地转镜头时次数不该涨，平移时会涨。
- **主画面**：带光照和投影的正式画面。
- **叠加层**：接触压暗、叠红、提亮和描边，四个全屏四边形。
- **网格和虚影**：网格板、建造虚影、待拆红框和舱位绿光，没选物品时是 0。
- **整帧**：五遍合计。绘制次数等于信息栏里的「N 次绘制」（带 `?debug` 时才显示）。

各列是绘制次数、三角形数、最近一次的毫秒数和最近 60 次里最长的毫秒数（阴影图按最近 60 次重画算）。画面按需重画，静止时数字不动。计时有两种，标在读数里：

- **GPU 查询**：浏览器支持 `EXT_disjoint_timer_query_webgl2` 时用，量的是 GPU 上每遍的耗时，不打乱画面。结果晚几帧才到，所以数字在操作停下后还会跳一两下；GPU 报告计时被打断（换频、切后台）时那几帧作废。整帧是五遍之和，另有一行 CPU 是 `paint()` 本身在 CPU 上的时间。
- **finish 估算**：没有这个扩展时用（手机上常见）。每遍前后各调一次 `gl.finish()` 等 GPU 干完，量墙钟时间。它让 CPU 和 GPU 不能并行，数字偏大，开着读数时画面也会变慢。整帧还包括读指针下那一格的时间。SwiftShader 上 `gl.finish()` 不真的等，分遍的数字不可信。

读数最后两行是阴影图和整个画面的重画次数：画面是打开页面以来的总次数，加上最近 1 秒里的次数（按重画时刻算，画面不动时这个数停在最后一次的值，看总次数涨不涨）。用来检查重画策略：

- 视野里没有流体和闪灯、也不操作时，两个总数都不动（「静止不重画」）。
- 视野里有流体或闪灯、动画开着时，画面每秒约 10 次，阴影图不涨。
- 关掉动画（右侧视图栏的「动画」，或测试场景面板上的「动画」）后，画面不再定时重画。

不带 `?debug` 时不建查询、不调 `gl.finish()`，也没有这块读数。

截图对比和调画面时，缩放最高用 1（每格 32 个画布像素，也是游戏里的缩放上限）。要看细处就裁图，不拉近镜头：拉近后的画面玩家看不到，照着它调没有意义。

## 材质测试场景

调材质用。网址加 `?lab`（如 `http://localhost:5180/?lab`）打开：地面上摆一片试样，每种材质一列（自西向东，按 `src/render/models.js` 材质表 `M` 的顺序），每种形状一行（自北向南：平板、立板、方块、卧筒、立筒、料斗、飞轮、细杆、螺栓、罩子），最东边是一台完整的粉碎机作对照。「罩子」是本列材质的空心大盒罩着一块警示黄的小块：玻璃列看得见里面，也看得出玻璃不投影。试样和机器走同一套渲染：同一个材质，投影、编号缓冲、描边、分界线和接触压暗都照常，镜头操作也一样。默认镜头缩到 0.3，整片在面板左边。模拟不跑，不读写本机存档；物品栏、存读档、运行控制、产线实验和视图栏的「动画」按钮都收起来，层级栏的转向和复位还能用。代码在 `src/swatch.js`，只在带 `?lab` 时加载。

右上角的面板：

- **开关**：投影、接触压暗、描边和分界线、纹理（拉丝、颗粒和磨损）、环境反射、太阳高光、分档（关掉后是分档前的连续亮度）、动画（流体和闪灯，关掉后停在第 0 跳；只管测试场景，和游戏里的「动画」按钮及本机设置无关）。每个单独关，用来判断问题出在哪一层。
- **强度**：板面弯曲、拉丝、颗粒、反射强度、高光强度，0 到 2 倍，步长 0.1；分档数在各类别自己的档数上加减，−3 到 +3。只是乘在各类别常数上的全局倍数，类别自己的常数不在这里改。
- **复位**回到默认；**复制参数**把和默认不同的项复制成一行，如 `lab=shadow:0,bend:0.5,steps:-2`，面板里也显示这一行。参数同时写在网址上，刷新或把网址发给别人都还原到同一组。

可以和 `?debug`、`pose=` 一起用，如 `?lab=env:0&debug&pose=0.32,0.91089,1,29,27`。截图时缩放同样最高用 1：纹理在每格 32 个画布像素时才看得清，看整片要缩小，看纹理就裁一块近景。手机竖屏时面板默认收起，只剩标题一行，点「展开」。

## 给助手的约定

跑 `npm test`、构建或 cargo 这类输出量大的活交给 `digest` 子代理，它只返回结论。需要失败细节来修代码时，再自己读相关位置。

## 相关文档

- [性能测量](benchmarks.md)
- [模拟核心](../architecture/sim-core.md)
