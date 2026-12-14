# AGENTS.md

## 项目概况

「分层工厂」：浏览器里的分层工厂自动化沙盒。Rust 模拟核心编译为 WASM，经 Web Worker 运行，由 Three.js 渲染。

- README.md、GAME_DESIGN.md、界面文案、错误提示和浏览器测试里的断言都是中文。新增的界面文字也用中文，措辞对齐现有文案。
- GAME_DESIGN.md 是设计规格（里程碑、Mod 协议、模拟规则）。改玩法规则前先读。

## 常用命令

需要 Node 22.12+、Rust 1.90 和 `wasm32-unknown-unknown` 目标。所有 cargo 调用都走 `node scripts/core.js`：项目内有 `.tools/cargo/bin/cargo.exe` 时，它会把 CARGO_HOME、RUSTUP_HOME、RUSTUP_TOOLCHAIN 指向 `.tools`（Windows GNU 1.90.0；`node scripts/core.js desktop` 改用同版本 MSVC，输出到 `target/desktop`），否则用 PATH 上的 `cargo`。存在 `.tools` 工具链时不要直接调用 `cargo`。

- `npm run play`（根目录「开始游戏.cmd」双击即此）：5180 端口已有服务就只用默认浏览器打开，否则缺 `node_modules` 先 `npm ci`，再 `npm run dev` 并在就绪后打开。不打包，给只想玩的人用。
- `npm run dev`：先构建 `public/core.wasm`，再在 http://localhost:5180/ 启动 Vite（`vite.config.js`：只听 127.0.0.1，依赖预构建只扫 `index.html`）。插件 `scripts/adb.js` 每 3 秒给已连上的安卓设备补做 `adb reverse`，手机上也用 localhost:5180 访问。环境变量 `PHONE` 设了设备地址时还会自动 adb connect。没装 adb 就不做。WASM 只在启动时重建，改 Rust 后要重启；改 `public/` 下的 JSON 刷新页面即可。
- `npm run build`：重建 WASM，再 `vite build` 输出到 `dist/`。
- `npm run desktop`：先 `npm run build`，再用 MSVC 工具链编译 `crates/desktop`，生成 `release/分层工厂.exe`（单文件、内嵌 `dist/`）。`node scripts/core.js desktop debug` 只重编外壳，出带开发者工具的 `release/分层工厂-调试.exe`。正式版可设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<端口>` 启动，再用 Playwright `connectOverCDP` 检查。需要 Visual Studio 的 MSVC 生成工具和 Windows SDK。
- `npm run phone -- [设备地址]`：adb connect（可省）并 `adb reverse tcp:5180 tcp:5180`，开发服务没在运行就启动（传入的地址作为 `PHONE`），再在手机默认浏览器打开 `http://localhost:5180/`。手机上是安全上下文，可装成 PWA（`public/manifest.webmanifest`，无 Service Worker，竖屏 standalone；不要改回 fullscreen，Edge 在状态栏划出后会把页面永久压矮）。设备地址是个人环境，不要写进仓库。
- `npm test` 依次运行原生 `cargo test`、构建、`scripts/parity.js` 和 `scripts/check.js`。最后一项是 Playwright 集成测试，需要本机 Chrome（`channel:'chrome'`），会覆盖 `previews/` 下的截图。
- `node scripts/core.js <cargo 参数>` 可执行任意 cargo 命令，例如：
  - `node scripts/core.js test -p sim-core --test live bypass_across_three_layers` 运行单个 Rust 测试。
  - `node scripts/core.js test -p sim-core --test production` 运行一个测试文件。
  - `node scripts/core.js clippy` / `node scripts/core.js fmt`
- `node scripts/parity.js` 和 `node scripts/check.js` 可以单独跑，但分别读取现有的 `public/core.wasm` 和 `dist/`，先执行 `npm run build`。
- `npm run m0` 运行无界面的原生 M0 示例并输出 JSON 报告。`npm run bench:m0`、`npm run bench:m1` 分别测量原生 Tick 和实时 WASM 的编辑与步进。`npm run bench` 比较 100、1000、10000 台设备下的单格更新耗时。
- `npm run art`：把 `art/gtr` 的贴图合成 `public/art/atlas.png` 和 `src/render/atlas.json`，并从 `press_front` 生成 PWA 图标 `public/art/icon-*.png`（都进仓库）。改 `scripts/art.js` 的贴图清单后要重跑。
- `prototype:*` 脚本构建、测试和测量旧的 M-1 三方案原型，即根目录的 `main.js`、`world.js`、`stress.js` 和 `prototype.html`，产物是 `M-1.html` 和 `M-1-benchmark.html`。这是遗留代码，不要把根目录的 `main.js` 和 `src/main.js` 混淆。

