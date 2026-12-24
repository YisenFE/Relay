# 桌面和手机客户端：别家做到哪，自己要不要做

- 日期：2026-12-24
- 对应：`docs/plan.md` 的「2026-12-24 下午更新」和第 2、5、6 节。手机联网、推送、国内网络的细节仍以 `remote-agent-clients-and-connectivity.md`（2026-12-21，下称「上一份」）为准，这里写桌面，以及手机这边的新变化。
- 方法：只读。读官方文档、开源代码、苹果应用商店的公开查询接口。在这台 Mac 上只做了查看（版本号、会话状态、进程号）。没有安装或运行任何一个产品，也没有让程序切换过窗口。所以产品能力都是「文档或代码这样写」，不是「试过」。

## 调研对象与版本

| 对象 | 版本或日期 | 读法 |
|---|---|---|
| Claude 桌面 App、Remote Control（官方远程控制）、Claude Projects、`claude agents` | 官方文档，2026-12-24 抓取；本机 Claude Code 2.1.358 | 文档，本机查看 |
| ChatGPT 桌面 App（Codex App 已并入）、Codex 命令行 | 官方文档，2026-12-24 抓取；本机 ChatGPT.app 26.1218.51550、codex-cli 0.180.0 | 文档，本机查看 |
| Google Antigravity；Cursor（现名 Grok Build） | 官方文档，2026-12-24 抓取 | 文档 |
| Orca | 提交 `749aaa5cd29f54da057c4de0ffb94c898d5a724b`（2026-12-24） | 源码、文档 |
| Rex（Ghostty 团队的新终端） | iOS 1.0.4（2026-12-22）；官方文档 | 文档，不开源 |
| Ghostty | 1.4.0（2026-10-27 发布，本机同版） | 文档、脚本定义文件 |
| 小助手：Openbar、Vibe Island、coucou、Agent HUD、TokenEater；Raycast 扩展 Agent Inbox、CSX Tabs | 2026-12-24 取各仓库主分支 | README、文档；coucou 和 Agent Inbox 读了源码 |
| cmux、Paradev（原 Superset）、Paseo、Herdr、Conductor | 2026-12-24 | README 或商店简介 |
| 苹果、Tauri、Electron、Raycast 开发文档 | 2026-12-24 抓取 | 文档 |

## 来源标签

- [一手文档 …]：官方文档、官方仓库的文档、苹果公开查询接口。[读代码 路径, 符号]。[二手 …]。[推断]：我的推理。[本机]：在这台 Mac 上看到的。
- 网址前缀：`CC/` = https://code.claude.com/docs/en/ ，`CX/` = https://learn.chatgpt.com/docs/ ，`RX/` = https://www.superlogical.com/rex/ ，`RC/` = https://developers.raycast.com/ ，`AG/` = https://antigravity.google/docs/ ，`GB/` = https://docs.grok.com/build/agents-window/ ，`GH/` = https://github.com/ 。
- 「商店查询」指 `https://itunes.apple.com/lookup?id=<ID>&country=<cn|us>`，2026-12-24 查。

---

## 0. 结论先行

**一句话：不要自己做桌面 App。「谁在等我、一键跳到那个终端标签页」已经有几个现成工具写明能做，Claude、Codex、Ghostty 都支持。现成工具没有的，是「一件事的样品和要拍板的事」这一层。这一层要先有能派活、能验收的助手，再谈放在飞书还是桌面。先装一个现成的用一周。**

### (a) 已经够好，再做是浪费

1. **等待列表加跳转。** Openbar、Vibe Island、Raycast 扩展 Agent Inbox 都写明：列出 Claude Code 和 Codex 的会话，并跳到准确的 Ghostty 标签页（第 3 节）。Claude 能按进程号对准；Codex 要靠猜，比如 Openbar 是按目录猜（第 4 节）。都没有在这台 Mac 上试过。
2. **只看 Claude 的总览，官方已经有两个。**
   - 命令 `claude agents --json` 会列出普通终端里开着的会话，官方说它就是给状态栏这类外部程序读的（第 4 节）。
   - 设置 `remoteControlAtStartup` 打开后，每个交互会话都自动连上 claude.ai/code，网页和手机上就是一张终端会话的总表，还能回话 [一手文档 CC/remote-control.md「Enable Remote Control for all sessions」]。代价：只有 Claude，而且要用 claude.ai 订阅登录；连着的时候会话记录存在 Anthropic 服务器上；它是网页，不会帮你切到 Ghostty 窗口；没找到这张表怎么标状态的说明。它在你这里能用：`docs/plan.md` 第 2 节讲个人项目时记过，30 天 164 段会话里接过 41 段。
   - Claude 桌面 App 反而不是终端会话的总览（第 1 节）。
