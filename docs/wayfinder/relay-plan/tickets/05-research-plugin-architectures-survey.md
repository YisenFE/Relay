---
id: "05"
title: DeepSeek Harness 与其他优秀插件架构
type: research
status: closed
assignee: claude（调研子代理）
blocked_by: []
---

## Question

DeepSeek Harness 的「一切皆插件」如何落地？Cordis 是否仍是它的底座，现在是否稳定？与 VS Code 扩展宿主、OpenCode、Claude Code 插件体系相比，Relay 在按能力授予接口、隔离方式、契约版本、热重载上应采用什么、避开什么？

## Assets

- 调研产出：`docs/research/plugin-architectures-survey.md`

## Resolution

2026-12-21，产出 `docs/research/plugin-architectures-survey.md`。只读调研，全部结论来自读文档和读代码，未实测。

- DeepSeek Harness（下称 DSH）的「一切皆插件」：
  - 整个产品由配置行拼成一棵 Cordis 插件树，官方明说没有特权核心。
  - 审批、guard（工具执行前的最终检查）和沙箱只管模型发起的动作；插件代码本身在进程内拥有全部权限。
  - 依赖声明不是访问控制；一个插件漏掉的异常会让整个进程退出。
- Cordis 仍是 DSH 的底座，但用的是 DSH 自己维护的分叉（`@deepseek-ai/cordis ~4.2.1`），与上游 API 已分开。上游 README 仍写「API not yet stable」，4.0 预发布约 25 个月（现为 rc.16），此前否决它的理由依然成立。
- 对照三家：VS Code 把扩展放在独立进程，但同权限；OpenCode 的服务端插件同进程、全权限；Claude Code 的 mod 经 `$` 宿主对象访问一切、可静态审查，但不收束权限，失败默认放行。
- 对「插件架构」的建议（均为推断）：
  - 按插件类别给窄接口，写账本、去重、授权、结案只由核心做。
  - 同进程起步，但接口按可跨进程设计，插件回调包错误边界。
  - 每个扩展点单独定契约版本；跨发布的线协议另做版本协商。
  - 不做进程内代码热替换，改用「撤销再重装」加「重启后从账本恢复」。
  - 不采用 Cordis，借鉴其思想自写精简内核。
- 值得照搬的接口形状：封闭的结果集合、策略在核心路径里先判定、单一决定位、插件策略只能收紧、身份冻结、先写审计再返回决定。
- 没有推翻上游决定，反而支持「核心只留安全底线」。
- 两条跨票线索交给「Claude Code 的会话接入面」和实测核实：DSH 接 Claude Code 用的是 Agent SDK 的一次性会话，不是 ACP；Claude Code 加载内置 guard 时，用户 mod 的批准不能跳过 ask 规则。
