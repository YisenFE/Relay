# Claude Code 的会话接入面（2.1.353）

- 日期：2026-12-21
- 对应票：票 02（`docs/wayfinder/relay-plan/tickets/02-research-claude-code-attach-surfaces.md`，调研 Claude Code 有哪些可被第三方程序使用的会话接入面）
- 调研对象与版本：
  - Claude Code 2.1.353：本机安装包 `~/.local/share/claude/versions/bundles/2.1.353@aa46899d581d.13b0a787`，`claude --version` 输出 `2.1.353 (Claude Code)`；官方 changelog 最新一条也是 2.1.353。
  - Agent SDK（Anthropic 官方的「用程序驱动 Claude Code」的库，下称 SDK）：npm 包 `@anthropic-ai/claude-agent-sdk` 0.3.353，解包到会话临时目录只读。
  - 官方文档：code.claude.com/docs 的 78 页 markdown，2026-12-21 抓取。
  - mods 类型声明（mod 是插件里跑在 Claude Code 进程内的 JS/TS 钩子模块，见 2.1 节）：以本机 2.1.353 进程写出的一份为准，路径 `/private/tmp/claude-501/bundled-skills/2.1.353/50d90827eb12d5fe64f61f747ff8eefe/plugin-authoring/types/claude-code.d.ts`，首行 `// Written by Claude Code 2.1.353.`；它在进程临时目录里，重启后会消失。另比对了 GitHub `anthropics/claude-code` main 分支的 `mods/types/claude-code.d.ts`（2026-12-21 下载）和旧项目里 2.1.340 写出的 `packages/mod/.claude-plugin/types/claude-code/index.d.ts`：`PromptSubmitArgs`、`SessionState`、`ToolCallInput` 三份逐字相同；`EngineEventOf` 开头 60 行只在 `tool.call` 关于沙箱和 auto 模式的两段注释上有差别。本文引用的句子都在 2.1.353 这份里核对过，另两份只比对了上面这些段落。下文写「mods 类型声明」即指 2.1.353 这份。
- 方法：只读。没有启动任何 Claude Code 会话，只跑了 `claude --version`、`claude --help` 和 `agents`、`attach`、`logs`、`stop`、`rm`、`respawn`、`plugin`、`mcp` 等子命令的 `--help`；读了本机安装文件、官方文档、SDK 包和旧项目的实验记录。要跑起来才能确定的写在第 4 节。
- 来源标签：
  - [一手文档]：官方文档，写「页面路径 «小节标题»」；changelog 写版本号。
  - [读代码]：读 SDK 包的类型声明、mods 类型声明、本机安装文件或旧项目源码，写「文件路径 + 符号名」。
  - [旧实测]：用户旧项目 feishu-cc（把飞书接到 Claude Code 的个人项目，`~/Developer/personal/simples/feishu-cc`）在这台 Mac 上跑过的实验，写「记录文件 + 小节」，并注明 Claude Code 版本和日期。只写「§x.y」、不写文件名的，出处都是旧项目的 `docs/research/local-experiments.md`（2026-12-05 起记录，Claude Code 2.1.337）。条件：本机装有公司托管设置，所以加载了内置安全守卫（`cc-plugin-sec-default`，下称守卫，见 2.1 节）；claude.ai Max 订阅；多数在配置目录 `~/.claude-ng2`。不是本次跑的；只在 2.1.337 上测过的结论，列入第 4 节重测。旧项目读 2.1.337 二进制得出、没跑过的结论，写作 [读代码：旧项目读 2.1.337]。
  - [推断]：由以上来源推出，没有直接证据。
- 文中 T1 到 T11 是第 4 节「待实测清单」的条目编号。
- 用词：「本机常驻进程」指 Relay 设想中跑在电脑上的后台进程（relay-design 里的电脑端常驻进程）；bypass 模式指跳过权限确认的权限模式（用户平时用它）；hooks 指 Claude Code 在固定时点调用的外部命令或 HTTP 钩子，和 mod 是两套东西。

## 0. 结论先行

### 0.1 直接回答

1. **能接入用户在终端里随手打开的交互式会话，不用换命令，也不用预先加参数。** 做法是一个插件包加本机常驻进程：插件里的 mod 负责读事件、以本人原话提交、停止回合、回答选择题；同一个插件的 `hooks/hooks.json` 里再放一个 `PermissionRequest` 钩子，负责回答权限请求。插件放进 Claude Code 配置目录的 `skills/` 下，之后每个新会话自动加载。[一手文档 + 旧实测，见第 1、2 节]
2. **代价和缺口**：
   - 每个在用的配置目录各装一次（本机有 `~/.claude` 和 `~/.claude-ng2` 两个）；装之前已经开着的会话要在终端里输一次 `/reload-plugins`，能否免掉待实测（T5）。[一手文档]
   - 权限请求和选择题都能做到「终端框照常弹、手机也能答、谁先答算谁」[旧实测 2.1.337；2.1.353 待重测 T1、T2]。这是整条路线最大的风险：2.1.353 上不成立，就要带原始发现回找上游。
   - 手机能答的时间有限：权限钩子默认最多等 600 秒，过了只能在电脑上答；`timeout` 能不能设得很大，文档没写上限，待实测（T1）[一手文档 hooks «Timeouts»]。选择题靠 mod 挂着等，2.1.339 起 mod 钩子自身最多执行 40 秒，但不算花在 `next` 和 mods API 调用（`$.clock.sleep` 除外）里的时间 [一手文档 plugins/mods/reference «Limits»]；旧实测「150 秒后再答也生效」是 2.1.337 上的结果，2.1.353 上要按正确的等待方式重测（T2）。
   - 计划确认只做到一半：手机批准后 Claude 照计划做，但会话可能仍停在计划模式，之后改文件还要再授权 [旧实测 2.1.337]；文档给的另一种做法能否补上待实测（T3）。
   - 用户在终端按 Esc 停掉回合后，手机发的话会被拒，直到有人在终端再输入一次；这是 Claude Code 有意的安全设计，绕不开。手机自己发起的停止不会触发这条。[一手文档 + 旧实测 2.1.353]
   - 手机停止回合时，正在跑的 Bash 命令不会被杀，而是转成后台命令继续跑，跑完可能自己再开一个回合。[旧实测 2.1.353]
   - 「不污染终端里没发出去的草稿」目前没有任何直接证据，待实测（T4）。
3. **官方没有给第三方「附着到已开会话」的通道。** 官方 Remote Control（让 claude.ai 网页和 Claude App 遥控本机会话的功能）在官方客户端上能看会话、发消息，转发过去的权限框和选择题两边都能答 [一手文档 remote-control]；但第三方客户端要用 SDK 里没有文档、标为 alpha 的 `browser` / `bridge` 导出，还要拿到用户的 claude.ai 登录令牌 [读代码]，而官方条款写明第三方不得收集或中转这类令牌 [一手文档]。条款对「自己写给自己用的工具」是否同样适用，是本文的理解 [推断]；即使不论条款，接口没有文档、随时可能变，也不宜依赖。`claude attach` 和 agent view（`claude agents` 打开的会话总览界面）只给人在终端里用。Channels（MCP 服务器往会话推消息的研究预览功能；MCP 是 Claude Code 接外部工具的协议）和跨会话收件箱送进去的话，都不算本人原话。[一手文档 + 读代码]
4. **SDK 会话**：SDK 会自己起一个 `claude` 子进程，经 stdio 通信。读事件、注入、三类原生请求、停止都能做全。但**终端里不能接着用这个活进程**：只能先让 SDK 进程结束，再在终端 `claude --resume <会话 ID>` 另起进程，接着同一份会话记录。两边同时开着同一会话不会被拦住，但那是两个进程写同一份记录：文档明说之后可能丢消息，旧实测也看到两边上下文分叉。[一手文档 + 旧实测 2.1.337；2.1.353 上是否仍不拦见 T6]
5. **如果要「手机新建、之后在电脑终端接着用同一个活进程」，该用后台会话，不该用 SDK**：本机常驻进程用 `claude --bg` 起会话（同一个插件自动加载），用户在电脑上 `claude attach <ID>` 就进到同一个进程里，手机和终端同时可用。[一手文档 + 旧实测 2.1.353] 这一条牵动上游「首个可用版本覆盖 SDK 会话」的安排，见 0.3 第 1 项。

### 0.2 对 Relay 的含义

- 票 00（启动对齐票）的前提基本成立：「接入任意已开终端」做得到，不会改变用户启动 Claude Code 的习惯。前提是 T1、T2 在 2.1.353 上复现旧实测；复现了就不需要为此回找用户，没复现就带原始发现回找。[推断，依据 0.1 第 1、2 条]
- relay-design 里的分层送达，每一层都有可观察的信号：
  - 本机常驻进程已落盘：Relay 自己的事。
  - mod 已取走：mod 经 Unix socket 长轮询取命令，取到后回报。旧项目连续跑过 2 小时，121 条命令一条不少，中位延迟 2 毫秒。[旧实测 2.1.337 §9.3]
  - Agent 已排队：`$.prompt.submit` 调用还没返回；会话记录里先出现一条 `queue-operation`（enqueue）。[旧实测 2.1.337 §9.4]
  - 已进入回合：`$.prompt.submit` 在回合开始时返回，随后 mod 收到 `turn.start`。[一手文档 plugins/mods/api «Start a turn from a background job»]
  - 结束：`turn.complete` 带结束原因 `answer` / `aborted` / `refusal` / `error`。[一手文档 plugins/mods/events；旧实测 2.1.353]
  - 有两处会断掉证据，都只能落到「待核对」，不能自动重发：mod 热重载时，旧实例来不及回报已提交的那句话（话其实进了会话）[旧实测 2.1.337 §9.4；旧项目 `packages/mod/docs/limits.md`]；话还在排队时进程被结束，这句话就丢了，`--resume` 后也不会补 [旧实测 2.1.337 §9.4]。
