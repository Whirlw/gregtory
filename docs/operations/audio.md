# 声音素材

> 目的：加背景音乐和音效：素材从哪来、授权允许什么、文件放哪、怎么登记，以及还缺哪些。
> 适用读者：做音乐、挑音效、改提示音的人。
> 前置条件：能跑开发服务，见[环境与运行](../getting-started/build-and-run.md)。
> 最后更新：2026-12-15

## 三个来源

为什么这样分、各自的限制见 [ADR-0018](../decisions/0018-sound-sources-and-mix.md)。

| 用在哪 | 来源 | 现状 |
| --- | --- | --- |
| 界面和操作的提示音 | [uisfx](https://github.com/romainsimon/uisfx) 的 `mechanical` 音色包 | 已接上 |
| 背景音乐 | Suno 付费会员期内生成并下载 | 播放已做好，还没有曲子 |
| 采集、机器运转、环境声 | [Sonniss GDC 素材包](https://sonniss.com/gameaudiogdc/) | 还没接，等素材 |

## 文件和登记

声音都在 `public/audio`，登记在 `audio.json`，改完刷新页面就生效：

```json
{
 "cues":{"place":{"file":"ui/snap.mp3","volume":0.8,"vary":0.06,"gap":30}},
 "music":[{"file":"music/first-light.mp3","name":"晨雾"}]
}
```

- `cues` 的键是游戏里发生的事（`place` 是摆下东西，`blocked` 是做不成），由 `src/main.js` 触发；换声音只改 `file`，不动代码。`volume` 是 0 到 1；`vary` 是每次音高随机差多少；`gap` 是同一个提示最短隔多少毫秒。
- `music` 每项一个文件和面板上显示的曲名。游戏随机挑一首放完，安静一到两分钟再放下一首，不和上一首重复。
- 一律用 mp3：旧一些的 iPhone 解不了 ogg。文件名用小写英文和短横线。
- 桌面版把整个 `dist/` 嵌进 exe，音乐多大它就大多少。一首控制在 5 MB 以内。

### 换一套界面音效

uisfx 有十二个音色包，每个提示都有，可以先在 [uisfx.com](https://uisfx.com) 试听：

```powershell
npm run sfx -- studio
```

它按 `audio.json` 里 `ui/` 开头的文件名，从对应的音色包重新拷一遍，缺省是 `mechanical`。要用别的提示时先改 `audio.json` 再跑。

## 用 Suno 做背景音乐

要在会员到期前做完两件事：**生成**和**下载**。付费期内生成并下载的曲子，商用权在会员到期后仍然有效；免费档生成的不能用，之后再开会员也不会补授权。下载有月度额度（Pro 每月 20 首，Premier 每月 60 首，不累积），所以先在网页上听，挑中了再下。同一首再下别的格式不另算，mp3 和 WAV 都下：mp3 放进游戏，WAV 自己留底。条款会变，动手前看一眼[官方说明](https://help.suno.com/en/articles/9601665)。

用自定义模式，把下面的风格填进 Style，Exclude（在 Advanced Options 里）统一填：

```text
vocals, choir, rap, EDM drop, trap hi-hats, epic trailer drums, distorted guitar, chiptune lead
```

六首够第一版用。共同的要求是稀、慢、不抢戏：一局要玩几小时，旋律越抓耳越容易烦。每首 3 到 4 分钟，结尾自然收掉，不要求无缝循环。

| 曲名 | 文件名 | 画面 | Style |
| --- | --- | --- | --- |
| 晨雾 | `first-light` | 空手开局，林子和河边 | `instrumental ambient folk for a calm building game, felt piano, soft nylon guitar, distant woodwind, light tape hiss, 70 bpm, sparse, warm, hopeful, lots of silence between phrases, gentle fade out` |
| 石与火 | `stone-and-fire` | 工作台、石炉，第一块青铜 | `instrumental organic ambient, kalimba, wooden mallets, hand percussion played on stone and wood, low clarinet, warm upright bass, 78 bpm, patient, earthy, minimal melody, fade out` |
| 汽笛 | `first-steam` | 锅炉点火，蒸汽管铺开 | `instrumental cozy industrial, soft pump organ, muted brass, brushed drums, rhythmic steam and piston textures used as light percussion, 84 bpm, steady, curious, warm analog, fade out` |
| 青铜流水线 | `bronze-line` | 研磨、熔炉、合金、锻锤连成线 | `instrumental minimalism, interlocking marimba and vibraphone patterns, plucked double bass, quiet clockwork percussion, 92 bpm, hypnotic, focused, optimistic, slowly evolving, fade out` |
| 炉火通明 | `blast-furnace` | 焦炉、土高炉，炼钢 | `instrumental slow industrial ambient, deep warm drones, bowed metal, low cello, sparse anvil-like hits far away, 66 bpm, weighty, glowing, night shift mood, not scary, fade out` |
| 低压 | `low-voltage` | 第一台电机转起来 | `instrumental downtempo electronic, soft analog synth arpeggio, rhodes, round sub bass, subtle electrical hum textures, crisp light drums, 88 bpm, clean, forward-looking, calm focus, fade out` |

挑的时候戴耳机听三件事：有没有人声残留，有没有突然变响的段落，开着它干活十分钟烦不烦。

## 从 Sonniss 挑音效

素材包只能整包下，每年 10 到 50 GB，下载站有人机验证，要自己在浏览器里下。按曲目表挑过，最对口的是 **GDC 2017**（9 个分包，共约 19 GB），够做第一版：

| 要的声音 | GDC 2017 里的候选（库名：文件） |
| --- | --- |
| 砍树、放木头 | Wood Impacts and Debris：`Impacts Hard`、`Impacts Soft - Short, Crack`、`Drop Soft - Single Plank` |
| 采石、采矿 | Rock, Brick and Dirt Part 02：`Hit Rock into Gravel`、`Rock Hit and Bounce Dirt`、`Crumbling Rock Slide` |
| 工作台、锻锤 | The Blacksmith：`Metal_Plate_Hit`；MEDIEVAL, Smithy：`Anvil hits` |
| 石炉、焦炉、高炉 | MEDIEVAL, Smithy：`Bellows - Fire, oven accent` |
| 研磨机、粉碎机 | Cement Factory：`Engine and Rock Rattle Hard`、`Drone Bass Front Belt Rattle`、`Drone Bass Squeaky Cog Close` |
| 锅炉、蒸汽 | Scene Shop Tool Box：`Compressed Air 06 Hiss and Spurt`；MECHANISM：`Designed Mega Steam Lever` |
| 压板机、组装机 | Hydraulics & Pneumatics Library：`Machine_2`、`Machine_6` |
| 泵、低压设备 | Hvac Elements：`Pressure pump … Loop`；Hums Light Machines：`electric_hum_buzz` |

河水、鸟叫和大型厂房声 2017 年不多。**GDC 2021 到 2023** 那一包（14 个分包，约 39 GB）里有 Streams and Rivers、Forest, Daytime、Industrial, Ironworks、Industrial gas boiler room，想要环境声再下它。曲目表没写哪个文件在哪个分包里。

规矩：

- 下载的压缩包和原始 wav 放在项目外面，不进仓库。进仓库的只有剪好、转成 mp3 的那几条，放 `public/audio/world`。
- 授权允许在游戏里用、可商用、不用署名，但**不允许把音效本身拿去分发**，改过的也算。仓库现在没有公开；要公开之前，先把 `public/audio/world` 移出去。
- 不能拿去训练 AI。

## 相关文档

- [ADR-0018：声音的来源和混音](../decisions/0018-sound-sources-and-mix.md)
- [客户端](../architecture/client.md)
- [美术与界面约定](../reference/art-style.md#来源与许可)
