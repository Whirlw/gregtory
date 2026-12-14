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

## 来源

贴图现阶段只取 GregTechRefreshed，来源和许可证见[美术与界面约定](../reference/art-style.md#来源与许可)。

## 相关文档

- [添加单格模型](../guides/machine-model.md)：`texture` 填的就是 tiles 里的名字
