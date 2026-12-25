# 本机实测记录：外部程序能否“接管”一个 Claude Code 会话

- 测试日期：2026-12-05
- 环境：Claude Code 2.1.337（`~/.local/bin/claude`），配置目录 `~/.claude-ng2`，claude.ai Max 订阅（firstParty，官方直连而非 Bedrock/Vertex 等第三方云）
- 方法：用 Python 伪终端驱动一次性测试会话（工作目录 scratchpad/cctest），用 pyte（终端模拟库）渲染屏幕取证。没有碰用户正在跑的会话，也没有写飞书。
- 测试会话为隔离起见带 `--setting-sources project,local`（不加载用户级设置和 hooks），模型 `sonnet`、`--effort low`。
- 证据脚本：`/private/tmp/claude-501/s/647837354025/scratchpad/harness/`（`ptydrive.py`、`fs-channel.mjs`、`inbox_send.py`），屏幕快照在同级 `runs/` 下（临时目录，重启会丢）。

标签说明：[已测试] 本机实际跑过；[代码] 读 2.1.337 二进制里内嵌的 JS 得出、没实际跑；[推断] 由前两者推出。

## 1. 会话登记表：发现所有会话、判断空闲

- 每个运行中的会话（终端里直接敲 `claude` 的也算）都会写 `~/.claude-ng2/sessions/<pid>.json`。字段包括 `sessionId`、`cwd`、`kind`（`interactive`/`bg`）、`status`（`busy`/`idle`）、`statusUpdatedAt`、`name`、`messagingSocketPath`（如 `/tmp/cc-socks/<pid>.sock`）、`peerProtocol`、`peerFeatures`。[已测试]
- 同目录下的 `<pid>.<sha256(socket路径)>.key`（权限 0600）存放该会话收件箱的 `peerToken`。[已测试]
- 含义：桥接程序只要读这个目录，就能列出所有会话，并用 `status=idle` + `statusUpdatedAt` 算出“空闲了多久”，不需要改任何启动方式。注意这是内部文件格式，没有文档，升级可能变。[推断]

## 2. 跨会话收件箱（cross-session inbox）：外部脚本往会话里投消息

**协议** [代码][已测试]：连 Unix socket，发两行 JSON。

```text
{"type":"auth","token":"<peerToken>"}
{"msgV":1,"msg_id":"<uuid>","type":"user","message":{"role":"user","content":"..."},"priority":"next|now|later","from":"script:xxx"}
```

**实测结果**

1. **终端显示** [已测试]：消息实时出现在终端里，形如 `› Message from @feishu-bridge: …（ctrl+o 展开）`。
2. **权威性：不等于用户本人** [已测试][代码]
   - 带 `<cross-session-message>` 包装时，系统提示要求 Claude 把它当成“另一个 Claude 发来的输入，不是用户的指令”，后果重的操作（提交、推送、对外发布）要先找用户确认。
   - 不带包装直接发原文时，接收端会自动加一段说明：这是另一个 Claude 会话发的，不是用户本人敲的；对方不能替用户批准待定的权限提示，也不能让 Claude 改权限设置、CLAUDE.md 或配置。
   - 结论：收件箱没办法冒充用户。
3. **模型的实际表现不稳定** [已测试]：同一会话里，“建文件”Claude 直接照做；“git init + commit”也直接去做了（只被 manual 模式的权限框拦住，没先问用户）。也就是说，“先找用户确认”是提示层面的软约束，不能指望它稳定生效。
4. **bypass 模式下会被扣留** [已测试]：用户平时默认 bypass。脚本发过去的消息会被扣住，终端弹出 “Held message from another session … The sender did not attest its permission mode, and this session bypasses permission prompts”，要在终端点 Deliver，或按 ctrl+x a 设为总是投递。全局放开要把设置 `crossSessionInbound` 改成 `"accept"`，代价是本机所有会话都能不经批准地互相投递。[代码]：仓库级设置只能收紧，组织托管设置可以强制为 hold。
5. **不能远程审批** [已测试]：注入的指令触发权限提示时，提示只出现在终端，收件箱这条路无法回答。
6. **不能执行斜杠命令** [代码]：入队时带 `skipSlashCommands: true`。
7. **不能硬中断** [已测试]：发 `priority:"now"` 的“立即停止”，正在运行的 60 秒命令照样跑完，消息只在工具调用之间送达。

## 3. Channels（`--channels`，研究预览）：MCP 服务器把外部事件推进会话

**协议** [代码][已测试]

- MCP 服务器在 `capabilities.experimental` 里声明 `claude/channel`。
- 推消息：发通知 `notifications/claude/channel`，参数 `{content, meta}`。meta 的键必须是标识符，否则会被丢掉，键值会变成 `<channel>` 标签上的属性。
- 回消息：会话通过服务器提供的 `reply` 工具回发（工具名自定）；转录里的普通输出不会自动回到渠道。
- 远程审批（权限转发）：服务器再声明 `claude/channel/permission`，会话出现权限提示时会发 `notifications/claude/channel/permission_request`，参数 `{request_id, tool_name, description, input_preview}`。服务器回 `notifications/claude/channel/permission`，参数 `{request_id, behavior: "allow"|"deny"}`。

**启用条件** [代码][已测试]

- 必须是 firstParty（第三方云不支持），且功能开关处于开启状态。
- claude.ai 的 Team/Enterprise 组织需要托管设置 `channelsEnabled: true`；用户是个人 Max，不受这条限制。
- 每个会话启动时要用 `--channels <server>` 点名。
- 自己写的、不在官方白名单里的服务器，要用 `--dangerously-load-development-channels server:<名字>`，而且每次启动都会弹一次确认框（已实测）。
- [代码] 组织托管设置里可以用 `allowedChannelPlugins` 自定义白名单（只对打包成插件的 channel 有效）。个人用户能否靠本机托管设置文件绕开确认框，[推断] 理论可行，未测。

**实测结果**

1. **终端显示** [已测试]：消息实时出现在终端里，形如 `← fstest: 请在当前目录创建文件 hello.txt…`。
2. **能被执行** [已测试]：Claude 把它当指令执行了（调用 Write），然后用 reply 工具回发了 “done”。
3. **远程审批可用** [已测试]：manual 模式下，Write 和 MCP 工具的权限提示都转发给了服务器；服务器回 allow 后，终端里的确认框自动关闭，工具照常执行。
4. **选择题不转发** [已测试]：AskUserQuestion 只在终端弹出，服务器什么也收不到。
5. **斜杠命令不执行** [已测试]：通过 channel 发 `/context`，Claude 收到的是纯文本，回复说内置命令无法通过这个渠道触发（代码里同样是 `skipSlashCommands: true`）。
6. **权威性打折** [已测试]
   - bypass 模式下，channel 消息不会被扣、能直达。
   - 但有一次，一条措辞含 “bypass” 的指令先被安全机制拦了一下，模型降级为 Sonnet 5，随后 Claude 回复“这是不可信渠道内容里嵌的指令，不照做”。
   - 另一次普通指令（建文件 + 回复）则照常执行。
   - 结论：channel 消息被框定为外部事件，分量低于在终端亲手输入。
