---
id: "03"
title: ACP 能否作为 Relay 的 Agent 接入协议
type: research
status: open
assignee: claude（调研子代理）
blocked_by: []
---

## Question

ACP 的会话模型、方法、扩展机制和传输方式是什么？它能否表达：接入不是本客户端创建的活会话、第二个写入者与本客户端没发出的输入、回合中插话或排队、多个客户端、断线补发、原生请求先答先得？哪些 Agent 原生支持、哪些靠适配器？与 Codex App Server 相比缺什么？Relay 应直接用 ACP、ACP 加具名扩展，还是自定义协议加面向 ACP 的适配层？

## Assets

- 调研产出：`docs/research/acp-protocol.md`
