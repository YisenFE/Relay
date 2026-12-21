---
id: "01"
title: Claude Code 忙时输入与停止
type: research
status: closed
assignee: claude（调研子代理）
blocked_by: []
---

## Question

在本机 Claude Code 2.1.353 上，Agent 忙时（生成文字、执行工具）新输入什么时候进入、多条怎么合并？有没有原生的「立即送达 / 打断并发送」，效果是什么？有没有原生暂停？Esc 中断后会话处于什么状态，后台任务是否继续？Agent SDK（`streamInput`、`interrupt`）和插件接口分别能触发哪些行为，与终端原生是否等价？只读调研，末尾给出精确的待实测清单。

## Assets

- 调研产出：`docs/research/claude-code-busy-input.md`

## Resolution

2026-12-21，产出 `docs/research/claude-code-busy-input.md`。只读调研，对象是本机 Claude Code 2.1.353；用到的旧实测转引自 feishu-cc（同一版本）。

- 终端忙时回车不会打断：工具在跑时，消息等这批工具调用结束，在同一回合交给 Agent；纯写文字时等这一轮结束。回合结束时还在排队的多条会合成一轮发出。
- 原生的「立即送达」是 `chat:sendNow`（Ctrl+Enter），它会把全部排队项连同终端草稿一起发出；能转后台的工作转后台、同回合读到，否则中断再发。
- 原生没有回合级的暂停和恢复（「暂停改停止」的判断成立）。Esc 结束本轮，后台子代理继续跑。
- 三种接入面不等价：
  - mod（跑在 Claude Code 进程里的插件）只有「下一步送达，不打断」（`wait: false`）和「打断本轮，作为新一轮发送」（`$.turn.abort` + 提交），没有转后台、立即送达、撤回或真正的停止；来源被认作插件，不算本人。
  - SDK 的 `priority: 'now'` 加 uuid 加 `origin: human` 约等于单条的立即送达，`interrupt()` 约等于 Esc，待实测。
  - 不能用按键注入：立即送达会连带提交终端草稿，连按两次 Esc 会清掉草稿。
- 随调研定下（Claude 决定）：「停止」的定义改为「中断当前回合；已排队的话和后台任务的完成报告之后仍可能开始新一轮」，已改 `GLOSSARY.md`。理由：旧实测里后台命令跑完会自己开回合，原生 Esc 也会让排队的话随即发出；mod 接入面上 Relay 收不回已交出的话，「Agent 不会自行恢复」兑现不了。停止后的界面要如实列出仍会触发新一轮的排队消息和后台任务，取代「已停止 · 发一句继续」；具体做法在「Claude Code 接入方式」里定，SDK 会话上可用带 `cancel_queued` 的中断做得更彻底。
- 风险，列入「Claude Code 接入方式」的比较项：电脑上按过 Esc 后，经 mod 发来的手机消息被拒，直到电脑上有人再输入。旧实测 11/11：`{"outcome":"dropped","reason":"the session was stopped and nobody has sent input since"}`。SDK 会话不受这道闸门限制。
- 「立即送达」：终端会话（mod 接入）上做不到与原生等价，只能分别命名「下一步送达」和「打断后发送」；SDK 会话按文档可以近似等价。由「「立即送达」能否与终端原生等价」在实测后定。
- 待实测 14 条（调研第 8 节，含阳性对照等前置检查）并入「实测 Claude Code 接入与忙时行为」。
