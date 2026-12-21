---
id: "11"
title: 插件架构
type: grilling
status: open
assignee: claude
blocked_by: ["04", "05"]
---

## Question

插件内核用什么：复用 feishu-cc 的内核、改造、换 Cordis 之类的现成框架，还是自写精简版？核心与插件的边界、扩展点清单（Agent 接入、连接与中转、提醒渠道、预览与运行环境、Super Agent 能力）、按能力授予的接口、隔离方式、契约版本、热重载怎么定？

## Notes

- 2026-12-21：草案由起草子代理写到 `docs/design/plugin-architecture.md`，Claude 审定后写 Resolution。
