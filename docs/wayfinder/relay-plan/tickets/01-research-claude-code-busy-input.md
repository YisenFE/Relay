---
id: "01"
title: Claude Code 忙时输入与停止
type: research
status: open
assignee: claude（调研子代理）
blocked_by: []
---

## Question

在本机 Claude Code 2.1.353 上，Agent 忙时（生成文字、执行工具）新输入什么时候进入、多条怎么合并？有没有原生的「立即送达 / 打断并发送」，效果是什么？有没有原生暂停？Esc 中断后会话处于什么状态，后台任务是否继续？Agent SDK（`streamInput`、`interrupt`）和插件接口分别能触发哪些行为，与终端原生是否等价？只读调研，末尾给出精确的待实测清单。

## Assets

- 调研产出：`docs/research/claude-code-busy-input.md`