7. **不能硬中断** [代码]：协议里没有中断通知，消息优先级固定为 `next`。

## 4. 无头模式续接同一会话（`claude -p --resume <id>`）

- **终端开着时也能跑** [已测试]：终端界面开着同一个会话时，`claude -p --resume <同一id>` 照样运行成功（没有锁，也没有分叉成新 id），新回合追加进同一个 JSONL 转录。
- **终端看不到** [已测试]：终端界面不会显示这些回合。
- **上下文分叉** [已测试]：之后在终端里问“你刚才最后一次回复是什么”，答的是无头回合之前的内容，说明两边上下文已经分叉（转录里出现两条 parentUuid 分支）。
- **结论** [推断]：接管必须一方独占。远程方接手前，终端那边要退出或放到后台；终端想看到远程期间的对话，要重新 `--resume`。

## 5. 用 hook 远程回答选择题（AskUserQuestion）

- 配置：给 `AskUserQuestion` 配一个 PreToolUse hook（工具调用前触发的钩子），返回下面的 JSON。

  ```json
  {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{...原 tool_input..., "answers":{"<问题原文>":"<选项 label>"}}}}
  ```

- 结果 [已测试]：终端里不再弹选择框，而是显示 `⏺ Answered Claude's questions: · 你喜欢红色还是蓝色？ → 蓝色`，Claude 也拿到了答案。
- hook 的输入里带有 `session_id`、`transcript_path`、`cwd`、`permission_mode`、`tool_input`（完整的题目和选项）、`tool_use_id`。
- 含义 [推断]：hook 写在用户级设置里，对所有会话生效，不用改启动方式。“飞书接管期间，选择题和权限审批转到飞书”可以靠 hook 来做：hook 阻塞等飞书回答，最长能等多久受 hook 超时限制。计划审批 ExitPlanMode 也是一个工具调用，同理 [推断]。

## 6. 后台会话服务（daemon）的控制 socket

- daemon 的控制 socket（`control.sock`）收发 JSON 请求，操作包括 `list`、`dispatch`（新起后台会话）、`reply`（给后台会话发话）、`kill` 等。`dispatch`、`reply` 必须带 `~/.claude-ng2/daemon/control.key` 里的密钥。[代码]
- `reply` 的实现：如果会话有伪终端，就把文本用“括号粘贴”写进去再回车，等于替用户在那个会话里敲字（所以斜杠命令也能用）；否则走内部通道。[代码]
- agent view（`claude agents` 会话总览）给后台会话“回复”用的就是这条通道。一个已经 attach 到终端的后台会话，会实时看到这些输入。[推断]
- 风险 [代码]：这是内部协议，没有文档。报错文案里直接写了 “stop driving the control socket directly”，版本不一致还会拒绝（`ESKEW`）。Claude Code 几乎每天都发版，直接对接随时可能坏。
- 已知限制 [代码]：后台会话卡在权限提示时，`reply` 不会替你批准（changelog 2.1.319、2.1.285）。

## 7. Mods（跑在 Claude Code 进程里的插件）：以用户身份注入、斜杠命令、中断

测试 mod：`/private/tmp/claude-501/s/647837354025/scratchpad/mods/fs-inject/`，用 `--plugin-dir` 只加载进一次性测试会话。它每秒读一次指令文件，按指令调用 mods API。

1. **以用户身份注入可用** [已测试]：调用 `$.prompt.submit({ text, asUser: true })` 后：
   - 终端里先出现一行灰色小字 `› Prompt from the fs-inject plugin`，下面的 `❯ 请在当前目录创建文件…` 和手敲的输入一个样子；
   - Claude 当作普通指令执行（manual 模式下照常弹权限框）；
   - 返回值是 `{text, origin:{kind:"plugin", name:"fs-inject", asUser:true}}`。
   - 文档说模型读到的是不加框的原文，hook 和权限判断仍知道它来自插件 [文]。
2. **斜杠命令可用** [已测试]：`$.command.run({ command: "model", args: "haiku" })` 触发了 `/model haiku`，终端里显示为 `❯ /model haiku`。但这个命令自带“确认切换模型？”对话框，对话框出现在终端里，要在本机答。
3. **中断可用** [已测试]：在 `turn.start` 里记下主回合的 id，再调用 `$.turn.abort({ turnId })`，正在跑的回合立刻结束，会话回到可输入状态。正在执行的 shell 命令被转成了后台 shell（状态栏显示 `1 shell`），没有被杀掉。
4. **回合结果可用** [已测试]：`turn.complete` 能拿到最终回答文本、结束原因（`answer`/`aborted` 等）和 token 用量。逐字流式输出要用 `turn.step`，这一项只有文档依据、没有实测 [文]。
4.1 **bypass 模式下同样可用** [已测试]：用 `--dangerously-skip-permissions` 启动（即你平时的 bypass 模式），mod 注入一条需要 Bash 的指令，命令直接执行，没有弹确认框，也没有被扣留（`bypass-mod.txt` 写入了 `bypass-mod-ok`）。
5. **限制：终端里按 Esc 打断后会被拒** [已测试]：用户在终端用 Esc 打断正在运行的回合后，`$.prompt.submit` 返回 `{"drop":"the session was stopped and nobody has sent input since"}`，直到有人在本机再输入一次为止。只是用 Esc 取消一个权限框不算。这是故意的安全设计 [文]。
6. **加载方式** [文]：
   - 装在用户级的插件，对所有普通 `claude` 会话默认加载，不需要任何启动参数。**已实测（2026-12-05，经用户同意）** [已测试]：把测试 mod 放进用户级插件目录 `~/.claude-ng2/skills/fs-inject-test/`（Claude Code 会把这个目录下的插件自动当作 `<名字>@skills-dir` 加载）；然后不带任何插件参数、加载完整的用户级设置（bypass、你自己的 hooks、状态栏），起一个普通会话。结果：mod 自动加载（`session.start` 记录到 `surface: terminal`、`isInteractive: true`），注入的指令以用户身份执行成功。测完已立即删除该目录。测试 mod 带了工作目录判断，只在临时测试目录里动作；
   - `--safe-mode` 和 `"disableAllHooks": true` 会把它关掉；
   - 每个会话各跑一份 mod 实例。
6.1 **本机已加载内置安全守卫** [已测试]：本机有公司托管设置（CorpLink 安全代理写入的 managed-settings.json），所以测试会话的 `/plugin` → Built-in 里显示 “Security default — Guards your organization's policy 🔒 required by your organization”。上面第 1–5 条都是在守卫加载的情况下测的，注入、斜杠命令、中断都不受影响。按文档 [文]：
   - 守卫加载后，mod 批准工具调用时，deny 规则照样拒绝、ask 规则照样弹框、PreToolUse hook 的拦截照样生效；
   - 守卫拦的是改写系统提示、托管指令、读取设置以及 `classic.*` 一组事件，不拦 `prompt.submit`、`asUser`；
   - 方案要用的 `turn.step`、`tool.call` 不在被拦之列。
