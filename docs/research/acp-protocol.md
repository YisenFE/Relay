# ACP 能否作为 Relay 的 Agent 接入协议

- 日期：2026-12-21
- 对应票：`docs/wayfinder/relay-plan/tickets/03-research-acp-protocol.md`；结论供「Agent 接入协议」决策票（08）使用。
- 性质：只读调研。没有启动任何 Agent 会话，没有改任何配置；需要实测的写在文末「待实测清单」。

## 调研对象与版本

ACP（Agent Client Protocol，由 Zed 发起、现由 Zed 与 JetBrains 共同治理，让编辑器类客户端与编码 Agent 对话的开放协议）及相关实现，全部取 2026-12-21 的默认分支：

| 对象 | 仓库与提交 | 版本 |
|---|---|---|
| ACP 协议仓库 | `agentclientprotocol/agent-client-protocol` @ `cc1e6b0f`（旧地址 `zed-industries/agent-client-protocol` 已重定向到这里） | 稳定协议版本 `1`；v2 处于 Preview（JSON Schema 产物 v1 `1.39.0`、v2 `2.0.0-beta.8`）；Rust schema crate `1.26.0` |
| Claude Code 适配器 | `agentclientprotocol/claude-agent-acp` @ `3a99fd4b`（旧名 `zed-industries/claude-code-acp`，已重定向） | npm `0.118.1`；依赖 `@agentclientprotocol/sdk 2.15.0`、`@anthropic-ai/claude-agent-sdk 0.3.347`；`minimumClaudeCodeVersion 2.1.327` |
| Codex 适配器 | `agentclientprotocol/codex-acp` @ `46928f47`（`zed-industries/codex-acp` 已归档，最后推送 2026-07-22） | npm `2.16.1`；依赖 `@openai/codex ^0.179.0` |
| Codex App Server | `openai/codex` @ `6d548574`，只读了 `codex-rs/app-server`、`codex-rs/app-server-protocol`、`codex-rs/app-server-daemon/README.md`、`codex-rs/tui/src/cli.rs` | 官方文档 `developers.openai.com/codex/app-server/` 以 308 重定向到 `learn.chatgpt.com/docs/app-server` |
| 多客户端接入提案 | ACP PR #533「RFD: Multi-Client Session Attach」，头提交 `98e098b7`（2026-03-26），状态 OPEN | 未合并，不在 RFD 目录里 |

## 来源标签与缩写

- **[一手文档]**：协议仓库里的规范页、RFD（Request for Dialog，ACP 的提案文档）、JSON Schema，官方文档站，被调研仓库自带的 README 和 docs。引用写「仓库 + 文件路径 +『标题』」。
- **[读代码]**：读源码得出。引用写「仓库 + 文件路径 + 符号名」。
- **[推断]**：由前两者推理，未实测。
- GitHub 上的 PR 描述和评论只当线索，单独注明。
- 其他缩写：JSON-RPC（一种请求/应答/通知的消息格式）；SDK（软件开发包，这里多指 Claude Agent SDK）；MCP（Model Context Protocol，给 Agent 接工具的协议）；TUI（终端里的交互界面）；AIR（JetBrains 的 ACP 客户端，两个官方适配器为它做了一批私有扩展）；SSE（服务器单向推送事件流）。

---

## 0. 结论先行

**一句话**：按 ACP 现有的标准和官方适配器，容纳不了 Relay 的核心场景，也就是接入用户在终端里自己开的活会话、让终端作为平等的第二写入者。分层看：

- **v1 稳定版：表达不了。** 客户端把 Agent 拉起为子进程，会话活在这个进程里、挂在这条连接上；用户在终端里开的 Claude Code 不是 ACP 的参与者。标准里没有接入外部活会话、第二写入者、多客户端共享会话的任何消息。[一手文档]
- **v2 Preview（未冻结）：留给 Agent 决定，只走了一部分。** 一个会话能否同时挂在多条连接上由 Agent 决定；外来输入能报成一条没有应答的 `user_message`；别处已答掉的权限请求能撤回。但没有发送者字段、没有回合标识、没有「被谁以什么结果解决」，也没有接入另一个进程的方法。[一手文档]
- **两个官方适配器：都接不上终端那个进程。** Claude 适配器总是自己再起一个 Claude Code 进程。对终端持有的会话，客户端声明了写者守卫就拒绝；没声明就照常加载，疑似分叉成两个写入者（待实测第 1 条）。Codex 适配器撞上写入锁。只读跟读靠私有方法 `_session/read`。[读代码]
- **Relay 还要的语义只能做成私有扩展。** 外来输入的发送者、回合标识、「Agent 已排队」证据、原生请求的稳定标识和解决者、按游标补发，写法都能守住 ACP 自己的扩展规则（见 6.2），但没有任何标准 ACP 对端会发或会读。[一手文档] 加 [推断]

推荐 **「自定义协议加面向 ACP 的适配层」**。在它和「ACP 加具名扩展」之间选哪个，是判断不是证明 [推断]：后者在 v2 Preview 上技术上可行，两者的差别在于 Relay 的核心账本用谁的数据模型，见 6.3。

先贴三行原始发现。它们动摇的是票 00（产品理解对齐与规划起点）定下的上游决定：「尽量兼容 ACP，ACP 表达不了的做具名扩展；若调研证明 ACP 不适合，改为自定义协议加面向 ACP 的适配层」。被证明的是上面前三层，即标准和官方适配器接不上终端会话；「做扩展也不划算」这一步是判断。

> "Whether a session can be active on more than one connection at once is up to the Agent." ——`agent-client-protocol` `docs/protocol/v2/session-setup.mdx`『Session lifecycle』

> "This adds the minimum needed today without committing to multi-client semantics" ——ACP PR #2689 描述（已合并，加入上一句的那次修改）

> "This Claude session is in use by another Claude Code process. Close it there, or continue the session there." ——`claude-agent-acp` `src/v1/session-writers.ts` `sessionHeldError`

### 逐题回答

1. **会话模型与方法全集**（详见第 2 节）
   - **会话与回合**：客户端用 `initialize` 协商版本与能力，再用 `session/new`、`session/load`、`session/resume` 建立会话。每个回合由 `session/prompt` 发起，期间 Agent 发 `session/update` 流式汇报，需要授权时发 `session/request_permission`。客户端可用 `session/cancel` 中断回合。
   - **v1 和 v2 的差别**：v1 稳定，回合等于一次 `session/prompt` 请求的生命周期。v2 处于 Preview，未冻结，改成「消息插入即应答」，返回 `messageId`，另用 `state_update` 报告前台状态，加了 `idempotencyKey`（幂等键）和 `replay_complete`。v1、v2 和 unstable schema 都没有回合标识。
   - **扩展规则**：数据放 `_meta`，自定义方法以 `_` 开头，自定义能力写进能力对象的 `_meta`；v2 还允许 `_` 开头的自定义枚举值和联合变体。
   - **传输**：只定义了 stdio。远程的 HTTP/WebSocket 传输还是 Draft RFD，它对 v1 的预期写明「断线期间的消息不重放」。
2. **能否表达 Relay 需要的东西**（逐项见第 3 节）
   - 接入别的进程里的活会话：**不能**。
   - 第二写入者与本客户端没发出的输入：v1 **不能**；v2 能报成一条没有应答的 `user_message`，但**没有发送者字段**。
   - 回合中插话或排队：v1 **没有**；v2 只规定「插入或按序暂存，含义由 Agent 定」。显式的插话/排队是未合并的 PR #1261。
   - 多客户端：**没有标准**，PR #533 是代理式方案，未合并。
   - 断线按游标补发：v2 只能从头重放，部分重放是 RFD 里写明的开放问题。
   - 先答先得：请求只发给一条连接。Agent 能用 `$/cancel_request` 撤回在别处已答掉的请求，但**没有「被谁、怎么答」的通知**。
   - 回合标识：**无**。
