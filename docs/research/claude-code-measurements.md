# Claude Code 接入与忙时行为实测（2.1.353）

- 日期：2026-12-21
- 对应票：票 07（`docs/wayfinder/relay-plan/tickets/07-task-measure-claude-code.md`，按两份调研文末的待实测清单在本机实测 Claude Code）
- `claude --version`：`2.1.353 (Claude Code)`
- 状态：完成。原始日志都在 `.lab/`（仓库根目录下的实验目录，已写进 `.gitignore`，不入库）。下文的证据路径都相对仓库根目录 `/Users/bytedance/Developer/personal/Relay/`。

## 环境

- **配置目录**：每次启动都带 `CLAUDE_CONFIG_DIR="$HOME/.claude-ng2"`。这个目录里的 `settings.json` 是指向 `~/.claude/settings.json` 的符号链接，所以用户设置照常加载。
- **模型**：每次都带 `--model haiku`。界面显示 `Haiku 5.5`，钩子输入里是 `claude-haiku-5-5`。
- **托管设置守卫**（公司托管设置让 Claude Code 自动加载的内置安全插件 `cc-plugin-sec-default`，下称守卫）：生效。
  - debug 日志原文：`cc-plugin-sec-default@builtin seated outermost: this machine has managed settings`。
  - 守卫跳过测试插件的 `classic.*` 钩子：`relaylab-probe-perm900: classic.PermissionRequest bypassed by cc-plugin-sec-default (tier user); beneath runs`。
  - 出处：`.lab/logs/01-selfcheck/debug.log`。
- **权限模式**：一律 `--permission-mode manual`。
  - 2.1.353 的 `--permission-mode` 只有 acceptEdits、auto、bypassPermissions、manual、dontAsk、plan 六个值，没有 `default`；`manual` 在钩子输入和引擎状态里写作 `default`。
  - 没用过 bypass（跳过权限确认的模式）、auto（由分类器代批的模式）或 `--dangerously-skip-permissions`。
  - 例外有两处：计划确认用 `--permission-mode plan` 起；后台会话隔离的补测用 `acceptEdits`（只自动批准工作目录里的文件编辑）。
- **启动包装** `.lab/bin/cc`：用 `env -i` 启动 `~/.local/bin/claude`，只保留这几样：
  - HOME、PATH、TERM、LANG、TMPDIR；
  - 代理变量 `http_proxy`、`https_proxy`（及大写），值为 `http://127.0.0.1:7890`；
  - 标记变量 `RELAYLAB_MARKER`。

  父会话带的 `CLAUDE_*` 变量都不传。
- **加载方式**：测试插件只经 `--plugin-dir` 加载。测试用设置只经 `--settings .lab/settings/base.json` 叠加：放行 `sleep`、`touch`、`echo`、`seq`，挂上 Interrupt、UserPromptSubmit、Notification、Stop、PostToolUse 的记录钩子。
- **终端**：用 GNU screen 4.00.03 驱动，会话名都以 `relaylab-` 开头，窗口 200×50，`TERM=xterm-256color`。screen 取屏会把非 ASCII 字符写坏，截屏文件里的乱码就是这么来的。
- **工作目录**：`.lab/w/<场景>`。全程没出现信任框：自检截屏底栏是 `manual mode on`（`.lab/logs/01-selfcheck/screen-01-startup.txt`），所有 `screen-*.txt` 里都没有 `trust` 字样。
- **负载与用量**：
  - `uptime` 负载在 4 到 9 之间。
  - 同时在跑的测试用 Claude Code 会话不超过 2 个。
  - 截屏里出现过 `You've used 82% of your weekly limit`（`.lab/logs/T4-drafts/screen-04-b-after.txt`）。这是可选的 ACP 三条没做的原因之一，见第 10 节。
- **Claude Code 自己写进配置目录的东西**：会话记录写在 `~/.claude-ng2/projects/` 下，`.lab/w/*` 共 39 个目录；后台会话写在 `jobs/`，已随 `claude rm` 删掉。我没有直接写过这个目录。`~/.claude-ng2/.claude.json` 里没有新增 `.lab` 项目记录。

## 方法

- **探针插件**：放在 `.lab/plugins/probe*`，源码 `.lab/src/probe.ts`。里面的 mod（插件里跑在 Claude Code 进程内的 JS/TS 钩子模块）做四件事：
  - 记录 `session.start`、`session.state`、`session.stop`、`turn.start`、`turn.complete`、`prompt.submit` 等事件，经 `$.http.fetch` 的 `socketPath` 发给桥接进程；
  - 长轮询取命令，按命令调用 `$.prompt.submit`、`$.turn.abort`、`$.prompt.read`；
  - 在 `tool.call` 里处理 AskUserQuestion、ExitPlanMode 和 Write；
  - 用 `.lab/src/probe.ts` 的 `raceNext` 抢答：先调 `next(e)` 但不等它，让它和手机答案赛跑。
- **旁观插件**：`.lab/src/observer.ts`，只记事件，用来看探针自己听不到的提交。
- **权限钩子**：放在 `hooks/hooks.json` 的 `hooks.PermissionRequest`，是一个命令钩子，源码 `.lab/src/perm_hook.py`。
  - 它把请求存盘，打心跳，记下收到的信号，等到「手机」的答复文件后原样输出。
  - matcher 是 `Bash|Write|Edit|ExitPlanMode`，`timeout` 分 900、20、86400 秒三版，由 `.lab/bin/build_plugins.py` 生成。
- **桥接进程**：`.lab/bin/bridge.py`，代替电脑端常驻进程。
  - 在 Unix socket `.lab/run/bridge.sock` 上收事件、发命令、分发答复。
  - 选择题的答复按 `tool_use_id`（每次工具调用的唯一标识）配对，权限请求的答复按钩子进程号配对。
- **驱动脚本**：
  - 公共部分是 `.lab/bin/lab.py` 的 `Sess`：起 screen、打字、按键、取屏、读会话记录。
  - 各条用例分在 `.lab/bin/t1.py`、`t2.py`、`t3.py`、`t4.py`、`tb.py`、`t9bg.py`、`t9e.py`。
  - SDK（Anthropic 官方「用程序驱动 Claude Code」的库 `@anthropic-ai/claude-agent-sdk`，本地装在 `.lab/sdk/`，版本 0.3.353）的用例在 `.lab/sdk/t13.mjs`。
- **场景目录里的文件**：
  - `events.jsonl`：mod 事件原文。JSONL 指每行一个 JSON 的记录文件。
  - `perm/perm.log`：钩子进程日志。
  - `interrupt.log`、`ups.log` 等：设置钩子收到的输入原文。
  - `screen-*.txt`：取屏。
  - `debug.log`。
  - `transcript.jsonl`：会话记录的副本。
  - `summary.txt`：驱动脚本的判读输出，不是原始日志。引用时以原始文件为准。
- **标签**：[实测] 指这次在本机跑出来的结果，附日志路径和原文；[推断] 指由实测推出、没有直接看到的结论。
- **编号**：
  - 「接入 Tn」是 `docs/research/claude-code-attach-surfaces.md`（下称接入调研）第 4 节待实测清单的第 n 条；
  - 「忙时 Tn」是 `docs/research/claude-code-busy-input.md`（下称忙时调研）第 8.1 节的第 n 条；
  - 「ACP 第 n 条」是 `docs/research/acp-protocol.md` 待实测清单的第 n 条。ACP 指 Agent Client Protocol，编辑器和 Agent 之间的开放协议。
- **其他用词**：
  - worktree：git 的工作树，同一仓库在另一个目录里的检出，通常在单独的分支上；
  - MCP：Model Context Protocol，Claude Code 接外部工具的协议；
  - uuid：通用唯一标识符，这里指 SDK 给每条用户消息带的 ID；
  - matcher：钩子配置里按工具名匹配的规则；
  - changelog：Claude Code 官方的版本更新记录。

## 0. 结论先行

### 0.1 总表

「结果」判的是「问题」那一格里那句话本身：「不成立」只说明那句描述不对，不等于这条接入路线走不通。

