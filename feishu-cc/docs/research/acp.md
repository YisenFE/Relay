# ACP（Agent Client Protocol）对 feishu-cc 的参考价值

- 日期：2026-12-05。起因：用户问“zed 好像有一个 adp 协议有参考价值吗”，按 Zed 发起的 ACP 理解。
- ACP 的同名项目不是这个：IBM 的 Agent Communication Protocol 已并入 A2A（Google 发起的 agent 之间互相调用的协议），讲的是 agent 之间互相调用，与本项目无关。
- 一手来源：
  - 协议仓库 <https://github.com/agentclientprotocol/agent-client-protocol> 的 `docs/` 目录，用 `gh api` 读取，下文写文件路径；
  - 各桥接项目的 README 和源码。
- 证据标记：[文档] 协议官方文档；[README] 项目说明；[已读源码] 读过代码；[已测试] feishu-cc 本机实测；[推断] 由前几类证据推出。

## 1. 结论

1. **不能替代 mod 加转录文件这条主线**。ACP 由客户端自己拉起 agent 子进程，接不上终端里已经开着的 Claude Code 会话。
2. **可以借它的概念定“agent 适配接口”**（见 `../requirements.md` 第 11 节）。只用于“和 agent 打交道”这一层，不拿它当 feishu-cc 的内部总线。
3. **以后接第二个 agent 时是捷径**。“从飞书新开会话”这一类，写一个通用 ACP 客户端适配插件，就能覆盖官方列表里的 50 多个条目。
4. **v2 预览里有三条可靠性设计正好对上我们的难点**：幂等提交、忙时排队、补发完毕标记。只借思路，不依赖预览版。

## 2. ACP 是什么 [文档]

- **通信方式**：JSON-RPC（用 JSON 收发请求和通知的远程调用格式）。编辑器等客户端按需拉起 agent 子进程，经 stdin/stdout 通信；一条连接可以承载多个会话。见 `docs/get-started/architecture.mdx`，原文 “the editor boots the agent sub-process on demand, and all communication happens over stdin/stdout”。
- **主要方法**：
  - `initialize`：双方声明能力。agent 侧有 `loadSession`、`promptCapabilities`、`mcpCapabilities`，客户端侧有 `fs`、`terminal`。见 `docs/protocol/v1/initialization.mdx`。
  - 会话管理：`session/new`、`session/load`、`session/resume`、`session/list`、`session/close`。
  - 对话：`session/prompt` 发起一轮，`session/update` 流式推更新，`session/cancel` 取消。
  - 权限：`session/request_permission`，由 agent 反过来向客户端请求；文档示例里有 `allow_once`、`reject_once` 两种选项（没核对完整取值）。
- **`session/update` 的种类**（文档示例中出现的）：
  - `agent_message_chunk`、`user_message_chunk`、`tool_call`、`tool_call_update`、`plan`；
  - `usage_update`、`notice`、`compaction_update` 等。
- **工具分类**：`read`、`edit`、`delete`、`move`、`search`、`execute`、`think`、`fetch`、`switch_mode`、`other`。见 `docs/protocol/v1/tool-calls.mdx`。
- **版本**：
  - v1 是稳定版，2026-11-23 发布 `schema-v1.35.0`。
  - v2 于 2026-11-20 进入预览，同日发布 `schema-v2.0.0-beta.4`。见 `docs/announcements/acp-v2-preview.mdx` 和仓库 releases。
- **谁支持**（`docs/get-started/agents.mdx`，表格 55 行）：
  - 原生支持：Gemini CLI `gemini --acp`、GitHub Copilot CLI `copilot --acp --stdio`、OpenCode `opencode acp`、Cursor。
  - 适配器：Claude 是“Claude Agent SDK + claude-agent-acp 适配器”，Codex CLI 是 codex-acp 适配器。

## 3. 为什么接不上终端里已开着的 Claude Code 会话

- 本机 Claude Code 2.1.337 的 `claude --help` 里没有 ACP 相关选项 [已测试]。
- 官方列表里，Claude 一栏走 Claude Agent SDK，也就是由适配器另起一个无头进程 [文档]。没读 claude-agent-acp 的源码，不评价它能列出或载入哪些会话。
- 本机实测过：终端开着时，另起进程续接同一个会话，两边上下文会分叉 [已测试]，见 `local-experiments.md` 和 `README.md` 的对比表第 8 行。
- 所以 ACP 这条路等于“桥接程序自己持有会话”，做不到“任何会话无损接入、两边随时接管” [推断]。