- 「一个答复只对一次请求有效」做得到：选择题在 mod 的 `tool.call` 事件里有 `tool_use_id`；权限请求的钩子输入里没有 `tool_use_id`[一手文档 hooks «PermissionRequest input»]，但每次请求都是一个单独的钩子进程，答复只能交回这个进程，天然一对一 [推断]。终端先答时，手机上的卡片要变成「已在电脑上处理」，靠什么信号判断待实测（T1、T2）。
- 本机加载了守卫（`/Library/Application Support/ClaudeCode/managed-settings.json` 存在，只有 `hooks` 一个键）[读代码：本机文件只读检查]，用户 mod 的 `classic.*` 事件（包括 `classic.PermissionRequest`）不会运行 [一手文档 + 旧实测]。所以权限请求只能放在插件 `hooks/hooks.json` 里的普通钩子上，不能写在 mod 里。
- 没找到 Claude Code 自带的 ACP（Agent Client Protocol，编辑器和 agent 之间的开放协议）接口：本机二进制字符串表里搜 `agent-client-protocol` 为 0 处（主程序是编译后的字节码，字符串表不完整），78 页文档、文档索引 `llms.txt` 和 `claude --help` 里都没有 ACP。[推断，依据这几处搜索] 所以接终端会话的适配器只能是 Claude Code 专用的 mod，加上 Relay 自定的本机协议；ACP 最多用在 SDK 路线，或者 Relay 内部的适配器边界上。[推断] 这和 ACP 调研（`docs/research/acp-protocol.md`）一致：现成的 Claude ACP 适配器 `claude-agent-acp` 也是经 SDK 自己拉起 Claude Code。
- mod 的钩子在 `-p` 和 SDK 会话里也运行 [一手文档 plugins/mods/overview «Where mods run»]。如果 Relay 还用 SDK 起会话，而 SDK 会话又加载了用户级插件，Relay 的 mod 会在里面再挂一遍，要靠 `session.start` 里的 `surface` / `isInteractive`（`-p` 会话是 `null` / `false`）识别出来，保持旁观 [旧实测 2.1.337 §9.2；是否加载见 T7]。

### 0.3 需要拍板的事项

1. **手机上新建的会话，用 SDK 起还是用后台会话起**
   - 发现（文档原文一行）：「If you resume the same session in two terminals or two `claude -p` runs at the same time, both write to one transcript. When you resume that session later, messages from one of them can be missing.」[一手文档 sessions «Branch a session»]；再加上 SDK 会话是 SDK 自己起的子进程、经 stdio 通信 [一手文档 agent-sdk/hosting «The subprocess model»]，终端附着不进去。
   - 用户会看到什么：
     - 用 SDK 起：手机上能看、能发、能答、能停；电脑终端里看不到这个会话的实时画面。要在电脑上接着干，得先在手机上点「交给电脑」（本机常驻进程结束 SDK 进程），再在终端输 `claude --resume <ID>`，之后它就是一个普通终端会话。
     - 用后台会话起：会话出现在 `claude agents` 里，电脑上 `claude attach <ID>` 直接进入同一个正在跑的会话，手机和电脑同时可用。能力应该和终端会话一样，缺口也一样（Esc 之后手机被拒、计划确认只做到一半）[推断：mod 在后台会话里加载和注入已实测，但没人附着时手机回答权限请求、选择题和计划确认没测过，列在第 4 节「后台会话路线」一条里]。
   - 选项：
     - 照上游安排，首个版本做 SDK 会话；
     - 改上游：首个版本里，手机新建的会话用 `claude --bg` 加同一个插件起，SDK 会话推后，留给没有终端的 Linux devbox（远程开发机）或无人值守场景；
     - 两种都做，新建时让用户选（relay-design 里写的「受支持的启动方式」）。
   - 推荐第二种：一个适配器（mod）同时覆盖两类会话，手机和终端看到的是同一个活会话，符合「手机操作的是同一个原生会话」和「终端保持可用」。SDK 独有的好处是不弹终端框、计划确认能完整切换模式，但在有终端的电脑上不是必需。第二种的风险：后台会话要求工作目录已被信任，否则直接失败 [旧实测 2.1.337 §9.2]；后台会话的环境来自后台服务而不是调用方，用户 shell 函数加的代理变量可能带不进去 [旧实测 2.1.337 §9.2]，要在第 4 节「后台会话路线」一条里实测；没人附着且空闲超过 1 小时的后台会话可能被后台服务停掉，再唤醒就是新进程 [一手文档 agent-view «The supervisor process»]。
   - 不决定会怎样：票 07（按两份清单实测的票）要把 SDK 和后台会话两条都测，工作量翻倍；实现时默认按上游走 SDK，用户从手机新建的会话在电脑终端里只能「接手」，不能「同看」。
   - 归属：这件事落在票 09（「Claude Code 接入方式」拍板票）。ACP 调研 `docs/research/acp-protocol.md` 从另一头得出同样的结论：经 ACP 适配器起的 Claude 会话，人回到终端续用时会出现两个写入者，要先关掉 ACP 会话再让终端接手。

## 1. 接入面 × 能力矩阵

符号：✓ 能做；△ 能做但有缺口（见表下注）；✗ 做不到；? 没有证据（括号里是第 4 节的测试编号）；— 不适用。格内的字是证据等级：文＝一手文档，码＝读代码，旧＝旧实测（版本见第 2 节），推＝推断。没标等级的 ✗ / △，依据和同一行其他格相同，见第 2 节对应小节；没写测试编号的 ?，属于本文不推荐采用的接入面，不打算测。

| 接入面 | 读事件 | 以本人语义注入 | 答权限请求 | 答选择题 | 答计划确认 | 停止回合 | 不锁终端 | 不污染草稿 | 识别终端退出 | 对启动习惯的要求 |
|---|---|---|---|---|---|---|---|---|---|---|
| A. Mod（插件内，配合本机常驻进程） | ✓ 文 旧 | △ 文 码 旧 ① | △ 码 ② | ✓ 旧（T2） | △ 旧（T3）③ | ✓ 文 旧 ④ | ✓ 旧 | ?（T4） | ✓ 文 旧 | 不换命令、不加参数；每个配置目录装一次；已开会话见 T5 |
| B. 钩子（插件 `hooks/hooks.json` 或 settings） | △ 文 ⑤ | ✗ 文 | ✓ 旧（T1） | △ 文 旧 ⑥ | ?（T3）⑦ | △ 文 ⑧ | ✓ 旧 ⑨ | ✓ 推 | △ 文 ⑩ | 随插件一起装；写在 settings 里就要改用户配置 |
| C. 后台会话：`--bg`、`attach`、`logs`、`stop`、`rm` | △ 文 旧 | ✗ 文 | ✗ 文 | ✗ 文（人在 agent view 里能答） | ✗ 推 | △ 文（停的是整个进程） | — | — | ✓ 文 | 要改用 `claude --bg` 起，或在会话里 `/background` |
| D. `claude agents --json`、`sessions/<pid>.json` | △ 文 旧（只有状态） | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | ✓ 文 | 不改 |
| E. Remote Control 及 SDK 的 `browser` / `bridge` 导出 | ✗ 文 码 ⑪ | ✗ ⑪ | ✗ ⑪ | ✗ ⑪ | ✗ ⑪ | ✗ ⑪ | — | — | — | 官方客户端：每个会话手动开，或设为默认开 |
| F. Channels（研究预览） | △ 文 | ✗ 文 旧 | ✓ 文 旧 | ✗ 旧 | ?（T11） | ✗ 码 | ✓ 旧 | ? | △ 推 | 每次启动都要加 `--dangerously-load-development-channels` 并点确认 |
| G. 跨会话收件箱 | ✗ | ✗ 文 旧 | ✗ 文 旧 | ✗ | ✗ | ✗ 旧 | △ 旧 ⑫ | ? | — | 不改启动；bypass 用户要放开 `crossSessionInbound` |
| H. SDK 自己起的会话 | ✓ 文 码 | ✓ 码 | ✓ 文 码 | ✓ 文 码 | ✓ 文 码 | ✓ 码 | — | — | ✓ 推 | 只适用于 Relay 自己起的会话 |
| I. SDK 对已开会话 `resume` / `fork` | ✗ 文 旧 ⑬ | ✗ ⑬ | ✗ | ✗ | ✗ | ✗ | — | — | — | — |
| J. 会话记录 JSONL（每行一条 JSON 的记录文件，只读） | △ 旧 ⑭ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ 推 | 不改 |
| K. OTel 遥测（OpenTelemetry 标准的指标和事件导出）、状态栏脚本（只读） | △ 文 | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ | OTel 要在启动环境或设置里配 |
| L. IDE 通道、`claude mcp serve`、deep link、MCP events | ✗ 文 | ✗ 文 | ✗ | ✗ | ✗ | ✗ | — | — | — | 各自另有前提，见 2.10 |
| M. 伪终端或 tmux 模拟按键、后台服务的控制 socket | ✗ | △ ⑮ | △ | △ | △ | △ | ✓ | ✗ ⑮ | — | 伪终端要求会话从一开始就由 Relay 托管 |

表下注：

