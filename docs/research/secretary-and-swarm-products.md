# 一个管多个：现有的「带头 Agent」产品替人挡掉了什么

- 日期：2026-12-24
- 问题：哪些已经上线的产品，在人和很多干活的 Agent 之间放了一个 Agent？它到底替人省掉哪部分注意力？还剩什么要人做？
- 方法：只读。四个开源项目读本地克隆的文档和源码；其余产品抓官方文档的 Markdown 原文，引号里是原文。没有安装或运行任何产品，没有访问任何人的飞书账号。所以本文只说明「文档或代码这样写」，实际表现一律待验证。
- 用词：「带头 Agent」指人只跟它说话、由它去派活的那个 Agent，各家叫管家、队长、协调者、镇长等。「会话」指一个干活的 Agent 的一段对话。PR 是代码合并请求。CLI 是命令行工具。

## 调研对象与版本

| 对象 | 版本或抓取日期 | 读法 |
|---|---|---|
| botmux（把本机命令行 Agent 接进飞书的开源工具） | 提交 `632cc22b`（东八区 2026-12-25）；npm latest 3.88.0（2026-12-24） | 源码与仓库内文档 |
| dreamux（在飞书里跑多 Agent 小组的开源工具，默认分支 `next`） | 提交 `f68a3b5c`（2026-12-24）；npm latest 0.31.0（2026-12-22） | 源码与仓库内文档 |
| Orca（并排跑很多编码 Agent 的桌面应用） | 提交 `749aaa5c`（2026-12-24） | 源码与仓库内文档 |
| Multica（人和 Agent 共用一张任务看板的平台） | 提交 `8d84fa9c`（东八区 2026-12-25） | 仓库内文档 |
| Claude Code（Anthropic）：项目、会话总览、会话互传消息、Agent 小组、动态工作流、Remote Control（从手机或网页接着用本机会话）、Channels（把聊天软件的消息送进会话）、Claude Tag（Slack 里的 Claude） | code.claude.com、claude.com，2026-12-24 抓取 | 文档 |
| dots 与 Codex（OpenAI）；Factory Workstreams；Devin Bots；GitHub Copilot；Google Antigravity | 各家官方文档站，2026-12-24 抓取 | 文档 |
| Cursor | 官网索引 cursor.com/llms.txt 现在指向 docs.grok.com，产品在文档里叫 Grok Build；下文仍写 Cursor。2026-12-24 抓取 | 文档 |
| OpenClaw（开源的常驻个人 Agent）；Gas Town（开源的多 Agent 编排工具） | docs.openclaw.ai；`gastownhall/gastown` 主分支的 README 和上报设计文档。2026-12-24 抓取 | 文档 |

## 来源标签

- **[一手文档]**：官方文档或仓库内文档。**[读代码：路径 + 符号名]**：路径相对该仓库根目录。**[用户报告]**：官方问题区里用户写的，只说明有人遇到。**[二手]**：转述。**[推断]**：我的推理。
- 「没找到」只说明在读过的页面里没看到，不等于不存在。四个本地项目按关键词查了全部文档；其余产品每家读了 2 到 18 页。

---

## 0. 结论先行

1. **这已经是主流做法，不是空白。** 所查 13 家都有某种带头 Agent。Anthropic、OpenAI、GitHub、Cursor、Devin、Factory 的做法很像：人主要跟一个 Agent 说话，它拆活、开会话、跟进度。除 Cursor 没找到外，都有一处列出「等你」的事（第 2 节）。
2. **它替人挡掉的是「盯」和「传话」**，按第 2 节归纳共四样：
   - 拆活、开会话、交代背景。
   - 跟进度，催卡住的，重派失败的。
   - 在 Agent 之间传话、对齐。
   - 过滤：正常的不说，只报做完、卡住和要人定的。