3. **原生支持与适配器**（详见第 4 节）
   - **原生**：Gemini CLI、GitHub Copilot CLI、OpenCode、Cursor CLI 等以 `--acp` 子命令或参数提供 ACP 模式。这是从启动命令推断的，见 [推断] 标注。
   - **靠适配器**：Claude Code 和 Codex。
   - **Claude 适配器的进程模型**：Claude 适配器由 ACP 客户端拉起，每个会话再用 Claude Agent SDK 的 `query()` **自己拉起一个 Claude Code 进程**，从不连接用户终端里那个进程。
   - **Claude 适配器的映射**：权限映射为 `session/request_permission`；计划确认（ExitPlanMode）映射为同一方法，带「是，并自动接受编辑 / 是，手动批准 / 否，继续规划」等选项；选择题（AskUserQuestion）映射为表单式 `elicitation/create`，客户端不支持表单时直接禁用这个工具；待办清单（TodoWrite）映射为 `plan` 或 `plan_update`。
4. **对照 Codex App Server**（详见第 5 节），ACP 缺这些：
   - 回合标识（`turnId`）。
   - 带 `expectedTurnId` 前置条件的 `turn/steer`。
   - 多条连接订阅同一线程、重新加入正在运行的线程。
   - 审批发给所有订阅者、先答先得，并用 `serverRequest/resolved` 通知各端。
   - 重连后补发未决请求。
   - 按条目锚点分页读历史。
   - 线程级单写者锁。
   - 持久的输入队列（`thread/queue/*`，实验性）。
5. **推荐**（详见第 6 节）：自定义协议加面向 ACP 的适配层。
   - **为什么不直接用 ACP**：核心场景在 ACP 的会话模型之外。
   - **为什么也不选「ACP 加具名扩展」**（判断，[推断]）：Relay 的硬约束要的语义都得做成私有扩展。写法合规，但标准对端既不会发也不会读，ACP 只剩信封和数据形状。涉及的语义有：送达分层里的「Agent 已排队」、发送者归属、绑定回合的停止与审批、稳定的原生请求标识与解决者、按游标补发。两个官方适配器为「终端在写、IDE 来读」「回合中插话」「写者冲突」都已各自做了私有扩展。选这条还等于把核心账本钉在未冻结的 v2 Preview 上。
   - **自定义协议怎么借 ACP**：Relay 自己的接入接口照搬 ACP 的数据形状和 v2 中与 Relay 一致的语义，包括内容块、工具调用、四种权限选项、计划条目、插入回执、幂等键、状态快照。ACP Agent 经一个通用的「ACP 适配插件」接入，能力按矩阵诚实降级。

### 对 Relay 的含义

- **Claude Code 终端会话**：不能走 ACP 或 claude-agent-acp 接入，要由 Relay 自己的 Claude Code 插件做，具体接入面看票 02（Claude Code 的会话接入面调研）。[推断]
- **Claude Agent SDK 会话**：可以用 claude-agent-acp 作为引擎经 ACP 适配插件接入，Relay 拉起 Agent 正好符合 ACP 的模型。代价是人回到终端续用时会出现两个写入者，要先关掉 ACP 会话再让终端接手，这条归票 09（「Claude Code 接入方式」拍板票）。[推断]
- **Codex**：应优先直连 App Server。它原生有多连接订阅、先答先得和 `turnId`；例外是受管的人工命令检查点只发给声明了相应能力的连接，用户身份验证只发给一个连接，见第 5 节。codex-acp 只能接它自己拉起的 App Server 进程里的线程，碰到终端持有的线程会报 `thread_active_writer`。[读代码]
- **手机与常驻进程之间**：游标补发、向多端扇出、多台手机之间的先答先得都是 Relay 自己的事，ACP 帮不上。ACP 的远程传输草案在 v1 明说不重放断线期间的消息，见 3.5。
- **对上游决定的影响**：票 08（「Agent 接入协议」拍板票）应把票 00 的「尽量兼容 ACP、表达不了的做具名扩展」改为「自定义协议加面向 ACP 的适配层」。这不推翻任何核心承诺：同一原生会话、不锁终端、送达分层、只答一次，都不受影响，变的只是实现途径。

---

## 1. ACP 的权威位置、治理与稳定性

- **权威位置**：协议仓库是 `agentclientprotocol/agent-client-protocol`，文档站是 agentclientprotocol.com。对 `zed-industries/agent-client-protocol` 调 `gh api` 返回的 `full_name` 是 `agentclientprotocol/agent-client-protocol`。`package.json` 的 author 是 Zed Industries，许可证 Apache-2.0。[一手文档] `README.md`
- **治理**："ACP is jointly governed by Zed and JetBrains"，两位主维护者分别来自 Zed 和 JetBrains。[一手文档] `docs/community/governance.mdx`；`MAINTAINERS.md`
- **稳定协议版本是 `1`**。线上兼容只看 `initialize` 里协商出的 `protocolVersion`，不看 crate 或 schema 的发布版本号。[一手文档] `README.md`『Versioning』
- **v2 是 Preview**："In Preview, v2 is ready to build on and is not frozen."，并建议客户端把请求 v2 做成用户可选。[一手文档] `docs/rfds/v2/overview.mdx`『v2 + v1 Schema publishing』
- **两个官方适配器都同时提供 v1 和 v2**，Zed 的 v2 客户端藏在 `acp-beta` 开关后面。[一手文档] 同上『Implementations』
- **schema 分四份**：`schema/v1/schema.json`、`schema/v1/schema.unstable.json`、`schema/v2/schema.json`、`schema/v2/schema.unstable.json`，方法清单在各自的 `meta*.json`。[一手文档]
- **unstable 部分不随版本协商自动启用**："Negotiating `protocolVersion: 2` selects the baseline protocol, not all experimental features"。[一手文档] `docs/protocol/v2/extensibility.mdx`『Experimental features and negotiation』
- **RFD 分三个阶段**：Draft、Preview、Completed，以文档站导航 `docs/docs.json` 的分组为准。本文用到的 session-cursors、streamable-http-websocket-transport、session-status 都还在 Draft；15 个 v2 RFD 在 Preview。[一手文档]

## 2. 会话模型与方法全集（题 1）

### 2.1 方法全集，按层标注

来源：各 `schema/*/meta*.json`。[一手文档]

| 方法 | 方向 | v1 稳定 | v2 Preview 基线 | 只在 unstable |
|---|---|---|---|---|
| `initialize` | 客户端→Agent | ✓ | ✓ | |
| `authenticate` / `logout` | 客户端→Agent | ✓ | 改名为 `auth/login` / `auth/logout` | |
| `auth/status`、`auth/status_update`（通知） | 双向 | ✓ | ✓ | |
| `session/new` | 客户端→Agent | ✓ | ✓ | |
| `session/load`（带历史重放） | 客户端→Agent | ✓（需 `loadSession`） | 删除，由 `session/resume` 加 `replayFrom` 取代 | |
| `session/resume`（不重放） | 客户端→Agent | ✓（需能力） | ✓ 基线 | |
| `session/close`、`session/list` | 客户端→Agent | ✓（需能力） | ✓ 基线 | |
| `session/delete`、`session/set_title`、`session/options`、`session/set_config_option` | 客户端→Agent | ✓ | ✓ | |
| `session/set_mode` | 客户端→Agent | ✓（文档写明将来移除） | 删除，改用配置项 | |
| `session/prompt` | 客户端→Agent | ✓ | ✓（语义改为插入即应答，见 2.4） | |
| `session/cancel`（通知） | 客户端→Agent | ✓ | ✓ | |
| `session/request_permission` | Agent→客户端 | ✓ | ✓（加 `title`、`subject`） | |
| `session/update`（通知） | Agent→客户端 | ✓ | ✓ | |
| `elicitation/create`、`elicitation/complete` | Agent→客户端 | ✓ | ✓ | |
| `fs/read_text_file`、`fs/write_text_file` | Agent→客户端 | ✓（需客户端能力） | 删除 | |
| `terminal/create|output|release|wait_for_exit|kill` | Agent→客户端 | ✓（由客户端代执行命令） | 删除，改为 Agent 自有的只读终端显示 | |
| `tool_call/cancel`、`terminal/cancel` | 客户端→Agent | | ✓（需条目声明可取消） | |
| `$/cancel_request` | 双向 | ✓ | ✓ | |
| `session/fork`、`session/archive|unarchive`、`session/status`、`providers/*`、`quota/*`、`mcp/message` | | | | v1、v2 都是 unstable |
| `session/rewind` | | | | 只在 v2 unstable |
| `proxy/initialize`、`proxy/successor`（代理链） | | | | unstable |

