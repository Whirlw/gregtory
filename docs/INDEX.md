# 文档索引

按目录列出 docs 下全部 Markdown，由 `npm run docs` 从各文件的一级标题生成，不要手改。

## 入口

- [Gregtory 文档](README.md)

## 快速开始（getting-started/）

- [快速开始](getting-started/README.md)
- [环境与运行](getting-started/build-and-run.md)
- [这是什么](getting-started/what-is-this.md)

## 使用指南（guides/）

- [使用指南](guides/README.md)
- [新增数据包](guides/content-pack.md)
- [M0 产线实验](guides/m0-experiment.md)
- [添加单格模型](guides/machine-model.md)
- [M1 实时车间](guides/play-m1.md)
- [试玩开放世界](guides/play-open-world.md)

## 架构总览（architecture/）

- [架构总览](architecture/README.md)
- [客户端](architecture/client.md)
- [桌面外壳](architecture/desktop-shell.md)
- [提交与恢复协议](architecture/open-world-commit.md)
- [开放世界物流：域、结算与增量拓扑](architecture/open-world-flow.md)
- [开放世界的提交与恢复实现](architecture/open-world-store.md)
- [开放世界地形](architecture/open-world-terrain.md)
- [开放世界的画面和视口协议](architecture/open-world-view.md)
- [开放世界核心](architecture/open-world.md)
- [运行时与协议](architecture/runtime.md)
- [模拟核心](architecture/sim-core.md)

## 运维与构建（operations/）

- [运维与构建](operations/README.md)
- [美术流水线](operations/art-pipeline.md)
- [声音素材](operations/audio.md)
- [性能测量](operations/benchmarks.md)
- [桌面版](operations/desktop.md)
- [开放世界的性能测量](operations/open-bench.md)
- [开放世界的存储测试与探针](operations/open-storage.md)
- [手机真机调试](operations/phone.md)
- [测试](operations/testing.md)

## 参考手册（reference/）

- [参考手册](reference/README.md)
- [美术与界面约定](reference/art-style.md)
- [本地存档](reference/local-save.md)

## 设计决策（ADR）（decisions/）

- [设计决策（ADR）](decisions/README.md)
- [ADR-0001：PC 和手机共用一套 Web 客户端](decisions/0001-one-web-client.md)
- [ADR-0002：正交 3D 像素采样（B 方案）](decisions/0002-orthographic-pixel-view.md)
- [ADR-0003：管道只有两种，连接逐格逐面显式设置](decisions/0003-explicit-pipe-links.md)
- [ADR-0004：PWA 用 standalone 显示，暂不加 Service Worker](decisions/0004-pwa-standalone.md)
- [ADR-0005：桌面外壳用 MSVC 工具链编译](decisions/0005-desktop-msvc.md)
- [ADR-0006：多格机器的占地、朝向和舱位](decisions/0006-multi-cell-footprint.md)
- [ADR-0007：机器和管道用程序化材质，不用方块贴图](decisions/0007-procedural-materials.md)
- [ADR-0008：先做原始期开场和有成本的青铜期，再做回水车间](decisions/0008-economy-slice-first.md)
- [ADR-0009：拿到材料才显示配方，进程靠任务树引导](decisions/0009-unlock-by-materials.md)
- [ADR-0010：任务树写在数据包里，交付任务打开低压电](decisions/0010-quest-tree-and-lv-gate.md)
- [ADR-0011：端口不写资源时收发任何物品](decisions/0011-any-item-ports.md)
- [ADR-0012：早期内容的骨架参考 GregTech CEu Modern，数值自己定；命名和 Logo 的界线](decisions/0012-greg-source-naming-and-licenses.md)
- [ADR-0013：配方分材料、零件、组件、机器四层；任务只引导，不锁流程](decisions/0013-four-layer-recipes-and-guide-only-quests.md)
- [ADR-0014：一格等于一米](decisions/0014-one-cell-one-metre.md)
- [ADR-0015：钢是进低压电的门槛，低压设备照四层重排](decisions/0015-steel-gate-and-lv-hull.md)
- [ADR-0016：地基是平的，河是地板，山是一格一格的岩体](decisions/0016-flat-ground-floors-and-rock-cells.md)
- [ADR-0017：世界的高度由场景和数据包一起定，开局地图 64 层](decisions/0017-world-height-from-scenario-and-packs.md)
- [ADR-0018：声音分三个来源，自己写播放，不用音效库的运行时](decisions/0018-sound-sources-and-mix.md)
- [ADR-0019：世界的声音按种类合成一份，听者是镜头](decisions/0019-world-sound-by-kind.md)
- [ADR-0020：世界音效不进仓库，仓库里放剪辑脚本，构建时从环境变量指的文件夹取](decisions/0020-world-sounds-outside-repo.md)
- [ADR-0021：画面铺满，界面浮在上面；手持栏是库存的前十格](decisions/0021-floating-ui-and-quickbar.md)
- [ADR-0022：工具按种类和材料展开；工具不对时采集白费](decisions/0022-tool-kinds-and-materials.md)
- [ADR-0023：物品图标用小模型渲染，GTR 贴图只当参考和占位](decisions/0023-item-models.md)
- [ADR-0024：开放世界用并列的新内核和分批提交的存档，先留在试验入口](decisions/0024-open-world-kernel-and-trial-entry.md)
- [ADR-0025：开放世界按发布顺序升级内容，确认后另存副本](decisions/0025-open-world-content-upgrades.md)
- [ADR-0026：世界列表作为将来的首页，保留旧游戏与存档](decisions/0026-world-list-and-legacy-entry.md)

## 游戏设计（design/）

- [游戏设计](design/README.md)
- [Gregtory（格雷工厂）｜开源工业自动化游戏设计草案](design/game-design.md)
- [无限世界与无感存档](design/infinite-world.md)
- [材质渲染引擎计划](design/material-engine.md)
