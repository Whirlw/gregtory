# 美术流水线

> 目的：重新合成贴图图集和 PWA 图标。
> 适用读者：加减贴图的开发者。
> 前置条件：读过[美术与界面约定](../reference/art-style.md)。
> 最后更新：2026-12-14

## 合成

```powershell
npm run art
```

把 `art/gtr` 的贴图合成 `public/art/atlas.png` 和 `src/render/atlas.json`，并从 `press_front` 生成 PWA 图标 `public/art/icon-*.png`。这些产物都进仓库。

- 增减贴图时改 `scripts/art.js` 的贴图清单（tiles），然后重跑。
- 源文件不在 `art/gtr` 时，用 `node scripts/art.js <GregTechRefreshed 检出目录>` 先拷入再合成。
- 每张贴图 16×16，动画条只取首帧，机器前脸由外壳和覆盖层预先叠好。
- 连接贴图：只有一层的贴图如果在 `art/gtr` 里有同名的 `_ctm.png`（32×32，四块各 16×16：全连通、左右留边、上下留边、内角），会一起进图集，名字是 `贴图名#0`、`#1`、`#2`。板材零件见到 `#0` 就按连接纹理取图。给目录参数时 `_ctm.png` 会一并拷入。
- 自制连接贴图：`own` 列表里的贴图上游没有连接图，脚本按同样的格式生成：边框取原图中线上的 3 像素，芯部是原图中间的平均色加对角拉丝；`deck` 的芯部换成防滑纹。
- 贴花：名字以 `d_` 开头的贴图只有覆盖层，底下透明，用来在墙上贴一张图案。

## 来源

贴图以 GregTechRefreshed 为主，缺的大面材质自己做，来源和许可证见[美术与界面约定](../reference/art-style.md#来源与许可)。

## 相关文档

- [添加单格模型](../guides/machine-model.md)：自定义零件现在写材质名，不再从图集取图；旧写法 `texture` 填的是 tiles 里的名字
