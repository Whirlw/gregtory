# 测试

> 目的：说明有哪些测试、提交前跑哪些、哪些断言依赖默认数值。
> 适用读者：开发者。
> 前置条件：开发环境已就绪；跑浏览器测试需要本机 Chrome。
> 最后更新：2026-12-14

## 测试一览

| 测试 | 命令 | 读什么 | 覆盖 |
| --- | --- | --- | --- |
| 文档 | `npm run docs -- --check` | `docs/` | 索引是否最新、相对链接和锚点是否有效 |
| 原生 Rust | `node scripts/core.js test` | 源码 | `sim-core` 的边界条件、M1 拓扑与结算、配方改动 |
| 原生与 WASM 一致 | `node scripts/parity.js` | 现有的 `public/core.wasm` | WASM `experiment` 输出与原生 `m0` 完全相等，数据包倒序加载也一样 |
| 界面集成 | `node scripts/check.js` | 现有的 `dist/` | Playwright 驱动本机 Chrome：校验、物品栏、模式、编辑、冲突、旋转、换层、拖拽铺管、管道连接、装舱室、触控、撤销；会覆盖 `previews/` 下的截图 |

`npm test` 依次跑全部：文档检查、原生测试、`npm run build`、`parity.js`、`check.js`。

单独跑某个 Rust 测试：

```powershell
node scripts/core.js test -p sim-core --test live bypass_across_three_layers
node scripts/core.js test -p sim-core --test production
```

`parity.js` 和 `check.js` 不会自己构建：前者读现有的 `public/core.wasm`，后者读现有的 `dist/`。

## 提交前跑什么

只跑和改动相关的测试，只构建这些测试需要的产物。全量 `npm test` 和 `npm run desktop` 留到发布版本前。

| 改了什么 | 提交前跑 |
| --- | --- |
| 文档 | `npm run docs -- --check` |
| 模拟规则、内容格式（Rust） | 相关的 `node scripts/core.js test -p sim-core --test …`；可能影响 M0 输出时，再 `node scripts/core.js` 重建 WASM 并跑 `parity.js` |
| `check.js` 覆盖的 JS：元素 id、文案、镜头、输入流程、铺管 | `npm run build` + `node scripts/check.js` |
| `public/` 的默认数值 | 依赖它的 Rust 测试、`parity.js` 和 `check.js`，见下文 |
| 纯画面：颜色、着色器、样式 | 在开着的开发服务（5180 端口）里看效果，不跑测试，提交说明里写明没跑 |
| 发布版本 | 全量 `npm test`，再 `npm run desktop` |

JS 改动的 `npm run build` 只花一两秒，WASM 没变时 cargo 不重编；慢的是 `check.js` 本身。`check.js` 改写的 `previews/` 截图随提交一起进仓库。

## 依赖默认数值的断言

`public/` 中的默认数值是回归基准。这些断言依赖它们：

- `crates/sim-core/tests/*`
- `scripts/parity.js`，如 `press` 批次 = 75
- `scripts/check.js`，如 `铜板 150 件`、`新建 10 格`

有意调整平衡时，在同一次改动里更新这些断言。

## check.js 怎么操作界面

它通过元素 id、中文按钮名（含物品栏格子的 aria-label，即机器名）和按镜头公式算出的画布坐标操作界面；铺管和拨连接圆盘用鼠标拖拽加键盘、滚轮模拟。改镜头、布局或 `index.html` / `src/` 中的文案，通常要同步修改它。跨层铺管的回归路线见 [M1 实时车间](../guides/play-m1.md#一次跨层铺管)。

## 复现画面问题：镜头参数

画面问题（闪烁、转镜头时颜色跳变）往往只在某个角度出现。网址加 `?debug`（如 `http://localhost:5180/?debug`）后，左上角显示当前镜头的转角、俯角、缩放、镜头中心的格坐标，以及画布尺寸和设备像素比；点一下复制成一行。

把复制的 `pose=…` 接到网址上（`?debug&pose=转角,俯角,缩放,x,y`）打开，镜头就还原到那一帧。画面还取决于画布尺寸，复现时窗口大小要对上读数里的「画布」。

读数下面是每帧各遍的开销，一遍一行：

- **编号缓冲**：机器和管道的编号和深度，描边、拾取、提亮、叠红和接触压暗都读它。
- **阴影图**：只在需要时重画，没重画的帧写「未重画」，最后一行是打开页面以来的重画次数。指针扫过和原地转镜头时次数不该涨，平移时会涨。
- **主画面**：带光照和投影的正式画面。
- **叠加层**：接触压暗、叠红、提亮和描边，四个全屏四边形。
- **网格和虚影**：网格板、建造虚影、待拆红框和舱位绿光，没选物品时是 0。
- **整帧**：五遍合计。绘制次数等于顶栏的「N 次绘制」。

各列是绘制次数、三角形数、最近一次的毫秒数和最近 60 次里最长的毫秒数（阴影图按最近 60 次重画算）。画面按需重画，静止时数字不动。计时有两种，标在读数里：

- **GPU 查询**：浏览器支持 `EXT_disjoint_timer_query_webgl2` 时用，量的是 GPU 上每遍的耗时，不打乱画面。结果晚几帧才到，所以数字在操作停下后还会跳一两下；GPU 报告计时被打断（换频、切后台）时那几帧作废。整帧是五遍之和，另有一行 CPU 是 `paint()` 本身在 CPU 上的时间。
- **finish 估算**：没有这个扩展时用（手机上常见）。每遍前后各调一次 `gl.finish()` 等 GPU 干完，量墙钟时间。它让 CPU 和 GPU 不能并行，数字偏大，开着读数时画面也会变慢。整帧还包括读指针下那一格的时间。SwiftShader 上 `gl.finish()` 不真的等，分遍的数字不可信。

不带 `?debug` 时不建查询、不调 `gl.finish()`，也没有这块读数。

截图对比和调画面时，缩放最高用 1（每格 32 个画布像素，也是游戏里的缩放上限）。要看细处就裁图，不拉近镜头：拉近后的画面玩家看不到，照着它调没有意义。

## 给助手的约定

跑 `npm test`、构建或 cargo 这类输出量大的活交给 `digest` 子代理，它只返回结论。需要失败细节来修代码时，再自己读相关位置。

## 相关文档

- [性能测量](benchmarks.md)
- [模拟核心](../architecture/sim-core.md)
