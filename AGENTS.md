# AGENTS.md

## 项目概况

Gregtory，中文名「格雷工厂」：浏览器里的工厂自动化沙盒，格雷科技式的工业进程加俯视视角的工厂建造。介绍游戏时不拿分层当卖点。Rust 模拟核心编译为 WASM，经 Web Worker 运行，由 Three.js 渲染。PC 和手机共用这一套 Web 客户端，Windows 桌面版只是把 `dist/` 嵌进 WebView2 外壳。

- 文档在 `docs/`，用中文写，入口 `docs/README.md`，全量索引 `docs/INDEX.md`。界面文案、错误提示和浏览器测试的断言也是中文，新增界面文字措辞对齐现有文案。
- `docs/design/game-design.md` 是设计规格（里程碑、Mod 协议、模拟规则），描述目标状态，不全是现状。改玩法规则前先读对应章节。
- 根目录的 `main.js`、`world.js`、`stress.js`、`prototype.html` 是遗留的 M-1 原型（`prototype:*` 脚本），不要和 `src/main.js` 混淆。

## 常用命令

需要 Node 22.12+、Rust 1.90 和 `wasm32-unknown-unknown` 目标。

- **cargo 一律走 `node scripts/core.js <cargo 参数>`**。项目内有 `.tools` 工具链时它切到 `.tools`（Windows GNU 1.90.0），此时不要直接调用 `cargo`。不带参数时构建 `public/core.wasm`。
- `npm run dev`：构建 WASM 后在 http://localhost:5180/ 启动 Vite。WASM 只在启动时重建，改 Rust 后要重启；改 `public/` 下的 JSON 刷新即可。`npm run play`（「开始游戏.cmd」）在服务已开时只打开浏览器。
- `npm run build`：重建 WASM，再 `vite build` 到 `dist/`。世界音效不在仓库里，要先用环境变量 `FACTORY_SOUNDS`（可写在 `.env.local`）指明文件夹，没有就设 `none`；文件用 `npm run cut` 从素材包剪，配方在 `scripts/cut.js`，见 `docs/operations/audio.md`。不要把这些 mp3 提交进来。
- `npm test`：文档检查、`cargo test`、构建、`scripts/parity.js`、`scripts/store.js` 和 `scripts/open.js`（开放世界的存储与恢复，需要本机 Chrome）、`scripts/open-view.js`（视口协议）、`scripts/view.js`（无边界画面，读 `dist/`，约 5 分钟）、`scripts/open-play.js`（开放世界从建世界到生产、存档界面和手机布局，读 `dist/`）、`scripts/check.js`（Playwright，需要本机 Chrome，会覆盖 `previews/` 截图）。`parity.js` 读现有的 `public/core.wasm`，`check.js`、`view.js`、`open-play.js` 读现有的 `dist/`，单独跑前先构建。
- 单个 Rust 测试：`node scripts/core.js test -p sim-core --test live bypass_across_three_layers`。
- `npm run licenses` 重新生成 `public/licenses.txt`（第三方许可证汇总，随成品分发），换依赖或素材后跑。自己写的部分是 MIT。
- `npm run docs` 重新生成 `docs/INDEX.md`；`npm run docs -- --check` 检查索引、相对链接和锚点。
- 手机（`npm run phone`）、桌面版（`npm run desktop`）、性能测量（`bench*`）、图集（`npm run art`）见 `docs/operations/`。设备地址是个人环境，不要写进仓库。

## 架构

| 层 | 位置 | 要点 |
| --- | --- | --- |
| 模拟核心 | `crates/sim-core` | `World` 是权威网格，索引 `x + w*(y + h*z)`，每格一个六位连接掩码；批量编辑整体验证后提交，保留 64 批撤销。M0 在 `factory/simulation.rs`（只走 `links`），M1 在 `factory/simulation/live.rs`（读 `nodes` 和 `fixtures`，拓扑来自端口和连接掩码） |
| 运行时 | `crates/runtime-wasm`、`src/runtime/` | 线程局部缓冲：`reserve` → `dispatch`/`experiment`/`live` → `output()`。协议 v1 同一时间只允许一个未完成请求，版本错位用 `snapshot` 重同步 |
| 客户端 | `src/` | `main.js` 三种模式，`input.js` 分流指针事件，`route.js` 铺管规划，`wheel.js` 连接圆盘，`render/` 区块合批和编号缓冲（描边、拾取、提亮、叠红） |
| 数据 | `public/` | `pack.json`、`mods/<id>.json`、`workshop.json`、图集、像素字体 |
| 桌面外壳 | `crates/desktop` | 不在工作区默认成员里；必须用 MSVC 工具链 |

