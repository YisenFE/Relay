# 先行项目调研：从即时通讯、手机或网页驱动 Claude Code

> 调研日期：2026-12-05。状态：完成。范围：12 个重点项目（第 2.1–2.12 节）加若干只看了简介的同类项目（第 2.13 节）。
> 标签说明：[已读源码] 指读过仓库源码；[README] 指只依据项目文档、官方文档或 issue 原文，没有读源码核实；[推断] 指根据代码或文档推出、未经运行验证的结论。所有仓库只读访问，未运行任何代码。源码引用一律写“仓库内路径 + 符号名”，不写行号。加粗小标题后面的标签适用于其下所有条目，条目里另标的以条目为准。每节开头的星数和最近提交日期来自 2026-12-05 的 `gh api` 只读查询。

## 1. 对比表

**先说结论**

- 想让“终端和飞书随时接管同一个活会话”，现有项目只有四条路，各有硬伤。
  1. 让交互式 Claude 跑在 tmux（终端复用器，会话可在后台常驻、随时重新接入）里，远程靠 `send-keys`（tmux 往窗口里模拟按键的命令）打字（ccbot，一个 Telegram 遥控 tmux 的机器人；cc-connect，一个多平台聊天桥接，也带 tmux 后端）。最稳，但权限框和选择题只能靠抓屏加发按键来操作。
  2. 官方 channels（Claude Code 的消息推送通道，基于 MCP 即 Model Context Protocol 模型上下文协议）：权限能远程批准，终端和远端先到先得。但仍是研究预览，自写的飞书 channel 每次都得用开发参数启动并手动确认，AskUserQuestion（Claude Code 向用户提选择题的工具）不能远程作答。代表：官方插件、claude-code-feishu-companion（个人写的飞书 channel 加钩子方案）。
  3. 未公开的跨会话收件 socket（ruodou233/claude-code-feishu，一个飞书话题群桥接脚本）：不改启动方式，桌面版也能接。但协议随时可能变，注入的消息被当成“另一个会话发来的”。
  4. happy（手机 App 加本地命令行包装的开源遥控方案）式的“同一时刻只留一个进程”：本地用原生终端界面，远程用 Agent SDK（Anthropic 官方的 Claude Code 编程接口），切换时结束一方、另一方 resume（用 `--resume <会话ID>` 续接已有会话）。体验清楚，但切换相关的 bug 最多。
- 大多数飞书桥接（cc-connect；lark-coding-agent-bridge，飞书官网转载过的个人飞书桥接；LarkAgentX，用个人飞书账号的桥接）都是桥接程序自己持有无头会话：每条消息起一个 `claude -p`（非交互的打印模式，跑完一轮就退出），或常驻一个 stream-json（逐行 JSON 的输入输出格式）进程。终端最多只能在会话结束后接力。cc-connect 维护者明确说，正在使用的会话“`--resume` on it will not give you a second view of it”。
- 飞书侧的成熟做法有四件：长连接收事件；CardKit（飞书的卡片实体接口）卡片实体流式更新（打字机效果）；用交互卡片做权限和选择题；“一个话题一个会话”。

**按“远程输入进到哪个进程”分类**

终端接管能力和远程回合是否出现在终端里，基本由这一点决定。

- 甲类，接在同一个活的终端进程上（PTY 即伪终端，或 tmux）：ccbot、Claude-Code-Remote（邮件/Telegram 遥控 tmux）、omnara 旧版（PTY 包装器加自家 App）、cc-connect 的 tmux 后端。终端和远端共用一个进程，远程回合以原生界面出现在终端里。
- 乙类，往正在运行的交互会话里推消息：
  - 官方 channels：官方插件、claude-code-feishu-companion、claude-channel-feishu（官方 Telegram 插件的飞书移植）。
  - 跨会话收件 socket：ruodou233/claude-code-feishu。
  - 终端保持可用，远程消息在终端里显示为一行入站消息。
- 丙类，两个进程围绕同一份转录文件接力（resume）：happy（同一时刻只有一个进程）、cc-connect 的 `/switch`、lark-coding-agent-bridge 的 `/resume`、claudecodeui（网页版 Claude Code 界面）。
- 丁类，桥接程序自己持有无头会话：cc-connect、lark-coding-agent-bridge、LarkAgentX、claude-code-telegram（基于 Agent SDK 的 Telegram 机器人）、claudecodeui 聊天页。终端只能事后 resume。
- 戊类，只靠钩子通知，再加注入：Claude-Code-Remote（注入走甲类的 tmux）。

| 项目 | 平台 | 注入机制 | 实时输出 | 权限/选择题 | 终端接管 | 多会话 | 活跃度 |
|---|---|---|---|---|---|---|---|
| slopus/happy | 自家 iOS/Android/网页 | 本地：原生界面直接继承终端，SessionStart 钩子（Claude Code 在会话开始时执行的用户脚本）拿会话 ID，监视转录文件；远程：Agent SDK `query` 加 resume。同一时刻只有一个进程 | 远程按 SDK 消息流；本地按转录条目 | 远程模式经 `canUseTool`（SDK 的工具审批回调）转发权限和 AskUserQuestion，答案作为 `updatedInput` 回传；本地模式只在终端 | 有。手机一发消息就结束本地进程、切到远程；终端连按两次空格或 Ctrl-T 切回本地并 resume。远程回合在终端以只读日志显示 | 每个终端一个；守护进程可远程新建（可放进 tmux） | 24,979 星，2026-12-05 |
| chenhg5/cc-connect | 飞书、钉钉、Slack、Telegram、Discord、企业微信、微信、QQ 等 | 常驻 `claude --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`（权限请求经 stdin/stdout 的控制消息交给桥接程序）；另有 tmux 后端 | 飞书用 CardKit 流式文本，失败时退回整卡 patch（重发整张卡片的更新接口） | 权限卡片（允许/拒绝/全部允许）；AskUserQuestion 卡片（单选按钮，多选回复编号） | 只能接力已结束的会话（`/list`、`/switch` 后 `--resume`；`agent-sid` 交回终端）；活会话要用 tmux 后端 | 默认一个聊天一个会话，可按话题隔离（`thread_isolation`）；`/new`、`/list`、`/switch` | 16,581 星，2026-12-05 |
| cv-cat/LarkAgentX | 飞书、Lark（用个人账号，走逆向的网页版协议） | 每条消息一个 `claude -p --dangerously-skip-permissions`，配 `--session-id`/`--resume` | 无。Agent 自己执行 `lark send` 回复 | 无，全部跳过 | 无（可手动 resume，[推断]） | 按全局、聊天或话题映射；每个会话一个串行队列 | 365 星，2026-11-11 |
| zarazhangrui/lark-coding-agent-bridge | 飞书、Lark（飞书国际版） | 每条消息一个 `claude -p --output-format stream-json`，配 `--resume` | `@larksuite/channel` 的 `channel.stream` 流式卡片 | 不转发（默认 bypassPermissions，即跳过所有权限确认）；AskUserQuestion 会让卡片卡死（#62） | `/resume` 能列出终端会话，但终端那边要先退出（[推断]） | 一个聊天或话题一个会话；进程池限制并发 | 2,883 星，2026-08-31 |
| 官方 channel 插件 | Telegram、Discord、iMessage | channels MCP：用 `notifications/claude/channel` 推进运行中的交互会话，Claude 调 `reply` 工具回复 | 没有转录流，只有 Claude 主动发的 reply/edit | 权限可转发，先到先得；AskUserQuestion 和计划审批不能转发 | 天然是同一个会话。终端照常可用，入站消息显示为一行，回复正文不显示 | 一个 channel 对应一个会话 | 49,177 星，2026-12-05（研究预览） |
| six-ddc/ccbot | Telegram | tmux send-keys 加 SessionStart 钩子；输出读转录文件 | 转录逐条推送 | 抓屏识别权限框、AskUserQuestion、计划框，按钮发方向键 | 同一个 tmux 窗口，`tmux attach` 就能接管；远程回合以原生界面显示 | 一个话题对应一个窗口和一个会话 | 279 星，2026-07-08 |
| ruodou233/claude-code-feishu | 飞书、Lark（只支持 macOS） | 未公开的跨会话收件 socket：钩子取 `CLAUDE_CODE_MESSAGING_SOCKET` 和 `CLAUDE_CODE_MESSAGING_TOKEN`；Stop 钩子（每轮回复结束时触发）读转录文件取回复 | 每轮结束贴文字，不是实时 | 不转发 | 注入同一个运行中的会话，桌面版和终端都行；终端里打的话也同步到飞书 | 一个会话一个话题 | 5 星，2026-11-22 |
| marcelritzschke/claude-code-feishu-companion | 飞书、Lark | channels MCP（开发参数启动）加最多 8 类钩子；用 SIGINT（等同 Ctrl+C 的中断信号）中断 | 每个会话一张卡片，原地更新步骤摘要 | 权限可在飞书允许/拒绝；AskUserQuestion 只通知 | 同一个运行中的会话 | 会话总览；按卡片精确投递 | 1 星，2026-09-18 |
| JessyTsui/Claude-Code-Remote | 邮件、Telegram、LINE | Stop 钩子发通知，tmux send-keys 注入（默认的 pty 模式走不通） | 无，只有结束时的摘要 | 无，而且会自动选 “don't ask again” | 同一个 tmux 窗格 | 每个 tmux 会话一个令牌 | 1,291 星，2025-12-06，基本停维 |
| siteboon/claudecodeui | 网页、PWA（可安装的网页应用） | 聊天页：Agent SDK 加 resume；Shell 页：node-pty（Node 的伪终端库）起 `claude --resume` | WebSocket（浏览器与服务器间的双向长连接）按整条消息推送，断线可补发 | `canUseTool`：权限 55 秒不答即拒绝；AskUserQuestion 有面板，但 auto/bypass 模式下到不了 | 终端回合单向同步到网页；网页回合不会进已开的终端 | 每个会话一个 SDK 进程 | 14,913 星，2026-12-04 |
| overwirehq/claude-code-telegram | Telegram | Python Agent SDK，每条消息新建 `ClaudeSDKClient` 并 resume | `sendMessageDraft`（私聊，默认关），或编辑进度消息 | 权限按钮（默认关，60 秒不答即拒绝）；没有 AskUserQuestion | 无，不读终端会话 | 按聊天或话题 | 2,838 星，2026-12-04 |
| omnara-ai/omnara（旧版） | 自家网页、手机 | PTY 包装（`pty.fork`）加抓屏，输出读转录文件 | 转录消息 | 抓屏识别权限框和计划框，把回复转成选项号写进 PTY | 同一个 PTY，终端照常可用 | 每次启动一个 | 3,479 星；包装器已在 2026-08 删除 |

表中星数和日期用 `gh api repos/<仓库>` 与 `gh api repos/<仓库>/commits?per_page=1` 于 2026-12-05 查得。每格结论的出处和标签见第 2 节对应小节。

## 2. 逐个项目的笔记

### 2.1 slopus/happy（happy-cli：本地模式与远程模式互切）

- 仓库：<https://github.com/slopus/happy>，24,979 星，最近提交 2026-12-05。原独立仓库 <https://github.com/slopus/happy-cli>（553 星）已归档，最后一次提交 2026-02-14 是“仓库合并通知”，CLI（命令行程序）代码现在在主仓库 `packages/happy-cli/`。[已读源码]
- 平台：自家 iOS/Android/网页客户端，经自建中继服务器 happy-server 同步，端到端加密；推送走 APNs（苹果推送服务）/FCM（谷歌推送服务）。不接任何即时通讯软件。[README] `README.md`、`packages/happy-cli/README.md`

**注入机制：两种模式，同一时刻只有一个 Claude 进程** [已读源码]

