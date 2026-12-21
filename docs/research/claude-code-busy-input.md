# Claude Code 忙时输入与停止

- **日期**：2026-12-21
- **对应票**：`docs/wayfinder/relay-plan/tickets/01-research-claude-code-busy-input.md`（调研票，只读）
- **调研对象与版本**
  - 本机 Claude Code：`claude --version` 输出 `2.1.353 (Claude Code)`。可执行文件在 `~/.local/share/claude/versions/bundles/2.1.353@aa46899d581d.13b0a787/claude.app/Contents/MacOS/claude`（arm64）。
  - mods 类型声明：本机 2.1.353 进程写出的 `claude-code.d.ts`，首行是 `// Written by Claude Code 2.1.353.`，下文记作 `<T353>`。
    - 路径：`/private/tmp/claude-501/bundled-skills/2.1.353/50d90827eb12d5fe64f61f747ff8eefe/plugin-authoring/types/claude-code.d.ts`。
    - 它在进程临时目录里，重启后会消失，所以关键注释原文都摘进了本文。
    - 下文引用的 `PromptSubmitArgs`、`'session.stop'` 和 `$.turn` 三段，与 GitHub `anthropics/claude-code` main 分支的 `mods/types/claude-code.d.ts`（提交 `1f121d9c`，2026-12-21）逐字相同。
  - Agent SDK：`@anthropic-ai/claude-agent-sdk` 0.3.353，解包在 `/private/tmp/claude-501/s/845861971561/scratchpad/sdk-pkg/x/package`，下文记作 `<SDK>`。
    - 它的 `manifest.json` 写的 CLI 是 `2.1.353`，commit `c527e08953da…`，构建时间 2026-12-18T06:45:32Z。这个 commit 属于 SDK 包自带的 CLI。
    - 本机二进制的 sha256 是 `00af0782…`，清单里 darwin-arm64 的校验和是 `c4b5965d…`，两者不同（文件大小相同），所以不能认定是同一构建。
  - 官方文档：code.claude.com 各页的 `.md` 原文，2026-12-21 抓取。changelog 最新一版是 2.1.353（2026-12-18），所以文档描述的版本和本机一致。
  - 旧项目实测：用户的 feishu-cc 仓库，下文记作 `<FCC>`，即 `/Users/bytedance/Developer/personal/simples/feishu-cc`。
- **来源标签**
  - **[一手文档]**：官方文档页、官方 changelog，以及厂商随产品发布的类型声明注释（`<T353>`、`<SDK>/sdk.d.ts`）。类型注释是厂商对行为的声明，不是运行结果。
  - **[读代码]**：读本机安装包或 SDK 包的代码与声明结构得出。例如某方法只在运行时代码里有、某字段标了 `@internal`、全文检索找不到某种 API。
  - **[推断]**：由上面两类推出，没有运行验证。
  - **[旧实测]**：转引 feishu-cc 的实测记录，每处写明日期、版本和条件。原始证据目录已被清理，无法复核。
- 未实测的结论一律标「待验证 Tn」。Tn 是文末「待实测清单」的第 n 条。
- **本次做了什么、没做什么**
  - 没有启动任何 Claude Code 会话，没有运行 `claude -p`，没有建后台会话，没有改信任或配置。
  - 为了拿到本机版本的 mods 类型声明，在调研会话里加载过一次内置的 plugin-authoring 技能，它会把类型写进进程临时目录。加载时引擎在 `~/.claude-ng2/dev-mods/` 下建了一个空目录 `0eddc10e-4894-42e7-a1f7-524eff150126`。我没往里写文件，也没删除它。
- **缩写**
  - **mod**：跑在 Claude Code 进程里的插件，经 `$` 接口调用引擎（官方叫 Mods）。
  - **SDK**：Claude Agent SDK，以子进程驱动 Claude Code 的官方库。
  - **RC**：Remote Control，官方「用手机或网页续用本机会话」的功能。
  - **PTY**：伪终端，程序用它模拟人在终端里按键。
  - **JSONL**：每行一个 JSON 的转录文件格式。
  - **MCP**：Model Context Protocol，Claude Code 接外部工具的协议。
  - **bypass**：跳过权限确认的权限模式。
  - **ACP**：Agent Client Protocol，Zed 牵头的编辑器与 Agent 之间的开放协议。
  - **CLI**：Claude Code 的命令行程序本身，SDK 以子进程方式运行它。
  - **stream-json**：CLI 以每行一个 JSON 收发消息和控制请求的输入输出格式，SDK 就是用它驱动 CLI 的。
  - **auto 模式**：由分类器代替人批准工具调用的权限模式。
  - **skill**：技能，Claude Code 按需加载的一包说明和脚本。
  - **haiku**：Anthropic 的小型模型，测试时用它省钱省时。
  - **GLOSSARY**：Relay 仓库根目录的术语表 `GLOSSARY.md`。
  - **Monitor**：盯住一条命令的输出、按行回报事件的内置工具。
  - **uuid**：通用唯一标识符，这里指 SDK 给每条用户消息带的 ID。
  - **d.ts**：TypeScript 的类型声明文件。
  - **tool_use / tool_result**：对话里一次工具调用的请求条目和结果条目。
  - **tmux**：终端复用程序，可以从外部往一个终端会话里发按键。
  - **SIGTERM**：请进程退出的系统信号。
  - **Bedrock、Vertex、Foundry**：经 AWS、Google Cloud、Microsoft Azure 调用模型的部署方式，下文统称第三方云。
  - **PR**：pull request，代码仓库里的合并请求。

## 0. 结论先行

### 0.1 五个问题的回答

**1. 终端里正常回车，消息什么时候进入**

- **不打断**：消息进队列，列在对话里，Claude 开始处理之前一直显示为灰色。[一手文档] interactive-mode「Queue messages while Claude works」
- **进入时机**：Claude 正在执行工具调用时，等这批调用结束，在**同一回合**里交给 Claude，也就是「下一步插入」。回合结束时还在排队的消息，不用再按键，按输入顺序发出。[一手文档] 同页「When Claude Code sends what you queued」
  - 纯生成文字、后面不再调工具时，没有可插入的间隙，要等回合结束作为新一轮进入。[推断] 待验证 T2
- **斜杠命令和 `!` 命令**：等回合结束，逐条执行。`/model`、`/effort`、`/fast`、`/status` 等少数命令不排队，立即执行。[一手文档] 同上
- **多条怎么合并**：回合结束后，多条排队消息合进一轮发出。changelog 2.1.78 修过「排队提示拼接时缺换行」，2.1.299 提到「merged into one turn」。[一手文档] 待验证 T3
  - 工具间隙一次带进几条、怎么拼，文档没写。待验证 T3
- **能否撤回**：在输入框第一行按 ↑，把**全部**排队消息和命令一次取回输入框，逐行放在已有草稿前面。[一手文档] 同页「Take back what you queued」
  - 文档只写了整批取回，没写逐条撤回的办法，所以终端里大概不能只撤一条。[推断]
  - Esc 在某些时刻也会把排队或刚发出的消息拉回输入框，见第 3 条。待验证 T9
- **`Ctrl+X Enter`**（`chat:queueSubmit`）只是给钩子打一个「愿意等」的标记。引擎对它和普通回车一样排队。[一手文档] `<T353>` `PromptSubmitInput.wait`；待验证 T4

**2. 原生的「立即送达」：有**

- 按键是 `Ctrl+Enter` 或 `Ctrl+X Ctrl+S`，动作名 `chat:sendNow`，2.1.275 起提供。[一手文档] interactive-mode、keybindings「Chat actions」
- **提交范围**：全部排队消息，连同终端里还没发出的草稿（草稿排在它们后面）。[一手文档]
- **对当前回合的效果**（2.1.281 起，取决于 Claude 当时在做什么）：
  - 在跑 shell 命令、子代理或其他能转后台的工作：这些工作转后台继续跑，Claude 在同一回合读到消息。
  - 只在写回复，或在跑不能转后台的工作：中断本轮，随即发送。
  - 排队项前面有 `!` 命令：也会中断。
  - 2.1.281 之前一律中断。[一手文档]
- **它不算「停止」**：不触发 `Interrupt` 钩子，也不触发 mod 的 `session.stop` 事件。[一手文档] hooks「Interrupt」；`<T353>` `'session.stop'`
  - 由此推出它不会锁住插件输入。[推断] 待验证 T6
- **终端兼容**：不报告扩展按键的终端里，`Ctrl+Enter` 等于普通回车，只有 `Ctrl+X Ctrl+S` 到处可用。shell 模式下这个键只排队。[一手文档]

**3. 暂停、Esc 之后的状态、后台任务**

- **暂停**：主对话的回合没有原生暂停或恢复，「Claude Code 原生没有暂停」对回合**成立**。交互文档的快捷键表和 keybindings 动作表里只有 Esc、`Ctrl+C` 中断，没有暂停动作。[一手文档]
  - 名字里带「暂停」的只有四样，都不是回合暂停：
    - `/workflows` 里按 `p`，暂停或恢复工作流运行；
    - 用量上限时系统自己等待、到点自动继续，Esc 取消；
    - `Ctrl+Z` 把整个进程挂起到 shell，属于 Unix 作业控制；
    - `PreToolUse` 钩子返回 `defer`，只在 `-p` 和 SDK 里把一次工具调用挂起，交互终端里不生效。
  - [一手文档] workflows「Watch the run」、interactive-mode「Wait for a usage limit to reset」、hooks「Defer a tool call for later」
