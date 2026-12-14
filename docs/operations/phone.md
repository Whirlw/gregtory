# 手机真机调试

> 目的：在安卓手机上用 localhost 访问开发服务，并装成 PWA。
> 适用读者：开发者。
> 前置条件：本机有 adb；手机开启无线调试或 USB 调试。
> 最后更新：2026-12-14

## 自动转发

开发服务（`npm run dev`、`npm run play`）的插件 `scripts/adb.js` 每 3 秒查一次 adb 设备，给连上的手机执行 `adb reverse tcp:5180 tcp:5180`，手机上直接打开 http://localhost:5180/ 。断线重连后自动补上转发。没装 adb 就什么都不做。

无线调试的手机可以把地址设进环境变量 `PHONE`，设备不在列表里时开发服务会自动 `adb connect`。设备地址是个人环境，不要写进仓库。

## 一条命令打开

```powershell
npm run phone -- [设备地址]
```

先 `adb connect`（USB 连接或只有一台设备时可省略地址），再做转发，开发服务没在运行就启动它（传入的地址作为 `PHONE`），最后在手机默认浏览器打开 http://localhost:5180/ 。改代码后手机刷新即可，和桌面一样热更新。

## 安装成应用

手机访问的是 localhost，浏览器视为安全上下文，可以从 Chrome 或 Edge 的菜单安装成竖屏的独立应用。来源固定，存档不丢。

- 用局域网 IP 访问也能玩，但不是安全上下文，装不成 PWA，IP 变了存档也会丢。
- 清单是 `public/manifest.webmanifest`，用 standalone 不用 fullscreen，暂不加 Service Worker，原因见 [ADR 0004](../decisions/0004-pwa-standalone.md)。
- Edge 安装的是普通快捷方式，显示方式和方向在安装时写死。改了清单要从桌面删掉重装。
- 图标由 `npm run art` 生成，见[美术流水线](art-pipeline.md)。

## 相关文档

- [环境与运行](../getting-started/build-and-run.md)
