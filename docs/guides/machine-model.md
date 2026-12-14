# 添加单格模型

> 目的：给机器选内置外形，或用 parts 自定义几何。
> 适用读者：内容作者。
> 前置条件：读过[新增数据包](content-pack.md)。
> 最后更新：2026-12-14

## 内置 type

在机器定义里选一个按功能分的内置模型：`miner`、`crusher`、`washer`、`press`、`kiln`、`assembler`、`crate`、`pump`、`tank`、`purifier`、`generator`、`transformer`、`station`、`battery`，管道用 `pipe`。

- 机器之间靠造型区分，不靠颜色（[美术与界面约定](../reference/art-style.md)）。
- `tint` 可省略，保留给机器阶位，设置后只给底座加一圈该颜色的边。

## 自定义 parts

参考 `public/mods/demo.json`：

- `center` 与 `size` 都按 x、y、高度排列。中心相对朝向 0 的锚点格底中心。整个零件必须在占地内，x 从 −0.5 到宽 − 0.5，y 从 −0.5 到深 − 0.5，高度从 0 到高。单格仍为水平 −0.5 到 0.5、高度 0 到 1。
- `box` 是长方体，`drum` 是竖直圆柱，圆柱前两个尺寸取相等的直径。
- 每个模型 1 到 32 个零件。`color` 用 `#RRGGBB`。
- `texture` 可选，填图集里的贴图名（见 `scripts/art.js` 的 tiles，如 `steel`、`hull`、`drum_side`、`pipe_side`、`bricks`、`grate`）。颜色与贴图相乘，`#ffffff` 保留贴图原色；不写时用可染色的素面金属。
- 模型坐标以 1/16 格为单位最好看，贴图按格内位置投影。

核心按占地校验零件，见 `crates/sim-core/src/factory/mod.rs`。客户端 `src/content/validate.js` 按同样的占地范围校验。内置 type 各有一套多格机身，`size` 与下表一致时启用，否则画单格外形（`crate`、`tank` 只有单格外形）：`miner` 为 `[3,3,3]`，`kiln` 为 `[3,3,2]`，`assembler`、`generator` 为 `[3,2,2]`，`washer` 为 `[3,2,1]`，`crusher`、`press`、`station` 为 `[2,2,2]`，`transformer` 为 `[2,1,2]`，`purifier` 为 `[2,2,1]`，`pump`、`battery` 为 `[2,1,1]`。默认包的舱位都开在这些机身留了实墙的格和面上；自己给内置 type 另排舱位时，舱室可能悬在机身外面。

## 检查

- 四个方向的轮廓、缩远后的辨识度、与邻格的接缝。
- 功能端口由 `ports` 或装有舱室的 `sockets` 声明，不从外形推断。

## 相关文档

- [美术与界面约定](../reference/art-style.md)
- [客户端](../architecture/client.md)：`models.js` 怎么合批