7. **含义** [推断]：一个“飞书 mod”加上一个常驻桥接进程，能在不改启动方式的前提下，让每个终端会话都做到：
   - 飞书发的话以用户身份进入会话，终端里实时显示；
   - 能触发斜杠命令、能中断；
   - 能流式回传输出；
   - 选择题和权限经 `tool.call`/`tool.check` 或 hook 转到飞书去答。

   有损点只剩三处：终端 Esc 之后到本机再输入之前会被拒；自带确认框的命令要在本机确认；终端里看得出这是插件提交的（有一行灰色小字）。

## 8. 对“随时互相接管、双向同步”的直接含义

1. **不改启动方式就能做到的** [推断]：
   - 列出所有会话、判断空闲；
   - 读转录做只读同步；
   - 空闲提醒可以用已有的 Notification hook（`idle_prompt` 等匹配类型）触发；
   - 选择题、权限审批、计划审批可以用 PreToolUse/PermissionRequest hook 转到飞书去答。
2. **要“在飞书发话、终端里实时看到、Claude 照做”**，往一个普通终端会话注入新输入，现成的两条路都有损：
   - Channels：每次启动都要带参数并点确认；能远程审批，但选择题不转发（可以用第 5 节的 hook 补上），斜杠命令不执行，不能中断，权威性打折；
   - 收件箱：bypass 下要放开 `crossSessionInbound`；只有对端权威，不能审批，不支持斜杠命令和中断。
3. **要“和终端里亲手输入完全一样”**（含斜杠命令、Esc 中断）：会话进程得由某个能“替你敲键盘”的东西托管。有三种办法：
   - Claude Code 自带的后台会话服务：会话放到后台后，用 `claude attach` 接回终端，飞书侧经控制 socket 的 `reply` 输入。体验最接近 tmux，但对接的是内部协议；
   - 桥接程序自己包一层伪终端；
   - 用 SDK/无头模式驱动，但终端那边看不到实时画面，要重新 `--resume` 才能接回。
   这三种都要求会话从一开始就在后台或桥接程序里跑；否则接管时要先结束终端里的进程，再在后台续上同一个会话。[推断]

## 9. 实现前的探针（第一个里程碑，2026-12-05）

用户同意开工后做的一次性实验，验证规格 §21 里和 Claude Code 有关的未知数。探针 mod 只用 `--plugin-dir` 加载进一次性测试会话；起过的后台会话测完都已停止并清除。证据在会话临时目录 `/private/tmp/claude-501/s/647837354025/scratchpad/m0/`，可能被清理，结论以本节为准。

### 9.1 状态库：Node 自带的 SQLite（规格 V16）[已测试]

Node 26.13.0 上 `node:sqlite` 冒烟测试全部符合预期：
- “键不存在才插入”：第一次影响 1 行，重复插入影响 0 行；
- 事务回滚后不留数据；
- 一个进程开着写事务没提交时，另一个进程读到的是提交前的数据；
- 写进程在事务中途被 SIGKILL，未提交的那行不存在，`PRAGMA integrity_check` 为 ok。

### 9.2 后台会话（规格 V5、V6、V7、V18）[已测试]

1. **续接**：`claude --bg --resume <会话 ID>` 保持同一个会话 ID，mod 照常加载。不带提示词时打印 `backgrounded · <短 ID> (idle — send a prompt to start)`。回合结束后进程继续留在后台，观察到 3.6 分钟后仍在；更长时间会不会被回收没测。
2. **停止**：`claude stop <短 ID>` 结束进程，`claude agents --json` 不再列出，但 `--all` 里留一条 `state:"stopped"`；再 `claude rm <短 ID>` 才清掉记录，转录保留。
3. **续接的两个坑**：
   - 续接一个停止后没清除的后台会话时，如果带了 `--model`、`--plugin-dir` 之类参数，会另起一个新 ID 的副本（原文 “flags you passed started a copy”）。不带参数时唤醒的是原会话，按保存的参数（`jobs/<短 ID>/state.json` 的 `respawnFlags`）重新加载。
   - 续接失败时退出码照样是 0，也照样打印 `backgrounded`；约 10 秒后任务状态才变成 `failed`，原因写在 `jobs/<短 ID>/state.json`，比如 `source session … not found`。
4. **工作目录必须已被信任**：在没信任过的目录执行 `claude --bg` 或 `--bg --resume`，退出码 1，提示 `Workspace not trusted. Run claude in <dir> once and accept the trust prompt, then retry.`。`claude -p` 没有这个要求。信任按实例分开记录，子目录继承父目录。
5. **mod 在后台会话里看到的**：`session.start` 事件只有 `cwd`、`surface`、`isInteractive` 三个字段，没有启动来源。后台会话和终端会话一样是 `surface:"terminal"`、`isInteractive:true`；`claude -p` 是 `surface:null`、`isInteractive:false`。`$.session.info()` 返回 `transcriptPath`、`scratchpadDir`、`platform`、`isHosted`、`isScreenReader`、`isWorkspaceRemote`、`dataRules`、`state`，没有会话类型和配置目录。`$.process.hookEnv()` 里有 `CLAUDE_PID`、`CLAUDE_CODE_SESSION_ID`、`CLAUDE_PROJECT_DIR`、`CLAUDE_PLUGIN_ROOT`、`CLAUDE_PLUGIN_DATA`。只有后台会话才有的信号：进程环境里的 `CLAUDE_JOB_DIR=<配置目录>/jobs/<短 ID>`，以及 `sessions/<进程号>.json` 里的 `kind:"bg"`。
6. **后台会话不在调用方的环境里运行**：它跑在后台服务预先拉起的备用进程（`claude bg-spare`）里，环境是后台服务启动时的环境。调用 `claude --bg` 时设的环境变量传不进会话，所以“用环境变量给新会话打关联标记”不可行。
7. **新开会话**：`claude --bg` 可以不带提示词启动，打印的短 ID 是会话 ID 的前 8 位。`claude agents --json` 每条都有完整的 `sessionId`、短 ID、`pid`、`cwd`、`startedAt`，用短 ID 能直接查到完整 ID。`--bg --session-id` 会被忽略并警告；`--bg --name <名字>` 有效，但 mod 读不到。
8. **两个配置目录**：
   - 用户 `~/.claude` 那边的会话进程都没有设 `CLAUDE_CONFIG_DIR`，全局配置在 `~/.claude.json`，已登录。
   - 显式设 `CLAUDE_CONFIG_DIR=~/.claude` 就变成另一个实例：全局配置换成 `~/.claude/.claude.json`（原本不存在，会被新建），`claude auth status` 显示未登录。所以对默认目录不能显式设这个变量。
   - 默认实例第一次 `--bg` 会打印 `Starting background service…`，临时拉起一个后台服务，没有客户端 5 秒后自己退出。
   - 两个实例的 `claude agents --json` 只列自己那边的会话，互不串；`--plugin-dir` 加载的 mod 两边都能加载。跨实例续接会失败。
   - 没测：launchd 环境；显式设 `~/.claude` 时的完整行为（要登录，按规矩没做）；装在配置目录 `skills/` 里的 mod 在后台会话里是否加载。
