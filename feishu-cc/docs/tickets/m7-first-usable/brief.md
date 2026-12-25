# M7 第一个可用版本：任务说明

目标：用户在飞书里能真正用起来——接管终端会话、看到回合输出、发话进去、装得上。做到 `docs/plan.md` M7 的场景 S1–S10 跑通为止。用户 2026-12-21 定：先交付功能，功能会随使用再改，所以**写最简单、能改的实现**；不为少见的时序加机制，不写只为变异测试的测试（需求 §7）。

四条线并行，各自一个工作树、一个分支，从 `feishu-cc-m7` 起：

| 线 | 目录 | 用户看到的 |
|---|---|---|
| A 接管 | `src/plugins/takeover/` | `/feishu on、off、status`；话题头卡片和接管说明；“停止接管”；终端换会话后的提示和“跟不跟”卡片 |
| B 输出 | `src/plugins/render/` | 回合卡片：来源、文字、工具摘要、折叠、计划、“中断”“详情”“完整记录”；“已回复”短消息；重启后重画 |
| C 输入和单聊 | `src/plugins/inbound/`、`src/plugins/main-chat/` | 附件送进会话；没执行、不确定、排队的提示和按钮；撤回；`/list`、`/status`、`/help`、会话选择器；宿主提示 |
| D 安装 | `src/cli/` | `feishu-cc install`、`uninstall`、`doctor` |

## 已经有的（先读）

- `src/host/contract.ts`：插件能用的一切，注释写明每个动作；`src/core/model.ts`：数据的形状；`src/plugins/feishu/contract.ts`：`feishu` 服务（send、reply、patch、stream、upload、download）。
- `src/ui/card.ts`：卡片零件，四条线共用；缺什么往里加，别在自己目录里另写一套。
- `sessions.history(sessionId, promptId | null)`：读回一个回合或整个会话的转录更新，和最后一条的 uuid；读不到时是 `undefined`。“详情”“完整记录”、重画、接管时把同步进度设到末尾，都用它（宿主钩子插件调不了，内核回 `NOT_OWNER`，所以由核心经 `agent.adapter` 问）。
- 配置段 `display`、`reminder`（`src/host/config-schema.ts`），插件在 `sections` 里声明了才拿得到。
- 样板：`test/fixtures/acceptance-plugins/acceptance/index.ts`（建话题、发卡片、答按钮的一个完整小插件）、`src/plugins/claude-code/`（真插件的分法：`index.ts` 只接线，`plugin.ts` 的构造函数收端口）、`test/fake-feishu-ws.ts` 和 `test/feishu-world.ts`（本机假飞书）。
- 规格：总的在 `docs/spec.md` §4.4、§5.5（写插件的规矩）、§8.3、§8.7、§18；各线的节见下。`docs/plan.md` M7 第 0–5 条有各线从前面里程碑接过来的细节，照做，除非这里另说。

## 四条线的边界

- 一条入站消息的提示只由 `inbound` 发（`inbound.state`、`inbound.stuck`）；终端换会话的提示只由 `takeover` 发（`session.moved`）；回合内容只由 `render` 发；宿主提示只由 `main-chat` 发（`host.notice`）。
- 按钮的动作名用 `<插件>.<动作>`，如 `render.cancel`、`inbound.resend`。
- 单聊主界面就是 `{ user: security.allowlist[0] }`；白名单空着（还没配对）时什么都不发。
- 话题里的发送：`feishu.reply(binding.rootMessageId, binding.chatId, content, { inThread: true })`；没有绑定的会话什么都不发。

## 各线定下的做法（和规格不同的以这里为准）

**A 接管**（规格 §9、§8.4）
- `topic.create`：头卡片发到主界面，接管说明作为第一条回复建话题。说明里写会话名、目录、最近一次回答的摘要，带“完整记录”按钮（动作归 `render`：`render.record`，参数 `{ sessionId }`）。
- 打开接管：先 `sync.advance` 到 `history` 给的 `lastUuid`，再 `takeover.set`，再 `bindings.ensure`；飞书不通时 `/feishu on` 回一行说清楚，接管照样打开，连上后补建话题。
- 接管状态、存活状态变了就改头卡片。`takeover.default_new` 为真时新会话登记就打开。
- 遗忘按 §9.6 每小时查一次。

