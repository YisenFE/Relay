---
id: "16"
title: 常驻进程的安装、自启动与升级
type: grilling
status: open
assignee: 
blocked_by: ["09", "14"]
---

## Question

电脑端常驻进程怎样装到 Mac 上、开机自启、崩溃后被拉起？怎样升级，新版起不来时怎样自动回到上一版？人在外面时能不能从手机触发升级？Claude Code 配置目录里的插件包怎样随常驻进程一起安装和升级？

## Notes

- 来自「插件架构」（2026-12-21）：这张票落地之前，手机上不提供升级。待实测：launchd 的 KeepAlive 能否把以退出码 1 退出的常驻进程拉起来（`docs/design/plugin-architecture.md` §12 第 4 项）。
- 把插件包装进真实配置目录的 `skills/` 会写用户的 Claude Code 配置，需要用户授权。