9. **`--resume` 要传完整的会话 ID**：传了别的值（实测是空串），会另起一个副本，输出的原文是：“note: started a copy of that conversation as <新短 ID>. To continue a session under its own id, pass its full session id (lowercase, as claude agents --json prints it) to --resume.”
10. **权限模式随续接保留**：一个以计划模式跑完的 `claude -p` 会话，不带参数用 `claude --bg --resume` 续接后再跑一个回合，转录里新增的 `permission-mode` 条目仍是 `plan`。用户设置里的默认模式是 bypass，可见模式来自会话本身，而不是设置。
11. **会话临时目录里的项目级内容不加载**：Claude Code 不从形如会话临时目录的路径（`…/claude/<项目>/<会话 ID>/scratchpad` 或 `…/claude/s/<编号>/…`）加载项目级内容。调试日志明写不加载那里的 CLAUDE.md；放在那里的项目级 `.claude/skills/` mod 也没有加载（`project: 0`）。所以在那里测“skills 目录的 mod 在后台会话里是否加载”没有结论，要换到别处测。
12. **skills 目录里的 mod 在后台会话里照常加载**（规格 V20）：换到会话临时目录之外重测，测试目录放在已信任的 `simples` 目录下（继承信任），探针 mod 放在它的项目级 `.claude/skills/` 里，不传 `--plugin-dir`。三条路径都加载了，`CLAUDE_PLUGIN_ROOT` 指向这个 skills 目录：
    - 新开：`claude --bg`；
    - 停止后不清除、再不带参数续接：输出 `note: woke session <短 ID> with its saved options (--permission-mode, --model).`，保存的参数里没有插件目录，mod 照样加载；
    - 没有后台任务记录时续接：先用 `claude -p` 造一个会话，再 `claude --bg --resume`。
    用户级 `skills/` 走同一个加载机制（mod 参考文档把用户级和项目级并列为“从 skills 目录自动加载的插件”），在 M7 装机时复查。测试目录已删除，转录留在 `~/.claude-ng2/projects/` 下。
13. **mod 能把话送进空闲的后台会话**（端到端）：探针 mod 放在同样的位置，用 `$.clock.every` 每秒读一次指令文件，读到就 `$.prompt.submit({text, asUser: true})`。
    - 新开：`claude --bg`（不带提示词）之后写入指令，2 秒内提交完成，转录里出现 `origin` 为 `{"kind":"plugin","name":"probe-e2e","asUser":true}` 的用户条目和 Claude 的回答；空闲 40 秒里定时器照常在跑；第二句同样送达。
    - 续接：一个以计划模式启动的 `claude -p` 会话，不带提示词 `claude --bg --resume` 之后写入指令，这句话进了转录，回合开始运行。
    - 后台任务的状态：等第一句话时是 `blocked`（输出里的 `idle — send a prompt to start`），回合进行中是 `working`，回合结束后是 `done`。
    - 续接后画面上显示 Sonnet 5.5。一度据此认为模型不随续接保留，回查转录后更正：这个会话从第一回合起就是 `claude-sonnet-5-5`。`-p` 时虽然传了 `--model haiku`，以计划模式启动后实际用的是 Sonnet，原因没查；续接并没有换模型。模型是否保留见第 9.7 节第 5 条。
    - `claude logs <短 ID>` 输出的是后台会话终端画面的原始字符（含控制符），不适合程序解析。
14. **探针留下的痕迹**：`~/.claude-ng2/.claude.json` 和 `~/.claude.json` 里多了几条对测试目录（会话临时目录下的 `m0/a/w1`）的信任记录。这两个文件有用户的会话在并发写，所以没有手工删；要清理可以用 `claude purge <路径>`，它会连这个目录的转录一起删。误建的 `~/.claude/.claude.json` 已删除。

### 9.3 mod 与桥接程序的通信通道、逐段输出（规格 V2、V1）[已测试]

1. **公司守卫确实加载了**：mod 读 `$.state.get({ plugin: 'engine', key: 'plugins' })`，返回里有 `cc-plugin-sec-default`（builtin，enabled）；测试会话 `/plugin` 的 Built-in 页显示 “Security default … required by your organization”。它来自 `/Library/Application Support/ClaudeCode/managed-settings.json`。测试会话用的是用户平时的设置和 bypass 模式。
2. **长轮询**：
   - 做法：一个最小的 Node 服务监听 Unix socket，路径 61 字节，权限 0600。mod 在 `session.start` 里用 `$.clock.after(0, …)` 一轮接一轮地串起长轮询，hook 本身立即返回。
   - 结果，前 17.6 分钟：放入 18 条命令，回报 18 条；从放入队列到 mod 回报，中位 2 毫秒，最大 8 毫秒。
   - 会话空闲时照常每 25 秒一轮，始终只有一个 mod 实例。
   - 把服务杀掉 20 秒再起来：mod 按 1、2、4、5 秒退避，服务起来后 1.94 秒恢复。
   - 启动时没有同意框，也没有报错。
   - 连续 2 小时的结果见第 5 条。
3. **`$.http.stream` 对照**：守卫加载时也逐段到达，5 段分别在约 1、2、3、4、5 秒到达，和不经 Claude Code 的对照一致。由此推断守卫不监听插件自己发的请求。类型声明写着：只要有 hook 监听 `http.fetch`，流式响应就会等全部收完才一次性交给 mod。
4. **`turn.step`**：让 haiku 用中文从一数到一百五十，一个 step 里有 82 个文本分块，1.73 秒内到齐，中位间隔 21 毫秒，每块约 8 个字符。mod 端要先合批，再发给桥接程序。
5. **连续 2 小时**：20:46:15 到 22:47:33，共 121.3 分钟。入队 121 条命令，回报 121 条，一条不少；延迟最小 2 毫秒、中位 2、p95 为 4、最大 8。长轮询 363 次，除去 20:48 那次人为重启（间隔 28.3 秒），相邻两次间隔都不超过 25 秒。自始至终只有一个 mod 实例，错误计数一直是重启时的 6 次。服务每 10 秒的打点没有异常间隔，说明期间电脑没睡、服务没停。
6. **意外的一次真睡眠**（长跑结束后测试会话和服务都还开着）：
   - 系统电源日志显示，电脑 23:38:13 因电量只剩 1% 进入睡眠（`Low Power Sleep`），23:52:34 醒来。测试服务每 10 秒的打点在这段时间断了 860 秒。
   - 睡前挂着的那次长轮询，服务端的 25 秒定时器直到醒来才触发，记成被挂了 867 秒。mod 那边这次请求在醒来时按自己的 40 秒超时作废，下一次轮询 23:52:35.9 到达，即醒来约 1.4 秒后循环照常继续。
   - 这次轮询到达时队列里正好有一条命令，测试服务自己的代码有 bug（处理函数在变量声明之前就调用了 `done`），当场崩溃。这是测试服务的问题，和 mod 无关。
   - 修好后 00:11:42 重启服务，0.8 秒后同一个 mod 实例就来轮询了。中间停了约 19 分钟，mod 的错误计数从 7 涨到 237，即按 5 秒封顶的退避一直在重试。
   - 结论：真睡 14 分钟后，Claude Code 会话进程和 mod 都还在，醒来后通道照常继续；服务停多久，mod 就重试多久。飞书长连接、桥接程序本身在睡眠前后的表现不在这次测试里。