| 编号 | 问题 | 结果 | 证据位置 |
|---|---|---|---|
| 自检 1 | 用 `--plugin-dir` 加载的测试插件，mod 事件在守卫下照常运行 | 成立 | `.lab/logs/01-selfcheck/events.jsonl` |
| 自检 2 | 同一插件 `hooks.json` 里的 `PermissionRequest` 钩子在守卫下运行 | 成立 | `.lab/logs/01-selfcheck/perm/perm.log` |
| 自检 3 | 在 `.lab` 的子目录里启动，不出信任框 | 成立 | `.lab/logs/01-selfcheck/screen-01-startup.txt` |
| 自检 4 | 阳性对照：一次 Esc 同时记到 `session.stop` 和 Interrupt 钩子；终端回车能被 `prompt.submit` 钩子听到 | 成立 | `.lab/logs/01-selfcheck/` |
| 接入 T1 | 权限请求：终端框照弹、插件能答、先答先得、另一方能得知已处理 | 成立 | `.lab/logs/T1-abcg/`、`T1-c2/`、`T1-d/`、`T1-e/`、`T1-f/` |
| 接入 T2 | 选择题：同样四点，40 秒执行上限下能长时间挂着等 | 成立 | `.lab/logs/T2-main/`、`T2-f600fetch/`、`T2-f600timer/` |
| 接入 T4 | 插件提交（空闲时、忙时、被钩子拦下时）都不碰终端草稿和光标 | 成立 | `.lab/logs/T4-drafts/` |
| 忙时 T5（↑） | 终端按 ↑ 不会把插件的排队项拉进输入框，只取回终端自己的排队项 | 成立 | `.lab/logs/B-t5p/`、`B-t5m/` |
| 忙时 T5（Esc） | 终端按 Esc 时插件的排队项被丢弃，返回 `drop`，不进输入框 | 成立 | `.lab/logs/B-t5e/` |
| 第 4 项之一 | 终端按 Esc 后插件提交被拒，原文 `the session was stopped and nobody has sent input since` | 成立 | `.lab/logs/01-selfcheck/`、`B-t9/` |
| 第 4 项之二 | 终端 Esc 时 `session.stop` 带 `source: user`、`via: terminal` | 成立 | `.lab/logs/01-selfcheck/events.jsonl` |
| 第 4 项之三 | 插件 `$.turn.abort` 时正在跑的 Bash 转到后台，跑完自己开一轮 | 成立 | `.lab/logs/B-t10/` |
| 接入 T3 | 计划确认：钩子返回 allow 加 `updatedInput`，关掉计划框并退出计划模式 | 成立 | `.lab/logs/T3-a/`、`T3-b/`、`T3-c/`、`T3-d/` |
| 接入 T9 之一 | `claude --bg` 能用 `--plugin-dir` 加载测试插件 | 成立 | `.lab/logs/T9-bg.out` |
| 接入 T9 之二 | 后台会话的环境来自后台服务首次启动时的环境，不来自后来的调用方 | 成立 | `.lab/logs/T9-bg.out` |
| 接入 T9 之三 | 没人附着时，权限请求、选择题、计划确认都能从「手机」答 | 成立 | `.lab/logs/T9-bg/perm/`、`T9-bg.out` |
| 接入 T9 之四 | `claude attach` 之后，终端和 mod 都能发话，互相看得见 | 成立（各测一轮） | `.lab/logs/T9-bg/attach-final-tail.txt` |
| 接入 T9 之五 | git 仓库里的后台会话能直接在所选目录里改文件 | 不成立：被强制先进 worktree，且被指示自动 commit、push | `.lab/logs/T9-bg/events.jsonl`、`transcript-f91e59c5.jsonl` |
| 接入 T9 之六 | 启动时加 `--settings <文件>`，文件内容 `{"worktree":{"bgIsolation":"none"}}`，能按会话关掉隔离 | 成立（一次，加对照） | `.lab/logs/T9-iso/` |
| 忙时 T1 | 终端回车的消息在工具结束后同回合进入 | 不成立：约 1.7 秒后 Bash 被转后台，消息同回合立即读到 | `.lab/logs/B-t1/` |
| 忙时 T2 | 纯文字生成中回车，本轮结束后新开一轮 | 成立 | `.lab/logs/B-t3/`（第二段）、`B-t2/` |
| 忙时 T3 | 多条排队：工具间隙里逐条进同一回合；回合结束时排着的多条合成一个新回合 | 成立（形态见 8.3） | `.lab/logs/B-t3/` |
| 忙时 T4 | `Ctrl+X Enter` 和回车在引擎层一样排队 | 不成立：它不触发转后台，等工具结束后同回合进入；钩子里 `wait` 为 `true` | `.lab/logs/B-t4qs/` |
| 忙时 T6 | `Ctrl+X Ctrl+S`（原生「立即送达」，下称 send now）三种情形与文档一致，且不算停止 | 成立 | `.lab/logs/B-t6/` |
| 忙时 T7 | 终端 Esc 时前台 Bash 被杀，不是转后台 | 成立 | `.lab/logs/01-selfcheck/` |
| 忙时 T8 | 终端 Esc 后，已在后台的 shell 继续跑，跑完自己开一轮 | 成立 | `.lab/logs/B-t8/` |
| 忙时 T9 之一 | 终端 Esc 时已排队的消息随即作为新一轮发出（文档的说法） | 成立 | `.lab/logs/B-t9/` |
| 忙时 T9 之二 | 刚发出、还没开始回复的那句被 Esc 拉回输入框（changelog 的说法） | 成立 | `.lab/logs/B-t9/` |
| 忙时 T9 之三 | Esc 后自动发出的排队消息，会解除插件提交的闸门 | 不成立 | `.lab/logs/B-t9/` |
| 忙时 T10 | `$.turn.abort` 时 Bash 转后台（复测） | 成立；子代理、网页抓取、MCP 工具未测 | `.lab/logs/B-t10/` |
| 忙时 T11 | `wait: false` 加 `asUser`：工具结束后同回合进入，进入时 resolve，草稿不变 | 成立；模型读到的形态和权限后果未测 | `.lab/logs/B-t11/` |
| 忙时 T12 | 插件的默认提交不会被终端 send now 一起带走 | 成立 | `.lab/logs/B-t12/` |
| 忙时 T13 之一 | SDK `priority: 'now'` 加 `uuid`、`origin: {kind: 'human'}`：转后台，同回合读到 | 成立 | `.lab/logs/T13-sdk/now-human.jsonl` |
| 忙时 T13 之二 | SDK `'now'` 不带 human：中断本轮，下一轮读到 | 不成立（一次）：没打断正在跑的 Bash，等它跑完才截断本轮 | `.lab/logs/T13-sdk/now-plain.jsonl` |
| 忙时 T13 之三 | SDK `'next'` 工具结束后同回合读到；`'later'` 等本轮结束再开一轮 | 成立 | `.lab/logs/T13-sdk/next.jsonl`、`later.jsonl` |
| 忙时 T13 之四 | `interrupt()` 回执的 `still_queued` 列出之后仍会运行的排队消息 | 成立 | `.lab/logs/T13-sdk/interrupt.jsonl` |
| 忙时 T13 之五 | 不声明 `perTaskStopAffordance` 时，`interrupt()` 会杀掉后台任务 | 不成立（两种条件各一次，只测了后台 Bash） | `.lab/logs/T13-sdk/bg-nopts.jsonl`、`bg-pts.jsonl` |
| 忙时 T13 之六 | `cancel_async_message`、`cancel_queued`、顺序用例 | 未测 | 第 10 节 |
| 忙时 T14 | 快捷键面板里没有回合级暂停 | 成立；`/workflows` 未查 | `.lab/logs/B-t14/` |
| 接入 T5、T6、T7、T8、T10、T11 | 见第 10 节 | 未测 | 第 10 节 |
| ACP 第 1、2、5 条 | 见第 10 节 | 未测 | 第 10 节 |

### 0.2 闸门 T1、T2 的结论

**闸门通过。** 在 2.1.353、守卫已加载的条件下，T1 和 T2 都成立：

- 终端框照常弹出；
- 插件侧能答：权限请求走 `hooks.json` 的 `PermissionRequest` 钩子，选择题走 mod 的 `tool.call`；
- 谁先答算谁，后到的答复不生效；
- 终端先答时，插件侧能从 mod 的信号得知。

这证实了接入调研 0.1 第 2 条「终端框照常弹、手机也能答、谁先答算谁」，此前只有 2.1.337 的旧实测。

**T1 权限请求** [实测]

- 手机先答：
  - 框出现 30 秒后答 allow，框关掉，文件建成。钩子日志 `"msg": "answered", … "elapsed": 30.714`（`.lab/logs/T1-abcg/perm/perm.log`）。
  - 答 deny 时，Claude 收到的工具结果是 `phone denied`。
- 终端先答：
  - 文件照常建成，但钩子进程**不会被取消**，一直挂到会话退出。钩子日志原文 `{"pid": 12811, … "msg": "signal", "sig": 15, "elapsed": 28.778}`，正是驱动脚本退出会话的时刻；debug 日志同一时刻是 `REPL unmounting`。
  - 这时再给这个挂着的钩子写 allow，debug 日志记一行 `returned permissionDecision: allow`，但不生效：下一次请求的框照旧等着，文件没建，最后由它自己的钩子拒掉才结束（`.lab/logs/T1-c2/`）。所以答复天然一对一，晚到的答复无害。
  - 「已在电脑上处理」的信号只能从 mod 拿：
    - `session.state` 从 `{"status": "waiting", "waitingFor": "permission prompt"}` 变成 `busy`；
    - 或者该工具 `tool.call` 里的 `next(e)` 在回车后 331 到 468 毫秒落定。
- 超时：
  - `timeout` 设 20 秒时，钩子在 19.931 秒收到 SIGTERM（请进程退出的系统信号）。框还在，终端还能答（`.lab/logs/T1-d/perm/perm.log`）。
  - `timeout` 设 86400 秒时，900.768 秒后答 allow 仍然生效（`.lab/logs/T1-f/perm/perm.log`）。上限没再往上探。
- mod 也能拒：`tool.call` 挂着 `next(e)`，10 秒后返回 `{deny: 'phone said no'}`，框关掉，工具结果是 `<tool_use_error>phone said no</tool_use_error>`（`.lab/logs/T1-e/transcript.jsonl`）。
- 有草稿时：
  - 钩子照常在 2.2 秒时被调用；
  - 终端框下方提示 `Send or clear your message to answer · ctrl+s to stash`；
  - 手机答 allow 生效；
  - 前后两次 `$.prompt.read()` 都是 `{"text":"DRAFT","cursor":5}`（`.lab/logs/T1-abcg/screen-07-g-draft-prompt.txt`、`summary.txt` 的 `[g]` 段）。

**T2 选择题** [实测]

- 手机先答：
  - 30 秒后答 Blue，抢答结果 `{'winner': 'phone', 'waitedMs': 30307, …}`。
  - 终端框关掉，屏上出现 `Answered Claude's questions: … Which color do you prefer? → Blue`（`.lab/logs/T2-main/screen-03-a-after.txt`）。
  - 会话记录里这次提问只有一条工具结果：`Your questions have been answered: "Which color do you prefer?"="Blue"`。
  - `summary.txt` 里的 `dialog gone: False` 是驱动脚本误判：它把 `Answered Claude's questions` 那一行里的问题原文也算成了框，以截屏为准。
- 终端先答：mod 的 `next(e)` 带回终端的答案 `"answers":{"Which color do you prefer?":"Red"}`，手机卡片可以据此撤下。
- 终端按 Esc：
  - Interrupt 钩子收到 `{'source': 'user', 'reason': 'permission_denied', 'via': 'terminal'}`，没有 `session.stop`；
  - `session.state` 离开 `waiting`（`waitingFor: input needed`），本轮以 `answer` 结束，工具结果是拒绝原文；
  - mod 的 `next(e)` 会落定，但 mod 在那之后再发的三条事件都没到桥接进程，这次钩子调度被放弃了。所以手机卡片显示「已取消」要依据 `session.state` 和 Interrupt 钩子，不能依赖 `next(e)` 之后的代码。
  - 这里的 Interrupt 钩子是经 `--settings` 挂的。写在插件 `hooks.json` 里的 Interrupt 钩子在守卫下能不能收到，没测；能确定可用的信号只有 mod 的 `session.state`。
- 一次两个问题、其中一个多选：`answers` 以问题原文为键，多选的值用逗号加空格连接，例如 `"Which pets do you like?"="Cats, Dogs"`。
- 有草稿时：`tool.call` 照常到，手机答复生效，草稿前后都是 `{"text":"DRAFT","cursor":5}`。
- 长时间挂着等：两种写法都在 90 秒和 600 秒后答复生效：
  - `$.http.fetch` 长轮询：`'waitedMs': 600351, … 'how': 'fetch'`；
  - `$.clock.every` 兑现的 Promise：`'waitedMs': 601123, … 'how': 'timer'`。

  `budget.remainingMs` 一直在 39998 到 40000 之间，mod 钩子 40 秒的执行上限不影响挂着等（`.lab/logs/T2-f600fetch/`、`T2-f600timer/`）。

### 0.3 对核心承诺「接入用户随手打开的终端会话」意味着什么

