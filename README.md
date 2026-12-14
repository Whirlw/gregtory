# 分层工厂

正式入口使用 Three.js、Web Worker 和 Rust WASM。M1 提供 64 × 64 × 3 的实时建造沙盒。顶部「产线实验」是独立的 M0 对照，不受玩家建拆影响。

## 运行

Windows 上双击根目录的「开始游戏.cmd」即可：首次自动安装依赖，启动开发服务后用默认浏览器打开游戏。不打包，改了 src 或 public 刷新页面就生效。服务已在运行时只打开浏览器。关掉弹出的命令行窗口即停止服务。等价命令是 npm run play。

使用 Node 22.12+、Rust 1.90 和 wasm32-unknown-unknown 目标。已有项目本地 .tools 工具链时脚本自动选用，否则使用 PATH 上的 cargo。首次在其他环境安装时执行以下命令。

```sh
npm ci
rustup target add wasm32-unknown-unknown
npm run dev
```

打开 http://localhost:5180/ 。修改 Rust 后重启开发命令。生产构建执行 npm run build，使用 HTTP 在站点根目录托管 dist，确保 .wasm 以 application/wasm 发送。

### 手机真机调试（PWA）

开发服务（npm run dev、npm run play）每 3 秒查一次 adb 设备，给连上的安卓手机执行 adb reverse，手机上也直接打开 http://localhost:5180/ 。断线重连后会自动补上转发。无线调试的手机可以把地址设进环境变量 PHONE（如 192.168.1.20:5555），设备不在列表里时开发服务会自动 adb connect。为此开发服务只监听 127.0.0.1。

npm run phone -- [设备地址] 先 adb connect 到手机（USB 连接或只有一台设备时可省略地址），开发服务没在运行就启动它，再在手机默认浏览器打开 http://localhost:5180/ 。手机访问的是 localhost，浏览器视为安全上下文，可以从菜单安装成竖屏的独立应用（Chrome 或 Edge），来源固定，存档不丢。改代码后手机刷新即可，和桌面开发一样热更新。

- 需要本机有 adb，手机开启无线调试或 USB 调试。直接用局域网 IP 访问也能玩，但不是安全上下文，装不成 PWA，IP 变了存档也会丢。
- 安装后的应用用 standalone 显示，状态栏常驻，染成界面底色。不用 fullscreen：手机上划出状态栏后 Edge 会把页面压矮，状态栏收起后也不恢复，底部空出一条。Edge 安装的是普通快捷方式，显示方式和方向在安装时写死，改了清单要从桌面删掉重装。
- 清单是 public/manifest.webmanifest，图标由 npm run art 从图集的 press_front 生成到 public/art/icon-*.png。测试阶段不加 Service Worker，免得缓存旧构建。

### Windows 桌面版

npm run desktop 先构建 dist，再生成 release/分层工厂.exe。双击即在独立窗口里运行，不需要浏览器、Node 或 Rust。exe 内嵌整个 dist，用系统自带的 WebView2（Windows 11 自带，Windows 10 需装 WebView2 运行时）显示。F11 切换全屏，窗口位置和大小下次启动时恢复。

- 桌面版的外壳是 crates/desktop，用 wry 和 tao 写成，必须用 MSVC 工具链编译：GNU 工具链自带的 dlltool 缺汇编器，编不了它依赖的 windows 包。需要 Visual Studio 的 MSVC 生成工具和 Windows SDK。项目本地 .tools 已带 1.90 MSVC 工具链，脚本只在构建桌面版时切到它，输出放在 target/desktop。
- 页面地址固定为 http://game.localhost/ ，数据在 %LOCALAPPDATA%\分层工厂。本地存档和浏览器版互不相通。
- exe 在构建时嵌入 dist，改了 public 或 src 后要重跑 npm run desktop 才会更新。日常改玩法和界面用 npm run dev 在浏览器里测即可，两者跑的是同一份代码；只有窗口、全屏、图标和存档位置这类外壳行为需要在 exe 里测。
- node scripts/core.js desktop debug 生成 release/分层工厂-调试.exe，开着开发者工具（F12 或右键「检查」）、右键菜单和浏览器快捷键。它只重编外壳，不重建 dist，需要时先 npm run build。调试版和正式版共用同一个数据目录和存档。
- 不重编也能调试正式版：设环境变量 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 再启动 exe，在 Edge 打开 edge://inspect 连接，或用 Playwright 的 connectOverCDP 做自动化检查。
- 工作区默认成员不含桌面外壳，cargo test 和 clippy 不会编译它。