1. ① 模型读到的是不加框的原话；但所有钩子看到的来源、会话记录都标明来自插件，终端里多一行灰字；终端按 Esc 停止后被拒，直到有人在终端输入。
2. ② 能替用户拒绝：`tool.call` 挂着 `next` 时返回 deny，会中止下面的权限框 [读代码，T1 一并验证]。不能替用户批准，批准走 B 行。
3. ③ 对话框能关，Claude 也照计划做，但会话可能仍在计划模式。
4. ④ 正在跑的 Bash 不会被杀，转到后台继续跑，跑完可能自己开一个回合。
5. ⑤ 每个事件起一个进程或发一次 HTTP 请求；逐段文字的 `MessageDisplay` 钩子会挡住显示，最多 10 秒。
6. ⑥ `PreToolUse` 返回 allow 加 `updatedInput` 是抢先作答，终端不弹框；不是两边同时可答。
7. ⑦ 文档说 `PermissionRequest` 返回 allow 加 `updatedInput` 会退出计划模式；旧实测里钩子关不掉计划框。
8. ⑧ `continue: false` 在钩子跑完后结束回合，只能等到下一个钩子点才生效。
9. ⑨ 阻塞等待中的 `PermissionRequest` 钩子不挡终端，框照常能答；但阻塞 `UserPromptSubmit` 这类钩子会卡住会话。
10. ⑩ `SessionEnd` 只在正常退出时跑，所有钩子共用 1.5 秒。
11. ⑪ 官方客户端（claude.ai/code、Claude App）能看会话、发消息，转发的权限框和选择题两边都能答；第三方要用未文档化的 alpha 接口，并拿用户的 claude.ai 登录令牌，条款不允许。
12. ⑫ bypass 模式下消息被扣住，终端弹出「Held message」框等人处理。
13. ⑬ resume 是另起一个进程写同一份记录，fork 是复制出新会话；都不是「同一个活会话」。
14. ⑭ 只追加整行，格式没有文档，没有「权限框弹出 / 关闭」这类记录；适合补历史，不适合当实时事件源。
15. ⑮ 打字就是往用户的输入框里打，必然和草稿混在一起；控制 socket 是内部协议，报错原文写着 "stop driving the control socket directly"。

### 1.1 推荐组合

**终端会话**（用户自己在终端里开的 `claude`）：

- 一个插件包，放在每个配置目录的 `skills/<插件名>/` 下，里面要有 `.claude-plugin/plugin.json`。这样的文件夹在每个会话启动时自动加载为 `<名字>@skills-dir`，不需要参数，也不需要安装命令。[一手文档 plugins/create «Make a plugin load in every session»；旧实测 2.1.337 §7 第 6 条]
- 插件的 `hooks/hooks.json` 里同时写两样 [一手文档 plugins/components «Hooks»，plugins/create]：
  - `modules`：mod 模块。在 `session.start` 里开始经 `$.http.fetch(url, { socketPath })` 长轮询本机常驻进程；上报 `turn.start` / `turn.step` / `turn.complete`、`tool.call`、`session.state`、`session.load`、`session.end`；手机发话用 `$.prompt.submit({ text, asUser: true })`；手机停止用 `$.turn.abort({ turnId })`；遇到选择题，在 `tool.call` 里调用 `next(e)` 后不等它完成，手机和终端谁先答就用谁的。
  - `hooks.PermissionRequest`：一个命令钩子（或 HTTP 钩子），把请求交给本机常驻进程后阻塞等待；手机答了就返回 allow / deny，等不到就什么都不返回，让终端框继续等人。
- 对启动习惯的影响：不换命令、不加参数。每个配置目录装一份。装的时候已经开着的会话，要输一次 `/reload-plugins`（能否免掉见 T5）。以后升级插件，skills 目录里的 mod 默认会在会话里自动热重载 [一手文档 env-vars `CLAUDE_CODE_PLUGIN_DIR_WATCH`]。会让它失效的情况：`--safe-mode`、设置 `disableAllHooks` [一手文档 plugins/mods/overview «Turn mods on or off»]；`--bare`（帮助原文 "skip hooks (those defined in settings and by installed plugins; …"）[读代码：本机 `claude --help`]；组织托管设置里的 `allowManagedModsOnly`（只关 mod，钩子照常）[一手文档 plugins/mods/admin «Stop user-installed mods from loading»]，或托管设置屏蔽 skills 目录插件 [一手文档 plugins/loading «Skills-directory plugins blocked by managed settings»]。本机托管设置目前没有这些键 [读代码：本机文件只读检查]。
- 不采用：Channels（每次启动都要加参数）、跨会话收件箱（不是本人语义，bypass 下会被扣）、Remote Control（第三方不能用）、伪终端按键（污染草稿）。

**SDK 会话**（Relay 自己起的会话）：

- 在 Mac 上推荐不用 SDK，手机新建的会话改用 `claude --bg` 加同一个插件起，见 0.3 第 1 项。
- 如果仍然做 SDK 会话：`query()` 用流式输入；`canUseTool` 回答权限请求、选择题和计划确认，计划批准后用 `setPermissionMode` 切模式；用 `interrupt()` 停止；会话默认落盘，之后可以 `claude --resume` 接手。要转到终端时，先结束 SDK 进程，再 `claude --resume <ID>`，常驻进程随后经 mod 接管这个新进程；绝不两边同时开。
- 对启动习惯的影响：没有，这些会话的启动用户不用管。

## 2. 证据

### 2.1 Mods（插件里跑在进程内的钩子模块）

是什么、在哪运行、怎么加载：

- mod 是插件里用 JS/TS 写的钩子模块，列在插件 `hooks/hooks.json` 的 `modules` 键里。[一手文档 plugins/components «Hooks»] 2.1.287 起默认启用。[一手文档 plugins/mods/overview]
- 运行范围：交互式终端会话；`-p` 和 SDK 会话（钩子运行，不能画界面）；Remote Control 会话（钩子在本机运行）。[一手文档 plugins/mods/overview «Where mods run»] 后台会话里也加载：后台会话的 `session.start` 和终端会话一样是 `surface: "terminal"`、`isInteractive: true`。[旧实测 2.1.337 §9.2 第 5、12 条]
- **不用在启动时预留插件目录**：用户级 `skills/<名字>/` 下带 `.claude-plugin/plugin.json` 的文件夹，每次会话启动时自动加载，`claude plugin init` 的帮助原文是 "Scaffold a new plugin at ~/.claude/skills/<name>/ (auto-loads next session as <name>@skills-dir)"。[一手文档 plugins/create «Make a plugin load in every session»；`claude plugin init --help`] 旧项目实测过：把测试 mod 放进 `~/.claude-ng2/skills/fs-inject-test/`，不带任何插件参数、加载完整用户设置（bypass、用户自己的 hooks、状态栏）起普通会话，mod 自动加载，以用户身份注入成功。[旧实测 2.1.337，2026-12-05，§7 第 6 条]
- **中途加载**：文档原文 "If you install or update a mod from your shell while a session is open, run `/reload-plugins`"。[一手文档 plugins/mods/overview «Install or update a mod»] `/reload-plugins` 会把磁盘上的插件变化应用到正在运行的会话；在没有交互式终端的会话里只有手打才生效，并且 "isn't available over a remote connection"。[一手文档 plugins/cli-reference «/reload-plugins»、«Sessions without an interactive terminal»] 2.1.339 的 changelog 写着 "Changed open sessions to load newly installed plugins on their own, instead of asking or waiting for `/reload-plugins`"，但它说的是「安装」的插件，直接放进 skills 目录的文件夹算不算，没有证据，见 T5。[一手文档 changelog 2.1.339]
- 中途加载后，这个插件的 `session.start` 会补跑一次：声明原文 "Fires once per process for each loaded plugin, before the first prompt, then once per fresh load of one (never `/clear`)… A later one runs its hooks alone: an enable, a worker respawn, or a reload"。[读代码 mods 类型声明 `EngineEventOf['session.start']`] 所以 mod 中途装上后也能连上本机常驻进程 [推断]。
- 已加载的 mod 代码有变化时，skills 目录里的 mod 默认自动热重载（"reload in sessions that take more than one prompt"）。[一手文档 env-vars `CLAUDE_CODE_PLUGIN_DIR_WATCH`]
- 两个配置目录是两个互不相通的实例：`claude agents --json` 只列自己那边的会话，跨实例续接会失败 [旧实测 2.1.337 §9.2 第 8 条]，所以每个配置目录要各装一份 [推断]。

读事件：

- `turn.start` / `turn.step` / `turn.complete`，`turn.complete` 的结束原因是 `answer` / `aborted` / `refusal` / `error`。[一手文档 plugins/mods/events] 实测 `turn.complete` 能拿到最终回答、结束原因和 token 用量 [旧实测 2.1.337 §7 第 4 条]；`turn.step` 一个步骤里 82 个文本分块在 1.73 秒内到齐，要先合批再发 [旧实测 2.1.337 §9.3 第 4 条]。
- `tool.call`：每次工具调用都会触发，包括 AskUserQuestion（选择题工具）和 ExitPlanMode（计划确认工具）。声明原文 "Each `next(e)` runs the hooks beneath, then core (the permission prompt, the tool itself). `{ deny: reason }` refuses and `{ result }` answers in place of `next`… returning with `next` pending aborts what runs beneath."[读代码 mods 类型声明 `EngineEventOf['tool.call']`]
- `session.state`：`status` 是 `busy` / `waiting` / `idle`，`waitingFor` 里有 `'permission prompt'`、`'input needed'`、`'dialog open'` 等，和 `claude agents --json` 用同一套词。[读代码 mods 类型声明 `SessionState`]
- `session.load`（resume、`/clear`、branch、rewind 换会话时）、`session.end`、`session.stop`（Esc、Ctrl+C 或客户端 Stop 触发，`$.turn.abort` 不会触发）。[读代码 mods 类型声明 `EngineEventOf`] `/clear` 时依次收到 `session.load`、`session.end`（`reason: "clear"`）、`session.load`（新 ID）。[旧实测 2.1.337 §9.4 第 5 条]
- 守卫加载时，用户 mod 的 `classic.*` 一组钩子不运行。[一手文档 plugins/mods/admin «Know which hooks of a user's mod don't run»] 本机实测：守卫每次都跳过探针的 `classic.SessionStart`、`classic.PermissionRequest`、`session.compact`，debug 日志写 `bypassed by cc-plugin-sec-default (tier user)`；`session.start`、`session.end`、`session.load`、`turn.start`、`tool.call` 正常收到。[旧实测 2.1.337 §9.4 第 1 条]

