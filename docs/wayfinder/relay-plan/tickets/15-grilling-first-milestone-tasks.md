---
id: "15"
title: 第一个里程碑拆成开发任务
type: grilling
status: shelved
assignee: 
blocked_by: ["10", "13", "14", "16"]
---

## Question

把第一个里程碑拆成可以直接开工、可独立验收的开发任务：顺序、接口、验收方式，哪些交给 Codex 并行？完成即到达本图终点。

## Notes

- 来自「插件架构」「Agent 接入协议」（2026-12-21）：`docs/design/plugin-architecture.md` 第 12 节的实现期验证（能力吊销原型、实际打包下故障边界认不认得出插件、同一用户下的 Agent 能做什么、连接切换时序、事件循环占用、没接住的异常）作为相关任务的验收项；接入协议的一致性测试和内存假适配器，与 kickoff 首轮开发任务 04「独立造故障」合并。
- 来自 2026-12-21 审定：开工前先按实测报告 0.6 改 `docs/design/agent-protocol.md` 第 8.1 节（「已排队」那一行已被实测推翻），别让起草按旧表写。里程碑 1 验收含「有远端的仓库、bypass 模式下，手机新建会话不留 worktree、分支、commit、push」。
- 里程碑 1 的新建流程含「选项目」：只列这份配置下已信任过的目录（见「Claude Code 接入方式」的后续修订）。
- 2026-12-21（用户定）：本期只支持 bypass 模式，不做从手机回答权限请求；新建流程是「选项目 → 选主 checkout / 已有 worktree / 新建 worktree」；Claude Code 后台会话自带的自动隔离一律关掉。见「Claude Code 接入方式」的后续修订。
- 2026-12-24 搁置：App 冻结，见 `docs/plan.md`。它要拆的那八个里程碑也不再做。重开时按 `docs/plan.md` 第 6 节的三个版本重新拆。