- 主循环 `packages/happy-cli/src/claude/loop.ts` 的 `loop`：`mode` 在 `'local'` 和 `'remote'` 之间来回，分别调用 `claudeLocalLauncher` 和 `claudeRemoteLauncher`，返回 `'switch'` 就换另一种模式。
- 本地模式不是 PTY（伪终端）包装：`src/claude/claudeLocal.ts` 的 `claudeLocal` 用 `stdio: ['inherit', 'inherit', 'inherit', 'pipe']` 启动 `scripts/claude_local_launcher.cjs`，Claude Code 原生界面直接占用用户的终端。第 4 个文件描述符（fd 3）是管道，启动脚本改写了 `global.fetch`，把 `fetch-start`/`fetch-end` 写到 fd 3，happy 据此判断“正在思考”。
- 本地会话的 ID 靠 SessionStart 钩子拿：`src/claude/utils/generateHookSettings.ts` 的 `generateHookSettingsFile` 生成临时 settings 文件，只注册 `SessionStart` 钩子，执行 `scripts/session_hook_forwarder.cjs <port>`，把 `session_id` POST 回 happy 的本地 HTTP 端口；启动参数里加 `--settings <该文件>`。
- 本地回合同步到手机：`claudeLocalLauncher` 里的 `createSessionScanner`（`src/claude/utils/sessionScanner.ts`）监视转录文件 `~/.claude/projects/<项目>/<session>.jsonl`（每行一条 JSON 记录），新条目经 `sendClaudeSessionMessageFromLocalTranscript` 发给服务器。
- 远程模式用 Agent SDK（Anthropic 官方的 Claude Code 编程接口）：`src/claude/sdk/query.ts` 的 `query` 包装 `@anthropic-ai/claude-agent-sdk` 的 `query`，`src/claude/claudeRemote.ts` 的 `claudeRemote` 传 `resume: startFrom`，用 `PushableAsyncIterable<SDKUserMessage>` 作为流式输入，手机消息一条条推进去。

**切换怎么触发、终端里看到什么**

- 本地→远程：三种触发方式。手机点“切换”（RPC 远程调用 `switch`）、手机点“中止”（RPC `abort`），或者手机发来任何一条消息：`claudeLocalLauncher` 里 `session.queue.setOnMessage(... void doSwitch())`，注释写着 “Remote messages request control from the app. Stop local Claude so queued app messages can be picked up by remote mode now.” `doSwitch` 调用 `processAbortController.abort()`，本地 Claude 进程被 SIGTERM（终止信号）结束。[已读源码]
- 远程模式下终端显示：`claudeRemoteLauncher` 先 `console.clear()`，再用 Ink（React 终端界面库）渲染 `src/ui/ink/RemoteModeDisplay.tsx` 的 `RemoteModeDisplay`。标题是 “📡 Remote Mode - Claude Messages”，中间是消息日志（`formatClaudeMessageForInk` 格式化的简化文本，不是 Claude 原生界面），底部提示 “📱 Press space (or Ctrl-T) to switch to local mode • Ctrl-C to exit”。所以远程回合会显示在终端里，但只是只读日志。[已读源码]；实际观感 [推断]
- 远程→本地：`interpretRemoteModeKeypress` 规定连按两次空格（第一次提示 “Press space again (or Ctrl-T) to switch to local mode”）或按 Ctrl-T 立即切换；手机端的 RPC `switch` 也行。切回后 `claudeLocal` 用 `--resume <sessionId>` 重新启动原生 Claude，界面回到 Claude Code 自己的样子。[已读源码]；切回后是否完整显示远程回合的历史 [推断]：取决于 Claude Code 对 resume 会话的渲染。
- 手机发起的新会话：守护进程 `src/daemon/run.ts` 的 `spawnSession` 在本机装了 tmux、且请求带了 `TMUX_SESSION_NAME` 时，才会在 tmux 窗口里启动 `happy claude --happy-starting-mode remote --started-by daemon [--resume <id>]`，两个条件缺一就不用 tmux。[已读源码] 用户之后 `tmux attach` 进去，按空格就能在终端接管 [推断]。

**各功能**

- 实时输出：远程模式按 SDK 消息流转发；本地模式靠监视转录文件，粒度是转录条目，不是逐字。[已读源码]
- 权限与选择题：只在远程模式转发。`src/claude/utils/permissionHandler.ts` 的 `PermissionHandler.handleToolCall` 是 SDK 的 `canUseTool` 回调；`AskUserQuestion` 即使在 bypass 模式下也“never auto-approve”，用户答案作为 `updatedInput` 合并后以 allow 返回。iOS 端 `happy-ios/Sources/HappyCore/ChatDisplay/AgentCommunications.swift` 中 `InlineQuestionForm.Reply` 的注释写着 “AskUserQuestion: allow the permission with the answers merged”。`ExitPlanMode`（Claude 提交计划、请求用户批准的工具）同样必须人工批准。[已读源码]
- 本地模式下的权限框只出现在终端：临时 settings 里只有 SessionStart 钩子，没有 PermissionRequest/Notification 钩子（分别在弹权限框、发通知时触发）。[推断]，依据是 `generateHookSettingsFile`
- 推送提醒：`permissionHandler.ts` 发 `kind: 'permission'`；`claudeRemoteLauncher.ts` 发 `kind: 'question'`（检测到 AskUserQuestion）和 `kind: 'done'`（回合结束且队列为空，`type: 'ready'`）。[已读源码]
- 中断：手机 RPC `abort`。远程模式下触发 SDK 的 AbortController（JavaScript 的取消信号）；本地模式下 `doAbort` 结束本地进程并切到远程。[已读源码]
- 多会话：每个终端里的 `happy` 进程是一个会话；守护进程可从手机远程新建会话。[已读源码] `src/daemon/controlServer.ts` 的 `spawnSession`
- 会话列表与恢复：手机上能看到同一批会话（README：“The same sessions are already on your phone”）[README]；`happy resume <happy 会话 ID>` 恢复以前的会话，参数是 happy 自己的会话 ID，不是 Claude 的（`src/resume/handleResumeCommand.ts` 的 `parseResumeCommandArgs`、`buildResumeLaunch`）。[已读源码]
- 图片：远程模式把手机传来的图片转成 `type: 'image'` 内容块，按文件头重新判断媒体类型（iOS 可能报 `image/heic` 或空值）；认不出文件头的附件直接跳过，所以只支持图片，不支持其他文件。[已读源码] `claudeRemoteLauncher.ts` 的 `detectClaudeImageMime`

**值得注意的实现细节（都是坑的来源）**

- SDK 会话从 `claude --resume` 选择器里消失：SDK 默认把 `CLAUDE_CODE_ENTRYPOINT`（标记会话由哪种入口启动的环境变量）设成 `sdk-ts`，而选择器会过滤 `sdk-cli`/`sdk-ts`/`sdk-py` 入口的会话。happy 在 `src/claude/sdk/happyEntrypoint.ts` 的 `resolveHappyEntrypoint` 里预设为 `remote_mobile`（常量 `HAPPY_DEFAULT_ENTRYPOINT`），注释引用 slopus/happy#1202。[已读源码]
- 切回本地后终端输入错乱：`claudeLocal` 在 spawn 前对 stdin 调用 `setBlocking(true)`，注释说明 Ink 读过 stdin 后会留下 O_NONBLOCK（非阻塞读标志），子进程读到 EAGAIN（“暂时没有数据”错误），表现为“duplicated cursors and garbled echo”（slopus/happy#301 一类）。`claudeRemoteLauncher` 退出时 `cleanupStdinAfterInk` 会排空 Ink 期间残留的按键（例如多按的空格）。[已读源码]
- 用 `claudeCheckSession` 检查 `<session>.jsonl` 里是否有带 `uuid`/`messageId`/`leafUuid` 的行，再决定能否 resume，以兼容不同版本的 Claude Code。[已读源码] `src/claude/utils/claudeCheckSession.ts`

**已知问题（issues）** [README]

- 切换相关的问题反复出现：#301（2025-12，切回本地后输入损坏，已关闭）、#424/#527（切回本地后输入不完整、历史被抹，并入 #613）、#430（2026-01，切换时两个进程抢终端输入，已关闭）、#932（2026-03，远程→本地切换新建了会话、丢上下文，#974 修复）、#1148（2026-04，切回本地后输入异常，仍开放，多人在 cmux（一款终端应用）里复现）、#123（iTerm2 中 setRawMode 即把终端切到原始输入模式时报 EIO 输入输出错误）。[README]，<https://github.com/slopus/happy/issues/932> 等
- #492（仍开放）：用户不知道怎么从本地切到远程。回复是“在手机上发一条消息就会切过去”。
- #929：Claude 升级后 happy 盯错了 `.jsonl` 文件名，报 ENOENT（文件不存在）陷入死循环，说明依赖转录文件的路径约定很脆弱。
- #375：AskUserQuestion 在手机上被显示成权限请求，而不是选项。
- #437：0.12.0 之后 `--resume`/`--continue` 一度不可用。

### 2.2 chenhg5/cc-connect（多平台桥接，飞书支持最完整）

- 仓库：<https://github.com/chenhg5/cc-connect>，Go 实现，16,581 星，最近提交 2026-12-05。
- 平台：飞书/Lark、钉钉、Slack、Telegram、Discord、LINE、企业微信、个人微信（ilink 协议，HTTP 长轮询）、QQ、Matrix、微博等。[README] `README.zh-CN.md`
- 支持的 Agent：Claude Code、Codex、Cursor、Gemini CLI、OpenCode 等十几种，另有一个通用的 tmux 后端。[已读源码] `agent/` 目录

**注入机制：桥接程序自己持有的无头常驻进程（stream-json 双向流）** [已读源码]

- `agent/claudecode/session.go` 的 `newClaudeSession` 启动 Claude Code，参数是 `--output-format stream-json --input-format stream-json --permission-prompt-tool stdio --verbose`，可选 `--permission-mode`、`--resume <sessionID>`。源码里没有出现 `-p`。进程常驻，每条用户消息由 `claudeSession.Send` 以 `{"type":"user",...}` 写进 stdin。
- 注释说明刻意不传 `--replay-user-messages`：作者观察到它会让 CLI 读完队列就退出，导致会话内的 `/compact`、`/clear` 失效（issue #1736）。空闲进程由 `agent_session_idle_timeout_mins`（#1338）回收。
- 权限走 stdio 控制协议：`claudeSession.handleControlRequest` 处理 `control_request` 中 `subtype == "can_use_tool"` 的请求。先看自动批准、dontAsk（不弹询问、直接拒绝）、仅编辑这几种模式，再让 `ccHooks.tryHook` 执行用户配置的 PermissionRequest 钩子，都没有结论才发 `EventPermissionRequest` 给聊天端。答复由 `claudeSession.RespondPermission` 写回 `control_response`。
- 另有 tmux 后端：`agent/tmux/tmux.go` 的 `Agent` 注释为 “User messages are sent as keystrokes; output is captured by polling capture-pane”。`agent/tmux/session.go` 的 `sendKeys` 先 `tmux send-keys -l` 发文本，再发 `Enter`；`poll` 和 `extractNew` 轮询 `capture-pane`，与基线做差得到新输出；`tmuxSession.RespondPermission` 直接返回 “permission requests are not supported”。
- 仓库里和 Claude Code 有关的 PTY 代码只有 `agent/claudecode/claude_usage.go` 的 `runClaudeUsageProbe`：用 creack/pty（Go 的 PTY 库）临时起一个 Claude Code 跑 `/usage` 取额度，与对话注入无关。

**各功能**

