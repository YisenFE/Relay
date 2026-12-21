---
id: "04"
title: feishu-cc 插件内核与 dreamux-next 插件化
type: research
status: closed
assignee: claude（调研子代理）
blocked_by: []
---

## Question

feishu-cc 采纳的插件内核（源自 dreamux-next 的 L0 内核）现在提供什么、修过哪些缺陷？dreamux-next 的分层与 kit 设计、Agent 作为插件的做法、仓库记下的教训是什么？对 Relay「核心只留安全底线、其余全插件」的设计，哪些可复用、要改、要避开？怎样防止插件绕过核心规则？

## Assets

- 调研产出：`docs/research/plugin-kernel-feishu-cc-dreamux.md`

## Resolution

2026-12-21，产出 `docs/research/plugin-kernel-feishu-cc-dreamux.md`。读的是 feishu-cc 本地当前版本；dreamux-next 浅克隆只补了三处评估没覆盖的地方：kit（插件唯一依赖的宿主包）的运行时契约形状、两个 Agent 插件的接入方式、教训的一手出处。

- 内核现状：feishu-cc 自己维护的主版本，单进程、无运行时依赖。
  - 提供五种带类型的钩子、服务门面、按代原子升级（旧一代最多排空 5 秒）、跨代收养资源、错误归因到具体插件。
  - 规格记 384 个测试，评审发现的缺陷已修。
  - 契约版本、「工厂即配置校验器」已经不在内核里。
- dreamux-next 分三层：L0 内核、L1 宿主、L2 插件。
  - claude-code 和 codex 插件实现同一份中性运行时契约，再各开具名扩展。
  - 教训有两条：去重表和会话 id 只放内存；底层动作谁都能调，绕过了数据主人的规矩。
- 对 Relay，照搬这些：
  - 核心就是宿主代码，经能力插件把服务交出去。
  - 不变量写在核心动作里：去重主键落库、先确认后执行、结果不明不重发、用条件更新实现先答先得。
- 对 Relay，要改这些：
  - 由宿主按插件角色发放能力，能力带代次、可吊销。
  - 加载时同时检查 `deps` 和 `optional`。
  - 用 lint 禁止插件 import 存储模块。
- 要避开的十条，见调研第 0.3 节。
- 威胁模型：同一进程里的手段只防缺陷，不防恶意；Agent 接入插件必然在可信基里。
- 风险：两个旧项目都没把「回答原生请求」接通到 Agent 一侧。feishu-cc 的 mod 回 unsupported，dreamux-next 的 CC 插件一律自动允许。Relay 要第一次做成这件事，由「Claude Code 的会话接入面」和实测来核实。
- 交给「插件架构」定：
  - 复用内核代码，和 kickoff 技术方案里「不复制旧项目的私有内核」冲突（kickoff 文档只是输入，由本图决定）。
  - 是否需要「不重启就改配置」，决定要不要代际切换。内核的复杂度和缺陷大多集中在代际切换上。
- 交给「技术栈与工程骨架」：复用内核就锁定 Node ≥ 24。
- 待实测的 8 项（调研第 5 节），由「插件架构」按需挑选。