3. **只看 Codex 的总览，ChatGPT 桌面 App 已经有**：未读、在跑、等你三种一起看，还有浮在别的窗口上的小图标。终端里开的 Codex 对话能带进去（第 1 节）。
4. **带终端、worktree（同一仓库的独立工作目录）、改动对比的完整客户端**：Claude 桌面、ChatGPT 桌面、Orca、Paseo、Paradev、cmux、Rex（第 2 节）。
5. **手机上看、答、推进已有会话**：你的飞书工具已经在做，官方 App 和几个第三方也能做（第 6 节）。

### (b) 对你还空着的

1. **按「一件事」验收。** 就是把几个会话的样品放在一起看，收下或打回，答一次管一类。第 3 节的小助手都按会话或项目目录排，不按事情排。官方只有 Claude Projects（官方的「一个主对话带多条线」）按事情排，但它默认在云端跑，要用 github.com，而且只有 Claude；文档自己说活儿都要用你电脑时，改用本地会话或 agent view [一手文档 CC/claude-projects.md]。Orca 有助手和待拍板事项，但只管它自己开的会话（第 2 节，`docs/plan.md`「别家已经做到哪」）。
2. **飞书当「离开电脑时」的那一头。** Openbar 已经做了同样的形状：桌面浮窗加 Telegram 或 Discord，一个会话一个话题，一边答了另一边会标出来 [一手文档 GH/wrr-studio/Openbar 的 `docs/away-notifications.md`]。飞书没找到（看了 Openbar、Vibe Island、coucou、Agent HUD、Agent Inbox 的说明）。这个缺口不大：会话状态在会话自己身上，你在飞书回了话，会话变忙，桌面列表也跟着变 [推断]。
3. **两个 Claude 配置目录加 Codex 放进一张表。** 可能已经不空。Openbar 的隐私说明写它读 “every Claude Code config folder” 里的记录 [一手文档 GH/wrr-studio/Openbar 的 `docs/PRIVACY.md`]，实时列表是不是也这样没核实。Agent Inbox 只读一个 `CLAUDE_CONFIG_DIR` [读代码 GH/0xFANGO/agent-inbox `assets/agent-inbox.mjs`, `CLAUDE_DIR`]。其他几家没核实。
4. **「刚做完、还没看」要当成在等你。** 官方 JSON 里，普通终端会话刚做完和闲了半天都是 `idle` [一手文档 CC/agent-view.md；本机]。Openbar 能补：可以提醒 “a finished turn nobody looked at”，默认关着 [一手文档 Openbar 的 `CHANGELOG.md`]。Agent Inbox 补不了：它的计数和通知只算提问、授权和出错，正常做完只标一个「Turn ended」[读代码 agent-inbox `src/core/status.ts`, `waitingCount`]。
5. 对你**没用**的卖点：几乎每个小助手都主打「允许／拒绝」授权。你几乎都关了授权提示，要的是「做完了没看」和「问我问题」[推断]。

### (c) 三种大小

| | 小：Raycast 扩展 | 中：菜单栏小面板 | 大：完整桌面 App 加 iPhone App |
|---|---|---|---|
| 是什么 | 拿开源的 Agent Inbox（MIT 许可）改成只在本机用的扩展 | Swift 写的菜单栏图标加浮动面板，数据来自飞书工具背后那个本机引擎 | 自带终端、改动对比、worktree、项目列表，再加自己的手机 App 和推送 |
| 比现成工具多什么 | 「做完没看」算进等你；两个配置目录一张表；助手的「要你拍板」也进来 | 再加：样品图放大看，收下或打回，一直看得见 | 再加：手机上不靠飞书，也不靠官方 App |
| 重复了什么 | 列表、状态、跳标签页：Openbar、Agent Inbox、CSX Tabs | 列表、跳转、回复、快捷键：Openbar、Vibe Island、coucou、Agent HUD | 几乎全部：Claude 桌面、ChatGPT 桌面、Orca、Paseo、Rex |
| 要什么 | 会写 React 就行；登录 Raycast；不用签名，不用苹果付费账号 | Xcode（本机有 27.3）；只在本机用，不用付费账号 | 苹果付费账号；手机到 Mac 的一条线；长期跟着 Claude Code、Codex、macOS、iOS 一起改 |
| 什么时候值得 | 用了一周现成的，缺的正好是这几项，或者公司不让装现成的 | 助手已经能稳定交出样品和待拍板事项，而且飞书卡片放不下 | 只有 `docs/plan.md` 第 5 节的条件成立时。现在不建议 |