- 实时输出：飞书用 CardKit（飞书卡片实体接口）的流式文本。`platform/feishu/feishu.go` 的 `SendPreviewStart` 先 `POST /open-apis/cardkit/v1/cards` 建卡片实体（注释写 card_id 有效期 14 天），再以 `{"type":"card","data":{"card_id":...}}` 发消息；`StreamRichCardText` 对 `/open-apis/cardkit/v1/cards/{card_id}/elements/{element_id}/content` 做 PUT，`sequence` 单调递增，客户端以打字机效果渲染增量。建实体失败时退回整卡 Patch（`UpdateMessage`，注释提到 #657）。进度卡的刷新间隔是 `ProgressUpdateInterval` 返回的 1500 毫秒。[已读源码]
- 权限：`core/engine.go` 的 `sendPermissionPrompt` 在飞书上发橙色卡片，按钮为“允许 / 拒绝 / 全部允许”，回调值是 `perm:allow`、`perm:deny`、`perm:allow_all`。Telegram 走 inline 按钮，不支持按钮的平台退回纯文本。[已读源码]
- 选择题：`sendAskQuestionPrompt` 每次渲染一题。单选题每个选项一行按钮，回调值形如 `askq:<requestID>:<题号>:<选项号>`；多选题改成编号列表，让用户回复逗号分隔的编号。答案由 `buildAskQuestionResponse` 写进 `result["answers"]`，作为 updatedInput 返回。注释记录了 #1658：选项放进 column_set 分栏布局后，按钮在飞书手机端点击无响应，所以改用扁平的 action 行。[已读源码]
- 中断：`/stop` 或卡片上的停止按钮走 `core/engine.go` 的 `cmdStop` → `stopInteractiveSessionWithOptions`。Claude Code 会话实现了 `AgentSessionCanceller`，于是调用 `claudeSession.CancelTurn`：往 stdin 写 `{"type":"control_request","request":{"subtype":"interrupt"}}`，CLI 结束当前回合、回到等待输入，进程和会话 ID 都保留；等不到确认才关 stdin，再 SIGTERM、SIGKILL。注释说明不用系统信号的原因：stream-json 模式下发信号会关掉 stdin，Windows 上也不可靠。`/cancel` 则在停止后另开新会话。[已读源码]
- 会话：命令有 `/new`、`/list`、`/switch <id>`、`/current`、`/dir`。`agent/claudecode/claudecode.go` 的 `Agent.ListSessions` 列出工作目录对应 `~/.claude/projects/<项目>/` 下的全部 `.jsonl`，所以终端里建的会话也会出现在列表里。[已读源码]
- 多会话：飞书默认一个聊天一个会话；开 `thread_isolation = true` 后，群里每个根消息或话题对应一个独立的 Agent 会话，私聊不变。[README] `docs/feishu.md`
- 空闲相关：`reset_on_idle_mins`（用户久不回来就换新会话）、`idle_timeout_mins`（判断 Agent 卡死）、`heartbeat` 加 `only_when_idle`（定期在主会话里跑一段巡检提示词）。都不是“会话空闲时提醒用户”。[README] `config.example.toml`
- 回执：`addReaction`、`AddDoneReaction`、`StartTyping` 用表情回应表示“已收到 / 已完成”。[已读源码] `platform/feishu/feishu.go`
- 图片和文件：`bufferImage`/`flushImageBatchForSession` 把连续发来的多张图合成一批；收到的文件存到临时文件，再把路径写进提示词。[已读源码] `feishu.go`、`claudeSession.Send` 的注释
- 飞书话题里文件不能和文字放在同一条消息，用户常常先传文件、过一两分钟再 @机器人。cc-connect 的 `attachment_wait = "mention"` 把未 @ 的附件按“话题 + 发送人”暂存，等同一个人下次 @机器人 时一起交给 Agent，默认 1800 秒过期。[README] `docs/feishu.md`
- 飞书接入：默认长连接 `larkws.NewClient`（`runWebSocket`），也支持 webhook（飞书主动回调桥接程序的 HTTP 接口）模式；按钮回调由 `OnP2CardActionTrigger` 处理。[已读源码]

**终端接管：只能接力已结束的会话**

维护者在 #1157（2026-05-29 开，仍开放）的自动回复里讲得很清楚 [README] <https://github.com/chenhg5/cc-connect/issues/1157>：

- 终端→聊天：`/list` 能看到同目录下 CLI 建的会话，`/switch` 后以 `--resume` 续上，但只适用于已经结束的会话。原文：“cc-connect always spawns its own agent process, so it cannot take over the stdin/stdout of a Claude Code process you are still sitting in front of. A session that is currently in use is also already claimed by that process, so `--resume` on it will not give you a second view of it either.”
- 聊天→终端：`cc-connect agent-sid -p <项目> -s "<会话键>"` 打印 ID，再 `claude --resume <id>`。
- 要两边真正共享一个活会话，维护者推荐 tmux 后端，即上面的 send-keys/capture-pane 方式。
- 远程回合不会出现在用户已打开的终端里，因为根本是两个进程。[推断]

**已知问题（issues）** [README]

- #1070（2026-05，飞书）：点审批卡片的“允许/拒绝”后上下文丢失，回调被路由到新会话。维护者回复说 v1.3.3-beta.4 合并的 PR（合并请求）#1080（给 `Platform` 字段加读写锁、修竞态）“很可能已经修复”。
- #814（2026-04，飞书）：机器人回复的是上一条消息的答案，属于消息和会话绑定的并发问题。
- #53（2026-03，Telegram）：AskUserQuestion 被当成权限请求、以 JSON 形式显示，无法选择（后来做了专门的卡片）。
- #238：`/new` 没清掉旧的 AgentSessionID，又 resume 回旧会话。
- #492：会话 15 分钟后自动终止，默认用 `--continue` 续上，导致上下文漂移。

### 2.3 cv-cat/LarkAgentX（用个人飞书账号，走逆向协议）

- 仓库：<https://github.com/cv-cat/LarkAgentX>，Python 实现，365 星，最近提交 2026-11-11（d288ef4）。本节读的是用户本机的只读副本，HEAD（当前检出的提交）与远端一致，未运行、未改动。
- 平台：飞书和 Lark。不建开放平台机器人，用户扫码登录自己的账号，消息以本人身份收发。协议来自同作者的 OpenFeiShuApis，即飞书网页版内部协议的逆向实现。[README] `README.md`

**三个必答点** [已读源码]

1. 调用 Claude Code 的方式：每条消息起一个 `claude -p` 进程，用 resume 续聊，不用 SDK。
   - `larkx/agent/backend.py` 中常量 `CLAUDE_FLAGS = ['-p', '--dangerously-skip-permissions']`。
   - `ClaudeCodeBackend.build_args` 首轮带 `--session-id <id>`，之后带 `--resume <id>`。
   - `CliBackend.run` 用 `asyncio.create_subprocess_exec` 起进程，提示词经 stdin 传入，`proc.communicate` 等进程结束后一次性取输出。
2. 会话映射：`larkx/agent/dispatcher.py` 的 `AgentDispatcher.session_key_of` 有三种范围。
   - `global`：所有聊天共用一个 Claude 会话；`chat`：按 chat_id；`anchor`：按“chat_id:话题根消息”。
   - 代码默认是 `anchor`（`larkx/config.py` 的 `DEFAULTS` 字典），但 `.env.example` 里写的是 `LARKX_CONTEXT_SCOPE=global`，照抄样例就会让所有人共用一个上下文。
   - 首轮的会话 ID 是 `uuid5(NAMESPACE_URL, 'larkx:' + session_key)`（按名字哈希生成的 UUID），可以复现（`CliBackend._new_session_id`），存在 SQLite（嵌入式数据库）的 session 表里。
3. 流式、权限、终端接管
   - 流式：没有。等进程结束才拿到结果，而且 stdout 只写日志。回复由 Agent 自己执行 `lark send <chat_id> "<回复内容>"` 发出：`AgentDispatcher.build_prompt` 在提示词里写明 “要回复就执行: lark send …”。
   - 权限：全部跳过（`--dangerously-skip-permissions`），README 写着“agent 以免确认模式运行，可以执行任意命令，只对信任的会话开启”。没有审批，也没有选择题转发。
   - 终端接管：没有对应功能。会话 ID 记在本地库里（`lark sessions` 可以列出），理论上可以在同一工作目录下手动 `claude --resume <id>` [推断]。

**其他实现**

- 收消息：`larkx/client.py` 的 `LarkClient.connect_websocket` 连网页版网关的 WebSocket，每 30 秒发一次心跳。`larkx/listener.py` 的 `Listener._catch_up` 每 15 分钟（`CATCHUP_EVERY = 900`）按会话的 position（消息序号）补拉长连接漏推的消息。[已读源码]
- 串行与打断：每个会话一个 `SessionWorker` 队列，串行执行。本人发 `/stop` 时 `SessionWorker.interrupt` 取消任务，`_kill_tree` 用 `killpg` 杀掉整个进程组；`/clear` 换一个随机生成 ID（uuid4）的新会话。[已读源码]
- 防重复和防自回环：
  - `AccountLock`/`UserLock` 文件锁保证同一账号只在一处运行。
  - “和自己的会话”里，先把 Agent 发出的消息按服务端 ID 落库，等 `SELF_ECHO_WAIT` 之后，库里没有的才算用户亲手发的。
  - 超过 600 秒的旧消息只入库不回复（`STALE_SECONDS`）。
  - 重启后从持久化的 pending 表恢复未处理的消息（`AgentDispatcher.restore`）。
  - [已读源码]
- 一个已经处理的坑：首轮失败时 `CliBackend._abandon_first_turn` 会换新 ID，否则下次 `--session-id` 会报 “Session ID … is already in use”，之后的消息全部失败。[已读源码]
- 回执：可选给收到的消息点 👌，但 `Listener._ack` 的注释提醒“点在别人的消息上，那条消息会变成已读”；此项默认关闭（`ack_reaction: False`）。[已读源码]
- 图片：收到的图片在 `larkx/proto/decoders.py` 的 `decode_message_content` 里变成 `[图片] imageKey=… (宽x高)` 占位文本，不会直接作为图片交给 Claude。发图片、文件靠 Agent 调 `lark send --image/--file`。issue #36（一条消息多张图只入库一张）、#34（希望把富文本里的嵌图交给 Agent）都还开着。[已读源码] + [README]
- 空闲提醒：没有。grep `idle|remind|空闲` 只命中监听器的连接状态；`lark task` 是到点执行的定时任务（`larkx/tasks.py`），不是会话空闲提醒。[已读源码]

**非官方协议的风险**（引用项目自述） [README]

- README“免责声明”原文：“通过飞书网页版的内部协议工作，不是官方接口。请遵守飞书 / Lark 的服务条款和当地法律。”“自动收发消息可能触发风控，导致账号受限或被封，后果自负。”“仅供学习和研究使用，不得用于商业或违法用途。”
- 协议会失效：#5（2025-06）里取用户名时返回包解析失败，作者回复“不会接口改了吧”。#9（2025-07）获取认证信息失败，引用的是旧版代码（`builder.params` 模块已不在当前代码树里）。
- 凭证不稳：#11（2025-08）说手动复制的 Cookie 一般只能用一天或一夜，而且网页端也会被登出。
- 许可证：仓库没有 LICENSE 文件，#29（2026-11）请求补充许可证，仍开放。复用这里的代码有法律风险。
- 对本项目的含义：这条路绕开了开放平台的审核和配额，但账号封禁、违反条款、协议随时失效的风险全落在用户本人账号上，而且以本人身份对外发言。不适合作为主方案。[推断]

### 2.4 zarazhangrui/lark-coding-agent-bridge（飞书专用桥接，包名 lark-channel-bridge）

- 仓库：<https://github.com/zarazhangrui/lark-coding-agent-bridge>，TypeScript 实现，2,883 星。最近提交 2026-08-31（`5898681 feat: update channel`），之后三个多月没有提交，开放 issue 287 个。npm（Node.js 的公共包仓库）包 `lark-channel-bridge` 最新 0.7.1；`package.json` 里的仓库地址还是旧名 zarazhangrui/feishu-claude-code-bridge。[已读源码] + npm 元数据
- 和飞书官方的关系：作者是个人。飞书官网文章 <https://www.feishu.cn/content/article/7647408304896953549> 注明“经作者授权，由飞书官方整理发布”。飞书官方 CLI 仓库 larksuite/cli 的 `internal/binding/lark_channel.go` 的 `LarkChannelRoot` 会读取这个桥接程序的 `~/.lark-channel/config.json`，注释写着 “Schema mirrors lark-channel-bridge/src/config/schema.ts:AppConfig”。所以它不是官方产品，但与官方工具有对接。[已读源码] + [README]
- 平台：飞书、Lark。Agent：Claude Code、Codex。[README] `README.zh.md`

**注入机制：每条消息起一个 `claude -p`，用 resume 续聊** [已读源码]

- `src/agent/claude/adapter.ts` 的 `ClaudeAdapter.run` 拼出 `claude -p --output-format stream-json --verbose --permission-mode <模式> --append-system-prompt-file <临时文件> [--resume <id>]`，提示词经 stdin 传入，注释解释原因：Windows 上 `cmd.exe` 会吞掉 `<bridge_context>` 这类尖括号内容。
- 默认权限模式是 `bypassPermissions`（`src/agent/types.ts` 的 `CLAUDE_DEFAULT_PERMISSION_MODE`）。
- 并发由 `src/bot/process-pool.ts` 的 `ProcessPool` 控制，FIFO（先进先出）排队，上限是 `maxConcurrentRuns`。

**各功能**

- 流式卡片：用飞书官方 npm 作用域下的 `@larksuite/channel`（Channel SDK，2026-06 发布）。
  - `src/bot/channel.ts` 的 `runAgentBatch` 里 `channel.stream(chatId, { card: { initial, producer } })` 先发一张卡，`producer` 中反复调用 `ctrl.update(renderCard(state))`，在同一张卡上刷新文字和工具调用。
  - `createLazyProgressStream` 的注释说明：SDK 会立刻发卡，若没有内容会留下一张“(no content)”空卡，所以要等有东西可显示时才开流。
  - `src/card/run-renderer.ts` 的 `renderCard` 在运行中设置 `streaming_mode: true`，卡片底部带停止按钮。
  - [已读源码]
