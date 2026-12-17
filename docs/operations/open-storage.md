# 开放世界的存储测试与探针

> 目的：说明存储后端的接口、怎么注入故障、怎么在真实设备上探测 IndexedDB，以及测到的结果和固定命令轨迹的格式。
> 适用读者：写提交协议、恢复逻辑和新世界核心的开发者。
> 前置条件：读过[无限世界与无感存档](../design/infinite-world.md)第 3、5、9 节；跑浏览器部分需要本机 Chrome。
> 最后更新：2026-12-17

## 命令

| 命令 | 做什么 | 时长 |
| --- | --- | --- |
| `node scripts/store.js node` | 哈希向量、内存后端的一致性测试、故障注入，提交、压实和回收的断点表、写者切换、损坏表、世界目录、导出文件、随机交错和长跑 | 约 1 分半 |
| `node scripts/store.js browser` | 本机 Chrome 里对真实 IndexedDB 跑同一套一致性测试（页面和 Worker 各一遍），触发真实的配额不足和连接断开，再用真实的存储 Worker 提交、压实、回收和接管 | 约 10 秒 |
| `node scripts/open.js` | 真实 WASM 上的保存、恢复、留档、导出导入、世界静止，加上本机 Chrome。`node`、`browser` 只跑一半 | 约 1 分半，另加构建 |
| `node scripts/probe.js chrome` | 量提交耗时、持久性模式和存储能力，再反复强杀 Chrome、重开核对。`--quick` 减少次数 | 约 10 分钟 |
| `node scripts/probe.js desktop` | 同上，目标是 `release/` 里的桌面版。会弹出二十多次游戏窗口 | 约 10 分钟 |
| `node scripts/probe.js phone` | 安卓手机上的 Chrome，只量耗时和能力，不强杀 | 视手机而定 |
| `node scripts/core.js test -p sim-core --lib open::hash` | 哈希和摘要的 Rust 一侧 | — |

都不用先构建，不碰 5180 端口。`open*.js` 自己构建 WASM；设 `OPEN_BUILT=1` 就直接用 `target/` 里现成的，设 `OPEN_WASM` 为文件路径就用那一个。`store.js` 和 `open.js` 把几组测试放在各自的进程里同时跑，核少的机器会慢一些。`open.js` 的浏览器部分会在 5198 端口上临时监听本机的局域网地址，防火墙可能弹窗；没有局域网时这一段跳过，并打印出来。探针的 Chrome 和桌面版用临时文件夹当用户目录，只杀自己起的进程，跑完删掉。桌面版的数据目录靠改 `LOCALAPPDATA` 挪走，碰不到玩家的存档。

## 后端接口

两个实现：`src/runtime/store/idb.js`（浏览器）和 `memory.js`（node 测试）。完整的约定写在 `src/runtime/store/backend.js` 开头，这里只讲容易用错的地方。

```js
import {open} from './idb.js'
const db=await open('库名',['heads','blobs'],{version:1,onversionchange,onclose})
const seq=await db.tx(['heads','blobs'],'readwrite',async t=>{
 const head=await t.get('heads',[world,0])
 if(head.seq!==prev)throw Error('stale')
 for(const [no,page] of pages.entries())t.add('blobs',[world,job,no],page)
 t.put('heads',[world,0],next)
 return next.seq
},{durability:'strict'})
```

- **以 `tx` 兑现为确认点**，它对应 IndexedDB 事务的 `complete`。单条 `put` 兑现不算保存成功。
- **回调里只能等 `t` 的方法。** 没有未完成的请求时浏览器会自己提交事务，所以哈希、编码、消息和别的事务都要放在外面。等了就失败，原因是 `TransactionInactiveError`：事务还开着就回滚，报 `abort`；已经自己提交掉的报 `unknown`。内存后端在同样的时刻失活和提交，这类错误在 node 里就会出现。
- 回调抛错，或者任何一次请求失败（包括 `add` 撞键、值不能克隆、没有等它的那些），整个事务回滚。在回调里接住错误也不能继续。
- 写入不用逐条 `await`，一次发出去更快。
- 键是字符串、数字或它们的数组。`scan`、`keys`、`clear` 的范围可以给前缀：字符串 `'a/'`，数组 `[world,job]`。

失败都是 `StoreError`，`reason` 说明库里现在是什么样，`cause` 是原来的错：

| `reason` | 含义 | 上层该做什么 |
| --- | --- | --- |
| `abort` | 没有写进去。回调抛的错在 `cause` 里 | 按 `cause` 处理，可以原样重试 |
| `quota` | 空间不足，没有写进去 | 清理后重试 |
| `closed` | 连接已关，没有写进去 | 重新打开 |
| `blocked` | 升级或删库被别的连接挡着 | 提示关闭旧窗口，等 `e.free` 兑现再打开 |
| `unknown` | 不知道写进去没有 | 重新读提交头再判断 |