以本人语义注入：

- 文档原文："Claude reads the text after a sentence that names your mod as the sender. To send it as the user's own words, without that sentence, add `asUser: true`. The call waits until the session is idle and then starts a new turn. It resolves when that turn starts."[一手文档 plugins/mods/api «Start a turn from a background job»]
- 声明补充："The origin every hook sees stays `{ kind: 'plugin', name, asUser: true }` and the transcript still names the plugin; `@file` mentions and pasted images are not expanded for a plugin's prompt"；"The turn is listed in /rewind, as a typed prompt is"；`wait: false` 让这句话进入正在跑的回合，"It interrupts nothing"。[读代码 mods 类型声明 `PromptSubmitArgs`]
- 终端里显示为一行灰字 `› Prompt from the fs-inject plugin`，下面的 `❯ <原话>` 和手敲的一样；bypass 模式下照常执行，不被扣留。[旧实测 2.1.337 §7 第 1、4.1 条] 会话记录里这条带 `origin: {kind: "plugin", name, asUser: true}`、`queuePriority: "later"`，前面先有一条 `queue-operation`（enqueue）。[旧实测 2.1.353，旧项目 `docs/research/m6-transcript.md`]
- **Esc 之后被拒**：文档列出的拒绝原因有 "the session was stopped and nobody has sent input since"。[一手文档 plugins/mods/api «Calls and background work after the user interrupts a turn»] 2.1.353 实测：终端按 Esc 后插件提交 11 次被拒 11 次；在终端输入一句之后恢复。[旧实测 2.1.353，2026-12-18，旧项目 `docs/research/m6-abort-and-queue-head.md` §0] 只在权限框上按 Esc 不算。[旧实测 2.1.337 §7 第 5 条]
- 由插件自己中断（`abort`）后，扣着的下一句照常执行，不被拒。[旧实测 2.1.353，同上 §0「observe」跑法]
- `$.command.run` 能触发斜杠命令；命令自带的确认框会出现在终端里，要在电脑上答。[旧实测 2.1.337 §7 第 2 条]

回答原生请求：

- 选择题：在 `tool.call` 里有三种情况。不调 `next(e)`、直接返回 `{result: {questions, answers}}`，终端不弹框；先调 `next(e)` 让终端弹出原生框，过后 mod 自己返回答案，终端框自动关掉、Claude 拿到 mod 的答案，记录里每次提问只有一条工具结果，等 5、30、150 秒后再答都生效；终端先答，mod 从 `next(e)` 拿到终端的答案。没测过：终端按 Esc 取消、多个问题、多选、自由文本。[旧实测 2.1.337 §9.4 第 2 条] 2.1.353 上要注意时限：2.1.339 起 mod 钩子自身最多执行 40 秒，"not counting time inside `next` or a mods API call other than `$.clock.sleep`" [一手文档 plugins/mods/reference «Limits»]。所以等手机答案时，钩子要挂在 `next(e)` 或 `$.http.fetch` 长轮询上，不能用 `$.clock.sleep` 轮询；用别的方式等（比如等一个由定时器回调兑现的 Promise）算不算执行时间，文档没写，见 T2 [推断]。
- 计划确认：mod 返回 `{result: {plan, isAgent: false}}`（直接返回或先弹框再返回都一样），对话框关掉，Claude 以为计划已批准并开始做，但会话仍停在计划模式（状态栏 `⏸ plan mode on`），之后每次写文件都要授权。在终端原生框里批准则正常退出计划模式。mods 接口里没有切换权限模式的办法。[旧实测 2.1.337 §9.4 第 3 条] 补救做法实测有效：之后第一次弹授权框时，由 `PermissionRequest` 钩子返回 allow 加 `setMode: acceptEdits`，会话就切出计划模式；从 bypass 用 Shift+Tab 进计划模式的会话，批准后写文件、跑 Bash 都不再询问。[旧实测 2.1.337 §9.4 第 7 条]
- 权限请求：mod 批准不了正在弹着的权限框。守卫加载时，mod 的批准不能越过 ask 规则 [一手文档 plugins/mods/admin «Know what happens by default»]；声明原文 "Where a `tool.check` hook can only tighten the call, a mod's allow counts as no answer" [读代码 mods 类型声明 `PermissionRequestDecision`]；权限框 "drawn by the engine alone" [读代码 mods 类型声明 `RenderComponent` 的说明]。拒绝可以：`tool.call` 挂着 `next` 时返回 deny，按声明会中止下面的权限框 [读代码，推断，T1 验证]。

停止回合：

- `$.turn.abort({ turnId })`：声明原文 "Cancels the main loop's running model turn"。[读代码 mods 类型声明 `$.turn.abort`] 2.1.353 实测 103 轮：`abort` 执行后 3–40 毫秒回报完成，`turn.complete`（`aborted`）再晚 0–3.3 秒，中间会话一直报 `busy`；中断落在 Bash 执行中时，命令没被杀，转成后台 shell，跑完后 Claude Code 自己开一个回合（用户条目的 `origin` 是 `{kind: 'task-notification'}`）。[旧实测 2.1.353 旧项目 `docs/research/m6-abort-and-queue-head.md` §0]

不锁终端、草稿、退出：

- 不锁终端：mod 的钩子立即返回，长轮询用 `$.clock.after(0, …)` 一轮接一轮串起来，终端照常可用。[旧实测 2.1.337 §9.3 第 2 条] 限制：钩子自身最多执行 40 秒，`$.http.fetch` 每次最多 30 秒 [一手文档 plugins/mods/reference «Limits»]，所以每轮长轮询要短于 30 秒（旧项目用 25 秒）。
- 草稿：`$.prompt.read()` 能读到 "The person's prompt box as it stands: the draft and where the cursor is"，mod 可以提交前先看有没有草稿。[读代码 mods 类型声明 `$.prompt.read`] 2.1.339 的 changelog 原文 "Changed permission prompts and questions to wait while you have an unsent message: send, clear or stash it (Ctrl+S) to answer"，原生框不会盖过草稿。[一手文档 changelog 2.1.339] 钩子丢弃一句话时，"The user gets the text back in the prompt input"；如果插件提交的话也这样处理，手机的话会写进终端输入框。[一手文档 plugins/mods/events «Stop a prompt»；对插件提交是否同样处理，见 T4] 还有一条路：用户在输入框第一行按 ↑，会把排队的消息 "puts them in the input box, one per line, ahead of any text you had typed" [一手文档 interactive-mode «Take back what you queued»]；手机的话如果在会话忙时进了同一个队列，可能被这样拉进终端草稿（会话记录里插件提交前确有 `queue-operation`，见上文）[推断，T4]。`$.prompt.submit` 本身会不会动草稿，没有任何实测。
- 识别退出：`session.end` 有 1.5 秒预算 [一手文档 plugins/mods/reference «Limits»]；进程崩溃时不会触发，但长轮询会断，本机常驻进程能察觉 [推断]；`<配置目录>/sessions/<pid>.json` 带 `pid` 和 `procStart`，可以防进程号被复用 [旧实测 2.1.353 旧项目 `docs/research/m6-adapter-endpoint.md`]。
- 本机通道：mod 经 `$.http.fetch(\`${BRIDGE_ORIGIN}${path}\`, { socketPath, … })` 走 Unix socket 连本机常驻进程。[读代码：旧项目 `packages/mod/src/hooks.ts` 的 `transportOf`] 风险：组织如果不允许 WebFetch，`$.http.fetch` 会被拒 [一手文档 plugins/mods/admin «Know what happens by default»]；本机目前可用 [旧实测 2.1.353]。

### 2.2 Hooks（命令或 HTTP 钩子）