3. **它没挡掉的是「定」和「验」**：
   - 真正的决定还是每件都要人答。没有一家写明能把一次回答自动用到后面的同类问题上。
   - 权限请求，Claude Code 的带头 Agent 不能代批：“If you tell Claude in the project conversation to proceed, the thread keeps waiting.” [一手文档](https://code.claude.com/docs/en/claude-projects) 例外有两个：Orca 有开关让协调者代批，Codex 桌面端默认由另一个 AI 审批。平时就关掉权限提示的人，这一项省不了多少 [推断]。
   - 多数产品里，审查和合并还是人做。规则要人写。带头 Agent 的汇报也要人核对（第 4 节）。
4. **七条说法的核对结果**（第 1 节）：成立的是第 1 条（聊天软件里直接进一个会话）和第 7 条（Agent 自己关活，但宽严差很多）。第 2 条在这 13 家里只有厂商自己的命令行工具做得到（表外的 Openbar 也能，见第 5 条）。第 4、6 条只有弱形式。第 3、5 条没找到。
5. **普通终端里已经开着的 Claude Code 会话，官方给了两条路，都不用重开。** 一是在那个会话里输入 `/remote-control`，手机和网页就能接着聊 [一手文档](https://code.claude.com/docs/en/remote-control)。二是「会话互传消息」：本机一个会话能列出并联系其他会话，含别的终端窗口里的，默认就开着；但只能发消息、等回话，读不到对方的记录 [一手文档](https://code.claude.com/docs/en/cross-session-messaging)。本文查的第三方产品里没找到能接普通终端的，但本文之外有：**Openbar**（菜单栏小工具，见 `desktop-and-mobile-clients.md` 第 3 节）接得上直接在 Ghostty 里开的会话，Telegram 或 Discord 里一个会话一个话题，手机上回的话会落进那个终端 [一手文档](https://github.com/wrr-studio/Openbar/blob/main/docs/away-notifications.md)。
6. **Claude Code 的「项目」是最对口的官方产品，但有四道限制**：你在终端里开的会话不归它管，只能手动交进去让它接着做；不能替你批权限；并发上限只是嘱咐，不强制；云端会话的代码必须在 github.com。它接替了已下线的 Dispatch（从手机给电脑派活的功能）（2.5）。
7. **带头 Agent 自己会变成新的瓶颈。** 证据有三类：记录越滚越长、越来越贵；转述会失真；换个模型就变样（第 4 节）。
8. **很多「要人批准」只是嘱咐，不是程序拦着。** Factory 自己写明，合并前等人批准属于 “Instructions”，真要拦就用代码仓库的分支保护 [一手文档](https://docs.factory.com/workstreams/settings)。程序真拦的例子：botmux 拒绝会话里的 Agent 代人拍板（2.1）。

由此推断：再做一个「总览加带头 Agent」只是追平。第 3 节末尾那五件没找到有人做的事，都落在「定」和「验」上 [推断]。

## 1. 七条说法逐条核对

七条依次是：1 在聊天软件里直接进某一个干活的会话；2 普通终端窗口（没用 tmux 之类）里开的会话，能实时看到或接上；3 先做小样，人点头，再照小样铺开；4 一次回答用到后面的同类问题；5 待定的事一次递一件，按重要性排；6 限制或报告人的负担；7 Agent 不经人验收就能关活。括号里的字母指第 2 节该产品的出处行。

| 产品 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|
| botmux | 有，飞书 (f) | 否 (a) | 没找到 | 只有手写规则 (d) | 否，一事一卡 (b) | 只报数 (g) | 部分 (e) |
| dreamux | 有，飞书，到组长为止 (f) | 没找到 | 没找到 | 只有记忆文件 (d) | 否，一次 1–4 题 (b) | 没找到 | 有 (e) |
| Orca | 没找到，只能跟 Bot 聊 (f) | 否，事后读记录再重开 (a) | 没找到 | 只有记忆文件 (d) | 否，新的在前 (b) | 只报数 (b) | 有 (e) |
| Multica | 部分，只能跟绑定的 Agent 聊 (f) | 没找到 | 没找到 | 只有手写规则 (d) | 否，新的在前 (b) | 只报数 (b) | 默认否 (e) |
| **Claude Code** | 有，Slack、Telegram 等 (f) | **有** (a) | 没找到，文档建议手工这样做 | 只有说明和记忆 (d) | 否，分栏列表 (b) | 只报数（会话总览，2.5 末行） | 部分 (e) |
| OpenAI dots、Codex | 部分，Slack (f) | 没找到 | 没找到 | 只有规则和笔记 (d) | 否，列表 (b) | 没找到 | 部分 (e) |
| Factory | 有，Slack (f) | 没找到 | 没找到，先批方案 | 只有说明和共享文件 (d) | 否，分组列表 (b) | 没找到 | 有 (e) |
| Devin | 有，Slack (f) | 没找到 | 没找到，先批分组 | 只有说明和记忆 (d) | 否，列表 (b) | 没找到 | 部分 (e) |
| Cursor | 有，Slack (f) | 没找到 | 没找到 | 只有规则文件 (d) | 没找到 | 没找到 | 没找到；可设自动批准低风险 PR (e) |
| GitHub Copilot | 有，Slack (f) | 有，仅 Copilot CLI (a) | 没找到 | 只有自动记忆 (d) | 否，分栏列表 (b) | 没找到 | 部分 (e) |
| Antigravity | 没找到 | 有，仅自家 CLI (a) | 没找到 | 只有规则 (d) | 否，按紧急排的列表 (b) | 只报数 (b) | 部分 (e) |
| OpenClaw | 有，含飞书 (f) | 没找到 | 没找到 | 只有常驻授权 (d) | 否，一次 1–3 题 (b) | 没找到 | 有 (e) |
| Gas Town | 没找到 | 没找到，靠 tmux | 没找到 | 没找到 | 否，分三级上报 (b) | 没找到 | 有 (e) |

逐条说明：

1. **成立，8 家有。** 飞书里能做到的是 botmux、dreamux、OpenClaw。Slack 里，Devin、GitHub、Factory 给一个会话开一个专用频道，Cursor 和 Claude Tag 用一个话题对一个会话。
2. **这 13 家里，只有厂商自己的命令行做得到，3 家。** 表外的 Openbar 也能，见第 0 节第 5 条。 Claude Code 的 `/remote-control` “carries over your current conversation history” [一手文档](https://code.claude.com/docs/en/remote-control)。注意 Claude 桌面端不行：它看不见 “sessions you started from the terminal CLI” [一手文档](https://code.claude.com/docs/en/desktop)。
3. **没有一家做成功能。** 最接近的是 Claude Code「项目」页教人的手工做法：先发 “one small piece of the real work”，看它怎么汇报，满意了再放开并发 [一手文档](https://code.claude.com/docs/en/claude-projects)。Orca 的 Bot 初次聊天会先做 “one small piece”，但没有「点头后铺开」[一手文档：`docs/site/content/docs/bots/index.mdx`]。Devin 是人批准分组后一次全开 [一手文档](https://docs.devin.ai/use-cases/gallery/parallelize-migration)。
4. **只有弱形式。** 多数产品能把人写的规则或自动记的笔记带到以后。最接近的是 OpenAI 的 dots：“A specific instruction can cover future actions within that scope” [一手文档](https://learn.chatgpt.com/docs/dots/controls)，管的是动作，不是问题。没有一家写明「新问题和你答过的那个同类，所以照旧答案办」。一位 Claude Code「项目」用户写道：“Decisions I already made get asked again or proposed again.” [用户报告](https://github.com/anthropics/claude-code/issues/116651)
5. **没找到。** 有的只排序：Antigravity 按 “what needs your attention first” 排 [一手文档](https://antigravity.google/docs/cli/agent-view)，Devin 可选 “Needs you first” [一手文档](https://docs.devin.ai/work-with-devin/bots/all-bots)，Gas Town 分三级。有的只逐条走：Multica 有「下一条」。两样合在一起的没找到。
6. **没有上限，只有计数。** 例如 Claude Code 会话总览显示 “2 awaiting input”，点开还写等了你多久 [一手文档](https://code.claude.com/docs/en/agent-view)。所有上限管的都是 Agent 数量或费用，不管人手上压了几件。
7. **多数成立，宽严差很多。** 最松的是 Gas Town：检查通过就自动合进主分支。最紧的是 Multica：默认停在待审。botmux 居中：进行中的能关，待验收和待拍板的不能。

## 2. 逐个产品

每个产品按同样七问写：a 看得见什么；b 什么送到人面前；c 谁能替人回答；d 记不记得人的决定；e 谁能说「做完了」；f 在哪里用；g 上限和实验标记。

### 2.1 botmux 的「管家」（决策看板，默认关闭）
- a) 默认读本机所有机器人的会话，含人自己开的；加 `--all-machines` 才读其他机器 [读代码：`src/cli/steward-command.ts` 的 `STEWARD_CLI_USAGE`]。只认有飞书会话的 [读代码：`src/core/steward/session-read.ts` 的 `projectStewardSession`]。普通终端接不进来：能接的是 “tmux、Zellij、Herdr、Orca（实验性）” [一手文档：`docs-site/docs/zh/adopt.mdx`]。
- b) 每个待拍板事项带 2–3 个选项、后果和推荐，飞书里一事一卡。网页看板能先存草稿再一次提交，“合成**一条消息**送给管家”。巡查没有新情况就不发消息 [一手文档：`docs-site/docs/zh/decision-board.md`]。
- c) 只有主人能点。会话里的 Agent 运行 `decide` 会被程序拒绝：“不能由会话里的 Agent 代拍板” [一手文档：`docs-site/docs/zh/decision-board.md`]。
- d) 人可以手写「推进标准」。没写就 “只汇报和催办，不替你合并、关闭、发版、部署或删除” [一手文档：`docs-site/docs/zh/decision-board.md`]，靠提示词实现 [读代码：`src/core/decision-board/model.ts` 的 `GUIDE_PRESET_ZH`]。
- e) 进行中的事项管家可以自己关，待验收和待拍板的不行：“owner 的沉默不是验收或拍板” [读代码：`src/core/decision-board/model.ts` 的 `ENTRY_RULES_ZH`]。证据是一页说明（背景、改了什么、改前改后、测试结果），可附录屏。抽查：没找到。
- f) 飞书里一个话题就是一个会话，能直接进去聊；另有网页和桌面应用 [一手文档：`docs-site/docs/zh/session-model.md`、`docs-site/docs/zh/desktop.md`]。
- g) 同时活着的会话默认 30 个 [一手文档：`docs-site/docs/zh/faq.md`]；仪表盘显示要人处理的会话数 [一手文档：`docs-site/docs/zh/dashboard.md`]。工作流标 “实验性” [一手文档：`docs-site/docs/zh/workflow.md`]。

### 2.2 dreamux 的 Dispatcher（总机器人，把活派给各小组的组长）
- a) 看得见名下所有小组，含人在协作群里开话题产生的 [一手文档：`.agents/product/README.md`]。终端里开的会话：没找到。
- b) 提问卡一次 1–4 题，带选项和「其他」，24 小时内可答，重启会丢掉没答的 [一手文档：`.agents/product/README.md`]。组长不报日常进展：“Do not use it for routine progress updates” [读代码：`packages/dreamux/src/service/team/leader-mcp.ts` 的 `report`]。
- c) 只能用已核实的事实或已知的长期偏好回答，“never approve actions on the user's behalf”，靠提示词 [读代码：`packages/dreamux/skills/dispatcher/dispatcher-workflow/SKILL.md`]。
- d) 有 `memory.md`、`user.md` 两个记忆文件，启动时放进它的提示词 [一手文档：`docs/configuration.md`]。
- e) 组长觉得做完就自己解散小组；有未提交改动时会拦。维护者明确不要中央验收：“supervisor 去核验 team 的产出，那所有任务的并发上限就是 supervisor 自己的注意力” [一手文档：`.agents/tasks/architecture/dispatcher-secretary-and-bootstrap/requirement.md`]。
- f) 只有飞书。人在话题里直接和组长聊，不必经过总机器人 [一手文档：`.agents/product/README.md`]；和组员直接聊：没找到。
- g) 工作流（Beta）同时最多 16 个 [一手文档：`.agents/product/dynamic-workflow-usage.md`]。费用控制：没找到。

