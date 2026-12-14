# ADR-0004：PWA 用 standalone 显示，暂不加 Service Worker

> 目的：记录手机安装形态的选择和踩过的坑。
> 适用读者：改 `public/manifest.webmanifest` 或手机布局的开发者。
> 前置条件：读过[手机真机调试](../operations/phone.md)。
> 最后更新：2026-12-14

## 状态

已生效。

## 决定

- 清单 `public/manifest.webmanifest` 用 `display: standalone`、竖屏。状态栏常驻，染成界面底色。
- 测试阶段不加 Service Worker。

## 被否决的方案

- **fullscreen**：手机上划出状态栏后，Edge 会把页面压矮，状态栏收起后也不恢复，底部空出一条。不要改回 fullscreen。
- **Service Worker 离线缓存**：测试阶段会缓存旧构建，改了代码手机上看不到。设计草案的离线启动属于 M3，到时再加。

## 后果

- 状态栏一直占着顶部一条。
- 没有离线启动，手机必须连着开发服务或托管站点。
- Edge 安装的是普通快捷方式，显示方式和方向在安装时写死，改了清单要删掉重装。

## 相关文档

- [手机真机调试](../operations/phone.md)