### 2.2 `session/update` 的全部变体

- **v1 共 19 种**：`user_message_chunk`、`agent_message_chunk`、`agent_thought_chunk`、`subagent_update`、`session_message`、`session_message_chunk`、`tool_call`、`tool_call_update`、`plan`、`plan_update`、`plan_removed`、`available_commands_update`、`current_mode_update`、`config_option_update`、`session_info_update`、`usage_update`、`notice`、`compaction_update`、`compaction_summary_chunk`。其中子 Agent、通知、压缩、计划操作要客户端先声明能力。[一手文档] `docs/protocol/v1/prompt-turn.mdx`『Session updates』
- **v2 的变化**：
  - 增加整条消息的 `user_message`、`agent_message`、`agent_thought`。
  - 增加 `state_update`、`tool_call_content_chunk`、`terminal_update`、`terminal_output_chunk`、`replay_complete`。
  - `tool_call` 并入 `tool_call_update` 一种形状。
  - 去掉 `plan` 和 `current_mode_update`。
  - 允许 `_` 开头的自定义变体。

  [一手文档] `docs/protocol/v2/prompt-lifecycle.mdx`『Session updates』
- **会话游标**：`cursor_update` 在 v1、v2 都只出现在 unstable schema 里，用途限于 fork 和 rewind。[一手文档] schema 检索结果，以及 `docs/rfds/session-cursors.mdx`『Elevator pitch』

### 2.3 会话模型

- **进程与连接**："the editor boots the agent sub-process on demand, and all communication happens over stdin/stdout"；一条连接上可以同时跑多个会话。[一手文档] `docs/get-started/architecture.mdx`『Setup』
- **会话是什么**：一段独立的对话，有自己的上下文与历史。`session/new` 要传绝对路径的 `cwd` 和 MCP 服务器列表，返回 `sessionId`。[一手文档] `docs/protocol/v1/session-setup.mdx`『Creating a session』
- **`session/load`（v1）**：先把整段历史用 `session/update` 重放一遍，再应答。文档说它"enables persistence across restarts and sharing sessions between different Client instances"，但这里的「共享」指先后交接，没有定义两端同时在线。[一手文档] 同页『Loading sessions』。「没有并发语义」这一判断来自 PR #533 的现状描述：「`session/load` 只支持先后交接」（线索）。
- **`session/list`**："returns the sessions an Agent knows about"，不限于本客户端创建的会话。[一手文档] `docs/protocol/v1/session-list.mdx`
- **v2 的「活跃」概念**："On a connection, a session is **active** from a successful `session/new` or `session/resume` until `session/close` or the end of the connection"。能不能同时在多条连接上活跃由 Agent 决定，不允许的 Agent 可以拒绝，或者把另一条连接上的会话当作已关闭。连接断开后，Agent 可以继续也可以取消前台工作，暂存的提示可以插入也可以丢弃。[一手文档] `docs/protocol/v2/session-setup.mdx`『Session lifecycle』
- **v2 的 `session/resume`**：默认不重放历史，`replayFrom: {"type":"start"}` 才全量重放，并以 `replay_complete` 收尾。不论是否重放，应答前都必须发一个当前 `state_update` 快照。待决的权限请求和问询不算历史，要等 `replay_complete` 之后再发；断线后弄丢了的，Agent 应当「重新发出或安全了结」。[一手文档] 同页『Resuming sessions』『Replay complete』『Current-state synchronization』

### 2.4 回合模型：v1 和 v2

- **v1**：
  - 回合从客户端的 `session/prompt` 开始，到 Agent 对这个请求应答 `stopReason` 结束，取值有 `end_turn`、`max_tokens`、`max_turn_requests`、`refusal`、`cancelled`。
  - 取消用 `session/cancel` 通知；客户端必须把待决的权限请求答成 `cancelled`；Agent 必须以 `cancelled` 收尾，不能报错。[一手文档] `docs/protocol/v1/prompt-turn.mdx`『Stop reasons』『Cancellation』
  - v1 没有定义回合进行中再发一个 `session/prompt` 怎么处理，v2 RFD 自己写明："It is not clear how to model queued messages for instance"。[一手文档] `docs/rfds/v2/prompt.mdx`『Status quo』
- **v2 的应答与插入**：
  - "**Acceptance means insertion**"：Agent 把用户消息插入会话后就应答，带上 Agent 生成的 `messageId`，不等前台工作结束。插入之后不能再给这次请求报错，插入后的失败改由 `state_update`（`idle` 加 `stopReason: "error"`）报告。[一手文档] `docs/protocol/v2/prompt-lifecycle.mdx`『2. Prompt accepted』『Failures』
  - 「插入」只是逻辑事件，不保证落盘，也不保证模型已经读到。[一手文档] 同上
- **v2 的前台状态**：`state_update` 取 `running`、`idle`、`requires_action`、`unknown`，报的是整个会话的前台活动，不针对某一次提示。[一手文档] 同页『Session states』
- **v2 的回合中提示**：客户端在任何状态都可以发 `session/prompt`，Agent 立即插入或按收到顺序暂存，不能因为正在忙就拒绝；"What inserting during active work means, such as steering the current work or starting new work, is up to the Agent"。插入后不能撤回；暂存期间可以用 `session/cancel` 或 `$/cancel_request` 丢弃，后者是尽力而为。[一手文档] 同页『Prompts during active work』
- **v2 的重试与幂等**：
  - `session/prompt` 可带 `idempotencyKey`，声明了 `capabilities.session` 的 Agent 必须支持，在保留键期间重试不会第二次插入。[一手文档] 同页『Retrying a prompt』
  - 规范写明："If a duplicate would matter and the Client cannot rule it out, the Client **SHOULD NOT** automatically resend the unanswered prompt."，与 Relay「拿不到证据就停在待核对，绝不自动重发」的规则一致。[一手文档] 同上
- **没有回合标识**：
  - 规范原文："Does the returned ID identify a turn or the agent's response? No. … `state_update` remains session-scoped." [一手文档] `docs/rfds/v2/prompt.mdx`『Frequently asked questions』
  - 四份 schema 里都找不到 `turnId`；issue #554「Add turn-complete signal for session_update notifications」已于 2026-10-12 关闭。[一手文档] schema 检索；[线索] issue #554
- **停止不绑定回合**：v2 把 `session/cancel` 归为不可重试，因为 "A later copy can cancel newer foreground work or a newly held prompt."。也就是说，停止只针对会话，不针对某个回合。[一手文档] `docs/protocol/v2/overview.mdx`『Retrying requests』

### 2.5 权限、选择题、计划、模式、命令、终端、文件系统

- **权限**：
  - v1：`session/request_permission` 带 `toolCall` 和 `options`，每个选项有 `optionId`、`name`、`kind`，kind 取 `allow_once`、`allow_always`、`reject_once`、`reject_always`。应答为 `selected` 加 `optionId`，或 `cancelled`。"The Agent owns remembered decisions"。[一手文档] `docs/protocol/v1/tool-calls.mdx`『Requesting permission』
  - 权限请求是建议性的，真正执行的是 Agent。[一手文档] `docs/protocol/v1/security.mdx`『Trust Model』
  - v2：必须带 `title`，可带 `subject`（`tool_call` 或 `command`）。选了拒绝类选项时 Agent 必须不执行；没提供过的 `optionId` 或认不出的结果不能当批准。[一手文档] `docs/rfds/v2/permission-requests.mdx`『Honoring the decision』