### 改这些之前先读

| 要改的地方 | 先读 |
| --- | --- |
| 模拟规则、管网、端口 | `docs/architecture/sim-core.md`、设计草案第 3、5 节、`docs/decisions/0003-explicit-pipe-links.md` |
| Worker、协议、WASM 接口 | `docs/architecture/runtime.md` |
| 画面、镜头、输入、模式 | `docs/architecture/client.md`、`docs/reference/art-style.md`、`docs/decisions/0002-orthographic-pixel-view.md` |
| 开放世界（内核、存档、视口、地形） | `docs/architecture/open-world.md` 和它旁边的 `open-world-*.md`，目标见 `docs/design/infinite-world.md` |
| 数据包格式、模型 | `docs/guides/content-pack.md`、`docs/guides/machine-model.md` |
| 存档 | `docs/reference/local-save.md` |
| 手机、PWA 清单 | `docs/operations/phone.md`、`docs/decisions/0004-pwa-standalone.md` |
| 桌面外壳、构建脚本 | `docs/architecture/desktop-shell.md`、`docs/operations/desktop.md` |

## 测试依赖的不变量

- **原生与 WASM 一致**：`parity.js` 断言 WASM `experiment` 的输出与原生 `m0` 完全相等，数据包倒序加载也一样。模拟必须确定，不能依赖浮点误差或哈希顺序。
- **默认数值是回归基准**：`crates/sim-core/tests/*`、`parity.js`（如 `press` 批次 = 75）和 `check.js`（如 `铜板 150 件`、`新建 10 格`）依赖 `public/` 的默认数值。有意调整平衡时，同一次改动里更新这些断言。
- **`check.js` 绑着界面**：它靠元素 id、中文按钮名（含格子的 aria-label）和镜头公式算出的画布坐标操作界面。改镜头、布局或 `index.html` / `src/` 的文案，通常要同步改它。
- **美术约定**（详见 `docs/reference/art-style.md`）：机器靠造型区分，`tint` 只给阶位；管道只有流体（钢灰）和物品（铜黄）两种，外形相同；机器和管道的表面是程序化材质（`models.js` 的材质表），不画贴图；物品图标是同一套材质的小模型（`items.js`），GTR 贴图只当原型参考和建模前的占位；画布和界面共用整数倍像素网格，样式取 4px 整数倍，不用 CSS 圆角、模糊和渐变。
- 本地存档键是 `factory.local.v1`，存稳定内容 ID 和内容指纹，暂无迁移。

## 约定

- **代码风格**：JS 刻意写得紧凑，单空格缩进，非必要不加分号，标识符短，空白少。沿用周围风格，不要重新格式化整个文件。Rust 用 rustfmt。
- **提交前只跑相关测试**，只构建这些测试需要的产物；全量 `npm test` 和 `npm run desktop` 留到发布版本。对照表见 `docs/operations/testing.md` 的「提交前跑什么」，要点：
  - Rust 规则改动：相关的 `sim-core` 测试，可能影响 M0 输出时加 `parity.js`。
  - `check.js` 覆盖的 JS（元素 id、文案、镜头、输入流程、铺管）：`npm run build` + `check.js`，截图随提交。
  - 纯画面改动：在开着的开发服务（5180 端口）里看效果，说明没跑测试。
  - 文档：`npm run docs -- --check`。
- **文档随代码改**：改了行为，同一次提交里改对应文档。新增或移动文档后跑 `npm run docs`。讲怎么做的放 guides / operations，讲为什么的放 architecture / decisions，不要两处各写一遍。新的已生效决策写成 `docs/decisions/` 下的新 ADR。
- **提交信息**：一句英文祈使句作标题，正文说明改了什么、为什么。
- **输出量大的机械活**交给 `digest` 子代理：跑 `npm test`、构建或 cargo 并报告失败，扫长日志，跨文件搜索，概括大文件。需要失败细节来修代码时再自己读相关位置。定义在 `.claude/agents/digest.md`、`.codex/agents/digest.toml` 和 `.agents/agents/digest.md`，改一份时同步另外两份。
- **子代理模型**：联网调研、文件清点这类输出量大、判断少的活，如果改用通用子代理，显式指定便宜模型（Claude 下传 `model: sonnet` 或 `haiku`）。只有需要设计判断或独立复核的委派才用主模型。