这张表是判断 [推断]，依据在第 2 到第 6 节。工期没有依据，不估。能拿来感受规模的只有一个数：coucou 的 Mac 和 iPhone 源码共 294 个 Swift 文件、约 10.6 万行（含音乐、邮件等无关功能）[本机，对下载的源码数行]。

**建议的次序**：先确认公司允许装第三方程序，再用一周 Openbar。「做完了没人看就再提醒」，看过的说明里只在它这里见到。只开会话列表和提醒，不接 Telegram、Discord（那会把会话内容发出去）；它写明不接的话 “Prompts, replies and files stay on your machine”。它没过苹果公证，公司电脑不许装的话，换 Vibe Island 的商店版，或直接做「小」这一档。以后助手要你拍板的事，可以用它的 `openbar ask` 送进同一张表，不用写界面。要看样品图时，先做一张本机网页，不要先做 App。

**什么情况下该自己写**：公司不许第三方小助手读会话记录、改 hook 设置，或者现成的接不好两个配置目录。那就自己写「小」这一档，不用跳到「中」和「大」。

### (d) 最能改变结论的一个事实

**超过 4 个窗口以后，时间是丢在「没发现、没切到该看的窗口」，还是丢在「看懂结果、作判断」？**

- 丢在前者：装一个现成的小助手就够，自己什么都不用写。
- 丢在后者：再好的列表也没用，该做的是助手和样品验收，桌面 App 多大都不对症。
- 现有数据分不开这两种：`docs/plan.md` 记的是公司会话每周停着等 48.3 次、其中 24.5 次超过 30 分钟，没记原因。你的原话（智能体能自己做完并检查，人成了瓶颈）更像后者 [推断]。
- 一周现成工具就能分出来：一直知道谁在等，却还是忙不过来，就是后者。飞书试用到 2027-01-07，这期间装会把等待数据混在一起，要么等试用完，要么记下装的日期。
- 第二个事实：飞书卡片放不放得下上百个样品。放不下，才轮到桌面面板或本机网页。

---

## 1. 官方桌面 App