**B 输出**（规格 §10、§7.4）
- 一个回合一张卡，按 `promptId`。状态只从更新算出来：一个纯函数把一回合的更新变成卡片，流式、重画、测试都用它。没提交的打字机文字（`committed: false`）接在最后一段之后显示，转录来了就换掉。
- `/rewind`、分叉不特殊处理：新的输入就是新的 `promptId`、新的一张卡；`sync.rebase` 不调。
- 计划：`TaskCreate`、`TaskUpdate` 显示成勾选列表。思考、`cot`、`process_view` 这一版不做。
- 流式时按钮点了只会弹错（规格 §8.7），所以“中断”放在回合开始时单独回的一张小卡片上，回合结束后改成结果一行；“详情”“完整记录”在关流之后的卡片上。
- 续卡：接近 25 KB 或 200 个元素，或流开满 9 分钟。

**C 输入和单聊**（规格 §11、§15.3、§4.4“在哪里提示”“排不排队”）
- 每种原因一句中文：发生了什么、该做什么；英文原话只进日志。按钮：“重新发送”（`delivery.resend`）、“不发了”（`delivery.discard`）、“接管并发送”（`delivery.takeoverAndSend`），按 §11.4 的表给。
- 会话忙时排着的话：给那条消息加 `OneSecond` 表情，并回一张带“不发了”的小卡片，执行了就改卡片、去掉表情。
- 用户撤回消息 → `delivery.withdraw`。这要在 `feishu` 插件里加撤回事件的处理、加删表情的动作。
- 附件在 `inbound.rewrite` 里下载，路径写进话里；语音和读不出内容的消息否决并说明。下载时限放宽到 60 秒，`inbound.rewrite` 的 10 秒上限跟着放宽。

**D 安装**（规格 §3.3–§3.5、§16.3，计划 M7 第 5 条）
- 所有副作用经端口（写文件、`launchctl`、`security`、跑 `claude`），测试用临时目录当家目录。**实现和测试都不碰真的 `~/.claude`、`~/.claude-ng2`、`~/Library/LaunchAgents`、钥匙串**；真装由主会话带用户做。
- `install` 可重复执行；每一步做了什么打印一行；哪步失败就停，说清楚怎么办。`uninstall` 全部还原，留配置和状态库。
- 审批钩子、电源辅助程序属于 M8、M10，不写。

## 怎么算做完

- 用户能做的每件事至少一个测试，从插件的入口（钩子、按钮、命令）驱动，跑在真核心和假飞书上；卡片这类纯函数单测。
- `npm run check` 通过才提交；提交说明用英文。测试在门槛之外单独跑时用 `nice -n 15`、`--test-concurrency=2`。只跑和你改动有关的测试文件来迭代，提交前跑一次完整的 `npm run check`。
- 代码里不写内部域名、本机路径、App ID、密钥。函数有逻辑就写成具名顶层函数或具名类的方法（门槛要求，`CONTRIBUTING.md`“What the tools must see”）。
- 规格里和你实现不同的地方，在同一个提交里改成实现的样子，写短。
- 交回：做了什么、用户看到什么、和规格不同的决定、没测到的、需要主会话接线的。

## 转录更新的内容（E 线在补，B 线照这个用）

每条更新的 `content` 另有 `at`（这条转录的时刻，毫秒，没有就 `null`）；助手的 `message_chunk` 有 `stopReason`（`end_turn`、`tool_use` 等，没有就 `null`）；`tool_call_update` 有 `output`（工具结果的文字，没有就空串）。其余字段照 `transcript.ts` 的 `translate`。同一条更新可能交两次（适配插件单独重载时），`render` 按 `uuid` 认。

**E 修 M6 的缺陷**：评审查出的续接误拒、转录换路径后收不到输出、读不到文件时重交、中断再按没反应等，加上面这几个字段；删按转录对账（`delivered.ts`）、`again.ts` 和没有调用者的代码。
