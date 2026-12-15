# 添加单格模型

> 目的：给机器选内置外形，或用 parts 自定义几何。
> 适用读者：内容作者。
> 前置条件：读过[新增数据包](content-pack.md)。
> 最后更新：2026-12-15

## 内置 type

在机器定义里选一个按功能分的内置模型：`miner`、`crusher`、`washer`、`press`、`kiln`、`assembler`、`crate`、`pump`、`tank`、`purifier`、`generator`、`transformer`、`station`、`battery`，管道用 `pipe`。

- 机器之间靠造型区分，不靠颜色（[美术与界面约定](../reference/art-style.md)）。
- `tint` 可省略，保留给机器阶位，设置后只给底座加一圈该颜色的边。

## 自定义 parts

参考 `public/mods/demo.json`：

- `center` 与 `size` 都按 x、y、高度排列。中心相对朝向 0 的锚点格底中心。整个零件必须在占地内，x 从 −0.5 到宽 − 0.5，y 从 −0.5 到深 − 0.5，高度从 0 到高。单格仍为水平 −0.5 到 0.5、高度 0 到 1。
- `box` 是长方体，`drum` 是圆柱。圆柱默认竖放，前两个尺寸取相等的直径。圆柱另有四个可选项：
  - `axis` 写 `"x"` 或 `"y"` 时横放，`size` 仍是外包盒：沿轴那一项是长度，另外两项是相等的直径。
  - `top`、`bottom` 是两头的直径占 `size` 的比，0 到 1，不写是 1，不能同时为 0。`top` 是高处（横放时是东、南）那一头：`"top":0` 是圆锥，`"bottom":0.45` 是上大下小的料斗。
  - `sides` 是边数，3 到 16，不写是 16。少于 8 边的每个面各自受光，是棱柱和棱台，适合石头和树冠；4 边的转正并撑满 `size`，当方锥、方斗用。
- 按一格一米定大小（[ADR-0014](../decisions/0014-one-cell-one-metre.md)）：先想真东西多大，再定 `size` 和各个零件的尺寸。
- 每个模型 1 到 32 个零件。
- `material` 填材质表里的名字，不写时是 `steel`。材质决定受光、高光和表面纹理，和内置机器用的是同一套：
  - 金属：`cast`（铸铁）、`iron`、`steel`、`bright`（亮钢）、`copper`、`bronze`
  - 漆面：`grey`、`blue`、`warn`（警示黄）、`ceramic`（白瓷）
  - 橡胶：`rubber`、`pit`（机器内部的暗处）
  - 玻璃：`glass`
  - 流体：`water`、`slurry`
  - 发光：`lampOk`（常亮）、`lampBusy`（慢闪）、`fire`（火光）
  - 木和砖石：`wood`、`brick`、`firebrick`、`concrete`、`ore`、`leaf`（树叶）。`brick` 配灰色的 `color` 是石砌墙
- `color` 可选，用 `#RRGGBB`，换掉材质的底色，纹理和受光方式不变。机器之间靠造型区分，一般不用写。
- 模型坐标以 1/16 格为单位最好看。长方体顶面四条边自带 1 单位的倒角。
- 旧写法 `texture`（图集贴图名）加必填的 `color` 暂时还能读：贴图名按 `models.js` 的 `OLD` 对到最接近的材质，对不上的当 `steel`；`color` 是 `#ffffff` 时用材质自己的底色。新写的包不要再用。

核心按占地校验零件，材质名只查写法，见 `crates/sim-core/src/factory/mod.rs`。客户端 `src/content/validate.js` 按同样的占地范围校验，并查材质名在不在材质表里。内置 type 各有一套多格机身，`size` 与下表一致时启用，否则只画一个铺满占地的灰漆方块（`crate`、`tank` 只有单格外形，不看 `size`）：`miner` 为 `[3,3,3]`，`kiln` 为 `[3,3,2]`，`assembler`、`generator` 为 `[3,2,2]`，`washer` 为 `[3,2,1]`，`crusher`、`press`、`station` 为 `[2,2,2]`，`transformer` 为 `[2,1,2]`，`purifier` 为 `[2,2,1]`，`pump`、`battery` 为 `[2,1,1]`。默认包的舱位都开在这些机身留了实墙的格和面上；自己给内置 type 另排舱位时，舱室可能悬在机身外面。

## 检查

- 四个方向的轮廓、缩远后的辨识度、与邻格的接缝。
- 功能端口由 `ports` 或装有舱室的 `sockets` 声明，不从外形推断。
- 多格机器用 `ports` 时，每个侧面端口都会画出一截方颈和一圈色环（输入蓝、输出橙），方颈从端口那一格的格心（半高处）伸到格边。让机身盖住这个格心，方颈才不悬空。

## 相关文档

- [美术与界面约定](../reference/art-style.md)
- [客户端](../architecture/client.md)：`models.js` 怎么合批