| 产品 | 怎么帮一个人看住很多会话 | 终端里开的会话 | 能不能同时管 Claude 和 Codex |
|---|---|---|---|
| **Claude 桌面 App**（Code 标签页） | 侧栏列会话，可并排、可单开窗口；看改动、逐行评论、看检查结果、内置浏览器预览。通知只写了一种：“sends an OS notification when a Code session finishes a task and you aren't currently viewing that session”。没找到「需要你回答」的通知。手机接续是一个四档开关：关、只接着做、只开新的、两样都行 [一手文档 CC/desktop.md] | 要先离开终端：`/desktop` 会存下会话、在 App 里打开、然后退出命令行；在 App 里 `/resume` 则要先关掉终端里的那个。App 里的 Claude 只看得到 App 自己跑的会话，看不到 “sessions you started from the terminal CLI” [同上] | 只有 Claude。文档里没找到 Codex |
| **ChatGPT 桌面 App** | 见下 | 能接手，见下 | 只有 Codex。能从 Claude Code 导入设置和近期工作，是复制过来，不是运行 Claude [一手文档 CX/whats-new.md] |
| **Google Antigravity** | 侧栏 “Groups conversations by status”；命令行版的列表按「钉住、等你、在跑、未读、最近、更早」分组 [一手文档 AG/features.md，AG/cli/agent-view.md]。专门的收件箱模式还没发布 [二手 https://www.testingcatalog.com/google-prepares-new-inbox-mode-for-antigravity-sidebar/ ，2026-11-23] | 只写了它自己的 App 和命令行 | 能选 Claude 的模型。没找到能跑 Claude Code 或 Codex 本身的说法，只有迁移设置的说明 [一手文档 AG/models，AG/migration/claude-code/] |
| **Cursor，现名 Grok Build**（官网写 “Cursor is now Grok Build” [一手文档 https://cursor.com/changelog ]） | Agents Window：侧栏列出各仓库的智能体，本机、云端、SSH 都行 [一手文档 GB/agent/agents-window.md] | 只写了它自己的 | 列了 Claude 模型；没找到能跑 Claude Code 或 Codex |

**ChatGPT 桌面 App 和 Codex App 是同一个吗？** 是。官方写 “On July 9, the Codex app merged into the” ChatGPT 桌面 App [一手文档 CX/whats-new.md]。你这台上的 ChatGPT.app，内部标识就是 `com.openai.codex` [本机]。它现在有：

- 并行对话和项目；worktree [一手文档 CX/app.md，CX/environments/git-worktrees.md]。
- 「收件箱」叫 Activity：“see chats that are unread, running, or waiting for your response” [一手文档 CX/notifications.md]。
- Pets：“a pet can float above other app windows”，排序是等你输入的在最前；可以打字或说话 [一手文档 CX/pets.md]。它就是官方的浮动小助手，但只管 App 自己的对话。
- 定时任务（原来的 automations），有运行记录 [一手文档 CX/automations.md]。

**Codex App 能不能显示、接手普通 `codex` 命令行里开的对话？**

- **接手：能。** 在命令行里输入 `/app`，“The desktop app opens the same saved chat so you can continue there.” [一手文档 CX/developer-commands.md「Continue in the desktop app with `/app`」]
- **列出：应该能。** 官方写 “The Codex app and terminal UI use a SQLite index to list conversations” [一手文档 CX/environments/network-file-systems.md]；列对话的接口默认就包含命令行开的（来源 `cli`）[一手文档 CX/app-server.md]。两边读的是同一份本机记录 [推断]。
- **实时显示它正在跑还是在等：没找到。** 只找到「存下来的同一个对话」的说法。

**小结**：官方的总览都只管自己那一种智能体。上面四家里，没找到能同时管 Claude Code 和 Codex 的。

## 2. 独立的完整客户端

| 工具 | 怎么看住多个会话 | 外面终端开的会话 | 手机（商店查询） |
|---|---|---|---|
| **Orca**（MIT，Electron） | 动态列表：“completions, blocking questions, unread state, and worktree creation”；顶栏铃铛、程序坞角标；试验中的 Activity 收件箱 [一手文档 Orca 仓库 `docs/site/content/docs/activity.mdx`] | 看不见。它的钩子脚本要求环境里有 `ORCA_PANE_KEY`，只有从 Orca 开的终端才有 [读代码 `src/main/agent-hooks/installation/commands/posix-hook-command.ts`, `POSIX_ORCA_PANE_GUARD`] | 有，中国区有。测试版；能看、答、派活、语音输入、推送 |
| **Rex**（免费，不开源） | Activity Mode：“groups them into working, waiting on you and done, with rich notifications” [一手文档 https://www.superlogical.com/updates/rex-available-to-everyone ，2026-12-03] | 会话要在 Rex 里跑，看不到 Ghostty 窗口 [推断] | 有，中国区有，iOS 26 起，内置 Tailscale（组网）[一手文档 RX/docs/reference/ios-settings.md]。**还不会推送到手机**，只说 “In the future” 会做 |
| **cmux**（GPL，原生 Swift，用 Ghostty 的引擎） | 等你的窗格亮蓝圈；“See all pending notifications in one place, jump to the most recent unread”；直接读 Ghostty 的配置 [一手文档 GH/manaflow-ai/cmux 的 README] | 只管它自己的终端 [推断] | 美区有；中国区没查到 |
| **Paradev**（原 Superset，MIT） | 一件任务一个 worktree，带状态；Claude Code、Codex 都行 [一手文档 GH/ParadevAI/Paradev 的 README] | 同上 [推断] | 有，中国区有 |
| **Paseo** | 桌面、手机、网页、命令行同一套；自己的后台进程管智能体 [一手文档 GH/getpaseo/paseo 的 README] | 要从它这里启动（见上一份 0.1 第 2 条） | 有，中国区有 |
| **Herdr** | 收件箱分「等你、做完、在跑、闲着」，蓝点标出做完没看的 [一手文档 商店简介 6828898364] | 只列跑在 Herdr 里的 [一手文档 同上] | 有，中国区有，iOS 26 起 |
| **Conductor** | 官网和文档拒绝自动读取（403）。商店简介：“run a team of coding agents in the cloud and control them from your Mac or iPhone” | 没核实 | 有，中国区有 |

**Rex 值得单独想一想。** 它和 Ghostty 同一个团队，同时有 Mac 和 iPhone，两种智能体都认，手机这头不要 Anthropic 或 OpenAI 的 App。你要是愿意把会话从 Ghostty 搬进去，「桌面总览加手机」就只剩推送和按事情验收两样没有。我没找到它能整份导入 Ghostty 设置的说明，只看到能导入主题。

## 3. 常驻小助手

| 工具（星数、许可、最近推送，2026-12-24 查） | 跳到准确的 Ghostty 标签页 | 离开电脑时 | 要留意 |
|---|---|---|---|
| **Openbar** GH/wrr-studio/Openbar（194，GPL-3.0，12-24） | 写明能，窗口、标签、分屏都行，按 tty（终端设备名）找；回复也能打进去 [一手文档 `docs/terminal-hosts.md`] | Telegram 或 Discord，一个会话一个话题，能开新会话、发语音 | 一轮做完会列出改了哪些文件、跑过哪些检查、还剩什么没做。没过苹果公证；每天发一次匿名统计，可关。`openbar ask` 让任何脚本在浮窗里问一句并等回答，只有文字和选项，不能放图 [一手文档 `CHANGELOG.md`、`docs/island-protocol.md`] |
| **Vibe Island**（闭源；公开仓库 166 星，12-04） | 写明能：“with exact tab and split-pane jump” [一手文档 GH/vibeislandapp/vibe-island 的 README] | 没找到 | “$19.99” 一次买断，试用 2 天 [一手文档 https://vibeisland.app/ ]；中国区 Mac 商店也有。会话内容交给闭源程序读 |
| **Agent Inbox**（Raycast 扩展，MIT，26 次安装，11-16 更新） | 写明能：“Exact Ghostty targeting uses the tty interface in 1.4” [一手文档 https://www.raycast.com/silencerichard/agent-inbox ] | 说明里写不跨设备 | 只列出、提醒、跳转，不代你回答；会话要先订阅，可设成自动；「正常做完」不提醒；会装 hook 和一个后台收集程序；状态只存本机 `~/.sessions/` |
| **CSX Tabs**（Raycast 扩展，3 次安装，12-21 更新） | 能，靠标题认，作者标 “Checked live” [一手文档 GH/mysqto/csx 的 README] | 没找到 | 忙或闲只对 Claude 有，Codex 只有最后活动时间 |
| **TokenEater** GH/AThevon/TokenEater（528，MIT，12-23） | 写明能跳到会话的终端，没写到标签页；签名并公证过 [一手文档 README] | 没找到 | 会话浮窗只管 Claude，主业是看额度 |
| **coucou** GH/Louis-CFM/coucou（7,744，MIT，12-22） | **看代码不能。** README 说打开准确的窗口，代码只把终端 App 叫到前面 [读代码 `NotchBuddy/Sources/App/TerminalTarget+AppKit.swift`, `TerminalTarget.activate`] | iPhone App（测试版），走你自己的 iCloud | Mac 和 iPhone 要同一个苹果账号 |
| **Agent HUD** GH/jazzenchen/agent-hud-open（1,861，Apache-2.0，12-24） | **不能。** “A jump back to a terminal pane needs iTerm2” [一手文档 README] | iPhone 和手表 App，中国区有。同一网络里免费看额度和会话；看对话、回话、批准、出门用要订阅 [一手文档 https://agenthud.app/llms.txt ] | 自报空闲时约占一个核的 7%、约 240 MB 内存 |

搜到但没细看的：notchi（1,056 星，12-24）、claude-status-bar（747 星，10-20，只管 Claude）；vibe-notch（2,533 星）从 2026-04-20 起没有推送。

**对你的取舍** [推断]：Openbar 最对得上你的等待（做完没看），代价是没公证、功能很杂、回复靠往终端里打字，可能碰到你没打完的草稿。Agent Inbox 最轻，不代答，但不提醒「做完了」，装的人也很少。两个都要改你的 hook 设置，和飞书工具同时开着会不会抢答，没核实。

**公司内容**：Openbar 的 Telegram 和 Discord、Agent HUD 的中转、第 6 节的第三方手机 App，都会让会话内容经过公司以外的服务。`docs/plan.md` 对公司项目「没定之前按不能」，这几样只能用在个人项目上。

## 4. 在 macOS 上怎么知道状态、怎么跳过去

### Claude Code

- **读状态**：“`claude agents --json` is the supported way to read session state from outside Claude Code, for example from a status bar” [一手文档 CC/agent-view.md]。
  - 每条有 `pid`（进程号）、`cwd`、`status`（忙、等、闲）和 `waitingFor`（在等什么）。
  - `state`（在干、卡住、做完、失败）只有后台会话才有。
  - 每个配置目录要各查一次。
- **刚做完**：用 `Stop` 这个 hook，“When Claude finishes responding” 触发。通知类的 `idle_prompt` 要等约 60 秒，而且你一打字就不发 [一手文档 CC/hooks.md]。
- **插件**（mod，跑在会话里的代码）也能定时干活、读写文件和联网，所以能把状态报给外面的程序 [一手文档 CC/plugins/mods/api.md]。你的飞书工具已经装了一个。
- **不用配置的新办法**：OSC 7501，程序用一串终端控制符报告自己在忙、在等还是做完。Claude Code 会发 [一手文档 CC/terminal-config.md]。但 Ghostty 1.4 “can parse it all, but the Ghostty GUI ignores it for now” [一手文档 https://ghostty.org/docs/install/release-notes/1-4-0 ]。以后 Ghostty 自己把状态显示出来的可能性不小，这也是不急着自己写列表的理由 [推断]。

### Codex 能不能照样列

**能列，但没有现成的一条命令。** `codex agents` 是给人看的界面，帮助里没有输出 JSON 的选项 [本机，0.180.0]。三条路，都没试：

1. **连后台服务**（app-server）。命令行里开的 Codex，默认都跑在同一个后台服务里，同一个用户的程序可以连它：能列出对话，能收到状态变化，包括「等授权」「等你输入」。Openbar 已经这样做了 [一手文档 GH/wrr-studio/Openbar 的 `docs/codex-sessions.md`；接口见 CX/app-server.md]。官方说这个服务 “may change without notice” [一手文档 CX/developer-commands.md]；用 `--no-daemon` 开的看不到。
2. **hook**：`SessionStart`、`Stop`、`PermissionRequest` 等都带会话号和目录。每条要你先在 Codex 里点信任 [一手文档 CX/hooks.md]。旧的 `notify` 只报「一轮结束」。
3. **读记录文件**：只有历史，“can't show "waiting for approval"” [同 Openbar 文档]。

**跳转比 Claude 弱**：没有文件记着一段 Codex 对话属于哪个终端。Openbar 按目录找，同一目录开两个 Codex 时可能跳错 [同上；后半句是推断]。

### 跳到 Ghostty 的那个标签页

- **从哪个版本开始**：“AppleScript support was introduced in Ghostty 1.3.0.” [一手文档 https://ghostty.org/docs/features/applescript ]
- **是不是预览**：1.3 的说明写 “We're treating this as a preview feature in 1.3”，并预告 1.4 会有不兼容的改动。1.4 的说明和文档页里没再找到「预览」字样，也没找到「已稳定」的说法 [一手文档 1.3.0、1.4.0 发布说明]。
- **怎么关**：配置里写 `macos-applescript = false`，默认是开的 [一手文档 https://ghostty.org/docs/config/reference ]。
- **怎么对上**：1.4 起每个终端有 `pid` 和 `tty`；拿会话的进程号对上，再用 `focus`，“Focus a terminal and bring its window to front.” [一手文档 1.4.0 发布说明，applescript 页]
- **本机核对**：14 个活着的 Claude 会话，JSON 里的进程号都正好是各自终端的前台进程，能对上。真正跳转没有执行，因为会弹授权框 [本机]。
- **要什么权限**：要「自动化」授权，第一次会弹框。不用「辅助功能」：Openbar 的对照表里 Ghostty 只列了自动化，Warp、Alacritty 才要辅助功能 [一手文档 applescript 页，GH/wrr-studio/Openbar 的 `docs/terminal-hosts.md`]。

## 5. 一个人做：用什么写、签名、公司电脑

| | Raycast 扩展 | 原生 Swift | Tauri 2（系统网页内核加 Rust） | Electron | 本机网页 |
|---|---|---|---|---|---|
| 菜单栏 | 能放图标、标题、菜单 | 系统自带 `MenuBarExtra`，能弹出带内容的小窗，macOS 13 起 | 有图标和菜单 | 有图标和菜单 | 没有 |
| 不抢焦点的浮动面板 | 没有，只有 Raycast 自己的窗口 | 能 | 要改底层：Agent HUD 说 “upstream Tao cannot create one”，自己养了一个分支 | Orca 的菜单栏部分另写了 Swift 小程序 [读代码 `native/menu-bar-macos/main.swift`] | 没有 |
| 全局快捷键 | 每个命令都能配 | 能 | 官方插件，macOS 行，iOS 不行 | `globalShortcut` | 没有 |
| 内嵌终端 | 没有 | SwiftTerm（Mac 和 iPhone 都行）或 libghostty | 网页终端 xterm.js | 同左 | 同左 |
| 和 iPhone 共用 | 没查 | 共用代码最多，灵动岛、手表都行 | 界面能共用；没找到官方的远程推送插件（看了插件列表和通知插件的说明） | 没有 iPhone 版 | 手机浏览器直接开 |

来源：[一手文档 https://developer.apple.com/documentation/swiftui/menubarextra ；GH/jazzenchen/agent-hud-open 的 `docs/tao-panel-patch.md`；GH/tauri-apps/plugins-workspace 的 `plugins/global-shortcut/README.md`；https://v2.tauri.app/learn/system-tray/ ；https://www.electronjs.org/docs/latest/api/tray 和 global-shortcut ；GH/migueldeicaza/SwiftTerm、GH/ghostty-org/ghostty、GH/xtermjs/xterm.js 的 README]。原生 Swift 的「能」和 Electron 没有 iPhone 版，依据是 Vibe Island、cmux、coucou 的做法和常识 [推断]。

**判断** [推断]：你写前端，Raycast 扩展和本机网页最顺手。真要做浮动面板，就用 Swift；这也和 `docs/plan.md` 第 6 节「App 用 Swift」一致。

### Raycast 的三个问题

- **不发布、不付费能不能用？能。** 停掉 `npm run dev` 以后，“The extension stays in Raycast”。要登录才能用「新建扩展」「导入扩展」 [一手文档 RC/basics/create-your-first-extension.md，RC/basics/getting-started.md]。价格页写 “we don't charge for the individual plan”，也写了可以做个人扩展；没找到本机开发要付费的说法 [一手文档 https://www.raycast.com/pricing ]。注意：它文档里的「private extension」是指发到组织商店，你用不着。
- **后台最短多久刷新一次？10 秒。** “The minimum value is 10 seconds (`10s`), which should be used cautiously”，而且时间不准 [一手文档 RC/information/lifecycle/background-refresh.md]。清单页还写着最短 1 分钟，是旧的：更新日志写 “The shortest interval available is now 10s instead of 1m”。
- **菜单栏能显示什么？** 图标、标题、提示，加一串菜单项；菜单项有标题、副标题、图标、快捷键、点击动作，可以分组和套子菜单。接口里没有输入框和图片区，所以回答要跳到 Raycast 窗口里做 [一手文档 RC/api-reference/menu-bar-commands.md；后半句是推断]。它也不是常驻程序（“they are not long-lived processes”），所以 Agent Inbox 另装了后台收集程序。

### 签名和苹果账号

- **自己电脑上用**：苹果的检查写的是 “downloads and opens an app” 的情况，本机编出来的多半能直接开 [推断]。但 TokenEater 说本机编的第一次打开会被拦，要去设置里点「仍要打开」。两边说法不一，没试。这台 Mac 现在没有可用的签名证书 [本机]。
- **免费账号装 iPhone**：描述文件 “will expire 7 days from issuance”，过期要重装；每台最多 3 个 App [一手文档 https://developer.apple.com/support/compare-memberships/ ]。
- **必须付费的**：推送、iCloud 的 CloudKit、时效通知，Mac 和 iPhone 都一样；iPhone 上还有 Siri。苹果的能力表里，免费账号这几格是空的 [一手文档 https://developer.apple.com/help/account/reference/supported-capabilities-ios/ ，同目录 supported-capabilities-macos]。公证也只给付费会员。每年 99 美元，见上一份。

### 公司管理的 Mac

- 这台已登记在公司的设备管理里 [本机]。公司能统一管「自动化」和「辅助功能」授权，几份规则冲突时取更严的 [一手文档 https://support.apple.com/guide/deployment/privacy-preferences-policy-control-payload-dep38df53c2a/web ]。「仍要打开」这类设置也可能被管理员关掉 [一手文档 https://support.apple.com/en-us/102445 ]。
- 公司现在有没有限制这些，没查。装任何小助手之前，第一次弹「允许控制 Ghostty」时能不能点「允许」，就是最便宜的检验。
- 公司下发的 Claude Code 托管设置文件里，没看到禁止你自己的 hook [本机，只查了这一个文件]。

## 6. 手机

| 要做的事 | 你的飞书工具 | Claude 手机 App（经 Remote Control） | ChatGPT 手机 App | 中国区能装的第三方 |
|---|---|---|---|---|
| 看谁在等 | 有 | 有列表；推送只有两个总开关，“there is no per-event configuration” | 有，跨电脑的任务列表 | Agent HUD、Orca、Herdr 有；Rex 能看，不推送 |
| 回答 | 有 | 有；能一直留着等你答 | 有，含批准 | 都有 |
| 收下成果 | 没有按事情收 | 能看改动对比，按会话 | 能看改动对比，按对话 | 按会话 |
| 派新活 | 本次没查 | 有：在设备列表选你的电脑，再选目录。要 Mac 上开着桌面 App 或 `claude remote-control` | 有 | Agent HUD、Orca 有 |
| 说话 | 本次没查 | App 有语音通话；对本机会话行不行没核实 | 手机说明页里没找到 | Agent HUD、Orca、Herdr 有语音输入 |

来源：[一手文档 CC/remote-control.md，CC/mobile.md，CX/mobile.md，商店简介]。

- **官方 App 在中国区都查不到**：Claude、ChatGPT、Antigravity、Grok Build，2026-12-24 商店查询，中国区无结果，美区有。你的苹果账号是中国区。
- **官方 App 对「本机普通终端里的会话」**：Claude 能（打开上面的自动连接设置）。Codex 的手机配对，官方说法冲突：远程连接那页写 “you can't set it up from the Codex CLI or IDE extension”，命令行文档和 0.171.0 更新日志却有 `codex remote-control pair` 和 `/rc` [一手文档 CX/remote-connections.md，CX/developer-commands.md]。
- **比上一份多出来的两条路**：iCloud 可以当 Mac 和 iPhone 之间的线，不用自己的服务器（coucou、Agent HUD 都这样做，要付费苹果账号）；Rex 把 Tailscale 装进了 App，绕开了「中国区商店没有组网 App」。
- **结论**：手机这头，飞书已经盖住最常用的看和答，再做一个手机 App 买到的主要是推送样式和脱离公司租户，和 `docs/plan.md` 第 5 节的重开条件一致。

## 7. 没找到、没试过、说法冲突的

- **没试**：任何小助手的实际跳转；AppleScript 切换窗口；Codex 的三条路；本机编出来的 App 第一次打开。
- **没找到**：Claude 桌面 App 侧栏会不会显示已连 Remote Control 的终端会话；claude.ai/code 列表怎么标状态；Codex App 会不会实时显示命令行对话的状态；支持飞书的桌面小助手。
- **没核实**：Openbar 的实时列表、Vibe Island、Agent HUD、coucou 认不认两个 Claude 配置目录；公司设备管理限不限制「自动化」授权；几个工具同时抢答一个问题会怎样。
- **没拿到**：cmux、Paradev、Paseo 的星数（GitHub 接口限流）；Conductor 的官方说明（403）。
- **会过时**：小助手几乎天天更新，Raycast 扩展的安装数很小，装之前再看一眼最近的提交。