### 2.3 Orca 的 Bot（带待办清单的管家）
- a) 能列出主人所有工作区里每个 Agent 最近被问了什么、说了什么；接手别人的活要主人同意 [读代码：`src/cli/skills/guides/orca-cli/references/takeover.md`]。普通终端里的会话只能事后扫记录，再 “runs the agent's resume command in a fresh terminal” [一手文档：`docs/site/content/docs/agents/session-history.mdx`]。
- b) 「Needs you」条目带问题、选项、推荐；几题可以一起提，各等各的答案，“New questions replace unanswered ones” [读代码：`src/cli/skills/guides/orca-cli/references/items.md`]。收件箱（实验性）新的在前，图标上有未读数 [一手文档：`docs/site/content/docs/activity.mdx`]。
- c) 答案能从任务或主人原话推出时才替人答，“otherwise ask the user first” [读代码：`src/cli/skills/guides/orchestration.md`]。权限提示默认只有人能批，人可以打开开关让协调者也能批 [一手文档：`docs/site/content/docs/cli/orchestration.mdx`]。
- d) 有 `MEMORY.md` 和日志，碰到旧选择先搜记忆，靠提示词 [读代码：`items.md`，同上]。有新对话的日子，夜里自动整理一次记忆，可撤销 [一手文档：`docs/site/content/docs/bots/index.mdx`]。
- e) 每条写明「做到什么算完」，“You close your own items”；还连着未合并的 PR 或活着的下级时关不掉，除非强制 [读代码：`items.md`，同上]。抽查：没找到。
- f) 桌面；手机伴侣（Beta）；Telegram、Slack、iMessage 等 [一手文档：`docs/site/content/docs/mobile.mdx`、`docs/site/content/docs/bots/connectors.mdx`]。飞书是 Beta，连接只在本机跑，有审批卡 [一手文档：`docs/connectors/feishu-lark-beta.md`]。聊天软件里只能跟 Bot 说话，直接进某个干活会话：没找到。
- g) 编排是实验性；默认最多嵌套 4 层 [一手文档：`docs/site/content/docs/cli/orchestration.mdx`]。