- 卡片更新的另一条路：`src/card/managed.ts` 的 `sendManagedCard` 先 `createCard` 建 CardKit 实体再发送，`updateManagedCard` 用 `updateCardById(cardId, card, sequence)` 更新，失败退回按 messageId 更新原始卡片。[已读源码]
- 权限、选择题：不转发。默认 bypass；grep `canUseTool|can_use_tool|AskUserQuestion|approv` 在 `src/bot`、`src/card` 下没有命中。#62（2026-05-28，开放）记录了后果：`-p` 模式下模型仍会调用 AskUserQuestion，流停在 “❌ AskUserQuestion” 那一帧，卡片永远卡住。[已读源码] + [README]
- 会话映射：`src/bot/scope.ts` 的 `scopeFor` 规定私聊和普通群用 `chatId`，话题群用 `chatId:threadId`，即“一个话题一个会话”。[已读源码]
- 会话列表：`/resume` 的调用链是 `src/commands/index.ts` 的 `handleResume` → `listClaudeResumeHistory` → `src/session/history.ts` 的 `listRecentSessions`，读的是 `claudeProjectDir`，也就是 `~/.claude/projects/<编码后的 cwd>/*.jsonl`。所以终端里建的会话也能在飞书里接着用，前提是终端那边已经退出 [推断]。`encodeCwd` 把所有非字母数字字符替换成 `-`。[已读源码]
- 中断与超时：`/stop` 或卡片上的停止按钮；`/timeout` 设置无响应看门狗，超时卡片显示 “N 分钟无响应,已自动终止”。[README] + [已读源码] `run-renderer.ts` 的 `renderCard`
- 空闲提醒：没有。grep `idle|remind|提醒|空闲` 只命中 `runIdleTimeoutMinutes`（配置卡里叫“run 探活”，`src/config/schema.ts` 的 `getRunIdleTimeoutMs`），也就是上面的无响应看门狗。[已读源码]
- 排队与合并：短时间连发的消息合并成一轮；运行中收到的普通消息排到下一轮。[README]
- 图片和文件：下载到本地后交给 Agent。[README]
- 开通流程：`src/ui/qr-register.ts` 调用 `@larksuite/channel` 的 `registerApp`，扫码就创建并绑定一个 PersonalAgent 类型的飞书应用（飞书开放平台的一种应用类型，扫码向导直接创建，不用进开发者后台），免去手动在开放平台配权限和事件。[已读源码]
- 后台常驻：按 profile（一套独立的配置档）注册 launchd（macOS）、systemd（Linux）或任务计划（Windows）服务。[README]

**已知问题（issues）** [README]

- #62：上文的 AskUserQuestion 卡死。
- #21：`ClaudeAdapter.run` 没有立即消费子进程的 stdout，首条消息卡在 “thinking”。
- #152（2026-06-30）：卡片超过飞书限制（230099 / 11310 “card table number over limit”）后没有降级，用户看到的永远是“正在思考”。
- #40：root 或 sudo 下 `--dangerously-skip-permissions` 被拒绝。
- #188：`@larksuite/channel` 在 HTTP 代理后会重复套用代理，返回 502。
- 一大批 Windows 问题：#16、#33、#142 等。

### 2.5 anthropics/claude-plugins-official 的 channel 插件（官方 Telegram / Discord / iMessage）

- 仓库：<https://github.com/anthropics/claude-plugins-official>，49,177 星，最近提交 2026-12-05。插件在 `external_plugins/telegram`、`discord`、`imessage`、`fakechat`（本地网页演示）下。官方插件市场里没有飞书/Lark channel；#2118（2026-06-01，开放）有人申请收录第三方的 IS908/claude-lark-plugin。[已读源码] + [README]
- 文档：<https://code.claude.com/docs/en/channels>（使用）与 <https://code.claude.com/docs/en/channels-reference>（协议）。

**注入机制：channels MCP，往正在运行的交互式会话里推消息** [已读源码]

- channel 是 Claude Code 以子进程方式启动的 stdio MCP（Model Context Protocol，模型上下文协议）服务器。`external_plugins/telegram/server.ts` 构造 `Server` 时在 `capabilities.experimental` 里声明 `'claude/channel': {}` 和 `'claude/channel/permission': {}`。后者的注释写明：声明它就是承诺“我们会认证回复者”，做不到的服务器不应声明。
- 入站：收到 Telegram 消息后调用 `mcp.notification({ method: 'notifications/claude/channel', params: { content, meta } })`，`meta` 里带 `chat_id`、`message_id`、`user`、`ts`，图片下载后以 `image_path` 放进 meta。注释说明不能写进正文，因为任何白名单内的人都能伪造那段文字。
- 出站：Claude 自己调用插件暴露的 MCP 工具 `reply`、`react`、`edit_message`、`download_attachment`。`instructions` 第一句就是 “The sender reads Telegram, not this session. Anything you want them to see must go through the reply tool — your transcript output never reaches their chat.”

**各功能**

- 实时输出：没有转录流。远端只看到 Claude 主动调用 `reply`/`edit_message` 发出的内容；插件建议用 `edit_message` 显示中间进度，但 “Edits don't trigger push notifications”，任务结束要发新消息才会响铃。[已读源码] `server.ts` 的 `instructions` 和工具描述
- 终端里能看到什么：入站消息显示为一行 `← fakechat · web: …`；Claude 回复时终端只显示工具调用和 “sent”，看不到回复正文。终端和远端操作的是同一个会话，本地随时可以接着打字。[README] channels 文档
- 权限：Claude Code 发出 `notifications/claude/channel/permission_request`（字段为 `request_id`、`tool_name`、`description`、`input_preview`）。Telegram 插件的处理函数发出带 “See more / ✅ Allow / ❌ Deny” 按钮的消息；用户点按钮或回复 `yes abcde`（`PERMISSION_REPLY_RE`）后，插件回发 `notifications/claude/channel/permission`，内容是 `{ request_id, behavior }`。[已读源码]
- 权限的语义：终端对话框和远端同时有效，“Claude Code applies whichever answer arrives first and closes the other”。`request_id` 是 5 个小写字母（不含 l）。从 v2.1.234 起只发给本会话已登记的 channel。[README] channels-reference
- 选择题、计划审批：文档说 relay 覆盖 Bash、Write、Edit 这类工具审批，项目信任和 MCP 服务器同意对话框不转发。AskUserQuestion 没有被列为可转发 [推断]，所以在交互式会话里它只出现在终端。用 `-p` 运行时，“multiple-choice questions and plan mode approval, are disabled”。[README]
- 排队：会话忙时到达的多条事件会在下一回合一起交给 Claude；通知没有回执，未登记时“drops the events silently”。[README] channels-reference
- 中断、会话列表、多会话：插件都没有。`server.ts` 只注册了 `reply`、`react`、`download_attachment`、`edit_message` 四个工具，channels-reference 也只定义了入站消息和权限转发两类通知。一个 channel 绑定一个会话，要并行处理就开多个会话。[已读源码] + [README]
- 空闲提醒：没有专门功能，靠 Claude 结束时自己 `reply`。[已读源码]
- 图片和文件：入站图片自动下载，用 `image_path` 告诉 Claude；其他附件由 Claude 调 `download_attachment` 取；出站时给 `reply` 传 `files` 路径。[已读源码]

**用于飞书的限制**（都来自官方文档，[README]）

- 仍是研究预览，只接受 claude.ai 登录或 Console API key（Anthropic 开发者控制台发的接口密钥），不支持 Bedrock、Vertex 等第三方云。Team/Enterprise（Claude 的团队版、企业版套餐）组织要管理员打开 `channelsEnabled`。
- `--channels` 只接受官方白名单里的插件。自己写的飞书 channel 每次都要用 `--dangerously-load-development-channels server:<名字>` 启动，并在交互确认框里选 “I am using this for local development”。这个参数在 `-p` 和 Agent SDK 下会被忽略，自建插件市场也不在白名单里。只有 Team/Enterprise 管理员能用 `allowedChannelPlugins` 把它加进组织白名单。
- 只在会话开着时收得到事件；想常驻，就得把交互式 Claude 跑在后台终端（例如 tmux）里。
- meta 的键只能是字母、数字和下划线，带连字符的键会被静默丢弃。

**已知问题（issues）** [README]

- #843（2026-03，开放）：计划模式和权限提示让 channel 沉默，远端无法应答。当时还没有权限转发，现在计划审批仍不能转发。
- #970：旧会话的 bun（插件用的 JavaScript 运行时）进程没退出，继续占着 Telegram 的长轮询，新会话收不到消息（0.0.6 修复）。#2229（2026-06）：409 冲突的轮询进程泄漏，CPU 占满。
- #6535（2026-10，开放）：权限提示会发给白名单里的每一个人，而不只是会话主人。
- #929：引用回复的原消息内容被丢掉，Claude 看不到。

### 2.6 six-ddc/ccbot（Telegram ↔ tmux，一个话题对应一个窗口和一个会话）

- 仓库：<https://github.com/six-ddc/ccbot>，Python 实现，279 星，最近提交 2026-07-08（9d7ab97），开放 issue 26 个。平台只有 Telegram。[已读源码]
- 定位：README 原文是 “it operates on tmux, not the Claude Code SDK. Your Claude Code process stays exactly where it is, in a tmux window on your machine.”，回到电脑前 `tmux attach` 即可。[README] `README.md`

**注入机制：tmux send-keys 加 SessionStart 钩子，输出读转录文件** [已读源码]

- 注入：`src/ccbot/tmux_manager.py` 的 `TmuxManager.send_keys` 先按字面发送文本，等 0.5 秒再发 Enter。注释解释原因：Claude Code 界面有时会把和文本同批到达的 Enter 当成换行而不是提交。以 `!` 开头的命令先单独发 `!` 进入 bash 模式，等 1 秒再发其余部分。
- 窗口与会话对应：`src/ccbot/hook.py` 的 `hook_main` 是 SessionStart 钩子（`--install` 时写进 `~/.claude/settings.json`）。它读环境变量 `TMUX_PANE`，用 `tmux display-message` 取 `session:window_id:window_name`，写入 `session_map.json`。
- 输出：`src/ccbot/session_monitor.py` 的 `SessionMonitor` 轮询 `.jsonl` 转录文件，按字节偏移读新行，用 mtime（文件修改时间）缓存跳过没变的文件，`/clear` 截断文件后重置偏移。

**各功能**

- 实时输出：把助手回复、思考、工具调用和结果逐条推到 Telegram。[README]
- 权限、选择题、计划审批：`src/ccbot/terminal_parser.py` 的 `extract_interactive_content` 用正则识别 `capture-pane` 屏幕上的 AskUserQuestion、ExitPlanMode、权限提示和 RestoreCheckpoint（回退到检查点的确认界面）。`src/ccbot/handlers/interactive_ui.py` 的 `_build_interactive_keyboard` 生成 ↑ ↓ ← → 空格、Tab、回车、Esc 按钮，点一下就向 tmux 发一个按键，等于在手机上遥控终端界面。[已读源码]
- 状态与空闲：`src/ccbot/handlers/status_polling.py` 的 `status_poll_loop` 每秒（`STATUS_POLL_INTERVAL`）解析一次状态栏的转圈字符，判断忙闲，也能发现转录文件里看不到的权限框。[已读源码]
- 会话、多会话：一个话题绑定一个 tmux 窗口；目录浏览器可以新建或恢复会话；关闭话题就杀掉窗口。[README]
- 中断：`/esc` 命令（`src/ccbot/bot.py` 的 `esc_command`，注释 “Send Escape key to interrupt Claude”）向窗口发 `Escape`；按键面板 `_KEYS_SEND_MAP` 另有 `C-c`。[已读源码]
- 斜杠命令直接转发，例如 `/clear`、`/compact`。语音经 OpenAI 转写成文字。[README]
- 图片和文件：`bot.py` 的 `photo_handler` 把照片下载到 ccbot 数据目录下的 `images/`，再把 “(image attached: <路径>)” 连同说明文字打进终端；贴纸、视频等其他媒体由 `unsupported_content_handler` 拒绝；`screenshot_command`（`/screenshot`）把当前窗格渲染成 PNG 发回。[已读源码]
- 终端接管：同一个 tmux 窗口，两边都能输入；远程回合就在终端里，显示的是 Claude 原生界面。[已读源码]（注入部分）+ [推断]（显示效果）