- **选择题和表单**：`elicitation/create`，有表单模式（受限的 JSON Schema）和 URL 模式，客户端要逐一声明支持哪种。[一手文档] `docs/protocol/v1/elicitation.mdx`
- **计划**：v1 的 `plan` 由条目组成，每条有 content、priority、status；客户端声明 `plan` 能力后改用按 ID 的 `plan_update` 和 `plan_removed`。v2 默认就是按条目的 `plan_update`。[一手文档] `docs/protocol/v1/prompt-turn.mdx`；`docs/rfds/v2/overview.mdx`『v2 Changes』
- **模式**：v1 有 `session/set_mode` 和 `current_mode_update`，文档写明将来移除，改用配置项（`session/set_config_option`、`config_option_update`）；v2 已经删除。[一手文档] `docs/protocol/v1/session-modes.mdx`
- **可用命令**：Agent 用 `available_commands_update` 广告命令，客户端把 `/命令` 当普通提示文本发出。[一手文档] `docs/protocol/v1/slash-commands.mdx`『Running commands』
- **终端和文件系统**：v1 的 `terminal/*`、`fs/*` 是 Agent 请客户端代执行、代读写；v2 全部删除，只保留 Agent 自有的只读终端显示。[一手文档] `docs/protocol/v1/terminals.mdx`；`docs/rfds/v2/overview.mdx`『v2 Changes』

### 2.6 扩展机制

- **v1 的三条路**：
  - 多数对象带 `_meta`，键名用反向域名前缀，如 `com.example/xxx`；`traceparent`、`tracestate`、`baggage` 三个键保留给链路追踪。
  - 自定义方法以 `_` 开头；收到不认识的自定义请求回 `-32601`，不认识的自定义通知直接忽略。
  - 自定义能力写在能力对象的 `_meta` 里。

  另有一条硬性规定："Implementations **MUST NOT** add any custom fields at the root of a type that's part of the specification."。[一手文档] `docs/protocol/v1/extensibility.mdx`
- **v2 的补充**：
  - 在有回退路径的枚举和联合类型里，`_` 开头的值留给扩展，不以 `_` 开头的未知值留给未来版本。
  - 更新实体时，顶层 `_meta` 按键打补丁，不整体覆盖。
  - 未知字段必须忽略。

  [一手文档] `docs/protocol/v2/extensibility.mdx`『Enum and tagged-union variants』『Metadata patches』『Unknown object fields』
- **v1 加不了新的 update 变体**："The v1 `SessionUpdate` union is closed, and an older Client can fail on an unknown variant."，所以 v1 上的扩展数据只能挂在已有变体的 `_meta` 上。[一手文档] `docs/rfds/session-cursors.mdx`『Client and Agent capabilities』

### 2.7 版本协商

- 版本号是一个整数，只在破坏性变更时递增。客户端发它支持的最新版本；Agent 支持就原样回，否则回自己支持的最新版本；客户端不支持就断开。非破坏性的新功能走能力声明，未声明一律视为不支持。[一手文档] `docs/protocol/v1/initialization.mdx`『Version negotiation』『Capabilities』
- v2：找不到不高于请求版本的版本时，以 `-32022` 拒绝 `initialize`。[一手文档] `docs/rfds/v2/overview.mdx`『v2 Changes』
- `clientInfo` 和 `agentInfo` 是自报的，不能用于安全判断。[一手文档] `docs/protocol/v1/security.mdx`『Trust Model』

### 2.8 传输

- **规范只定义 stdio**：客户端拉起 Agent 子进程，一行一条 JSON-RPC 消息。允许自定义传输，但必须保留消息格式和生命周期。[一手文档] `docs/protocol/v1/transports.mdx`
- **v2 补充的规则**：Agent 在 `initialize` 之后可以随时发消息；传输必须保序；不使用批量消息；连接断开时，没有应答的请求视为失败，但可能已经生效。[一手文档] `docs/protocol/v2/transports.mdx`
- **远程传输**：只是 Draft RFD，2026-04-22 起由传输工作组推进。它对 v1 的预期写着："**In-flight messages are not replayed.** There is no message sequencing or stream resumption"；按 `Last-Event-ID` 续传被推到 v2 再说。[一手文档] `docs/rfds/streamable-http-websocket-transport.mdx`『Durability and reliability expectations』；`docs/announcements/transports-working-group.mdx`
- **多客户端**：标准里没有；见 3.4。

## 3. 逐项能力（题 2）

先分清接口。题目问的是常驻进程和 Agent 之间。手机和常驻进程之间由 Relay 自己掌控，按 `relay-design.md` 由常驻进程给本地事件编递增序号，所以向多端扇出、手机按游标补发、多台手机之间先答先得都在 Relay 一侧完成，PR #533 也是这个架构（代理居中）。Agent 一侧只需要给出：能不能接入外部活会话、外来输入、回合和状态边界、请求标识、排队和插话的证据。

| 需求 | 哪一侧需要 | ACP 标准（v1 稳定 / v2 Preview） | 提案或适配器私有扩展 | 结论 |
|---|---|---|---|---|
| 接入一段不是本客户端创建、正在另一个进程里跑的会话 | Agent 一侧 | v1：`session/list` 能列出，`session/load`/`session/resume` 只能在 Agent 进程里恢复。v2：「能否多连接由 Agent 决定」 | PR #533 `session/attach`（OPEN，要求所有客户端都经过代理）；两个适配器的 `_session/read` 只读跟读 | **不能写入**；只读跟读靠私有方法 |
| 第二写入者、本客户端没发出的输入 | Agent 一侧 | v1：无，适配器在 v1 下连本客户端自己的提示都不实时回显。v2：可报成没有应答的 `user_message`，无发送者字段 | PR #533 的 `prompt_received` 带 `sentBy`（提案） | v2 能表达「有一条输入」，不能表达「谁输入的」 |
| 回合中插话或排队 | Agent 一侧 | v1：无。v2：插入或按序暂存，含义由 Agent 定 | `_session/steering`（两个适配器私有）；PR #1261 显式 `delivery: steer/queue`（OPEN） | 只有私有扩展或笼统规则 |
| 多个客户端同时连一段会话 | 两侧 | 无；PR #2689 明说不承诺 | PR #533（OPEN） | 没有标准 |
| 断线后按游标补发 | Agent 一侧（常驻进程重启后）、手机一侧（Relay 自己） | v2 只能从头重放加 `replay_complete`，部分重放是开放问题 | `_session/read` 带私有游标增量读 | Agent 一侧只能全量重放 |
| 原生请求先答先得、回答只对那一个请求有效 | Agent 一侧（与终端竞争）、手机一侧（多端竞争，Relay 自己） | 回答按 JSON-RPC `id` 配对；v2 要求 `optionId` 必须是本次提供过的；别处答掉后 Agent 可用 `$/cancel_request` 撤回 | PR #533 的 `permission_resolved`（提案） | 能撤回，不能告知「被谁、以什么结果」 |
| 回合标识 | Agent 一侧 | 无 | 无 | 没有 |

### 3.1 接入外部活会话

- **标准层**：ACP 的 Agent 就是连接另一端的那个进程。`session/load`/`session/resume` 只是让这个 Agent 进程恢复一段它认识的会话，没有「接到另一个进程正在跑的会话上」这个概念。v2 只说多连接由 Agent 决定（见第 0 节第一条原文），而合入这句话的 PR #2689 明说不承诺多客户端语义。[一手文档] `docs/protocol/v2/session-setup.mdx`『Session lifecycle』；PR #2689 描述
- **Claude 适配器**：它总是用 SDK 的 `query()` 自己拉起 Claude Code，恢复时传 `resume: sessionId`。[读代码] `claude-agent-acp` `src/v1/acp-agent.ts` `ClaudeAcpAgent.startSession`；`src/v2/agent.ts` `V2Agent.startQuery`
  - 适配器从 `<配置目录>/sessions/<pid>.json` 识别另一个活着的 Claude Code 进程。终端里的 `entrypoint` 是 `cli`。[读代码] `src/session-index/live-registry.ts` `LiveSessionRegistry`；`src/v1/session-writers.ts` `HeldSession`
  - 客户端声明了 AIR 的 `sessionWriterGuard` 时，`session/load`、`session/resume`、`session/prompt` 以 `-32600`、`data.reason: "thread_active_writer"` 拒绝，报错原文见第 0 节第三条。[读代码] `src/v1/session-writers.ts` `SessionWriters.assertWritable`、`sessionHeldError`；`src/air-extension.ts` `AIR_SESSION_WRITER_GUARD_CAPABILITY`
  - **没声明守卫时**："A client that did not declare it loads and prompts such a session as before." [读代码] `src/v1/acp-agent.ts` `ClaudeAcpAgent.assertSoleWriter` 的注释
  - **v2 路径里没找到这道守卫**：在 `src/v2/` 下检索 `SessionWriters`、`sessionHeldError`、`session-writers`、`thread_active_writer`，都没有结果。[读代码]
  - 由此推断：不带守卫时，同一份会话记录会被两个 Claude Code 进程续写，手机看到的是一个分叉的副本，正是 Relay 禁止的情况。[推断]，见待实测第 1 条。