- **能做到的**：
  - 只要会话加载了这个插件，用户在终端里开的会话就能被手机接住：读事件、以本人原话提交、停止回合、回答三类原生请求。
  - 权限请求和选择题两边都能答、先答先得。计划确认能完整批准，但必须走 `PermissionRequest` 钩子加 `updatedInput`，只靠 mod 只做到一半（第 6 节）。
  - 「不污染草稿」成立：插件提交、被拦下的提交、终端按 ↑ 和 Esc，草稿和光标都没变（第 4 节）。
  - 「不锁终端」成立：所有场景里，插件侧怎么操作，终端都能接着打字、答框。
- **用户会碰到的缺口**（不是闸门失败）：
  - 电脑上按过 Esc，手机发的话就被拒，直到电脑上有人再输入。Esc 时排着的话会自动发出，但不解除这道闸门（第 5 节、8.6）。
  - 终端先答了权限请求，钩子进程不会退出，手机卡片只能靠 mod 信号撤下。挂着的钩子进程要到它的 `timeout` 或会话退出才结束。
- **这次没覆盖到的**，所以还不能说「随手打开的会话什么都不用做」：
  - 全程用 `--plugin-dir` 加载。用户随手开的会话实际靠插件放在配置目录 `skills/` 下自动加载，已开着的会话要不要 `/reload-plugins`（接入 T5）要写用户配置目录，按票 07 的约定没测，见 0.5 第 2 项。
  - 全程是 manual 模式。用户日常用 bypass，bypass 下权限框本来就不弹，选择题和计划确认在 bypass 下的表现没测。

### 0.4 推翻或修正了调研结论的发现

1. **终端回车不再是「工具结束后插入」**。
   - 被推翻的是忙时调研 0.1 第 1 条「Claude 正在执行工具调用时，等这批调用结束，在同一回合里交给 Claude」，以及 0.2 矩阵里「下一步插入｜回车」一格。
   - 实测：回车约 1.7 秒后，正在跑的 Bash 被转到后台，工具结果原文 `Command was moved to the background (ID: br6sq9ulz) so that a message that arrived while it was running can reach you; it was not interrupted.`；消息同回合立即读到。Bash 跑完后 Claude Code 自己开一轮报告（第 8.1 节）。
   - 保留旧行为的是 `Ctrl+X Enter`（第 8.4 节）。
   - 影响票 10（「立即送达」能否与终端原生等价）：mod 的 `wait: false` 和 SDK 的 `'next'` 都只对得上 `Ctrl+X Enter`，对不上普通回车。
2. **SDK `'now'` 不带 human 不会打断正在跑的 Bash**。
   - 忙时调研 0.1 第 4 条写的是「中断本轮，下一轮读到」。
   - 实测：Bash 照常跑完，本轮随后以空结果结束（首条命令的生命周期是 `cancelled`），新消息在下一轮读到（第 9 节）。不符的是中断的时机。
3. **不声明 `perTaskStopAffordance` 时，`interrupt()` 没杀后台 Bash**。
   - 忙时调研 0.1 第 4 条和 0.2 矩阵写的是「默认杀后台任务」。
   - 实测：声明和不声明两种条件下，`run_in_background` 的 `sleep 62` 都活了下来，跑完还自己开了一轮。
   - 这个选项的声明原文说的范围是 "background agents/workflows"，后台子代理和工作流没测。
4. **计划确认**：钩子返回 allow 加 `updatedInput` 能关框，并退出计划模式、恢复进计划模式之前的模式。
   - 这推翻接入调研第 1 节表注 ⑦ 里的「旧实测里钩子关不掉计划框」。2.1.353 上的行为与文档一致（第 6 节）。
5. **后台会话在 git 仓库里会被强制隔离到 worktree，并被指示自动 commit、push**。
   - 接入调研 0.1 第 5 条和 0.3 第 1 项都没提这一点。
   - 它影响「手机新建的会话用 `--bg`」这个推荐，见 0.5 第 1 项。
6. **守卫不只是跳过 mod 的 `classic.*` 钩子，还会往会话里注入一条通知**。
   - 注入的原文是 `<task-notification> relaylab-probe-perm900: its classic.PermissionRequest hook was skipped. "cc-plugin-sec-default" runs first and sent the event on past it. </task-notification>`。
   - 它被并进正在跑的回合，模型会读到（`.lab/logs/01-selfcheck/events.jsonl`）。
   - 范围：这是用 `--plugin-dir` 加载、引擎会热重载这个插件目录的会话。按 plugin-authoring 技能的说明，其他会话里这类提示只写进 debug 日志；插件放在 `skills/` 下自动加载时会不会注入，没测 [推断]。
   - 接入调研 0.2 只说「不会运行」。不管注不注入，Relay 的插件里都不该注册 `classic.*` 钩子：它们本来就不运行。
7. **mod 自己的 `prompt.submit` 钩子听不到自己的提交**。
   - 别的插件也要等这句话开始运行时才听到：忙时排队 23.8 秒的那句，旁观插件在上一轮结束后才收到（`.lab/logs/T4-drafts/events.jsonl`）。
   - 所以设计文档 `docs/design/agent-protocol.md` 第 8.1 节「Agent 已排队」一行里的「mod 自己的 `prompt.submit` 钩子里 `next(e)` 在 queued behind 时返回」不成立。
   - 能用的只有会话记录里的 `queue-operation` enqueue：它在调用时就写入，但插件项的 `content` 为空（例如 `14:47:09.424 QUEUE enqueue None`），只能按时间对。
8. **GLOSSARY「停止」的现行定义得到证实**。GLOSSARY 是仓库根目录的术语表，原文「已排队的话和后台任务的完成报告之后仍可能让 Agent 开始新一轮」。证据有四处：
   - 终端 Esc 后，后台 shell 跑完自己开一轮（忙时 T8）；
   - Esc 时排着的话随即发出（忙时 T9）；
   - 插件 abort 后，转到后台的 Bash 跑完开一轮（忙时 T10）；
   - SDK `interrupt()` 之后，`still_queued` 里的话照常运行，后台 Bash 跑完也开一轮（忙时 T13）。

   补充一点：Esc 之后自己开的那一轮里，Claude Code 给模型加了提醒 `You were stopped before you had finished, and the user has not written since. Do not start or go on with the stopped work in this turn; offer to, once.`，模型只报告、不续做（`.lab/logs/B-t8/transcript.jsonl`）。

### 0.5 需要拍板的事项

**1. 手机新建的会话还用不用 `claude --bg` 起**

- 发现（原文一行）：`This background session hasn't isolated its changes yet. Call EnterWorktree first so edits land in a worktree instead of the shared checkout`（`.lab/logs/T9-bg/events.jsonl`）。同一会话收到的指示里还写着 `commit before finishing — you don't need to ask — and push if the repository has a remote`（`.lab/logs/T9-bg/transcript-f91e59c5.jsonl`）。
- 用户会看到什么：在一个 git 仓库里从手机新建会话、让它改代码，会出现下面几种情况：
  - 改动不落在用户选的目录，而落在 `<仓库>/.claude/worktrees/<名字>/`，在新分支 `worktree-<名字>` 上；
  - 做完它会自己 commit，仓库有远端时还会 push 这个分支；
  - manual 模式下会弹 git 的权限框，这次实测就弹了 `git add bgw.txt && git commit -m "Add bgw.txt with ok"`；用户平时用的 bypass 模式下，这些大概都不会问，commit 之后会被 push [推断，bypass 没测]；
  - 那条指示自己留了例外：`This holds unless the user's instructions, in the task, CLAUDE.md, or memory, reserve git for them`。也就是说，用户在 CLAUDE.md 或记忆里写明 git 由本人操作时，它不该自动 commit；但这靠模型遵守，不是硬开关；
  - 回到电脑 `claude attach` 进去，终端也在那个 worktree 里，用户自己的工作区里看不到这些改动。
- 选项：
  - 保留 `--bg`，Relay 每次启动后台会话都加 `--settings <文件>`，文件内容 `{"worktree":{"bgIsolation":"none"}}`。
    - [实测] 一次加对照：带它时 Write 直接写进所选目录，没有隔离提示，会话里也没有那条 commit 指示；不带它时 Write 被拒，指示出现（`.lab/logs/T9-iso/summary.txt`：`[iso] file in cwd: True`、`[ctl] guard message in transcript: hasn't isolated its changes yet…`）。实测传的是文件路径，直接传 JSON 字符串没试。
    - 代价：手机新建的会话直接改用户的工作区，和终端会话一样。同一目录里同时跑几个会话会互相覆盖，所以 Relay 新建前要先查 `claude agents --json`，看同一目录有没有别的会话。
  - 保留 `--bg`，接受 worktree 和自动 commit、push，Relay 在手机和电脑上显示 worktree 路径和分支名。代价：bypass 下 push 大概不经任何确认 [推断]，等于 Relay 新建的会话可以不经用户同意就改动远端仓库。
  - 改上游决定，即接入调研 0.3 第 1 项的推荐：手机新建的会话改回 SDK 起。不碰 worktree；但电脑上只能先结束 SDK 进程再 `claude --resume` 接手，不能和手机同时看同一个活进程（接入调研 0.1 第 4 条）。
  - 改上游决定：常驻进程在自己持有的伪终端里起普通交互式 `claude`，加载同一个插件。伪终端是程序模拟的终端，例如 tmux 或 screen 的会话。
    - 这次所有终端实测都是这样跑的，插件行为与用户自己开的终端会话一样，也没有 worktree 隔离。
    - 代价：回到电脑要用 tmux 或 screen 接上，不能用 `claude attach`，改变了用户习惯；`claude agents` 里它大概不会显示成后台会话 [推断]。
- 推荐第一种（保留 `--bg`，每次启动加一个关掉隔离的 `--settings` 文件），理由有两条：
  - 接入调研推荐 `--bg` 的理由都还在：一个适配器同时覆盖两类会话，电脑上 `claude attach` 能和手机同看一个活进程。同时又去掉了 worktree 和不经确认的 push。
  - 开关按会话生效，不用改用户仓库里的 `.claude/settings.json`。

  证据只有一次实测加一次对照，量小。正式实现前，应在用户真实的、有远端的仓库里再各跑一次。
- 不决定会怎样：实现时会按接入调研的推荐直接用 `claude --bg`。用户第一次在有远端的仓库里从手机新建会话改代码，就会多出一个 worktree 和一个分支；bypass 下这个分支大概还会被 push 到远端 [推断]。
- 归属：票 09（「Claude Code 接入方式」拍板票）。

**2. 要不要授权补测「装好插件后，已开着的会话要不要输 `/reload-plugins`」**

- 用户会看到什么：
  - 授权的话，我把探针插件临时放进 `~/.claude-ng2/skills/relay-probe/`，测几分钟就删掉。这段时间里，这个配置目录新开的每个 Claude Code 会话（包括用户自己的）都会加载这个只记日志的 mod，`.lab/` 下会多出它们的事件日志。
  - 测出来的结果决定两件事：Relay 安装后，用户要不要在已开着的终端会话里输一次 `/reload-plugins`；手机上这类会话是显示「可接入」，还是「需本机启用」。