**已知问题（issues）** [README]

- #39：Telegram 机器人令牌通过环境变量泄漏给 Claude 子进程，现在 `TmuxManager._scrub_session_env` 会清理。
- #8：bypass 权限的确认框在无界面的服务器上把 ccbot 卡住。
- #72（2026-04，开放）：Claude 通过 bash 再起一个 claude 时解析失效。
- #79（2026-04，开放）：长时间运行后轮询陷入死循环（httpx 即 Python HTTP 客户端库的连接池超时）。
- #61：tmux 窗口用同名重建后，话题绑定没有自动更新。

### 2.7 ruodou233/claude-code-feishu（飞书话题群接管正在运行的会话，走跨会话收件 socket）

- 仓库：<https://github.com/ruodou233/claude-code-feishu>，单文件 `bridge.mjs`（410 行），5 星，2026-08-08 创建，最近提交 2026-11-22（755bdc3）。平台为飞书、Lark，只支持 macOS（launchd）。[已读源码]
- 定位：桌面版和终端里的每个会话自动在一个飞书话题群里开一个话题，每轮回复贴进来；在话题里回一句，就注入那个正在运行的会话。[README] `README.md`

**注入机制：Claude Code 未公开的跨会话收件 socket** [已读源码]

- 钩子：`HOOK_EVENTS` 是 `SessionStart`、`UserPromptSubmit`（用户提交输入时触发）、`Stop`、`StopFailure`（回合异常结束时触发）、`SessionEnd`（会话结束时触发）五个。`hook()` 从钩子进程的环境变量里取 `CLAUDE_CODE_MESSAGING_SOCKET` 和 `CLAUDE_CODE_MESSAGING_TOKEN`，连同 `session_id`、`transcript_path` 写成事件小文件。注释写着“收件地址和令牌只在会话子进程的环境里有，钩子正好是子进程”。
- 注入：`inject()` 用 `net.connect(socket)` 依次发两行 JSON：`{"type":"auth","token":…}`，以及 `{"type":"user","from":"feishu-phone","message":{"role":"user","content":…}}`。
- 确认送达：`deliver()` 每次现起一个新进程注入，然后在 5 秒内检查转录文件里是否出现这条消息，没有就重试一次。
- 只镜像交互会话：`MIRRORED` 只认 `CLAUDE_CODE_ENTRYPOINT` 为 `claude-desktop`、`claude-desktop-3p`、`cli` 的会话，脚本里的 `claude -p` 和 SDK 调用不进群。
- 前缀说明：注入内容前加 `PHONE_NOTE`，告诉 Claude “这条是用户本人在手机飞书上发来的”，并要求“不要用 SendMessage（Claude Code 给其他会话发消息的工具）回复”。

**各功能**

- 输出：不是实时流。`Stop` 时读转录文件末尾，把本轮 Claude 写的文字按 12000 字一段贴进话题；终端里用户自己打的输入在 `UserPromptSubmit` 时以 “🖥 桌面：…” 贴进去，形成双向同步；`StopFailure` 发 “这一轮没跑完” 提示。工具调用和中间过程不转发。[已读源码] + [README]
- 权限、选择题：不转发。注入进已有会话的消息沿用那个会话自己的权限模式；手机新开的命令行会话默认 `bypassPermissions`。[README]
- 会话不在运行时：桌面会话会回复“请在桌面打开它”，不另起进程续写，免得对话分叉；终端会话和手机新开的会话用 `claude -p … --resume/--session-id` 接着跑（`runCli`）。[已读源码]
- 远程回合是否显示在终端里：消息进的是同一个交互会话，回到电脑前“对话就在原处”。[README]；终端里以什么样式显示注入消息 [推断]：按“来自另一个会话的消息”显示。
- 开通：`registerApp()` 走飞书的设备码流程，`POST https://accounts.feishu.cn/oauth/v1/app/registration`，参数 `action=begin`、`archetype=PersonalAgent`，再轮询 `action=poll` 拿到 `client_id`/`client_secret`/`open_id`（Lark 租户改走 larksuite.com）。`setup()` 再建一个 `chat_mode: 'topic'` 的话题群。[已读源码]
- 飞书接入：`lark.WSClient` 长连接加 `EventDispatcher` 订阅 `im.message.receive_v1`；回复用 `interactive` 卡片，`reply_in_thread: true` 贴进话题。[已读源码]
- 断网和睡眠：钩子事件先落盘到 `events/` 目录，恢复后按顺序补发，超过 1 小时的丢弃。[已读源码] + [README]
- 中断、图片：都没有。`bridge.mjs` 里 grep `interrupt|SIGINT|/stop|image|图片` 无命中，README 写明“暂时只收文字消息”。[已读源码] + [README]

**作者记录的坑**（README“实测踩到的坑”，[README]）

- 常驻进程发的消息会被静默丢掉：收件端会核对发送进程，比会话启动得早的进程发过去的消息直接消失，连错误都没有，所以每次注入都现起新进程。
- 注入的消息在 Claude 看来是“另一个会话发来的”，无法伪装成用户输入，也不会被当成对待确认操作的同意。作者认为“这是 Claude Code 自己的安全设计，也是对的”。
- `~/.claude/sessions/*.key` 里的令牌发的消息会被丢掉，只有会话子进程环境里的 `CLAUDE_CODE_MESSAGING_TOKEN` 有效，所以必须靠钩子登记。
- 一键建的应用在群里只收得到 @机器人 的消息，要收普通消息得开 `im:message.group_msg`。
- 这是未公开的内部机制，作者在 2.1.3xx 上实测可用；协议一变注入就会失败。
- 为什么不用官方 Channels：要官方账号；必须带开发参数启动，桌面版会话接不上；模型只在它觉得该回话时才调用回复工具，最后还得靠 Stop 钩子兜底。

### 2.8 marcelritzschke/claude-code-feishu-companion（飞书 channel 加钩子，接管正在运行的会话）

- 仓库：<https://github.com/marcelritzschke/claude-code-feishu-companion>，Go 实现，1 星，2026-08-31 创建，最近提交 2026-09-18（ff6aa7b）。平台为飞书、Lark。星数少，但设计文档很完整。[已读源码]
- 定位：“It never launches `claude -p`, introduces a separate Agent SDK harness, or creates another Claude session.” 终端保持原样可用，飞书只是一个远程入口。[README] `README.md`

**注入机制：channels MCP 负责送消息和转发权限，钩子负责事件和状态** [已读源码]

- 启动方式：`claude --dangerously-load-development-channels server:claude-companion`。普通启动的 `claude` 只能收通知，不能接收远程消息。[README]
- 钩子：`internal/hooksreg/merge.go` 的 `registrationsFor` 注册 `PermissionRequest`、`PreToolUse`（工具执行前触发，matcher 为 `AskUserQuestion`，即只在提选择题时触发）、`Stop`、`StopFailure`；开了进度或远程功能时再加 `PostToolUse`（工具执行后触发，是会话卡片的进度来源），以及 `SessionStart`、`SessionEnd`、`UserPromptSubmit`（会话总览）。
- 权限：`internal/mcp/mcp.go` 定义 `MethodPermissionRequest = "notifications/claude/channel/permission_request"`；`internal/channel/channel.go` 的 `relayPermissionRequest` 把请求经本地 IPC（进程间通信）交给守护进程，再发成飞书卡片。
- 中断：`internal/session/interrupt_unix.go` 的 `interruptProcess` 给会话进程发一个 SIGINT，注释说明 “Claude Code answers a single SIGINT during a turn by stopping the work and returning to its prompt; it takes a second one … to exit”。Windows 不支持。

**各功能** [README] + [已读源码]

- 输出：每个会话一张卡片，回合进行中原地更新，只显示步骤的输入（命令、路径），不显示输出和推理；默认安静，只在需要人或回合结束时提醒。`docs/feishu-experience.md` 解释了不显示推理的原因：用户在手机上读到 Claude 后来放弃的方案，会被误导。
- 权限：卡片只有“允许一次 / 拒绝”。文档说明 verdict（远端回传的审批结论）是封闭枚举 `allow | deny`，协议里没有“本会话都允许”这个值，所以不提供第三个按钮。
- 选择题：只通知，不能在飞书作答。README 写明 “`AskUserQuestion` prompts cannot currently be answered through a Channel; answer them in the original terminal”。设计文档原文：“there is no equivalent of `permission_request` for `AskUserQuestion`”。
- 会话列表与精确投递：发 `sessions` 把所有会话卡片拉到底部；在某张卡片的输入框里回复，就只投递给那个会话；直接在聊天里打字，只投给唯一能接收的那个会话，否则不投。
- 图片和文件：没有。`internal/` 下的非测试代码 grep `image_key|file_key|attachment|message_resource` 无命中。[已读源码]
- 限制：只在 claude.ai 或 Console 登录下可用，Bedrock/Vertex 不行；电脑、会话、守护进程和网络都得一直在线。

### 2.9 JessyTsui/Claude-Code-Remote（钩子通知加 tmux 注入）

- 仓库：<https://github.com/JessyTsui/Claude-Code-Remote>，JavaScript 实现，1,291 星。最近提交 2025-12-06，只改了 `.env.example`；issue 大多停在 2025-08，基本停维。[已读源码]
- 平台：邮件（SMTP、IMAP 分别是发信、收信协议）、Telegram、LINE、macOS 桌面通知。仓库描述里提到的 Discord 没有实现：README 的 TODO 列着它，`src/channels/` 下只有 `email`、`line`、`local`、`telegram` 四个目录。（`src/tools/config-manager.js` 的 `configureChannels` 菜单把 Discord、已经实现的 Telegram 和飞书都标成 “Coming Soon”。这段菜单文字已经过时，飞书也没有实现。）[README] + [已读源码]

**注入机制** [已读源码]

- 通知：`claude-hooks.json` 只注册 `Stop`（执行 `claude-hook-notify.js completed`）和 `SubagentStop`（子代理结束时触发）。通知正文由 `src/utils/tmux-monitor.js` 的 `TmuxMonitor.getRecentConversation` 生成，它对 `tmux capture-pane -p -S -<行数>` 的结果做屏幕抓取。
- 路由：给每条通知发一个 8 位令牌（各渠道的 `_generateToken`，如 `src/channels/telegram/telegram.js`），令牌和 tmux 会话名写进 `data/sessions/*.json`，有效期 24 小时。用户回复 `/cmd <令牌> <指令>`。
- 注入：`src/utils/controller-injector.js` 的 `ControllerInjector._injectTmux` 先执行 `tmux send-keys -t <会话> '<文本>'`，再单独发 `Enter`。但默认模式是 `'pty'`（`this.mode = config.mode || process.env.INJECTION_MODE || 'pty'`），而 `_injectPty` 读的 `ptyPath` 在全仓库没有任何地方写入，所以默认路径必然失败，正对应 issue #24。
- 邮件链路：`src/relay/relay-pty.js` 的 `injectCommandRemote` 优先走 `TmuxInjector`（先 C-u 即 Ctrl+U 清空输入行，再输入文本，再 C-m 即回车）。失败后退到 `src/relay/smart-injector.js` 的 `SmartInjector.injectCommand`，依次尝试：写剪贴板后用 AppleScript（macOS 的自动化脚本）找到 Claude、Terminal 或 iTerm2 窗口，模拟 Command-V 粘贴和回车（`tryAppleScriptInjection`）；拖放文件；只放进剪贴板并弹通知，让用户自己粘贴（`tryClipboardWithPersistentNotification`、`tryUrgentClipboard`）。

**各功能**

- 实时输出：没有，只在 Stop 时发一条摘要。[已读源码]
- 权限：没有远程审批。更危险的是 `src/relay/tmux-injector.js` 的 `TmuxInjector.handleConfirmations` 抓屏，看到 “Do you want to proceed?” 就自动发 `2`，注释写着 “Select "2. Yes, and don't ask again" to avoid future confirmation dialogs”。[已读源码]
- 选择题、中断：都没有处理（grep `AskUserQuestion`、`C-c`、`Escape` 均无相关命中）。[已读源码]
- 图片：没有。`src/` 下 grep `photo|image` 无命中。[已读源码]
- 终端接管：指令直接打进用户自己的 tmux 窗格，所以远程回合会显示在终端里，本地也能随时接着打字。[已读源码]（send-keys 部分）+ [推断]（显示效果）

**已知问题** [README]

- #27：通知里总是 “No Claude response”，屏幕抓取失败。
- #24：PTY session not found。
- #3：发信和收信用同一个邮箱，Claude 把自己的回复当成新指令，陷入死循环。
- #32：不支持 Windows。