- **Esc 之后**：
  - 本轮结束，正在跑的工具调用被取消，已经做完的工作保留，Claude 等下一条指令。草稿不提交。[一手文档] how-claude-code-works「Interrupt and steer」、interactive-mode
  - 已排队的消息怎么处理，两份一手来源说法不一，本机哪种成立待验证 T9：
    - 文档：Claude Code 保留排队项并随即发出。[一手文档] interactive-mode；changelog 2.1.333、2.1.239、2.1.133 的修复说明也是这个意思
    - changelog 里另有 Esc 把排队或刚发出的消息拉回输入框的说法：2.1.326「Up and Esc moving … queued messages into the prompt box」、2.1.295「pulled back into the prompt with `↑` or `Esc`」、2.1.336「a prompt you took back with Esc」、2.1.280「pressing Esc to edit it」、2.1.234「Esc while selecting a queued message」。[一手文档] 可能只在特定时刻发生，例如刚发出还没开始处理、`←` 正在把会话转后台、正在看子代理。[推断]
  - 会话在 Esc 后 59–105 ms 变空闲，`turn.complete` 的 `reason` 是 `aborted`（11/11）。[旧实测] 2026-12-18，2.1.353
  - 之后插件发起的新工作一律被拒，原文 `the session was stopped and nobody has sent input since`，直到本人再输入；插件已排队的提示被丢弃。[一手文档] mods api「Calls and background work after the user interrupts a turn」；[旧实测] 11/11
- **后台任务**：
  - 后台子代理不会因 Esc 停下（2.1.47 起），要按 `Ctrl+X Ctrl+K` 才停。[一手文档] changelog、interactive-mode
  - 已经在后台的 shell：文档只说它在「final response」之后继续运行；Esc 之后也继续跑属于推断。待验证 T8
  - 被 send now 转到后台的命令：之后再按 Esc 或 Stop 会结束它（2.1.336、2.1.345 修复）。[一手文档] changelog
  - Esc 那一刻正在前台跑的 Bash：文档说「canceled」，进程是被杀还是转后台，2.1.353 上没人测过。待验证 T7

**4. SDK 和 mod 分别能触发什么**

- **SDK 流式输入**：`streamInput()`，或把异步生成器作为 `prompt`。
  - `SDKUserMessage.priority` 有三档：[一手文档] agent-sdk/typescript「SDKUserMessage」
    - `'next'`（缺省）：工具结束后同回合读到，约等于终端回车；
    - `'later'`：等本轮结束，作为新一轮；
    - `'now'`，加 `uuid` 和 `origin: { kind: "human" }`（2.1.286 起）：能转后台的工作转后台、同回合读到，否则中断再读。约等于终端 send now 的单条版；
    - `'now'` 不带这个 origin：中断本轮，下一轮读到。
  - `interrupt()`：约等于终端 Esc，属于 Stop（钩子里 `source: user`、`via: client`）。回执 `still_queued` 列出中断后仍会运行的排队消息。[一手文档]
    - 不声明 `perTaskStopAffordance` 时，interrupt 会**杀掉后台任务**，这一点和终端 Esc 不同。[一手文档] `<SDK>/sdk.d.ts` `Options.perTaskStopAffordance`
  - 按 uuid 撤回排队消息：走控制请求 `cancel_async_message`。公开的 `Query` 上没有对应方法，运行时代码里有一个没声明的 `cancelAsyncMessage`。[一手文档] + [读代码]
  - `backgroundTasks()` 约等于 Ctrl+B。[一手文档]
- **mod**：
  - `$.prompt.submit` 默认等会话空闲再开新一轮，在该回合开始时 resolve。[一手文档] mods api「Start a turn from a background job」
  - `wait: false`（2.1.333 起）：进入正在跑的回合的下一步，即当前工具调用之后。注释原文：「It interrupts nothing」，进入时 resolve，并且「speaks for no person, `asUser` or not」，不能和 `consent` 同用。[一手文档] `<T353>` `PromptSubmitArgs.wait`
  - `$.turn.abort({ turnId })`：结束本轮，「no interruption marker」。它不算 Stop，不锁插件输入。[一手文档] `<T353>` `$.turn.abort`、`'session.stop'`；[旧实测] 2.1.353，abort 之后扣着的下一句照常执行
    - 实测中正在跑的 Bash 没被杀，而是转后台；它跑完后，Claude Code 自己开一轮处理。[旧实测] 2026-12-18，2.1.353；[读代码] `backgroundedByTurnAbort`
  - mod 没有 send now，没有 Ctrl+B，不能撤回已提交的提示，也没有真正的 Stop 调用。[读代码] `<T353>` 全文检索
- **是否与终端等价**：见 0.2 的矩阵。
  - SDK 三档在文档层面与终端逐一对应。
  - mod 只对得上「等本轮结束」和「下一步插入」两种时机，而且两者的来源都是插件，不是本人。

**5. Relay 的「立即送达」能否与终端原生等价**

- **终端里自己打开的会话（经 mod 接入）：做不成等价。**[读代码] + [一手文档] 三个原因：
  - mod 没有「把运行中的工作转后台、在同一回合送达」的公开调用；
  - 原生 send now 会连带提交终端草稿和终端自己的排队项，Relay 本来就不能这样做；
  - mod 送达的话来源是插件，`wait: false` 时注释还明说「不代表任何人」。
- **最接近、能诚实标注的两种做法**（文案交票 10「「立即送达」能否与终端原生等价」定）：
  - **a. 「下一步送达，不打断」**：`$.prompt.submit({ text, asUser: true, wait: false })`。
    - 当前工具调用结束后，在同一回合进入。[一手文档]
    - 纯文字生成时要等下一轮。注释只说「may wait to start the next turn」，什么情况下会等属于推断。[推断]
    - 调用 resolve 就是「已进入回合」的证据。
    - 缺口：不算本人发话，具体后果待验证 T11。
  - **b. 「打断本轮，作为新一轮发送」**：先 `$.turn.abort`，再 `$.prompt.submit({ text, asUser: true })`。
    - 只有 Claude 在纯写文字时，效果才和原生 send now 一样。
    - 正在跑工具时，原生是同回合读到，这里是新一轮。而且正在跑的 Bash 转后台，跑完会自己开一轮。[旧实测]
    - 子代理、MCP 工具、网页抓取是被停下还是转后台，不知道。待验证 T10
- **经 SDK 启动的会话**：按文档可以做成等价，用 `priority: 'now'`、`uuid` 和 `origin: { kind: 'human' }`。[一手文档] 待验证 T13
- **官方客户端**也有逐条的 Send now：VS Code 新界面的排队消息有（2.1.334），RC 的等待中消息也有（2.1.334 的修复说明提到）。[一手文档] changelog
  - 它们和 SDK `'now'` 的对应关系是推断。Relay 单条消息上的按钮，只可能对齐这种逐条行为；终端的 `chat:sendNow` 是整队连草稿一起发，Relay 不该对齐。

### 0.2 等价性矩阵

| 行为 | 终端按键，来源 `composer` | mod `$`，来源 `plugin` | SDK 流式输入，可标 `human` |
|---|---|---|---|
| 下一步插入：同回合，工具结束后 | 回车 [一手文档] | `wait: false`，不代表本人 [一手文档] | `'next'` 或缺省 [一手文档] |
| 等本轮结束，新开一轮 | 消息没有这一档；命令和 `!` 命令自动如此 [一手文档] | 默认 `submit` [一手文档] | `'later'` [一手文档] |
| 立即送达：转后台，同回合读到 | `chat:sendNow`，连同全部排队项和草稿 [一手文档] | 无 [读代码] | `'now'` + `uuid` + `human`，单条 [一手文档] |
| 中断并发送：下一轮读到 | `chat:sendNow` 在纯写文字时 [一手文档] | `turn.abort` + `submit`，不算 Stop [一手文档] + [旧实测] | `'now'` 不带 `human` [一手文档] |
| 停止（Stop） | Esc 或 `Ctrl+C`，之后锁插件输入 [一手文档] + [旧实测]；排队项是随即发出还是被拉回输入框，待验证 T9 | 无真正的 Stop，只能观察 `session.stop` [读代码] | `interrupt()`，默认杀后台任务；直接写控制协议可带 `cancel_queued` 一并清掉队列 [一手文档] |
| 撤回单条 | ↑ 一次取回全部 [一手文档]；逐条没有写明 [推断]；Esc 某些时刻也会取回，待验证 T9 | 不能 [读代码] | `cancel_async_message`，回答有歧义 [一手文档] |
| 暂停、恢复回合 | 无 [一手文档] | 无 [读代码] | 无；`defer` 只能停在工具调用处 [一手文档] |

即使时机一致，来源也不同，这本身就是一条不等价：[一手文档] `<T353>` `PromptOrigin`；agent-sdk/typescript「SDKMessageOrigin」

- 终端是 `composer`，即本人在终端上的动作。
- mod 是 `plugin`。`asUser` 只改变模型读到的形式，钩子和来源闸门仍认作插件。
- SDK 可以标成 `human`。

### 0.3 对 Relay 的含义

1. **「立即送达」按钮**
   - 终端会话上不能写成「与电脑相同」，要按 0.1 第 5 条的两种行为分别命名、分开提供。
   - SDK 会话上，T13 通过后可以提供「立即送达」。
   - 排队消息上的「立即送达」：SDK 有两条路。一是追加一条 `'now'`，看它会不会把前面排队的一起带进来（待验证 T13 顺序用例）。二是先用 `cancel_async_message` 撤回，再以 `'now'` 重发。第二条路上，撤回回答 `cancelled: false` 有四种含义：已出队；只打了待撤标记；属于合并批次里的非代表项，撤回不生效；属于合并批次的代表项，整批被丢。一律记「待核对」，用 `user_message_uuids` 对账，不能据此自动重发。[一手文档] `<SDK>/sdk.d.ts` `SDKControlInterruptResponse.still_queued` 注释
