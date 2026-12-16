# Gregtory（格雷工厂）

浏览器里的工厂自动化沙盒，把格雷科技式的工业进程和俯视视角的工厂游戏放在一起：从空手敲燧石开始，自己做零件、装机器、铺管线，一路走到通电。PC 和手机都能玩，开源，非商业化。

Rust 模拟核心编译成 WASM，在 Web Worker 里运行，Three.js 渲染正交 3D 像素画面。M1 提供 64 × 64 × 3 的实时建造沙盒：放机器、跨层铺管、配置六面端口；顶部「产线实验」是独立的 M0 固定地图对照。

## 运行

Windows 上双击根目录的「开始游戏.cmd」（等价于 `npm run play`）：首次自动安装依赖，启动开发服务后用默认浏览器打开游戏。关掉弹出的命令行窗口即停止服务。

自己搭环境需要 Node 22.12+、Rust 1.90 和 `wasm32-unknown-unknown` 目标：

```sh
npm ci
rustup target add wasm32-unknown-unknown
npm run dev
```

然后打开 http://localhost:5180/ 。生产构建、手机真机和 Windows 桌面版见[环境与运行](docs/getting-started/build-and-run.md)。

## 文档

全部文档在 [docs/](docs/README.md)，用中文写，[全量索引](docs/INDEX.md)列出每一篇。常用入口：

- [这是什么](docs/getting-started/what-is-this.md)：项目定位、现在能玩什么
- [M1 实时车间](docs/guides/play-m1.md)：操作说明
- [新增数据包](docs/guides/content-pack.md)、[添加单格模型](docs/guides/machine-model.md)：加内容
- [架构总览](docs/architecture/README.md)、[测试](docs/operations/testing.md)：改代码
- [游戏设计草案](docs/design/game-design.md)：设计规格

## 许可与素材

我们自己写的代码、数据包、模型和文档采用 [MIT 许可证](LICENSE)。第三方内容遵循各自的协议，不适用本项目的 MIT，全文见[许可证说明](public/licenses.txt)：

贴图取自 [GregTechRefreshed](https://github.com/ULSTICK/GregTechRefreshed)（MIT），界面字体是[缝合像素字体](https://github.com/TakWolf/fusion-pixel-font)（SIL OFL 1.1），界面音效来自 [uisfx](https://github.com/romainsimon/uisfx)（CC0），背景音乐由 Suno 生成，[只限随本项目分发](public/audio/music/LICENSE-AUDIO.txt)，采集、机器和野外的音效来自 [Sonniss GDC 素材包](https://sonniss.com/gameaudiogdc/)，授权不许单独分发，不在仓库里，构建前要用脚本从素材包剪出来并[配置音效文件夹](docs/operations/audio.md#配置音效文件夹)。详情见[美术与界面约定](docs/reference/art-style.md#来源与许可)。

默认整合包早期内容的流程和零件体系参考自 [GregTech CEu Modern](https://github.com/GregTechCEu/GregTech-Modern)，感谢它的开发者和原版 GregTech 的作者 GregoriusT。配方的数值是我们自己设计的，不使用它的代码、文本和贴图。来源、命名和 Logo 的界线见 [ADR-0012](docs/decisions/0012-greg-source-naming-and-licenses.md)。

本项目是独立的游戏，不是 GregTech 的官方作品，也和 GregTech、GregTech CEu 的作者没有隶属关系。