- npm test 运行原生测试、构建和 Chrome 集成测试。浏览器测试需要本机 Chrome。
- npm run bench 比较 100、1000、10000 台设备下的单格更新。Node 同线程测试包括 WASM、JSON 和 CPU 侧实例重建，预热 20 次再采样 200 次，不含 Worker 通信、GPU 或生产调度。
- M-1.html 保留三方案对照。使用 npm run prototype:build、prototype:test、prototype:bench 分别构建、验证和测量旧原型。

## 代码边界

- crates/sim-core 持有权威网格。线性索引为 x + 宽 × (y + 高 × z)，0 表示空格。每格另存一个六位的连接状态（东、南、西、北、上、下），只有管道使用。批量编辑的每一项是 [格, 编号, 连接]，先验证再提交，保留最近 64 批逆操作；编号不变、只改连接是原地改接。世界版本只在成功编辑或撤销后推进。
- crates/runtime-wasm 在单线程实例内复用输入输出缓冲。src/runtime 处理协议版本、请求序号、快照和增量。当前只允许一个未完成请求，版本错位时重新同步。未来加入远程端时仍需服务端幂等、会话和权限检查。
- src/render 按 16 × 16 × 1 区块合批，管道外形只取决于自己的连接状态，变更时刷新本格和上下紧挨的管道。模型形状仅作展示，全部共用一张贴图图集和一个材质。切层和镜头参数留在客户端。选中物品时当前层铺半透明网格板，下层透过它压暗可见（L1 贴着地面，只画网格线），上层默认不画，可用层级可见性按钮（V）显示。
- public/workshop.json 用稳定 ID 保存测试布局和连线。运行期数字编号仅在当前目录内有效，长期存档需要稳定内容 ID 和迁移表。

## M1 实时车间

- 默认每秒 20 Tick，可暂停或切换 1×、5×、20×。Worker 每 200 ms 集中处理到期步数。隐藏页面受浏览器节流，长时间挂起只补算最多一秒。顶部显示指定仓库的现有库存。
- 点击设备检查运行、库存、预留、缺料和堵塞。六面端口按东、南、西、北、上、下排列。可逐面设置资源、流向和每秒额度。上、下连接要求双方都开放对应方向。双向面收发共用额度。
- 从物品栏选中一个物品后，左上角出现模式按钮，当前层也铺上分层遮板。点击模式按钮或按 Tab 在修改、建造、破坏之间循环，图标和底色随模式变化。右键、Esc 或再点一次选中的格子取消选中，回到修改模式，模式按钮和遮板随之隐藏。模式按钮下面是撤销（Ctrl+Z）。右侧层级栏自上而下是眼睛按钮（V，切换当前层上方造物的可见性）、上升（E）、当前层图标（叠放的板，琥珀色是当前层）和下降（Q）。底部物品栏先排两种管道，再排设备，点格子即进入建造模式，数字键选前十格。建造和破坏模式下，悬停会显示待放置的半透明模型或待拆的红框。点哪里就选哪个物体：看得见、又不在分层遮板下面的设备和管道都能点，上方各层显示时也能直接点。鼠标扫过或手指划过的物体会短暂提亮；选中的物体换成彩色描边，物品管道橙色、流体管道蓝色、机器绿色。
- 管道只有流体管道和物品管道两种，不会自动和旁边的管道或机器相连。每格管道有六个方向的连接状态：两段管道要各自朝向对方打开才接通；管道朝机器打开，且那一面的端口运的是它能运的资源，才接上机器。
- 建造模式：选中机器时点击放置。选中管道时点击放一格不带连接的管道，或从起点按住拖出一条：先沿先拉动的方向走，再拐一次弯，途中按空格或右键在当前格加折点，滚轮、E / Q、PgUp / PgDn 或层级栏的上升、下降按钮换层。路径上每一格只朝前后两格打开连接，换层就是上下相连的竖管。路径经过已有的同种管道时在原连接上追加，两头可以落在机器上。松手时整批提交，途中压到别的东西则不建并提示位置。
- 修改模式：点设备查看并配置，点管道弹出连接圆盘。圆盘六个扇区是六个方向，上、下在正上和正下，四个水平方向按镜头里的朝向排在四个斜角，亮着的是已打开的连接。点扇区，或直接在管道上按住朝那个方向拖出去再松手，切换这一面。对面是同种管道时两头一起开合。触屏上点管道先选中，再点一次才弹出圆盘；从没选中的管道上划动是平移镜头，从选中的管道上划出去才切换连接。
- 破坏模式：点击拆除。未在铺管或拨圆盘时拖动是平移镜头，中键拖动和 WASD、方向键始终平移，右键拖动旋转。
- 撤销仅回退建拆，保留已发生的生产。禁止移除有库存或在制批次的设备。可先选本批后停机，再将剩余库存通过输出端口送走。
- 体验跨层铺管时，选择流体管道，在 L2 从 (32,32) 洗矿机上方的回水管按下并拖动。滚轮升到 L3，拉到 (37,32) 按空格，再经 (37,29) 拉到 (36,29)，滚轮降回 L2 后松手。绕过 (36,30) 的储能站，新建 10 格，两头的旧管各多开一个向上的连接。两种管道各只有一档流量（流体 4 L/秒，物品 8 件/秒），默认车间里没有被管道卡住的瓶颈，「主管限流」留在 M0 实验里看。
- 点击保存覆盖当前浏览器、当前站点的一个本地存档。刷新后手动读档。保存 Tick、稳定内容 ID、库存、加工进度、端口与额度。载入时重建预留和路径，清空建造历史。不兼容的内容指纹会被拒绝。存档暂不迁移。
- npm run bench:m1 在 Node 中执行 WASM，测量独立车间的四步模拟和单次管段拆除或撤销，含 JSON 编解码，不含浏览器消息、布局、GPU 和存盘。