2. **撤回**
   - mod 交出去的提示收不回。[读代码]
   - 手机消息应先扣在电脑端常驻进程里，等会话空闲、或本人选定送达方式时才提交。旧项目就是这样做的。[旧实测]；`<FCC>/packages/mod/src/hooks.ts` `hostOf`
   - 终端用户按 ↑ 或 Esc 会不会把 Relay 提交的排队项拉进终端草稿，目前不知道。待验证 T5
3. **不要用按键注入**，即经 PTY 或 tmux 发 `Ctrl+X Ctrl+S`、Esc：
   - send now 会连带提交终端草稿；
   - 连按两次 Esc 会清掉草稿，或打开回退菜单；[一手文档] interactive-mode「`Esc` + `Esc`」
   - 两者都违反「不污染终端草稿」。
4. **送达分层**：每一层能拿到什么证据见 §6。拿不到证据的格子停在「待核对」。
5. 有两条发现可能推翻上游决定，见 0.4。

### 0.4 可能推翻上游决定的发现

**发现 1：GLOSSARY 对「停止」的定义，在三种接入面上都不能无条件成立。**

GLOSSARY 原文：「Agent 不会自行恢复，要本人再发话才继续」。

- 原始证据（[旧实测] 2.1.353，插件中断）：「这个后台命令跑完时，Claude Code 往会话里排一条 `<task-notification>`，会话空闲时自己开一个回合处理它」。出处 `<FCC>/docs/research/m6-abort-and-queue-head.md` §1.5。
- 原生 Esc：按文档，已排队的消息随即发出，Agent 紧接着开下一轮。这些话是本人先前发的，但按下停止之后 Agent 并没有停住。[一手文档] changelog 另有 Esc 把排队消息拉回输入框的说法，见 0.1 第 3 条，待验证 T9。
  - 后台任务的报告在 Stop 之后不该重启工作。2.1.353 刚为 Bedrock、Vertex、Foundry 和关闭遥测的情形修了这一点。[一手文档] changelog 2.1.353
  - 本机是否如此，待验证 T8。
