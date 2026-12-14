# 新增数据包

> 目的：从模板写一个数据包，加资源、机器、配方和场景实例。
> 适用读者：内容作者。
> 前置条件：会改 JSON；能启动开发服务。
> 最后更新：2026-12-14

## 概述

数据包是纯数据，没有运行时脚本、补丁系统或存档迁移。`public/pack.json` 列出启用的包，`public/mods/<id>.json` 是包本体：`base` 是默认内容，`demo` 是编写模板。场景在 `public/workshop.json`。

## 步骤

1. 复制 `public/mods/demo.json`，换成自己的包名。文件名与 `id` 一致，`api` 为 1，`requires` 按包名声明直接依赖与精确版本。把包名加入 `public/pack.json`。默认包 `base` 也经此入口注册。
2. `resources` 注册资源，`unit` 选 `item` 或 `ml`。可选 `icon` 指定物品图标（`raw_ore`、`crushed`、`purified`、`plate`、`ingot`、`dust`、`gear`、`brick`、`pump`、`motor`、`arm`、`cell`），`tint` 是图标的材料色；不写时固体用粉末、流体用储罐的灰色图标。
3. `machines` 声明外观和 `slots`，每个资源独占一个容量。外观见[添加单格模型](machine-model.md)，端口见下文。
4. `recipes` 指定 `machine`、`duration_ticks`、`energy_per_tick`、`inputs` 和 `outputs`。数量是正整数。空输入可表示采集；空输出、同一资源同时作输入和输出暂不支持。
5. 在 `public/workshop.json` 的 `nodes` 增加实例，指定唯一 `key`、`cell`、`machine`、`initial` 和可选 `recipe`。M0 用 `links` 连线（`from`、`to`、`resource`、`rate`，可加 `control` 供 `cases` 的 `rates` 覆盖）；M1 用 `fixtures` 摆管道。新机器会自动加入物品栏。
6. 开发服务刷新页面即读取新 JSON。已构建的版本读 `dist/` 里的副本，更新 `public/` 后重新 `npm run build`，不用重编 Rust。

## 命名与加载

- 所有定义用 `包名:本地名`，限小写英文、数字、`-` 和 `_`。只能引用本包或直接依赖中的定义。
- 注册顺序按依赖和 ID 决定，加载顺序不影响结果。
- 重复 ID、错误单位、槽位不足或无效模型会中止加载。

## 端口与管道（M1）

- 机器可声明 `ports` 数组，每项包含 `face`（`east`/`south`/`west`/`north`/`up`/`down`）、`mode`（`in`/`out`/`both`）、`resource` 和 `rate`。配置的资源须有对应槽位。
- 新机器默认选择 ID 排序首个匹配的配方。
- 管道用 `pipe` 声明 `carries`（`fluid` 运以 ml 计量的资源，`item` 运其余资源）和 `rate`，不绑定具体资源。
- `fixtures` 的每一项是 `[格, 机器 ID, 连接]`。连接是六位掩码：东 1、南 2、西 4、北 8、上 16、下 32；机器填 0。

## 注意

`public/` 里的默认数值是测试的回归基准。改了 `base` 的数值，先看[测试](../operations/testing.md)的「依赖默认数值的断言」。

## 相关文档

- [添加单格模型](machine-model.md)
- [模拟核心](../architecture/sim-core.md)
- 设计草案第 9 节「Mod 协议与内容制作」：[游戏设计草案](../design/game-design.md#mods)