### 2.10 siteboon/claudecodeui（网页/手机 PWA）

- 仓库：<https://github.com/siteboon/claudecodeui>（现名 CloudCLI），14,913 星，最近提交 2026-12-04。入口是网页、手机浏览器 PWA 和 Electron（用网页技术做桌面应用的框架）桌面端。支持 Claude Code、Cursor CLI、Codex、OpenCode。[已读源码]

**注入机制：聊天页用 Agent SDK 加 resume，Shell 页用 node-pty** [已读源码]

- 聊天页：`server/modules/providers/list/claude/claude-runtime.provider.ts` 引入 `@anthropic-ai/claude-agent-sdk` 的 `query`。`mapCliOptionsToSDK` 设置 `sdkOptions.resume = providerSessionId`，编辑旧消息时另设 `resumeSessionAt`。输入用 `createHeldPromptStream` 保持常开；回合结束后如果还有后台任务，进程最多再留 30 分钟（`BG_WAIT_CEILING_MS`）。
- Shell 页：`server/modules/websocket/services/shell-websocket.service.ts` 的 `buildShellCommand` 生成 `claude --resume "<id>" || claude`，交给 node-pty 运行，浏览器用 xterm.js（网页终端组件）显示。这个终端属于服务端，不是用户自己开的那个。
- 会话列表：`server/modules/providers/services/sessions-watcher.service.ts` 的 `initializeSessionsWatcher` 用 chokidar（Node 的文件监视库）监视 `~/.claude/projects` 下的 `.jsonl`，有变化就通过 WebSocket 广播。

**各功能** [已读源码]

- 实时输出：WebSocket 按整条 SDK 消息推送。`chat-run-registry.service.ts` 的 `decorateAndRecordEvent` 给每个回合的事件编号（`lastSeq`）并缓冲，断线重连后补发漏掉的事件。
- 权限：`canUseTool` 发出权限请求后等待答复。普通工具默认 55 秒超时（`TOOL_APPROVAL_TIMEOUT_MS`），超时即拒绝；答完后广播 `permission_resolved`，让其他标签页收起提示。
- 选择题：`TOOLS_REQUIRING_INTERACTION = new Set(['AskUserQuestion', 'ExitPlanMode'])` 不设超时，前端把答案放进 `updatedInput.answers` 回传。源码注释承认一个限制：在 `auto` 和 `bypassPermissions` 模式下，SDK 不调用这个回调，AskUserQuestion “won't reach the UI”，建议改用 PreToolUse 钩子。
- 中断：`abortClaudeSDKSession` 调用 `instance.interrupt()`；回合进行中还能追加消息（`steerClaudeSDKSession`）。
- 多会话：每个会话一个 SDK 进程；同一会话正在运行时再发消息，返回 `RUN_IN_PROGRESS`。
- 提醒：Web Push（VAPID，网页推送的服务器身份密钥）和 webhook，只覆盖自己发起的回合。
- 终端会话忙闲：`claude-cli-liveness.service.ts` 的 `listBusyClaudeCliSessions` 读 `~/.claude/sessions/<pid>.json`，取 `status === 'busy'` 的记录，再用 `kill(pid, 0)` 和进程启动时间确认进程还活着，借此知道外部 CLI 正在跑哪个会话。注释写着 “Claude Code keeps one file per running session here, named `<pid>.json`”。
- 终端↔网页：终端回合通过监视文件单向同步到网页（`useProjectsState.ts` 的 `setExternalMessageUpdate`）；网页回合不会出现在已打开的终端里，维护者在 #1146 说 Shell 要重启才看得到。[已读源码] + [README]
- 图片和文件：图片转成 base64 `image` 块（`server/shared/image-attachments.ts` 的 `buildClaudeUserContent`）；其他文件只把路径写进提示词（`appendFilesInputTag`）。

**已知问题** [README]

- #28（2025-07）：早期每条消息新建一个会话并重灌历史，浪费 token（模型按它计费的文本单位）。
- #1113（2026-08）：用字符串作 prompt 时，每个回合结束 CLI 就被杀掉，后台任务全丢；`createHeldPromptStream` 就是为它改的。
- #567（2026-03）：手机断线重连后客户端重发命令，并行起了第二个 SDK 调用，token 翻倍。
- #1170（2026-08，开放）：同一会话在磁盘上有两份转录文件时，可能一直显示旧的那份。

### 2.11 overwirehq/claude-code-telegram（原 RichardAtCT/claude-code-telegram）

- 仓库：<https://github.com/overwirehq/claude-code-telegram>，Python 实现，2,838 星，最近提交 2026-12-04（v1.9.0）。原地址 `RichardAtCT/claude-code-telegram` 已改名并重定向到这里。平台只有 Telegram。[已读源码]

**注入机制：Python 版 Agent SDK，每条消息新建一个客户端** [已读源码]

- `src/claude/sdk_integration.py` 的 `ClaudeSDKManager.execute_command` 每次新建 `ClaudeSDKClient(options)`，续聊时设 `options.resume = session_id`。
- `src/claude/facade.py` 的 `_find_resumable_session` 按“用户+目录”找最近一个可续的会话；resume 失败就新开，日志写 “Session resume failed, starting fresh session”。

**各功能** [已读源码]

- 实时输出：`src/bot/utils/draft_streamer.py` 的 `DraftStreamer` 调 Telegram 的 `sendMessageDraft`，每 0.3 秒最多推一次。只在私聊、且开了 `enable_stream_drafts` 时生效；否则编辑一条进度消息。
- 权限：`src/bot/orchestrator.py` 的 `_make_tool_approval_callback` 发出 “Allow / Deny” 按钮，注释写着 “Fails closed (denies) on timeout”。默认关闭，由 `interactive_tool_approval` 开启。`sdk_integration.py` 的注释（引用 #219）记录了一个坑：写进 `allowed_tools` 的工具会被 CLI 直接放行，根本不进回调。
- 选择题：没有处理（grep `AskUserQuestion` 无命中）。
- 中断：`_handle_stop_callback` 设置 `interrupt_event`，`sdk_integration.py` 里 `run_task.cancel()` 取消整个任务。
- 会话：`/new`、`/continue`、`/cd`；开了话题模式时按“聊天:话题”分别保存会话状态（`MessageOrchestrator._apply_thread_routing_context` 里的 `state_key`）。只认自己 SQLite 里的会话：`src/` 下 grep `\.claude/projects|\.jsonl` 无命中，只在 `tests/` 的测试工具里出现，所以终端会话接不上。
- 空闲提醒：没有。`src/notifications/service.py` 的 `NotificationService` 只投递 webhook 和定时任务触发的 Agent 回复（`AgentResponseEvent`），不提醒会话空闲。
- 图片：入站图片转成 base64；出站靠 MCP 工具 `send_image_to_user`（`src/mcp/telegram_server.py`）。

**已知问题** [README]

- #130（2026-03，开放）：用户要会话列表和跨设备续接，即在终端开、在 Telegram 继续，目前做不到。
- #102：不同话题串行处理，一个长任务会卡住别的话题。
- #241（2026-09，开放）：网络抖动时收不到最终回复。
- #73：建话题太快，机器人被 Telegram 封了。

### 2.12 omnara-ai/omnara（旧版 Claude Code 包装器，已下线）

- 仓库：<https://github.com/omnara-ai/omnara>，3,479 星，最近提交 2026-12-05。现在的主干已经转型为“开源托管 Agent 平台”（README 标题 “The open-source managed agent platform”），与本课题无关。旧版的 Claude Code 包装器在 2026-08-05 的提交 `0f96db6630`（“relaunch Omnara as an open-source agent control plane”）中被删除。下面读的是删除前最后一版，提交 `245f4eb76c`（2025-10-28）里的 `src/integrations/cli_wrappers/claude_code/claude_wrapper_v3.py`。[已读源码]

**注入机制：PTY 包装加屏幕抓取，输出读转录文件** [已读源码]

- `ClaudeWrapperV3.run_claude_with_pty` 用 `pty.fork()` 启动 `claude --session-id <agent_instance_id>`，再用 `select`（同时等待多个输入源的系统调用）在 stdin 和 PTY 主端之间转发，用户的终端照常可用。
- `monitor_claude_jsonl` 读 `<agent_instance_id>.jsonl`，把消息发到 Omnara 服务器，网页和手机端可见。
- 空闲判断：`is_claude_idle` 在 `idle_delay` 秒内没再看到 “esc to interrupt” 时认为空闲，随后发起长轮询的 `request_user_input`（每 3 秒一次），等手机端回复。
- 权限：`_extract_permission_prompt` 从终端缓冲区里抓出权限或计划审批的问题和选项。手机端回复的文字会映射成选项编号，对不上时 “defaulting to option {max_option}”（取最后一个选项）。
- 注入：`_write_all_to_master` 写入文字，`time.sleep(0.25)` 后再写 `\r`。
- 中断、多会话、图片：包装器都没有。在 `claude_wrapper_v3.py` 和同目录两个辅助文件里 grep `\x1b`、`interrupt`、`SIGINT`，只命中三类代码：去掉终端控制字符、检测 “esc to interrupt”、本地 Ctrl+C 退出处理，没有远程中断；每次运行包装器只对应一个会话；grep `image|photo` 无命中。#199 就是用户要求能中断。[已读源码] + [README]

**已知问题** [README]：#72（Windows 没有 termios 即 Unix 终端控制接口，跑不起来）、#145（开自动接受时 iOS 通知太多）、#82（终端模拟器复制粘贴异常）、#199（用户要求能中断 Agent）。

### 2.13 其他见到但没有展开的项目

- joewongjc/feishu-claude-code：<https://github.com/joewongjc/feishu-claude-code>，167 星，最近提交 2026-04-14。
  - `claude_runner.py` 的 `run_claude` 每条消息执行 `claude --print --output-format stream-json --verbose --include-partial-messages --permission-mode bypassPermissions [--resume]`。
  - 攒满 `STREAM_CHUNK_SIZE`（`bot_config.py`，默认 20 字）就 PATCH 一次卡片。
  - `handover.py` 的 `_find_session` 用一段“对话中的独特文本”grep `~/.claude/projects/*.jsonl`，找到当前终端会话，再交给机器人 resume。
  - [已读源码]
- Agentchengfeng/claude-channel-feishu：<https://github.com/Agentchengfeng/claude-channel-feishu>，6 星，最近提交 2026-05-20。基本是把官方 Telegram channel 移植到飞书，单文件 `server.ts`。
  - 声明了权限转发，用交互卡片的“允许/拒绝”回发 verdict；`edit_message` 用 `im.message.patch` 实现。
  - 注意 `gate()` 对私聊“no sender allowlist or pairing gate”、对群聊也不查发送者，同时又声明了权限转发，这和官方文档“只在能认证发送者时才声明”的要求相悖。
  - 它在运行时改写（monkey-patch）了 Node SDK 的 `WSClient.handleEventData`，注释说明：SDK 会丢弃 `type !== "event"` 的长连接消息，而卡片回调的 type 是 `"card"`。
  - [已读源码]
- 只看了仓库描述的同类项目 [README]：
  - 飞书 channel 插件：whobot-ai/claude-code-feishu-channel（27 星）、IS908/claude-lark-plugin（7 星，即 #2118 申请收录的那个）。
  - 微信 channel：Johnixr/claude-code-wechat-channel（312 星）。
  - 其他：Eric-Song-Nop/mobvibe（148 星，自称开源版 Remote Control，即 Claude Code 官方的远程控制功能）、yilunzhang/claude-code-slack-bridge（把本地会话绑定到 Slack 频道）、generativereality/ccremote（48 星，Discord 远程审批）。
- ACP（Agent Client Protocol）客户端目录里另有 3 个支持飞书的桥接，2026-12-05 补看，都由桥接程序自己拉起 agent 或事后续接，见 [acp.md](acp.md) 第 5 节：jazzenchen/VibeAround、4t145/lark-acp、yoqu/gonggong-space（共工空间）。[README]

## 3. 飞书相关的具体做法

### 3.1 长连接：怎么收消息

- 现有项目都用官方 SDK 的长连接（WebSocket），不需要公网 IP。
  - cc-connect：Go SDK 的 `larkws.NewClient`（`platform/feishu/feishu.go` 的 `runWebSocket`），也保留 webhook 模式。
  - ruodou 和 claude-channel-feishu：Node SDK 的 `lark.WSClient` 加 `EventDispatcher`，订阅 `im.message.receive_v1`。
  - lark-coding-agent-bridge：封装在 `@larksuite/channel` 里。
  - [已读源码]
