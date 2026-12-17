# 架构总览

> 目的：一页看清代码怎么分层、一次操作怎么从点击走到模拟再回到画面。
> 适用读者：开发者。
> 前置条件：能跑开发服务，见[环境与运行](../getting-started/build-and-run.md)。
> 最后更新：2026-12-17

## 分层

| 层 | 位置 | 职责 | 详见 |
| --- | --- | --- | --- |
| 模拟核心 | `crates/sim-core` | 权威体素网格、内容注册表、M0 实验、M1 实时模拟、存档 | [模拟核心](sim-core.md) |
| 开放世界核心 | `crates/sim-core/src/open` | 和上一行并列的新内核：稀疏坐标、调度域、休眠、分批提交的存档。试验入口用它 | [开放世界核心](open-world.md) |
| WASM 运行时 | `crates/runtime-wasm`、`src/runtime/` | 把核心编成 cdylib，在 Worker 里按协议 v1 收发 JSON | [运行时与协议](runtime.md) |
| 客户端 | `src/` | 渲染、模式与输入、铺管规划、设备面板 | [客户端](client.md) |
| 数据 | `public/` | 数据包、场景、贴图图集、像素字体 | [新增数据包](../guides/content-pack.md) |
| 桌面外壳 | `crates/desktop` | WebView2 窗口，内嵌 `dist/` | [桌面外壳](desktop-shell.md) |

依赖方向是单向的：客户端只通过 Worker 消息和核心交互，核心不知道画面；桌面外壳只提供页面和全屏，不碰游戏逻辑。

## 一次建造的路径

1. `src/input.js` 把指针事件分成点击、悬停、平移和拖拽，交给 `main.js` 的当前模式。
2. 建造模式下拖拽由 `route.js` 规划成一批 `(格, 编号, 连接)` 编辑。
3. `runtime/client.js` 带上序号和 `base` 版本发给 Worker；同一时间只允许一个未完成请求。
4. Worker 里的 WASM 调 `World` 整批验证并提交，`Live` 只重算受影响的管网分量。
5. 返回的增量交给 `render/chunks.js`，只重建受影响的 16×16×1 区块。

## 必须保持的性质

- **确定性**：模拟输出不能依赖浮点误差或哈希顺序。原生与 WASM 的 M0 报告必须完全相等，数据包倒序加载也一样（`scripts/parity.js`）。
- **整批原子**：一批编辑整体验证通过才提交，否则什么都不变。
- **版本单调**：`version` 只在成功编辑或撤销后推进，客户端靠它发现错位并重新同步。

## 遗留代码

根目录的 `main.js`、`world.js`、`stress.js`、`prototype.html` 是 M-1 三方案原型（产物 `M-1.html`、`M-1-benchmark.html`），由 `prototype:*` 脚本构建和测量。不要和 `src/main.js` 混淆，新功能不往里加。

## 相关文档

- [游戏设计草案](../design/game-design.md) 第 10 节「模拟核心、通信与存档」
- [设计决策](../decisions/README.md)
