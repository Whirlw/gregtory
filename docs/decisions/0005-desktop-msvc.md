# ADR-0005：桌面外壳用 MSVC 工具链编译

> 目的：说明为什么项目里有两套 Rust 工具链。
> 适用读者：改构建脚本或桌面外壳的开发者。
> 前置条件：读过[桌面版](../operations/desktop.md)。
> 最后更新：2026-12-14

## 状态

已生效。

## 背景

项目本地 `.tools` 默认用 Windows GNU 1.90.0 工具链，模拟核心、WASM 和测试都用它。桌面外壳依赖 `windows` 系列 crate。

## 决定

`crates/desktop` 用同版本的 MSVC 工具链编译。`node scripts/core.js desktop` 只在构建桌面版时切到 MSVC，输出放在 `target/desktop`，不和默认的 `target/` 混用。外壳不在工作区默认成员里，`cargo test` / `clippy` 不编译它。

## 被否决的方案

- **全部用 GNU 工具链**：GNU 工具链自带的 dlltool 缺汇编器，编不了外壳依赖的 `windows` 包。

## 后果

- 构建桌面版需要 Visual Studio 的 MSVC 生成工具和 Windows SDK，只玩浏览器版或改核心不需要。
- 两套工具链各有一份构建产物。

## 相关文档

- [桌面外壳](../architecture/desktop-shell.md)
