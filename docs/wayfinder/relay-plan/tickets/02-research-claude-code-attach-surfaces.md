---
id: "02"
title: Claude Code 的会话接入面
type: research
status: open
assignee: claude（调研子代理）
blocked_by: []
---

## Question

Claude Code 2.1.353 有哪些可被第三方程序使用的接入面（插件 / Mods、hooks、后台会话与 attach、官方远程控制及 SDK 的 bridge 导出、Agent SDK 的 resume / fork、会话记录文件、IDE 通道等）？各自能否做到：实时读事件、以本人消息的语义注入输入、回答原生请求、停止回合、不锁终端、不污染终端草稿、识别终端退出？哪种组合能接入「用户在终端里打开的交互式会话」，哪种适合 SDK 会话，SDK 会话之后能否在终端里继续？只读调研，末尾给出待实测清单。

## Assets

- 调研产出：`docs/research/claude-code-attach-surfaces.md`
