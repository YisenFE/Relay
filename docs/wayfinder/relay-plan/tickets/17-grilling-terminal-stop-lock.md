---
id: "17"
title: 电脑上按过停止后，手机发不进去怎么办
type: grilling
status: open
assignee: 
blocked_by: []
---

## Question

本人在电脑终端里按 Esc 停掉一轮之后，Claude Code 拒收插件提交的话，直到电脑上有人再输入一句。Relay 只如实提示，还是另给一条「转到后台接着做」的路，或者改变「终端里自己开的会话优先」的安排？

## Notes

- 原始发现（实测，2.1.353）：`the session was stopped and nobody has sent input since`。Claude Code 有意的安全设计，插件绕不开；手机发起的停止不会触发它。见 `docs/research/claude-code-measurements.md` 第 5 节、8.6 节。
- 这碰到核心承诺「手机能接着和同一段会话说话」，按地图 Notes 第 ③ 类等用户定。用户定之前，首个里程碑只做如实提示。
- 选项与推荐见「Claude Code 接入方式」Resolution 的同名一条，以及 2026-12-21 给用户的消息。「转到后台接着做」要先实测后台会话能否续接一段已有会话。
