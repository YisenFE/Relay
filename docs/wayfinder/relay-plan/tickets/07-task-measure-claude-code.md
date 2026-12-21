---
id: "07"
title: 实测 Claude Code 接入与忙时行为
type: task
status: open
assignee: 
blocked_by: ["01", "02"]
---

## Question

按「Claude Code 忙时输入与停止」和「Claude Code 的会话接入面」末尾的待实测清单，在已信任目录下的隔离测试子目录里实测（合成文本、小模型、测完清理），把每条「待验证」改成实测结果。由 Claude 亲自执行。

另并入「ACP 能否作为 Relay 的 Agent 接入协议」待实测清单的第 1、2、5 条：claude-agent-acp 加载终端持有的会话会不会分叉成两个写入者；`_session/read` 跟读终端会话能看到什么；v2 下回合进行中插话的回执时序。