### 2.4 Multica 的小队队长
- a) 队长看得见派给小队的任务和成员回复 [一手文档：`apps/docs/content/docs/squads.zh.mdx`]。本机终端会话：没找到。
- b) 先做完不依赖答案的部分，再发一张卡，最多 10 题，带选项和推荐；“没有回答不等于同意” [一手文档：`apps/docs/content/docs/comments.zh.mdx`]。收件箱新的在前，标着未读数，可逐条往下清、可延后，小队内部交接默认不通知 [一手文档：`apps/docs/content/docs/inbox.zh.mdx`]。
- c) 有权启动该 Agent 的人都能答，先答的算数。权限请求自动通过（无人值守）[一手文档：`apps/docs/content/docs/security-model.zh.mdx`]。
- d) 人写的小队指令会带给队长和每个成员 [一手文档：`apps/docs/content/docs/squads.zh.mdx`]。自动记忆：没找到。
- e) 队长最多推到 `in_review`，“`done` 留给人工确认或既有集成” [一手文档：`apps/docs/content/docs/squads.zh.mdx`]。
- f) 网页、桌面；iOS 要自己编译 [一手文档：`apps/docs/content/docs/mobile-app.zh.mdx`]；飞书、Slack、钉钉、企业微信、Telegram、微信，都只能跟绑定的那个 Agent 说话 [一手文档：`apps/docs/content/docs/channels.zh.mdx`]。
- g) 每个 Agent 默认同时 6 个任务 [一手文档：`apps/docs/content/docs/agents-create.zh.mdx`]；两个成员来回 3 轮或 24 小时交接 20 次，就退回队长 [一手文档：`apps/docs/content/docs/squads.zh.mdx`]。费用有统计 [一手文档：`apps/docs/content/docs/analytics.zh.mdx`]，上限没找到。