- 官方限制（<https://open.larkoffice.com/document/server-side-sdk/java-sdk-guide/handle-events.md>，[README]）：
  - 长连接只支持企业自建应用。
  - 每个应用最多 50 个连接，每初始化一个 client 算一个。
  - 采用集群模式：同一应用开多个客户端时，每条消息只随机投给其中一个。
  - 收到消息后 3 秒内要处理完，否则“会触发超时重推机制”。
  - 由此推出的做法 [推断]：收到后立刻返回，再异步排队处理；按 message_id/event_id 去重；同一个应用不要在多台机器上同时跑桥接，否则消息会被随机分走。
- 卡片按钮回调 `card.action.trigger` 也能走长连接。cc-connect 文档 `docs/feishu.md` 强调必须订阅它，否则“飞书客户端可能会显示加载超时或错误提示”。[README]
  - Node SDK 有个坑：claude-channel-feishu 的 `server.ts` 改写了 `WSClient.handleEventData`，注释说 SDK 会丢掉 `type !== "event"` 的长连接消息，而卡片回调的 type 是 `"card"`。[已读源码]
  - Go SDK 用 `OnP2CardActionTrigger` 注册即可（cc-connect）。[已读源码]
- 补漏：LarkAgentX 每 15 分钟按会话 position 补拉一次长连接漏推的消息（`Listener._catch_up`）。它走的是私有协议，但“断线重连后用历史消息接口补洞”的思路对官方长连接同样适用 [推断]。
- 群消息权限：默认只收得到 @机器人 的群消息，要收全部群消息得申请 `im:message.group_msg`（cc-connect `docs/feishu.md`；ruodou README 也记了这个坑）。[README]
- 话题里的附件：飞书话题中文件和文字不能放在同一条消息，要像 cc-connect 的 `attachment_wait = "mention"` 那样，先暂存附件，等同一个人下次 @机器人 时再一起处理（见 2.2 节）。[README]

### 3.2 流式输出：三种卡片更新方式

1. CardKit 卡片实体加流式文本：cc-connect 的主路径，打字机效果最好。
   - 做法：`SendPreviewStart` 先 `POST /open-apis/cardkit/v1/cards` 建实体，再发 `{"type":"card","data":{"card_id":…}}`；`StreamRichCardText` 用 PUT 推全量文本，`sequence` 加一。[已读源码]
   - 官方文档（<https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/cardkit-v1/card-element/content>，[README]）的要点：
     - `content` 是“新的全量文本内容”，旧文本是新文本的前缀时接着打字机输出。
     - `sequence` 必须严格递增。
     - 频率上限 1000 次/分钟、50 次/秒。
     - 卡片实体有效期 14 天。
     - 卡片 JSON 要设 `streaming_mode: true`；流式模式会“因超时自动关闭”（错误码 200850），但文档没写具体时长。
     - 用户点击回调交互期间不能流式更新（200810）。
     - `update_multi` 必须为 true。
     - content 最多 100000 字符，卡片体积不超过 30KB。
2. 整卡 PATCH `/open-apis/im/v1/messages/:message_id`：joewongjc/feishu-claude-code 每攒 20 个字符 PATCH 一次，cc-connect 在建实体失败时也退回这条路。[已读源码]
   - 官方文档（<https://open.larkoffice.com/document/server-docs/im-v1/message-card/patch.md>，[README]）：单条消息 5 QPS（每秒请求数），整体 1000 次/分钟、50 次/秒；只能更新 14 天内的消息；卡片不超过 30KB；更新前后的卡片都要显式声明 `"update_multi": true`；只能更新 `interactive` 类型的消息。
   - 按 5 QPS 算，每 20 个字更新一次很容易超频 [推断]。
3. `@larksuite/channel` 的 `channel.stream`：lark-coding-agent-bridge 的做法，卡片的创建和更新交给 SDK（SDK 内部是否节流没有核实）。有个坑：SDK 会立刻发出卡片，如果没有内容就留下一张 “(no content)” 空卡，所以项目包了一层 `createLazyProgressStream`，等有内容再开流。[已读源码]

节流与降级的实际取值：

- cc-connect 进度卡的刷新间隔是 1500 毫秒（`ProgressUpdateInterval`）。[已读源码]
- 卡片超限要退回纯文本：lark-coding-agent-bridge #152 里，表格太多（230099/11310）时卡片发不出去，用户看到的永远是“正在思考”。cc-connect 提供 `enable_feishu_card = false` 全局退回纯文本。[README]
- 长文本要切段：ruodou 每 12000 字发一段，注释写着“卡片有长度上限”。[已读源码]
- 安静模式：companion 每个会话只有一张卡片，原地更新，只在需要人（权限、提问）或回合结束时发出会响铃的消息。[README]
- 官方 Telegram 插件的说明 “Edits don't trigger push notifications” 在飞书上同样成立：原地更新卡片不会提醒，回合结束要另发一条消息 [推断]。

### 3.3 交互卡片：权限与选择题

- 权限卡：cc-connect 的 `sendPermissionPrompt` 用橙色标题，按钮为“允许 / 拒绝 / 全部允许”。companion 只有“允许一次 / 拒绝”，因为 channel 的 verdict 是封闭枚举 `allow | deny`。[已读源码] + [README]
- 选择题卡：cc-connect 的 `sendAskQuestionPrompt` 一次渲染一题，单选题每个选项一行按钮，多选题改成编号列表、让用户回复编号。注释记录了 #1658：按钮放在 column_set 分栏里时，飞书手机端点击无响应，要用扁平的 action 行。[已读源码]
- 回调值里要带上会话和请求 ID：cc-connect 的选择题按钮值是 `askq:<requestID>:<题号>:<选项号>`。cc-connect #1070 的用户分析是，审批卡片的回调没带会话 ID，点“允许”后被路由到新会话，Agent 回答“我并没有看到之前有 permission 请求”。[已读源码] + [README]
- 答完要把卡片改成终态（例如 “✓ Allowed once”），避免被重复点击。[README] companion `docs/feishu-experience.md`

### 3.4 会话组织与开通

- 一个话题一个会话：
  - lark-coding-agent-bridge 的 `scopeFor` 对话题群用 `chatId:threadId`。
  - ruodou 安装时自建一个 `chat_mode: 'topic'` 的话题群，每个本地会话开一个话题，回复用 `reply_in_thread: true`。
  - LarkAgentX 的 `anchor` 范围是“会话+话题”。
  - [已读源码]
- 扫码建应用：
  - ruodou 的 `registerApp` 走设备码流程：`POST https://accounts.feishu.cn/oauth/v1/app/registration`，参数 `action=begin`、`archetype=PersonalAgent`，再轮询 `action=poll`，拿到 `client_id`/`client_secret` 和扫码人的 `open_id`（用作唯一主人）。
  - lark-coding-agent-bridge 调用 `@larksuite/channel` 的 `registerApp` 做同样的事。
  - [已读源码]
  - cc-connect 文档说扫码新建时“飞书通常会同时预配权限与事件订阅”。[README]
- 回执：cc-connect 用 `addReaction`/`AddDoneReaction` 给消息加表情，表示“收到 / 完成”。LarkAgentX 的 `_ack` 注释提醒，用个人账号点表情会让对方的消息变成已读；机器人身份没有这个问题。[已读源码]
- 与飞书官方工具的关系：官方 CLI larksuite/cli 的 `internal/binding/lark_channel.go`（`LarkChannelRoot`）会读 lark-coding-agent-bridge 的配置文件。`@larksuite/channel`（官方 npm 作用域，2026-06 发布）提供了收事件、流式回复、卡片交互、扫码注册等能力，自己写桥接时可以直接用。[已读源码] + npm 元数据
- 个人账号逆向协议（LarkAgentX）不建议采用，风险见 2.3 节。[推断]

## 4. 可借鉴的设计

下面按用户的需求逐项对照现有做法。凡是“组合起来用”的建议，都是 [推断]，没有项目完整做过。

### 4.1 远程输入怎么进同一个会话（决定终端能否随时接管）

| 做法 | 先例 | 好处 | 代价 |
|---|---|---|---|
| 交互式 Claude 跑在 tmux 里，远程用 `send-keys` 打字 | ccbot、cc-connect tmux 后端、happy 守护进程 | 真正是同一个进程，终端 `tmux attach` 就能接管，远程回合以原生界面出现在终端里；不受 channels 预览期限制，任何登录方式都行 | 权限框、选择题只能抓屏识别再发按键（ccbot `terminal_parser.py` 的 `extract_interactive_content`），Claude Code 一改界面就可能失效；用户必须在 tmux 里开会话 |
| 官方 channels | 官方插件、companion | 协议有文档；权限框终端和飞书同时有效、先到先得；入站消息在终端可见 | 研究预览；自写的 channel 每次要 `--dangerously-load-development-channels` 并交互确认；只支持 claude.ai/Console 登录；AskUserQuestion 和计划审批不能转发；回复要靠 Claude 主动调用工具 |
| 跨会话收件 socket | ruodou | 不改启动方式，桌面版和终端都能接，任何登录方式都行 | 未公开、随时会变；消息被当成“另一个会话发来的”，不能当作批准；必须靠钩子拿令牌 |
| 单进程轮换（本地原生界面 ↔ 远程 SDK，切换时 resume） | happy | 两边各用最合适的接口：远程能完整处理权限和 AskUserQuestion，本地是原生界面 | 切换要结束对方进程；切换期间的终端输入、会话 ID、重复进程问题很多（见第 5 节）；远程期间终端只是只读日志 |

可以考虑的组合 [推断]：

- 会话由用户在 tmux 里正常启动，加载一个自写的飞书 channel，负责送消息和转发权限（先到先得）。
- 钩子负责事件：SessionStart 登记、Stop 和 StopFailure 做完成提醒、PreToolUse（matcher AskUserQuestion）提示有选择题。
- 选择题这类 channel 管不到的交互，退回 tmux 发按键（ccbot 的方式），或者只通知、让用户回终端（companion 的方式）。
- 不能用开发参数的会话降级为“只通知、不接收”，companion 就是这么处理的。

### 4.2 输出同步（飞书看实时输出，终端回合也同步过去）

- 监视转录文件 `~/.claude/projects/<编码后的路径>/<session>.jsonl`。
  - happy 的 `createSessionScanner`、ccbot 的 `SessionMonitor`（按字节偏移读、mtime 缓存、`/clear` 截断后重置）、claudecodeui 的 chokidar 都这么做。[已读源码]
  - 这样终端里打的话和 Claude 的回复都能同步到飞书，不必抓屏。[推断]
  - 路径编码：lark-coding-agent-bridge 的 `encodeCwd` 把非字母数字字符换成 `-`。[已读源码]
- 回合结束取最终回复：ruodou 在 `Stop` 钩子触发后等 800 毫秒，再读转录文件末尾。[已读源码]
- 进度：companion 用 `PostToolUse` 钩子驱动“会话卡片”。cc-connect 和 lark-coding-agent-bridge 从 stream-json 事件流渲染。[已读源码]
- 终端侧输入在飞书里标注来源，例如 ruodou 的 “🖥 桌面：…”；从飞书注入的消息加前缀说明来源（`PHONE_NOTE`）。[已读源码]

### 4.3 会话发现、绑定与忙闲判断

- SessionStart 钩子上报 `session_id` 和 `transcript_path`：happy 用 `generateHookSettingsFile` 加 `--settings`，ccbot 用 `hook.py` 加 `TMUX_PANE`，ruodou 和 companion 写进 `~/.claude/settings.json`。[已读源码]
- 只镜像交互会话：ruodou 用 `CLAUDE_CODE_ENTRYPOINT` 过滤，避免脚本里的 `claude -p` 刷屏。[已读源码]
- 判断终端会话忙还是闲：claudecodeui 读 `~/.claude/sessions/<pid>.json` 的 `status`，再用 `kill(pid, 0)` 加进程启动时间确认进程还活着。可以用来防止两边同时写，也可以作为空闲提醒的依据。[已读源码]
- 精确投递：companion 在会话卡片里放输入框，回复只投给那张卡片对应的会话；直接在聊天里打字时，只投给唯一能接收的会话，否则不投。[README]

### 4.4 权限与选择题