### M1 连接与性能边界

Live 直接读取 nodes 与 fixtures，不使用 M0 的 links。机器可声明 ports 数组，每项包含 face（east/south/west/north/up/down）、mode（in/out/both）、resource 和 rate。配置资源须有对应槽位。新机器默认选择 ID 排序首个匹配配方。管道用 pipe 声明 carries（fluid 运以 ml 计量的资源，item 运其余资源）和 rate，不绑定具体资源：同一张管网里，输出端口只把资源送到同种资源的输入端口，经过的每一格共享额度。fixtures 的每一项是 [格, 机器 ID, 连接]，连接是六位掩码（东 1、南 2、西 4、北 8、上 16、下 32），机器填 0。相邻机器的端口相容时仍直接相连。所有连接的输出可主动推送，暂未区分被动附件。使用无限建材、充足电力，电站类设备只展示外观，暂无电缆。

拓扑变更（建拆或改接）先检查改动格与相邻六面，沿受影响的管道分量刷新端口路径。每个源面用广度优先树共享路径前缀，含环网络额外搜索一次旁路，不穷举所有路线。结算沿缓存扣减额度，基于期初库存和空间，轮换起点。大规模单一连通网仍需按源面搜索，耗时随受影响网的规模增长。当前没有多级优先级、通用最大流或严格等额公平保证。

## M0 固定地图

- npm run m0 运行无界面的原生 Rust 示例，输出四组 JSON 报告。首次编译后可直接运行 target/release/examples/m0.exe public，最后一个参数是内容根目录，非 Windows 去掉 .exe。
- npm run bench:m0 用 10、100、1000 份独立车间测量原生 Tick。预热 2400 步，再逐步计时 6000 步。使用最后一组工况，排除加载、报告、绘制与通信。
- npm test 包含原生边界条件、原生和 WASM 的完整实验报告比对、配方改动和桌面与触控模拟。默认数值是回归基准，有意调整平衡时同步审查断言。

20 Tick/秒，每 4 Tick 结算物流。每条固定连接单独累计额度，单位为件/秒或毫升/秒，最多存一秒。按 links 顺序分配，所以净水机优先于泵。可用量与可写空间取自周期开始，不能当场转发。启动批次时扣除全部原料并锁定全部产物空间，完成后一起入库。供电假定充足，只统计实际用能。每台机器每次只跑一种配方。

