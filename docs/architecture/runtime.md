# 运行时与协议

> 目的：说明 WASM 怎么被调用、Worker 怎么步进、客户端协议 v1 的规矩。
> 适用读者：改 Worker、协议或 WASM 接口的开发者。
> 前置条件：读过[架构总览](README.md)。
> 最后更新：2026-12-14

## runtime-wasm

`crates/runtime-wasm` 是很薄的 cdylib，输入输出缓冲区放在 thread-local。调用顺序：

1. JS 调 `reserve(len)`，把 JSON 写到返回的指针。
2. 调 `dispatch`、`experiment`、`live` 之一，得到输出长度。
3. 按长度读 `output()`。

指针在下一次调用后失效，不要跨调用持有。

## Worker

`src/runtime/worker.js` 持有 WASM 实例。每 200 ms 把到期的 Tick（20 Tick/秒 × 倍速，最多补算 1 秒）合成一次 `step` 调用，并发回状态。

## 客户端协议 v1

`src/runtime/client.js`：

- 同一时间只允许一个未完成请求，忙时 `send` 返回 false，调用方提示「等待上次操作完成」。
- 每个请求带序号和 `base` 版本。遇到 `stale` 或版本错位时用 `snapshot` 重新同步。
- `select` 和 `speed` 不受忙碌限制。

将来加入远程端时，仍需服务端幂等、会话和权限检查。

## M0 实验

`src/lab.js` 读 `pack.json`、`mods/*.json` 和 `workshop.json`，在一次性 Worker 里跑 M0 实验，并返回启动实时视图所需的注册表。

## 相关文档

- [模拟核心](sim-core.md)
- [客户端](client.md)