- 无头会话：
  - 用 `--permission-prompt-tool stdio` 的 `can_use_tool` 控制协议（cc-connect 的 `handleControlRequest`/`RespondPermission`），或 SDK 的 `canUseTool`（happy、claudecodeui）。[已读源码]
  - AskUserQuestion 的答案以 `updatedInput.answers` 返回：cc-connect 的 `buildAskQuestionResponse`、happy iOS 端的 `AgentCommunications.swift`。[已读源码]
  - 注意 auto/bypass 模式下 `canUseTool` 不会被调用（claudecodeui 的注释）。[已读源码]
- 交互会话：
  - 权限用 channel 的 permission relay，`request_id` 是 5 个字母，终端和远端先到先得。[README]
  - AskUserQuestion 目前没有官方的远程作答途径（companion `docs/feishu-experience.md`；官方 channels-reference 只列了工具审批可转发）。[README]
  - PreToolUse 钩子能否代答 AskUserQuestion，没有找到先例：在所有克隆仓库里 grep 同时含 `PreToolUse` 和 `AskUserQuestion` 的文件，只有 companion（仅通知）和 claudecodeui（一句注释建议）。需要实验 [推断]。
- 回调值带会话和请求 ID，答完把卡片改成终态（见 3.3）。[推断]
- 超时策略：claudecodeui 普通工具 55 秒不答即拒绝，选择题不设超时；claude-code-telegram 60 秒不答即拒绝，可配置。[已读源码]

### 4.5 中断、空闲提醒和防重复

- 中断：
  - 交互会话：给会话进程发一个 SIGINT（companion 的 `interruptProcess`，注释说一次 SIGINT 只停当前回合）。[已读源码]
  - SDK 会话：调用 `interrupt()`（claudecodeui 的 `abortClaudeSDKSession`）。[已读源码]
  - tmux：发 `Escape` 键（ccbot 的 `esc_command`；它的按键面板另有 `C-c`）。[已读源码]
  - 无头 stream-json 会话：写一条 `control_request`（`subtype: interrupt`），回合结束、进程保留；等不到确认再关 stdin、SIGTERM、SIGKILL（cc-connect 的 `claudeSession.CancelTurn`）。桥接程序自己常驻 Claude 进程时用这条。[已读源码]
- 空闲提醒（会话闲下来时机器人提醒）：
  - Stop、StopFailure 钩子：ruodou、companion、Claude-Code-Remote。
  - PreToolUse（AskUserQuestion）钩子：companion。
  - happy 远程模式按 `permission`、`question`、`done` 三类推送。
  - omnara 旧版用 “esc to interrupt” 是否消失判断空闲。
  - 默认要安静：omnara #145 抱怨通知太多；companion 的原则是 “Notify on attention. Summarize on completion.”
  - [已读源码] + [README]
- 防重复、防自回环：
  - 按消息 ID 去重，3 秒内返回（见 3.1）。
  - 用文件锁保证同一账号只在一处运行（LarkAgentX 的 `AccountLock`/`UserLock`）。
  - 区分自己发出的消息，避免回显再次触发：LarkAgentX 的“和自己的会话”处理；Claude-Code-Remote #3 就是同一个邮箱收发导致死循环。
  - [已读源码] + [README]
- 安全：
  - 只认主人：ruodou 只认 `owner_open_id`；官方插件靠配对加白名单。[README]
  - 按发送者而不是群来做准入（官方 channels-reference 的 “Gate on the sender's identity, not the chat or room identity”）。[README]
  - 权限提示只发给主人（官方插件 #6535 的教训）。[README]
  - 桥接程序的密钥不要泄漏进 Claude 的环境（ccbot #39）。[README]

## 5. 踩过的坑

### 5.1 同一会话、两个进程

- 正在使用的会话不能被第二个进程接管。cc-connect 维护者在 #1157 说：“A session that is currently in use is also already claimed by that process, so `--resume` on it will not give you a second view of it either.” [README]
- claudecodeui #1146：Chat 和 Shell 打开同一会话，是两个各自推理的进程，Shell 要重启才看得到 Chat 的内容。[README]
- happy 的模式切换问题反复出现 [README]：
  - #932：远程→本地切换时新建了会话，丢了上下文，靠复用 session 对象修复。
  - #430：两个进程抢终端输入。
  - #301、#424、#1148：切回本地后输入错乱。
- happy 的应对 [已读源码]：
  - spawn 前对 stdin 调用 `setBlocking(true)`，清掉 Ink 留下的 O_NONBLOCK（`claudeLocal`）。
  - 退出远程界面时用 `cleanupStdinAfterInk` 排空残留按键。
  - 提供 Ctrl-T，避免连按空格时多出来的空格漏进下一个界面。
- 首轮失败后会话 ID 被占用：LarkAgentX 的 `CliBackend._abandon_first_turn` 注释写道，claude 可能已经按这个 ID 建了会话文件，下次再用 `--session-id` 会报 “Session ID … is already in use”。[已读源码]
- `/new` 没清掉旧的会话 ID，又 resume 回旧对话（cc-connect #238）；会话超时后默认 `--continue`，导致上下文漂移（cc-connect #492）。[README]

### 5.2 SDK 与 `-p` 模式

- SDK 建的会话会从 `claude --resume` 选择器里消失：SDK 默认 `CLAUDE_CODE_ENTRYPOINT=sdk-ts`，选择器会过滤 SDK 入口的会话。happy 预设为 `remote_mobile` 解决（`happyEntrypoint.ts` 的 `resolveHappyEntrypoint`，#1202）。[已读源码]
- `-p` 模式下选择题和计划审批被禁用。官方文档原文：“tools that need terminal input, such as multiple-choice questions and plan mode approval, are disabled”。[README]
  - 但模型仍会调用 AskUserQuestion，于是 lark-coding-agent-bridge #62 的卡片停在 “❌ AskUserQuestion”，一天踩 4 次。[README]
- auto/bypass 模式下 `canUseTool` 不会被调用，AskUserQuestion “won't reach the UI”（claudecodeui 源码注释）。[已读源码]
- 写进 `allowed_tools` 的工具会被 CLI 预先放行，不进回调（claude-code-telegram 注释，#219）。[已读源码]
- 用字符串作 prompt 时，每回合结束 CLI 就被杀掉，后台任务全丢（claudecodeui #1113）。cc-connect 注释说 `--replay-user-messages` 会让 CLI 读完队列就退出，导致会话内的 `/compact` 失效（#1736）。[README] + [已读源码]
- 子进程 stdout 没有立刻消费，首条消息卡在 “thinking”（lark-coding-agent-bridge #21）。[README]
- root 或 sudo 下不允许 `bypassPermissions`：cc-connect 自动降级为 auto（`newClaudeSession` 的注释），lark-coding-agent-bridge #40 则直接卡住。[已读源码] + [README]
- 计费口径变过：飞书官网那篇 lark-channel-bridge 教程称 2026-06-15 起 “claude -p 和 Agent SDK 的使用将独立计费”。但 Anthropic 帮助中心 <https://support.claude.com/en/articles/15036540> 的 “Update June 15” 说该变更已暂停：用 Claude 订阅登录时，Agent SDK 和 `claude -p` 仍计入订阅额度。以官方页面为准，上线前要再核一次。[README]

### 5.3 往终端里打字和抓屏

- Enter 发得太快会被当成换行：ccbot 在文本和 Enter 之间等 0.5 秒（`TmuxManager.send_keys`），omnara 旧版等 0.25 秒；`!` bash 模式要先单独发 `!` 再等 1 秒。[已读源码]
- 抓屏很脆弱 [README]：
  - Claude-Code-Remote #27：通知里总是 “No Claude response”。
  - ccbot #72：Claude 经 bash 再起一个 claude 时解析失效。
  - happy #929：Claude 升级后转录文件名变了，ENOENT 死循环。
- 反面教材：Claude-Code-Remote 的 `TmuxInjector.handleConfirmations` 一看到权限框就自动选 “Yes, and don't ask again”；omnara 旧版遇到无法匹配的回复就默认选最后一个选项。[已读源码]
- 默认配置走不通：Claude-Code-Remote 默认 `INJECTION_MODE` 是 `pty`，但 `ptyPath` 从来没被写入（#24）。[已读源码]

### 5.4 官方 channels

- 自写的 channel 每次启动都要开发参数加交互确认；这个参数在 `-p` 和 Agent SDK 下被忽略；Bedrock/Vertex 不可用；Team/Enterprise 要管理员打开。[README] channels 文档
- 模型只在它觉得该回话时才调 `reply`，最后还得靠 Stop 钩子兜底（ruodou README 放弃 channels 的第三条理由）。[README]
- 计划审批和权限提示让 channel 沉默（官方插件 #843）。现在权限能转发，计划审批仍不能。[README]
- 旧会话的插件进程不退出，继续占着长轮询，新会话收不到消息（官方插件 #970、#2229）。飞书长连接是集群模式随机投递，残留进程会随机吞掉消息，风险类似 [推断]。
- 权限提示会发给白名单里的每个人（官方插件 #6535）。[README]
- meta 的键里带连字符会被静默丢弃；会话没登记 channel 时，通知也被静默丢弃，不报错。[README] channels-reference

### 5.5 跨会话收件 socket（ruodou 记录） [README]

- 比会话启动得早的常驻进程发的消息会被静默丢掉，必须每次现起一个进程发送，并回读转录文件确认。
- `~/.claude/sessions/*.key` 里的令牌无效，只有会话子进程环境里的 `CLAUDE_CODE_MESSAGING_TOKEN` 能用。
- 注入的消息被当成“另一个会话发来的”，不能当作批准。
- 机制未公开，Claude Code 升级就可能失效（作者在 2.1.3xx 上实测）。

### 5.6 飞书侧

- 卡片超限没有降级，用户看到的永远是“正在思考”（lark-coding-agent-bridge #152，错误码 230099/11310）。[README]
- 按钮放在 column_set 分栏里时，手机端点击无响应（cc-connect #1658，见 `sendAskQuestionPrompt` 的注释）。[已读源码]
- 审批回调被路由到新会话（cc-connect #1070，维护者称 v1.3.3-beta.4 合并的 PR #1080 给 `Platform` 字段加了读写锁，“很可能已经修复”）；机器人回复了上一条消息的答案（#814）。[README]
- Node SDK 的长连接客户端会丢掉卡片回调，需要打补丁（claude-channel-feishu 在 `server.ts` 里改写 `WSClient.handleEventData`）。[已读源码]
- 流式模式会超时自动关闭（200850），点击回调期间不能流式更新（200810）。整卡 PATCH 单条消息限 5 QPS。[README] 官方文档
- 一键建的应用在群里只收 @机器人 的消息（ruodou README）。[README]
- 卡片内容含代码块时，代码块前后要去掉空格，否则可能渲染失败。[README] CardKit 流式更新文档
- API 配额：LarkAgentX #35 有用户说 Lark 国际版限制每月 10000 次调用，不够用。有报道（<https://www.ithome.com/0/926/989.htm>，抓取时返回 403）称飞书免费版额度已从每月 1 万次提高到 100 万次，未核实。流式卡片每次更新都是一次调用，免费版租户要先确认额度。[README] + [推断]
- 网络和休眠：机器睡眠就离线。ruodou 把钩子事件先落盘、恢复后补发（超过 1 小时丢弃）；飞书官网文章建议合盖时搭配 Amphetamine（一款阻止 Mac 休眠的工具）。lark-coding-agent-bridge 提供 `/reconnect` 强制重连。[README]

### 5.7 非官方协议（LarkAgentX） [README]

- 项目自述：走网页版内部协议，“不是官方接口”，自动收发消息“可能触发风控，导致账号受限或被封，后果自负”。
- 协议会悄悄改：#5（2025-06）解析失败，作者回复“不会接口改了吧”。
- Cookie 一般只能用一天，网页端也会被登出（#11，2025-08）。
- 仓库没有许可证（#29）。

### 5.8 未发现的内容（以及搜过什么）

- 没有找到在交互会话里远程回答 AskUserQuestion 的实现。搜法：在全部克隆仓库里 grep 同时含 `PreToolUse` 和 `AskUserQuestion` 的文件；ccbot 是靠抓屏发按键绕过去的。[已读源码]
- 没有找到飞书官方出品、面向 Claude Code 的 channel 插件。搜过 claude-plugins-official 的插件目录和 issue（只有 #2118 的第三方收录申请）。`@larksuite/channel` 是通用的 Channel SDK，不是 Claude Code channel。[已读源码] + npm 元数据
- cc-connect 里没有检测“终端是否正在使用该会话”的代码。grep 过 `claude/sessions`、`already in use`、`in use by`，只命中无关内容。[已读源码]