四个工况各自从初始地图开始，预热两分钟，再记录五分钟。报告 start 与 stock 是统计窗口两端库存，produced 与 consumed 是窗口内产出和投入，blocked 与 missing 是按首个原因累计的 Tick，先查输出空间再查缺料。moved 按 links 顺序记录运输总量。进入统计窗口时可能已有在制批次。

## 新增数据包

1. 复制 public/mods/demo.json 并换用自己的包名。文件名与 id 一致，api 为 1，requires 按包名声明直接依赖与精确版本。将包名加入 public/pack.json。默认包 base 同样经此入口注册。
2. resources 注册资源，unit 选 item 或 ml。可选 icon 指定物品图标（raw_ore、crushed、purified、plate、ingot、dust、gear、brick、pump、motor、arm、cell），tint 是图标的材料色；不写时固体用粉末、流体用储罐的灰色图标。machines 声明外观和 slots，每个资源独占一个容量。recipes 指定 machine、duration_ticks、energy_per_tick、inputs 和 outputs。数量是正整数。空输入可表示采集，空输出和同资源同时输入输出暂不支持。
3. 所有定义用 包名:本地名，限小写英文、数字、短横线和下划线。引用同包或直接依赖中的定义。注册顺序按依赖和 ID 决定。重复 ID、错误单位、槽位不足或无效模型会中止加载。
4. 在 public/workshop.json 的 nodes 增加实例，指定唯一 key、cell、machine、initial 和可选 recipe。links 指定 from、to、resource、rate，可增加 control 供 cases 的 rates 覆盖。fixtures 在 M0 只参与画面，在 M1 实际参与拓扑。新机器会自动加入物品栏，加入实验需摆到固定地图。
5. 本地开发服务刷新页面即读取新 JSON。已构建的预览服务读取 dist 中对应文件，更新 public 后可重新打包或同步 JSON，不用重新编译 Rust。没有运行时脚本、补丁系统或存档迁移。

## 添加单格模型

在机器定义中选用已有 type，或参考 public/mods/demo.json 用 parts 自定义几何。

- type 按功能选内置模型：miner、crusher、washer、press、kiln、assembler、crate、pump、tank、purifier、generator、transformer、station、battery，以及管道的 pipe。机器之间靠造型区分，不靠颜色。管道是格子正中的一个方块，朝打开的方向伸出同样粗细的管身；两种管道外形和贴图相同，流体管钢灰，物品管铜黄。
- tint 可省略。它保留给机器阶位，设置后只给底座加一圈该颜色的边。
- center 与 size 均按 x、y、高度排列。中心相对格底中心。水平范围为 −0.5 到 0.5，高度为 0 到 1。
- box 表示长方体，drum 表示竖直圆柱，圆柱前两个尺寸取相等的直径。每个模型允许 1 到 32 个零件。color 使用 #RRGGBB。texture 可选，填图集里的贴图名（见 scripts/art.js 的 tiles，如 steel、hull、drum_side、pipe_side、bricks、grate），颜色与贴图相乘，#ffffff 保留贴图原色；不写时用可染色的素面金属。
- 先检查四向轮廓、缩远后的辨识度及与邻格接缝。功能端口由 ports 单独声明，多格占用尚未接入。

## 美术资源

- 贴图取自 [GregTechRefreshed](https://github.com/ULSTICK/GregTechRefreshed)（MIT，Copyright (c) 2023 ULSTICK，提交 370725c）。用到的源文件原样放在 art/gtr，许可证在 art/gtr/LICENSE。
- npm run art 把 art/gtr 合成 public/art/atlas.png 和 src/render/atlas.json，两个产物都进仓库。要增减贴图时改 scripts/art.js 的清单；源文件不在 art/gtr 时，用 node scripts/art.js <GregTechRefreshed 检出目录> 先拷入再合成。每张贴图 16×16，动画条只取首帧，机器前脸由外壳和覆盖层预先叠好。
- 界面字体是[缝合像素字体](https://github.com/TakWolf/fusion-pixel-font) 12px 比例版（SIL OFL 1.1），文件和许可证在 public/fonts。界面和画布共用一张像素网格：src/pixel.js 把一个界面像素换算成整数个物理像素（约 2 个 CSS 像素），画布按同样的密度低分辨率渲染后最近邻放大。样式里的尺寸都以界面像素为单位，按 12px 字号和 4px 网格排版，元素靠边排列、不做居中，改样式时保持整数。