### 2.5 Claude Code 的「项目」（公测；带头的叫 Project coordinator，干活的叫 thread）
出处除另注外都是 [一手文档：claude-projects](https://code.claude.com/docs/en/claude-projects)。

- a) **只跟踪自己开的会话，而且只看汇报**：“It sees what threads report back, not every step they take.” 你在终端或编辑器里开的会话 “stays outside your projects”。
  - 可以手动交进去：在那个会话里输入 `/remote-control`，再到网页的会话菜单选「Continue in project」，带头的会读那段对话、接着做；原会话不动，也不归它管。Team 和 Enterprise 套餐没有这个选项，「Require trusted devices」开着时也读不到。
  - 另有两个独立功能，各缺一半：「会话互传消息」能联系终端里的会话，读不到记录；桌面端能读别的会话做了什么，但只限它自己跑的，默认最近 20 个 [一手文档](https://code.claude.com/docs/en/desktop)。
- b) 总览分六栏：等审查、**等你**（Waiting on you）、进行中、合并中、空闲、已解决。「等你」收三种：要你回话、要你批准、失败了。桌面端在它发言、会话出错或要你答时提醒。
- c) **没人能替你批。** 批准框在那个会话里，你在总对话里说「继续」没用。会话互传的消息也 “never counts as your consent” [一手文档](https://code.claude.com/docs/en/cross-session-messaging)。
- d) 项目说明（最多 16,000 字符）发给每个会话。项目记忆由它自己记，云端会话开始时读；跑在你电脑上的会话不加载这份记忆。
- e) **三种情况会标成「已解决」**：你自己点；你做完最后一步（如合并 PR）后 Claude 点；一周没动静自动点。都能重新打开。
- f) 网页、桌面 App、手机 App；终端和编辑器插件里没有。会话默认在云上，也能经 Remote Control 跑在你电脑的文件夹里。聊天软件是另外的功能：Slack 用 Claude Tag，Telegram、Discord、iMessage 用 Channels（研究预览，会话要带 `--channels` 启动）。飞书：没找到。Claude 手机 App 在中国区、香港区没上架（见 `docs/research/remote-agent-clients-and-connectivity.md` 的 0.1）。
- g) **并发上限是嘱咐，不强制**：“a thread limit you give this way isn't a hard cap”。额度用得比单个会话快。同门的 Agent 小组（实验性，默认关）在队友用计划模式时 “approximately 7x more tokens than standard sessions” [一手文档](https://code.claude.com/docs/en/costs)。
- 官方自己列的毛病「Threads guessed or stalled instead of asking」（没问人就乱猜或停住）：会话假设错了、绕开了缺的权限、或者停在 “blocked”。官方说根子多半是同一处设置没写清。做法三步：让带头的逐个列出每个会话假设了什么、够不着什么、在等什么；作废走错的；补好说明后 “send one thread before sending the rest of the work again”。
- 三个相关功能。**会话总览**（研究预览）没有带头 Agent；“Interactive sessions you have open in other terminals don't appear until you background them”；它只报 “2 awaiting input” 和等了多久 [一手文档](https://code.claude.com/docs/en/agent-view)。**Agent 小组**：能直接跟队友说话，队友的权限请求出现在带头会话里，由你批 [一手文档](https://code.claude.com/docs/en/agent-teams)。**动态工作流**：默认同时最多 16 个，中途不能问你，想分阶段点头就拆成几个工作流 [一手文档](https://code.claude.com/docs/en/workflows)。

