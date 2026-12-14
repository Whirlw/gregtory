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

- `center` 与 `size` 都按 x、y、高度排列。中心相对格底中心，水平范围 −0.5 到 0.5，高度 0 到 1。
- `box` 是长方体，`drum` 是竖直圆柱，圆柱前两个尺寸取相等的直径。
- 每个模型 1 到 32 个零件。`color` 用 `#RRGGBB`。
- `texture` 可选，填图集里的贴图名（见 `scripts/art.js` 的 tiles，如 `steel`、`hull`、`drum_side`、`pipe_side`、`bricks`、`grate`）。颜色与贴图相乘，`#ffffff` 保留贴图原色；不写时用可染色的素面金属。
- 模型坐标以 1/16 格为单位最好看，贴图按格内位置投影。

校验在 `src/content/validate.js`，单元测试在 `scripts/check.js`。

## 检查

- 四个方向的轮廓、缩远后的辨识度、与邻格的接缝。
- 功能端口由 `ports` 单独声明，不从外形推断。多格占用尚未接入。

## 相关文档

- [美术与界面约定](../reference/art-style.md)
- [客户端](../architecture/client.md)：`models.js` 怎么合批