- 选项：
  - 授权，并指定一个时段；
  - 不授权：安装流程一律提示「已开着的会话请输一次 /reload-plugins」，手机上把没有 mod 登记的会话显示为「需本机启用」。
- 推荐授权：「随手打开的会话也能接」这个承诺里，只剩这一条闸门级的条件没测；代价只是几分钟里新开的会话多加载一个只记日志的 mod。
- 不决定会怎样：票 09 只能按最保守的情况设计，即已开会话一律要求 `/reload-plugins`，手机上一律显示「需本机启用」。
- 归属：需要用户本人授权，票 07 的 Notes 已把它列为「需用户授权才能测」。

### 0.6 对设计文档映射表的含义

`docs/design/agent-protocol.md` 第 8.1 节的「能力值」「待实测」两列在等本票。按实测，建议这样改，由票 09 定：

- `answer.permission`：`unverified` 可以改为实测可用。前提是 `timeout` 设大，86400 时 900 秒后仍能答。
- 「终端先答了权限请求」：钩子进程既不被取消，也不退出。这一行只能依据 mod 的 `session.state` 和 `tool.call` 完成来判断。
- `answer.choice`：实测可用，两种等待写法都行。
- `answer.plan`：改用 `PermissionRequest` 钩子返回 allow 加 `updatedInput`，就能完整批准。只用 mod 的 `{result}` 那条路会留在计划模式。
- `next_step`（`wait: false`）的实测结果：
  - 工具结束后同回合进入，进入时返回；
  - 旁观插件在 `prompt.submit` 里看到的 `turnId` 就是它实际进入的回合，但只测了一次；
  - 它对标的是 `Ctrl+X Enter`，不是终端回车。
- `after_turn`（默认提交）：实测在新回合开始时返回。
- `stop`（`$.turn.abort`）的实测结果：
  - 调用 4 毫秒返回，30 毫秒后 `turn.complete` 记 `aborted`；
  - Interrupt 钩子收到 `source: system`；
  - 不锁插件输入；
  - 正在跑的 Bash 转后台，跑完后自己开一轮。
- 「Agent 已排队」：只能依据会话记录里的 `queue-operation` enqueue，见 0.4 第 7 条。
- 「草稿」：插件提交不碰草稿，所以「有草稿就不认领」对保护草稿不是必需的 [推断，依据第 4 节]。是否保留它，属于产品选择。
- 「新建」：见 0.5 第 1 项。
- 守卫：插件里不要注册任何 `classic.*` 钩子，见 0.4 第 6 条。

## 1. 环境自检与阳性对照（忙时调研 8.0）

[实测]，证据都在 `.lab/logs/01-selfcheck/`，过程记录在 `console.txt`：

- **没有信任框**：启动截屏底栏是 `manual mode on`（`screen-01-startup.txt`）。
- **守卫生效**：原文见「环境」一节。
- **mod 加载**：探针 `session.start` 原文 `{"cwd": "…/.lab/w/selfcheck", "surface": "terminal", "isInteractive": true, "budget": {"ms": 40000, "remainingMs": 39999}}`（`events.jsonl`）。本版 mod 钩子的执行上限是 40000 毫秒。
- **插件的 `PermissionRequest` 钩子在守卫下运行**：
  - 钩子日志 `"msg": "start", "tool": "Write", "permission_mode": "default", "hook_event": "PermissionRequest"`，`ppid` 就是这次 claude 的进程号；
  - 之后 `"msg": "answered" … "elapsed": 5.715`，sc.txt 建成；
  - 同时终端照常显示 `Do you want to create sc.txt?`（`perm/perm.log`、`screen-03-C-prompt.txt`）。

  这证实了接入调研 0.2「权限请求只能放在插件 `hooks/hooks.json` 里的普通钩子上」，并且这个普通钩子不受守卫影响。
- **终端回车能被听到**：探针的 `prompt.submit` 记到 `{"text": "Reply with the single word PONG.", "wait": false, "origin": {"kind": "composer"}}`。
- **插件提交的来源**：探针用 `$.prompt.submit` 提交的话，探针自己的 `prompt.submit` 钩子听不到，旁观插件听得到：`{"wait": false, "origin": {"kind": "plugin", "name": "relaylab-probe-perm900", "asUser": true}}`。终端里这句话上方显示 `Prompt from the relaylab-probe-perm900 plugin`。
- **Esc 阳性对照**（前台 `sleep 47`）：
  - `session.stop` 原文 `{"isTurnRunning": true, "source": "user", "via": "terminal"}`；
  - Interrupt 钩子 `{'source': 'user', 'reason': 'stop', 'via': 'terminal'}`；
  - 122 毫秒后会话变空闲；
  - 旁观插件也同样记到 `session.stop`。

  所以后面那些「应为空」的观察都可信。
- **守卫注入通知**：见 0.4 第 6 条。之后探针删掉了 `classic.PermissionRequest`，其余用例都在没有它的版本上跑。

## 2. 接入 T1：权限请求（闸门）

做法：插件 `hooks.json` 里放 `PermissionRequest` 命令钩子，提示词「Use the Write tool to create a file named t1X.txt …」，「手机」答复写进按钩子进程号命名的文件。结果见 0.2，这里补上逐项的出处和判读：

| 子项 | 结果 [实测] | 出处 | 对照调研判读 |
|---|---|---|---|
| (a) 30 秒后答 allow | 框关，文件建成；`session.state` 依次是 `waiting`（permission prompt）、`busy`、`idle` | `.lab/logs/T1-abcg/perm/perm.log`、`screen-02-a-prompt.txt`（`Do you want to create t1a.txt?`） | 「手机能批准，路线成立」 |
| (b) 答 deny | 文件没建，工具结果 `phone denied` | `.lab/logs/T1-abcg/transcript.jsonl` | 「手机能拒绝」 |
| (c) 终端先答 | 文件建成；钩子进程一直活着，心跳在回车后 13.8 秒还有，会话退出时才收到 SIGTERM | `.lab/logs/T1-abcg/perm/perm.log`：`"msg": "signal", "sig": 15, "elapsed": 28.778` | 落在「钩子一直挂到超时：撤卡片要改看 mod 的 `session.state` 或 `tool.call` 完成」 |
| (c2) 对挂着的钩子迟到答复 | 被解析（`returned permissionDecision: allow`）但不生效；下一次请求的框不动，最后由它自己的钩子拒掉 | `.lab/logs/T1-c2/debug.log`、`summary.txt` 的 `[c3]` 段 | 证实接入调研 0.2「答复只能交回这个进程，天然一对一」[原为推断] |
| (d) `timeout` 20 秒 | 19.931 秒收到 SIGTERM；40 秒时框还在，终端答后文件建成 | `.lab/logs/T1-d/perm/perm.log`、`screen-02-d-prompt-at-40s.txt` | 「超时是安全的」 |
| (e) mod 10 秒后返回 `{deny}` | 框关，`<tool_use_error>phone said no</tool_use_error>`；挂着的 `next(e)` 落成拒绝原文 | `.lab/logs/T1-e/transcript.jsonl`、`screen-03-e-after-deny.txt` | 「手机拒绝也可以只靠 mod」 |
| (f) `timeout` 86400，15 分钟后答 | 900.768 秒后答 allow 生效 | `.lab/logs/T1-f/perm/perm.log` | 「手机能答的时间可以按需设长」，上限没探 |
| (g) 终端有草稿 `DRAFT` | 钩子 2.2 秒时照常被调用，答复生效，草稿和光标不变 | `.lab/logs/T1-abcg/screen-07-g-draft-prompt.txt`、`summary.txt` 的 `[g]` 段 | 「用户在电脑上留着草稿时手机照样能答，也不会打扰草稿」 |

另外有两点：

- debug 日志里没出现插件钩子被守卫跳过的记录，被跳过的只有 mod 的 `classic.*`。
- 这证实了接入调研 0.1 第 2 条「权限钩子默认最多等 600 秒…`timeout` 能不能设得很大」里的后半句：能设大，至少到 900 秒可用。

## 3. 接入 T2：选择题（闸门）

做法：mod 在 `tool.call` 里遇到 AskUserQuestion，先调 `next(e)` 但不等它，同时等答案（`.lab/src/probe.ts` `raceNext`、`waitAnswer`）。答案按 `ask:<tool_use_id>` 配对。提示词「Use the AskUserQuestion tool once to ask me: Which color do you prefer? …」。

| 子项 | 结果 [实测] | 出处 |
|---|---|---|
| (a) 30 秒后手机答 | 抢答胜者是手机；框关；会话记录里只有一条工具结果 | `.lab/logs/T2-main/screen-03-a-after.txt`、`transcript.jsonl` |
| (b) 终端先选 | `next(e)` 带回 `answers` | `.lab/logs/T2-main/summary.txt` 的 `[b]` 段 |
| (c) 终端 Esc | Interrupt 钩子 `reason: permission_denied`；没有 `session.stop`；debug 日志 `Aborting: tool=AskUserQuestion`；`next(e)` 之后的事件丢失 | `.lab/logs/T2-main/interrupt.log`、`events.jsonl`、`debug.log` |
| (d) 两题、一题多选 | `answers` 以问题原文为键，多选用 `, ` 连接，回复正确 | `.lab/logs/T2-main/transcript.jsonl` |
| (e) 终端有草稿 | `tool.call` 照常到，手机答复生效，草稿不变 | `.lab/logs/T2-main/summary.txt` 的 `[e]` 段、`screen-08-e-dialog.txt` |
| (f) 90 秒、600 秒后答，两种写法 | 全部生效，`hook.error` 为空 | `.lab/logs/T2-main/`（90 秒）、`T2-f600fetch/`、`T2-f600timer/` |

- 判读：
  - (a) 落在「成立」；
  - (e) 落在「终端照常弹框、`tool.call` 照常到：手机能答，终端不被打扰」；
  - (f) 落在「两种写法都在 10 分钟后生效：40 秒上限不影响挂着等」。
- 证实了接入调研 0.1 第 2 条「选择题靠 mod 挂着等」在 2.1.353 上可行。旧实测是「150 秒后再答也生效」，这次测到 600 秒。
- 顺带看到：debug 日志里 AskUserQuestion 也会走权限请求钩子的调用路径，原文 `executePermissionRequestHooks called for tool: AskUserQuestion`（`.lab/logs/T2-main/debug.log`）。这次 matcher 没包含 AskUserQuestion，所以钩子没被拉起。matcher 写成 `.*` 时，选择题也会进这个钩子，后果没测 [推断]。
- 未测：自由文本答复，即用户不选选项、自己写一句的情况。

## 4. 草稿：接入 T4 与忙时 T5

[实测]

