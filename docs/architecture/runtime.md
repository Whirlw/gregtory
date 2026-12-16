# 运行时与协议

> 目的：说明 WASM 怎么被调用、Worker 怎么步进、客户端协议 v1 的规矩。
> 适用读者：改 Worker、协议或 WASM 接口的开发者。
> 前置条件：读过[架构总览](README.md)。
> 最后更新：2026-12-16

## runtime-wasm

`crates/runtime-wasm` 是很薄的 cdylib，输入输出缓冲区放在 thread-local。调用顺序：

1. JS 调 `reserve(len)`，把 JSON 写到返回的指针。
2. 调 `dispatch`、`experiment`、`live` 之一，得到输出长度。
3. 按长度读 `output()`。

指针在下一次调用后失效，不要跨调用持有。

## Worker

`src/runtime/worker.js` 持有 WASM 实例。每 200 ms 把到期的 Tick（20 Tick/秒 × 倍速，最多补算 1 秒）合成一次 `step` 调用，并发回状态。

## 客户端协议 v1

`src/runtime/client.js`：

- 同一时间只允许一个未完成请求，忙时 `send` 返回 false，调用方提示「等待上次操作完成」。
- 每个请求带序号和 `base` 版本。遇到 `stale` 或版本错位时用 `snapshot` 重新同步。
- `select` 和 `speed` 不受忙碌限制。

将来加入远程端时，仍需服务端幂等、会话和权限检查。

## 实时模拟请求与响应

以下 JSON 是 Worker 转发给 `live` 的命令，省略协议外层的序号。格为世界线性索引，六面数组和面编号 0 到 5 依次对应东、南、西、北、上、下。

### 建拆与同步

- `{"op":"edit","base":0,"edits":[[0,1,0,1],[2,2,4]]}` 的每项为 `[锚点格,机器编号,连接,朝向]`。朝向为俯视顺时针旋转的直角数，可省略，缺省 0。编号 0 表示拆除，连接和朝向都填 0。机器编号按注册表 ID 升序从 1 开始。
- `snapshot`、`edit`、`undo` 返回的 `edits` 只列锚点，朝向 0 总是三元组，非零才写第四项。客户端用转向后的尺寸展开占地，拆除时依据原占地清理各格缓存。
- `live` 初始化从包生成尺寸和管道表。仅使用低层 `dispatch` 时，`init` 可传 `sizes`（按编号从 1 排列的尺寸数组）和 `pipes`（管道编号列表），缺省按全部单格、无管道约束处理。

### 查询与配置

