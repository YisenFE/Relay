---
id: "16"
title: 常驻进程的安装、自启动与升级
type: grilling
status: shelved
assignee: 
blocked_by: ["09", "14"]
---

## Question

电脑端常驻进程怎样装到 Mac 上、开机自启、崩溃后被拉起？怎样升级，新版起不来时怎样自动回到上一版？人在外面时能不能从手机触发升级？Claude Code 配置目录里的插件包怎样随常驻进程一起安装和升级？

## Notes

- 来自「插件架构」（2026-12-21）：这张票落地之前，手机上不提供升级。待实测：launchd 的 KeepAlive 能否把以退出码 1 退出的常驻进程拉起来（`docs/design/plugin-architecture.md` §12 第 4 项）。
- 把插件包装进真实配置目录的 `skills/` 会写用户的 Claude Code 配置，需要用户授权。
- 来自「Claude Code 接入方式」（2026-12-21，已实测）：插件放进 `skills/` 后新开的会话自动加载；装插件那一刻已开着的会话要输一次 `/reload-plugins`，安装流程要提示。
- 版本漂移：Claude Code 会自动升级（实测期间 2.1.353 升到 2.1.354）。这里要定：常驻进程发现 Claude Code 版本变了，怎样重跑关键行为的自检；自检没过的能力降为「未验证」，手机上不露出。
- 2026-12-24 搁置：App 冻结，见 `docs/plan.md`。开机自启、崩溃拉起、插件包随桥接程序安装，feishu-cc 已经做了（它的 `feishu-cc install`），重开时先看它的做法。