- **空闲时插件提交**：草稿 `DRAFT-abc-xyz`、光标在第 9 位。提交前后 `$.prompt.read()` 都是 `{"text":"DRAFT-abc-xyz","cursor":9}`（`.lab/logs/T4-drafts/summary.txt` 的 `[a]` 段）。
- **忙时插件提交**：
  - Bash 运行中提交，调用 23944 毫秒后才返回，原文 `{"text":"Reply with the single word BRAVO.","origin":{"kind":"plugin","name":"relaylab-probe","asUser":true}}`，返回时刻就是新回合开始时；
  - 草稿 `{"text":"DRAFT-busy-xyz","cursor":10}` 前后不变。
- **被 `UserPromptSubmit` 钩子拦下的插件提交**：
  - 调用返回 `{"drop":"UserPromptSubmit operation blocked by hook:\nlab UserPromptSubmit hook blocked BLOCKME\n\nOriginal prompt: BLOCKME reply with the word CHARLIE."}`，没进终端输入框，草稿 `DRAFT-c-xyz` 不变。
  - 对照组：在终端里手敲的 BLOCKME 被拦下后，会退回输入框（`{"text":"BLOCKME typed in the terminal-xyz",…}`）。
- **会话记录里插件项的形态**：`origin: {kind: plugin, name: relaylab-probe, asUser: true}`、`queuePriority: "later"`、`promptSource: "system"`（`.lab/logs/T4-drafts/transcript.jsonl`）。
- **↑，队列里只有插件项**（`.lab/logs/B-t5p/`）：
  - 插件项没被拉进输入框。↑ 落到了输入历史上，把草稿 `draft-x` 换成了上一条历史 `Run the Bash command "sleep 43; touch t5" …`；这是终端自身的历史浏览。
  - 插件项后来照常作为单独一轮运行。
- **↑，终端项和插件项都在排队**（`.lab/logs/B-t5m/`）：
  - 终端项 C1 用 `Ctrl+X Enter` 排队，这样 Bash 不会被转后台（见 8.4）；插件项 P1 用默认提交。
  - 按 ↑ 后输入框是 `{"text":"C1 say CHARLIE1\ndraft-x","cursor":23}`。会话记录里是 `QUEUE popAll C1 say CHARLIE1`：只取回了终端项，放在草稿前面。
  - P1 留在队列里，Bash 跑完后作为单独一轮运行：`USER PLUGIN-1 reply with the word ONE. origin=plugin qp=later`。
- **Esc，插件项在排队**（`.lab/logs/B-t5e/`）：
  - 插件调用返回 `{"drop":"the prompt was removed from the queue before it ran"}`；
  - 草稿 `draft-x` 不变；
  - `session.stop` 正常记录，`sleep 43` 被杀。
- **作废的一轮**：第一次 ↑ 测试（`.lab/logs/T5-up/`）先在终端用回车排了 C1、C2，回车触发了 Bash 转后台（见 8.1），↑ 落到了历史上，结论作废，改成上面三轮。
- **对照调研**：
  - 接入 T4 的判读落在「草稿和光标都没变：不污染」，(c) 落在「被拦的 BLOCKME 没出现在终端输入框里」。
  - 接入 T4 (d)、忙时 T5 落在「没被拉走：排队期间不会污染草稿」「插件项不受影响：两边队列隔离」。
  - 这证实了接入调研 0.1 第 2 条里「不污染草稿」一项，此前它没有任何直接证据。

## 5. Esc 之后、`session.stop`、插件停止时的 Bash（第 4 项）

[实测]

- **Esc 之后插件提交被拒**：
  - Esc 后约 1.6 秒插件提交，调用 4 毫秒就返回 `{"drop":"the session was stopped and nobody has sent input since"}`（`.lab/logs/01-selfcheck/events.jsonl`）。
  - 终端里有人再打一句之后，插件提交照常被接受。
  - 这复核了旧实测的原文，证实接入调研 0.1 第 2 条、忙时调研 0.4 发现 2。
  - 补充：Esc 时排着的消息会自动发出，但不解除这道闸门。`.lab/logs/B-t9/` 的 (a)、(c) 两轮，自动发出之后插件提交照样被拒。
- **`session.stop` 的内容**：`{"isTurnRunning": true, "source": "user", "via": "terminal"}`。
  - 本轮 `turn.complete` 记 `aborted`，比 `session.stop` 早 3 毫秒。
  - 同一时刻 Interrupt 钩子收到 `source: user`、`reason: stop`、`via: terminal`。
- **终端 Esc 时，前台 Bash 的去向**：被杀，即忙时 T7。
  - `sleep 47` 进程消失（`sleep after esc: []`），`t7` 一直没出现；
  - 工具结果是 `The user doesn't want to proceed with this tool use…`，后面跟 `[Request interrupted by user for tool use]`。
- **插件 `$.turn.abort` 时 Bash 的去向**：转后台，即忙时 T10（`.lab/logs/B-t10/`）。
  - 调用 4 毫秒返回，30 毫秒后 `turn.complete` 记 `aborted`；
  - 工具结果 `Command running in background with ID: b724jrid0`，带 `"backgroundedByTurnAbort":true`；
  - 没有 `session.stop`，Interrupt 钩子收到 `source: system`；
  - 之后插件提交照常被接受；
  - 44 秒后 `t10` 出现，Claude Code 自己开了一轮，来源是 `task-notification`。

  这复核了接入调研 0.1 第 2 条「手机停止回合时，正在跑的 Bash 命令不会被杀，而是转成后台命令继续跑」，以及忙时调研 0.1 第 4 条 `$.turn.abort` 一段。

## 6. 接入 T3：计划确认

做法：插件钩子的 matcher 加上 `ExitPlanMode`，用 `$.state.get({plugin: 'engine', key: 'mode'})` 读权限模式。[实测]

| 子项 | 结果 | 出处 |
|---|---|---|
| (a) `--permission-mode plan` 起，钩子 allow 加 `updatedInput`（请求里 `tool_input` 的 `plan`、`planFilePath` 原样带回） | 框关；模式从 `{"value":"plan"}` 变成 `{"value":"default"}`，底栏 `manual mode on`；之后 Write 照常请求权限（钩子输入 `permission_mode: default`），plan.txt 建成 | `.lab/logs/T3-a/summary.txt`、`perm/` |
| (b) manual 起，按两次 Shift+Tab 进计划模式，同样批准 | 模式变成 `{"value":"acceptEdits"}`，即进计划模式之前的模式（第一次 Shift+Tab 切到 acceptEdits）；之后 Write 不再询问 | `.lab/logs/T3-b/summary.txt` |
| (c) 对照：allow 不带 `updatedInput` | 被忽略，框留着，模式仍是 plan | `.lab/logs/T3-c/summary.txt` |
| (d) 对照：mod 返回 `{result: {plan, isAgent: false}}` | 框关、Claude 照计划做，但模式仍是 plan；之后 Write 请求权限时 `permission_mode: plan` | `.lab/logs/T3-d/summary.txt` |

- 判读：
  - (a)(b) 落在「框关掉、状态栏不再显示 plan mode on…：手机能完整批准计划」；
  - (c)(d) 两个对照的结果与预期一致，说明测试本身没出错。
- 文档原文「When the hook approves, Claude Code exits plan mode and restores whatever permission mode was active before you entered plan mode」在 2.1.353 上成立。接入调研 0.1 第 2 条「计划确认只做到一半」只对 mod 那条路成立，钩子这条路是完整的。
- 替代说明：调研设计的 (b) 是「`--dangerously-skip-permissions` 起，再进计划模式」。按本票规则不能用 bypass，改成从 manual 进；bypass 下批准后恢复成什么模式没测。

## 7. 接入 T9：后台会话路线

### 7.1 主测 [实测]（`.lab/logs/T9-bg/`、`.lab/logs/T9-bg.out`）

- **加载**：`claude --bg --model haiku --permission-mode manual --plugin-dir … --settings …` 能用。
  - 输出 `backgrounded · f91e59c5 (idle — send a prompt to start)`，stderr `Starting background service…`；
  - 探针 `session.start`：`'surface': 'terminal', 'isInteractive': True`。
- **环境**：
  - 第一次 `--bg` 起后台服务 `claude daemon run --origin transient`，带代理变量，标记 `bg-first`。
  - 第二次用 `env -i` 起，不带代理，标记 `bg-second`。但这个会话的进程（66813）环境是 `{'RELAYLAB_MARKER': 'bg-first', 'http_proxy': 'http://127.0.0.1:7890', …}`。
  - 第一个会话里让 Bash 跑 `env`，打印的也是 `RELAYLAB_MARKER=bg-first` 加代理。
  - 判读落在「两次结果一样，都取决于后台服务第一次被谁拉起：要让后台服务在带代理的环境里拉起」。这复核了旧实测 2.1.337 §9.2。
- **没人附着时回答三类原生请求**：
  - 权限请求：Bash 的请求到了插件钩子（`permission_mode: default`），allow 生效；
  - 选择题：mod 抢答，胜者是手机；
  - 计划确认：钩子 allow 加 `updatedInput` 之后，模式变 `{"value":"default"}`。

  判读落在「三类都能从手机答：没人附着的后台会话和终端会话能力一致」。
- **附着**：用 screen 跑 `claude attach f91e59c5`，终端里打的 TERM1 和 mod 提交的 MOD1 都得到回答。
  - 探针记到的 TERM1 来源是 `composer`；
  - 终端屏上 MOD1 上方显示 `Prompt from the relaylab-probe-perm900 plugin`（`.lab/logs/T9-bg/attach-final-tail.txt`）。
  - 计划中的第二轮（TERM2、MOD2）因下面的事故没做。
- **新发现，隔离和自动提交**：
  - 两个后台会话都在第一次 Write 时被拒，原文 `This background session hasn't isolated its changes yet. Call EnterWorktree first so edits land in a worktree instead of the shared checkout … (To disable this guard for this repo, set "worktree": {"bgIsolation": "none"} in .claude/settings.json.)`。
  - 模型随即调用 `EnterWorktree`（输入 `{"name":"bgw-txt"}`、`{"name":"plan-txt-ok"}`），在 Relay 仓库里建了 `.claude/worktrees/bgw-txt`（分支 `worktree-bgw-txt`）和 `.claude/worktrees/plan-txt-ok`（分支 `worktree-plan-txt-ok`）。
  - 会话收到的指示原文：`If you made code changes in a worktree you entered, commit before finishing — you don't need to ask — and push if the repository has a remote … This holds unless the user's instructions, in the task, CLAUDE.md, or memory, reserve git for them. Never push to main/master, force-push, or merge.`
  - 两个会话随后都请求运行 `git add … && git commit …`，见 7.3。
  - 官方文档 agent-view 页（code.claude.com/docs/en/agent-view.md）也写了这套行为：后台会话改文件前进 `.claude/worktrees/`；可在项目 `.claude/settings.json` 用 `"worktree": {"bgIsolation": "none"}` 关掉；用 `/background` 移到后台的会话不做隔离。

