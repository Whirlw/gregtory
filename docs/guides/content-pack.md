# 新增数据包

> 目的：从模板写一个数据包，加资源、机器、配方和场景实例。
> 适用读者：内容作者。
> 前置条件：会改 JSON；能启动开发服务。
> 最后更新：2026-12-17

## 概述

数据包是纯数据，没有运行时脚本或补丁系统。开放世界的转换表随核心一起发布。`public/pack.json` 列出启用的包，`public/mods/<id>.json` 是包本体：`base` 是默认内容，`demo` 是编写模板。场景在 `public/workshop.json`。

## 步骤

1. 复制 `public/mods/demo.json`，换成自己的包名。文件名与 `id` 一致，`api` 为 1，`requires` 按包名声明直接依赖与精确版本。把包名加入 `public/pack.json`。默认包 `base` 也经此入口注册。
2. `resources` 注册资源，`unit` 选 `item` 或 `ml`。可选 `icon` 指定物品图标的外形（矿物 `raw_ore`、`crushed`、`purified`、`dust`、`gem`、`flint`、`clay`、`resin`，材料和零件 `ingot`、`plate`、`rod`、`bolt`、`gear`、`small_gear`、`wire`、`pipe`，建材和机壳 `brick`、`red_brick`、`firebox`、`hull`、`lv_hull`，组件 `piston`、`motor`、`pump`、`arm`、`board`、`circuit`，流体罐 `cell`），`tint` 是图标的材料色；不写时固体用粉末、流体用储罐。
3. `machines` 声明外观和 `slots`，每个资源独占一个容量。外观见[添加单格模型](machine-model.md)，端口见下文。
4. `recipes` 指定 `machine`、`duration_ticks`、`energy_per_tick`、`inputs` 和 `outputs`。数量是正整数。空输入可表示采集；空输出、同一资源同时作输入和输出暂不支持。一台机器可以有几个配方，它会按装进去的原料自己挑（见[模拟核心](../architecture/sim-core.md#多配方的机器)），所以这些配方的槽位都要写进机器的 `slots`。
5. 在 `public/workshop.json` 的 `nodes` 增加实例，指定唯一 `key`、`cell`、`machine`、`initial` 和可选 `recipe`。M0 用 `links` 连线（`from`、`to`、`resource`、`rate`，可加 `control` 供 `cases` 的 `rates` 覆盖）；M1 用 `fixtures` 摆管道。新机器会自动出现在「建筑」页。
6. 开发服务刷新页面即读取新 JSON。已构建的版本读 `dist/` 里的副本，更新 `public/` 后重新 `npm run build`，不用重编 Rust。

## 命名与加载

- 所有定义用 `包名:本地名`，限小写英文、数字、`-` 和 `_`。只能引用本包或直接依赖中的定义。
- 注册顺序按依赖和 ID 决定，加载顺序不影响结果。
- 重复 ID、错误单位、槽位不足或无效模型会中止加载。

## 发布开放世界内容

只改名字、颜色等外观，规则指纹和包版本不变就不用加级。先保留旧定义，再改包。只在安装目录改 JSON 能试最后一步的数值变化。正式发布要更新 `crates/sim-core/src/open/releases.json`，重新构建 WASM。

1. 这个数组按发布时间从早到晚排。每一项的 `packs` 是那次发布的整套 JSON，按 `public/pack.json` 取 `public/mods/<id>.json` 的内容。不要改前面的包。注册后按 ID 排序，逐包比 ID、版本和规则摘要。不要重复发布完全相同的指纹组。
2. 在上一次发布那一项里填通向这次的 `changes`。只改数值或新增定义用空对象。键写「表名/旧 ID」。值写新 ID 表示替换，原 ID 表示同名重建，`null` 表示明确移除。机型换名要同步改配方里的 `machine`。变动占地、地面要求、端口、舱位、管道介质或删槽要声明机型。手装舱室改变方向或介质要声明舱室。旧 ID 仍在用而没有声明，升级会列出使用处数。
3. 拆分机型可另填 `split`，按机器选中的旧配方分流，无配方用空串。没列的走普通映射。每台机器只去一个新机型。保留的配方须能在目标机上运行。移除已选配方要单列声明。资源保持单位和工具属性，生成器用的自然物和地板保留原 ID。以下是旧一级中的字段示例。

```json
{
  "changes": {
    "machines/demo:box": "demo:bin",
    "machines/demo:press": "demo:press",
    "recipes/demo:obsolete": null
  },
  "split": {
    "demo:press": {"demo:roll": "demo:roller"}
  }
}
```

4. 追加新一级 `{"packs":[…],"changes":{}}`。用新包建一个 `start` 世界，放机器并开工，保留一份完整条目流到 `crates/sim-core/tests/data/open/release-N.jsonl`，N 是从 1 起的数组位置。用 `scripts/open-window.js` 的 `core()`，调用 `new`、`place`、`step` 后 `c.call('dump')`，连续取 `c.dump(256<<10).slice()` 到空片，按顺序拼好写入。每行是 `[键,["1","0"],值]`，按键排序，末行也带 LF。不要用压缩过的导出文件，也不要覆盖旧样档。
5. `upgrade-1.jsonl` 是首份样档把采矿时长改成 41 Tick 后的预期结果，原生和 WASM 都逐字节对照。发布第二级时，把这组试改换成从第一级到实际新版本的转换。保留旧样档，另存升级结果，更新 `open_upgrade.rs` 和 `scripts/open.js` 的目标包、样档名和对账断言。以后每次发布都要在两端用同一个目标和预期结果。
6. 跑 `node scripts/core.js test -p sim-core --test open_upgrade`。它核对发布末级和当前包，检查相邻版本的删除、占地、端口和介质是否有声明，逐份按原规则载入，再升到最新。给每个特殊声明补一个会用到它的用例。再跑 `node scripts/open.js upgrade` 和[界面测试](../operations/testing.md#提交前跑什么)。转换时的退款、损失和重置规则见[开放世界核心](../architecture/open-world.md#内容升级)。

## 世界的高度

世界的长、宽、层数是场景的 `"size":[64,64,64]`。数据包顶层可以写 `"layers":96`，表示它加的东西至少要这么多层：世界的层数取场景的第三项和各数据包 `layers` 里大的那个。加了高机器的数据包这样就不用去改场景文件。`layers` 不算进内容指纹，改它不会让存档失效；存档和高度的关系见[本地存档](../reference/local-save.md)，为什么这样定见 [ADR-0017](../decisions/0017-world-height-from-scenario-and-packs.md)。

## 占地和朝向（M1）

机器可写 `"size":[2,2,2]`，依次为向东、向南、向上的格数，每项 1 到 4，缺省为单格。管道只能单格。场景 `nodes` 的 `cell` 指西北下角，`rot` 可填 0、1、2、3，表示俯视顺时针转几次 90°，缺省 0。奇数次时宽深互换，西北下角不动。`fixtures` 仍用三元组，朝向恒为 0。默认包的加工和电力机器都是多格，大小见[添加单格模型](machine-model.md)；仓库、清水箱和储能站是单格。

端口与舱位可写 `"cell":[1,0,0]`，表示朝向 0 时相对锚点的格偏移，缺省 `[0,0,0]`。每个位置必须在占地内且面向外侧，不能重复。例如宽 2 的机器在第二格开东口，安装时核心会随机器一起旋转这个位置和面。默认包的蒸汽设备统一这样开：蒸汽从西南格的西面进，物品从西北格的北面进，产物从东南格的东面出。

## 端口与管道（M1）

- 机器可声明 `ports` 数组，每项包含 `face`（`east`/`south`/`west`/`north`/`up`/`down`）、`mode`（`in`/`out`/`both`）、`resource` 和 `rate`。配置的资源须有对应槽位。
- `resource` 可以不写，这个口就收发这台机器任何有槽位的物品：进的是配方用得上的，出的是配方产出又不再拿去用的；没有配方的机器进出都是它存的所有物品。一台机器处理好几种东西时用它。流体口必须写资源，只有流体槽位的机器不能有这种口（[ADR-0011](../decisions/0011-any-item-ports.md)）。
- 新机器默认选择 ID 排序首个匹配的配方。
- 管道用 `pipe` 声明 `carries`（`fluid` 运以 ml 计量的资源，`item` 运其余资源）和 `rate`，不绑定具体资源。
- `fixtures` 的每一项是 `[格, 机器 ID, 连接]`。连接是六位掩码：东 1、南 2、西 4、北 8、上 16、下 32；机器填 0。

## 造价和工厂库存

机器（含管道）和舱室可写 `"cost":{"base:plate":4}`：造一个要从工厂库存里扣的物品和数量，拆掉时原数退回。只能写以件计的资源，数量是正整数，不写就是免费。

场景顶层写 `"stock":{"base:plate":120}` 才启用库存：这是新世界开局时工厂手里的东西，同样只能是以件计的资源，可以写空对象。库存按格子算：场景可写 `"slots":24` 指定格数（缺省 24），以件计的资源可写 `"stack":16` 指定一格堆多少（缺省 64），初始库存不能超出格数。不写 `stock` 的场景是沙盒，建造不扣料，`cost` 不起作用。`public/workshop.json` 是沙盒，`public/start.json` 带库存。

工具是带 `"tool":{"works":["machine"],"uses":128}` 的以件计资源：`works` 列出它能拆的类型，`uses` 是能用几次。工具不能写 `stack`。工具可写 `"speed":3`，表示采集比空手快几倍，不写是 1；可写 `"level":2`，是采掘等级，不写是 1。机器和管道可写 `"class":"wood"` 指定自己的类型，不写是 `machine`；类型是小写字母、数字、`_`、`-` 组成的名字，目前约定 `wood`（斧）、`stone`（镐）、`earth`（铲）、`machine`（扳手）。`works` 可以是空数组，表示这把工具只在合成时用。

同一种工具有几种材料时，不用一件件写，用顶层的 `tools`（种类）和 `materials`（材料）两张表，每个组合自动成为一种资源：

```json
"tools":[{"id":"base:axe","name":"斧","icon":"axe","works":["wood"],"speed":150}],
"materials":[{"id":"base:bronze","name":"青铜","level":2,"speed":3,"uses":128,
 "dark":3807760,"tint":13205564,"light":16768148,"tools":["base:axe"]}]
```

上面得到「青铜斧」，ID 是 `base:bronze_axe`。材料的 `tools` 列出它能做哪几种。等级取材料的 `level`，采集倍速和耐久取材料的 `speed`、`uses`，再乘种类的 `speed`、`uses` 百分比（不写是 100）。种类的 `icon` 是图标外形：`axe`、`pickaxe`、`shovel`、`mortar`、`hammer`、`file`、`saw`、`wrench`、`wire_cutter`、`screwdriver`。材料的 `tint` 是工具头的颜色，`light` 是刃口，`dark` 是凹处；`grain` 定表面，不写是光亮的金属，小于 30 是糙铁，30 以上是石头。材料 ID 是单独一张表，可以和资源同名。

配方的 `tools`、任务的 `have` 和 `unlock` 里写种类 ID（`base:axe`），任何材料的都算；写 `base:bronze_axe` 就只认那一种。表里只生成物品，每把工具的手工配方仍要自己写。

以件计的资源可写 `"layer"`，说明它在配方体系里是哪一层：`material`（材料）、`part`（零件）、`component`（组件）或 `machine`（做成物品的机器）。合成窗口按它分页，`machine` 那一页叫「建筑」。产出里有零件的手工配方必须写 `tools`，否则加载失败（[ADR-0013](../decisions/0013-four-layer-recipes-and-guide-only-quests.md)）。

机器、管道和舱室的造价最好只写一件物品，比如 `"cost":{"base:boiler_item":1}`，再用一条手工配方把这件物品做出来，默认包都这么写。这件物品不写 `icon` 时，界面用它摆出来的缩略图当图标，玩家在手持栏里选中它就能摆。造价直接写材料也可以，但这样的东西进不了手持栏，只列在「建筑」页的最后，点一下拿在手里。

数据包顶层的 `crafts` 是手工配方：

```json
{"id":"base:craft_bronze_wrench","time":80,"inputs":{"base:bronze_plate":2},"outputs":{"base:bronze_wrench":1},
 "station":"base:bench","tools":["base:hammer"]}
```

`time` 是做一件要几个 tick（20 个是 1 秒）。`inputs` 和 `outputs` 只能是以件计的资源，同一种资源不能两边都有。`station` 可不写，写了就要求地图上有这种机器；`tools` 可不写，写了就要求库存里有这些工具，每做一件各掉一次耐久。工位就是普通的机器，不用另外声明。

带库存的世界里，机器、舱室和手工配方要等它的材料里有一样进过库存才出现。机器、舱室和手工配方都可以写 `"unlock":["base:lv"]`，列出几道门槛，都过了才出现，用来做时期之间的门槛。一项可以是以件计的资源（要进过库存）或任务（要完成）。默认包的电气设备和舱室都挂在物品 `base:lv_hull`（低压机壳）上，任务不当门槛。规则见 [ADR-0009](../decisions/0009-unlock-by-materials.md)、[ADR-0010](../decisions/0010-quest-tree-and-lv-gate.md) 和 [ADR-0013](../decisions/0013-four-layer-recipes-and-guide-only-quests.md)。

## 任务树

数据包顶层的 `quests` 是带库存的世界里引导玩家的任务：

```json
{"id":"base:q05_furnace","name":"石炉","text":"用 8 块石料在工作台上做一台石炉，放到地图上。","after":["base:q04_ore"],
 "build":{"base:furnace":1}}
```

`after` 是前置任务，只能写排在前面的任务（本包或依赖包的）。目标有两种，至少写一种：`have` 是库存里同时要有的物品和件数，只能是以件计的资源；`build` 是地图上要有的机器和台数。前置都完成、目标都满足时任务自动完成。写 `"deliver":true` 的任务只能有 `have`，要玩家在任务面板点「交付」，这些物品从库存扣掉。`name` 不超过 40 个字，`text` 不超过 200 个字。任务面板按前置的深度排，同一深度按 ID 排，所以 ID 里带序号好排顺序。

数据包顶层的 `spots` 是地图上能点击采集的资源点：

```json
{"id":"base:tree","name":"树","class":"wood","hand":true,"time":60,"yields":{"base:log":1},"size":[3,3,5],
 "parts":[{"shape":"drum","center":[1,1,1.2],"size":[0.42,0.42,2.4],"material":"wood","sides":6},
          {"shape":"drum","center":[1,1,3.3],"size":[2.8,2.8,3.2],"material":"leaf","sides":7,"top":0.3}]}
```

`class` 决定用哪种工具采，和机器的类型同一套名字。`time` 是空手（或 `speed` 为 1 的工具）采一份要几个 tick，拿着工具时除以它的 `speed`。`yields` 是采一份进库存的东西，只能是以件计的资源。`level` 是要几级的工具，不写是 1。`hand` 写 `true` 时空手也算对。工具的种类或等级不对时要 10 倍时间，什么也采不到。`size` 是占地和高度，不写是一格：前两项是向东、向南占几格（1 到 4），这些格都不能建造，点哪一格都是采它；第三项是高度（1 到 8），可以比世界的层数多，世界里有的那几层同样不能建造。`parts` 是造型，写法和机器的自定义零件一样，落在 `size` 之内，1 到 32 个零件。资源点放在哪由场景决定：场景顶层写 `"spots":[[1860,"base:tree"]]`，每项是格号和资源点 ID，格号是占地西北角那一格，算法和 `fixtures` 一样。资源点之间不能重叠，也不能伸出地图。场景还可以写 `"seed":0`，现在只是存起来。

岩体是一种特殊的资源点，山由它一格一格连成（[ADR-0016](../decisions/0016-flat-ground-floors-and-rock-cells.md)）：

```json
{"id":"base:cliff","name":"山岩","class":"stone","time":80,"yields":{"base:stone":2},"rock":true}
```

写了 `"rock":true` 的资源点占满一格，`size` 只能是一格，不写 `parts`（外形由客户端统一画），可以用 `tint` 换石色。它采一次就没了，空出来的格子可以建造；六面都被岩体封住时看不见也采不了。

数据包顶层的 `floors` 是地板的种类：

```json
{"id":"base:floor_water","name":"水面","look":"water","solid":false}
```

`look` 是画法，客户端认 `grass`、`dirt`、`sand`、`rock`、`water`，别的名字画成一片灰；`tint` 可以换掉画法的底色。`solid` 不写是实地；写 `false` 时第一层不能在它上面建东西，画面上按水面处理（分深浅、有波纹）。机器写 `"floor":"base:floor_water"` 表示第一层的占地至少要有一格落在这种地板上，那几格也因此能落在不是实地的地板上；默认包只有补水泵这么写。地板的 ID 和资源、机器在同一个名字空间里，不能重名。

场景用两张文字地图给地面和山，行数等于地图的南北长，每行的字符数等于东西宽，从北到南、从西到东：

```json
"floor":{"legend":{".":"base:floor_grass","~":"base:floor_water"},"rows":["..~~..","..~~.."]},
"relief":{"legend":{".":[],"2":["base:cliff","base:cliff"]},"rows":["2.....","22...."]}
```

`floor` 的每个字符是一种地板。`relief` 的每个字符是一柱岩体，从第一层往上列，可以是空的，不能比世界的层数多（层数按上面「世界的高度」算）；它只在新开世界时展开，读档时以存档里剩下的岩体为准。两样都可以不写：没有 `floor` 的场景不查地面规则，画面是方砖地面。

网址不带参数读 `public/start.json`，带 `?world=名字` 读 `public/名字.json`。再带 `?creative` 时客户端给带库存的场景加上 `"creative":true`，进创造模式，数据包里的新物品会自动出现在创造物品栏里，适合试新内容。没有 `cases` 的场景不跑 M0 实验，顶栏的「产线实验」按钮收起。规则见[模拟核心](../architecture/sim-core.md#工厂库存与造价)。

开局地图保留手绘水格、树木和河滩采集点。矿脉和石堆由 `veins` 中的露头坐标指定，每对坐标是占地的西北角，首点供开局路线测试使用。在 `scripts/terrain.js` 里调整山脊（`peaks`，每座最后一项是峰高的层数，石山按它从山脚一层收到峰顶）、砂岩（`hills`）、坡脚沙堆（`fans`）、碎石滩（`talus`）和小径折点（`trails`），然后在仓库根目录运行 `node scripts/terrain.js`。脚本会覆盖 `public/start.json` 的陆地、岩柱和上述矿点。生成只在开发时执行。矿点仅占位，不决定地面种类。砂岩和山岩都用镐采，耗时和产出相同，山岩要 2 级（青铜）以上的镐。

打开 `?showcase&pose=.46,.85,.54,33,32` 可在开局地图上试摆设备。这个预览免材料，在林缘和矿区之间放了工作台、石炉、青铜锅炉、蒸汽锻锤、研磨机和木箱，存档与普通开局分开。调整试摆位置见 `src/lab.js`。

默认包从原始期到第一台低压设备的内容按材料、零件、组件、机器四层排，清单和数值见[游戏设计草案](../design/game-design.md)第 2 节「配方体系」，都是暂定的，试玩后再调。低压设备自己的加工配方还没有重排。原生测试 `route.rs` 从数据包里读造价和配方，自己倒推每样东西怎么做，改数值一般不用改它；改了物品 ID、资源点的位置或产线的摆法才要改。

## 固定舱位

包顶层可增加 `hatches` 数组。下面是一种输出总线和一台带两个舱位的机器，假设已注册物品 `demo:plate`。

```json
{
  "hatches":[{"id":"demo:bus","name":"输出总线","carries":"item","mode":"out","rate":10}],
  "machines":[{
    "id":"demo:large","name":"大型压板机","type":"press",
    "size":[2,2,2],"slots":{"demo:plate":100},
    "sockets":[
      {"cell":[1,0,0],"face":"east","accepts":["demo:bus"],"resource":"demo:plate"},
      {"cell":[1,0,1],"face":"up","hatch":"demo:bus","resource":"demo:plate"}
    ]
  }]
}
```

- `carries` 与管道一致，`mode` 只取 `in` 或 `out`，`rate` 为正整数。舱室 ID 与其他定义共用命名空间。
- `sockets` 与 `ports` 互斥，即使写空数组也算声明。省略 `sockets` 才能自由配置外表面。管道不能声明舱位。
- `accepts` 限定舱室 ID，省略时不限定 ID。写了 `hatch` 就自带且锁定，必须满足允许列表。引用必须存在。
- `resource` 需有库存槽，单位必须匹配自带舱室和明确列出的可选舱室。没有限定 ID 时，安装也会校验单位。省略资源时按舱室方向从当前配方的输入或输出中取 ID 最小、单位匹配的资源，找不到时留空。安装后可改同单位资源、降低速率或清空配置，方向固定。

## 注意

`public/` 里的默认数值是测试的回归基准。改了 `base` 的数值，先看[测试](../operations/testing.md)的「依赖默认数值的断言」。

## 相关文档

- [添加单格模型](machine-model.md)
- [模拟核心](../architecture/sim-core.md)
- 设计草案第 9 节「Mod 协议与内容制作」：[游戏设计草案](../design/game-design.md#mods)
