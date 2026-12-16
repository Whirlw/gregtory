# Gregtory 文档

> 目的：文档总入口，说明每个目录放什么、先读哪篇、怎么写新文档。
> 适用读者：所有人。
> 前置条件：无。
> 最后更新：2026-12-14

## 概述

文档都用中文写，按用途分目录。每个目录有一篇 README 说明范围和阅读顺序；全部文档的标题列在[全量索引](INDEX.md)。

| 目录 | 放什么 | 从这里开始 |
| --- | --- | --- |
| [getting-started/](getting-started/README.md) | 最短路径：这是什么、怎么跑起来 | [这是什么](getting-started/what-is-this.md) |
| [guides/](guides/README.md) | 怎么玩、怎么写数据包和模型 | [M1 实时车间](guides/play-m1.md) |
| [architecture/](architecture/README.md) | 代码怎么分层、数据怎么流动 | [架构总览](architecture/README.md) |
| [operations/](operations/README.md) | 测试、构建、真机、桌面版、美术流水线 | [测试](operations/testing.md) |
| [reference/](reference/README.md) | 查表用的规则和约定 | [美术与界面约定](reference/art-style.md) |
| [decisions/](decisions/README.md) | 已生效的设计决策（ADR）及其代价 | [决策列表](decisions/README.md) |
| [design/](design/README.md) | 游戏设计规格：玩法、里程碑、Mod 协议 | [游戏设计草案](design/game-design.md) |

## 阅读顺序

- 第一次接触：[这是什么](getting-started/what-is-this.md) → [环境与运行](getting-started/build-and-run.md) → [M1 实时车间](guides/play-m1.md)。
- 要改代码：[架构总览](architecture/README.md) → 对应模块的架构文档 → [测试](operations/testing.md)。
- 要改玩法规则：先读[游戏设计草案](design/game-design.md)的相关章节，再读[模拟核心](architecture/sim-core.md)。
- 要加内容：[新增数据包](guides/content-pack.md)、[添加单格模型](guides/machine-model.md)。

## 写文档的约定

- 新文档放进最贴近用途的目录，开头用和本页相同的引用块写明目的、适用读者、前置条件和最后更新日期。
- 一级标题就是索引里的名字。新增、改名或移动文档后运行 `npm run docs` 重新生成 [INDEX.md](INDEX.md)。
- 链接一律写相对路径。`npm run docs -- --check` 检查索引是否最新、相对链接和标题锚点是否有效，`npm test` 也会跑它。
- 讲「怎么做」的写进 guides 或 operations，讲「为什么」的写进 architecture 或 decisions，不要在两处各写一遍，另一处放链接。
- 代码改了行为，同一次提交里改对应文档。
