---
id: "14"
title: 技术栈与工程骨架
type: grilling
status: shelved
assignee: 
blocked_by: ["08", "09", "11", "12"]
---

## Question

电脑端常驻进程、手机端（主屏幕网页应用还是原生应用）、中转服务分别用什么语言和运行时？仓库结构、本地存储、测试框架与故障注入方式怎么定？

## Notes

- 来自「插件架构」（2026-12-21）：插件宿主自写，不复用 feishu-cc 内核；各方案带来的约束见 `docs/design/plugin-architecture.md` §2.5。每个插件一个目录，构建产物保留目录结构，否则故障边界认不出肇事插件。同进程起步，接口全异步、可序列化。
- 2026-12-24 搁置：App 冻结，见 `docs/plan.md`。草稿 `docs/design/tech-stack.md` 没写完，而且按手机网页加 Node 写，和用户要求的纯原生 iOS、服务端 Rust 或 Go 冲突。重开时以 `docs/plan.md` 第 6 节为起点重写。