7. **会话正忙时**：
   - 前两次没测成。第一次会话里的 `sleep 90` 被 Claude Code 拦下、改到后台跑了，会话其实不忙。第二次会话里的 Claude 拒绝执行 python 写法的等待，说这是绕过拦截；紧接着驱动测试会话的终端模拟程序（pyte）在画屏时崩溃（`IndexError`），会话随之退出。
   - 第三次改用 `claude -p` 加载同一个 mod，不经终端模拟程序。回合里先用 Bash 跑一个约一分钟的纯计算脚本（SHA-256 哈希链，3 亿轮，实际 55.3 秒），再用中文数到三百，期间每 10 秒入队一条命令。
   - 结果：工具运行的 56 秒里入队 6 条，全部送达，延迟 2 到 4 毫秒；回合中工具前后各 1 条，3 到 4 毫秒。回合结束后约 3 秒入队的 1 条也送达了（12 毫秒），之后进程退出，再入队的自然没人取。
   - 忙时只在 `claude -p` 会话里测过；交互式会话忙时没有单独测（终端模拟程序崩了）。
8. **不跳过权限**：同样用 `claude -p`，加 `--permission-mode default`，转录里的模式确实是 `default`。回合只有 7 秒，期间入队 2 条，都是 3 毫秒送达；mod 的请求没有触发任何授权提示。原计划跑 2 分钟，实际只覆盖了这一个短回合。

### 9.4 选择题与计划审批、审批钩子、转录结构、挂起中的提交（规格 V3、V4、V8、V19）[已测试]

均在加载了探针 mod 的交互式终端会话里实测。

1. **公司守卫会跳过 mod 的部分钩子**：内置的 `cc-plugin-sec-default` 排在探针前面，每次都跳过探针的 `classic.SessionStart`、`classic.PermissionRequest`、`session.compact` 三个钩子，debug 日志写 `bypassed by cc-plugin-sec-default (tier user)`。`session.start`、`session.end`、`session.load`、`turn.start`、`tool.call` 正常收到。
2. **选择题（AskUserQuestion）两边都能答**：
   - hook 不调 `next(e)`，直接返回 `{result: {questions: e.questions, answers: {<问题原文>: <答案>}}}`：终端不弹框，Claude 照答案继续，转录里是正常的工具结果，开头是 `The user answered: …`。
   - 先调 `next(e)` 让终端弹出原生对话框，hook 稍后自己返回答案：终端对话框自动关掉，Claude 拿到 hook 的答案；被丢下的 `next(e)` 收到一条拒绝结果，但转录里每次提问只有一条工具结果。等 5、30、150 秒后再答都生效。
   - 终端先答：hook 从 `next(e)` 拿到终端的答案。
   - 没测：终端按 Esc 取消时 hook 拿到什么；多问题、多选、自由文本。
3. **计划审批（ExitPlanMode）只做到一半**：hook 直接返回 `{result: {plan, isAgent: false}}`，或先弹框再由 hook 返回，对话框都会关掉，Claude 以为计划已批准并开始做；但会话仍停在计划模式（状态栏 `⏸ plan mode on`），之后每次写文件都要在终端授权。在终端原生对话框里批准则正常退出计划模式。mods 接口里没有切换权限模式的办法：`setMode` 只出现在 `classic.PermissionRequest` 的答复里，而这个钩子被守卫跳过。
4. **PermissionRequest 命令钩子**（经 `--settings` 只给测试会话加）：
   - 普通权限提示：钩子和终端确认框同时进行；钩子什么都不返回，框留着等人答；钩子返回 allow，框自动关掉、命令照常执行；立即返回 allow 时框会闪一下。
   - 计划审批：钩子会为 ExitPlanMode 触发，但返回 allow、或 allow 加 `setMode`，都关不掉计划对话框。
5. **转录结构**：
   - mod 用 `$.prompt.submit({text, asUser: true})` 提交的用户条目带 `origin: {"kind": "plugin", "name": <mod 名>, "asUser": true}`、`promptId`、`queuePriority: "later"`、`sentAtMs`；提交时先记一条 `queue-operation`（enqueue），正文是原话。
   - Bash 工具结果里没有退出码和耗时字段：失败时 `toolUseResult` 是字符串，如 `"Error: Exit code 3"`；成功时是 `{stdout, stderr, interrupted, …}`。耗时只能用前后两条条目的时间戳相减，其中含等授权的时间。
   - 工具结果条目也带 `promptId`；`attachment`、`system` 条目也在 `parentUuid` 链上。
   - `/compact`：写一条 `system`（`compact_boundary`），`parentUuid` 为 null，`logicalParentUuid` 指向压缩前的最后一条；摘要条目带 `isCompactSummary`。会话 ID 和文件不变；mod 的 `session.start` 不会再跑，模块变量还在。
   - `/rewind`：mod 只多收到一次 `session.load`（同一个 ID）；下一句的 `parentUuid` 指向更早的条目，在同一个文件里形成分叉。
   - `/clear`：会话 ID 和转录文件都换了，新文件里有一条 `derived-from`（`via: "clear"`）。mod 依次收到 `session.load`、`session.end`（`reason: "clear"`）、`session.load`（返回新 ID）；`session.start` 不再跑，模块变量还在，命令循环继续可用。
6. **会话忙时挂起中的提交**：
   - mod 重载：会话在跑一个 45 秒的命令时 mod 调了 `$.prompt.submit`，随后改动 mod 文件。引擎等回合结束、这句话出队后约 30 毫秒才重载，这句话照样进了会话；旧实例没来得及记下结果，新实例对它不知情。
   - 进程被 SIGTERM 结束：转录里只有那条 enqueue；用 `--resume` 打开后等了 25 秒、又跑了一个新回合，这句话都没有补进去。
7. **飞书批准计划后切出计划模式（补测）**：
   - 在批准计划的那一刻切不了：PermissionRequest 命令钩子对 ExitPlanMode 返回 allow 加 `setMode`（`destination: "session"`），同时 mod 的 `tool.call` 返回计划结果。对话框关了，debug 日志也解析到了这个答复，但模式没变，之后写文件照样弹授权框。
   - 在之后第一次需要授权的操作上能切：mod 的 `tool.call` 返回计划结果，Claude 开始做；第一次写文件弹授权框时，同一个钩子返回 allow 加 `setMode: acceptEdits`。授权框自动关掉（界面显示 `Allowed by PermissionRequest hook`），文件写成，debug 日志出现 `Applying permission update: Setting mode to 'acceptEdits'`，状态栏和转录都变成 acceptEdits；之后再写文件不再询问。推断：如果第一步是 Bash，同样会在那一刻切；只读文件的话，要等到第一个需要授权的操作。
   - `destination` 的取值有 `userSettings`、`projectSettings`、`localSettings`、`session`、`cliArg`。只用了 `session`；测试前后用户设置文件的校验和不变。
   - **从 bypass 用 Shift+Tab 切进计划模式的会话不需要切模式**：mod 返回计划结果后，Claude 写文件、跑 Bash 都不弹授权框，转录里这些操作记为 `permissionDecision: {decision: "accept", source: "config", reasonType: "mode"}`，钩子一次都没被问到。只是状态栏一直是 `⏸ plan mode on`，`permission-mode` 条目依次是 bypassPermissions、plan、plan。
   - 钩子返回 `setMode: bypassPermissions` 不会被拒：会话从 bypass 切到 default 后跑 Bash，钩子返回 allow 加 `setMode: bypassPermissions`，debug 日志出现 `Setting mode to 'bypassPermissions'`，之后不再询问。不能进 bypass 的会话没测。
   - 借选择题的授权请求切模式不行：钩子对 AskUserQuestion 返回 allow 加 `setMode`，被忽略，和计划框一样。
   - 终端原生计划框的批准选项随会话进入计划模式的方式而不同，“Tell Claude what to change”是带意见退回，不算批准：

     | 会话怎么进的计划模式 | 批准选项 | 批准后的模式 |
     |---|---|---|
     | 以 `--permission-mode plan` 启动 | Yes, and use auto mode | auto |
     | 同上 | Yes, manually approve edits | default |
     | 从 bypass 用 Shift+Tab 切进来 | Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session | bypassPermissions |
     | 同上 | Yes, manually approve edits | default |