IndexedDB 规范说触发 `abort` 事件就是没写进去。已经要求提交之后才冒出来的磁盘错误和连接断开仍归为 `unknown`，因为浏览器可能在落盘之后才出错，多读一次头的代价很小。

`blocked` 之后请求还排在浏览器的队列里，同名的新 `open` 会一直等到它做完，所以要先等 `e.free`。旧窗口没传 `onversionchange` 时自动关连接，一般不会走到这一步。

## 故障注入

`memory.js` 里 `Disk` 是一块盘，`disk.client()` 是盘上的一个进程，有和 `idb.js` 相同的 `open`、`drop`。一块盘可以有几个进程，用来测多窗口。

每次读、写、提交和送达提交结果之前各是一个断点，种类是 `read`、`write`、`commit`、`ack`，走过的记在 `client.points`。只读事务没有 `commit` 和 `ack`。

```js
const f=client.fault({on:'commit',n:2,how:'kill'})  // 从现在起第 2 次提交前被杀
```

| `how` | 落在哪 | 调用方看到 | 盘上 |
| --- | --- | --- | --- |
| `abort` | 读、写、提交 | `abort` | 没有写进去 |
| `quota` | 读、写、提交 | `quota` | 没有写进去 |
| `full` | 写、提交 | `quota` | 没有写进去，从这一刻起盘一直是满的，到 `disk.full=null` 为止 |
| `lost` | 提交 | `unknown` | 没有写进去 |
| `lost` | 回执 | `unknown` | **已经写进去** |
| `kill` | 任意 | 全部 `closed` | 停在那一刻，之后的操作不再生效 |
| `hold` | 任意 | 一直等着 | `f.release()` 之后继续，别的事务照走。用来造迟到的回执 |

`on` 也可以是种类数组或判断函数，如 `p=>p.kind==='write'&&p.store==='heads'`。`f.hit` 在触发时兑现。其他手段：

- `new Disk({quota:字节数})` 按实际占用拦截，`disk.quota` 可以中途改。
- `disk.full='write'` 或 `'commit'` 让盘从现在起一直满：前者在写请求上报，后者等到提交才报。真实的浏览器两种都会出现，连纯删除和覆写的事务、单条 `put` 也不例外，所以「回收能腾地方」「小事务写得进去」都不能当作前提。`disk.early` 为真时，`quota` 在放不下的那个请求上就报，不等提交。
- `new Disk({seed:7})` 按种子打乱并发事务的先后，同一种子同样的操作可以复现。范围重叠的事务仍按先后排队，同一条连接的回执仍按提交的先后送达。
- `disk.damage(库,仓库,键,旧值=>新值)` 改坏一条，不给函数就是丢掉。
- `disk.dump(库)` 看已提交的内容，`disk.copy()` 把它另存一块盘。
- 传一个什么都不做的 `onversionchange`，这条连接就会挡住升级。
- `db.lose()` 相当于浏览器强行断开连接。

**每个断点杀一次**用 `sweep`。它先不出事跑一遍数断点，再从同一份内容出发逐个断点重跑：

```js
import {sweep} from '../src/runtime/store/memory.js'
const points=await sweep(disk,async client=>{/* 打开、提交 */},async(client,point,{value,error},disk)=>{
 // client 是重新打开用的新进程：恢复，核对是不是完整的已提交前缀
},{how:'kill'})
```

操作本身要每次一样，否则断点对不上，`sweep` 会报错。`how` 换成 `lost`、`abort`、`quota`、`full` 再各跑一遍。

`scripts/store-window.js` 的 `opened(disk,air,选项)` 给出一个完整的窗口：存储服务加客户端。`solo:true` 时注入的 `kill` 只杀存储 Worker，客户端马上换一个接着来；不写就是整个窗口没了。

## 一致性测试怎么加

`scripts/store-suite.js` 的每一条在内存后端（先来后到加 7 个种子）和真实 IndexedDB（页面、Worker）上都跑。新增的行为先写在这里，两边都过才算数。只有内存后端才有的故障写在 `scripts/store.js`。

## 哈希和世界摘要

`crates/sim-core/src/open/hash.rs` 和 `src/runtime/store/hash.js` 是同一个算法，共用 `crates/sim-core/tests/data/open/hash.json` 的向量：`text` 是文本，`bytes` 是按长度生成的数据，`digest` 是记录集合。生成规则是 `x` 从长度开始，每字节先算 `x=x*1103515245+12345`（模 2³²），再取 `x>>>16` 的低 8 位。期望值由另写的参考实现算出，它通过了 SMHasher 对 x86 128 位的校验值 `0xB3ECE62A`。

