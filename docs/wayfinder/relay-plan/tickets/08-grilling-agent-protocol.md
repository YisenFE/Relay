---
id: "08"
title: Agent 接入协议
type: grilling
status: open
assignee: claude
blocked_by: ["02", "03"]
---

## Question

Relay 与 Agent 之间的协议怎么定：直接用 ACP、ACP 加哪些具名扩展，还是自定义协议加 ACP 适配层？会话、回合、动作、原生请求、事件游标的身份与语义怎么表达？新 Agent 接入需要实现的最小接口是什么？

## Notes

- 2026-12-21：草案由起草子代理写到 `docs/design/agent-protocol.md`，Claude 审定后写 Resolution。