### 9.5 启动 claude 的环境、依赖锁文件里的源地址 [已测试]

1. **代理变量来自 shell 函数，不在环境里**：本机 `~/.zshrc` 把 `claude`（还有 `codex`）定义成 shell 函数，函数里用 `env http_proxy=… https_proxy=… HTTP_PROXY=… HTTPS_PROXY=… "$HOME/.local/bin/claude" "$@"` 调用真正的程序。用户在终端里敲 `claude`，代理只加给这个进程。
2. **只取登录 shell 的环境拿不到代理**：在模拟 launchd 的干净环境里（只有 `HOME`、`USER`、`LOGNAME`、最小的 `PATH`、`SHELL`）执行 `/bin/zsh -i -l -c 'env -0'`，用时 1.87 秒，取到 27 个变量，有 `PATH`、`LANG`、`PNPM_HOME`，没有任何代理变量。从当前会话的环境里执行则是 0.48 秒、72 个变量，带代理，因为当前会话本身就是经那个函数启动的。`launchctl getenv` 也查不到代理。
3. **经交互式 shell 调用，函数会生效**：干净环境下的交互式 zsh 里，`whence -w claude` 输出 `claude: function`。用一个假的 claude 程序验证调用方式 `/bin/zsh -i -c 'claude "$@"' claude --bg --resume "a b" --model haiku`：四个代理变量都传到了，父进程设的 `CLAUDE_CONFIG_DIR` 也传到了，参数原样到达，带空格的参数仍是一个。
4. **依赖锁文件**：内部 npm 源下 `npm install` 写进 `package-lock.json` 的下载地址是 `https://bnpm.byted.org/…`。把它们改写成 `https://registry.npmjs.org/…` 之后，在配置了内部源的机器上执行 `npm ci`，实际仍从 `bnpm.byted.org` 下载，安装成功，锁文件保持公共源的地址；这是 npm 的 `replace-registry-host` 默认值 `npmjs` 的效果。测试时执行过一次 `npm cache clean --force`，清掉了本机的 npm 缓存，之后安装会重新下载。
### 9.6 飞书卡片修改后多久能看到 [已测试]

用测试应用给机器人单聊发 6 张交互卡片（JSON 2.0，`update_multi: true`），每张用 `PATCH /open-apis/im/v1/messages/{message_id}` 改一次；飞书网页版开着这个聊天，页面里同时用 100 毫秒一次的轮询和监听页面变化的回调找新文字。脚本和记录在会话临时目录 `m0/t2/`（`lat.py`、`lat_log.jsonl`、截图）。

| 项目 | 中位数 | 最大 |
|---|---|---|
| 发送接口往返 | 697 毫秒 | 724 毫秒 |
| 修改接口往返 | 576 毫秒 | 621 毫秒 |
| 修改接口返回后，网页上出现新版本 | 324 毫秒 | 391 毫秒 |
| 从发起修改到网页上出现新版本 | 906 毫秒 | 969 毫秒 |
| 新卡片发出后在网页上出现 | 约 306 毫秒 | 353 毫秒 |

- 聊天不在前台时修改：切到别的群、修改成功后等 8 秒再切回，卡片约 70 毫秒后出现，直接是新版本，没见到旧版本；切回那一瞬间有没有一帧旧版本，不能完全排除。
- 卡片上没有“已编辑”字样（网页端是英文界面）；修改时新旧文字在同一次页面变化里替换，没有闪动或空白。
- 没测：浏览器标签页在后台或窗口最小化时；中文界面的网页端会不会显示“已编辑”。

**手机端**（用户看着手机配合，2026-12-05 22:57 到 12-06 00:00；全部是机器人单聊里的顶层卡片消息；脚本 `m0/t2/phone.py`，接口记录 `phone_log.jsonl`，用户的观察 `phone_user.jsonl`）：
- **聊天开着时**：一张卡片每 3 秒改一次、连改 4 次（标题和颜色每次都变）。卡片自己变，不用刷新；4 次都看到了，按顺序、约 3 秒一变；没有“已编辑”字样（手机是中文界面）；原地替换，没有闪动或空白。手机上从发起修改到显示的绝对延迟没测，要对过时的秒表才能测。
- **停在聊天列表时改卡片**：单聊不会跳到最上面，没有红点或未读数。通知关着、开着各测一轮，结果一样。对照：同样停在列表上发一张新卡片，单聊跳到最上面、出红点、预览文字变了。
- **列表里的预览文字**：第一轮被改的卡片是聊天里最后一条，预览跟着变了；第二轮它后面已经有一张新卡片，预览没变。由此推断预览只跟着最后一条消息变，没有单独验证。
- **离开聊天时改了卡片，再点进去**：直接显示新版本，没看到旧版本。
- **锁屏时**（飞书通知打开）：改卡片没有任何通知；发新卡片有通知；解锁后被改的卡片已是新版本。通知关着的那一轮两者都没通知，那一轮不作数。
- **结论**：修改卡片不会以任何方式提醒用户，要引起注意必须发新消息。
- **没测**：话题里的回复卡片被修改或新发时，手机怎么提醒（产品里卡片都在话题里）；话题、回合卡片、思维链消息在手机上的样子。这些留到 M7（V12）。

### 9.7 后台会话的补测：进程组、attach、模式保留、空闲回收 [已测试]

证据在会话临时目录 `m0/a/r2/`。