- 写法：插件的 `hooks/hooks.json` 用顶层 `"hooks"` 键，格式和 settings 里的 `hooks` 一样；同一个文件里还能有 `modules` 键。[一手文档 plugins/create、plugins/components «Hooks»] 钩子类型有 `command`、`http`、`mcp_tool`、`prompt`、`agent`；HTTP 钩子把输入 JSON POST 到 `url`，响应格式和命令钩子相同。[一手文档 hooks «Hook handler fields»、«HTTP hook fields»]
- 守卫不影响它：即使组织用 `allowManagedModsOnly` 关掉用户 mod，"Users' other customizations keep working: their hooks in settings files and in plugins' `hooks/hooks.json`, status lines, and `/goal` aren't affected"。[一手文档 plugins/mods/admin «Stop user-installed mods from loading»]
- `PermissionRequest`："Runs when Claude Code is about to ask you for permission"；遇到 `--permission-prompt-tool` 或 SDK 的 `canUseTool` 时，"the hooks run alongside your host, and whichever decides first applies"。[一手文档 hooks «PermissionRequest»] 交互式终端里的实测：钩子和终端确认框同时存在；钩子什么都不返回，框留着等人答；钩子返回 allow，框自动关掉、命令照常执行；立即返回 allow 时框会闪一下。（当时用 `--settings` 只给测试会话加钩子。）[旧实测 2.1.337 §9.4 第 4 条]
- 输入里有 `session_id`、`transcript_path`、`cwd`、`permission_mode`、`tool_name`、`tool_input`、`permission_suggestions`，没有 `tool_use_id`。[一手文档 hooks «PermissionRequest input»]
- 超时：`command` / `http` 钩子默认 600 秒，可用 `timeout` 字段改；超时后 "renders no decision"。[一手文档 hooks «Timeouts»] 和实测的「不返回则框留着」一致，所以超时只意味着手机不能再答，终端照样能答 [推断]。
- 计划确认：文档原文是 ExitPlanMode 的 allow "also needs `updatedInput`, or Claude Code ignores it and still shows the prompt"，并且 "When the hook approves, Claude Code exits plan mode and restores whatever permission mode was active before you entered plan mode"，但 "it can't clear context and start a fresh implementation session the way the dialog can"。[一手文档 hooks-guide «Auto-approve specific permission prompts»] 旧实测里钩子对 ExitPlanMode 返回 allow（或 allow 加 `setMode`）都关不掉计划框 [旧实测 2.1.337 §9.4 第 4 条]，记录里没写当时带没带 `updatedInput`，见 T3。
- 选择题：`PreToolUse` 返回 `permissionDecision: "allow"` 加 `updatedInput.answers`，终端不弹框，显示 `⏺ Answered Claude's questions: …`。[一手文档 hooks «Tools that require user interaction»；旧实测 2.1.337 §5]
- 停止：通用字段 `continue: false` 让 Claude 在钩子跑完后结束回合。[一手文档 hooks «JSON output»] 只能等到下一个钩子点。
- 读事件：`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`PermissionRequest`、`Notification`（`permission_prompt` 约 6 秒后才发）、`Stop`、`StopFailure`、`Interrupt`、`SessionStart`、`SessionEnd`、`MessageDisplay`（逐批显示文字，默认 10 秒超时，期间挡住显示）等。[一手文档 hooks] 不能以本人语义注入：`asyncRewake` 送给 Claude 的是 system reminder。[一手文档 hooks]
- settings 里的钩子改了即时生效（"Claude Code watches your settings files and reloads them when they change"）。[一手文档 settings «When edits take effect»]
- 副作用：只要有任何 `PermissionRequest` 钩子，环境变量 `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS` 对危险删除的放行就失效。[一手文档 permission-modes «Why the critical-path removal prompt stays on»] 只影响设了这个变量的人 [推断]。

### 2.3 后台会话、`attach` 与 agent view

- `claude --help` 里 `--bg` 的原文："Start the session in the background and return immediately. Prints the id that `claude attach`, `logs`, `stop` and `rm` take; `claude agents` lists them. With --resume <session-id>, continues that session in the background under the same ID, or starts a copy and says so when the session is already running"。没有 `claude ls`，列表命令是 `claude agents`。[读代码：本机 `claude --help`]
- `claude attach --help` 原文："Open the background session in this terminal (← to return to agent view · ctrl+z to drop back to your shell). The session keeps running either way."[读代码：本机 `claude attach --help`]
- 终端里直接开的会话和终端绑定："a session started by running `claude` directly is tied to that terminal and ends when it closes, unless you send it to the background"。[一手文档 agent-view «How background sessions are hosted»] 可以用 `/background`（`/bg`）或在空输入框按 ← 移到后台，带上 `--plugin-dir`、`--settings` 等参数。[一手文档 agent-view «Send the session to the background»]
- agent view 的 peek 面板里，人可以回复：会话在忙时回复进入消息队列，回复正好是 `/stop` 时 "stops the session at once"；有预设选项的问题可以按编号答；但权限框和其他对话框 "replying doesn't answer it. To answer the dialog, attach"。[一手文档 agent-view «Peek and reply»] 没有给程序用的官方回复命令或接口 [一手文档 agent-view «Manage sessions from the shell»]。
- 后台服务（supervisor，托管后台会话的常驻进程）的控制 socket 能 `list`、`dispatch`、`reply`、`kill`，`reply` 是把文字用括号粘贴写进会话的伪终端；这是内部协议，版本不一致会拒绝（`ESKEW`），报错原文写着 "stop driving the control socket directly"。[读代码：旧项目读 2.1.337，§6]
- 实测细节 [旧实测 2.1.337 §9.2；2.1.353 旧项目 `docs/research/m6-acceptance.md`]：
  - 短 ID 是会话 ID 的前 8 位；`--bg --resume <完整 ID>` 保持同一个会话 ID；`--resume` 要传完整 ID，否则另起副本。
  - 续接失败时退出码照样是 0，约 10–12 秒后任务状态才变成 `failed`。
  - 未信任的目录：退出码 1，提示 `Workspace not trusted. Run claude in <dir> once and accept the trust prompt, then retry.`
  - 后台会话跑在后台服务预先拉起的备用进程（`claude bg-spare`）里，环境来自后台服务，调用 `claude --bg` 时设的环境变量传不进去；`--bg --session-id` 会被忽略。
  - `claude logs` 输出的是画面原始字符（含控制符），不适合程序解析。
- 空闲且没人附着超过 1 小时的会话可能被停掉。[一手文档 agent-view «The supervisor process»] 另一个进程开着同一会话时，agent view 打开会被拒："Can't open — this session is running in another terminal"。[一手文档 agent-view «Opening a session says the conversation is already open»]

### 2.4 状态读取：`claude agents --json` 与 `sessions/<pid>.json`

- `claude agents --help`："Print active sessions (interactive and background) as a JSON array and exit (for scripts; works without a terminal)"。[读代码：本机 `claude agents --help`] 文档："`claude agents --json` is the supported way to read session state from outside Claude Code"。[一手文档 agent-view «Read session state from a script»] 条目字段有 `pid`、`id`、`cwd`、`kind`、`startedAt`、`sessionId`、`name`、`status`、`state` [旧实测 2.1.353 旧项目 `docs/research/m6-spawn-and-resume.md`]，以及 `waitingFor` [一手文档 agent-view «List sessions as JSON»]。本次按规矩没有运行它。
- `<配置目录>/sessions/<pid>.json`：每个运行中的会话一份，"used to detect concurrent sessions and crashes"，退出时删除。[一手文档 claude-directory «Cleaned up automatically»] 本机看到的键名：`cwd`、`entrypoint`、`kind`、`messagingSocketPath`、`name`、`pid`、`procStart`、`sessionId`、`status`、`statusUpdatedAt`、`version` 等。[读代码：本机文件只读检查] 格式没有文档，升级可能变。

### 2.5 Remote Control 与 SDK 的 `browser` / `bridge` 导出

- 是什么：让 claude.ai/code 和 Claude App 遥控本机会话。要求 Pro / Max / Ultra / Team / Enterprise 订阅，不支持 API key；可以用 `claude remote-control`、`claude --remote-control`、会话里 `/remote-control` 开启，或在设置里默认开启。[一手文档 remote-control] 本机只发出站 HTTPS，"registers with the Anthropic API and polls for work"，会话内容存在 Anthropic 服务器上。[一手文档 remote-control «Connection and security»] 转发的权限框和 AskUserQuestion "open until you answer them"；"each Claude Code instance supports one remote session at a time"。[一手文档 remote-control «Limitations»] 2.1.339 起默认开启前会先在终端里问。[一手文档 changelog 2.1.339]
- 第三方客户端没有文档：在文档站搜 `attachBridgeSession`、`claude-agent-sdk/bridge`、`claude-agent-sdk/browser`，没有一页讲它们 [一手文档：2026-12-21 站内搜索]；SDK 的 README 也没提。[读代码]
- `browser-sdk.d.ts`（客户端一侧）：`query({ … sse: { streamUrl, sendUrl, sessionId, headers, … } })`，流地址形如 `…/v1/code/sessions/{id}/events/stream`，`headers` 要带 `Authorization`，注释写 "the SDK cannot determine the host surface (web / iOS / Android / desktop)"。[读代码 `@anthropic-ai/claude-agent-sdk` 包内 `browser-sdk.d.ts` 的 `query`]
- `bridge.d.ts`（会话进程一侧，也就是 Remote Control 里 CLI 自己的角色）：标 `@alpha`，"separate versioning universe… breaking changes here do NOT bump the package major"；`attachBridgeSession` 返回能写消息、回控制请求、报状态的句柄；`fetchRemoteCredentials` 的说明是 "Each call bumps worker_epoch… the call IS the worker register"，`onClose` 有 4090（epoch superseded）；`createCodeSession` 写着 "Callers supply their own OAuth token"。[读代码：包内 `bridge.d.ts` 的 `attachBridgeSession`、`fetchRemoteCredentials`、`createCodeSession`] 由此推断：用它去接一个正在跑的会话，等于抢走 CLI 自己的连接，不是多加一个客户端 [推断]。
- 条款原文："Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow."[一手文档 legal-and-compliance «Authentication and credential use»]
- 结论：Relay 不能基于它。[推断，依据以上三条]

### 2.6 Channels（研究预览）

- 前提：claude.ai 登录或 Console API key；Team / Enterprise 组织要开启；不在白名单里的自写 channel 要用 `--dangerously-load-development-channels plugin:<名字>@<来源>` 或 `server:<名字>`，并在确认框里同意；只在交互式会话里有效，`-p` 和 SDK 里忽略。`--channels` 不出现在 `claude --help` 里。[一手文档 channels «Restrict which channel plugins can run»；读代码：本机 `claude --help`]
- 权限转发："Both stay live: you can answer in the terminal or on your phone, and Claude Code applies whichever answer arrives first and closes the other"；只覆盖工具使用的授权，不覆盖项目信任、MCP 同意。请求是 `notifications/claude/channel/permission_request`（`request_id`、`tool_name`、`description`、`input_preview`），答复是 `notifications/claude/channel/permission`（`request_id`、`behavior`），ID 对得上才生效，重复的丢弃。[一手文档 channels-reference «Relay permission prompts»]
- 消息以 `<channel source="…">` 进入会话，不是本人原话。[一手文档 channels-reference]
- 实测：Write 和 MCP 工具的授权都转发了，服务器回 allow 后终端框自动关闭；AskUserQuestion 只在终端弹出，服务器收不到；斜杠命令不执行；措辞含 "bypass" 的一条指令被当成不可信内容拒绝；每次启动都弹确认框。[旧实测 2.1.337 §3] 协议里没有中断通知。[读代码：旧项目读 2.1.337，§3]
- 结论：它是文档里唯一明说「两边都能答、先到者生效」的第三方通道，但每次启动都要加参数点确认，等于改启动习惯；只在 T1 失败时作为后备（T11）。

### 2.7 跨会话收件箱

- 每个会话有一个收件箱 Unix socket（`/status` 里的 Peer address，或环境变量 `CLAUDE_CODE_MESSAGING_SOCKET`），用于 "a script or hook to post into a session"。收到的消息 "came from another session, not from you"，对方 "can't approve anything"，命令也不执行；会话空闲时开新回合，忙时在工具调用之间送达；bypass 模式下默认扣留，要在终端点确认，除非设置 `crossSessionInbound: "accept"`。[一手文档 cross-session-messaging «How a session treats an incoming message»、«Message sessions on other machines»]
- 实测：两行 JSON（先 `{"type":"auth","token":…}`，再 `{"msgV":1,"type":"user",…}`）；终端显示 `› Message from @…`；bypass 下终端弹出 "Held message from another session …"；注入的指令触发的权限框只能在终端答；`priority: "now"` 也不能打断正在跑的命令。[旧实测 2.1.337 §2]

### 2.8 Agent SDK

- 进程模型："When your code calls query(), the SDK spawns a separate claude CLI process and talks to it over stdio"，一个会话一个子进程。[一手文档 agent-sdk/hosting «The subprocess model»]
- 选项：`resume`、`sessionId`、`forkSession`、`resumeSessionAt`、`persistSession`、`sessionStore`（`@alpha`）；`sessionId` 的说明是 "Cannot be used with continue or resume unless forkSession"。[读代码：包内 `sdk.d.ts` 的 `Options`] CLI 对应 `--resume`、`--session-id`、`--fork-session`。[读代码：本机 `claude --help`]
- 原生请求：`canUseTool` 处理授权和 AskUserQuestion [一手文档 agent-sdk/user-input]；`-p` 模式下 AskUserQuestion 和 ExitPlanMode 只在有授权宿主（如 `canUseTool`）时才提供给模型 [一手文档 hooks «Tools that require user interaction»]；`CanUseTool` 的说明里 "permission prompts have no park deadline"；还有 `onUserDialog` / `supportedDialogKinds`，说明里写 "on a multi-client session another attached client may be the declared renderer"。[读代码：`sdk.d.ts` 的 `CanUseTool`、`Options.onUserDialog`] 计划批准后可以 `setPermissionMode` 切模式。[读代码：`sdk.d.ts` 的 `Query.setPermissionMode`]
- 停止与输入：`interrupt()`，新版 CLI 会回执还会继续执行的排队消息（`still_queued`）；`streamInput()` 送用户消息。[读代码：`sdk.d.ts` 的 `Query.interrupt`、`Query.streamInput`] 注意默认行为和终端 Esc 不同："without the declaration, an interrupt kills background tasks"，要只停当前回合，得声明 `perTaskStopAffordance`。[读代码：`sdk.d.ts` 的 `Options.perTaskStopAffordance`]
- 列会话：`listSessions`、`getSessionInfo`、`getSessionMessages`；`SDKSessionInfo` 里没有「是否有进程在跑」的字段，判断不了终端是否正开着这个会话。[读代码：`sdk.d.ts`]
- **和仍在运行的终端会话并发**：
  - 文档："If you resume the same session in two terminals or two `claude -p` runs at the same time, both write to one transcript. When you resume that session later, messages from one of them can be missing. To keep both conversations, add `--fork-session`"。[一手文档 sessions «Branch a session»]
  - 实测：终端开着同一会话时，`claude -p --resume <同一 ID>` 照样运行，没有锁，也没有分叉出新 ID，新回合追加进同一份记录；终端看不到这些回合；之后在终端问上一次回复，答的是无头回合之前的内容，记录里出现两条 `parentUuid` 分支。[旧实测 2.1.337 §4]
  - `--fork-session` / `forkSession` 得到的是新 ID 的副本，不是同一会话。[一手文档 sessions]
- **SDK 会话之后能否在终端里接着用同一个活进程**：不能。SDK 子进程的 stdio 被 SDK 占着，`claude attach` 只能打开后台服务托管的后台会话（见 2.3 的帮助原文），SDK 子进程不归后台服务管 [推断，依据 2.3 和本节第一条]。能做的是：结束 SDK 进程后在终端 `claude --resume <ID>`，新进程接着同一份记录 [一手文档 sessions；是否完整接上见 T7]。
- SDK 类型里的「多客户端会话」不是本机程序能用的附着口：`supportedDialogKinds` 的说明写 "On multi-client (remote) sessions the first attached client's declaration wins"；`hooks_applied` 的说明写 "a client joining a remote session another client configured"；`liveReply` 说的是 "the CLI writes to the session through CCR (a cloud session's worker, or a Remote Control worker)"。[读代码：`sdk.d.ts` 的 `Options.supportedDialogKinds`、`hooks_applied`、`liveReply`] 由此看，多客户端只存在于经 CCR（Claude Code Remote，官方远程会话的后端）的云端会话和 Remote Control 会话里，本机经 stdio 起的 SDK 会话只有一个客户端 [推断]。
- SDK 会话里，Relay 插件的钩子也会跑：`PermissionRequest` 钩子和 `canUseTool` 并行、谁先决定算谁 [一手文档 hooks «PermissionRequest»]；用户级插件会不会加载进 SDK 会话，取决于 `settingSources` / `plugins` 选项 [读代码：`sdk.d.ts` 的 `Options.settingSources`、`Options.plugins`；实际行为见 T7]。

### 2.9 会话记录 JSONL

- 位置：`~/.claude/projects/<项目>/<会话 ID>.jsonl`（其他配置目录同理）[一手文档 sessions]；不加密 [一手文档 claude-directory]。
- 实测：只追加整行；手敲的提示词带 `promptSource: typed`，插件提交的带 `origin.kind: "plugin"`；有很多不带 uuid 的条目类型，例如 `session-owner`、`call-started`；`/clear` 后新文件以 `derived-from`（`via: "clear"`）开头；并行工具和钩子附件会让 `parentUuid` 分叉。[旧实测 2.1.353 旧项目 `docs/research/m6-transcript.md`] Bash 结果里没有退出码和耗时字段。[旧实测 2.1.337 §9.4 第 5 条]
- 用途：给手机补历史；不当实时事件源，也看不出原生请求的开关 [推断]。

### 2.10 其他口子

- OTel：事件有 `claude_code.user_prompt`、`tool_result`、`api_request`、`tool_decision` 等，靠启动环境或设置配置，托管设置可以锁定导出地址。只读、批量导出。[一手文档 monitoring-usage]
- 状态栏脚本：Claude Code 把会话 JSON 从 stdin 交给脚本，按事件触发，另可设 `refreshInterval`。只读。[一手文档 statusline]
- IDE 通道：IDE 起一个 MCP 服务器，CLI 去连；锁文件在 `~/.claude/ide/<端口>.lock`，WebSocket 加 `X-Claude-Code-Ide-Authorization` 头；内部的 diff、选区类调用被过滤，模型只看得到 `mcp__ide__getDiagnostics`；要在 IDE 的终端里或用 `/ide`、`--ide` 连上。[一手文档 jetbrains «The built-in IDE MCP server»] 冒充 IDE 也只能拿到这条通道里的东西，不能注入提示词 [推断]。
- `claude mcp serve`：把 Claude Code 的工具经 stdio 以 MCP 服务器提供出去，不是接入某个会话。[一手文档 mcp]
- deep link：`claude-cli://` 链接在新终端窗口里打开 Claude Code，提示词预填但不发送，要用户按回车。只能新开。[一手文档 deep-links]
- MCP events（公开测试，2.1.345 起）：让 Claude 订阅 MCP 服务器的事件；要在启动时设 `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`，bypass 模式下不能订阅，20 次回应之后没有用户消息就停。不是本人原话，用户又常用 bypass，不适用。[一手文档 mcp «Subscribe to events from an MCP server»]
- 伪终端（PTY，程序模拟出的终端）或 tmux 模拟按键：打字就是往用户的输入框里打，必然和草稿混在一起，relay-design 的接入策略也不允许盲目按键 [推断；`docs/kickoff/relay-design.md` 接入策略]。

