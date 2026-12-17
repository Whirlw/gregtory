# 设计决策（ADR）

> 目的：记录已经生效的决策和它的代价，避免后来者反复推翻。
> 适用读者：开发者。
> 前置条件：读过[架构总览](../architecture/README.md)。
> 最后更新：2026-12-17

## 概述

本目录只放**已经生效**的决策，一条一个文件，编号递增、不复用。每条写背景、决定、后果（含代价），有被否决的替代方案时一并写上。改主意时不删旧记录：新建一条，把旧的标成「被取代」。

还在试验、没定下来的取舍不放这里，放在设计草案第 12 节「待验证的设计取舍」。

## 列表

| 编号 | 标题 | 状态 |
| --- | --- | --- |
| [0001](0001-one-web-client.md) | PC 和手机共用一套 Web 客户端 | 已生效 |
| [0002](0002-orthographic-pixel-view.md) | 正交 3D 像素采样（B 方案） | 已生效 |
| [0003](0003-explicit-pipe-links.md) | 管道只有两种，连接逐格逐面显式设置 | 已生效 |
| [0004](0004-pwa-standalone.md) | PWA 用 standalone 显示，暂不加 Service Worker | 已生效 |
| [0005](0005-desktop-msvc.md) | 桌面外壳用 MSVC 工具链编译 | 已生效 |
| [0006](0006-multi-cell-footprint.md) | 多格机器的占地、朝向和舱位 | 已生效 |
| [0007](0007-procedural-materials.md) | 机器和管道用程序化材质，不用方块贴图 | 已生效 |
| [0008](0008-economy-slice-first.md) | 先做原始期开场和有成本的青铜期，再做回水车间 | 已生效 |
| [0009](0009-unlock-by-materials.md) | 拿到材料才显示配方，进程靠任务树引导 | 已生效 |
| [0010](0010-quest-tree-and-lv-gate.md) | 任务树写在数据包里，交付任务打开低压电 | 已生效，门槛部分被 0013 取代 |
| [0011](0011-any-item-ports.md) | 端口不写资源时收发任何物品 | 已生效 |
| [0012](0012-greg-source-naming-and-licenses.md) | 早期内容的骨架参考 GregTech CEu Modern，数值自己定；命名和 Logo 的界线 | 已生效 |
| [0013](0013-four-layer-recipes-and-guide-only-quests.md) | 配方分材料、零件、组件、机器四层；任务只引导，不锁流程 | 已生效 |
| [0014](0014-one-cell-one-metre.md) | 一格等于一米：资源点占多格，蒸汽设备按真实大小重做 | 已生效 |
| [0015](0015-steel-gate-and-lv-hull.md) | 钢是进低压电的门槛：焦炉、土高炉、橡胶和线缆，低压设备照四层重排，门槛挂在低压机壳上 | 已生效 |
| [0016](0016-flat-ground-floors-and-rock-cells.md) | 地基是平的，河是地板，山是一格一格的岩体：不做体素地形 | 已生效 |
| [0017](0017-world-height-from-scenario-and-packs.md) | 世界的高度由场景和数据包一起定，开局地图 64 层；高的世界里层级栏、镜头和山的画法 | 已生效 |
| [0018](0018-sound-sources-and-mix.md) | 声音分三个来源：uisfx、Suno、Sonniss；播放自己写 | 已生效 |
| [0019](0019-world-sound-by-kind.md) | 世界的声音按种类合成一份，听者是镜头；核心每秒报开工的机器 | 已生效 |
| [0020](0020-world-sounds-outside-repo.md) | 世界音效不进仓库，用脚本从素材包剪，构建时从 `FACTORY_SOUNDS` 指的文件夹取 | 已生效 |
| [0021](0021-floating-ui-and-quickbar.md) | 画面铺满、面板浮动；手持栏是库存的前十格，兼做工具栏，合成改成图标格子，加小地图 | 已生效 |
| [0022](0022-tool-kinds-and-materials.md) | 工具按种类和材料两张表展开，图标一套模板换参数；工具不对时采集要 10 倍时间且没有产出 | 已生效 |
| [0023](0023-item-models.md) | 物品图标用小模型渲染，和机器同一套材质；GTR 贴图只当原型参考和建模前的占位 | 已生效 |
| [0024](0024-open-world-kernel-and-trial-entry.md) | 开放世界用并列的新内核和分批提交的存档，先留在试验入口 | 已生效 |
| [0025](0025-open-world-content-upgrades.md) | 开放世界按发布顺序升级内容，确认后另存副本 | 已生效 |
| [0026](0026-world-list-and-legacy-entry.md) | 世界列表作为将来的首页，保留旧游戏与存档 | 已生效 |

## 相关文档

- [游戏设计草案](../design/game-design.md#decisions)