## 架构

### Rust 工作区（`crates/`）

- `sim-core/src/lib.rs` 的 `World` 是权威体素网格。线性索引为 `x + w*(y + h*z)`，`0` 表示空格。每格另有一个六位连接掩码（东、南、西、北、上、下），世界只负责存取和撤销，含义由模拟决定。编辑项是 `(格, 编号, 连接)`，编号不变只改连接即原地改接。批量编辑整体验证通过后才提交，保留最近 64 批逆操作供撤销。`version` 只在成功编辑或撤销后推进。
- `sim-core/src/factory/mod.rs` 定义内容格式：`Pack`、`Resource`、`Machine`、`Recipe`、`Scenario`、端口和管道。`Registry::load` 校验数据包并按依赖和 ID 排序，因此加载顺序不能影响结果。
- `factory/simulation.rs` 是 **M0** 固定地图实验。物流按显式 `links` 走，每 4 Tick 结算一次。`run()` 对 `cases` 的每一项返回一份报告。
- `factory/simulation/live.rs` 是 **M1** 实时沙盒（`Live`）。它读取 `nodes` 和 `fixtures`，不读 `links`。拓扑来自六面端口和每格管道的连接掩码：管道不靠相邻自动相连，两段管道要互相朝对方打开，管道朝机器打开且端口资源与管道种类（流体或物品）相符才连通。编辑后只重算受影响的管网分量。也负责 `snapshot`、`status`、`configure`（端口）、`stop` 以及本地存档的保存和载入。
- `runtime-wasm` 是很薄的 cdylib，输入输出缓冲区放在 thread-local。JS 调用 `reserve(len)`，把 JSON 写到返回的指针，再调用 `dispatch` / `experiment` / `live` 之一，按返回长度读取 `output()`。指针在下一次调用后失效。
- `desktop` 是 Windows 桌面外壳（wry + tao，WebView2），不在工作区默认成员里，`cargo test` / `clippy` 不编译它。`build.rs` 把 `dist/` 嵌进 exe（跳过 `*.new`），并从图集的 `press_front` 贴图生成窗口和 exe 图标。页面经自定义协议 `game` 提供，地址固定为 `http://game.localhost/`，所以 `/core.wasm` 这类绝对路径照常可用，存档跨启动保留。F11 由注入脚本经 IPC 交给外壳切全屏。数据目录 `%LOCALAPPDATA%\分层工厂`。

### JS 客户端（`src/`，Vite，无框架）

- `runtime/worker.js` 持有 WASM 实例。每 200 ms 把到期的 Tick（20 Tick/秒 × 倍速，最多补算 1 秒）合成一次 `step` 调用，并发回状态。
- `runtime/client.js` 实现协议 v1。**同一时间只允许一个未完成请求**（忙时 `send` 返回 false），每个请求带序号和 `base` 版本。遇到 `stale` 或版本错位时用 `snapshot` 重新同步。`select` 和 `speed` 不受忙碌限制。
- `lab.js` 读取 `pack.json`、`mods/*.json` 和 `workshop.json`，在一次性 Worker 里跑 M0 实验，返回启动实时视图所需的注册表。
- `render/`：`view.js` 负责镜头、拾取、当前层的半透明网格板和建造虚影，`chunks.js` 按 16×16×1 区块合批，保存每格的连接掩码，`models.js` 是单格几何，`art.js` 加载图集并生成界面用的物品图标，`thumb.js` 渲染物品栏缩略图。所有模型共用一个带图集的材质，模型坐标以 1/16 格为单位，贴图按格内位置投影。
- `pixel.js` 决定界面像素的大小并把页面裁到整数个界面像素，`view.js` 按它设置画布分辨率。`main.js` 管三种模式：建造、破坏、修改。`hotbar.js` 是底部物品栏（格子、悬停说明），`input.js` 把指针事件分成点击、悬停、平移和由当前模式接管的拖拽。`route.js` 是建造模式的拖拽铺管规划器：起点到指针走一次折线，可加折点和换层，路径上每格只朝前后两格打开连接，整条路径作为一批编辑提交。`wheel.js` 是修改模式的连接圆盘，切换管道某一面的连接。`device.js` 是设备检查和六面端口编辑。
- `content/validate.js` 校验自定义机器的 `parts` 模型，单元测试在 `scripts/check.js` 里。