编码规则（哈希的字节序、摘要里每条记录怎么拼）以[提交与恢复协议](../architecture/open-world-commit.md)第 2.2 节为准。`Digest` 要求键严格按字节序递增地喂，顺序不对就报 `order`；JS 的 `digest(记录)` 会自己排序。

## 实测结果

2026-12-16，i7-12700H，48 GB 内存，三星 980 NVMe，Windows 11。测的时候机器上还有编译任务在跑，长尾偏大。

| 目标 | 版本 | 一致性测试 | 生效的持久性 | 强杀 |
| --- | --- | --- | --- | --- |
| Windows Chrome（无头，独立用户目录） | 159.0.8154.59 | 页面、Worker 全过 | 请求什么就是什么 | strict、relaxed 各 10 次，共 1364 批。已确认的全在，没有半批 |
| 桌面版 WebView2（`Gregtory-debug.exe`） | 159.0.4402.55 | Worker 全过 | 请求什么就是什么 | strict、relaxed 各 10 次，共 849 批。已确认的全在，没有半批 |
| 安卓手机（Edge） | 141 | 未跑这一套 | 未查 | 未测，浏览器里有别的标签页。完整的游戏在上面存、压实、重开、导出导入都正常，见[开放世界的性能测量](open-bench.md#手机) |
| iOS | — | 未测 | 未测 | 未测，没有设备 |

强杀是在不停写入时随机挑一刻直接结束整棵进程树。40 次里有 9 次，重开后多出已经写进去、但没来得及确认的批，这就是 `unknown` 必须查提交头的情况。**进程被杀不等于断电**：系统缓存还在，所以 relaxed 也没有丢东西。断电、系统崩溃和系统清理数据没有测。

提交耗时，毫秒，p50 / p95 / p99，从发起事务到 `complete`。「间隔」是两批之间歇多久：250 毫秒接近玩家操作的合并窗口，「无」是一批接一批压满。每行 200 到 300 次，4 MB 的 100 次。

| 间隔 | 单批 | 页 | 提示 | Chrome | 桌面版 |
| --- | ---: | ---: | --- | ---: | ---: |
| 250 毫秒 | 64 KB | 4 KB | strict | 17.5 / 42.5 / 45.7 | 4.4 / 8.0 / 18.1 |
| 250 毫秒 | 64 KB | 4 KB | relaxed | 4.9 / 7.2 / 20.4 | 2.8 / 5.0 / 5.7 |
| 250 毫秒 | 256 KB | 64 KB | strict | 27.2 / 41.7 / 51.5 | 10.8 / 18.7 / 69.4 |
| 250 毫秒 | 256 KB | 64 KB | relaxed | 20.2 / 33.8 / 42.2 | 6.6 / 14.0 / 18.8 |
| 250 毫秒 | 1 MB | 256 KB | strict | 32.7 / 60.9 / 108.6 | 11.2 / 30.3 / 67.8 |
| 250 毫秒 | 1 MB | 256 KB | relaxed | 22.9 / 45.3 / 57.8 | 9.0 / 18.1 / 68.1 |
| 无 | 64 KB | 4 KB | strict | 1.8 / 3.1 / 5.7 | 2.5 / 4.3 / 16.0 |
| 无 | 64 KB | 64 KB | strict | 3.5 / 4.4 / 5.0 | 4.0 / 5.9 / 9.1 |
| 无 | 256 KB | 4 KB | strict | 5.4 / 6.8 / 8.9 | 5.8 / 9.5 / 36.8 |
| 无 | 256 KB | 64 KB | strict | 6.2 / 15.5 / 158.6 | 6.7 / 13.3 / 241.0 |
| 无 | 256 KB | 256 KB | strict | 3.9 / 4.7 / 104.7 | 4.3 / 7.9 / 16.2 |
| 无 | 1 MB | 4 KB | strict | 21.6 / 98.3 / 172.4 | 23.0 / 162.0 / 302.7 |
| 无 | 1 MB | 64 KB | strict | 21.7 / 131.7 / 321.1 | 15.8 / 37.6 / 427.2 |
| 无 | 1 MB | 256 KB | strict | 8.6 / 128.3 / 147.9 | 7.5 / 13.4 / 134.8 |
| 无 | 4 MB | 4 KB | strict | 80.3 / 495.7 / 870.5 | 96.4 / 454.7 / 573.6 |
| 无 | 4 MB | 64 KB | strict | 61.9 / 386.5 / 575.2 | 64.4 / 142.5 / 512.3 |
| 无 | 4 MB | 256 KB | strict | 21.6 / 187.3 / 214.5 | 23.1 / 37.4 / 405.4 |

压满时，页不小于 64 KB 的 relaxed 中位数是 strict 的四到八成。1 MB 以上用 4 KB 页时 relaxed 没有好处，长尾比 strict 还长（p95 最高约 2.7 秒）。

从结果得出的约束：

- **strict 可以用在每一批。** 按 250 毫秒的节奏写 1 MB，p99 在 110 毫秒以内，离每秒一批的预算很远。
- **大批量用大页。** 4 MB 切成 4 KB 页要 80 毫秒以上，切成 256 KB 页约 22 毫秒。同样的字节数，请求越多越慢，小记录要先打包成页。
- 压满时偶尔有超过 1 秒的长尾，所以提交不能挡住模拟，一批在途、一批合并的做法是必要的。
- `navigator.storage.persist()` 在两处都返回 `false`（没有用户操作、没有安装的页面），不能指望拿到持久化保证。
- `estimate()` 不能当作写入能否成功的判断：把配额改小之后它仍报原来的 10 GB，而写入已经以 `quota` 失败。用过 IndexedDB 之后再改配额，也不会马上拦住写入。
- 安全上下文、`navigator.locks` 和 Worker 里的 IndexedDB 在两处都可用。桌面版的源是 `http://game.localhost`，也算安全上下文。`persist()` 只能在页面里调，Worker 里没有。

还没有测的：iOS 全部，安卓上的这套一致性测试和持久性模式，桌面版跨版本升级和同时开两个窗口，隐私窗口，装成 PWA 之后的 `persist()`。

局域网地址打开的页面（HTTP，不是安全上下文），2026-12-17，同一台机器上的 Chrome 159：

| 能力 | 局域网 HTTP | 本机地址 |
| --- | --- | --- |
| IndexedDB、Worker、`CompressionStream`、`DecompressionStream` | 有 | 有 |
| `navigator.storage`、`navigator.locks`、选文件写入的窗口 | 没有 | 有 |

保存、导出、导入、取消、重开在两边都走得通。没有锁时打开世界靠频道询问，见[写权](../architecture/open-world-store.md#写权)。9.3 MB 的记录流压成约 190 KB，里面有很多相同的机器，真实的世界压不到这么小。手机浏览器没有测。

## 固定命令轨迹

`crates/sim-core/tests/data/open/trace.json` 是新世界实现逐条执行的固定输入，配套数据包是同一目录的 `pack.json`：矿石和板两种固体、水一种流体，仓库、水井、2×2 压机、两种管道，一条抽水配方和一条压板配方。

场景：在 (31,−1) 放跨四块的压机，经管道从料仓进料、向成品仓送货；在 (100000,100000) 再建一座转了 90 度的。途中拆断一段管，从上一层绕过，补回成环，撤销，重做，拆掉旁路；停机再开；给压机加一个直接贴着仓库的出口；两座都做完后核对库存；最后拆掉空料仓、撤销、再拆、在同一格重建，继续生产。`step` 合计 2000 Tick，其中两座都做完以后有 185 Tick 世界是[静止](../architecture/open-world.md#静止休眠和事件)的，不走，所以末尾的 Tick 是 1815。最后 500 Tick 仍在生产中。

顶层 `world.layers` 是层数，`world.player` 是开局时玩家手里的物品。世界没有地形，建造不扣料，拆除不要工具，撤销可用。`steps` 按顺序执行，`do` 是种类，`note` 只给人看：

| `do` | 字段 | 含义 |
| --- | --- | --- |
| `edit` | `set:[{at,id,rot,links}]` | 一批建拆，整体生效或整体不变。`at` 是占地西北下角 `[x,y,z]`。`id` 为 `null` 是拆除。同一种管道已经在那里时只改连接。`rot` 是顺时针转几次 90 度，只有机器写；`links` 是六位连接掩码，只有管道写 |
| `undo` | — | 撤销上一批成功的 `edit` |
| `port` | `at,face,config` | 改一个占地格的一面。`face` 是面的编号，`config` 为 `null` 是关掉，`mode` 是 1 进、2 出、3 双向 |
| `stop` | `at,stopped` | 停机或恢复。停机时手上这一批照做完 |
| `put`、`take` | `at,resource,amount,moved` | 玩家放进、取出机器，`moved` 是实际应当搬动的件数 |
| `step` | `ticks` | 推进若干 Tick，世界中途静止就停在那里 |
| `expect` | `player`，`stock:[{at:[格…],items}]` | 核对库存。一项列了几格时核对它们的合计 |

带 `"fails":true` 的命令必须被拒绝，而且世界不变，不限定错误文本。

`expect` 只写与物流相位无关的数字，换一种结算顺序也应当成立：两座都停在没有原料、没有在途的状态，分给两个成品仓的比例看轮转，所以只核对合计。中间各边界的逐项状态由新实现自己的参考运行给出，不写在轨迹里。

## 相关文档

- [测试](testing.md)
- [无限世界与无感存档](../design/infinite-world.md)
- [提交与恢复协议](../architecture/open-world-commit.md)
- [手机真机调试](phone.md)
- [桌面版](desktop.md)