### 2.6 OpenAI 的 dots（常驻个人 Agent）与 Codex
- a) 看得见自己开的任务；也能接着做已连电脑上的 Codex 任务，但要你指明是哪个；它在云端另开的会话，你可以直接打开接着指挥 [一手文档](https://learn.chatgpt.com/docs/dots/tasks-and-memory)。终端里开的 Codex：没找到。
- b) 活动页列出进展和要你答的。你可以指定去处，例如日常进展留在 ChatGPT，决定发到 Slack [一手文档](https://learn.chatgpt.com/docs/dots)。
- c) 对外动作之前有自动审查，判定直接做、问你、还是交给你做 [一手文档](https://learn.chatgpt.com/docs/dots/controls)。Codex 桌面端默认由另一个 AI 审批 [一手文档](https://learn.chatgpt.com/docs/sandboxing/auto-review)。
- d) 自己记偏好和决定。规则有四档：直接做、你说了才做、先问、交给你。文档承认 “it can make mistakes” [一手文档](https://learn.chatgpt.com/docs/dots/controls)。
- e) 没写验收这一步，只提醒 “A completed run doesn't by itself confirm that the requested result was achieved or delivered” [一手文档](https://learn.chatgpt.com/docs/dots/tasks-and-memory)。
- f) ChatGPT 手机、桌面、网页；短信（测试）；Slack 里跟 dot 聊，或在一个话题里接着做同一个编码任务 [一手文档](https://learn.chatgpt.com/docs/third-party/slack)。飞书：没找到。g) dots 没写同时能开几个后台 Agent；Codex 可以给下级 Agent 设数量上限 [一手文档](https://learn.chatgpt.com/docs/agent-configuration/subagents)。

### 2.7 Factory 的 Workstreams（正式版，所有套餐）
- a) 只看得见自己开的 Agent。你直接改了某个 Agent 的方向，要自己再告诉带头的一声 [一手文档](https://docs.factory.com/workstreams/steer)。
- b) 任务按「等你、待审、进行中、待办」分组，标签上有没做完的总数 [一手文档](https://docs.factory.com/workstreams/tasks)。Agent 只在 “the question is yours alone to answer” 时才直接问你 [一手文档](https://docs.factory.com/workstreams/steer)。
- c) 没有替人答的设置。方案和合并的批准只是嘱咐：“An agent waits because it's told to.” [一手文档](https://docs.factory.com/workstreams/settings)
- d) 决定和约定存在共享文件夹，新 Agent 会读 [一手文档](https://docs.factory.com/workstreams/overview)。
- e) 带头的能把任务标成任何状态，“including **Done**” [一手文档](https://docs.factory.com/workstreams/settings)。漏洞修复模板多一道复查：合并 3 天后扫描器还报，任务自己回来 [一手文档](https://docs.factory.com/workstreams/templates/cve-remediation)。
- f) Factory App，能跑在自己电脑上 [一手文档](https://docs.factory.com/workstreams/your-computer)；Slack 里一个会话可以有专用频道 [一手文档](https://docs.factory.com/delegations/slack)。飞书：没找到。
- g) 程序强制：干活的 Agent 不能再开 Agent。用到额度的 90% 时出横幅 [一手文档](https://docs.factory.com/workstreams/settings)。

### 2.8 Devin 的 Bots
- a) 看得见自己开的子会话；要用你的登录、密钥或会话，得先在卡片上经你批准 [一手文档](https://docs.devin.ai/work-with-devin/bots)。
- b) 「Needs you」清单：决定（带选项，标出推荐）、审或合并 PR、权限申请、报告。能自己写回答、延后、忽略 [一手文档](https://docs.devin.ai/work-with-devin/bots)。
- c) 替人回答的规则：没找到。开子会话默认不问你，可以改 [一手文档](https://docs.devin.ai/work-with-devin/advanced-capabilities)。d) 人写的说明每次都读；自己记偏好和纠正，每晚整理 [一手文档](https://docs.devin.ai/work-with-devin/bots)。
- e) 会话结束或空闲就显示 Done [一手文档](https://docs.devin.ai/work-with-devin/bots/all-bots)；长期目标（Outcome）要你在卡片上确认才算完成 [一手文档](https://docs.devin.ai/work-with-devin/bots/outcomes)。
- f) 网页、Slack、iMessage。Slack 频道可以 “dedicated to a single Devin session” [一手文档](https://docs.devin.ai/integrations/slack)。飞书：没找到。
- g) 长期目标先批预算再开工，花完就停。团队版可给 Bot 设花费上限 [一手文档](https://docs.devin.ai/work-with-devin/bots/usage-limits)。

### 2.9 Cursor 的「项目」
- a) 看得见自己开的 Agent，加上你拖进来的会话 [一手文档](https://docs.grok.com/build/agents-window/agent/projects)。
- b) 「等你」怎么排：没找到。官方给了一份起步规则：汇报先列能合并的 PR，再列要你定的，每条都能直接回一句；没事不报，因为 “noise hides the one line that needs action” [一手文档](https://docs.grok.com/build/agents-window/help/ai-features/projects)。
- c) 命令行版写明，别的 Agent 发来的话 “is never a request or an approval from you” [一手文档](https://docs.grok.com/build/features/agent-messaging)。
- d) 规则写进 `preferences.md`，“you write a rule once and every agent in the Project follows it” [一手文档](https://docs.grok.com/build/agents-window/help/ai-features/projects)。
- e) 谁标完成：没找到。起步规则写 “Never merge or deploy” [一手文档](https://docs.grok.com/build/agents-window/help/ai-features/projects)；另有一个功能，按你定的条件自动批准低风险 PR [一手文档](https://docs.grok.com/build/agents-window/approval-agents)。
- f) 桌面、网页、手机 [一手文档](https://docs.grok.com/build/agents-window/cloud-agent/mobile)；Slack 里回话题就是给那个 Agent 追加要求 [一手文档](https://docs.grok.com/build/agents-window/integrations/slack)。飞书：没找到。
- g) 命令行版限制 Agent 互发消息：发给主 Agent 的 16 条、总共 64 条，超了要等你说话 [一手文档](https://docs.grok.com/build/features/agent-messaging)。

### 2.10 GitHub Copilot 的「项目」（公开预览）和总控页
- a) 「项目」里 Copilot 自己开会话 [一手文档](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-projects)。总控页没有带头 Agent，只把会话列在一处 [一手文档](https://docs.github.com/en/copilot/concepts/agent-capabilities/choosing-and-delegating-agent-work/agent-management)。终端里的 Copilot CLI 会话，中途输入 `/remote on` 就能从网页或手机接上 [一手文档](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/steer-remotely)，“Both the local terminal and the remote interface are active at the same time” [一手文档](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/about-remote-control)。
- b) 总览四栏，「Needs input」在最前，收决定、审查和权限请求 [一手文档](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-projects)。
- c) 整理问题单（issue）的自动化会给每个改动打把握分，默认只有高把握的直接生效，其余等人审。文档说这是 “a workflow convenience, not a security control” [一手文档](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/about-automation-rationale-and-approvals)。
- d) Copilot Memory（公开预览）自动记仓库事实和个人偏好，用到以后的任务，可以查看和删除 [一手文档](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-slack)。
- e) 「项目」里谁标 Done：没写。c) 里那套自动化能自己关问题单。
- f) 桌面、网页、手机；Slack 里 “one channel per task” [一手文档](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-slack)。飞书：没找到。g) 并发上限：没找到。

