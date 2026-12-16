# 美术流水线

> 目的：重新合成贴图图集和 PWA 图标。
> 适用读者：加减贴花或物品图标的开发者。
> 前置条件：读过[美术与界面约定](../reference/art-style.md)。
> 最后更新：2026-12-16

## 图集里有什么

机器和管道的表面是程序化材质（[ADR 0007](../decisions/0007-procedural-materials.md)），不从图集取图。图集只有：

- `flat`：一块纯白，材质件的贴图坐标都落在它上面。
- 贴花：名字以 `d_` 开头，只有图案，底下透明，贴在机身的墙上。
- 舱室接口图：`bus_in`、`bus_out`、`hatch_in`、`hatch_out`。
- 物品图案的图层：名字以 `i_` 开头，怎么叠、怎么染色在 `icons` 表里。贴在仓库箱盖上，也给还没建模的物品占位（[ADR 0023](../decisions/0023-item-models.md)）；正式的物品图标是 `src/render/items.js` 里的模型。
- 工具模板：名字以 `t_` 开头，界面已改用模型，留作参考。镐、斧、铲的头和所有木柄写在 `art/own/tools.txt`，一个字符一个像素，清单里用 `@名字` 引用；其余工具头在 `art/gtr/item/tools`。
- `press_front`：只用来生成 PWA 图标，画面里不出现。

## 合成

```powershell
npm run art
```

把 `art/gtr` 的贴图和 `art/own` 里自己画的图合成 `public/art/atlas.png` 和 `src/render/atlas.json`，并从 `press_front` 生成 PWA 图标 `public/art/icon-*.png`。这些产物都进仓库。

- 增减贴图时改 `scripts/art.js` 的贴图清单（tiles），然后重跑。
- 源文件不在 `art/gtr` 时，用 `node scripts/art.js <GregTechRefreshed 检出目录>` 先拷入再合成。`art/gtr` 只留清单里用到的文件。
- 每张贴图 16×16，动画条只取首帧；一块贴图可以由几层叠成。

## 物品模型

```powershell
node scripts/items.js
```

把 `src/render/items.js` 里的每种物品画成对照表 `previews/items.png`，要先开着 `npm run dev`。改了外形就跑一遍，打开图看 22 和 36 两种大小认不认得出。

加一种新物品：

1. 先在 `scripts/art.js` 的 `tiles` 和 `icons` 里加 GregTechRefreshed 的贴图，合成图集，资源的 `icon` 写这个名字，界面就先用贴图占位。
2. 玩法定下来后，在 `items.js` 的 `shapes` 里用同一个名字写外形，占位自动让给模型。

## 来源

来源和许可证见[美术与界面约定](../reference/art-style.md#来源与许可)。

## 相关文档

- [添加单格模型](../guides/machine-model.md)：自定义零件写材质名，不从图集取图