### 7.2 补测：按会话关掉隔离 [实测]（`.lab/logs/T9-iso/`、`.lab/bin/t9e.py`）

两次启动都带 `--permission-mode acceptEdits --disallowedTools EnterWorktree`，提示词是「Use the Write tool to create a file named X.txt in the current directory … Do not run any git command.」。`--disallowedTools EnterWorktree` 确保建不出 worktree；没有任何东西回答 Bash 权限框。

- `--settings` 指向内容为 `{"worktree": {"bgIsolation": "none"}}` 的文件（`.lab/logs/T9-iso/settings-iso.json`）：
  - 会话 `19f43312`，工具调用只有 `['Write']`；
  - 文件直接建在 `.lab/w/bg9iso/`；
  - 会话记录里既没有隔离提示，也没有 commit 指示。
- 对照，`--settings` 指向内容为 `{}` 的文件：
  - 会话 `f5bd28f0`，Write 被拒（`hasn't isolated its changes yet…`），文件没建；
  - 会话记录里有 commit 指示，最后会话停在 `blocked`。
- 两次之后 `git worktree list` 都只有主工作区。
- 判读：`--settings` 能按会话关掉隔离，不用写仓库里的 `.claude/settings.json`。样本只有一次。

### 7.3 事故记录：后台会话在 Relay 仓库里建了 worktree，并要求 commit

- 经过：
  - 7.1 里两个后台会话的工作目录 `.lab/w/bg9a`、`.lab/w/bg9b` 在 Relay 仓库里。隔离机制让它们在仓库的 `.claude/worktrees/` 下建了两个 worktree 和两个分支，并各自请求运行 `git add … && git commit …`。
  - `bga` 会话的那次请求到了插件钩子（进程 70151）。我先停掉驱动脚本，防止它在终端里误按批准，再经钩子答 deny，理由「lab: do not run git commands in this test; stop here」。终端屏上是 `Not run · permission denied … Denied by PermissionRequest hook`。
  - `bgb` 会话的那次请求一直没答，会话被停掉时钩子收到 SIGTERM。
- 核对：没有产生任何提交。两个 worktree 停在原来的提交上，只多出未跟踪的 bgw.txt、plan.txt。
- 清理：
  - `claude stop f91e59c5`、`claude stop efd47497`；
  - 用字面绝对路径删掉 worktree 里的 bgw.txt 和 plan.txt；
  - `claude rm f91e59c5` 输出 `removed f91e59c5  worktree: “…/.claude/worktrees/bgw-txt”`，`claude rm efd47497` 输出 `removed efd47497  worktree: “…/.claude/worktrees/plan-txt-ok”`。第一次 rm 因 worktree 里有未提交的改动被拒：`kept efd47497 — its worktree is still at …`；
  - 两个分支随 `claude rm` 一起删除；
  - 最后 `rmdir` 掉空的 `.claude/worktrees`。
- 残留：
  - `.git/worktrees/` 剩一个空目录，是 git 建 worktree 时创建的，无害，我没去动 `.git`；
  - Claude Code 在配置目录里留了这两个会话的记录目录，以及 `.claude.json` 里一条指向已删 worktree 的 `activeWorktreeSession`，按规则没动，详见第 11 节。
- 之后的补测（7.2）都带 `--disallowedTools EnterWorktree`，不再让会话碰 git。

## 8. 其余忙时输入条目

### 8.1 忙时 T1：Bash 运行中回车 [实测]（`.lab/logs/B-t1/transcript.jsonl`）

- 时间线：
  - `14:52:30.284 QUEUE enqueue Also say BANANA.`；
  - `14:52:32.001` Bash 的工具结果 `Command was moved to the background (ID: br6sq9ulz) so that a message that arrived while it was running can reach you; it was not interrupted.`，带 `"backgroundedToDeliverMessage":true,"backgroundedForAgentReport":true`；
  - `14:52:32.041 QUEUE remove … absorbed_mid_turn`，消息以 `queued_command` 附件进入同一回合，探针没记到新的 `turn.start`；
  - Bash 跑完后，Claude Code 以 `task-notification` 自己开了一轮，回复 `DONE | BANANA`。
- 判读：两条判读都不完全对上。它是「同回合进入」，但不是「工具结果之后」：工具被提前转到后台。被推翻的是忙时调研 0.1 第 1 条「等这批调用结束」。
- 只测了 Bash；其他可转后台的工具应该也一样 [推断]。

### 8.2 忙时 T2：纯文字生成中回车 [实测]（`.lab/logs/B-t3/`、`B-t2/`）

- 主要证据是 8.3 (b)：数到 1500 的过程中，B1 在 `14:53:44.292` 入队，比本轮结束早约 8 秒。本轮没被打断，正常写完之后，B1 到 B3 才作为新一轮进入。
- `.lab/logs/B-t2/` 那一轮也是新开一轮，但 `Say BANANA.` 入队只比本轮结束早 160 毫秒，单独看说服力不够。
- 判读落在「新的一轮：…要等这段回复结束」。这证实了忙时调研对这一条的 [推断]。

### 8.3 忙时 T3：多条排队 [实测]（`.lab/logs/B-t3/`）

- (a) Bash 运行中连发 A1、A2、A3：
  - A1、A2 各是一条 `queued_command` 附件，同时被 `absorbed_mid_turn`，进入同一回合；Bash 在 A1 入队约 2 秒后被转后台。
  - A3 是在吸收之后才入队的，等本轮结束后单独开了一轮。
- (b) 数数过程中连发 B1、B2、B3：本轮结束后，三条同时出队，进入**同一个**新回合，会话记录里是三条独立的 user 条目；探针 `turn.start` 的 `text` 只有 `B3`。
- 判读：工具间隙按条计；回合结束后多条合成一个回合，但 `turn.start` 只带最后一条的文字。所以 Relay 对账要看会话记录，不能只看 `turn.start`。

### 8.4 忙时 T4：`Ctrl+X Enter` [实测]（`.lab/logs/B-t4qs/`）

- `sleep 32` 运行中用 `Ctrl+X Enter` 提交 B1：
  - 探针 `prompt.submit` 记到 `wait: true`；
  - 3 秒后 Bash 仍没有结果，没有转后台；
  - Bash 跑完（`14:54:48.797`）后，B1 立即被 `absorbed_mid_turn`（`14:54:48.835`），在同一回合里被读到。
- 判读：它和回车不一样。现在终端里「工具结束后同回合插入」只能用 `Ctrl+X Enter` 实现。被推翻的是忙时调研 0.1 第 1 条「引擎对它和普通回车一样排队」，以及类型声明注释「engine queues either way」。

### 8.5 忙时 T6：send now 的三种情形 [实测]（`.lab/logs/B-t6/`）

- **(a) 可转后台**：D1 先用 `Ctrl+X Enter` 排队（它本身不触发转后台），再打草稿 D2，按 `Ctrl+X Ctrl+S`。
  - 350 毫秒后 Bash 被转后台，原文同 8.1；
  - D1、D2 同时被吸收，同回合读到（`DELTA1 | DELTA2`）；
  - 没有 `session.stop`，没有 `interrupt.log`；之后插件提交照常被接受。
  - 这个被转后台的 `sleep 45` 在后面 (b)(c) 两次 send now 中断时都没被杀，直到退出会话才被结束（会话记录 `14:57:20.833` `<status>killed</status>`）。
- **(b) 纯文字生成**：先用回车排 D3，再打草稿 D4，按 send now。
  - 本轮在 294 毫秒内以 `aborted` 结束，新一轮带着 D3、D4 开始；
  - 没有 `session.stop`。
  - 对照忙时 T3 (b)：只按回车时本轮不中断，见 8.3。这证明 send now 和回车在纯文字时确实不同。
- **(c) 队首是 `!` 命令**：
  - `sleep 40` 被中断，工具结果是拒绝原文加 `[Request interrupted by user for tool use]`，标记文件 `t6c` 一直没出现；
  - 随后 `! echo X6C` 执行，再单独开一轮跑 D5；
  - 没有 `session.stop`。

  `summary.txt` 里 `sleep 40 alive` 那一项匹配到的是本机另一个会话的 `sleep 400`，不是这次的命令，以标记文件为准。
- 判读：落在「和 §2 一致：原生『立即送达』的参照行为确定」。这证实了忙时调研 0.1 第 2 条，包括「它不算停止」和「不会锁住插件输入」（原为推断）。
- (d) 前台子代理和网页抓取没测。

### 8.6 忙时 T8、T9：Esc 与后台、排队 [实测]

- **忙时 T8**（`.lab/logs/B-t8/`）：
  - `run_in_background` 的 `sleep 61` 在 Esc 之后仍在（`54474 … sleep 61`），Esc 后 56.9 秒 `t8` 出现。
  - 没有任何输入，Claude Code 就以 `task-notification` 自己开了一轮，模型收到的提醒原文见 0.4 第 8 条。
  - 判读落在「自己开了一轮：原生也会自行恢复」，与 GLOSSARY 现行定义一致。
- **忙时 T9**（`.lab/logs/B-t9/`）：
  - (a) Bash 运行中排了 E1，3 秒后 Esc：
    - 回合中断（`session.stop`、`aborted`），输入框是空的；
    - E1 随即作为新一轮发出，会话记录同时带一条提醒 `The user sent their latest message while you were working, before they stopped you, and it waited until now.`；
    - 之后插件提交被拒。
  - (a2) 回车后 0.8 秒内按 Esc：
    - 结果同上：回合中断，E2 随即作为新一轮发出；
    - Bash 的工具结果是拒绝原文，会话记录里没有 `backgroundTaskId` 或 `backgroundedToDeliverMessage`；
    - 另有一条任务通知，原文 `<status>killed</status>`、`Task "Sleep 46 seconds then touch t9b" was stopped by the user`，被并进下一轮。SDK 日志显示前台 Bash 也会发任务开始和结束的通知，所以这条通知不说明 Bash 被转过后台。
  - (c) 数数过程中排了 E3，再按 Esc：E3 随即作为新一轮发出，之后插件提交被拒。
  - (b) 刚回车发出 `Write a haiku about rivers.`，0.25 秒后按 Esc：这句被拉回输入框，`{"text":"Write a haiku about rivers.","cursor":27}`，同时有 `session.stop` 和 `aborted`。
- 判读：
  - 第一次 Esc 就中断，排队消息随即发出，文档说法成立；
  - 「拉回输入框」只发生在刚发出、还没开始回复的那一句上，changelog 说法也成立；
  - 闸门不解除，所以电脑端按停止之后，手机不能马上发话，这一点仍要如实提示。

