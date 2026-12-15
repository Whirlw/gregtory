# 环境与运行

> 目的：装好依赖，启动开发服务，构建可托管的版本。
> 适用读者：开发者、想试玩的人。
> 前置条件：Windows 上只想玩的话只需要 Node；要改 Rust 还需要 Rust 工具链。
> 最后更新：2026-12-15

## 只想玩

Windows 上双击根目录的「开始游戏.cmd」，等价于 `npm run play`：

- 5180 端口已有服务时，只用默认浏览器打开 http://localhost:5180/ 。
- 否则缺 `node_modules` 先 `npm ci`，再 `npm run dev`，就绪后打开浏览器。
- 打开的是从空库存开始的开局地图；网址后加 `?creative` 是同一张地图的创造模式，物品随意拿，调试用；加 `?world=workshop` 是不扣料的沙盒车间。见 [M1 实时车间](../guides/play-m1.md)。
- 不打包。改了 `src/` 或 `public/` 刷新页面就生效。关掉弹出的命令行窗口即停止服务。

## 开发环境

需要 Node 22.12+、Rust 1.90 和 `wasm32-unknown-unknown` 目标。首次在新环境执行：

```powershell
npm ci
rustup target add wasm32-unknown-unknown
npm run dev
```

然后打开 http://localhost:5180/ 。

### cargo 一律走 `scripts/core.js`

项目内有 `.tools/cargo/bin/cargo.exe` 时，`node scripts/core.js` 把 CARGO_HOME、RUSTUP_HOME、RUSTUP_TOOLCHAIN 指向 `.tools`（Windows GNU 1.90.0），否则用 PATH 上的 `cargo`。存在 `.tools` 工具链时不要直接调用 `cargo`。任意 cargo 命令都可以这样跑：

```powershell
node scripts/core.js test -p sim-core --test live
node scripts/core.js clippy
node scripts/core.js fmt
```

不带参数时它构建 `public/core.wasm`。桌面外壳用另一套工具链，见[桌面版](../operations/desktop.md)。

## 开发服务

`npm run dev` 先构建 `public/core.wasm`，再启动 Vite：

- 只监听 127.0.0.1，端口 5180；依赖预构建只扫 `index.html`（`vite.config.js`）。
- WASM 只在启动时重建，改了 Rust 要重启开发服务。改 `public/` 下的 JSON 刷新页面即可。
- 没配置 `FACTORY_SOUNDS` 时照常启动，只是没有采集、机器和野外的声音。
- 插件 `scripts/adb.js` 给连上的安卓设备补做 `adb reverse`，手机也能访问 localhost:5180，见[手机真机调试](../operations/phone.md)。

## 生产构建

先配置环境变量 `FACTORY_SOUNDS`，指向放采集、机器和野外音效的文件夹。文件用 `npm run cut` 从 Sonniss 的素材包剪出来；不想下素材就设成 `none`，构建出来的版本没有这些音效。没设会报错停下。步骤见[配置音效文件夹](../operations/audio.md#配置音效文件夹)。

`npm run build` 重建 WASM，再 `vite build` 输出到 `dist/`。用任意 HTTP 服务在站点根目录托管 `dist/`，确保 `.wasm` 以 `application/wasm` 发送。

## 常见问题

- 改了 Rust 没生效：开发服务只在启动时构建 WASM，重启 `npm run dev`。
- 手机上局域网 IP 能玩但装不成应用：局域网 IP 不是安全上下文，改用 adb 转发的 localhost，见[手机真机调试](../operations/phone.md)。

## 相关文档

- [测试](../operations/testing.md)
- [桌面版](../operations/desktop.md)