## 4. 可借鉴的设计

### 4.1 适配接口的概念 [文档 + 推断]

| feishu-cc 适配接口要表达的 | ACP 里的对应 |
|---|---|
| 会话的新建、续接、关闭、列表 | `session/new`、`session/resume`、`session/load`、`session/close`、`session/list` |
| 回答文字、工具调用及进度、计划、用量 | `session/update` 的各个种类 |
| 工具分类，用于决定卡片里怎么展示 | 工具分类 `read`、`edit`、`execute` 等 |
| 审批请求和选项 | `session/request_permission` 及其选项 |
| 能力标记，决定飞书里显示哪些操作 | `initialize` 阶段的能力声明 |
| 中断 | `session/cancel` |

ACP 里没有对应物、属于 feishu-cc 自己的有：话题绑定、接管状态、同步进度、去重、空闲提醒。这些不按 ACP 建模。

### 4.2 v2 预览的三条可靠性设计（`docs/announcements/acp-v2-preview.mdx`）[文档]

1. **幂等提交**：`session/prompt` 可带 `idempotencyKey`。客户端没收到响应、重发同一次提交时带同一个键。
   - 对应做法：“送消息进会话”这个核心动作以飞书消息 ID 作键。补拉和飞书补推送来同一条消息时只执行一次（实测补推约在离线 5 分 15 秒后到达，见 `../requirements.md` 第 6.1 节）。
2. **忙时也接受提交**：客户端任何状态都能发提示词，agent 不能只因为忙就拒绝，要么立即插入，要么按收到的顺序稍后插入。
   - 对应做法：Claude 正在跑时飞书来的消息按顺序排队。
3. **补发完毕标记**：`session/resume` 触发的历史补发以 `replay_complete` 结束，标记前收到的都算历史。
   - 对应做法：睡眠醒来补同步时，需要知道什么时候补齐了。

### 4.3 渲染

- 飞书思维链消息接收的是 AG-UI（另一个“agent 到界面”的事件协议）风格的事件，已实测可用，见 `../requirements.md` 第 6.1 节。
- ACP 客户端目录里有现成的“ACP 转 AG-UI”连接器（namanrajpal/acp-to-agui）。以后把非 Claude agent 的过程渲染成思维链消息时可以参考 [只看到目录条目]。

## 5. ACP 生态里的飞书桥接

`docs/get-started/clients.mdx` 的 Messaging 一节列了 4 个支持飞书的项目：

| 项目 | 情况 | 能否接上终端里已开着的会话 |
|---|---|---|
| chenhg5/cc-connect（16,583 星，Go） | 已在 `prior-art.md` 第 2.2 节详细调研：常驻 `claude --input-format stream-json --output-format stream-json --permission-prompt-tool …`，`--resume` 续接已结束的会话（`agent/claudecode/session.go`）[已读源码]。仓库里没有许可证文件，只能参考设计，不能拷代码 | 否，维护者在 #1157 里明说 [README] |
| jazzenchen/VibeAround（540 星，Rust，MIT） | 只对它自己启动的 agent 有效；“接力”是生成一个 `/pickup` 命令，在飞书里续接当前会话 [README] | 否，属于事后续接 [推断] |
| 4t145/lark-acp（12 星，TypeScript，WIP） | `lark-acp proxy -- <agent 命令>`，由它拉起 ACP agent，用飞书卡片展示过程 [README] | 否 [推断] |
| yoqu/gonggong-space（共工空间，29 星） | 团队协作平台：Claude Code、Codex 经 ACP 接入，群里 @ Bot 派活 [README] | 否 [推断] |

这 4 个都属于 `prior-art.md` 分类里的“桥接程序自己持有会话”或“事后续接”。“终端里随便开的会话两边实时同步、随时互相接管”仍是 feishu-cc 独有的部分 [推断]。

## 6. 对实现的建议（用户已确认，2026-12-05；见 `../requirements.md` 第 11.1 节）

- **现在**：
  - 适配接口按第 4.1 节的概念划分和命名；
  - 把第 4.2 节三条设计吸收进核心的“送消息进会话”动作和补同步流程；
  - 不实现 ACP 协议本身，不引入 ACP 依赖。
- **接第二个 agent 时**：
  - “从飞书新开会话”优先写一个通用 ACP 客户端适配插件，以届时的稳定版为准；
  - 能否接上终端里已开着的会话，仍按各家能力单独调研。
