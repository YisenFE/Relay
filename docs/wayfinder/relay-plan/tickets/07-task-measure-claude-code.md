---
id: "07"
title: 实测 Claude Code 接入与忙时行为
type: task
status: closed
assignee: claude（实测子代理，Claude 审核）
blocked_by: ["01", "02"]
---

## Question

按「Claude Code 忙时输入与停止」和「Claude Code 的会话接入面」末尾的待实测清单，在已信任目录下的隔离测试子目录里实测（合成文本、小模型、测完清理），把每条「待验证」改成实测结果。由 Claude 亲自执行。

另并入「ACP 能否作为 Relay 的 Agent 接入协议」待实测清单的第 1、2、5 条：claude-agent-acp 加载终端持有的会话会不会分叉成两个写入者；`_session/read` 跟读终端会话能看到什么；v2 下回合进行中插话的回执时序。

## Notes

- 2026-12-21 开工。实验目录 `.lab/`（已加入 .gitignore，位于已信任的仓库目录下）；只用 `--plugin-dir` 加载测试插件，不写任何配置目录；模型 haiku；合成文本。
- 产出：`docs/research/claude-code-measurements.md`；原始日志留在 `.lab/`。
- 不测、需用户授权才能测的：把插件放进真实配置目录 `skills/` 的自动加载与 `/reload-plugins`（接入面调研 T5）。

## Resolution

2026-12-21，产出 `docs/research/claude-code-measurements.md`，原始日志在 `.lab/logs/`（不进仓库）。条件：Claude Code 2.1.353、托管设置守卫已加载、`--plugin-dir` 加载测试插件、manual 权限模式、haiku 模型。

- **闸门通过**：权限请求（`PermissionRequest` 钩子）和选择题（mod 的 `tool.call`）都是终端框照弹、手机侧能答、先答者生效。终端先答时，手机靠 mod 的 `session.state` 和 `tool.call` 落定得知；权限钩子进程本身不会退出，要等它的 timeout 或会话退出，晚到的答复无效。钩子 timeout 设 86400 时，15 分钟后答仍生效；选择题挂 600 秒仍生效，mod 的 40 秒执行上限不影响。
- **草稿不受影响**：插件提交、被拦下的提交、终端按 ↑ 和 Esc，草稿和光标都不变；↑ 只取回终端自己的排队项；Esc 时插件的排队项被丢弃。
- **计划确认**能从手机完整批准：钩子返回 allow 加 `updatedInput`，退出计划模式、恢复原模式。
- **电脑上按过 Esc 后**，插件提交被拒，直到电脑上有人再输入（原文 `the session was stopped and nobody has sent input since`）；Esc 时排着的话会自动发出，但不解除这道闸门。
- **修正了调研的地方**：终端普通回车现在会把正在跑的 Bash 转后台、同回合读到消息，只有 `Ctrl+X Enter` 还是「等工具结束再插入」，mod 的 `wait: false` 对标的是后者；SDK `'now'` 不带 human 不打断 Bash；`interrupt()` 不杀后台 Bash；mod 听不到自己的提交，「已排队」只能看会话记录的 `queue-operation`；守卫跳过 `classic.*` 钩子时会往会话里注入一条通知。
- 「停止」的现行定义得到四处实测证实。
- **后台会话**（`claude --bg`）：能加载插件；没人附着时三类原生请求都能从手机答；`claude attach` 后两边都能发话；环境变量来自后台服务第一次启动时。新发现：在 git 仓库里会被强制进 worktree，并被指示自动 commit、有远端就 push；启动时加 `--settings` 文件 `{"worktree":{"bgIsolation":"none"}}` 能按会话关掉（一次加对照）。
- **事故**：两个测试后台会话在 Relay 仓库里建了 worktree 并请求 `git commit`，一条被拒、一条未答，没有产生提交；worktree 和分支已删除。遗留、按规则未动、已告知用户：`~/.claude-ng2/.claude.json` 的 Relay 项目下有一个指向已删 worktree 的 `activeWorktreeSession` 键；`~/.claude-ng2/projects/` 下 41 个测试会话记录。
- **未测**：接入面 T5（已开会话装插件后要不要 `/reload-plugins`，要写真实配置目录）改到正式安装时验证；T6、T7、T8、T10、T11；bypass 模式下的选择题与计划确认；忙时若干细项；ACP 第 1、2、5 条。见报告第 10 节。
