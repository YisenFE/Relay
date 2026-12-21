---
id: "06"
title: 同类产品与国内跨网连接
type: research
status: closed
assignee: claude（调研子代理）
blocked_by: []
---

## Question

Happy、Omnara、Claude Code 官方远程控制等同类产品如何接入会话、支持哪些操作、怎么传输与推送、在中国大陆能否使用？国内蜂窝网络上的 iPhone 连回 Mac 有哪些方案（自建中转、Tailscale / Headscale、frp、Cloudflare Tunnel 等），可达性、时延、成本如何，能否端到端加密？iPhone 提醒有哪些可靠渠道？

## Assets

- 调研产出：`docs/research/remote-agent-clients-and-connectivity.md`

## Resolution

2026-12-21，产出 `docs/research/remote-agent-clients-and-connectivity.md`。只读调研，凡涉及中国大陆网络的结论都标了「待验证」，文末列了 12 项待实测。

- 能不重启就把已开的交互式 Claude Code 会话接到手机的，只有官方 `/remote-control`。
  - 它经 Anthropic 服务器转发，会话记录也存在那里，要用 claude.ai 订阅登录。
  - Claude 手机 App 在中国区和香港区都没上架。
  - 第三方产品都要经自己的包装命令、tmux 或守护进程来启动 Agent。
- 最接近 Relay 约束的第三方做法是 Happier（Happy 的分支）的「统一终端」：
  - 在 tmux 里托管原生终端界面，写入前先读屏，不碰用户草稿。
  - 权限请求两处都能答，先答者生效。
  - 这些能力文档注明是开发版。
- 官方 Channels（研究预览）能把外部消息推进以 `--channels` 启动的会话，权限中继先到先用。但它不回执，Claude 忙时消息延到下一回合，而且消息不算本人消息。
- 送达证据写得最清楚的是 Paseo（先落盘排队再回执，回合开始后失败不重投）。Paseo 也能按设备隐藏推送预览、只留路由 ID，正是 Relay 要的推送形态。
- Happy 的推送标题和正文是明文，与它 README 写的「推送加密」不符。
- 连接层四个候选，交给「连接与中转」取舍：
  - 自建中转加应用层端到端加密：香港免备案，约 40 元/月起。
  - Tailscale / Headscale 组网直连：iOS 客户端不在中国区。
  - 直连优先、中转兜底。
  - frp、Cloudflare Tunnel 之类的通用隧道：中转能看到明文，只适合开发期。
- 不论选哪个，推送都与连接解耦：Web Push 由 Mac 直接发，不经中转。
- iPhone 提醒：主屏幕网页的 Web Push 要 iOS 16.4 起、须添加到主屏幕，国内到达率无实测。Bark 和飞书只能当「去打开 Relay」的提醒铃。
- 要问用户的事实已列在调研第 0.5 节末尾，在「连接与中转」里问。