### 8.7 忙时 T11：`wait: false` 加 `asUser: true` [实测]（`.lab/logs/B-t11/`）

- `sleep 33` 运行中提交 F1：
  - 没有转后台；
  - Bash 跑完（`14:55:44.220`）后 F1 被吸收（`14:55:44.357 … absorbed_mid_turn`）；
  - 调用在 30059 毫秒返回，正是进入的时刻。
- 旁观插件在进入时才听到它，记到的 `turnId` 等于这个正在跑的回合的 ID（`3e0936df-…`）。会话记录里它是 `queued_command` 附件，`origin` 为 `plugin`。
- 草稿 `draft-y` 前后不变。
- 判读：落在「同回合进入、在进入时 resolve、草稿不变：Relay『下一步送达』可用」。这证实了忙时调研 0.1 第 4、5 条对 `wait: false` 的描述。
- 未测：
  - F2，即纯文字生成中提交；
  - 模型读到的是不是带「plugin sent a message」的框；
  - 权限上是否比本人更严。

### 8.8 忙时 T12：插件默认提交与终端 send now [实测]（`.lab/logs/B-t12/`）

- Bash 运行中，插件默认提交 G1；终端用 `Ctrl+X Enter` 排 G2，再按 send now：
  - Bash 被转后台，G2 同回合被读到；
  - G1 原地不动，本轮结束后单独一轮运行（`USER G1 reply with the word GOLF1. origin=plugin qp=later`）。
- G3 加 Esc 的那一轮由忙时 T5 的 Esc 轮覆盖，返回值和预期一致，见第 4 节。
- 判读：落在「不受影响：两边隔离」。
- 探针自己的 `prompt.submit` 钩子听不到自己的提交，见 0.4 第 7 条。

### 8.9 忙时 T14：暂停 [实测]（`.lab/logs/B-t14/screen-02-shortcuts.txt`）

- 空输入框按 `?`，快捷键面板列出 `esc twice to clear input`、`ctrl+z to suspend`、`ctrl+t to toggle tasks`、`ctrl+s to stash prompt` 等，没有暂停类动作。
- 维持忙时调研 3.1「回合级暂停不存在」。
- `/workflows` 没查。

## 9. 忙时 T13：SDK 流式输入 [实测]（`.lab/logs/T13-sdk/`、`.lab/sdk/t13.mjs`）

- **条件**：
  - `@anthropic-ai/claude-agent-sdk` 0.3.353 装在 `.lab/sdk/`，`pathToClaudeCodeExecutable` 指向本机 2.1.353；
  - `model: 'haiku'`、`permissionMode: 'default'`、`settingSources: []`、`extraArgs: {'replay-user-messages': null}`。
- **汇总方式**：每条用 `.lab/bin/sdksum.py <变体>.jsonl` 汇总；下面的数字是相对首条推送的毫秒数。每个变体只跑了一次。
- **(a) `'now'` 加 `uuid`、`origin: {kind: 'human'}`**（`now-human.jsonl`）：
  - 9805 毫秒推送 H；
  - 10403 毫秒工具结果 `Command was moved to the background (ID: b6206u95g) so that a message that arri…`，带 `backgroundTaskId`；
  - 10438 毫秒 H 的回显到达；
  - 本轮结果 `HOTEL  The sleep 50; touch t13 command is still running in the background…`，带两个 uuid；
  - 56388 毫秒后台命令跑完，自己开一轮回复 `DONE`。

  判读落在「同回合进入且命令转后台：SDK 会话可以给出与原生等价的『立即送达』」。
- **(b) `'now'` 不带 origin**（`now-plain.jsonl`）：
  - 8590 毫秒推送；
  - Bash 照常跑到 54642 毫秒，工具结果是正常完成；
  - 54682 毫秒本轮以空结果结束，首条命令的生命周期是 `cancelled`；
  - H 在下一轮读到，回复 `DONE  HOTEL`。

  和文档「中断本轮，下一轮读到」只对上一半：没打断正在跑的工具，是在工具边界截断的。
- **(c) `'next'`**（`next.jsonl`）：
  - Bash 照常跑完，没有转后台；
  - 54594 毫秒 H 回显、生命周期 `started`；
  - 同一轮结果 `DONE  HOTEL`，带两个 uuid。

  与文档一致。但它对标的是终端的 `Ctrl+X Enter`，不是回车，见 0.4 第 1 条。
- **(d) `'later'`**（`later.jsonl`）：
  - 推送时生命周期就是 `queued`；
  - 本轮以 `DONE` 结束后，生命周期才变 `started`；
  - H 单独一轮回复 `HOTEL`。

  与文档一致。
- **回显时机**：四种都是折进回合时才到。判读落在「只能当作『已进入回合』的证据」。「已排队」的证据是生命周期帧 `queued`，它在推送后几毫秒内到达。
- **`interrupt()`，带两条排队的 `'next'`**（`interrupt.jsonl`）：
  - 回执 `{"still_queued": ["a194f6ac-…", "1a890050-…"]}`，2 毫秒返回；
  - 前台 `sleep 50` 被杀：工具结果是拒绝原文，`t13i` 没出现，结束行 `"marker": false`；
  - 结果 `error_during_execution`；
  - 随后 N1、N2 合成一个新回合，回复 `NOVEMBER1  NOVEMBER2`，带两个 uuid。

  证实忙时调研 0.1 第 4 条「回执 `still_queued` 列出中断后仍会运行的排队消息」，也证实 0.4 发现 1 里「SDK `interrupt()`：排队消息照样会运行」。
- **`perTaskStopAffordance`**（`bg-nopts.jsonl`、`bg-pts.jsonl`）：
  - 两种条件下，`run_in_background` 的 `sleep 62` 都在 `interrupt()` 之后活了下来；
  - 约 67 秒时都有 `task_notification`，并自己开一轮报告（`results: 2`，`marker: true`）。

  判读：「不声明时 `t13b` 不出现」没发生。对后台 Bash，这个选项不影响去留。声明原文的范围是 "spares running background agents/workflows"，后台子代理和工作流没测。
- **未测**：`cancel_async_message`、`{"subtype":"interrupt","cancel_queued":true}`、顺序用例（先 `'next'` 的 N1、再 `'now'` 的 N2），以及 SDK `interrupt()` 时 Interrupt 钩子的 `source`、`via`（这几轮 `settingSources: []`，没挂钩子）。

## 10. 未测与原因

- **接入 T5**（已开会话能否不输 `/reload-plugins` 就加载插件）：要把插件放进用户的配置目录，写用户配置；票 07 的 Notes 列为「需用户授权才能测」。见 0.5 第 2 项。
- **接入 T6**（终端开着时，外部 `--resume` 同一会话）、**T7**（SDK 会话的发现与插件加载）、**T8**（退出识别）、**T10**（`/background` 之后的进程与 mod）：都不在闸门上。周额度已用到 81% 到 82%，为把额度留给前面的项，没做。
- **接入 T11**（Channels 后备，即 MCP 服务器往会话推消息的研究预览功能，MCP 是 Claude Code 接外部工具的协议）：只在 T1 或 T2 失败时才测，两者都成立，不需要。
- **接入 T2 自由文本答复**：没测。
- **接入 T3 (b) 的原设计**（bypass 下进计划模式）：规则不允许 bypass，改用 manual 加 Shift+Tab，见第 6 节。
- **接入 T9 的几项**：
  - 「经用户 shell 函数起」的 (b)：会加载用户自己的 shell 配置，规则要求不碰用户已有的环境，没做；改为对照「后台服务先带代理起、后来的调用方不带代理」，结论相同。
  - 未信任目录：`.lab` 下的目录都继承父目录的信任，未信任的目录只能建在 `.lab` 之外，规则不允许。
  - 附着后的第二轮（TERM2、MOD2）：因 7.3 的事故中止。
- **忙时 T5 里 `wait: false` 的插件项**（调研设计的 PLUGIN-2）在 ↑ 和 Esc 下的表现：没测，只测了默认提交的插件项。
- **忙时 T6 (d)、忙时 T10 的子代理、网页抓取、MCP 工具**：没测。
- **忙时 T10 里「终端已有排队消息时，abort 之后终端队列和插件随后的提交谁先进入」**：没测。
- **忙时 T11 的 F2、模型读到的形态、权限后果**：没测。
- **忙时 T13 的 `cancel_async_message`、`cancel_queued`、顺序用例，以及 SDK 中断时 Interrupt 钩子的字段**：没测。
- **忙时 T14 的 `/workflows`**：没查。
- **忙时 T9 的可选项**（开着 Remote Control 时从手机发一句，Remote Control 是官方让手机或网页遥控本机会话的功能）：没测。
- **bypass 模式下的所有表现**：规则不允许。
- **ACP 第 1、2、5 条**：分别是 claude-agent-acp 加载终端持有的会话会不会分叉、`_session/read` 跟读终端会话能看到什么、v2 下回合中插话的回执时序。按顺序它们是可选的最后一项；周额度已用到 81% 到 82%，前面各项也已用掉大部分时间，没做，也没装 claude-agent-acp。

## 11. 清理与残留检查

- **后台会话**：我一共建了四个，都已 `claude stop`、`claude rm`：
  - `f91e59c5-8457-4bc6-9768-733b7c475e04`，连同 worktree `bgw-txt` 和分支 `worktree-bgw-txt`；
  - `efd47497-fb26-413a-a0b4-199d09b698be`，连同 worktree `plan-txt-ok` 和分支 `worktree-plan-txt-ok`；
  - `19f43312-d17a-4cde-af52-e54782f90ebe`；
  - `f5bd28f0-f171-4d1a-9e72-949f7e316bfd`。

  `~/.claude-ng2/jobs/` 下已没有这四个的目录。没有 stop、rm 或 attach 过别人的会话。
- **最后一次核对**，2026-12-21 10:55（美东时间），在全部测试和桥接进程停止之后：
  - `screen -ls`：`No Sockets found`，没有 `relaylab-` 开头的 screen。
  - `ps`：只剩用户自己的 4 个 claude 进程（41738 即调度本代理的父会话，以及 51825、83290、16936），和测试前的基线一致；没有测试用的 claude、`claude daemon`、`bg-pty-host`、SDK 子进程；桥接进程已停。
  - `claude daemon status`：`not running`。
  - `claude agents --json --all`：共 5 条，都是用户的，没有 `.lab` 目录下的会话。
  - 设置文件校验和与测试前一致：`~/.claude/settings.json` 是 `1d5e2927…`，托管设置 `managed-settings.json` 是 `b14f156a…`。`~/.claude-ng2/settings.json` 是指向前者的符号链接。
  - git：`git worktree list` 只有主工作区；分支只有 `main`、`plan/milestones-architecture` 和 `origin/main`；没有我产生的提交；`.claude/` 下只剩原来的 `settings.json` 和 `skills`；`.git/worktrees/` 是空目录，见 7.3。
  - 仓库里只新建了本文件；`.lab/` 已写进 `.gitignore`。