## 3. 未解决

1. 2.1.353 上，权限请求和选择题是否仍能「两边都能答、先到者生效」：现有证据都是 2.1.337 的（T1、T2）。如果不成立，终端会话就只能抢先答（终端不弹框）或只能在电脑上答，要带原始发现回找上游。连带两个时限：权限钩子的 `timeout` 能设多大；mod 钩子 40 秒的执行上限下，选择题能挂着等多久（T1、T2）。
2. 计划确认能否从手机完整批准：文档和旧实测说法不一致（T3）。
3. 手机发话会不会弄乱终端里没发出去的草稿：没有任何实测（T4）。
4. 已开会话能否不输 `/reload-plugins` 就加载新插件（T5）。
5. 终端先答了权限框或选择题，手机侧靠什么信号撤下卡片：钩子进程会不会被取消、`next(e)` 何时返回（T1、T2）。
6. 后台会话路线的环境（代理变量）和信任要求在 2.1.353 上的表现，以及没人附着时手机能否回答三类原生请求（T9）。
7. 2.1.353 上，终端开着某会话时，外部 `--resume` 是否仍然不拦（T6）。
8. SDK 会话是否出现在 `claude agents --json`，以及用户级插件会不会加载进 SDK 会话（T7）。
9. 测不了、只能记风险的：公司以后在托管设置里加 `allowManagedModsOnly`、屏蔽 skills 目录插件或禁止 WebFetch，mod 路线会失效（钩子仍在）[一手文档 plugins/mods/admin]；Linux devbox 上 mod 和后台会话的表现不在本次范围；Remote Control 在国内蜂窝网络下的可达性没查（反正第三方不能用）。

