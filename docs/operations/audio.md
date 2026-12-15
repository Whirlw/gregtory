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
| 背景音乐 | Suno 付费会员期内生成并下载 | 六首都已接上：「晨雾」「石与火」「汽笛」「青铜流水线」「炉火通明」「低压」 |
| 采集、机器运转、环境声 | [Sonniss GDC 素材包](https://sonniss.com/gameaudiogdc/) | 已接上 |

## 文件和登记

界面音效和音乐放在 `public/audio`，`world/` 开头的世界音效放在仓库外面，见[下一节](#配置音效文件夹)。全部登记在 `public/audio/audio.json`，改完刷新页面就生效：

```json
{
 "cues":{"place":{"file":"ui/snap.mp3","volume":0.8,"vary":0.06,"gap":30}},
 "world":{"pump":{"file":"world/pump.mp3","loop":8.20658,"volume":0.7,"machines":["base:pump"]}},
 "music":[{"file":"music/first-light.mp3","name":"晨雾"}]
}
```

- `cues` 的键是游戏里发生的事（`place` 是摆下东西，`blocked` 是做不成），由 `src/main.js` 触发；换声音只改 `file`，不动代码。`volume` 是 0 到 1；`vary` 是每次音高随机差多少；`gap` 是同一个提示最短隔多少毫秒。
- `world` 是一直循环的声音，怎么混见 [ADR-0019](../decisions/0019-world-sound-by-kind.md)。`machines` 列出哪些机器开工时出这种声音，`start` 是刚开工时另外响一下的提示；野外的不写 `machines`，写 `at`：`forest` 是林子，`high` 是高处，`river` 是水边。`loop` 是一圈的秒数，文件两头要各多带 0.15 秒绕回来的内容，这样 mp3 解码多出空白也接得上。
- `music` 每项一个文件和面板上显示的曲名。游戏随机挑一首放完，安静一到两分钟再放下一首，不和上一首重复。
- 一律用 mp3：旧一些的 iPhone 解不了 ogg。文件名用小写英文和短横线。
- 桌面版把整个 `dist/` 嵌进 exe，音乐多大它就大多少。一首控制在 5 MB 以内。

### 配置音效文件夹

采集、机器和野外的音效不在仓库里（[ADR-0020](../decisions/0020-world-sounds-outside-repo.md)），仓库里只有剪它们的脚本。第一次构建前做三步：

1. 在浏览器里打开 [Sonniss GDC 素材包](https://sonniss.com/gameaudiogdc/)，下载 **GDC 2017** 的第 1、3、4、5、6、7、8 包，共约 16 GB，放在同一个文件夹，不用解压。第 2 和第 9 包用不到。
2. 剪音效，十几秒。参数是放压缩包的文件夹，结果在仓库根目录的 `sounds`（不进仓库）；想放别处就在后面再写一个文件夹：

   ```powershell
   npm run cut -- D:/Downloads/gdc2017
   ```

3. 在仓库根目录建一个 `.env.local`，写一行：

   ```text
   FACTORY_SOUNDS=sounds
   ```

剪完压缩包可以删，剪好的文件夹留着，换电脑直接拷过去。`FACTORY_SOUNDS` 也可以设成系统的环境变量，两处都有时以系统的为准；相对路径从仓库根目录算起。`.env.local` 不进仓库。

不想下素材的话，跳过前两步，第三步写 `FACTORY_SOUNDS=none`：游戏没有这些音效，其余照常。

| `FACTORY_SOUNDS` | `npm run build` | `npm run dev` |
| --- | --- | --- |
| 文件夹，文件齐全 | 音效放进 `dist/audio/world` | 有声音 |
| 文件夹，缺文件 | 报错，列出缺哪些 | 提醒，缺的不响 |
| `none` | 不带这些音效，其余照常 | 不响 |
| 没设 | 报错 | 提醒，不响 |

加一种世界音效时，在 `scripts/cut.js` 里加一条配方，在 `audio.json` 里用 `world/文件名.mp3` 登记，再跑一遍 `npm run cut`。

### 换一套界面音效

uisfx 有十二个音色包，每个提示都有，可以先在 [uisfx.com](https://uisfx.com) 试听：

```powershell
npm run sfx -- studio
```

它按 `audio.json` 里 `ui/` 开头的文件名，从对应的音色包重新拷一遍，缺省是 `mechanical`。要用别的提示时先改 `audio.json` 再跑。

## 用 Suno 做背景音乐

要在会员到期前做完两件事：**生成**和**下载**。付费期内生成并下载的曲子，商用权在会员到期后仍然有效；免费档生成的不能用，之后再开会员也不会补授权。下载有月度额度（Pro 每月 20 首，Premier 每月 60 首，不累积），所以先在网页上听，挑中了再下。同一首再下别的格式不另算，mp3 和 WAV 都下：mp3 放进游戏，WAV 自己留底。条款会变，动手前看一眼[官方说明](https://help.suno.com/en/articles/9601665)。

用自定义模式，打开 Instrumental，把下面的风格填进 Style。其余设置六首一样，听起来才像同一张专辑：

| 选项 | 值 |
| --- | --- |
| Duration | Custom，3:30 左右 |
| Weirdness | 20% |
| Style Influence | 80% |
| Max Mode、Variety、Personalize | Off |

Exclude styles 也都填这一段：

```text
vocals, choir, rap, EDM drop, trap hi-hats, epic trailer drums, distorted guitar, chiptune lead, tape hiss, vinyl crackle, lo-fi, noise, distortion, heavy reverb, thick synth pads, ambient pads, strings, orchestra, reverb wash, drones, layered textures, bright piano, high register, staccato, virtuosic playing, catchy melody, sudden dynamics, crescendo
```

「晨雾」的写法是试出来的，其余五首照它改。改词时守住这几条：

- **只用两件乐器，各占一个音区**，多了就糊。不写 `ambient`，它会带出铺底长音和大混响。
- **每首的主乐器换一类**。速度、力度和氛围词六首几乎一样，能区分它们的只有乐器和节奏型；两首都用木头敲击乐器，听起来就是同一首。别首里的点缀乐器也要避开：「晨雾」的尼龙吉他只是点缀，拿它当另一首的主乐器照样撞。
- **没有主旋律**，只有缓慢的和弦或重复的音型。一局要玩几小时，抓耳的旋律最先惹人烦。
- **音色偏暗、触键轻**。高音区加贴近的干录音会发尖。压暗的词也别叠太多，`mellow`、`warm`、`rolled-off highs` 一起压在本来就暗的乐器上会发闷。
- 不写蒸汽、电流这类声响，那是机器音效的事。

### 晨雾

空手开局，林子和河边。文件名 `first-light`。

```text
instrumental minimal background music, soft felt piano playing slow gentle chords in the middle register, occasional low nylon guitar notes, no lead melody, repetitive and unobtrusive, 64 bpm, very soft touch, quiet even dynamics, mellow dark tone, rolled-off highs, small warm room, clean recording, calm, gentle fade out
```

### 石与火

工作台、石炉，第一块青铜。文件名 `stone-and-fire`。

```text
instrumental minimal background music, muted kalimba playing slow simple patterns in the middle register, occasional low marimba notes with soft mallets, no lead melody, repetitive and unobtrusive, 68 bpm, very soft touch, quiet even dynamics, mellow woody tone, rolled-off highs, small warm room, clean recording, patient and earthy, gentle fade out
```

### 汽笛

锅炉点火，蒸汽管铺开。文件名 `first-steam`。

```text
instrumental minimal background music, soft pump organ playing slow gentle chords in the middle register, quiet brushed snare keeping a steady walking pulse, no lead melody, repetitive and unobtrusive, 76 bpm, very soft touch, quiet even dynamics, mellow dark tone, rolled-off highs, small warm room, clean recording, cozy and curious, gentle fade out
```

### 青铜流水线

研磨、熔炉、合金、锻锤连成线。文件名 `bronze-line`。

```text
instrumental minimal background music, plucked upright bass playing a steady repeating groove as the main instrument, clear round notes, soft muted trombone and flugelhorn playing short quiet chords in the middle register, no lead melody, no solo, repetitive and unobtrusive, constant gentle forward motion, 96 bpm, relaxed mechanical pulse, quiet even dynamics, warm but clear tone, smooth highs, small room, clean recording, focused and industrious, gentle fade out
```

这一首的 Exclude styles 在共用那段后面再加：

```text
guitar, piano, harp, marimba, kalimba, xylophone, vibraphone, mallet percussion, music box, organ, trumpet solo, saxophone, big band, swing
```

### 炉火通明

焦炉、土高炉，炼钢。文件名 `blast-furnace`。

```text
instrumental minimal background music, soft felt piano playing very slow low chords, occasional long quiet bass clarinet notes, no lead melody, repetitive and unobtrusive, 58 bpm, very soft touch, quiet even dynamics, mellow dark tone, rolled-off highs, small warm room, clean recording, weighty and glowing, late night mood, not scary, gentle fade out
```

### 低压

第一台电机转起来。文件名 `low-voltage`。

```text
instrumental minimal background music, soft Rhodes electric piano playing slow gentle chords in the middle register, quiet round analog synth pulse underneath, no lead melody, repetitive and unobtrusive, 78 bpm, very soft touch, quiet even dynamics, mellow smooth tone, rolled-off highs, small warm room, clean recording, calm focus, forward-looking, gentle fade out
```

### 怎么挑

把音量调到平时的三四成，一边玩一边放十分钟：没怎么注意到它，关掉又觉得空，就是对的。再戴耳机听一遍有没有人声残留和突然变响的段落。

| 听到的 | 怎么改 |
| --- | --- |
| 敲击声明显 | 钢琴换成 `soft Rhodes electric piano` |
| 糊 | 删掉 `small warm room`，再不行只留一件乐器 |
| 某件乐器发闷，其他正常 | 删掉压暗的词，改成 `warm but clear tone, smooth highs`；还闷就换乐器 |
| 太平淡、太无聊 | `no lead melody` 改成 `a few simple melodic phrases` |
| 高频有金属感 | 是生成的瑕疵，改词用处不大，重新生成 |

### 导出

- 分轨、工程文件和 WAV 放在仓库外面，一首一个文件夹。进仓库的只有成品 mp3：48 kHz 立体声、192 kbps。
- Suno 的曲子可能左右不平：「晨雾」的吉他起音偏左、余音不偏，结尾右声道还晚约 0.2 毫秒。调平衡旋钮修不好，要把每件乐器的本体放到正中，两边只留和本体无关的空间感。
- 听一下结尾：声音没收完就断的，补一段淡出，「晨雾」三秒，「炉火通明」一秒半。
- 分轨的名字是自动认的，会认错：「炉火通明」里的 Lead Vocals 是木管的两个低音，不是人声。看音高和相邻的轨接不接得上，别直接删。
- 几首之间响度要一样，统一到 -17.1 LUFS（「晨雾」的值），峰值不超过 0.87。分轨加起来会超过满刻度，先用浮点相加，再调低响度、限幅。
- 分轨 wav 里带着一行来源注释（`made with suno studio` 和时间），混音导出时会丢。Suno 条款不许去掉平台加的元数据，把它写回 mp3 的 ID3 注释里。
- 在 `public/audio/music/LICENSE-AUDIO.txt` 开头加上文件名和曲名，下载日期不同的话一起写明。

### 授权文件

Suno 的曲子可以随仓库和成品一起分发，但不能按开源协议、CC0 或 Creative Commons 公开。所以文件旁边放一份 `LICENSE-AUDIO.txt`，写明来源、依据哪一版条款，以及只能作为本项目的一部分原样再分发。它在 `public/` 里，构建时会跟着进 `dist/` 和桌面版，不要删。现在依据的是 2026-09-03 生效的 [Suno 服务条款](https://suno.com/terms)。

## 从 Sonniss 挑音效

素材包只能整包下，每年 10 到 50 GB，下载站有人机验证，要自己在浏览器里下。现在用的全部来自 GDC 2017。

每个音效从哪个素材剪、从第几秒起、取多长、怎么处理，都写在 `scripts/cut.js` 开头的两张表里，字段的意思见表上面的注释：

- `hits` 是响一下的。最响的 50 毫秒统一对到 -16 dB。采集的声音每 0.7 秒响一次，要短，别带长尾巴。
- `loops` 是一直循环的，整圈统一到 -24 LUFS，一圈几秒以 `audio.json` 的 `loop` 为准。起点挑响度平稳的地方，头尾叠化一秒左右。

哪个音效用在哪里看 `audio.json`。谁轻谁重只在那里用 `volume` 调，不用重剪。机器声是单声道 96 kbps，野外的是立体声 128 kbps。

规矩：

- 压缩包、原始 wav 和剪好的 mp3 都不进仓库，打成包也不行。进仓库的只有剪辑脚本。
- 授权允许在游戏里用、可商用、不用署名，但**不允许把音效本身拿去分发**，改过的也算。条款和适用哪一版见 [ADR-0020](../decisions/0020-world-sounds-outside-repo.md)。
- 不能拿去训练 AI。

## 相关文档

- [ADR-0018：声音的来源和混音](../decisions/0018-sound-sources-and-mix.md)
- [ADR-0020：世界音效不进仓库](../decisions/0020-world-sounds-outside-repo.md)
- [客户端](../architecture/client.md)
- [美术与界面约定](../reference/art-style.md#来源与许可)