- `{"op":"step","ticks":0,"index":21,"monitor":16}` 返回状态。任选占地格，`index` 回显选中格，`anchor` 指向整机，`rot` 为朝向。监控目标独立解析，`monitorAnchor` 是其锚点，`inventory` 仍为资源 ID 到数量的映射。每过一个汇总窗口（20 Tick），状态里多一项 `flows`：最近 4 秒有物流的管道，`[格, 编码, …]` 的扁平数组，格式见[模拟核心](sim-core.md#物流状态)；其余的 `step` 响应不带这一项，客户端沿用上一份。同一拍还带 `busy`：正在开工的机器的锚点格列表，给声音用。`stop` 也接受任意占地格，返回 `{"stopped":true,"anchor":0}` 表示切换成功，实际停机状态看下一次状态响应。
- `{"op":"port","index":1,"face":0,"config":{"resource":"demo:plate","mode":2,"rate":5}}` 指定转向后的世界格和面。`mode` 为 1 输入、2 输出、3 双向。`config` 里不写 `resource` 就是通用物品口，状态里这个端口也没有 `resource`。`config:null` 清空端口，保留舱室。改配置会清零端口额度。
- `{"op":"hatch","index":1,"face":0,"hatch":"demo:bus"}` 安装或更换舱室，`"hatch":null` 拆下。与 `port` 一样，成功返回带 `anchor` 和 `configured:true` 的局部更新，`edits:[]`，`base` 与 `version` 相同，撤销历史不变。
- 状态的 `sockets` 按格和面排序。每项含 `cell`、`face`、`accepts`（ID 数组或 null，null 表示不限定 ID）、`hatch`（当前 ID 或 null）和 `builtin`（是否自带）。无舱位时为空数组。

### 工厂库存

只在场景带 `stock` 时有，规则见[模拟核心](sim-core.md#工厂库存与造价)。

- 状态响应、`snapshot`/`edit` 的结果、`port` 和 `hatch` 的局部更新都多一项 `stock`：资源 ID 到数量的映射，数量为 0 的不列。同时多一项 `tools`：工具的资源 ID 到各把剩余耐久的数组，最旧的在前。沙盒里没有这两项。
- `edit` 和 `hatch` 可带 `"tool":"base:bronze_wrench"`，表示手里拿着哪种工具；有库存时拆除和拆、换舱室必须带。这次操作用坏了工具时，结果多一项 `"broke":"base:bronze_wrench"`。
- 有库存时 `undo` 返回 `history`。
- `{"op":"craft","craft":"base:craft_flint_axe","count":5}` 把手工合成排进队列，不写 `count` 是 1；`{"op":"cancel","at":0}` 取消队列里的第几个订单。两者都返回 `{"crafting":true,"stock":{…},"tools":{…},"queue":[…],"wait":null}`，不推进版本。状态响应也带 `queue` 和 `wait`：`queue` 的每项是 `{"craft":"…","count":3,"left":40}`，`left` 是当前这件还剩几个 tick；还有料要等前面的订单做出来时多一项 `owed`，是每种原料还欠几件。一次 `craft` 可能排进好几个订单：缺的中间产物排在前面。
- `{"op":"gather","index":1860,"tool":"base:flint_axe"}` 开始采一个资源点，空手时不写 `tool`。返回 `{"gathering":{"cell":1860,"tool":"base:flint_axe","time":20,"left":20}}`，不推进版本。工具不对时多一项 `"waste":true`：要 10 倍时间，什么也采不到。状态响应也带 `gathering`，没在采时为 null。采完的那次 `step` 响应多一项 `harvest`：`{"spot":"base:tree","cell":1860}`，用坏了工具时加 `broke`，白费时加 `waste`，这一份作废时加 `error`（`full` 或 `tool`）。
- 状态响应和 `snapshot` 多一项 `seen`：进过工厂库存的物品 ID 列表，得到过的工具另记种类 ID（如 `base:hammer`），客户端据此决定合成窗口显示什么。还多一项 `quests`：完成了的任务 ID 列表。
- `{"op":"deliver","quest":"mod:gate"}` 交付一个任务，返回和 `craft` 一样的回执，多一项 `quests`。不推进版本。
- `snapshot`（含 `init` 的结果）多一项 `spots`：每个资源点的 `[格, 资源点 ID]`。资源点不会变，局部更新里没有这一项。
- `{"op":"take","index":21,"resource":"base:plate","amount":5}` 把机器里的物品取到工厂库存，`put` 反过来。`index` 可以是任意占地格。不写 `amount` 表示能搬多少搬多少。返回 `{"moved":5,"anchor":0,"stock":{…}}`，`moved` 可以是 0。不推进版本，不进撤销历史。
- `{"op":"give","resource":"base:plate","amount":64}` 在创造模式里凭空放进工厂库存，放不下时放到满为止，一件也放不下返回 `full`；`void` 反过来清掉，不写 `amount` 表示全部。返回和 `craft` 一样的库存、工具和队列。

### 多格示例

地图尺寸 `[4,4,2]`，一台 2×2×2 机器占用 0、1、4、5、16、17、20、21。格 2 的物品管向西打开。在格 1 东面装输出总线后，查询格 21 得到下列状态字段。单格设备仍用六项 `ports` 和单值 `mask`。多格设备的 `mask` 是锚点掩码，`masks` 为全部占地格的 `[格,掩码]`，`ports` 为 `[格,六面数组]` 的列表。内部面与空端口均为 null。

```json
{
  "index":21,"anchor":0,"rot":0,"mask":0,
  "sockets":[{"cell":1,"face":0,"accepts":["demo:bus"],"hatch":"demo:bus","builtin":false}],
  "masks":[[0,0],[1,1],[4,0],[5,0],[16,0],[17,0],[20,0],[21,0]],
  "ports":[
    [0,[null,null,null,null,null,null]],
    [1,[{"resource":"demo:plate","mode":2,"rate":10,"credit":0},null,null,null,null,null]],
    [4,[null,null,null,null,null,null]],
    [5,[null,null,null,null,null,null]],
    [16,[null,null,null,null,null,null]],
    [17,[null,null,null,null,null,null]],
    [20,[null,null,null,null,null,null]],
    [21,[null,null,null,null,null,null]]
  ]
}
```

局部更新的 `ports` 对受影响的非管道机器逐格分组，单格也包一层格号。本例与上面的 `ports` 完全相同，下面只列其余字段。`masks` 还覆盖邻格和清空的格。`hatches` 只列声明了舱位的机器的受影响格，每格六项为舱室 ID 或 null，即使端口清空也能画出舱室。

```json
{
  "size":[4,4,2],"anchor":0,"configured":true,"base":1,"version":1,
  "undo":true,"visited":16,"edits":[],
  "masks":[[0,0],[1,1],[2,4],[4,0],[5,0],[6,0],[8,0],[9,0],
           [16,0],[17,0],[18,0],[20,0],[21,0],[22,0],[24,0],[25,0]],
  "hatches":[
    [0,[null,null,null,null,null,null]],
    [1,["demo:bus",null,null,null,null,null]],
    [4,[null,null,null,null,null,null]],
    [5,[null,null,null,null,null,null]],
    [16,[null,null,null,null,null,null]],
    [17,[null,null,null,null,null,null]],
    [20,[null,null,null,null,null,null]],
    [21,[null,null,null,null,null,null]]
  ]
}
```

### 错误码

失败返回 `{"error":"代码"}`。客户端适配时需补前三项的中文提示。

| 代码 | 含义 |
| --- | --- |
| `anchor` | 拆除必须指定机器锚点 |
| `rot` | 朝向超出 0 到 3，或管道、拆除带了非零朝向 |
| `socket` | 没有舱位、自带舱室锁定、舱室不存在或不适配 |
| `port` | 内部面、未安装舱室或端口配置不合法 |
| `bounds` / `occupied` | 占地越界或与现有格、批内其他编辑重叠 |
| `spot` | 占地碰到资源点；采集的格上没有资源点；场景的资源点不合法 |
| `gather` | 沙盒里采集 |
| `quest` | 任务没开启、已经完成或不是交付任务 |
| `locked` | 要造、装或排的东西还没解锁：材料一样都没进过库存，或者门槛物品没有全进过 |
| `save` | 存档的占地、朝向、舱室、端口或内容指纹不合法，或者存档和场景一个有库存一个没有 |
| `cost` | 工厂库存不够付这次建造或装舱室 |
| `full` | 退回的材料在工厂库存里放不下，这次拆除或拆舱室不执行 |
| `tool` | 有库存时拆除或拆舱室没带工具、库存里没有这种工具，或者它对付不了被拆的东西；排手工合成时库存里没有配方要的工具；采集时库存里没有手里那把工具 |
| `craft` | 没有这个手工配方，或者场景没有库存 |
| `creative` | 不是创造模式的世界里凭空拿取或放回物品，或者没有这种物品、它不以件计 |
| `queue` | 合成队列满了、件数是 0 或超过一个订单的上限，或者要取消的订单不存在 |
| `station` | 手工配方要的工位不在地图上 |
| `carry` | 手动取放的目标不是机器、没有这种资源的槽、资源不是以件计或是工具，或者场景没有库存 |
| `inventory` | 场景的初始库存里有不存在或不以件计的资源，或者超出了格数 |

## M0 实验

`src/lab.js` 读 `pack.json`、`mods/*.json` 和场景（默认 `start.json`，网址带 `?world=名字` 时读 `public/名字.json`；带 `?creative` 且场景有库存时给它加上 `creative`），在一次性 Worker 里跑 M0 实验，并返回启动实时视图所需的注册表。场景没有 `cases` 时 `experiment` 不跑实验，只返回注册表和空的报告列表。

## 相关文档

- [模拟核心](sim-core.md)
- [客户端](client.md)