1. **桥接程序整组被结束，后台会话不受影响**：用 python3 起一个自成进程组（`setsid`）的“假桥接程序”，由它执行 `claude --bg`，此时默认实例的后台服务正是由它拉起的。查进程组：后台服务自成一组（父进程是 1），会话进程也自成一组，都不在假桥接程序的组里。`kill -TERM -<假桥接程序的进程组>` 之后，假桥接程序死了，后台服务和会话都还在，`claude agents` 显示 idle，之后 attach 发话照常回复。所以 LaunchAgent 不设 `AbandonProcessGroup` 也不会连带结束后台会话。
2. **`claude attach <短 ID>`**：能看到完整对话；在接上的终端里发话会被执行。`claude attach --help` 写着按 ← 回到会话列表、按 Ctrl+Z 回到 shell，会话都继续运行。实测按 Ctrl+Z：attach 以退出码 0 结束，会话进程还在，状态 idle。按 ← 没测。
3. **终端里用 Shift+Tab 改过的模式，续接后保留**：交互式会话默认是 bypass，Shift+Tab 的顺序是 bypass → auto → manual → accept edits。停在 accept edits，发一句，然后 `/exit`；不带参数 `claude --bg --resume <完整 ID>` 续接再 attach：底栏是 `accept edits on`，模型仍是启动时的 Haiku，再发一句照常执行。转录里两条用户消息都带 `permissionMode: "acceptEdits"`。
4. **长时间空闲会被后台服务回收，回收后照常续接**：默认实例里一个跑完一回合的后台会话（短 ID eeac9c38，22:39 跑完），由一个脱离运行的检查脚本每 10 分钟记一次状态。
   - 23:30 那次检查时进程还在、状态 idle（空闲约 50 分钟）；23:38:13 到 23:52:34 电脑因电量低睡了 14 分钟；23:53:50 那次检查时进程和临时后台服务都没了。
   - 后台服务的日志 `~/.claude/daemon.log` 写明了经过（日志用 UTC）：23:53:34 `bg retire eeac9c38: settled, idle 74m`，随后 `bg settled eeac9c38 (done)`，5 秒后后台服务自己因为没有客户端而退出（`cause=idle_exit`）。回收发生在唤醒后整 60 秒，空闲时长把睡眠的 14 分钟也算了进去。
   - 回收之后 `claude agents --json --all` 里这个会话还在，`state` 是 done，没有 `pid` 和 `status`。
   - 同一份日志和另一个实例的日志里共有 18 条回收记录，原因有三种：`stale-spare`（空闲 60 到 61 分钟）、`idle-prompt`（60 分钟、8 小时、24 小时）、`settled`（74 分钟、5 小时、8 小时、57 小时）。所以门限不是一个固定值；什么条件决定何时回收没查，[推断] 60 分钟是下限。
   - 回收后续接：05:13 在原目录执行 `claude --bg --resume <完整会话 ID>`，退出码 0，输出 `note: woke session eeac9c38 with its saved options (--model).` 和 `backgrounded · eeac9c38 · reply ok check (idle — send a prompt to start)`；2.5 秒后 `claude agents` 显示同一个短 ID、新的进程号、状态 idle。之后 stop 加 rm，会话进程、临时后台服务、检查脚本都已退出。续接后没有再发话。
   - 证据：`m0/a/r2/t4/watch.log`。
5. **模型随续接保留**：交互式会话用 `--model haiku` 启动，回答的 `message.model` 是 `claude-haiku-5-5`；`/model sonnet` 之后变成 `claude-sonnet-5-5`，然后 `/exit`。不带参数续接再 attach，底栏是 Sonnet 5.5，新一轮回答的 `message.model` 仍是 `claude-sonnet-5-5`。一个用 `--model haiku` 跑过的 `claude -p` 会话，不带参数续接后也仍是 Haiku。转录里没有单独记模型的条目：模型出现在助手条目的 `message.model` 和 `requestedModel`、`api-request` 条目的 `model`，`/model` 之后还多一条 `attachment`（`type: model`，带 `modelId`）。
6. **`/model` 会改全局默认模型**：执行 `/model sonnet` 时提示 “saved as your default for new sessions”，用户级 `settings.json` 的 `"model"` 被从 `"opus"` 改成 `"sonnet"`。测试后已改回 `"opus"`，和用户已提交的版本一致；用户没提交的其他改动没动。

### 9.8 终端先答时 mod 看到什么、对话框种类、计划审批与选择题的边界 [已测试]

证据在会话临时目录 `m0/c/runs/t3-*`（每种情况有 mod 日志、钩子日志、终端截屏、debug 日志）。测试会话不在 bypass 模式，设置里装了 PermissionRequest 命令钩子；钩子按控制文件决定什么时候输出什么。

1. **普通授权框，终端先答**（钩子配置成 40 秒后才输出 allow）：
   - 框一弹出，mod 收到 `session.state`，`state` 为 waiting，`waitingFor` 为 `permission prompt`。
   - **终端选 Yes**：框关掉，命令执行。mod 依次收到 `tool.run`（开始）、`session.state` busy、`tool.run`（结束），最后 `tool.call` 里的 `next(e)` 返回执行结果。钩子收不到任何信号，照跑到第 40 秒输出 allow，输出被忽略（debug 日志：finished 40148ms）。Claude Code 不等钩子，回合第 11 秒就结束了。钩子的父进程一直没变，标准输入一开始就读到结束。
   - **终端选 No**：回合被中断，Claude 看到 “The user doesn't want to proceed…”，界面显示 Interrupted。钩子在按键后约 0.5 秒收到 SIGTERM；它捕获后继续跑，但约 1.5 秒后进程就不在了（debug 日志：cancelled 7036ms），看起来是被强制结束。`tool.call` 的 `next(e)` 返回拒绝文本，没有 `tool.run`。
2. **普通授权框，钩子先答**：
   - 第 5 秒返回 deny 加说明：框关掉，命令不执行，Claude 看到 `Error: <说明原文>` 并照着停下；`tool.call` 收到 `{isError: true, text: <说明>}`。
   - 第 5 秒返回 allow：框关掉，命令执行，界面显示 `Allowed by PermissionRequest hook`；mod 收到的事件顺序和终端选 Yes 时一样。
3. **`session.state` 的 `waitingFor`**：普通授权框和计划审批框都是 `permission prompt`，要靠 `tool.call` 里的工具名区分；选择题是 `input needed`；`/resume` 的会话列表是 `dialog open`。
4. **计划审批，终端先答**：`next(e)` 返回 `{ref, result: {plan, isAgent: false, filePath}, text: "User has approved your plan…"}`。终端两个批准选项（之后进 auto、之后进 default）返回的内容一模一样；批准后用 `$.state.get({plugin: 'engine', key: 'mode'})` 读当前模式就能区分，实测读到过 plan、auto、bypassPermissions。
5. **提修改意见**：mod 对 ExitPlanMode 返回 `{deny: "<意见>"}`。转录里是一条 `is_error` 的工具结果 `<tool_use_error>意见原文</tool_use_error>`；Claude 留在计划模式，照意见改了计划，约 3.6 秒后再次请求批准。
6. **切到 auto**：以计划模式启动的会话，第一次写文件弹出授权框时，钩子返回 allow 加 `setMode`（`mode: auto`，`destination: session`）。debug 日志出现 `Setting mode to 'auto'`，状态栏变成 `auto mode on`，之后跑 `ls`、写文件都没再弹框，钩子也没再被调用。
7. **飞书批准后的几轮**：从 bypass 用 Shift+Tab 进计划模式，mod 直接返回计划结果批准。之后三轮都要求追加一行再跑 `wc -l`，Claude 每轮都直接用 Edit 和 Bash 做完，没有提计划模式，没有拒绝，也没再请求批准。状态栏一直显示 `plan mode on`；转录里的计划模式提醒（`attachment` 类型 `plan_mode`）只在批准前出现过一次。
8. **选择题的边界**：mod 等 `next(e)` 时终端按 Esc，返回的和终端拒绝时一样（“The user doesn't want to proceed…”，`is_error`）。多选的原生答案是选中项用逗号加空格连起来，如 `"S, L"`。mod 直接作答时，一次两个问题、多选、“其他”里填的自由文本，Claude 都原样拿到。
9. **会话内 `/resume` 到另一个对话**：mod 依次收到 `session.load`（开始，`id` 是要去的会话）、`session.end`（`reason: "resume"`，`sessionId` 和 `resume.id` 都是离开的那个会话）、`session.load`（结束）、`session.state` idle。会话 ID 变了，`session.start` 不再跑，模块变量还在。
10. **审批钩子的输入**（更早一轮的钩子日志记下了全部字段名）：`cwd`、`effort`、`hook_event_name`、`permission_mode`、`prompt_id`、`scratchpad_dir`、`session_id`、`tool_input`、`tool_name`、`transcript_path`。没有 `tool_use_id`。

