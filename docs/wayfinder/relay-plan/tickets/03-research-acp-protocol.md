---
id: "03"
title: ACP 能否作为 Relay 的 Agent 接入协议
type: research
status: closed
assignee: claude（调研子代理）
blocked_by: []
---

## Question

ACP 的会话模型、方法、扩展机制和传输方式是什么？它能否表达：接入不是本客户端创建的活会话、第二个写入者与本客户端没发出的输入、回合中插话或排队、多个客户端、断线补发、原生请求先答先得？哪些 Agent 原生支持、哪些靠适配器？与 Codex App Server 相比缺什么？Relay 应直接用 ACP、ACP 加具名扩展，还是自定义协议加面向 ACP 的适配层？

## Assets

- 调研产出：`docs/research/acp-protocol.md`

## Resolution

2026-12-21，产出 `docs/research/acp-protocol.md`。调研对象：ACP 协议仓库提交 `cc1e6b0f`；Claude Code 适配器 claude-agent-acp 提交 `3a99fd4b`（npm 0.118.1）；Codex 适配器 codex-acp 提交 `46928f47`（npm 2.16.1）。

- 标准 ACP 和两个官方适配器都接不上「用户在终端里开的活会话」。
  - v1 稳定版和 v2 Preview（预览版，未冻结）都是一个模型：客户端把 Agent 拉起为子进程。
  - v2 把「一个会话能否挂多条连接」交给 Agent 决定，没有发送者字段、回合标识，也没有「被谁以什么结果解决」的通知。
  - Claude 适配器每个会话都自己再起一个 Claude Code 进程；Codex 适配器只能接它自己拉起的线程。
- ACP 值得照搬的数据形状：内容块、工具调用、四种权限选项、计划条目、状态快照，以及 v2 的「插入即回执 + 幂等键」。
- 推荐「自定义协议加面向 ACP 的适配层」：
  - Relay 自己的接入接口照搬 ACP 的数据形状。
  - 支持 ACP 的 Agent 经一个通用的 ACP 适配插件接入。它只能接 Relay 拉起的会话，能力不足处诚实降级。
  - 这会修改「产品理解对齐与规划起点」里「尽量兼容 ACP、表达不了的做具名扩展」的定法，由「Agent 接入协议」拍板（它还在等「Claude Code 的会话接入面」）。
  - 不推翻任何核心承诺，变的只是实现途径。
- Codex 以后优先直连它自己的 App Server：原生就有多连接订阅、先答先得和回合标识。
- 待实测清单的去向：
  - Claude Code 相关的第 1、2、5 条并入「实测 Claude Code 接入与忙时行为」。
  - Codex 相关的第 3、4 条，以及幂等键的第 6 条，留到 Codex 接入和 ACP 适配插件时再测（见地图「Not yet specified」）。