- SDK `interrupt()`：排队消息照样会运行（`still_queued`），除非先撤回。[一手文档]
- 选项：
  - (a) 改定义：「中断当前回合；已排队的话、后台任务完成的报告仍可能开新一轮，界面逐项列出」。
  - (b) 保留定义，让 Relay 的停止来兑现：先撤回 Relay 自己扣着的话和 SDK 里排队的话，再中断，并列出仍在跑的后台任务。在做不到的接入面上，把「已停止 · 发一句继续」改成如实描述。
    - SDK 面上有现成的做法：直接写控制协议，发带 `cancel_queued: true` 的 `interrupt`。注释原文：「A Stop-means-stop-everything client (a remote UI's Stop button) sets this true so one round-trip halts the session; a wrapper that wants per-uuid control leaves it false and follows up with cancel_async_message」。队列里没有 uuid 的任务通知也会一并出队，只有「任务已停下或已暂停」这类被动通知留在队列里。[一手文档] `<SDK>/sdk.d.ts` `SDKControlInterruptRequest.cancel_queued`
    - 公开的 `interrupt()` 不发这个字段。中断之后才完成的后台任务还会不会开新一轮，待验证 T13。
  - (c) 在 mod 接入面上不提供停止。
  - 由票 10 和 GLOSSARY 的维护者决定。

**发现 2：终端里按过 Esc 之后，经 mod 发来的手机消息会被拒，直到电脑上有人再输入。**

- 原始证据（[旧实测] 2.1.353，11/11）：`{"outcome":"dropped","reason":"the session was stopped and nobody has sent input since"}`。出处同上 §2。
- 这是「人在外面用手机接着发话」的一个缺口：电脑端的停止会锁住手机。
- mod 能从 `session.stop` 事件的 `via: 'terminal'` 知道发生了什么，可以如实提示。[一手文档] `<T353>` `SessionStopInput`
- 选项：
  - (a) 接受缺口，手机端提示「电脑端停止了本轮，要在电脑上再发一句才能继续」；
  - (b) 换一个不受这道闸门限制的接入面：SDK 会话里，SDK 主程序发的消息本身就算下一次输入（[一手文档] mods api「Calls refused in `claude -p` runs and Agent SDK sessions」）；RC 的消息来源是 `bridge`，是否算本人输入属于推断。由票 09「Claude Code 接入方式」决定；
  - (c) 靠使用约定，比如出门前不在终端按 Esc。不推荐，因为要靠人记。

## 1. 证据：终端忙时回车

**原文**（[一手文档] https://code.claude.com/docs/en/interactive-mode 「When Claude Code sends what you queued」）：

> Messages: if you queue a message while Claude is running tool calls, Claude Code passes it to Claude as soon as those tool calls finish, within the same turn. When the turn ends with messages still queued, they go out without another key press, in the order you typed them
>
> Commands and shell commands: Claude Code holds them until the turn ends, then runs them one at a time, keeping the order you queued them in

- 另一页的说法相同：「If Claude is running tool calls, it reads the message as soon as those calls finish, within the same turn, and adjusts before its next step」。[一手文档] how-claude-code-works「Interrupt and steer」
- 这一能力从 2.1.0 起就有：「You can now send messages to Claude while it works to steer Claude in real-time」。[一手文档] changelog 2.1.0

**纯文字生成时**

- 文档只说了「running tool calls」的情形。
- 回合正文生成中、之后不再调工具时，按「回合结束后仍在排队就发出」这一条，消息要等回合结束才作为新一轮进入。[推断] 待验证 T2

**会立即执行、不排队的命令**

- 原文：「Claude Code runs some commands as soon as you send them instead of queueing them, among them `/model`, `/effort`, and `/fast`」，`/status` 也是。[一手文档] 同页；changelog 2.1.83
- agent view（`claude agents` 的会话总览）里的回复：忙时进入目标会话的消息队列；`/stop` 是例外，立即停止会话。[一手文档] agent-view「peek and reply」；changelog 2.1.287

**`chat:queueSubmit`（`Ctrl+X Enter`）**

- keybindings 页的描述：「Submit the message, marked to wait its turn: while Claude is working, Claude Code queues it and never interrupts the turn」。[一手文档]
- 类型声明说清了它和普通回车在引擎层没有差别。[一手文档] `<T353>` `PromptSubmitInput.wait`，原文：

  > Whether the user asked the prompt to wait its turn (`chat:queueSubmit`, `ctrl+x enter` by default): true for that submission, false otherwise. The engine queues every prompt typed mid-turn either way; the flag is for hooks, so one that cancels the running turn on a plain Enter can leave a waiting prompt alone. False for a prompt a plugin submitted.

- 待验证 T4。

**合并**

- 回合结束后的多条排队消息会合进一轮：
  - 2.1.78「Fixed queued prompts being concatenated without a newline separator」；
  - 2.1.299「…running together without a line break when merged into one turn」；
  - 2.1.330「two queued prompts, or stacked skills, ran together right after a turn」。
  - [一手文档] changelog
- SDK 文档也说「When you send several messages close together, Claude Code can merge them into one turn」。[一手文档] agent-sdk/typescript「`user_message_uuid`」
- 工具间隙里多条消息怎么进入，没有文字说明。SDK 类型提到折叠进运行中回合的消息以 `queued_command` 附件的形式出现在转录里。[一手文档] `<SDK>/sdk.d.ts` `SDKControlInterruptRequest.cancel_queued` 注释；changelog 2.1.19
- 待验证 T3。

**撤回**（[一手文档] interactive-mode「Take back what you queued」）：

> Press `Up` from the first line of the input box to take back the queued messages and commands. Claude Code removes them from the queue and puts them in the input box, one per line, ahead of any text you had typed. Edit the text and press `Enter` to queue it again as one entry, or clear the input box to drop it.

- 排队的 `!` 命令，只有在输入框为空、且没有其他排队项时才会被取回。
- 文档没写终端里怎么逐条删除，所以大概没有。[推断]
- VS Code 新界面有逐条的 Remove、Edit、Send now（2.1.334），云会话可以逐条取回（2.1.269）。[一手文档] changelog

**显示**

- 已发出但模型尚未开始处理的消息显示为灰色（2.1.275 起）。
- 排队项显示在 spinner（工作中的转动提示）上方（2.1.281 起）。
- [一手文档] interactive-mode；changelog 2.1.275、2.1.281

## 2. 证据：原生「立即送达」

**按键与范围**（[一手文档] interactive-mode）：

> To send what you queued without waiting, press `Ctrl+Enter`. Your queued messages go out right away, with your draft queued behind them if you had typed one.

- keybindings 页对 `chat:sendNow` 的描述：「Send your queued messages, and your draft with them, right away… When nothing is running, the key submits the draft」。[一手文档] keybindings「Chat actions」

**对回合的效果**（[一手文档] interactive-mode）：

> If you queued a `!` shell command ahead of your messages, the key interrupts the turn. Otherwise, what happens to the turn depends on what Claude is doing when you press the key:
>
> - Running shell commands, subagents, or other work that can move to the background: that work moves to the background and keeps running, and Claude reads your messages in the same turn
> - Only writing a response, or running something that can't move to the background: Claude Code interrupts the turn and sends your messages next. Before v2.1.281, the key interrupted the turn in both cases

**演变**（[一手文档] changelog）：

| 版本 | 变化 |
|---|---|
| 2.1.275 | 加入，当时会「interrupts the current turn and sends all queued messages at once」 |
| 2.1.281 | 改为把正在运行的工具转后台，而不是取消回合 |
| 2.1.286 | skill 自己的 shell 命令也转后台；子代理视图里会把子代理正在跑的命令转后台 |
| 2.1.309 | 修复回复开始之前按下只排队、不立即发送的问题 |
| 2.1.312 | 全屏模式下，点击排队消息下方的「to send now」提示，等同于按键 |
| 2.1.336、2.1.345 | 修复「Send now 转后台的命令在随后 Stop 或 Esc 时没被结束」 |
| 2.1.347 | 修复「Send now 有时停掉子代理而不是转后台」 |

**它不是 Stop**

- `Interrupt` 钩子原文：「The hook doesn't run … when you interrupt the turn by sending queued messages with `Ctrl+Enter`」。[一手文档] hooks「Interrupt」
- mod 的 `session.stop` 事件原文：「Never for send now, a priority message, `$.turn.abort` or a denied permission」。[一手文档] `<T353>` `'session.stop'`
- 由此推出：send now 之后不会出现插件闸门。[推断] 待验证 T6

**转后台的标记**

- 本机类型里，Bash 工具输出带下列字段，标明「为什么转后台」，后三个标了 `@internal`。[读代码] `<T353>` 内置工具输出类型的 `Bash`：

  ```
  backgroundedByUser?: boolean            // True if the user manually backgrounded the command with Ctrl+B
  backgroundedByTurnAbort?: boolean       // @internal True if a plugin's turn abort moved the running command to the background
  backgroundedByPlugin?: true             // @internal True if a plugin moved the running command to the background and the turn went on
  backgroundedToDeliverMessage?: boolean  // @internal True if the command was moved to the background so a message queued for the model could reach it
  ```

- 实测时可以用这几个字段区分 send now、插件中断和 Ctrl+B。
- `backgroundedByPlugin` 说明引擎内部有「插件把命令转后台、回合继续」的路径，但 2.1.353 的 `$` 上找不到公开调用，见 §5.4。

**官方客户端的逐条 Send now**（[一手文档] changelog）：

- 2.1.334：VS Code「Added Remove, Edit and Send now for queued messages in the new look」；RC「Fixed Send now on a waiting message ending background subagents in sessions started with `claude remote-control`」。
- 2.1.319：云会话的 Send now 不再结束后台代理。
- 2.1.321：RC 有「Queue for later」，修过它「reaching Claude in the middle of the running turn」。
- 由此推出：官方手机端对每条消息至少有「默认（下一步插入）」「Queue for later」「Send now」三种处理。[推断]
- SDK 的 `bridge` 导出会把 claude.ai 发来的 `interrupt`、`background_tasks`、`cancel_async_message`、`update_queued_message` 控制请求转给 CLI。[读代码] `<SDK>/bridge.mjs` 中允许的控制请求子类型集合
- 逐条 Send now 与 SDK 的 `'now'`、`update_queued_message` 之间的对应关系没有文档。[推断]

## 3. 证据：暂停、Esc、后台任务

### 3.1 回合级暂停不存在

[一手文档] interactive-mode「General controls」、keybindings「Available actions」：

- 中断类按键只有 `Esc`（「Interrupt Claude」）和 `Ctrl+C`（「Interrupt, or clear input」），keybindings 里只有 `app:interrupt` 和 `chat:cancel`。
- 带「暂停」或「恢复」的功能如下，都不作用于主对话的回合：

| 功能 | 范围 | 出处 |
|---|---|---|
| `/workflows` 里按 `p`：「Pause or resume the run」 | 只针对工作流（Workflow 工具起的多代理运行）；恢复时按缓存结果重放，「Still running when you stopped: starts over」 | [一手文档] workflows「Watch the run」「Resume a run」 |
| 用量上限自动等待：「Continuing automatically at … · esc to cancel」 | 由系统发起；Esc 取消后不再自动继续 | [一手文档] interactive-mode「Wait for a usage limit to reset」 |
| `Ctrl+Z`：「Suspends the process to your shell; run `fg` to resume」 | 整个进程的作业控制，不是产品级的回合暂停 | [一手文档] interactive-mode |
| `PreToolUse` 钩子 `"defer"`：「lets that calling process pause Claude at a tool call」 | 只在 `-p` 和 SDK 里；原文「If your hook returns `"defer"` for a call in the main conversation of an interactive terminal session, the call goes through the normal permission flow instead」 | [一手文档] hooks「Defer a tool call for later」 |

所以 Relay 用「停止」取代「暂停」与原生能力一致。停止的语义见 0.4。

### 3.2 Esc 之后的会话状态

- **文档**：
  - 「Stop the current response or tool call mid-turn so you can redirect. Claude keeps the work done so far. If you have messages queued, Claude Code sends them next」。[一手文档] interactive-mode「General controls」
  - 「The running tool call is canceled and Claude waits for your next instruction」。[一手文档] how-claude-code-works
  - 「Press `Esc` to interrupt the turn without submitting your draft. Claude Code keeps what you queued and sends it right away」。[一手文档] interactive-mode
  - 反方向的说法：changelog 2.1.0「Fixed Esc key with queued prompts to only move them to input without canceling the running task」、2.1.119「Vim mode: Esc in INSERT no longer pulls a queued message back into the input; press Esc again to interrupt」，以及 0.1 第 3 条列出的 2.1.234–2.1.336 几条。[一手文档] 它们说明 Esc 至少在某些版本、某些时刻会把排队消息拉回输入框而不中断。2.1.353 上什么时候中断、什么时候取回，待验证 T9。
- **权限框上按 Esc 是拒绝，不是 Stop**：原文「On a permission prompt, `Esc` declines the action」。[一手文档]
  - 回合以拒绝结束，触发 `Interrupt` 钩子，`reason` 是 `permission_denied`（原文「A denial ends the turn, including `Esc` at a permission prompt」），但不触发 `session.stop`，也就不锁插件输入。[一手文档] hooks「Interrupt input」；`<T353>` `'session.stop'`
  - 旧项目也测到「只是用 Esc 取消一个权限框不算」停止。[旧实测] 2026-12-05，2.1.337
- **会话状态**：[一手文档] `<T353>` `SessionState.status`，原文：

  > `busy` while a turn or a background agent runs (a background shell alone is `idle`); `waiting` while a prompt waits on the person; else `idle`.

  也就是说，只剩后台 shell 在跑时，会话报 `idle`。
- **旧实测**：2026-12-18，Claude Code 2.1.353，haiku。条件：默认配置目录 `~/.claude`；用户设置原样生效，包括 bypass、用户级 Stop 钩子和公司托管设置；一次性 `claude --bg --plugin-dir` 后台会话，用 Python PTY 执行 `claude attach` 模拟按 Esc；机器 1 分钟负载约 12–15。出处 `<FCC>/docs/research/m6-abort-and-queue-head.md` §2、§3。
  - Esc 后 59–105 ms 会话变空闲；`turn.complete` 晚到，在 Esc 后 79–2637 ms。
  - `reason` 11/11 是 `aborted`，和插件中断相同，适配插件分不出是哪一路。
  - 中断的回合不跑 Stop 钩子。

### 3.3 Stop 之后的插件闸门

[一手文档] https://code.claude.com/docs/en/plugins/mods/api 「Calls and background work after the user interrupts a turn」：

> The reason `the session was stopped and nobody has sent input since` in a result or error means the user stopped a running turn, such as with Esc or **Stop**. After that interruption, calls that start new work in the session are refused until the user's next input, such as a message at the prompt.

被拒或被丢的情形，同页「Work your mod started before the interruption」「What refused calls return」：

- `$.prompt.submit` 返回 `{ drop: 'the session was stopped and nobody has sent input since' }`，不排队。
- 已在队列里的插件提示被丢弃，返回 `{ drop: 'the prompt was removed from the queue before it ran' }`。
- 一次性的定时任务等到下一次输入后再跑；周期任务丢掉这一次。
- 插件起的 Monitor 继续跑，但它发出的事件被丢。
- 插件 `$.tool.call` 起的前台 Bash，如果在下一次输入之前撞到超时，就直接停掉，不转后台。

闸门范围：

- SDK 的 `interrupt()` 同样会触发这道闸门（同页「Calls refused in `claude -p` runs and Agent SDK sessions」）。[一手文档]
- 类型注释原文：「The Stop goes on whatever a hook does, and input it queues is refused until it returns or the person sends input」。[一手文档] `<T353>` `'session.stop'`
- **旧实测**：Esc 时插件扣着的提示 11/11 被拒，扣两句时两句都被拒；在终端打一句回车，闸门解除。出处 `<FCC>/docs/research/m6-abort-and-queue-head.md` §2；条件见 §3.2。

### 3.4 中断时各类工作的去向

| 情形 | 去向 | 来源 |
|---|---|---|
| 终端 Esc 时正在前台跑的 Bash | 文档：「The running tool call is canceled」；进程被杀还是转后台，没人测过 | [一手文档]；待验证 T7 |
| 插件 `$.turn.abort` 时正在前台跑的 Bash | 不被杀，转后台，工具结果变成 `Command running in background with ID: …`；跑完后 Claude Code 自己开一轮，来源 `{kind:'task-notification', producer:'session-task', …}` | [旧实测] 2.1.353，6 轮；[读代码] `backgroundedByTurnAbort` |
| send now 转后台的命令，随后 Esc 或 Stop | 应被结束 | [一手文档] changelog 2.1.336、2.1.345 |
| 已经在后台的 shell（`run_in_background` 或 Ctrl+B） | 文档：「keeps running after a final response, until it exits, is stopped, or reaches its time limit」；Esc 之后继续跑属推断 | [一手文档] tools-reference「When a background command stops」；待验证 T8 |
| 后台 shell 跑完后的报告 | 原生 Stop 之后不该重启工作（2.1.353 为第三方云和关遥测的情形补修）；插件中断之后会自己开一轮（[旧实测]） | [一手文档] changelog 2.1.353；待验证 T8 |
| 后台子代理 | 终端 Esc 不停它（2.1.47 起）；要 `Ctrl+X Ctrl+K`；RC 手机端或网页上的 Stop 会连同它一起结束（2.1.326） | [一手文档] changelog |
| SDK `interrupt()` 时的后台任务 | 没声明 `perTaskStopAffordance`：被杀；声明后只停本轮，后台任务要逐个用 `stop_task` 停 | [一手文档] `<SDK>/sdk.d.ts` `Options.perTaskStopAffordance` |
| 终端排队的消息 | 文档：随即发出；changelog：某些时刻被拉回输入框 | [一手文档] interactive-mode、changelog；待验证 T9 |
| 插件已排队的提示 | 丢弃 | [一手文档] mods api |

`perTaskStopAffordance` 原文摘录（[一手文档] `<SDK>/sdk.d.ts` `Options.perTaskStopAffordance`）：

> When declared, an interrupt on an open-input (interactive stream-json) session spares running background agents/workflows — Stop only aborts the current turn, and tasks are stopped one at a time through the consumer's own affordance. … The CLI also fails closed on absence: without the declaration, an interrupt kills background tasks, because a spared runaway task would otherwise be unstoppable from this consumer short of ending the session.

注释里说的是「background agents/workflows」，后台 Bash 算不算在内没写明。待验证 T13

## 4. 证据：Agent SDK

### 4.1 `priority` 三档

[一手文档] https://code.claude.com/docs/en/agent-sdk/typescript 「`SDKUserMessage`」：

> - `'next'`, or no `priority` field: Claude reads the message in the same turn, as soon as the tool calls it is running finish. If the turn ends first, the message starts the next turn.
> - `'later'`: Claude Code holds the message until the turn ends and sends it as a new turn.
> - `'now'` with a `uuid` field and `origin: { kind: "human" }`: on Claude Code v2.1.286 or later, work that can continue moves to the background. Claude then reads the message in the same turn. That work includes shell commands, subagents, MCP tool calls, and on v2.1.287 or later, WebFetch and WebSearch calls. Otherwise Claude Code interrupts the turn and Claude reads the message next.
> - `'now'` without that origin: Claude Code interrupts the turn and Claude reads the message next.

- 类型：`<SDK>/sdk.d.ts` 的 `SDKUserMessage.priority: 'now' | 'next' | 'later'`。d.ts 里这个字段的注释被剥掉了，以文档为准。[读代码]
- 网页抓取或网页搜索为送达 `'now'` 消息而转后台时，对应 `tool_result` 的 `tool_use_result` 为 `{ detachedToolCall: true }`。[一手文档] 同页
- `origin: { kind: "human" }` 表示「what the user typed」。不带它时 Claude 仍把消息当作用户的话，但「checks that require a human-typed prompt」不认。[一手文档] 同页「SDKMessageOrigin」
- 2.1.332 起，在拉不到功能开关的环境（云、关闭遥测）里，中途插入的 SDK 消息也算作用户的话；转述的第三方文本要标 `isSynthetic: true`。[一手文档] changelog 2.1.332
- 流式输入页原文：「A message you send during tool calls reaches Claude after those tool calls finish… If the turn ends first, Claude starts a new turn for it」。[一手文档] agent-sdk/streaming-vs-single-mode
- SDK 会话没有输入框：`$.prompt.read()` 原文「`{ text: '', cursor: 0 }` where the session draws no box (a -p run, an SDK host)」。所以 SDK 不存在草稿被一起提交的问题。[一手文档] `<T353>` `prompt.read`

### 4.2 中断、回执与撤回

- **`Query.interrupt()`**：「resolves with an `SDKControlInterruptResponse` listing the messages that were pending when the interrupt arrived」。中断的回合以 `error_during_execution` 结果结束；中断前发出、Claude 还没读的消息，在中断的回合结束后照样送到。[一手文档] agent-sdk/typescript「Methods」；agent-sdk/streaming-vs-single-mode「Interrupt Claude's response」
- **`still_queued` 的读法**：「Once the session's first turn has started, Claude Code processes the listed messages after the interrupt unless you cancel them first, and can merge several into one turn」。只列带 uuid 的主线程消息，可能包含客户端没发过的 uuid。回执在被中断回合的结果之前到达。[一手文档] 同页「`SDKControlInterruptResponse`」
- **`cancel_queued`**：「A client that drives the CLI's control protocol directly, rather than through `interrupt()`, can set `cancel_queued: true`」，能力标记是 `interrupt_cancel_queued_v1`；原文还说「The `interrupt()` method never sends `cancel_queued`」。[一手文档]
  - 类型注释说远程界面的 Stop 按钮就该置 true，「so one round-trip halts the session」；队列里没有 uuid 的任务通知也会一并出队，但列不出来，「任务已停下或已暂停」这类被动通知除外，它们留在队列里。[一手文档] `<SDK>/sdk.d.ts` `SDKControlInterruptRequest.cancel_queued`
  - 但 SDK 运行时的 `interrupt(e)` 接受一个没声明的参数：`e?.cancelQueued===!0&&{cancel_queued:!0}`，另有 `cancelLoopWakeups`、`interruptedBy`。公开类型里 `interrupt()` 没有参数。文档和代码不一致，不应依赖这个参数。[读代码] `<SDK>/sdk.mjs` `interrupt`
- **`cancel_async_message`**：类型原文：「Drops a pending async user message by uuid: one in the command queue, or one received and held ahead of the queue. No-op if already dequeued for execution」。[一手文档] `<SDK>/sdk.d.ts` `SDKControlCancelAsyncMessageRequest`
  - 公开的 `Query` 接口没有对应方法。运行时有没声明的 `cancelAsyncMessage(uuid)` 和 `updateQueuedMessage(uuid, …)`（后者发 `update_queued_message`，字段不明）。[读代码] `<SDK>/sdk.mjs`
- **撤回回答的歧义**（[一手文档] `<SDK>/sdk.d.ts` `SDKControlInterruptResponse.still_queued` 注释）：
  - 消息被 CLI 扣在队列外（例如在等模型切换）、恰好正被收进队列时，`cancel_async_message` 回答 `cancelled:false` 并打上待撤标记；出队时会照办，但运行中回合的中途折叠不理会这个标记。
  - 一批消息出队并合成一轮后，撤非代表项不生效，内容照跑；撤代表项会丢掉整批。两种情况都回答 `cancelled:false`。

### 4.3 其他控制

- `backgroundTasks(toolUseId?)`：「the same as pressing Ctrl+B in the interactive terminal」，被转后台的工具调用立即返回，回合继续。[一手文档] agent-sdk/typescript「`backgroundTasks()`」
- `stopTask(taskId)`：按任务 ID 停一个后台任务。[一手文档]
- 运行时还有一个没声明的初始化选项 `rapidFollowupPreempt`，语义不明，不应依赖。[读代码] `<SDK>/sdk.mjs`

## 5. 证据：mod

### 5.1 `$.prompt.submit`

[一手文档] `<T353>` `$.prompt.submit` 的注释：

> Submits a prompt: the event `prompt.submit`, the same call the engine makes for a typed prompt; a turn of its own, once the session is idle. With `wait: false` it enters the running turn at that turn's next step.

[一手文档] `<T353>` `PromptSubmitArgs`：

> `asUser`: Submit the text as the person's own words, read bare without the "The <plugin> plugin sent a message" frame … The origin every hook sees stays `{ kind: 'plugin', name, asUser: true }` and the transcript still names the plugin …
>
> `wait`: `false` lets the prompt enter the running turn of the main conversation, after the tool calls under way; absent or `true`, it waits for idle. Hooks read it once; the call resolves as it enters. It interrupts nothing, may wait to start the next turn, and speaks for no person, `asUser` or not.
>
> `consent`: … it starts a turn that counts as the person's … Not with `wait: false`.

- **默认（等空闲）**：「The call waits until the session is idle and then starts a new turn. It resolves when that turn starts, so don't `await` it in a handler that runs while Claude is working」。[一手文档] mods api「Start a turn from a background job」
- **`consent`**：只有本人在本机的动作，例如对这个插件元素的按键、本人键入的插件命令、对 `$.ui.ask` 的回答，才能让插件的提示算作本人的回合。手机发来的消息不满足这一条。[一手文档] `<T353>` `PromptSubmitArgs.consent`；[推断]
- **版本**：`wait: false` 和 `consent` 在 2.1.333 加入。[一手文档] changelog 2.1.333
- **旧实测**：2026-12-05，2.1.337，配置目录 `~/.claude-ng2`，sonnet；出处 `<FCC>/docs/research/local-experiments.md` §7.1、§9.4。
  - 终端里先出现一行灰字 `› Prompt from the fs-inject plugin`，下面的提示和手敲的一样。
  - 转录里，插件提交的用户条目带 `origin: {"kind":"plugin",…,"asUser":true}`、`promptId`、`queuePriority: "later"`、`sentAtMs`，提交前先记一条 `queue-operation`（enqueue）。
  - 2.1.353 上是否还是 `later`，待验证 T12。

### 5.2 `$.turn.abort`

[一手文档] `<T353>` `$.turn.abort`：

> Cancels the main loop's running model turn (the id its `turn.start` handed this plugin), its running tools stopped, no interruption marker. The event `turn.abort`, seen by the hooks above; the prompt this plugin submits next is the context. Rejects, naming both ids, when `turnId` is not the running turn's; a hook may end its own turn.

**旧实测**：2026-12-18，2.1.353，103 轮，条件见 §3.2；出处 `<FCC>/docs/research/m6-abort-and-queue-head.md` §0、§1。

- `abort` 返回（3–40 ms）早于 `turn.complete` 和会话空闲，后两者要再等 0–3.3 s，中位 1.1 s，这段时间会话一直报 `busy`。也就是说，「Agent 确认停止」和「回合终止」是两个不同的证据。
- 回合以 `aborted` 结束，103/103，其中 6 轮在 Bash 执行中。
- 注释说「running tools stopped」，但实测 Bash 没被杀，而是转后台；跑完后自动开一轮。这和 `backgroundedByTurnAbort` 字段吻合。[读代码]
- 子代理、MCP 工具、网页抓取在 abort 时的去向没测过。待验证 T10

### 5.3 可观察的事件

[一手文档] `<T353>`：

- `turn.start`：带 `turnId` 和 `text`。
- `turn.complete`：`reason` 为 `answer`、`aborted`、`refusal` 或 `error`。
- `session.state`：`busy`、`waiting` 或 `idle`，等待时带 `waitingFor`；只在变化时触发，连续变化会合并。
- `session.stop`：带 `isTurnRunning`、`source`（`user`、`session` 或 `system`）、`via`（`terminal` 或 `client`）；原文「Fires when the person presses Stop: Esc or Ctrl+C on a turn, a client's Stop…」。

### 5.4 mod 缺什么

[读代码] `<T353>` 全文检索：

- **send now、Ctrl+B 类转后台调用**：`$` 的所有名词上都没有。
  - `$.turn` 的注释写着「ending it, or freeing it from work it waits on」，但 2.1.353 下面只有 `abort`。
  - Bash 输出里有 `@internal` 的 `backgroundedByPlugin`，没有公开调用与之对应。
- **按键动作**：`ui.key` 钩子在输入框上只能把按键改写成 `chat:newline`、`chat:undo`、`history:search`、`autocomplete:*`、`scroll:*` 这几类，触发不了 `chat:sendNow` 或 `chat:cancel`。
- **撤回**：没有撤回已提交提示的调用（`EventCalls` 的签名不带取消参数），也没有 `withdraw` 一类名字。
- **Stop**：`$.session` 下没有 `stop` 调用，`session.stop` 只能观察。
- **输入框**：有 `$.prompt.read`、`$.prompt.fill`、`$.prompt.suggest`。其中 `fill` 会写本人的输入框，Relay 不该用，否则违反「不污染终端草稿」。

### 5.5 其他入口，对照用

- **跨会话消息**（本机会话之间互发消息）：「The receiving Claude reads the message between tool calls during an active turn」。[一手文档] cross-session-messaging
  - 来源是另一段会话，不是本人。经收件箱发 `priority:"now"`，正在跑的 60 秒命令照样跑完，消息只在工具调用之间送达。[旧实测] 2026-12-05，2.1.337，`<FCC>/docs/research/local-experiments.md` §2
- **channels**（MCP 服务器把外部事件推进会话）：消息优先级固定为 `next`，协议里没有中断通知。[旧实测] + [读代码] 2.1.337，同上 §3

## 6. 送达分层能拿到的证据

| 送达层 | mod 接入（终端会话） | SDK 接入 |
|---|---|---|
| 手机待发；电脑端常驻进程已落盘 | Relay 自己记录，和 Claude Code 无关 | 同左 |
| Agent 已排队 | 默认 `submit` 在排队时不返回；转录里先有一条 `queue-operation`（enqueue）[旧实测 2.1.337]。`prompt.submit` 钩子里，`next(e)` 在「queued behind the running one」时 resolve [一手文档 `<T353>` `PromptSubmitResult`]，插件自己的钩子能不能听到自己的提交，待验证 T12。`wait: false` 没有单独的排队回执 [一手文档] | 开 `replay-user-messages` 后，CLI 会回显用户消息 [一手文档] `claude --help`、agent-sdk/typescript；但回显是在收到时还是在折进回合时发出，没有依据。changelog 2.1.19「Added replay of `queued_command` attachment messages as `SDKUserMessageReplay` events」说明，折进运行中回合的消息至少会以附件的形式回显，时间在折进时 [推断]，待验证 T13。`interrupt()` 回执的 `still_queued` [一手文档]。官方 ACP 适配器用 Claude Code 的 `command_lifecycle` 帧（`queued`、`started`）作为排队和插入的证据（转引 `docs/research/acp-protocol.md` §3.3）；SDK 公开类型只在 `cancel_queued` 的注释里提过一次「a command_lifecycle 'cancelled' frame」，没有这种消息的类型定义 [读代码] `<SDK>/sdk.d.ts` |
| 已进入回合 | 默认 `submit` 在该回合开始时 resolve，`turn.start` 给出 `turnId` [一手文档]。`wait: false` 在进入时 resolve [一手文档]；`PromptSubmitInput.turnId` 注释说的是「提交时正在跑的回合」，不一定是它实际进入的那一轮，待验证 T11 | 首条回复和结果上的 `user_message_uuid`、`user_message_uuids` [一手文档] |
| 结束 | `turn.complete` 的 `reason` [一手文档] + [旧实测] | 结果消息的 `subtype`；中断时是 `error_during_execution` [一手文档] |
| 被拒、被丢 | `{ drop: <原因> }`，原文见 §3.3 [一手文档] | 撤回回答 `cancelled`，歧义见 §4.2；被 `UserPromptSubmit` 钩子挡下的消息不会出现在任何结果的 `user_message_uuids` 里 [一手文档] |
| 拿不到证据，记「待核对」 | 排队后进程被 SIGTERM：转录里只剩 enqueue，`--resume` 后不补发；mod 在回合中重载：提示照样进入，但新实例不知道 [旧实测 2.1.337，`<FCC>/docs/research/local-experiments.md` §9.4] | 控制请求没有回应，或进程退出 |

## 7. 未解决

1. Esc 时正在前台跑的 Bash，进程是被杀还是转后台（T7）。
2. 原生 Stop 之后，后台任务完成的报告会不会自己开新一轮（T8）。这决定 0.4 发现 1 在原生路径上是否成立。
3. 工具间隙一次带进几条消息、怎么拼；回合结束后多条是不是合成一条用户消息（T3）。
4. `wait: false` 的「speaks for no person」具体有什么后果：模型读到的形态、权限判断、auto 模式分类器（T11）。
5. 插件提交的排队项和终端队列是不是同一个队列：↑ 和 send now 会不会带走它（T5、T12）。
6. `$.turn.abort` 对子代理、MCP 工具、网页抓取怎么处理（T10）。
7. `$.turn` 的注释提到「freeing it from work it waits on」，Bash 输出也有 `@internal` 的 `backgroundedByPlugin`，但 2.1.353 没有公开调用。以后版本可能开放，升级时要复查类型声明。[读代码]
8. SDK 运行时没声明的 `update_queued_message`，可能就是官方客户端逐条 Send now 的实现，但字段不明，不应依赖。[读代码] + [推断]
9. 功能开关：多条 changelog 写明，行为在第三方云、关遥测、没拉到功能开关时不同（2.1.332、2.1.353）。本机是公司托管设置下的 claude.ai 登录，实测结果只代表本机配置。[一手文档] + [推断]
10. 不属于本票：SDK 会话之后能否回到终端继续、第三方能否充当 RC 手机端，属于票 02「Claude Code 的会话接入面」。
11. Esc 遇到排队消息时是「中断并随即发出」还是「拉回输入框」，文档和 changelog 说法不一（T9）。如果会拉回，终端用户的 Esc 可能把 Relay 的排队项带进终端草稿（T5）。
12. 和仓库里其他调研的对照（只读，没改对方文件）：
    - 票 03「ACP 能否作为 Relay 的 Agent 接入协议」已关闭，见 `docs/research/acp-protocol.md` §3.3：ACP v1 没有回合中插话或排队；v2 只规定「插入或按序暂存，含义由 Agent 定」；显式的 `delivery: steer/queue` 是未合并的 PR #1261；官方 Claude 适配器用私有的 `_session/steering`，按 `steeringPriority` 选优先级。本文的三档送达在 ACP 上只能做成私有扩展，与该文结论一致。
    - 票 02 的草稿 `docs/research/claude-code-attach-surfaces.md` 把 `$.prompt.submit({ text, asUser: true })` 写成「以本人原话提交」。按 §5.1，这只是模型读到的形式像本人原话，钩子和来源闸门仍认作插件，`wait: false` 时还明说不代表任何人。两篇定稿时要统一说法。

## 8. 待实测清单

### 8.0 通用做法（每条都按这里做）

- **目录**：在一个已信任目录下新建空子目录（例如 `<已信任父目录>/relay-t07-busy/`），只在里面测。测完删除时写字面绝对路径，或用 `"${DIR:?}"`。
  - 测前测后各记一次 `claude agents --json --all`、信任文件、用户 `settings.json` 的校验和，确认没被改动。
- **会话**：
  - 首选：在测试目录里用 PTY 直接运行 `claude --model haiku --plugin-dir <探针 mod> --settings <测试目录>/settings.json`，最接近用户自己开的终端会话。PTY 设 `TERM=xterm-256color`，窗口 200×50。
  - 备选：旧项目的做法，`claude --bg …` 再用 PTY 执行 `claude attach <短 ID>`；测完 `claude stop <短 ID>`、`claude rm <短 ID>`。
  - 驱动脚本放在测试目录外，用 `python3 -I` 运行。不必渲染屏幕。
- **`settings.json`**：只经 `--settings` 给测试会话用，不写用户设置。内容：
  - 放行测试用的 Bash 命令，例如 `Bash(sleep *)`、`Bash(touch *)`；
  - 一个 `Interrupt` 命令钩子，把输入的 JSON（`source`、`reason`、`via`）连同毫秒时间戳追加到 `<测试目录>/interrupt.log`。
- **按键字节**：
  - 回车 `\r`
  - Esc `\x1b`：单独发，前后各隔至少 1 s，避免和后续字节组成转义序列或构成双击 Esc
  - `Ctrl+X Ctrl+S` `\x18\x13`；不用 `Ctrl+Enter`
  - `Ctrl+X Enter` `\x18\r`
  - ↑ `\x1b[A`
  - `Ctrl+B` `\x02`
- **探针 mod**：新写一个最小 mod，每个事件记一行，带毫秒时间戳。
  - 要记的事件：`turn.start`（`turnId`、`text`）、`turn.complete`（`turnId`、`reason`）、`session.state`、`session.stop`（`source`、`via`、`isTurnRunning`）、`prompt.submit` 钩子收到的 `e.wait`、`e.turnId`、`e.origin`。
  - 写法：用 `$.fs.write` 写测试目录下的文件，或经 `$.http.fetch` 的 `socketPath` 发给记录进程（旧项目验证过后者）。
  - 它还要能按指令调用 `$.prompt.submit`、`$.turn.abort` 和 `$.prompt.read`，指令可以从测试目录里的文件读，或从 socket 收。
- **转录**：`<配置目录>/projects/<cwd 转义名>/<sessionId>.jsonl`。重点看：
  - `type: "queue-operation"` 条目；
  - `type: "user"` 条目的 `origin`、`queuePriority`、`promptId`；
  - 类型为 `queued_command` 的附件；
  - 工具结果 `toolUseResult` 的 `interrupted`、`backgroundTaskId`，以及 §2 列出的 `backgrounded*` 字段；
  - 中断标记的原文。
- **进程与标记文件**：
  - 每条用不同的 sleep 秒数，用 `ps -ax -o pid,etime,command` 判断进程是否还在；
  - 命令末尾 `touch <测试目录>/<标记>`，看标记文件有没有出现，判断命令有没有跑完。
- **条件**：模型 haiku，合成文本。记下当时的负载（`uptime`）和权限模式。
- **阳性对照，先做**：
  - 公司托管设置会加载内置安全守卫插件 `cc-plugin-sec-default`。旧实测里它排在探针前面，每次都跳过探针的 `classic.SessionStart`、`classic.PermissionRequest`、`session.compact` 三个钩子，debug 日志写 `bypassed by cc-plugin-sec-default (tier user)`；`turn.start`、`tool.call` 等正常收到。`session.stop` 和 `prompt.submit` 钩子当时没有记录。[旧实测] 2026-12-05，2.1.337，`<FCC>/docs/research/local-experiments.md` §9.4
  - 所以先跑 T7。它必须同时记到一条 `session.stop` 和一行 `interrupt.log`，否则后面所有「应为空」的观察（T6 等）一律记「待核对」，不能当作「没触发」。
  - 再在终端手敲一句回车，确认探针的 `prompt.submit` 钩子记到了它（`e.wait` 应为 `false`）。听不到的话，T4、T12 里依赖这个钩子的观察也记「待核对」。
- **前台命令预检**：
  - 旧实测中 2.1.337 曾把前台 `sleep 90` 改到后台跑，会话其实不忙；2.1.353 上 `sleep 40` 能在前台跑。[旧实测] `<FCC>/docs/research/local-experiments.md` §9.3；`<FCC>/docs/research/m6-abort-and-queue-head.md` §1.5
  - 每条按键前先确认：这条 Bash 的 tool_use 还没有 tool_result，也没有 `backgroundTaskId`。
  - 如果 sleep 被转到后台：改用纯计算命令。旧项目在 `claude -p` 里用 SHA-256 哈希链（3 亿轮）跑过 55.3 s；用 Python 写的等待曾被 Claude 当作绕过拦截而拒绝执行，不要用。[旧实测] 同上 §9.3

### 8.1 条目

**T1 终端：工具执行中回车**

- 怎么测：
  1. 发 `Run the Bash command "sleep 21; touch t1" and then reply DONE.`。
  2. 等转录里出现这条 Bash 的 tool_use，再过 5 s，用 PTY 输入 `Also say BANANA.` 并回车。
- 观察：
  - 这条消息在转录里的形态：先 enqueue，再以 `queued_command` 附件进入，还是单独一条 `type: "user"`？
  - 它是在 Bash 的 tool_result 之后、同一个 `turnId` 的 `turn.complete` 之前进入的吗？
  - 探针在这期间有没有记到新的 `turn.start`？
  - 回复里有没有 BANANA？
- 判定：
  - 同回合、工具结果之后进入：文档成立，Relay 的「下一步送达」可以对标终端回车。
  - 回合结束后作为新一轮进入：文档不成立，对标关系要重写。

**T2 终端：纯文字生成中回车**

- 怎么测：
  1. 发 `Count from 1 to 600, one number per line. Do not use tools.`。
  2. 第 2 s 输入 `Say BANANA.` 并回车。
- 观察：
  - 有没有打断（预期不打断）。
  - BANANA 是在本轮结束后的新 `turn.start` 里出现（`text` 包含它），还是插进了本轮？
- 判定：
  - 新的一轮：纯文字生成时没有插入点，Relay「下一步送达」的文案要写明「正在写回复时，等这段回复结束」。
  - 插进本轮：还有别的插入点，更新 §1。

**T3 终端：多条排队怎么合并**

- 怎么测：
  - (a) `sleep 31` 期间，每隔 1 s 连发三条：`A1` 回车、`A2` 回车、`A3` 回车。
  - (b) 在 T2 的数数过程中同样连发三条。
- 观察：
  - (a)：工具结束后是一条附件还是三条？
  - (b)：回合结束后是一个新回合（一个 `turn.start`，`text` 是三行拼起来）还是三个？
  - 顺序。
- 判定：
  - 合成一条：Relay 的回执按「一批」计，同一批里每条显示同一个进入时刻。
  - 逐条：按条计。

**T4 终端：`chat:queueSubmit` 和回车在引擎层有没有差别**

- 怎么测：`sleep 32` 期间用 `\x18\r` 提交 `B1`。
- 观察：
  - 是不是和 T1 一样，工具结束后同回合进入？
  - 探针在 `prompt.submit` 钩子里看到的 `e.wait` 是不是 `true`？
- 判定：
  - 和 T1 相同：确认它只是给钩子的标记，终端没有「消息排到本轮结束」这一档。
  - 等到回合结束才进入：终端有原生的「等本轮结束」，可以作为 Relay「排队到本轮结束」的对标。

**T5 撤回：↑ 会不会带走插件的排队项**

- 怎么测：
  1. `sleep 43` 期间，终端排两条：`C1` 回车、`C2` 回车。
  2. 探针分两次测：一次默认 `$.prompt.submit({ text: "PLUGIN-1", asUser: true })`，一次 `wait: false` 的 `PLUGIN-2`。
  3. 终端输入草稿 `draft-x`，不回车，光标停在第一行，按 `\x1b[A`。
  4. 另做一轮，步骤 1、2 相同，第 3 步改为单独按一次 Esc（`\x1b`）。
- 观察：
  - 探针用 `$.prompt.read()` 读到的输入框里有没有 PLUGIN-1 或 PLUGIN-2？
  - 队列里还剩什么？
  - 转录里有没有出队或移除记录？
  - 插件那次调用最后 resolve 成什么值，是不是 `drop`？
- 判定：
  - 插件项被 ↑ 或 Esc 带进终端草稿：手机消息可能被电脑端取回，并混进本人的草稿。Relay 要把它记成「被电脑端取回」并显示出来；这也关系到「不污染终端草稿」，要回报给票 10。
  - 插件项不受影响：两边队列隔离。

**T6 终端：`Ctrl+X Ctrl+S` 在三种情形下的结局**

- 怎么测：
  - (a) 可转后台：`sleep 45; touch t6a` 运行中，终端排 `D1`，再输入草稿 `D2` 不回车，按 `\x18\x13`。
  - (b) 纯文字：在数数过程中做同样操作。
  - (c) 队首是 `!`：先排 `! echo X`，再排 `D1`，然后按键。
  - (d) 可选：前台子代理运行中（用 `--settings` 的 `env` 设 `CLAUDE_CODE_FORK_SUBAGENT=0`，让 Claude 等子代理），以及网页抓取运行中。
- 观察：
  - (a)：Bash 的结果是不是「running in the background」并带 `backgroundedToDeliverMessage: true`？是不是同一个 `turnId` 继续？`D1`、`D2` 是不是同回合被读到？`t6a` 后来有没有出现？
  - (b)：`turn.complete` 的 `reason`，以及随后包含 `D1`、`D2` 的新 `turn.start`。
  - (c)：是不是中断了？
  - 四种都要看：`interrupt.log` 和探针的 `session.stop` 是否为空（预期为空）；之后插件 `$.prompt.submit` 会不会被拒（预期不会）。
- 判定：
  - 和 §2 一致：原生「立即送达」的参照行为确定，可用于票 10。
  - (a) 也中断：文档不成立，SDK 的 `'now'` 也要重测。

**T7 终端：Esc 时前台 Bash 的去向**

- 怎么测：`sleep 47; touch t7` 运行 5 s 后，单独发 `\x1b`。
- 观察：
  - `ps` 里还有没有 `sleep 47`？47 s 后 `t7` 出现了没有？
  - 工具结果的 `interrupted` 值，有没有 `backgroundTaskId`？
  - 转录里中断标记的原文。
  - 会话变 `idle` 的时刻，`turn.complete` 的 `reason`，`session.stop` 的 `source` 和 `via`，`interrupt.log` 的内容。
- 判定：
  - 进程消失、`t7` 不出现：Esc 会杀掉前台命令。
  - 进程还在、`t7` 出现：Esc 也会转后台，和 `$.turn.abort` 一样，Relay 的「停止」要列出仍在跑的命令。

**T8 终端：Esc 时已经在后台的 shell，以及它跑完后的报告**

- 怎么测：
  1. 让 Claude 用 `run_in_background` 起 `sleep 61; touch t8`，或者在前台运行时按 `\x02` 把它转后台。
  2. 再让 Claude 数数，数数中按 Esc。
  3. 之后终端不输入任何东西，等 70 s。
  4. 再在终端输入一句。
- 观察：
  - `t8` 有没有出现？
  - 后台命令结束时，有没有自己开一轮（新 `turn.start`，来源是 `task-notification`）？
  - 第 4 步输入时，任务完成通知是不是跟着一起进入了对话？
- 判定：
  - 没有自己开一轮：原生停止满足「不会自行恢复」，0.4 发现 1 只在 mod 和 SDK 路径上成立。
  - 自己开了一轮：原生也会自行恢复，GLOSSARY「停止」的定义必须改。

**T9 终端：Esc 时有排队消息**

- 怎么测：
  - (a) Bash 运行中排 `E1` 回车，过 3 s，单独按一次 Esc。
  - (b) 刚回车发出一句、Claude 还没开始回复时（转录里还没有 assistant 条目），按一次 Esc。
  - (c) 纯文字生成中排 `E2` 回车，再按一次 Esc。
- 观察：
  - 探针用 `$.prompt.read()` 读输入框：`E1`、`E2` 或刚发出的那句有没有回到输入框？
  - 第一次 Esc 有没有中断回合（`turn.complete` 的 `reason`、`session.stop`、`interrupt.log`）？如果没中断，再按一次 Esc，看第二次是否中断。
  - 如果没回到输入框：它隔多少 ms 以新的一轮发出？
  - 之后插件的 `$.prompt.submit` 还会不会被拒，也就是这次发出有没有解除闸门？
  - 可选：在开启 RC 的会话里，从手机发一句，看闸门是否解除。
- 判定：
  - 中断并立即发出：文档成立。Relay 的停止界面要提示「已排队的话会继续」。
  - 回到输入框、回合不中断：changelog 那一说成立，第一次 Esc 是「取回」，第二次才是停止。Relay 的停止语义和 T5 的草稿风险都要按这个重写。
  - 闸门解除与否，决定电脑端停止之后，手机能不能马上发话（对应 0.4 发现 2）。

**T10 插件：`$.turn.abort` 的去向（复测并扩展）**

- 怎么测：分别在以下情形运行时调用 `$.turn.abort`：
  - Bash `sleep 49; touch t10`（复测旧结果）；
  - 前台子代理；
  - 网页抓取；
  - 一个慢的 MCP 工具（可选）。
- 观察：
  - 每种工作是被停下还是转后台（看工具结果和 `backgrounded*` 字段）。
  - 后台命令跑完后有没有自己开一轮（旧实测：会）。
  - 终端已有排队消息时，abort 之后终端队列和插件随后提交的提示，谁先进入。
  - `interrupt.log` 里有没有记录，`source` 是不是 `system`。
- 判定：决定「打断本轮，作为新一轮发送」的文案是否要写明「正在运行的命令转后台继续，完成后 Agent 会自己接着做」，以及子代理是否会被停掉。

**T11 插件：`wait: false` 加 `asUser: true`**

- 怎么测：
  - `sleep 33` 运行中提交 `F1`；
  - 纯文字生成中提交 `F2`；
  - 终端事先有草稿 `draft-y`。
- 观察：
  - 调用什么时候 resolve，相对 Bash 结束早还是晚？
  - 探针 `prompt.submit` 钩子收到的 `e.turnId`，和实际承载这段文字的回合（`F1` 所在的 `turnId`；`F2` 所在的新 `turn.start` 的 `turnId`）是不是同一个？
  - 转录里 `F1` 的形态：`origin`、`queuePriority`，是不是 `queued_command` 附件？
  - 模型读到的是不是带「The <plugin> plugin sent a message」的框？可以让模型逐字复述它收到的最后一条输入。
  - `F2` 是不是等到本轮结束、新开一轮？
  - 终端有没有显示插件提交的灰字？前后两次 `$.prompt.read()` 读到的 `draft-y` 是否完全一样？
  - 「不代表本人」的实际后果：在 default 权限模式下，让 `F1` 要求写一个文件，看权限框是否照常出现；在 auto 模式下，看分类器是否放行。
- 判定：
  - 同回合进入、在进入时 resolve、草稿不变：Relay「下一步送达」可用，并以 resolve 作为「已进入回合」的证据。
  - 被加框，或权限比本人更严：文案要写「以插件身份送达」。

**T12 插件：默认提交在忙时的排队形态，以及和终端 send now 的交叉**

- 怎么测：
  1. Bash 运行中，插件默认提交 `G1`。
  2. 终端再排 `G2`，然后按 `\x18\x13`。
  3. 另做一轮：插件默认提交 `G3` 之后，终端按 Esc。
- 观察：
  - `G1` 是不是被 send now 一起送出、同回合被读到，还是仍然等空闲？
  - 转录里 `G1` 的 `queuePriority`（2.1.337 时是 `later`）。
  - Esc 之后 `G3` 的返回值，预期是 `drop: 'the prompt was removed from the queue before it ran'`。
  - 探针自己的 `prompt.submit` 钩子能不能听到自己的提交，以及 `next(e)` 什么时候 resolve。
- 判定：
  - `G1` 被一起送出：电脑端的 send now 会改变手机消息的送达方式，Relay 要显示出来。
  - 不受影响：两边隔离。

**T13 SDK：`priority` 三档、`interrupt()`、撤回**

- 环境：
  - 在测试目录里局部安装 `@anthropic-ai/claude-agent-sdk@0.3.353`，不全局安装。
  - `pathToClaudeCodeExecutable` 指向本机 2.1.353，`model: 'haiku'`，`cwd` 设为测试目录。
  - 用异步生成器做流式输入；`extraArgs: { 'replay-user-messages': null }`。
- 怎么测：
  1. 首条消息让 Claude 运行 `sleep 50; touch t13`，然后总结。
  2. Bash 开始 5 s 后推送一条 `H`，四种分开测：
     - (a) `priority: 'now'`，带 `uuid` 和 `origin: { kind: 'human' }`；
     - (b) `priority: 'now'`，不带 origin；
     - (c) `'next'`；
     - (d) `'later'`。
  3. 另测 `interrupt()`：
     - 中断前先排两条带 uuid 的 `'next'` 消息，看回执的 `still_queued`；
     - 先后在 `perTaskStopAffordance` 为 `true`、不设两种条件下，各起一个后台命令 `sleep 62; touch t13b`，看中断后它会不会被杀；
     - 对一条排队的 uuid 发 `cancel_async_message`，看回答，再和结果里的 `user_message_uuids` 对账。发送方式二选一，并记下用的是哪种：自己运行 `claude -p --input-format stream-json --output-format stream-json` 写控制请求；或调用 SDK 运行时里没声明的 `cancelAsyncMessage`。
     - 经 stream-json 直接发 `{"subtype":"interrupt","cancel_queued":true}`：先排两条带 uuid 的消息，并让一个后台命令 `sleep 63; touch t13c` 在跑。看回答里的 `cancelled`，以及 `t13c` 出现之后会不会自己开新一轮。
  4. 顺序用例：Bash 运行中先推送一条 `'next'` 的 `N1`，1 s 后推送一条 `'now'`（带 uuid 和 human）的 `N2`。
- 观察：
  - tool_result 是不是「running in the background」，`tool_use_result` 里有没有 `backgroundedToDeliverMessage`？
  - 结果消息有几个，有没有 `error_during_execution`？
  - `user_message_uuids` 的内容，`t13` 有没有出现。
  - 每条消息的回显（`replay-user-messages`）是什么时刻到的：推送后立刻到，还是折进回合时才到？
  - 顺序用例：`N2` 是插到 `N1` 前面，还是两条一起进入同一回合？
- 判定：
  - (a) 同回合进入且命令转后台：SDK 会话可以给出与原生等价的「立即送达」。
  - (b) 中断后下一轮读到：与文档一致。
  - 不声明 `perTaskStopAffordance` 时 `t13b` 不出现：Relay 的 SDK 主程序必须声明它，否则停止会误杀后台任务。
  - 回显在推送后立刻到：可以当作「Agent 已排队」的证据；折进回合时才到：只能当作「已进入回合」的证据。
  - `cancel_queued` 中断之后 `t13c` 完成也不开新一轮：0.4 发现 1 的选项 (b) 在 SDK 面可行。
  - 顺序用例：两条一起进入，说明排队消息上的「立即送达」可以靠追加一条 `'now'` 把整队带进来；`N2` 插队，就要先撤回 `N1` 再重发，否则顺序会乱（票 10 的「排队消息上的立即送达」靠这条回答）。

**T14 暂停：快速核对**

- 怎么测：
  - 在测试会话的空输入框按 `?`，打开快捷键面板，找有没有暂停类动作；
  - 运行 `/workflows`，看是否只针对工作流运行。
  - 不测 `Ctrl+Z`。
- 判定：
  - 没有回合级暂停：维持 §3.1 的结论。
  - 有：更新 0.1 第 3 条和 GLOSSARY。