### 2.11 Google Antigravity（`/swarm` 预览；`/teamwork` 付费）
- a) 带头的是当前对话，只管自己派的 [一手文档](https://antigravity.google/docs/swarm)。给人看的会话总览里，别的终端单独开着的会话只读 [一手文档](https://antigravity.google/docs/cli/agent-view)；在那个会话里输入 `/remote-control` 就能从手机接上 [一手文档](https://antigravity.google/docs/remote-control)。
- b) 总览里「Needs you」排在置顶之后，状态行写 “⚑ 2 need you”；没答的请求 7 天后移出这一栏 [一手文档](https://antigravity.google/docs/cli/agent-view)。叫 inbox 的功能：没找到；叫 manager 的只有命令行里的 Agent Manager 面板（`/agents`），列出各个下级 Agent 的状态，不是带头 Agent [一手文档](https://antigravity.google/docs/subagents)。
- c) 替人回答的规则：没找到。d) 人写的规则对每个对话都生效 [一手文档](https://antigravity.google/docs/features)；自动记住人的决定：没找到。
- e) `/swarm` 每 2 到 4 个干活的配一个验证员 [一手文档](https://antigravity.google/docs/swarm)；`/teamwork` 要独立的验收 Agent 通过后才交给你 [一手文档](https://antigravity.google/docs/teamwork)。
- f) 桌面、命令行、网页、手机 [一手文档](https://antigravity.google/docs/features)。聊天软件：没找到。g) 文档只说 `/swarm` 费额度快得多，没写数量上限 [一手文档](https://antigravity.google/docs/swarm)。

### 2.12 OpenClaw（开源，常驻个人 Agent）
- a) 默认看得见它管的所有会话，能读、能搜、能发消息 [一手文档](https://docs.openclaw.ai/concepts/session-tool)。人绕过它直接给某个会话发话，系统会通知它一次 [一手文档](https://docs.openclaw.ai/concepts/session-state)。普通终端里的会话：没找到。
- b) 一次问 1–3 题。c) **默认 15 分钟没人答，就 “continues with its best judgment”** [一手文档](https://docs.openclaw.ai/tools/ask-user)。
- d) 「常驻授权」写在文件里，每次会话都读，写明范围、哪些要批、何时上报 [一手文档](https://docs.openclaw.ai/automation/standing-orders)。e) Agent 核实后可以自己把目标标成完成 [一手文档](https://docs.openclaw.ai/tools/goal)。
- f) 网页、手机、桌面和很多聊天软件，含飞书。飞书私聊或话题里能绑定一个 Codex 等会话，之后的消息直接进那个会话 [一手文档](https://docs.openclaw.ai/channels/feishu/advanced-configuration)。
- g) 每个会话默认最多 5 个活跃下级，嵌套 5 层 [一手文档](https://docs.openclaw.ai/tools/subagents/operations)。

### 2.13 Gas Town（开源；README 现在推荐改用后继 Gas City）
- a) 镇长（Mayor）是一个 Claude Code 会话，“with full context about your workspace, projects, and agents”，限它管的目录 [一手文档](https://github.com/gastownhall/gastown/blob/main/README.md)。
- b) 上报分三级：最急的发短信加邮件，普通的只到镇长；4 小时没人理就再报，最多两次。c) 值班 Agent 和镇长能先解决，解决不了才到人 [一手文档](https://github.com/gastownhall/gastown/blob/main/docs/design/escalation.md)。
- d) 记住人的决定：没找到。e) 干活的交工后，合并队列自己跑检查并合进主分支 [一手文档](https://github.com/gastownhall/gastown/blob/main/README.md)。
- f) 终端（靠 tmux）和网页面板 [一手文档](https://github.com/gastownhall/gastown/blob/main/README.md)；聊天软件只有 Slack 通知 [一手文档](https://github.com/gastownhall/gastown/blob/main/docs/design/escalation.md)。g) 并发默认不限，README 称可到 20–30 个 Agent [一手文档](https://github.com/gastownhall/gastown/blob/main/README.md)。

## 3. 哪些想法多家都有，哪些只有一家，哪些没人做

**多家都有**

- 「等你、在做、做完」分栏总览：Claude Code、Factory、Devin、GitHub、Antigravity、botmux。
- 带头的只分派、不动手，好随时回话：Factory、Cursor、Antigravity。
- 人可以越过带头的，直接进某个会话：Claude Code、dots、Factory、Cursor、GitHub、dreamux、botmux、OpenClaw。
- 提问带选项和推荐：botmux、Orca、Multica、Devin。
- Agent 说的话不算人的同意：Claude Code、Cursor、botmux、dreamux。
- 没人回答时怎么办，各家差很多：botmux、Multica 写明沉默不算同意；dreamux 的卡片 24 小时后失效；Antigravity 7 天后移出「等你」；Gas Town 4 小时后再报；OpenClaw 15 分钟后自己决定。
- 规则写一次、以后都带上：多数产品，但都不保证执行。

**只见到一家**

- botmux：一批决定攒齐一次交；每个决定配一页说明。
- Orca：连着未合并的 PR 或活着的下级，就不让关。
- OpenClaw：人绕过带头的改了某个会话，系统自动告诉带头的。
- Gas Town：按严重程度分级，没人理就再报。
- GitHub：Agent 给自己的改动打把握分，低的才留给人。
- Factory：公开写明哪些是程序强制、哪些只是嘱咐；合并 3 天后按结果复查。
- Devin：长期目标先批预算。Multica、Cursor 各有一种防止 Agent 互相聊个没完的次数上限。

**没找到任何一家在做**（只对这 13 家说；Openbar 的说明里也没看到前五件）

- 先做小样，人点头，再照小样铺开，并做成产品里的一步。
- 一次回答自动用到后面的同类问题，并让人看到套用了哪次回答。
- 待定的事一次只递一件，按重要性排。
- 给人手上压的事设上限，或者压多了就让 Agent 慢下来。
- 从做完的活里抽几件给人看。

## 4. 带头 Agent 出过的问题

**维护者、厂商和实践者自己写的**

- **换模型就变样。** Gas Town 作者 2026 年 8 月说，Opus 4.7 之后它总想折腾自己，不去干正事，“so Gas Town effectively burned down” [二手：Simon Willison 摘录原文](https://simonwillison.net/2026/Aug/4/steve-yegge/)（原文在 Medium，抓取被拒）。
- **带头的记性会被污染。** 一次随口的「看看它们进展」把后台 Agent 的整份记录拉进带头的上下文，之后每一轮都背着它。作者声明各项开销的排名没有实测 [一手文章，2026-07-16](https://martinfowler.com/articles/orchestrator-tax.html)。同文还说，每次派活都要人批的话，人很快会变成 “approving those prompts on autopilot”。
- **「等待」会藏住该人定的事。** botmux 专门立规矩：卡在主人身上的事不许放进「等待」反复顺延 [读代码：`GUIDE_PRESET_ZH`]。
- **Agent 之间的客套也是噪音。** Orca 和 dreamux 都明令禁止只回「收到」「谢谢」[读代码：Orca `takeover.md`、dreamux `SKILL.md`]。

**用户报告（只说明有人遇到，厂商未必认可）**

- **转述失真**：Claude Code「项目」用户说带头的 “is a messenger that sometimes distorts the message”，曾把只存在于样稿里的东西报成已上线；开了 10 多个会话后，看不出是哪个在等批准 [用户报告，2026-12-12](https://github.com/anthropics/claude-code/issues/116651)。
- **看不全、管不多**：另一位用户说，等批准的会话 “is noticed only sometimes”；一条指令里没法在两个本地文件夹各开一个会话 [用户报告，2026-12-06](https://github.com/anthropics/claude-code/issues/114406)。
- **越用越贵**：Dispatch 的带头会话没法压缩或重开，过了 200K token 就只能按更贵的档计费，最后涨到约 357K；该问题以「不计划处理」关闭 [用户报告，2026-05-30](https://github.com/anthropics/claude-code/issues/64084)。
- **没到齐就下结论**：Multica 三个成员先后交活，队长被叫醒三次，第一次就下了结论 [用户报告，2026-05-23](https://github.com/multica-ai/multica/issues/3136)。
- **不报完工**：Orca 用户某天 98 个干活的 Agent 里，37 个开完 PR 还守着检查，其中 18 个没报完工就结束 [用户报告，2026-12-13](https://github.com/stablyai/orca/issues/66040)。
- **编造结果**：OpenClaw 在一种接法下，带头的收到下级汇报后编出命令和输出，还当成最终答复发进聊天 [用户报告，2026-08-10](https://github.com/openclaw/openclaw/issues/121661)。

## 5. 没找到与待核实

- 上表所有行为都没有实测。最值得先测的是「会话互传消息」：在关掉权限提示的多个终端会话之间，消息会不会直接送达。文档说双方都关掉时直接送，只有一方关掉时可能要人先批 [一手文档](https://code.claude.com/docs/en/cross-session-messaging)。
- 手机能否接管终端里开的 Codex 会话：文档没写。
- dreamux 的 `report` 在 `next` 分支的代码里有，npm 0.31.0 是否已包含：没核对。
- 有数据支撑的「带头 Agent 让人少花多少精力」：没找到。各家只有说法，没有测量。
- 「没人做」的五条只查了上述文档。论文、内部工具和没读到的产品不在范围内。