- **Codex 适配器**：它自己拉起一个私有的 `codex app-server`（stdio）。另一个 App Server 已加载该线程时，`thread/resume` 失败，报 "thread … already has an active writer"，适配器转成 `thread_active_writer`。代码注释写明："That process holds an exclusive lock on the thread's rollout until it unloads the thread"。[读代码] `codex-acp` `src/CodexJsonRpcConnection.ts` `spawnCodexProcess`；`src/CodexThreadErrors.ts` `isThreadActiveWriterError`、`threadActiveWriterRequestError`
- **只读跟读**：两个适配器都提供私有方法 `_session/read`，从磁盘读会话记录、用普通 `session/update` 重放，可以带私有游标增量读。"An ACP v1 or v2 client can poll `_session/read` while a terminal continues a Claude conversation. … Claude Code and MCP servers stay in the writer process." [一手文档] `claude-agent-acp` `docs/session-read.md`；`codex-acp` `docs/session-read.md`
  - 它看不到终端里正在等待的权限请求，原文就子 Agent 而言："A permission or input request of a child is not in any file"。根会话同理。[推断]
  - 会话列表能从注册表的 `status: waiting` 推出 `requires_action`，但这个注册表格式没有官方文档。[读代码] `claude-agent-acp` `src/session-index/activity.ts` `registryState`

### 3.2 第二写入者和本客户端没发出的输入

- **v2 标准**：只有提交方知道某条消息是自己发的（靠请求和应答的配对）；其他客户端只凭 `messageId` 认消息；"Imported or non-ACP messages continue to use agent-generated message IDs without a corresponding prompt response." `UserMessage` 只有 `messageId`、`content`、`_meta`，没有发送者字段；"Sender attribution and authorization remain separate concerns." [一手文档] `docs/rfds/v2/prompt.mdx`『Correlate prompts with accepted user messages』『FAQ』；`schema/v2/schema.json` 中的 `UserMessage`
- **v1 适配器**：live 会话里不把用户的提示回显给发送它的客户端。"A live v1 prompt is not reported to the client that sent it"。[一手文档] `claude-agent-acp` `README.md`『ACP v2 (Preview)』；`docs/rfds/session-cursors.mdx`『Adapter validation』
- **一个现成先例**：对它自己拉起的 SDK 会话，Claude 适配器会把「有人在另一个客户端（经官方远程控制的 claude.ai 或 Claude 手机 App）打的字」报给 ACP 客户端，v1 用 `user_message_chunk`，v2 用 `user_message`，识别依据是 SDK 消息的 `origin.kind === "human"`。ACP 上没有标出这条消息来自别处。[读代码] `claude-agent-acp` `src/remote-control.ts` `isRemoteHumanMessage`；`src/v1/acp-agent.ts` `ClaudeAcpAgent.runConsumer`；`src/v2/adapter-commands.ts` `SessionAdapterCommands.remoteMessage`

### 3.3 回合中插话或排队

- **v1**：标准没有。两个适配器都实现了私有请求 `_session/steering`，结果为 `injected`、`startedNewTurn`、`promptRequired`，标准化提案是 PR #1261。[一手文档] `codex-acp` `docs/steering.md`；[读代码] `claude-agent-acp` `src/v1/steering.ts` `STEER_METHOD`
  - v1 下回合进行中又来的 `session/prompt`，Claude 适配器按先进先出排队。[读代码] `src/v1/acp-agent.ts` 的 `Turn` 类型和 `turnQueue` 字段
- **v2**：「插入或按序暂存」，见 2.4。Claude 适配器在 v2 下把忙时的提示作为插话，在下一个工具边界并入；有待决请求时延后。插入的证据取 Claude Code 的 `command_lifecycle` 帧 `started` 或回显；`queued`（已进 Claude Code 的队列）会收到，但 ACP 没有对应的消息，客户端看不到。[读代码] `src/v2/session.ts` `V2Session` 的模块注释和 `promptStarted`；`src/steering-priority.ts` `steeringPriority`
  - 这正对应 Relay 送达分层里的「Agent 已排队」，ACP 表达不了。[推断]
- **提案**：PR #1261「steer and queue prompts sent while the Agent is working」为 v2 的 `session/prompt` 加可选字段 `delivery: "steer" | "queue"`，状态 OPEN。[线索] PR 描述

### 3.4 多个客户端同时连一段会话

- **标准**：没有，见 3.1。会话归档 RFD 直说："ACP doesn't define multiple Clients sharing a session yet (see the Multi-Client Session Attach RFD …)"。[一手文档] `docs/rfds/session-archive.mdx`
- **提案 PR #533（OPEN，未合并）**：
  - 新增 `session/attach`，带历史策略。
  - 去掉了控制者和观察者的角色区分。
  - `request_permission` 广播给所有客户端，先答先得，并发 `permission_resolved`。
  - 对新接入的客户端重发未决请求；补 `turn_complete` 和 `prompt_received`（带 `sentBy`）。
  - 推荐实现是代理：代理握着与 Agent 的唯一一条 stdio 连接，"existing agents work **unchanged**"。

  [线索] PR #533 头提交中的 `docs/rfds/multi-client-session-attach.mdx`
  - 由此推断：这条路要求每个客户端都经过同一个代理；终端里直接运行的 Claude Code TUI 不经过代理，所以即使这份提案合入，也解决不了 Relay 的终端场景。[推断]

### 3.5 断线后按游标补发

- **v2 标准**：`replayFrom` 只有 `start` 一种标准取值，未知类型必须以 `-32602` 拒绝。[一手文档] `schema/v2/schema.json` 中的 `ReplayFrom`；`docs/protocol/v2/session-setup.mdx`『Resuming sessions』
- **游标 RFD 把部分重放列为开放问题**："neither claude-agent-acp nor codex-acp can replay from a position today"。[一手文档] `docs/rfds/session-cursors.mdx`『Open questions』
- **同一 RFD 的适配器调研**：Claude 能在任意记录条目处操作，Codex 只能在回合边界操作；两者都只能全量重放。[一手文档] 同页『Adapter validation』
- **私有的增量读**：`_session/read` 的 `replayFrom: {"type":"cursor"}` 是适配器私有的，只读，用在一个自定义方法里。[一手文档] `claude-agent-acp` `docs/session-read.md`
- **对 Relay 的含义**：常驻进程重启后，只能靠全量重放或自己的事件记录来对齐；手机这一侧的补发本来就应该由 Relay 的递增序号负责。[推断]

### 3.6 原生请求：先答先得，回答只对那一个请求有效

- **请求标识**：`session/request_permission` 是一次 JSON-RPC 请求，标识就是这条连接上的请求 `id`，再加 `toolCallId`；没有跨连接稳定的请求标识。断线后，Agent 应当「重新发出或安全了结」，重新发出就是新的请求 `id`。[一手文档] `docs/protocol/v2/tool-calls.mdx`『Requesting permission』；`docs/protocol/v2/overview.mdx`『Retrying requests』
- **回答只对那一个请求有效**：v2 要求 Agent 拿 `optionId` 去对本次请求提供过的选项，"An unoffered ID … **MUST NOT** be treated as approval"。[一手文档] `docs/rfds/v2/permission-requests.mdx`『Honoring the decision』
- **别处先答掉**：Agent 可以用 `$/cancel_request` 撤回，客户端答 `cancelled`。Claude 适配器正是这样做的：SDK 的工具信号中止时，就对 ACP 上的权限请求发 `$/cancel_request`。[一手文档] `docs/protocol/v1/cancellation.mdx`；[读代码] `claude-agent-acp` `src/v1/acp-agent.ts` `ClaudeAcpAgent.requestPermissionFromClient`
  - ACP 没有「已被谁、以什么结果解决」的通知，手机只能看到「这个请求没了」。[一手文档] schema 检索未找到；只有 PR #533 提了 `permission_resolved`