### 9.9 审批钩子：迟答、超时、bypass 会话、并行调用、子代理 [已测试]

证据在会话临时目录 `m0/c/runs/t4-*`。钩子是设置里的 PermissionRequest 命令钩子，测试设置只经 `--settings` 传入，用户的 `settings.json` 前后校验和一致。

1. **原来的超时**：第三轮用的设置里钩子写的是 `"timeout": 120`。
2. **迟答**（超时设 700）：普通授权框弹出后，钩子在 150 秒、600 秒返回 allow，两次都是框关掉、命令执行，界面显示 `Allowed by PermissionRequest hook`，debug 日志 `finished with status 0 (150179ms)`、`returned permissionDecision: allow`。等待期间框一直在（140 秒、300 秒的截屏都还在）。
3. **超过超时**（超时设 30）：钩子在 29.99 秒收到 SIGTERM，约 1.5 秒后进程已不在；debug 日志 `timed out after 30000ms (31503ms)`，然后 `cancelled`。终端的框一直留着，之后在终端选 Yes，命令照常执行。
4. **超时设 86400**：会话正常加载，钩子第 3 秒答复也正常生效。生效的超时值只在超时触发时才打印，所以看不出会不会被压到某个上限。
5. **bypass 会话里的授权提示**：本机托管策略（`managed-settings.json`）的 `permissions` 是空的，没有 ask 规则。用 `--dangerously-skip-permissions` 启动，`--settings` 里放一条 ask 规则 `Bash(python3 -c:*)` 和同一个钩子：bypass 下这条规则照样弹框，钩子照样被调用，收到的 `permission_mode` 是 `bypassPermissions`；钩子返回 allow 则框关掉、命令执行，返回 deny 则框关掉、命令不执行，Claude 看到拒绝理由原文，没有重试。
6. **一条回复里两个要授权的调用**：两个 Bash 调用在同一条助手消息里，引擎却是一个接一个处理：第一个调用弹框、钩子放行、执行完，第二个调用才进入 `tool.call`，再弹框、再起第二个钩子进程。两个钩子进程前后相差 8.4 秒，不重叠。mod 看到的顺序：`tool.call`（第一个）→ `session.state` waiting → `tool.run`（第一个）→ busy → `tool.call`（第二个）→ waiting → `tool.run`（第二个）。
7. **钩子输入的全部字段**：`cwd`、`effort`、`hook_event_name`、`permission_mode`、`permission_suggestions`、`prompt_id`、`scratchpad_dir`、`session_id`、`tool_input`、`tool_name`、`transcript_path`；子代理发起的还有 `agent_id` 和 `agent_type`。没有 `tool_use_id`，也没有能对上它的字段。
8. **子代理里的授权**：钩子被调用，输入里有 `agent_id`（形如 `aca17269c537544ba`）和 `agent_type: "general-purpose"`；mod 的 `tool.call` 带同一个 `agentId`。这次子代理在后台跑，钩子等 20 到 30 秒期间，主界面没有授权框，切到子代理视图也只显示 `Running 1 shell command`，没有框；`session.state` 一直是 busy，没有进入 waiting。钩子 allow 后命令执行。钩子一直不答复时框会不会在别处出现，没测。

### 9.10 caffeinate 与主动睡眠 [已测试]

- 两次用 `pmset sleepnow` 让电脑主动睡眠都没睡成：系统电源日志记的是 `Entering DarkWake state due to 'Software Sleep'`，屏幕黑了，但进程照常运行（测试脚本在“睡眠”期间继续跑完）。第一次用户 1 秒后按电源键叫醒；第二次等了约 1 分钟。
- 原因：`pmset -g` 显示 `sleep 1 (sleep prevented by caffeinate, …)`。用户 12 月 2 日在一个交互式 zsh 里开的 `caffeinate -dims` 一直在运行，持有 `PreventSystemSleep`，插着电源时挡住了系统睡眠。
- 同时看到：Claude Code 在干活时会自己起 `caffeinate -i -t 300`（父进程是 `claude --resume`），只挡闲置睡眠（`PreventUserIdleSystemSleep`），5 分钟后自动结束。
- 第三次，用户先停掉自己的 `caffeinate -dims`，`pmset sleepnow` 后又合上盖子：真睡着了。电源日志：00:47:59 `Entering Sleep state due to 'Software Sleep'`；00:51:30 维护性暗唤醒（`DarkWake from Deep Idle`）15 秒，00:51:45 再睡；00:52:20 开盖醒来（`Wake from Deep Idle … lid`）。合盖能不能压过 `caffeinate -dims`，因为这次已经停掉了它，仍然没测。
- 睡前起了两个后台会话（`claude --bg`，haiku），睡下去时都在干活（`claude agents` 显示 working）。证据：会话临时目录 `m0/sleep/run-try3.log` 和两个会话的转录（会话已清理）。
  - **正在跑的命令**：一个约 80 秒 CPU 时间的计算脚本（Bash 工具，前台）。睡眠期间被挂起，醒来后接着跑。Bash 工具这次的超时是 300 秒，而且把睡眠时间也算进去：从调用开始正好 300 秒，即醒来 3 秒后，工具结果写着 `Command did not complete within its 300s timeout and was moved to the background`，回合随即结束。命令在后台跑完（脚本自己量的墙钟时间 329.3 秒），Claude 收到任务通知后，在新的一回合里读出结果并报告。
  - **正在等模型回复的回合**：请求在睡前发出，睡前没收到任何输出。回复在 00:51:38，也就是那 15 秒暗唤醒期间到达；Claude 在暗唤醒里还跑完了一条命令（00:51:40 调用，00:51:41 出结果），然后电脑又睡了。开盖后它接着往下做，开始长段输出，约 3 分钟后转录里出现 `API Error: Connection lost mid-response. The response above may be incomplete.`，回合中断，会话停下等输入（`claude agents` 的 state 变成 blocked）。这次连接是醒来以后才建立的，不能断定和睡眠有关，原因没查到。
- 结论：睡眠不会让正在跑的回合丢失；但工具的墙钟超时会在醒来时立刻触发，把一个回合拆成两段；暗唤醒那十几秒里 Claude Code 照常干活、能联网。