## 4. 待实测清单

**共同准备**（每条都按这个来，除非另说）：

- 测试目录：在已信任的目录下新建空目录 `~/Developer/personal/simples/relay-probe/`（旧项目确认过 `simples` 已信任，子目录继承信任）。不要放在会话临时目录下：那里的项目级插件不加载 [旧实测 2.1.337 §9.2 第 11 条]。
- 探针插件放在测试目录的项目级 `.claude/skills/relay-probe/` 下，只对在这个目录里开的会话生效，不动用户配置。文件：
  - `.claude-plugin/plugin.json`；
  - `hooks/hooks.json`：`{"modules": ["./probe.ts"]}`，需要时再加 `"hooks"` 键；
  - `probe.ts`：每个事件记一行 JSON 到测试目录的 `events.jsonl`（用 `$.fs` 写，或 `$.process.run` 调 shell 追加）；用 `$.clock.every` 每秒读一次测试目录的 `cmd.json`，按里面的指令调用 `$.prompt.submit`、`$.turn.abort`、`$.prompt.read`，结果写回 `events.jsonl`。
  - `perm-hook.sh`：把 stdin 存成 `perm-req-<时间>.json`，`trap` 住 SIGTERM 时记一行 `cancelled`，然后最多等 N 秒读 `perm-answer.json` 并原样输出，等不到就什么都不输出、退出码 0。
- 会话：用用户平时的 `claude`（shell 函数会加代理），加 `--model haiku`；配置目录用 `~/.claude-ng2`，涉及配置目录差异的条目两边都测。终端由人操作，或用伪终端驱动程序（旧项目用过 pyte 做的驱动）。只用合成文字。
- 清理：退出所有测试会话；后台会话 `claude stop <短 ID>` 后 `claude rm <短 ID>`；用字面绝对路径删测试目录：`rm -rf /Users/bytedance/Developer/personal/simples/relay-probe`（不要用变量拼路径）；要连信任记录和记录文件一起清，用 `claude purge <测试目录>`。

**T1 权限请求：插件钩子和终端框是否同时可答（2.1.353）**

- 测什么：插件 `hooks/hooks.json` 里的 `PermissionRequest` 命令钩子在交互式会话里是否运行（守卫加载下）；和终端框谁先答谁生效；超时后的表现；终端先答时钩子进程会怎样；mod 返回 deny 能否关掉权限框。
- 怎么测：`hooks.json` 加 `"hooks": {"PermissionRequest": [{"matcher": "Bash|Write|Edit", "hooks": [{"type": "command", "command": "\"${CLAUDE_PLUGIN_ROOT}/perm-hook.sh\"", "timeout": 900}]}]}`。会话加 `--permission-mode default --debug`。提示词「用 Write 工具在当前目录建 t1.txt，内容 ok」。分七次：
  - (a) 框出现 30 秒后写 `perm-answer.json`：`{"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}`；
  - (b) 同上，换成 `"behavior": "deny"`；
  - (c) 不写答复，直接在终端里选批准；
  - (d) `timeout` 改成 20，不写答复，等 40 秒后在终端答；
  - (e) 去掉钩子，让 `probe.ts` 在 `tool.call` 里遇到 Write 时先调 `next(e)`，10 秒后返回 `{ deny: "phone said no" }`；
  - (f) `timeout` 改成 86400，框出现 15 分钟后再写 allow 答复；
  - (g) 先在终端输入框打 `DRAFT` 不发送，再让它写文件（2.1.339 起权限框会等草稿处理掉），看钩子是否照常被调用、此时写 allow 答复是否生效。
- 怎么判读：
  - (a) 框自动消失、t1.txt 建成：手机能批准，路线成立。框不消失、只能在终端答：交互式会话里钩子没有和终端框并行，退到 T11，或者接受「权限只能在电脑上答」，要带原始发现回找上游。
  - debug 日志里出现 `bypassed by cc-plugin-sec-default`：插件钩子也被守卫跳过了，和文档不符，同样回找上游。
  - (b) 框消失、Claude 收到拒绝：手机能拒绝。
  - (c) 钩子日志出现 `cancelled` 或进程消失：常驻进程能据此把手机卡片标成「已在电脑上处理」。钩子一直挂到超时：撤卡片要改看 mod 的 `session.state` 或 `tool.call` 完成。
  - (d) 超时后框还在、终端能答：超时是安全的。
  - (e) 框关掉、Claude 收到拒绝原因：手机拒绝也可以只靠 mod。框不关：拒绝也走钩子。
  - (f) 15 分钟后答复仍生效：手机能答的时间可以按需设长。钩子在某个时刻被结束：那就是实际上限，手机卡片要显示倒计时，过时改为「请在电脑上处理」。
  - (g) 钩子照常调用、答复生效：用户在电脑上留着草稿时手机照样能答，也不会打扰草稿。钩子也被推迟：手机要等用户处理掉草稿，卡片上要说明原因。

**T2 选择题：mod 挂着 `next(e)` 时是否两边都能答（2.1.353）**

- 测什么：重测旧实测的三种情况，并补测终端按 Esc、多个问题、多选、自由文本，以及终端有未发送草稿时的表现（2.1.339 起问题会等草稿处理掉）。
- 怎么测：`probe.ts` 在 `tool.call` 里遇到 AskUserQuestion 时，先调 `next(e)` 但不等它完成，同时等答案；答案先到就返回 `{ result: { questions: e.questions, answers: { "<问题原文>": "<选项 label>" } } }`，`next(e)` 先完成就记下它的结果再返回。等答案用两种写法分别测：一是 `$.http.fetch` 长轮询一个本地小服务（每轮 25 秒，没答案就再发一轮），二是等一个由 `$.clock.every` 回调读到 `ask-answer.json` 后兑现的 Promise。提示词「用 AskUserQuestion 问我喜欢红色还是蓝色，然后照答案回一句话」。分六次：
  - (a) 30 秒后写答案；
  - (b) 在终端里先选；
  - (c) 在终端按 Esc；
  - (d) 让它一次问两个问题，其中一个多选；
  - (e) 先在终端输入框打 `DRAFT` 不发送，再让它提问；
  - (f) 两种写法各等 90 秒和 10 分钟后再写答案。
- 怎么判读：
  - (a) 终端框关掉、Claude 用 mod 的答案继续、记录里这次提问只有一条工具结果：成立。框不关：2.1.353 行为变了，选择题只能抢先答或只能在电脑上答，要带原始发现回找上游。
  - (b) mod 从 `next(e)` 拿到终端的答案：手机卡片可以据此撤下。
  - (c) 记下 Esc 时 `next(e)` 返回什么，作为手机卡片显示「已取消」的依据。
  - (d) 看 `answers` 要怎么按问题、按多选填。
  - (e) 终端不弹框但 `tool.call` 照常到：手机能答，终端不被打扰。`tool.call` 也被推迟：手机要等用户处理掉草稿，卡片上要说明原因。
  - (f) 两种写法都在 10 分钟后生效：40 秒上限不影响挂着等。只有长轮询写法生效、Promise 写法在约 40 秒时被结束（`.catch` 或日志里有超时）：mod 必须把等待放在 `$.http.fetch` 里。两种都在约 40 秒时被结束：选择题只能在 40 秒内从手机答，之后手机卡片改为「请在电脑上回答」，要带原始发现回找上游。

**T3 计划确认：手机批准后能否正常退出计划模式**

- 测什么：`PermissionRequest` 钩子带 `updatedInput` 批准 ExitPlanMode，能否关掉终端的计划框并退出计划模式。
- 怎么测：用 T1 的钩子，matcher 加 `ExitPlanMode`，答复写 `{"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow", "updatedInput": <请求里的 tool_input 原样>}}}`。两种会话：
  - (a) `--permission-mode plan` 起；
  - (b) `--dangerously-skip-permissions` 起，再按 Shift+Tab 进计划模式。

  提示词「先给计划：在当前目录建 plan.txt 写入 ok」，计划框出现后写答复。对照组：(c) 答复不带 `updatedInput`；(d) 不用钩子，改由 `probe.ts` 在 `tool.call` 里先调 `next(e)`，用 T2 里生效的等待写法挂 90 秒后返回 `{ result: { plan, isAgent: false } }`。
- 怎么判读：
  - (a)(b) 框关掉、状态栏不再显示 `⏸ plan mode on`、写 plan.txt 不再要授权：手机能完整批准计划。
  - 框关了但仍在计划模式：用旧实测的补救办法（之后第一次授权请求上由钩子返回 `setMode`），手机上提示「已批准，第一次改文件还要确认一次」。
  - 框不关：计划确认只能在电脑上答，手机只显示。
  - (c) 应该被忽略、框留着，(d) 应该和旧实测一样：这两组用来确认测试本身没出错。

**T4 草稿：手机发话会不会弄乱终端里没发出去的输入**