### 3.7 回合标识

没有，见 2.4。Relay 设计里「停止绑定实例与回合」「回合切换后旧按钮失效」都需要自己补。

## 4. 原生支持与适配器；Claude Code 适配器怎么映射（题 3）

### 4.1 谁原生、谁靠适配器

ACP 官方 Agent 目录里，下列 Agent 的接入方式是自带的 ACP 子命令或参数，可视为原生支持：

- Gemini CLI：`gemini --acp`
- GitHub Copilot CLI：`copilot --acp --stdio`
- OpenCode：`opencode acp`
- Cursor：CLI 指南
- Kimi CLI：`kimi acp`
- Junie：`junie --acp true`
- Kiro：`kiro-cli acp`
- Augment：`auggie --acp`
- Mistral Vibe：`vibe-acp`
- OpenHands：`openhands acp`
- Goose、Qwen Code、Cline 等

靠适配器的：

- Claude Agent SDK：claude-agent-acp
- Codex CLI：codex-acp
- Pi：pi-acp

[一手文档] `docs/get-started/agents.mdx`『Manual setup』。「原生」是由启动命令推断的。[推断]

注意：所谓原生，也是「客户端另起一个 ACP 模式的进程」，不是去接用户已经开着的 TUI。目录里没有任何 Agent 写明能接入自己已在运行的 TUI 会话。[推断]，未逐个核实。

### 4.2 Claude Code 适配器的进程模型

- ACP 客户端用 stdio 拉起 `claude-agent-acp`（`package.json` 的 `bin` 指向 `dist/index.js`）。适配器为每个会话调用 `@anthropic-ai/claude-agent-sdk` 的 `query({ prompt, options })`，注释写明 "`query()` spawns the CLI at once"。[读代码] `src/v1/acp-agent.ts` `ClaudeAcpAgent.startSession`；`src/v2/agent.ts` `V2Agent.startQuery`
- 要运行的 Claude CLI 依次取 `CLAUDE_CODE_EXECUTABLE`、随包附带的 CLI、SDK 的平台包；若用 `CLAUDE_CODE_EXECUTABLE` 指定，要求 Claude Code 2.1.327 以上。[读代码] `src/claude-cli.ts` `claudeCliPath`；[一手文档] `README.md`
- 它不会连接用户终端里的 Claude Code，见 3.1。启动时跳过工作区信任对话框，与 `claude -p` 一样；会执行目录设置里的钩子等命令。[一手文档] `README.md`『Trusted folders』
- v2 由 `src/v2/` 直接驱动 Claude Code，不经 v1 转译。README 说 "Steering is v1 only for now"，指的是私有方法 `_session/steering` 只在 v1 上提供；v2 下用不着它，忙时收到的普通 `session/prompt` 本身就按插话处理，见 3.3。[一手文档] `README.md`『ACP v2 (Preview)』；[读代码] `src/v2/session.ts` `V2Session`

### 4.3 SDK 能力到 ACP 的映射

- **普通工具权限**：SDK 的 `canUseTool` 回调转成 `session/request_permission`，按工具生成选项。比如 Bash 有「Yes, and don't ask again for … commands」，Edit 有「Yes, allow all edits during this session」这类持久选项。[读代码] `src/permissions/options/shell.ts` `shellSuggestionsLabel`；`src/permissions/options/filesystem.ts` `fileSessionLabel`Claude Code 提示「默认选否」时把拒绝项排在前面，因为 ACP 没有预选字段。v1、v2 共用同一套选项生成代码。[读代码] `src/permissions/options.ts` `buildClaudePermissionOptions`；`src/v2/permissions.ts` 的模块注释
- **计划确认（ExitPlanMode）**：同样是权限请求，选项依次为：
  - 「Yes, and use auto mode」或「Yes, and bypass permissions」，可用时出现；否则是「Yes, auto-accept edits」
  - 「Yes, manually approve edits」
  - 「No, keep planning」

  批准的计划另作为一个 ID 为 `plan-mode` 的计划发出。[读代码] `src/permissions/options/tools.ts` `buildExitPlanModePermissionOptions`；`src/exit-plan.ts` `PLAN_MODE_PLAN_ID`
- **进入计划模式（EnterPlanMode）**：选项为「Yes, enter plan mode」和「No, start implementing now」。[读代码] 同文件 `buildEnterPlanModePermissionOptions`
- **选择题（AskUserQuestion）**：渲染为表单式 `elicitation/create`，用户的选择作为工具的 `updatedInput` 回填。客户端没声明表单能力时，直接把这个工具加进 `disallowedTools`。[读代码] `src/elicitation.ts` 的模块注释；`src/v1/acp-agent.ts` `ClaudeAcpAgent.canUseTool`、`ClaudeAcpAgent.startSession`；`src/v2/elicitation.ts` `SessionElicitations`
- **MCP 服务器发起的问询**：同样转成 `elicitation/create`，有表单和 URL 两种。[读代码] `src/elicitation.ts` `mcpElicitationToCreateRequest`
- **待办清单（TodoWrite）**：转成 v1 的 `plan`，客户端有 `plan` 能力或走 v2 时转成 `plan_update`/`plan_removed`。[读代码] `src/plans.ts` `todoWritePlanUpdate`、`checklistPlanOperation`
- **权限模式**：`default`、`acceptEdits`、`plan`、`bypassPermissions`、`auto`、`dontAsk` 在 v1 作为会话模式，在 v2 作为配置项。[读代码] `src/session-mode.ts` `SessionModeManager`
- **适配器私有扩展一览**，均以 `_` 方法或 `_meta` 键实现：
  - 只读跟读 `_session/read`
  - 插话 `_session/steering`
  - 写者守卫 `sessionWriterGuard`
  - 远程控制 `/remote-control`
  - 一组 `_meta.jetbrains.air` 扩展

  [一手文档] `README.md`；`docs/air-extensions.md`

## 5. 对照 Codex App Server：ACP 缺什么（题 4）

Codex App Server 的来源：

- 官方文档页，由 WebFetch 抓取后经模型摘要，内容有截断，只用于方法语义。
- `openai/codex` @ `6d548574` 的源码和 README，承担承重结论。