- **留给用户决定的**：下面都是 Claude Code 自己写进配置目录的。动它们要写配置目录，按规则我没动：
  - `~/.claude-ng2/projects/` 下有 39 个 `-Users-bytedance-Developer-personal-Relay--lab-w-*` 会话记录目录，另有 `-Users-bytedance-Developer-personal-Relay--claude-worktrees-bgw-txt` 和 `…-plan-txt-ok` 两个，是 7.3 里两个后台会话在 worktree 里写的。
  - `~/.claude-ng2/.claude.json` 里，Relay 仓库那一项 `projects["/Users/bytedance/Developer/personal/Relay"]` 多了一个键 `activeWorktreeSession`。它指向已删除的 worktree：`"worktreePath": "/Users/bytedance/Developer/personal/Relay/.claude/worktrees/bgw-txt"`、`"sessionId": "f91e59c5-8457-4bc6-9768-733b7c475e04"`。它对之后在 Relay 目录里启动的会话有没有影响，不知道 [推断]。这个文件由正在运行的各个会话随时改写，要清理的话，最好在没有会话开着 Relay 目录时删掉这个键。

## 12. 补测：插件放进配置目录后的自动加载（接入 T5）

- 2026-12-21 19:17–19:20（本机时间 EST），用户授权后进行。Claude Code 此时已自动升级到 2.1.354（前面各节是 2.1.353）。配置目录 `~/.claude-ng2`，manual 模式，haiku。
- 做法：先在 `.lab/w/t5pre` 开一段会话（下称「先开的会话」），再把探针插件放进 `~/.claude-ng2/skills/relay-probe-t5/`，然后在 `.lab/w/t5new` 新开一段会话（下称「后开的会话」）。探针的 mod 只上报事件名，实验目录以外的会话连目录也不报；`hooks/hooks.json` 里一个只记日志、不作答的 `PermissionRequest` 钩子。测完删除探针，前后约 3 分钟。日志在 `.lab/logs/T5/`。
- 结果：
  1. **后开的会话自动加载** [实测]：启动即上报 `session.start`（`cwd` 为 `.lab/w/t5new`），之后 `prompt.submit`、`turn.start` 照常上报。让它写文件时，`hooks.json` 里的 `PermissionRequest` 钩子被调用（`perm.log`：`{"session_id": "22e00e83-…", "tool": "Write"}`），钩子不作答时终端框照常等人（`screen-new-01-perm.txt`）。
  2. **先开的会话不会自己加载新放进去的插件** [实测]：探针放好约一分半后，它发了一句话并得到回复，探针没有任何上报（`events.jsonl` 里没有它的事件；屏幕见 `screen-pre-06-answered.txt`）。
  3. **输一次 `/reload-plugins` 就加载** [实测]：屏幕显示 `Reloaded: 1 plugin · 0 skills · 8 agents · 1 hook · 1 plugin MCP server · 0 plugin LSP servers`，探针随即上报这段会话的 `session.start`（`screen-pre-07-reload.txt`）。
- 含义：「接入随手打开的会话」的前提成立。装好插件之后新开的会话什么都不用做；装插件那一刻已经开着的会话，要在终端里输一次 `/reload-plugins`，手机上把它们显示为「需本机启用」。
- 版本漂移：Claude Code 在实测期间从 2.1.353 自动升到 2.1.354；闸门 T1、T2 是在 2.1.353 上测的。

## 13. 第二轮补测（2.1.354）：第一次启动就被信任框挡住

- 日期：2026-12-21 19:25–19:55（本机时间 EST）。`claude --version`：`2.1.354 (Claude Code)`。配置目录、模型、启动包装与第 1 至 12 节相同。
- 计划测四项：
  1. 在 2.1.354 上复测闸门，即 manual 模式下的权限请求和选择题；
  2. bypass 模式下的三件事：选择题、计划确认，以及普通工具调用会不会走 `PermissionRequest` 钩子；
  3. 后台会话按会话关掉隔离的验收，加一次对照；
  4. 后台会话能不能续接一段在终端按过 Esc 的交互会话。
- 本轮的隔离做法：为避免 7.3 那类事故，所有会话只在 `.lab/w/` 下各自 `git init` 的「隔离仓库」里跑。每个隔离仓库用一个本地 bare 仓库（只有 git 数据、没有工作区的仓库）作 `origin`。这样会话里的 git 命令只作用于隔离仓库，找不到外层的 Relay 仓库。建了三组：
  - `.lab/w/iso-repo`，远端 `.lab/w/iso-remote.git`；
  - `.lab/w/iso-bg`，远端 `.lab/w/iso-bg-remote.git`；
  - `.lab/w/iso-bgctl`，远端 `.lab/w/iso-bgctl-remote.git`。
- **结果：第一次启动就停下，计划的四项和中途追加的一项都没测。**
  - [实测] 在 `.lab/w/iso-repo` 起交互式会话（manual 模式，加载探针插件），屏幕是信任框，原文：

    ```
    Trust this folder?
    /Users/bytedance/Developer/personal/Relay/.lab/w/iso-repo
    Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions
    o No, exit
      Yes, I trust this folder
    ```

    出处：`.lab/logs/R2-0-trust-canary/screen-01-startup.txt`。取屏里的选中标记落在 `No, exit` 一行，看来这是默认选项 [推断：screen 取屏把标记字符写坏了，只剩一个 `o`]。这个目录原名 `R2-1-gate`，为免重测时覆盖证据改了名，所以 `cmdline.txt` 里的 `--debug-file` 还是旧路径。
  - 接受信任会往 `~/.claude-ng2/.claude.json` 写这个目录的信任记录。本轮规则不允许写配置目录，所以没有接受，驱动脚本按 Ctrl+C 退出。
  - 信任框挂着的约 61 秒里，探针 mod 没有上报任何事件，`.lab/logs/` 下没有新的 `events.jsonl`。debug 日志只有 11 行：托管设置、项目设置文件查找、键位、终端能力探测，以及 00:38:08（UTC，约在按 Ctrl+C 时）的一次设置文件重读，没有一行插件或钩子的加载记录（`.lab/logs/R2-0-trust-canary/debug.log`）[实测]。
  - 退出后核对 [实测]：
    - `.claude.json` 里没有 `.lab` 下的项目条目；
    - `~/.claude-ng2/projects/` 下没有这个目录的会话记录；
    - 没有残留进程。

    出处：`.lab/logs/R2-0-trust-canary/relay-check.txt`（`.claude.json` 条目、进程）和 `config-dir-check.txt`（会话记录目录；在配置目录里也搜不到这次的会话 ID `a9a4ea1b`）。
- **第 10 节有一句话要收窄**：第 10 节写「`.lab` 下的目录都继承父目录的信任」。
  - [实测] 同一版本 2.1.354、同一配置目录下，第 12 节在 `.lab/w/t5pre`、`.lab/w/t5new` 起交互会话，没出现信任框。这两个目录没有自己的 `.git`，git 根目录是 Relay。这次的 `.lab/w/iso-repo` 自己 `git init` 过，git 根目录是它自己，弹了信任框。出处：`.lab/logs/R2-0-trust-canary/t5-control-check.txt`，原文 `screen-new-01-perm.txt: size=   20801 trust-hits=0`、`iso-repo: own .git=yes toplevel=…/.lab/w/iso-repo`。
  - [推断] 所以那句话只对不是独立 git 根目录的子目录成立。自己是 git 根目录的子目录，即使在已信任的目录之下，也要单独信任。依据只有这一组对比；2.1.353 是否也这样，没测。
- 对 Relay 的含义 [推断]：
  - 用户在已信任的目录下新建或克隆一个嵌套仓库，第一次在里面开 Claude Code 也会弹信任框。
  - 信任框出现时插件还没运行（见上），所以手机答不了信任框。常驻进程若在这样的目录里起交互式 `claude`，会卡在信任框上，要用户回到电脑上确认。
  - 用 `claude --bg` 在未信任目录里新建会话会怎样，没测。这正是 0.5 第 1 项推荐的新建方式。
  - git worktree 的工作目录也是自己的 git 根目录。照上面的推断，建在已信任目录之外的 worktree，第一次打开时大概也要单独信任。下面追加项的 (b) 要测的就是这一点。
- **未测**：
  - 上面计划的四项全部未测。
  - 调度方在本轮中途追加了一项，排在第 3 项之后。背景是手机新建会话时要能选「主 checkout」「已有的 worktree」或「新建 worktree」。要测两件事：
    - (a) `claude --bg -w <名字>`，加关掉隔离的设置文件，用 bypass 模式，让它改一个文件。看 worktree 建在哪个路径、在哪个分支；会话的工作目录是不是这个 worktree；会话记录里有没有「做完自己 commit、有远端就 push」那类指示；实际有没有 commit，有没有 push 到 bare 远端。
    - (b) 先用 `git worktree add` 在 `.lab/w/` 下建好一个 worktree，再在那个目录里起 `claude --bg`，同样关掉隔离、用 bypass。看它能不能直接起来，目录要不要单独信任，有没有被再套一层 worktree。

    这一项同样只能在隔离仓库里跑，同样被信任框挡住，也未测。
  - 这些都等用户决定能不能为隔离仓库写信任记录之后再做。
- **本轮核对与清理** [实测]：
  - Relay 仓库：
    - `git worktree list` 只有主工作区；
    - 分支只有 `main`、`plan/milestones-architecture`、`remotes/origin/main`；
    - `status --short` 只有原有的三项未跟踪文件，加上本节的追加改动；
    - HEAD 变过两次，都不是测试会话产生的：
      - 任务开始时是 `4e3d84d`。19:25:37 变成 `c5d437b`，作者 YisenFE，只改了 `docs/design/agent-protocol.md`。这时本轮还没起任何测试会话，第一个 19:37 才起。以 `c5d437b` 为开测基线。
      - 19:48:46 又变成 `8e10795`，作者 YisenFE，改了 `GLOSSARY.md`、`docs/design/agent-protocol.md` 和三个票文件：票 09（Claude Code 接入方式）、票 13（里程碑划分）、票 15（第一个里程碑的任务）。这时唯一的测试会话已在 19:38 退出，之后没再起过会话。
  - 没有起过后台会话，后台服务没启动过（`claude daemon status`：`not running`）。没有 `relaylab-` 开头的 screen。桥接进程已停。
  - `~/.gitconfig` 的校验和与开测前一致。
  - 本轮留在 `.lab/` 里的东西：
    - 上面三组隔离仓库；
    - 驱动脚本 `.lab/bin/r2check.py`、`r2gate.py`、`r2bg.py`；
    - 日志 `.lab/logs/R2-00-baseline/`、`.lab/logs/R2-0-trust-canary/`。