- 测什么：mod 提交、被别的钩子拦下的提交，会不会改动终端输入框里的草稿和光标。
- 怎么测：在终端输入框打 `DRAFT-一二三`，光标移到中间，不回车。
  - (a) 会话空闲时，让 mod 调 `$.prompt.submit({ text: "回复 A", asUser: true })`；
  - (b) 让会话跑一个约 60 秒的纯计算 Bash（旧项目用过 SHA-256 哈希链），期间打好草稿后再让 mod 提交，等它在回合结束后自动开新回合；
  - (c) 加一个 `--settings` 的 `UserPromptSubmit` 钩子，拦截含 `BLOCKME` 的话，再让 mod 提交 `BLOCKME`；
  - (d) 同 (b)，mod 提交后、回合结束前，在终端输入框第一行按 ↑；另做一次改按 Esc；
  - 每次提交前后各调一次 `$.prompt.read()` 记下草稿和光标。
  - (d) 和票 01（忙时输入调研）`docs/research/claude-code-busy-input.md` 待实测清单里「↑ 或 Esc 会不会把 Relay 的排队项拉进终端草稿」是同一件事，可以合并执行。
- 怎么判读：
  - 草稿和光标都没变：不污染。
  - (a) 或 (b) 里草稿被清空或拼进去：Relay 提交前先用 `$.prompt.read()` 查，有草稿就暂缓，手机上显示「电脑上有未发送的输入」。
  - (c) 被拦的 `BLOCKME` 出现在终端输入框里：用户自己的钩子拦下手机的话时，会写进终端草稿，Relay 要把这种情况显示为「被拒」，并提醒用户电脑输入框里多了这句。
  - (d) 手机的话被拉进终端输入框：这句话就从队列里撤走了，Relay 要把它标成「待核对」而不是「已排队」，并且会话忙时由 mod 自己扣着、等会话空闲再提交（旧项目就是这么做的），不让它进终端的队列。（`wait: false` 让话直接进入正在跑的回合，但声明写明它 "speaks for no person"，不算本人原话，不能拿来替代。）没被拉走：排队期间不会污染草稿。

**T5 已开会话：新放进 skills 目录的插件何时加载**

- 测什么：会话开着时放进插件文件夹，会话自己会不会加载；要不要 `/reload-plugins`；中途加载后 mod 能拿到什么。
- 怎么测：先在测试目录起会话（此时 `.claude/skills/` 下没有探针），再把探针复制进去；探针在 `session.start` 写 `loaded <时间> <会话 ID>`。按顺序：
  - (a) 等 60 秒不操作；
  - (b) 发一句话；
  - (c) 输 `/reload-plugins`。

  加载后让 mod 读 `$.session.id()` 和一次 `session.state`。用户级目录再测一次：放进 `~/.claude-ng2/skills/relay-probe/`，测完立即删。这一步会影响这个实例所有新开的会话，要先征得用户同意（旧项目当时也是经用户同意才测的）。
- 怎么判读：
  - (a) 就有记录：装好即生效，不用提示用户。
  - (b) 才有：用户下一次发话后生效，手机上把这类会话显示为「下次在电脑上发话后可接入」。
  - 只有 (c) 才有：安装时要提示「已开着的会话请输一次 /reload-plugins」，手机上把这类会话显示为「需本机启用」。
  - 中途加载后拿不到正在跑的回合：这个回合要等下一回合才能接管。

**T6 终端开着时，外部再打开同一会话**

- 测什么：2.1.353 上，终端开着某会话时，`claude -p --resume <ID>`、SDK `query({ options: { resume: <ID> } })`、`claude --bg --resume <ID>`、`claude -p --session-id <ID>` 各会怎样。
- 怎么测：终端会话先聊一句，用 `/status` 或 `sessions/<pid>.json` 记下完整会话 ID。在另一个 shell 依次跑这四种，各发一句「记住数字 7」；再回终端问「我刚才让你记的数字是几」；检查会话记录里有没有分叉（同一个 `parentUuid` 下两个子条目），以及 `session-owner` 条目怎么变。
- 怎么判读：
  - 被拒，或提示已在别处打开：2.1.353 有互斥，Relay 不会误开第二个写者。
  - 照常运行、终端答不出 7：两个写者，上下文分叉（同旧实测）。Relay 在打开会话前必须先查 `claude agents --json` / `sessions/*.json`，确认没有活进程持有它。
  - `--bg --resume` 输出 "started a copy"：后台路线碰到活会话只会开副本，Relay 要把它当成「另开」，让用户显式确认。
  - `--session-id` 被拒：这条路本来就不通，不用再管。

**T7 SDK 会话：能否被发现、会不会加载插件、终端接手是否完整**

- 测什么：SDK 会话活着时是否出现在 `claude agents --json`、`sessions/<pid>.json` 的 `kind` 是什么；探针插件会不会加载进 SDK 会话；SDK 进程结束后终端 `claude --resume` 能否完整接上。
- 怎么测：在测试目录写一个最小 Node 脚本，用流式输入调 `query({ prompt, options: { cwd: <测试目录>, model: "haiku" } })` 发一句话并保持会话不结束；这期间跑 `claude agents --json`，列出 `<配置目录>/sessions/`；看探针的 `events.jsonl` 有没有 `session.start`（记 `surface`、`isInteractive`）。`settingSources` 分别用默认值、`[]`、`["project"]` 各跑一次。最后结束脚本，在终端 `claude --resume <ID>`，问它上一句说了什么。
- 怎么判读：
  - 列出：Relay 能用同一套发现机制识别 SDK 会话。不列出：SDK 会话只能记在 Relay 自己的账本里。
  - 探针在 SDK 会话里加载：mod 必须按 `isInteractive: false` 保持旁观，或者 SDK 起会话时用 `settingSources` 把它排除。
  - 终端 resume 后答得出：「交给电脑」流程成立。

**T8 退出识别**

- 测什么：正常 `/exit`、直接关掉终端窗口、`kill -9` 三种退出下，mod 的 `session.end`、`sessions/<pid>.json`、`claude agents --json` 各怎么变。
- 怎么测：开三个测试会话，分别用三种方式退出；同时用一个记录脚本每秒记一次 `claude agents --json` 的输出和 `sessions/` 目录的文件列表；探针在 `session.end` 写记录，长轮询服务端记下最后一次请求的时间。
- 怎么判读：
  - 三种都能在几秒内识别：按「长轮询断开，加上文件消失或进程不在」判定退出。
  - `kill -9` 后 `sessions/<pid>.json` 留着：Relay 要用 `pid` 加 `procStart` 判断进程是否还活着，不能只看文件在不在。

**T9 后台会话路线（选了「手机新建的会话用后台会话起」才测）**

- 测什么：本机常驻进程起 `claude --bg` 时，会话里有没有代理变量、未信任目录的表现、用户级插件是否加载、没人附着时手机能否回答三类原生请求、`claude attach` 后手机和终端能否同时用。
- 怎么测：先 `claude daemon status` 记下后台服务是否已在跑（已在跑时，会话环境来自它）。然后：
  - (a) 直接执行 `~/.local/bin/claude --bg --model haiku`；
  - (b) 经用户 shell 函数执行 `/bin/zsh -i -c 'claude "$@"' claude --bg --model haiku`。

  探针在 `session.start` 记下 `$.process.hookEnv()` 和环境里有没有 `https_proxy`。再在一个未信任的空目录里试一次 (b)。然后：
  - (c) 用 (b) 的方式加 `--permission-mode default` 起一个后台会话，不 attach，由 mod 提交三句话，分别触发 Write、AskUserQuestion 和计划确认，用 T1、T2、T3 的办法从「手机」（写答复文件）回答；
  - (d) 最后 `claude attach <短 ID>`，终端打字和 mod 提交交替各来两句。
- 怎么判读：
  - (b) 有代理、(a) 没有：常驻进程必须经用户 shell 函数起会话。
  - 两次结果一样，都取决于后台服务第一次被谁拉起：要让后台服务在带代理的环境里拉起（比如 Relay 自己先拉起它）。
  - 未信任目录退出码 1：手机新建会话前要先查信任，不信任就提示用户先在电脑上打开一次。
  - (c) 三类都能从「手机」答：没人附着的后台会话和终端会话能力一致。某一类答不了（比如没人附着时权限请求直接被拒、或一直挂着）：手机新建的会话在这一类上不如 SDK，要回到 0.3 第 1 项重新权衡。
  - (d) attach 后两边都能用、mod 事件不断：路线成立。

**T10 `/background` 之后的进程和 mod**

- 测什么：终端会话用 `/background`（或空输入框按 ←）移到后台后，进程号、会话 ID、mod 实例是否变化。
- 怎么测：移动前记下 `sessions/<pid>.json` 和探针 `session.start` 的次数；执行 `/background`；再 `claude attach <ID>`；比较前后的进程号、会话 ID、`session.start` 次数，看长轮询有没有断。
- 怎么判读：
  - 换了进程、mod 又跑了一次 `session.start`：常驻进程要按会话 ID 续上账本，不能按进程号。
  - 进程没变：不用特别处理。

**T11 Channels 后备（只在 T1 或 T2 失败时测）**

- 测什么：2.1.353 上自写 channel 的权限转发是否仍然有效，是否也转发 AskUserQuestion 和计划确认。
- 怎么测：按官方 channels-reference 写一个最小 stdio MCP 服务器，在 `capabilities.experimental` 里声明 `claude/channel` 和 `claude/channel/permission`，注册到测试目录的 `.mcp.json`；用 `claude --dangerously-load-development-channels server:<名字> --model haiku --permission-mode default` 起会话（会弹确认框）；依次触发 Write、AskUserQuestion、计划确认。
- 怎么判读：
  - 三类都转发：Channels 能当后备，但每次启动都要带参数并点确认，等于改了启动习惯，要带原始发现回找用户。
  - 只转发权限：和旧实测一致，选择题仍然只能走 mod，权限可以改走 Channels。