| Codex App Server 的概念 | 依据 | ACP 对应 |
|---|---|---|
| 线程、回合、条目三层，每层都有 ID（`thr_…`、`turn_…`、条目 `id`） | [一手文档] 官方文档页（WebFetch 摘要）；[读代码] `codex-rs/app-server-protocol/src/protocol/v2/turn.rs` `TurnSteerResponse.turn_id` | 会话、消息、工具调用有 ID，**回合没有** |
| `turn/start` 返回回合；`turn/completed` 带最终状态 | [读代码] `codex-rs/app-server-protocol/src/protocol/common.rs` 的 `TurnStart` 和 `TurnCompleted` | v1 用 `session/prompt` 的应答，v2 用 `state_update(idle)`，都不带回合 ID |
| `turn/steer`：向当前回合追加输入，必须带 `expectedTurnId`，不匹配就失败，不新开回合 | [读代码] `.../v2/turn.rs` `TurnSteerParams.expected_turn_id`（注释："Required active turn id precondition"）；[一手文档] 官方文档 | v2 只有笼统的插入或暂存，没有前置条件；显式插话是 PR #1261 |
| `turn/interrupt`，回合以 `interrupted` 结束 | [一手文档] 官方文档 | `session/cancel` 不绑定回合 |
| 输入可带客户端生成的 `clientUserMessageId` | [读代码] `.../v2/turn.rs` `TurnStartParams.client_user_message_id`、`TurnSteerParams.client_user_message_id` | v2 有 `idempotencyKey`，但消息 ID 由 Agent 生成 |
| 持久输入队列 `thread/queue/add|list|update|delete|reorder|start`，`QueuedSubmission` 跨重连保留 | [读代码] `.../common.rs` 的 `ThreadQueueAdd` 等，标注为 `#[experimental]`；`.../v2/thread.rs` `QueuedSubmission` | **无**；v2 写明「保证能删掉某条暂存提示」留给未来 |
| 多连接订阅同一线程：`thread/resume` 指向运行中的线程时直接加入，并原子地订阅后续事件 | [读代码] `.../v2/thread.rs` `ThreadResumeParams` 的注释（"If thread_id identifies a running thread, app-server rejoins that thread"）；`codex-rs/app-server/src/thread_state.rs` `ThreadListenerCommand::SendThreadResumeResponse` | v2：由 Agent 决定；没有标准 |
| 重新加入后，对当前回合里未完成的条目补发 `item/started`，带已流出的文字和最近 2 万字符的命令输出 | [一手文档] `codex-rs/app-server/README.md`『Rejoining a running thread』 | v2 不重放时只发状态快照和后台条目 |
| 审批（`item/commandExecution/requestApproval`、`item/fileChange/requestApproval` 等）发给该线程的全部订阅连接，第一个应答取走回调，之后的应答找不到回调 | [读代码] `codex-rs/app-server/src/request_processors/thread_lifecycle.rs` `start_listener`（按 `ThreadStateManager::subscribed_connection_ids` 构造发送者）；`codex-rs/app-server/src/outgoing_message.rs` `OutgoingMessageSender::send_request_to_connections`、`take_connection_callback`；审批由 `codex-rs/app-server/src/bespoke_event_handling.rs` `apply_bespoke_event_handling` 经这个发送者发出。例外：受管的人工命令检查点（`kind: humanCommand`）只发给 initialize 时声明了 `requiredHumanApproval` 的连接，一个都没有就直接拒绝命令；MCP 的用户身份验证请求只发给一个属主连接。[一手文档] `codex-rs/app-server/README.md`『Managed human command checkpoints』；[读代码] 同一函数 | 请求只发一条连接 |
| `serverRequest/resolved` 告诉所有订阅者某个请求已答或已清 | [读代码] 同文件 `ThreadScopedOutgoingMessageSender::resolve_server_request`；`thread_lifecycle.rs` `resolve_pending_server_request` | 只能 `$/cancel_request` 撤回，没有「已解决」通知 |
| 重连的连接会收到仍未决的请求 | [读代码] `outgoing_message.rs` `OutgoingMessageSender::replay_requests_to_connection` | v2：应当重新发出或安全了结，没有更细的规则 |
| 线程状态 `notLoaded`、`idle`、`systemError`、`active`，`active` 带标记 `waitingOnApproval`、`waitingOnUserInput` | [读代码] `.../v2/thread.rs` `ThreadStatus`、`ThreadActiveFlag` | v2 `state_update` 大致相当；v1 无 |
| 历史分页：`thread/turns/list`、`thread/items/list`，可用条目锚点续读 | [一手文档] `codex-rs/app-server/README.md`『Item history anchors』 | 只能全量重放；分页加载是讨论 #841 |
| 单写者锁：另一个 App Server 已加载线程时，`thread/resume` 被拒 | [读代码] `codex-acp` `src/CodexThreadErrors.ts` `isThreadActiveWriterError` | 无此概念 |
| 传输有 stdio、`ws://`（实验性，官方注明不受支持）、`unix://`；TUI 可用 `codex --remote` 连到独立运行的 App Server | [一手文档] 官方文档页（WebFetch 摘要）；`codex-rs/app-server-daemon/README.md` | 只有 stdio；远程传输是 Draft |
| 实验性的托管守护进程：TUI 发现在运行的守护进程就自动接上，接不上才在进程内起一个；显式 `--remote` 优先 | [一手文档] `codex-rs/app-server-daemon/README.md`（自称 experimental）；[读代码] `codex-rs/app-server/src/in_process.rs` 模块注释（TUI 默认通过进程内运行时） | 无 |

**对 Relay 的含义**：Codex 原生就能表达 Relay 的核心场景，即终端开的活线程上多一个平等写入者、先答先得、回合绑定插话，前提是终端那个 TUI 跑在共享的 App Server 上。这是 Codex 自己的协议，不是 ACP；codex-acp 起的是私有 App Server，享受不到。[推断]，见待实测第 3、4 条。

## 6. 推荐：Relay 的 Agent 接入协议用哪一种（题 5）

### 6.1 不选「直接用 ACP」

核心场景，即接入用户在终端开的活会话、终端作为平等的第二写入者，在 ACP 标准里没有表达方式，见 3.1 到 3.4。Relay 的若干硬约束也没有标准消息可用：送达分层里的「Agent 已排队」、绑定回合的停止、原生请求的解决者，见 3.3、3.6、3.7。

### 6.2 如果选「ACP 加具名扩展」，需要哪些扩展、能否守住 ACP 自己的扩展规则

ACP 的扩展规则（见 2.6）有三条：

- 只能用反向域名前缀的 `_meta` 键、`_` 开头的方法，以及 `_` 开头的变体（只有 v2 允许）。
- 不得在规范定义的类型根部加字段。
- 不能改变标准方法规定的 MUST 语义。

下表用 `x.relay/` 代表 Relay 自控的反向域名前缀。

| Relay 需要的 Agent 一侧扩展 | 在 ACP 规则内的写法 | 问题 |
|---|---|---|
| 接入别的进程正在跑的会话 | 自定义请求 `_x.relay/session/attach` | 要让终端里的 Claude Code 进程自己提供 ACP 端点，这一端只能由 Relay 自己写（官方适配器做不到，见 3.1）；还需要自定义传输，比如本机套接字 |
| 外来输入的归属 | v2：`user_message` 的 `_meta["x.relay/origin"]`，按元数据补丁合并。v1：`user_message_chunk` 的 `_meta`，适配器在 v1 下本来就不实时回显 | 写法合规；标准对端看不懂 |
| 回合标识 | `state_update`、工具调用、权限请求的 `_meta["x.relay/turnId"]` | 只读的标注可行；**按回合停止**不能塞进 `session/cancel._meta`：不认识的对端会忽略它，照样停掉当前前台工作（规范自己写了 cancel 可能误伤更新的工作），所以只能另开 `_x.relay/turn/stop` |
| 「Agent 已排队」证据 | v2：自定义变体 `_x.relay/prompt_queued`；v1 的联合类型封闭，只能另开自定义通知。对应关系要放自己的 `_meta` 令牌，因为规范写明 Agent 不在更新里回显 `idempotencyKey`（`docs/protocol/v2/prompt-lifecycle.mdx`『Retrying a prompt』） | 写法合规；只有 Relay 自己的 Agent 端会发 |
| 原生请求的稳定标识和「被谁、以何结果解决」 | 权限请求的 `_meta["x.relay/requestKey"]`，加自定义变体 `_x.relay/request_resolved` | 同上 |
| 按游标补发 | v2：`replayFrom: {"type":"_x.relay/cursor", …}`，不支持的 Agent 必须以 `-32602` 拒绝 | 只在 v2 Preview 可行 |
| 显式插话或排队 | `session/prompt._meta["x.relay/delivery"]`，或沿用适配器私有的 `_session/steering` | 不认识的 Agent 会当普通提示处理，按插入或暂存降级 |

由表可见，每一项在写法上都能守住 ACP 的扩展规则。但 Relay 账本的全部关键语义会落在 Relay 私有的键和方法上，ACP 只剩信封和渲染数据形状。外来输入、回合、排队、解决者、游标这几类，任何标准 ACP 对端都不会发也不会读。终端场景那一端还得 Relay 自己写。

### 6.3 选「自定义协议加面向 ACP 的适配层」，理由

1. **两种做法实际上都是自己定义语义**，差别只在核心账本用谁的数据模型。「ACP 加具名扩展」要把账本建在未冻结的 v2 Preview（schema `2.0.0-beta.8`）加私有键上；v1 的联合类型又是封闭的，同时兼容 v1 只能处处借 `_meta`。规范自己也说跨版本转换要状态，SDK 应在边界上各自实现。[一手文档] `docs/rfds/v2/overview.mdx`『v2 + v1 Schema publishing』
2. **官方适配器的做法就是证据**。claude-agent-acp 和 codex-acp 是 ACP 维护方自己的实现，遇到「终端在写、IDE 来读」「回合中插话」「写者冲突」这三件事，都在 ACP 之外各造了私有扩展，见 3.1、3.3。
3. **Relay 优先的两个 Agent 都不讲原生 ACP**。Claude Code 的终端会话要靠 Relay 自写的插件；Codex 有一套比 ACP 更贴近 Relay 的原生协议，见第 5 节。ACP 作为核心协议，在最高优先级的两条路径上都不发挥作用。[推断]
4. **用户「以后接新 Agent 只需实现协议接口」的愿望照样成立**。支持 ACP 的 Agent 经一个通用的「ACP 适配插件」接入，不用写代码；能力按矩阵诚实降级：
   - 只能接 Relay 拉起的会话。
   - 送达证据 v1 只有「回合结束」，v2 有「已插入」。
   - 不与终端共存。

   需要更深整合的 Agent，再写一方插件实现 Relay 的接口。