### 数据（`public/`）

`pack.json` 列出启用的数据包。`mods/<id>.json` 是纯数据包：`base` 是默认内容，`demo` 是编写模板。`workshop.json` 是场景，包含网格尺寸、nodes、links、fixtures 和 cases。`art/atlas.png` 是贴图图集，`fonts/` 是像素字体。定义使用 `包名:本地名`（小写英文、数字、`-`、`_`），只能引用本包或直接依赖中的定义。数据包和单格模型的编写规则见 README.md。

## 测试依赖的不变量

- **原生与 WASM 一致**：`scripts/parity.js` 断言 WASM `experiment` 的输出与原生 `m0` 示例完全相等，数据包倒序加载时也一样。模拟必须保持确定性，输出不能依赖浮点误差或哈希顺序。
- `public/` 中的默认数值是回归基准。`crates/sim-core/tests/*`、`parity.js`（如 `press` 批次 = 75）和 `check.js`（如 `铜板 150 件`、`新建 10 格`）的断言都依赖它们。有意调整平衡时，在同一次改动中更新这些断言。
- `scripts/check.js` 通过元素 id、中文按钮名（含物品栏格子的 aria-label，即机器名）和按镜头公式算出的画布坐标操作界面，铺管和拨连接圆盘用鼠标拖拽加键盘、滚轮模拟。改镜头、布局或 `index.html` / `src/` 中的文案，通常要同步修改它。
- 美术约定：机器靠造型区分，不用颜色区分种类；`tint` 只留给机器阶位。管道只有流体和物品两种，模型是格心方块按连接状态伸出管身，不加法兰和接头，两种外形相同、只靠颜色区分（流体钢灰，物品铜黄）。贴图现阶段只取 GregTechRefreshed（MIT），源文件和许可证在 `art/gtr`。画布关闭抗锯齿、低分辨率渲染后最近邻放大；界面按同一倍率放大，一个界面像素等于整数个物理像素（`src/pixel.js`）。样式以界面像素为单位，取 4px 的整数倍，行高取偶数，元素靠边排、不居中，只用 `public/fonts` 里的像素字体，不加 CSS 圆角、模糊和渐变（圆角用台阶状的 `clip-path`）。界面配色是深蓝底加青、琥珀、绿的点缀，不用灰色斜面。
- 本地存档键是 `factory.local.v1`。存档保存稳定内容 ID 和内容指纹，暂无迁移。

## 约定

- **代码风格**：JS 刻意写得紧凑，单空格缩进，非必要不加分号，标识符短，空白少。沿用周围风格，不要重新格式化整个文件。Rust 使用 rustfmt 格式。
- **何时跑构建和测试**：不必每次改动后都跑 `npm run build` 和 `scripts/check.js`。界面和画面的小改动在开着的开发服务（5180 端口）里看效果即可，并说明没跑测试。只在用户要求、提交前，或改动涉及测试依赖的元素 id、文案、镜头、输入流程和模拟规则时才跑。
- **输出量大的机械活**交给 `digest` 子代理：跑 `npm test`、`npm run build` 或 cargo 并报告失败，扫长日志，跨文件搜索，概括大文件。它只返回结论。需要失败细节来修代码时，再自己读相关位置。三家的定义分别在 `.claude/agents/digest.md`、`.codex/agents/digest.toml` 和 `.agents/agents/digest.md`，改其中一份时同步另外两份。
- **子代理模型**：联网调研、文件清点、列目录树这类输出量大、判断少的活，如果 `digest` 的工具或返回篇幅不够而改用通用子代理，调用时显式指定便宜模型（Claude 下传 `model: sonnet` 或 `haiku`），不要让它继承主会话模型。只有需要设计判断或独立复核的委派才用主模型。
