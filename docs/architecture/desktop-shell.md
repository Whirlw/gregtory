# 桌面外壳

> 目的：说明 `crates/desktop` 怎么把网页包成 Windows 程序。
> 适用读者：改窗口、全屏、图标或存档位置的开发者。
> 前置条件：读过[架构总览](README.md)。构建步骤见[桌面版](../operations/desktop.md)。
> 最后更新：2026-12-17

## 概述

桌面外壳用 wry + tao 写成，借系统自带的 WebView2 显示页面。它只提供窗口和页面来源，游戏代码和浏览器版是同一份（[ADR 0001](../decisions/0001-one-web-client.md)）。

- 不在工作区默认成员里，`cargo test` / `clippy` 不编译它。
- `build.rs` 把 `dist/` 嵌进 exe（跳过 `*.new`），并从图集的 `press_front` 贴图生成窗口和 exe 图标。
- 页面经自定义协议 `game` 提供，地址固定为 `http://game.localhost/`，所以 `/core.wasm` 这类绝对路径照常可用，本地存档跨启动保留。
- WebView2 不经自定义协议给「Worker 里再开的 Worker」送脚本，`new Worker` 只触发 `error`，同一处的 `fetch` 却取得到。开放世界的存储 Worker 正是模拟 Worker 开的，所以 `src/runtime/store/client.js` 的 `host()` 在这个地址下先取来脚本，再从 Blob 地址起。以后在 Worker 里开 Worker 都要这样做。
- F11 由注入脚本经 IPC 交给外壳切全屏。窗口位置和大小下次启动时恢复。
- 数据目录 `%LOCALAPPDATA%\Gregtory`。改名前叫 `分层工厂`，新版第一次启动时把旧目录改成新名字，存档跟着走。本地存档和浏览器版互不相通。
- 必须用 MSVC 工具链编译（[ADR 0005](../decisions/0005-desktop-msvc.md)）。

## 相关文档

- [桌面版](../operations/desktop.md)
