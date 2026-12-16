# 桌面版

> 目的：构建 Windows 单文件 exe，以及调试它。
> 适用读者：开发者。
> 前置条件：Visual Studio 的 MSVC 生成工具和 Windows SDK。外壳的实现见[桌面外壳](../architecture/desktop-shell.md)。
> 最后更新：2026-12-14

## 构建

```powershell
npm run desktop
```

先 `npm run build`（要先配置 `FACTORY_SOUNDS`，见[生产构建](../getting-started/build-and-run.md#生产构建)），再用 MSVC 工具链编译 `crates/desktop`，生成 `release/Gregtory.exe`。双击即在独立窗口里运行，不需要浏览器、Node 或 Rust。旁边的 `licenses.txt` 是第三方许可证，把 exe 给别人时一起给。Windows 11 自带 WebView2，Windows 10 要装 WebView2 运行时。

项目本地 `.tools` 带了 1.90 MSVC 工具链，`scripts/core.js` 只在构建桌面版时切到它，输出放在 `target/desktop`（[ADR 0005](../decisions/0005-desktop-msvc.md)）。

exe 在构建时嵌入 `dist/`，改了 `public/` 或 `src/` 要重跑 `npm run desktop` 才会更新。日常改玩法和界面用 `npm run dev` 在浏览器里测，两者跑的是同一份代码；只有窗口、全屏、图标和存档位置这类外壳行为需要在 exe 里测。

## 调试版

```powershell
node scripts/core.js desktop debug
```

生成 `release/Gregtory-debug.exe`，开着开发者工具（F12 或右键「检查」）、右键菜单和浏览器快捷键。它只重编外壳，不重建 `dist/`，需要时先 `npm run build`。调试版和正式版共用同一个数据目录和存档。

## 不重编调试正式版

设环境变量后启动 exe：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9222'; & '.\release\Gregtory.exe'
```

然后在 Edge 打开 `edge://inspect` 连接，或用 Playwright 的 `connectOverCDP` 做自动化检查。

## 相关文档

- [桌面外壳](../architecture/desktop-shell.md)