**Relay 自定义接口怎样借用 ACP，让适配层尽量薄**（建议，交给票 08 定）：

- 消息内容沿用 ACP 的 `ContentBlock`。
- 工具调用沿用 `tool_call_update` 的字段和状态。
- 权限选项沿用四种 `kind`，规则沿用「Agent 拥有记住的决定」。
- 计划沿用条目结构。
- 状态沿用 v2 的 `running`、`idle`、`requires_action`、`unknown`。
- 「插入即回执、Agent 生成消息 ID」「客户端生成幂等键、拿不准不自动重发」两条直接照搬 v2，见 2.4。
- 在此之上加上 Relay 自己的：
  - 会话键：设备、Agent、配置、原生会话 ID。
  - 运行代次和原生回合 ID。
  - 送达各层的证据。
  - 原生请求的稳定 ID 和解决者。
  - 事件序号。

  这些都已在 `docs/kickoff/relay-design.md`『三、产品状态与接口约定』列出。

将来 ACP 若合入多客户端接入（#533）、显式插话和排队（#1261）、部分重放，ACP 适配插件能直接多支持几项，Relay 的核心不用动。[推断]

---

## 未解决

1. **Claude Code 终端进程里能不能由 Relay 的插件提供一个可写的接入端点**，这决定 3.1 的「不能」是 ACP 的限制还是 Claude Code 本身的限制，归票 02（Claude Code 的会话接入面调研）。线索：PR #533 的一条社区评论说 Claude Code "appears to write `~/.claude/sessions/<pid>.json` with a per-process socket path"。claude-agent-acp 读的是同一个注册表，但只取 `sessionId`、`kind`、`entrypoint`、`status`、`procStart` 这些字段，见 `src/session-index/live-registry.ts` `LiveRecord`，套接字是否存在、能做什么都未核实。
2. **多客户端接入（PR #533）和显式插话/排队（PR #1261）都没有合入时间表**。#533 的头提交停在 2026-03，至今未合并。
3. **部分重放怎么设计**，游标 RFD 写明这是开放问题；v2 何时冻结也未知。
4. **Codex 的托管守护进程是实验性的**：普通的 `codex` TUI 在什么条件下自动接上它、生命周期契约是否稳定，都未核实；官方文档页的多连接部分只读到截断的摘要。
5. **「原生 ACP」的 Agent**（Gemini CLI、OpenCode 等）有没有能力接入自己已在运行的 TUI 会话，没有逐个调研；本文只看了启动命令。
6. **Claude 适配器把远程控制的输入报成 `user_message`**，这说明 SDK 消息带 `origin` 字段，可以区分「人在别处打的字」。这对 Relay 的 SDK 会话路线有用，但该能力在国内网络下能否使用，归票 06（同类产品与国内跨网连接调研）。

## 待实测清单

以下都需要另开实测票执行；Claude Code 相关的第 1、2、5 条可以并入票 07（实测 Claude Code 接入与忙时行为）。本票没有执行任何一条。

1. **claude-agent-acp 在不声明写者守卫时，加载终端持有的会话会发生什么**
   - 要测：v1 的 `session/load` 和 v2 的 `session/resume` 在本机当前安装的 Claude Code 上的实际后果（测前先记下 `claude --version`）。
   - 怎么测：
     1. 终端里正常打开 `claude`，聊一轮。
     2. 用适配器自带的 `examples/simple-client.ts` 或一个最小 ACP 客户端，执行 `initialize` → `session/list` → 对该 `sessionId` 执行 `session/load`（或 v2 的 `session/resume` 加 `replayFrom: start`）。
     3. 再发一条提示。
     4. 记录 `ps` 里的 claude 进程数、`~/.claude/projects/…/<sessionId>.jsonl` 的增长和交错情况、终端界面上的变化。
   - 结论判读：
     - 出现第二个进程，且两边各写各的或交错写入：坐实「副本或分叉」，ACP 加官方适配器这条路对终端会话不可用。
     - CLI 拒绝恢复：同样不可用，但不会损坏会话。
     - 终端界面实时出现手机发的话：推翻本文第 0 节的「不能」，需要重新评估。
2. **`_session/read` 跟读一段正在终端里运行的会话，能看到什么**
   - 要测：延迟、轮询开销，能不能看到终端里正在等待的权限请求。
   - 怎么测：终端会话执行一条需要批准的命令，停在批准界面不答；同时每 2 秒调一次 `_session/read`（带游标），再调 `session/list`，看 `_meta.jetbrains.air.state`。
   - 结论判读：
     - 读不到请求内容、但 `state` 为 `requires_action`：只读模式可以提示「电脑上在等你批准」，但不能代答。
     - 读不到、`state` 也不变：只读模式连这条提示都给不出。
3. **Codex 的终端会话能不能被第二个客户端以平等身份接入**
   - 要测：先 `codex app-server daemon start`，再在终端打开普通 `codex`，看它是否接上守护进程；第二个客户端经守护进程的 Unix 套接字 `thread/resume` 同一线程后，能否收到审批、两端谁先答谁生效、另一端是否收到 `serverRequest/resolved` 并让界面里的提示消失。
   - 怎么测：
     1. 守护进程启动后，查询 `thread/loaded/list`，确认 TUI 的线程在列。
     2. 在 TUI 里触发一次命令审批。
     3. 分别试两种顺序：第二客户端先答、终端先答。
   - 结论判读：
     - 两端都收到审批、先答者生效、另一端收到 resolved：Codex 接入应直连 App Server，作为 Relay 的 Codex 插件主路线。
     - TUI 没接上守护进程：需要用户改用 `codex --remote` 启动，这会改变用户习惯，要回找用户。
     - 只有一端能答：先答先得要由 Relay 自己补。
4. **codex-acp 对终端持有的 Codex 线程执行 `session/resume`**
   - 要测：会不会报 `thread_active_writer`。
   - 怎么测：用第 3 条的环境，从 ACP 客户端对同一线程执行 `session/resume`。
   - 结论判读：
     - 报 `thread_active_writer`：坐实「codex-acp 只能接它自己的线程」。
     - 成功：需要核对是否真的共享了同一个运行实例，而不是第二个副本。
5. **claude-agent-acp 在 v2 下回合进行中收到 `session/prompt` 的行为**
   - 要测：插话在什么时刻插入、`messageId` 回执和 `user_message` 的先后、有没有任何「已排队」信号。
   - 怎么测：发一个会连续调用多个工具的长提示，在第一个工具运行时再发一条；记录 `state_update`、`user_message`、应答和工具调用的时间线；与票 01（Claude Code 忙时输入与停止调研）测到的终端原生排队对照。
   - 结论判读：
     - 回执只在下一个工具边界出现、之前没有任何信号：ACP 适配插件只能给出「已插入」，「已排队」一层停在待核对。
     - 有私有信号：可以作为 ACP 适配插件的增强。
6. **v2 的 `idempotencyKey` 在适配器重启后是否仍然有效**
   - 要测：同一个键重试时能否拿回原来的 `messageId`、不重复插入。
   - 怎么测：
     1. 带键发出提示，在应答到达前杀掉适配器进程。
     2. 重启适配器，`initialize` → `session/resume`（加 `replayFrom: start`）。
     3. 用同一个键重发。
     4. 比对回放里的消息条数和返回的 `messageId`。
   - 结论判读：
     - 返回原 `messageId`、没有重复：ACP 适配插件可以用它把「待核对」自动收敛成「已插入」。
     - 出现重复：必须停在待核对、交给人决定，与 Relay 的默认规则一致。
