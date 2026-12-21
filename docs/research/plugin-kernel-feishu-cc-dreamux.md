# feishu-cc 的插件内核与 dreamux-next 的插件化：给 Relay 插件设计的调研

- 日期：2026-12-21
- 对应的票：`docs/wayfinder/relay-plan/tickets/04-research-plugin-kernel-feishu-cc-dreamux.md`
- 调研对象和版本
  - feishu-cc：用户的另一个项目，在飞书里接管本机的 Claude Code 会话，本机路径 `~/Developer/personal/simples/feishu-cc`，HEAD 是 `f069a84`（2026-12-20）。本文主要看三处：内核包 `packages/kernel`（包名 `@excitedjs/dreamux-kernel` 0.1.0，标了 `private`）、宿主层 `packages/bridge/src/host`、核心 `packages/bridge/src/core`。
  - dreamux-next：用户的私有 GitHub 仓库，一个由飞书驱动多个 Agent 的守护进程。本次浅克隆的 HEAD 是 `65b2298c9a27400f7fc385e033309907fee25cc3`（2026-10-15），和 feishu-cc 引入内核时用的提交相同（feishu-cc `packages/kernel/PROVENANCE.md`）。
- 来源标签
  - [一手文档]：仓库自己的规格、需求、评审、计划、ADR（Architecture Decision Record，架构决定记录）和代码注释。feishu-cc 文档里自带“已测试”标记的结论，本文写成“feishu-cc 记为已测试”，本次没有复测。
  - [读代码]：本次亲自读过源码。
  - [推断]：我的推断，没有核实。
  - [转引]：关于 dreamux-next 的结论，只出自 feishu-cc 的评估 `docs/research/dreamux-next.md`，本次没在克隆里亲自读到原代码。
- 取证方式
  - 只读。没有运行任何项目的测试、构建或服务，也没有改 feishu-cc、dreamux-next，以及 Relay 里除本文以外的文件。feishu-cc 留下的测试记录（`packages/kernel/coverage/tests.jsonl`、`packages/kernel/quality/*.json`）只用 `python3 -I` 数过条目。
  - feishu-cc 的评估已经覆盖 dreamux-next 的大部分内容。本次克隆只补三个它没覆盖的缺口，克隆里没有运行任何东西：
    1. kit 里运行时契约的具体形状：`RuntimeHandle`、`runtimes`、`Caller`。kit 是插件唯一依赖的宿主包，见第 2.2 节。
    2. claude-code、codex 两个插件各自怎么接入，各开了哪些专有口子。
    3. 教训的一手出处：`.scratch/plugin-balance/` 下的三份文档、`docs/adr/` 下的两条 ADR，以及 MCP（Model Context Protocol，模型调用外部工具的协议）租约怎么吊销。
  - 克隆放在 `/private/tmp/claude-501/s/845861971561/scratchpad/research-plugin-kernel-feishu-cc-dreamux/dreamux-next`。
  - 没做网页搜索，也没把这几个仓库的名字或内容发给外部服务。克隆本身是从 GitHub 读取这个私有仓库。
- 写法：引用代码写“文件路径 + 符号名”，路径相对各自仓库的根目录；引用规格写章节号。下文“内核规格”指 feishu-cc 的 `packages/kernel/docs/kernel-spec.md`，“feishu-cc 规格”指 feishu-cc 的 `docs/spec.md`，“dreamux-next.md”指 feishu-cc 对 dreamux-next 的调研 `docs/research/dreamux-next.md`。
- 编号
  - “Relay 票 NN”指 `docs/wayfinder/relay-plan/tickets/` 下的票：02「Claude Code 的会话接入面」、03「ACP 能否作为 Relay 的 Agent 接入协议」（ACP：Agent Client Protocol，Zed 牵头的开放 Agent 接入协议）、07「实测 Claude Code 接入与忙时行为」、08「Agent 接入协议」、09「Claude Code 接入方式」、11「插件架构」、14「技术栈与工程骨架」。
  - “feishu-cc 票 NN”是 feishu-cc 自己的票；M 加数字（M2 到 M8）是 feishu-cc 的里程碑。
  - G1 到 G15 是内核规格 §8.4 给 15 条保证起的编号；FX、IR、RF、U、R、K 加数字，是 feishu-cc 规格和测试给修复、测试起的编号，只当出处用。

**术语**（第一次出现时在正文里也会解释）

| 词 | 意思 |
|---|---|
| 内核 | 不认识任何业务词的通用插件机制，dreamux-next 叫它 L0 |
| 宿主 | 把内核嵌进去的程序：feishu-cc 的桥接进程，dreamux-next 的 L1 |
| 代（generation） | 一个插件的一个版本加一份配置。改配置就是用同名的新对象再 `use()` 一次 |
| 片段（fragment） | 一代插件在一个作用域里登记的全部东西：挂钩、服务绑定、资源、清理函数。整体建成，整体回收 |
| 作用域（scope） | 宿主开、关的一棵树上的节点，例如一个会话 |
| 排空（drain） | 回收旧一代之前，等它还在进行的调用结束。默认最多等 5 秒，超时就中止那次调用 |
| resource | 用 `ctx.resource(key, open(previous), close)` 登记的值，新一代可以接过来继续用（收养） |
| 肇事者（culprit） | `KernelError.culprit`：错误链里最内层被点名的那个插件 |
| 能力插件 | 宿主自己装的插件，把宿主的动作包成内核服务交给其他插件，例如 feishu-cc 的 `core` |
| dreamux-next 的上游项目 | dreamux-next 从中分叉出来的项目：已发布到 npm 的 `@excitedjs/dreamux` 的 next 线（`.scratch/plugin-balance/compare-upstream-next.md` 开头）。dreamux-next 文档里的“上游”都指它；feishu-cc 文档里的“上游”指 dreamux-next |

---

## 0. 结论先行

### 0.1 内核现在实际提供什么

1. **定位**：一个单进程的通用插件内核，没有运行时依赖。[读代码 `packages/kernel/package.json`；一手文档 内核规格开头、§14.1]
   - 源码 9 个文件，共 2,966 行，其中非空、非注释的 2,347 行。
   - 要求 Node 24 或更新，只用能被直接擦除的 TypeScript 语法。
   - 它已经不是 dreamux-next 里那一份。feishu-cc 从 M2（feishu-cc 的第二个里程碑）起把它当主版本维护，dreamux-next 不再同步。之后的改动：M3 删了 6 项功能，重写了状态模型，改掉了“片段建成才记账”的前提；M3 到 M5 修了十几处缺陷。[一手文档 `packages/kernel/PROVENANCE.md`、内核规格 §18]
2. **插件声明**：插件是一个普通对象。[读代码 `src/spec.ts` 的 `readPlugin`；一手文档 内核规格 §4.1、§18.11]
   - 字段有 `name`、`version`、`publishes`、`deps`、`optional`、`provides`、`before`、`after`、`taps`、`setup`。另外可以用宿主钩子名、作用域种类名作键，挂处理函数。
   - `use()` 时一次性读成内部的 `PluginSpec`，之后不再读原对象。
   - 未知的键报 `INVALID`（形状不合法），并记进 `explain().rejected`。
3. **生命周期**：`use`（安装、升级、改配置，同名再 `use` 就是换代）、`enable`、`disable`、`remove` 四个操作排成一条先进先出的队列，一次只跑一个。[读代码 `src/runtime.ts` 的 `Runtime.exclusive`、`Runtime.refuseLifecycle`、`Runtime.refuseMixed`、`Runtime.swap`；一手文档 内核规格 §3.5、§8.3、§18.10]
   - 在另一个操作的处理函数里再发起操作，报 `REENTRANT`（重入，否则会等到自己）。
   - 一批要么全是在跑插件的升级，要么全是新装，混在一起直接报 `INVALID`。
     - 升级：新一代先暂存，再一步同步切换，旧一代在后台排空后回收；有一处失败就整批回滚。
     - 新装：逐个激活。
   - 对照题面的说法：“启动”就是第一次 `use`；“停止”是 `disable`、`remove` 或 `root.close()`。内核自己不加载代码，“重新加载代码”是宿主的事。[一手文档 内核规格 §11]
4. **依赖与顺序**：[读代码 `src/order.ts` 的 `computeOrder`；一手文档 内核规格 §7、§18.1]
   - `deps` 写插件名或服务令牌，没满足时插件停在 `inactive` 并写明原因；`optional` 不挡激活；`before`、`after` 只排先后。
   - 拓扑排序，同级按名字排，成环报 `CYCLE` 并点名环上的插件。
   - 顺序只由声明决定，和装载先后无关。版本范围已经删掉。
5. **服务注入**：[读代码 `src/api.ts` 的 `service`、`provide`，`src/runtime.ts` 的 `Runtime.facade`、`Runtime.invokeService`；一手文档 内核规格 §4.5、G6；feishu-cc `docs/research/kernel-ub-review.md` §2.9]
   - `service<T>(id, { 方法: true })` 声明一份契约，同一时刻只能有一个提供方。
   - `ctx.use()` 返回一个冻结的门面，每次调方法都现找此刻在线的提供方。
   - 提供方被停用时，使用方只降级，不会跟着重启。
   - 提供方看不到是谁在调它。
6. **钩子**：不是题面说的“first / all”两种，而是五种。题面的“all”最接近 `collect`（要全部结果），或 `notify`、`parallel`（通知全部）。[读代码 `src/api.ts` 的 `hook`、`src/kinds.ts`；一手文档 内核规格 §3.2、§5、§15.1 第 8 条]

   | 种类 | 怎么跑 |
   |---|---|
   | `notify` | 依次调用，只观察 |
   | `parallel` | 并发调用，只观察 |
   | `waterfall` | 依次调用，每个处理函数改写上一个的结果 |
   | `first` | 第一个给出结果的生效，可以当分派或否决 |
   | `collect` | 收集全部结果 |

   - 每种都能加 `{ keyed: true }`，按键分派。
   - 种类和出错策略由钩子的拥有者写在句柄上，调用方改不了。
   - 只有拥有者能 `ctx.call` 自己发布的钩子；宿主钩子只有宿主能调。
   - 调用默认没有超时，要自己写 `handle.with({ timeout })`。
7. **跨代资源交接**：`ctx.resource(key, open(previous), close)` 只能在 `setup` 或作用域处理函数里调。[读代码 `src/records.ts` 的 `Cell`、`src/runtime.ts` 的 `Runtime.resource`；一手文档 内核规格 §4.6、G4]
   - 新一代返回 `previous` 本身，就是收养：值由收养过它的各代共同持有，最后一个持有者被回收时才关闭。
   - 返回别的值就是婉拒：旧一代排空后自己关掉。
   - feishu-cc 真正的插件一次收养都没用过。飞书长连接改成每一代自己建、自己关，`ctx.resource` 只用来让内核负责关闭。[一手文档 feishu-cc 规格 §8.1“为什么不收养”、§5.5 第 3 条；读代码 `packages/bridge/src/plugins/feishu/plugin.ts` 里唯一一处 `ctx.resource`]
8. **故障隔离与归因**：内核只管一次调用之内的事。[一手文档 内核规格 §9、G9；读代码；一手文档 feishu-cc 规格 §5.2“故障边界”]
   - 出错策略为 `report` 的钩子，处理函数出错只报给 `onError`，其他插件照跑。
   - 错误每跨一层就包一层新的 `KernelError`，`culprit` 指向最内层的肇事插件，`explain()` 里按插件记错误数。
   - 生命周期里等插件代码的地方都有时限：`setup` 和作用域处理函数 10 秒，dispose 5 秒，排空 5 秒。钩子调用本身默认没有时限（见第 6 条）。
   - 进程级的故障处理不在内核里，在 feishu-cc 的宿主 `packages/bridge/src/host/fault.ts` 的 `FaultBoundary`：插件抛出没人接的异常时只停这一个插件，60 秒后重试；1 小时内再犯就一直停着；认不出是谁抛的就让整个进程退出。
9. **“工厂即配置校验器”不是内核机制**，是 dreamux-next 的 kit 定的约定：插件包只导出一个工厂 `(section) => plugin`，收下属于自己的那段配置，不对就抛错，不许有副作用。[读代码 dreamux-next `packages/plugin-api/src/index.ts` 的 `PluginFactory`；转引 dreamux-next `docs/design.md` §5.7]
   - feishu-cc 改成了由宿主集中校验：整份 YAML 在 `packages/bridge/src/host/config-schema.ts` 的 `parseConfig` 里解析、校验一次；工厂只拿到它声明过、已经校验好的那几段（`host/loader.ts` 的 `sliceConfig`）；工厂抛错，或者插件名和目录名对不上，由 `buildPlugin` 拒绝安装。[读代码]
   - 内核在 M3 删掉了插件对象上的 `config` 字段。[一手文档 内核规格 §18.6]
10. **契约版本**：内核里已经没有了。
    - feishu-cc 在 M3 删掉了版本范围、“拒绝降级”和 semver 依赖。现在 `version` 只是展示用的字符串，同名 `use()` 不比较版本。[一手文档 内核规格 §18.1–§18.5、§8.6]
    - dreamux-next 的规矩是“契约的版本跟着拥有它的插件走，kit 单独定版本”（ADR 0002）。这是 kit 和 L1 的约定，不在内核里。feishu-cc 的插件都在一个包里、同一个版本，所以不需要。[一手文档 dreamux-next `docs/adr/0002-contracts-versioned-by-owner-kit-versioned-alone.md`；feishu-cc `docs/requirements.md` §1.6]
11. **规模与测试**：以下数字本次都没有重跑。[一手文档 内核规格 §16、feishu-cc `docs/plan.md` 的 M3、M4 状态；读代码 `coverage/tests.jsonl`、`quality/` 目录]
    - 测试有 35 个文件，约 1.15 万行。规格记的是 384 个测试（feishu-cc 票 15，M5）。
    - 最近一次记录（2026-12-20）：380 个通过，1 个按设计记为 todo。另有 2 个打包测试和 1 个测内存的测试没进这份记录。
    - 变异测试有两套，数字来自 feishu-cc 票 43（M4，2026-12-12）。
      - 手写的变异目录：故意改坏代码的 320 条用例，测试抓住 314 条，活下来的 6 条都登记了理由。
      - mutator：按算子自动生成变异的工具。416 个变异活下来 23 个，全部在基线里。
    - 没有 CRAP ≥10 的函数（CRAP 是把复杂度和欠测程度合成的风险分），也没有覆盖率豁免。
12. **已知缺陷**：逐条见第 1.12 节。[一手文档 内核规格 §18.13、§15.1]
    - 迁入时评审找到 3 处，M3 到 M5 的评审又找出十几处。除了一处：“切换时等正在打开的作用域”的修复引入了回归，被撤回，改成重写 G10 这条保证；其余都已修好。
    - 其中最重要的一处是“片段要等建成才记账”：作用域打开到一半时停用插件、关停内核或关闭父作用域，回收会漏账。M3 改了结构才修掉，宿主从此不用再守“关父作用域之前先等子作用域打开完”这条约定。
    - 按设计保留的限制：
      - 一批新装的插件逐个激活。
      - 切换的那一刻还在打开的作用域，按“切换之后才打开”处理。
      - 调用默认没有超时。
      - 插件自己起的定时器不算在进行中的调用里。
      - 宿主一次操作里的几次调用，可能前一次见到旧版、后一次见到新版。

### 0.2 dreamux-next 的分层、kit、Agent 插件和教训

1. **分层**：[读代码 `packages/plugin-api/src/contract.ts` 头注释；一手文档 `.scratch/plugin-balance/compare-upstream-next.md` §2；转引 dreamux-next.md §1]
   - L0 内核：只有插件机制。
   - L1 宿主：固定流程，包括收消息、拉起 Agent、回合账本、去重、MCP 租约、本机控制 socket、配置、目录、命令行、故障边界。
   - L2 插件：其余所有功能，包括飞书、Claude Code、Codex、Team（一个负责人带几个组员 Agent 的工作组）、Dispatcher（每个工作目录里那个总管 Agent）、cron、workflow、worktree。都能被换掉。
2. **kit**：`@excitedjs/dreamux-plugin-api` 1.1.0，共 522 行，是插件唯一 import 的包。[读代码 `packages/plugin-api/src/contract.ts`、`src/index.ts`；一手文档 `docs/adr/0002-…`]
   - 它把内核的原语转出来，再加上 L1 的契约：
     - 3 种作用域；
     - 2 个宿主钩子 `agent.beforeLaunch`、`agent.event`；
     - 5 个服务：`agents`、`scopes`、`paths`、`config`、`lifecycle`；
     - 2 个发布的钩子：`invoke`、`runtimes`；
     - 运行时契约，以及调用方身份 `Caller`。
   - `PluginFactory = (section: unknown) => AnyPlugin`。
   - kit 的版本和产品版本分开。凡是由插件实现的成员，新的小版本只能以可选成员的方式添加。
3. **Agent 作为插件**：claude-code 和 codex 是两个 L2 插件，实现的是同一份中性的运行时契约。[读代码 两个包的 `src/index.ts`、`src/provider.ts`，kit 的 `RuntimeHandle`、`RuntimeContribution`]
   - 在 agent 作用域里响应 `agent.beforeLaunch`，交出 `RuntimeContribution`。它的 `create(ctx)` 返回 `RuntimeHandle`，即 `start`、`submit`、`interrupt`、`stop` 四个方法。
   - 运行中的动静经 `CreateCtx` 的 `activity`、`state` 写回。
   - 经 `runtimes` 钩子列出自己能提供的运行时。
   - 中性契约管不到的，各自另开具名的口子：[读代码 两个包的 `src/api.ts`]
     - claude-code 发布 `claude-code/hook`，按 Claude Code（下称 CC）的钩子事件名分派；提供 `claude-code/api`，把任意控制请求原样转给 CC。
     - codex 提供 `codex/api`，管模型和推理强度。
   - 两个插件都只驱动自己拉起的进程，接不上已经开着的会话：CC 是无头进程，用 stream-json（CC 的流式 JSON 输入输出模式）；Codex 是 app-server（Codex 的常驻服务模式），走 JSON-RPC。[读代码 claude-code `src/args.ts`；转引 dreamux-next.md §4]
   - 两个插件都没把 Agent 自己发起的审批请求交给人：[读代码 codex `src/approval.ts` 的 `createFailFastApprovalHandler`；claude-code `src/provider.ts` 的 `disableFeatures`、`src/args.ts`、`src/cli.ts`]
     - CC：CC 发来的权限请求（`can_use_tool` 控制请求）一律自动回 `allow`。注释原文：“A Dreamux dispatcher runs unattended, so the answer for a runtime that has no human to consult is "allow"”。平时运行时用 bypassPermissions 模式加 CC 自带的沙箱，这类请求本不出现，自动允许只是兜底，免得回合卡住。AskUserQuestion 一律禁用。[读代码 claude-code `src/stream.ts` 的 `buildCanUseToolAllow`、`src/control-rpc.ts` 的 `ClaudeCodeControlRpc.onControlRequest`]
     - Codex：要求 approval-policy=never，真收到审批请求就直接回错误。
4. **教训**：
   - **去重表和会话 id 只在内存里**：`L1.windows`（每个 dispatcher 只记最近 1024 个键）和 `AgentRec.sessionId`。守护进程一重启，全都丢了。[读代码 `packages/dreamux/src/l1.ts`；一手文档 compare-upstream-next.md §4]
   - **插件拿到的动作太底层**：`agents.close`、`agents.spawn` 是零件，谁都能调。用它们拼“换负责人”时：[一手文档 `.scratch/plugin-balance/design.md` §0、§2，`target-architecture.md` §2]
     - 负责人的归属变成了拼它的那个插件；
     - 正在跑的那一轮被直接结算；
     - close 和 spawn 之间进来的消息被拒收。

     另外，插件还能拿到 Team 的目录，直接改记录。
   - **其他具名失败**：[一手文档 target-architecture.md §2、§4，design.md §3 规则 3]
     - worktree 关着时，`repo` 参数不报错，悄悄改成直接在源仓库里干活。
     - 中性接口一加必须实现的方法，仓库外的运行时插件升级后就跑不起来。
     - 可拔插的功能关掉后还留在提示词里，模型就会去调一个不存在的工具。
   - **后来的方向**：[一手文档 design.md、target-architecture.md；转引 dreamux-next.md §1]
     - 出自 2026-10-14 的群讨论，发言人不是仓库主人，到 HEAD 时仍在等仓库主人确认。
     - 一句话：“数据收紧，动作放开，但放开的是「主人带着规矩的动作」，不是零件，也不是整个目录。”
     - 数据的主人声明五种接法，插件只能接在声明过的地方：
       - 参数槽；
       - 只能拒绝的检查点；
       - 主人会等它做完的流程步骤；
       - 启动时注入；
       - “小对象”，即主人交出的、只有几个方法的受限句柄。
     - 内置插件和核心放在一个包里，用 import 规则代替包与包之间的边界。
5. **凭据和吊销**：[读代码 `packages/dreamux/src/mcp-lease.ts` 的 `Leases`，`l1.ts` 的 `L1.teardown`、`L1.detach`，kit 的 `Caller`]
   - 每个 Agent 代、每个 MCP 服务器发一个随机令牌（租约）。
   - 这一代结束时先吊销令牌，再停运行时；之后拿旧令牌来的一律报 `LEASE_REVOKED`。
   - 调用方的身份只取自租约，不取自工具参数。
   - 反面例子：L1 判断“哪个插件 spawn 了这个 Agent”，靠看 `new Error()` 的栈帧落在哪个插件目录里。注释给的理由原文：“the service has one implementation for every plugin”，也就是服务的提供方看不到调用者，只好看栈。[读代码 `packages/dreamux/src/l1.ts` 的 `L1.spawn`，`packages/dreamux/src/fault.ts` 的 `PluginRoots.whose`]

### 0.3 对 Relay：哪些可原样复用，哪些要改，哪些要避开

明细和理由见第 3.2 节。

| 类别 | 要点 |
|---|---|
| **可原样复用**（照搬语义；代码要不要照搬见第 0.5 节） | 1. 五种带类型的钩子，可按键分派，只有拥有者能调。<br>2. 服务门面：每次调用现找提供方，提供方停用时使用方只降级。<br>3. 生命周期操作串行执行，重入时报错。<br>4. `explain()` 自省、`KernelError.culprit`、`onError`。<br>5. 核心是宿主代码，由宿主装的能力插件 `core` 交给其他插件；它不被故障边界停用，也不随配置重载换代。<br>6. 工厂拿到按插件名绑好的句柄，换代后旧句柄作废。<br>7. 故障边界：按错误自己栈上最上面的插件帧认人；跳过“对方不在了”一类的错误；停用后重试；认不出就退出。<br>8. 加载后自查：两个插件抢同一个分派键。<br>9. 拦截分两步：先用 `waterfall` 改写，再单独问一个 `first` 钩子有没有人否决。<br>10. 观察事件进分发队列：每个会话一条串行队列，每次 10 秒上限。<br>11. 接外部回调的插件，在第一次 `await` 之前就把回调交给核心。<br>12. 核心的数据规则：只有核心写；涉及多条记录的约束放进一个 SQLite 事务；先确认后执行；结果不明的不自动重发。<br>13. 中性的运行时契约加按 Agent 的具名扩展；插件实现的成员只以可选方式新增。<br>14. 调用方身份取自凭据，不取自参数；一代结束先吊销它的凭据 |
| **要改** | 1. feishu-cc 的核心服务对所有插件开放，谁写什么只靠约定。Relay 要按插件角色发放能力，加载时机械检查。<br>2. 原生请求只做到核心记录上“先答先得”。Relay 要接通到 Agent 那一侧，并把回答绑定到请求、实例和回合。<br>3. feishu-cc 的配对是“飞书账号白名单加配对码”。Relay 要换成设备身份加凭据代次，吊销后旧凭据立即失效。<br>4. 代际切换和 resource 收养：Relay 若不要求不重启就改配置，可以去掉 |
| **要避开** | 1. 去重表、会话 id 只放在内存里。<br>2. 把零件动作或主人的本体交给插件。<br>3. 按调用栈认调用方，再拿它定归属或权限。<br>4. 把回合、待决事项、长时间等待写成一次钩子调用（排空 5 秒就会中断它）。<br>5. 一个插件一个 npm 包，外加安装器。<br>6. 插件能调的动作自动变成 Agent 的工具。<br>7. 在中性接口上随手加必须实现的方法。<br>8. 把插件打包成单文件（故障边界就认不出是哪个插件）。<br>9. 把插件自己写的 `deps` 当成授权。<br>10. 没人回答就自动允许原生权限请求（dreamux-next 的 claude-code 插件的兜底做法） |

### 0.4 怎样防止插件绕过核心规则

**先说威胁模型。**

- 两个项目的插件都是普通对象，和宿主跑在同一个进程里。[一手文档 内核规格开头；转引 dreamux-next.md §2.3“同一进程”]
- 同一进程里的结构手段只防缺陷：漏写检查、调错动作、旧一代迟到的写入。它防不了恶意代码：同进程的代码能直接打开状态库，或改写别人的对象。[推断]
- 握着原生通道的 Agent 接入插件必然在可信基里。“零错投”要靠它报“此刻谁持有这个会话”，feishu-cc 的送达确认就是把“问的是不是该问的人”交给适配插件判断。[读代码 `packages/bridge/src/core/delivery.ts` 的 `Delivery.confirm`]
- 同一个系统用户下、能跑 shell 的 Agent（比如开着 bypass 模式、跳过权限确认的 Claude Code）挡不住。dreamux-next 的 socket 是 0600、目录 0700，feishu-cc 是目录 0700 加令牌，都只挡得住本机别的系统用户。[转引 dreamux-next.md §2.6；一手文档 feishu-cc 规格 §17 第 2 条]

**机制分四层。**

1. **不变量写在核心动作里**：谁调都破坏不了。这是 feishu-cc 的主要手段。[一手文档 feishu-cc `docs/requirements.md` §10、feishu-cc 规格 §4.3]
2. **能力要由宿主发**。内核的 `deps`、`ctx.use` 和“只有拥有者能调”都是插件自己报的，能挡误用，但不是授权。[读代码 `packages/bridge/src/host/contract.ts` 的 `FactoryInput`、`packages/bridge/src/core/plugin-store.ts` 的 `PluginStore`，dreamux-next 的 `Leases`；推断]
   - 宿主在调工厂时，按插件名和角色交出能力对象，feishu-cc 的 `FactoryInput` 就是这么做的。
   - 每个能力对象都能吊销，带代次检查，照 `PluginStore.usable` 和 dreamux-next 的租约。
3. **机械检查**：[一手文档 feishu-cc 规格 §4.3 首段、dreamux-next `target-architecture.md` §5；推断]
   - 加载时检查：插件在 `deps` 和 `optional` 里写的核心服务，都必须在宿主给它的角色范围内。只查 `deps` 不够：写进 `optional` 的服务同样能 `ctx.use`。
   - lint 规则：插件不许 import 核心的存储模块，也不许 import `node:sqlite`。
   - feishu-cc 评估过“拆读写令牌，再加一张按插件发放的表”，嫌收益小没做。Relay 的插件角色之间信任差别更大：传输面向网络，Super Agent 由模型驱动。所以对 Relay，这笔收益更大。
4. **四条规则各自落在哪里**（详见第 3.5 节）：

   | 规则 | 怎么落 | 依据 |
   |---|---|---|
   | 零错投 | 目标由核心按会话键解析，插件只传会话键，不传“发给谁”；送达之前，核心在同一个事务里重新核对绑定、持有者实例和运行代次 | feishu-cc 的 `Delivery.confirm`、会话和话题双向唯一的绑定 |
   | 零重复执行 | 动作标识加内容摘要落库去重；先确认、后执行；结果不明的不自动重发；只有执行它的那个实例自己的账本证明还没开始，才重新排队 | feishu-cc 协议规则 5–7、`inbound` 表 |
   | 原生请求只答一次 | 核心记录用带条件的更新，只在请求仍是 open 时才写，先答先得；回答的能力绑定在请求标识、实例和回合上 | 两个项目都没把回答接通到 Agent 那一侧：feishu-cc 的 mod 对 `answer` 命令回 `unsupported`，规格写 M8 再定；dreamux-next 的 Codex 遇审批直接报错，CC 的权限请求一律自动允许。列入待实测 |
   | 吊销后旧凭据无效 | 配对代次由核心持有；每个入站动作由核心核对，不交给传输插件；吊销时代次加一，由这次配对派生的全部能力一起作废 | 照 dreamux-next 的租约；Relay 技术方案的要求 |

### 0.5 和 Relay 已有决定的冲突（交给 Relay 票 11、票 14）

1. **Relay 的启动文档写明不复制私有内核**。`docs/kickoff/relay-design.md`“旧项目能带走什么”一节的原文：“新建实现，不复制旧项目的私有内核、配置、账号、会话记录和授权。”而 Relay 票 11 的问题原文把它列为选项之一：“插件内核用什么：复用 feishu-cc 的内核、改造、换 Cordis 之类的现成框架，还是自写精简版？”要复用代码，得先改这条；不改的话，只能复用设计。[一手文档]
2. **复用内核，就锁定了 Node 24 或更新，以及只用可擦除的 TypeScript 语法**。内核规格开头原文：“Runtime: Node 24 (v24.16.0 verified).”feishu-cc 整个桥接程序要求更高，规格 §3.2 原文：“Node：≥ 26，本机是 26.13.0；内核本身要求 ≥ 24。”那里没写为什么要 26。Relay 票 14 还没定技术栈。[一手文档]
3. **排空 5 秒会中断整次调用**。feishu-cc 规格 §5.5 第 2 条原文：“等用户点卡片这类长时间等待，不要写成一次钩子调用：重载时排空 5 秒后会被中断”。所以回合、待决事项、委托只能是核心里的记录。这和 Relay“待决事项归属放在核心”一致，但它排除了“把等手机回答写成一次 await”这种写法。[一手文档]
4. **给 Relay 票 11 的证据倾向**：内核的机制语义值得照搬，代码要不要照搬，取决于两件事。[一手文档 内核规格 §14.3、§18.13–§18.15；推断]
   - 两件事：
     - 第 1 条是否作废；
     - Relay 是否真要“不重启就改配置”。
   - 内核的复杂度和缺陷大多集中在代际切换上：
     - 内核规格 §14.3 自己写明，作者要学的第 7、10、11 个概念“由热重载付费”；
     - §18.13 到 §18.15 的修复，都落在“作用域开、关和升级交错”上。
   - 两件事都回答“是”：整包复用 feishu-cc 的 `packages/kernel` 最省事。
   - 否则：按它的规格自己写一个不带代际切换的版本，但保留“停用时先排空、再回收”（G2、G15），并把它的场景测试表（内核规格 §16）当成验收清单。

---

## 1. 证据：feishu-cc 的插件内核

### 1.1 来历和改动史

- **来源**：从 dreamux-next 的 `65b2298` 用 `git archive` 原样导入，导入时打了三处评审修复，dreamux-next 从此不再同步。改动都记在 `PROVENANCE.md` 和内核规格 §18 里。[一手文档 `packages/kernel/PROVENANCE.md`]
- **用户定的方向**：[一手文档 feishu-cc `docs/requirements.md` §1.6]
  1. 以 feishu-cc 的副本为主版本。
  2. 不改变行为地把风格改好。
  3. 删掉用不上的六项功能：版本范围、互斥声明 `conflicts`、拒绝降级、跨副本识别 `KernelError`、semver 依赖、`config` 字段。
  4. 拒绝把“升级”和“新装”混在一批。
  5. setup 用的 ctx 和钩子处理函数用的 ctx 分成两种类型。
- **各阶段的改动**：[一手文档 内核规格 §18]
  - M3（重构的 9 个单元）：删功能，补测试缺口，删死代码，在入口一次读成 `PluginSpec`，状态模型集中到 `src/state.ts`，片段一开始构建就记账。
  - M4：内核改用仓库的编译选项，拆成 9 个文件，纳入格式化工具，修了 `onError` 拿错 `this` 的缺陷。
  - M5：`optional` 不再掩盖“种类不符”；setup 的信号在哪一步中止，写进规格，并有测试钉住。
- **后果**：
  - 包名 `@excitedjs/dreamux-kernel` 和导出条件 `dreamux-source` 还沿用 dreamux-next 的，测试按包名导入。[一手文档 `PROVENANCE.md`]
  - 有一条测试 K12 扫描源码，禁止出现 feishu、session、agent、turn 这类业务词。[一手文档 内核规格 §16]

### 1.2 插件声明

| 字段 | 作用 |
|---|---|
| `name`、`version` | 身份。名字不能为空，不能含 `#` 或空白；版本是任意非空字符串，只用来展示 |
| `publishes` | 本插件拥有的钩子：只有它能调，谁都能挂 |
| `deps` | 必须满足的依赖：插件名或服务令牌。满足之前插件是 `inactive`；之后失去依赖只降级 |
| `optional` | 可选的服务、插件名或发布的钩子，从不挡激活 |
| `provides` | 本插件提供的服务 |
| `before` / `after` | 只排先后 |
| `taps` | `(tap) => [tap(句柄, 处理函数)]`：挂在别的插件发布的钩子上 |
| `setup` | 根作用域的处理函数，返回一个片段 |
| 宿主钩子名作键 | 挂在宿主钩子上 |
| 作用域种类名作键 | 每打开一个该种类的作用域调用一次，返回一个片段 |

来源：[读代码 `src/api.ts` 的 `PluginDef`、`PLUGIN_FIELDS`，`src/spec.ts` 的 `readPlugin`、`PluginSpec`；一手文档 内核规格 §4.1]

- 宿主用 `defineHost({...})` 一次性声明自己的钩子和作用域种类；插件不能新加作用域种类。[读代码 `src/api.ts` 的 `defineHost`；一手文档 内核规格 §3.1、§15.1 第 11 条]
- `use()` 时把插件对象一次读成 `PluginSpec`，之后改原对象不起作用。以下情况都报 `INVALID`：[一手文档 内核规格 §4.1、§18.11、§18.14]
  - 未知的键；
  - 应该是数组的字段不是数组；
  - `setup` 不是函数；
  - `deps` 里写了钩子；
  - `deps` 里写了自己（按名字或按自己提供的服务）。
- 插件的 `ctx` 有两种类型：`setup` 和作用域处理函数拿 `SetupCtx`，其余处理函数拿不带 `resource` 的 `Ctx`。在钩子处理函数里调 `ctx.resource`，编译时就报错。[读代码 `src/api.ts` 的 `Ctx`、`SetupCtx`；一手文档 内核规格 §4.4、§18.17]

### 1.3 生命周期：启动、停止、重载

**操作**

- `use`、`enable`、`disable`、`remove` 都经 `Runtime.exclusive` 排进一条 Promise 队列，按先后一次一个。[读代码 `src/runtime.ts` 的 `Runtime.exclusive`、`Runtime.refuseLifecycle`；一手文档 内核规格 §3.5、G7]
- 用 Node 的 `AsyncLocalStorage`（跟着异步调用传递的上下文）认出“这是在另一个操作的处理函数里发起的”，报 `REENTRANT`。
  - 这个异步上下文会被定时器继承，也会被宿主进程级的 `uncaughtException` 回调继承。
  - 所以宿主要在自己事先建好的 `AsyncResource`（Node 里把一段异步工作绑到固定异步上下文上的对象）里发起停用和重试；feishu-cc 的故障边界就是这么做的。

**批次和升级**

- 一批 `use()` 只能是两种之一，混在一起报 `INVALID`，什么都不变：[读代码 `Runtime.refuseMixed`；一手文档 内核规格 §3.5、§18.10]
  - 全是在跑插件的升级；
  - 全是“名字不在跑”的安装。
- 升级的四步：[读代码 `Runtime.swap`、`Runtime.commit`、`Runtime.retire`、`Runtime.endGeneration`；一手文档 内核规格 §8.3]
  1. 校验；
  2. 在所有已打开的作用域里暂存新一代，父作用域先建；
  3. 检查，任何一处失败就整批回滚，旧一代照常服务；
  4. 同步切换，切换前最后一次检查之后再没有 `await`，然后旧一代在后台排空、回收。

**状态**

- 插件有五种状态：`active`、`degraded`（在跑，但缺了不挡运行的东西）、`inactive`（依赖还没满足）、`failed`（激活失败）、`disabled`。状态和原因每次读取时现算，不存下来。[读代码 `src/state.ts` 的 `pluginStatus`；一手文档 内核规格 §8.1、§18.12]
- 作用域、片段、代各有一张合法迁移表，表外的迁移直接按内核缺陷抛错。[读代码 `src/state.ts` 的 `moveScope`、`moveFragment`]

**关停和等待**

- `root.close()` 关停内核：之后所有插件都是 `disabled`，原因写 `kernel closed`。[一手文档 内核规格 §3.6、G15]
- `settled()` 等所有后台的排空和回收结束。
- 按名字重新激活之前，先等上一代把端口、锁这类东西放掉（G15）。

### 1.4 依赖与顺序

- **插件的排名**：只由已安装插件的声明决定。[读代码 `src/order.ts` 的 `computeOrder`、`orderTaps`；一手文档 内核规格 §7、G13]
  - 依赖方排在被依赖方后面（按插件名，或按 `deps`、`optional` 里服务的提供方）；`after` 和 `before` 各加一条边。
  - 同级按名字排。
  - 每次切换之后，按新声明重算。
- **一次调用里挂钩的顺序**：依次按四样排。具名的 `before`、`after` 优先于 `pre`、`post` 分组。
  1. 分组：`pre`、普通、`post`；
  2. 插件排名；
  3. 作用域深度：外层先；
  4. 声明顺序。
- **成环**：在 `use()` 时报 `CYCLE`，并点名环上的插件。环下游还挂着依赖方时，旧代码报的是一个看不懂的 TypeError，导入时已修好。[一手文档 内核规格 §18.7；`PROVENANCE.md` 补丁 1]
- 没有版本范围：`deps: ['html@^1']` 现在指的是一个名叫 `html@^1` 的插件。[一手文档 内核规格 §18.1]

### 1.5 服务注入

- **门面**：`ctx.use(token)` 返回冻结的门面，每个方法转发一次。每次调用时：[一手文档 内核规格 §4.5；读代码 `Runtime.facade`、`Runtime.invokeService`]
  1. 现找此刻从使用方看得见的绑定，所以升级后自动跟到新版；
  2. 钉住提供方的片段，直到这次调用结束；
  3. 提供方出错，记在提供方头上（阶段 `service`）。

  调用所在的那次钩子调用已经被中止的，不再进提供方的代码。
- **服务调用的报错**：

  | 错误码 | 什么时候报 |
  |---|---|
  | `INACTIVE` | 没有在线的提供方 |
  | `STALE` | 使用方自己的片段已经被回收 |
  | `UNDECLARED` | 用了没写进 `deps` 或 `optional` 的服务 |
  | `HANDLER` | 调用时实现上缺这个方法，记在提供方头上 |

- **可选服务**：`ctx.use` 在提供方缺席时返回 `undefined`，所以要每次用时现取，不能在 `setup` 里存一次。[一手文档 内核规格 §4.5、§15.1 第 14 条]
- **提供方看不到调用者**。按插件区分的东西因此只能由宿主在调工厂时注入，feishu-cc 由此定了 `FactoryInput`（见第 1.13 节）。[一手文档 `docs/research/kernel-ub-review.md` §2.9，feishu-cc 规格 §5.2“工厂收到的东西”]
- **宿主想给插件的能力**（开作用域、生命周期操作）不在内核里加机制，而是做成“宿主自己装的能力插件”提供的服务。[一手文档 内核规格 §3.8、§15.2 Q8]

### 1.6 钩子

| 种类 | 处理函数怎么跑 | 默认出错策略 |
|---|---|---|
| `notify` | 依次调用，忽略返回值 | `report`：只报 `onError`，其余照跑 |
| `parallel` | 并发调用，忽略返回值 | `report` |
| `waterfall` | 依次调用，每个改写上一个的值 | `throw`：第一处失败就让调用失败 |
| `first` | 依次调用，直到某个返回非空 | `throw` |
| `collect` | 并发调用，收集各自的返回值 | `report` |

来源：[一手文档 内核规格 §5；读代码 `src/kinds.ts`、`src/api.ts` 的 `hook`、`defaultPolicy`]

- 种类和出错策略写在句柄上，调用方改不了。中止或超时的调用在两种策略下都失败，并记在当时在跑的插件头上。
- **按键分派**：加 `{ keyed: true }` 后，调用时第一个参数是键，挂钩写成 `{ 键: 处理函数 }`。`keys()` 能列出所有键，可以拿来做帮助命令。[一手文档 内核规格 §3.2]
  - 内核允许两个插件挂同一个键，谁排在前、谁先返回非空，谁就生效，不报错；这件事要宿主在加载后自己查（第 1.13 节）。[一手文档 feishu-cc 规格 §5.2“加载后自查”]
- **只有拥有者能调**：插件只能 `ctx.call` 自己 `publishes` 里的钩子；宿主钩子只有宿主能调。违反时类型层报 `NotInPublishes`，运行时报 `NOT_OWNER`。插件要驱动宿主流程，只能调宿主或能力插件提供的服务，没有 `skipSelf` 这类口子。[读代码 `src/api.ts` 的 `NotInPublishes`；一手文档 内核规格 §3.8、§15.2 Q7]
- **超时**：调用默认没有超时。`handle.with({ timeout, signal })` 给单次调用加限制。`timeout` 取 0、负数、`NaN`，或大于 2^31 − 1 毫秒（含 `Infinity`）时，会立刻超时。[一手文档 内核规格 §3.2、§15.1 第 8 条]
- **内核没有的**：洋葱式的 `await next()` 钩子、按模式匹配的键、同步钩子。[一手文档 内核规格 §15.1 第 11 条]

### 1.7 跨代资源交接

- 收养的规则见第 0.1 节第 7 条。持有计数放在 `Cell` 里。[读代码 `src/records.ts` 的 `Cell`]
  - 回滚只放掉暂存方的那一份。
  - 旧一代还在排空时，即使收养了这个值的新一代被停用，值也保持打开，所以旧调用永远看不到已关闭的资源。[一手文档 内核规格 §4.6、G2、G4]
- **形状变了的迁移办法**：三选一。[一手文档 内核规格 §4.6]
  - 原地改 `previous`，再收养它；
  - 返回一份迁移过的副本，相当于婉拒；
  - 换一个新键。
- **不受追踪的东西**：插件自己起的定时器和不 await 的 Promise，内核都不追踪，必须由 dispose 或 resource 的 close 来停。被收养的子进程不能绑在 `ctx.signal` 上，否则旧一代回收时会被杀掉。[一手文档 内核规格 §15.1 第 7 条；feishu-cc 的 `docs/research/plugin-kernel-evaluation.md` 探针 3]
- **实际用量**：feishu-cc 不用收养。理由的原文：“收养只在同一个 App ID 换代时用得上，正式运行里一次也走不到。”为收养准备的 attached 栈还缺两条规则，那些复杂度“现在只有成本”。[一手文档 feishu-cc 规格 §8.1]

### 1.8 故障隔离和归因

**内核这一层**[一手文档 内核规格 §9.1–§9.3、G9；§18.14、§18.15]

- 错误每跨一层就包一层新的 `KernelError`，`cause` 串成一条链，原栈保留，`culprit` 指向最内层被点名的插件。
- 错误码共 16 个；`explain()` 里按插件记错误数和最后一次的错误。
- 作用域处理函数失败，只把这个插件从那棵子树里去掉，不影响别的插件。
- 后台的失败（dispose、close）报给 `onError`。
- `onError` 自己抛错或 reject，内核也不受影响：改用 `console.error` 打印出来。
- 抛出任何值都不会让内核漏关资源或留下没人接的 reject，包括已撤销的 Proxy、读取时会抛错的 getter。

**进程这一层：feishu-cc 宿主的 `FaultBoundary`**[读代码 `packages/bridge/src/host/fault.ts` 的 `FaultBoundary`、`skipped`、`culprit`、`pluginRoots`，头注释；一手文档 feishu-cc 规格 §5.2“故障边界”]

- **计数口径**：只数进程级没人接的异常。内核经 `onError` 报的错已经被隔离，只进日志和“最近的问题”，不计数。
- **跳过的五种内核错误**：`INACTIVE`、`STALE`、`SCOPE_CLOSED`、`ABORTED`、`TIMEOUT`。它们说的是“别人不在了”“自己被换下了”或“自己这次调用超时了”，不是这个插件坏了。
- **认人**：只看这个错误自己调用栈上、最上面一个落在插件目录里的帧，不顺着 `cause` 往里找。
  - 插件甲调插件乙的服务、乙同步抛错时，没接住错误的是甲，该停的是甲。
  - dreamux-next 的做法是把栈上出现过的插件都停掉，feishu-cc 没照搬。
- **处置**：第一次停用，60 秒后重试；1 小时内再犯就一直停着，重启桥接程序或改它的配置才恢复。
  - 停用和重试都在启动时建好的 `AsyncResource` 里做，和配置驱动共用一条串行队列。
  - 激活失败的插件也走同一条重试路。
- **认不出**：栈上没有任何插件目录时，同步写一行 stderr，以退出码 1 退出，交给 launchd（macOS 的服务管理器）拉起。装成 LaunchAgent（按用户运行的 launchd 服务）计划在 M7 做。核心代码不在任何插件目录下，所以核心出错就走这一条。
- **前提**：每个插件留在自己的目录里，不能打包成单个文件。[一手文档 feishu-cc 规格 §5.2；转引 dreamux-next.md §5.2 第 6 条]
- **出处**：这份 `fault.ts` 是按规格重写的，当时没拿到 dreamux-next 的原文件，头注释原文：“The upstream fault.ts was not at hand for this ticket; this is written from the spec.”[读代码]

### 1.9 “工厂即配置校验器”

- **dreamux-next 的做法**：[读代码 `packages/plugin-api/src/index.ts` 的 `PluginFactory`、`packages/codex/src/provider.ts` 的 `readSection`；转引 dreamux-next.md §2.4]
  - 插件包的 `.` 出口只导出工厂；
  - 工厂自己校验自己那一段配置，未知的键就拒绝；
  - 校验、onboard（首次安装向导）、doctor（健康检查）都只调工厂，从不跑 `setup`；
  - 宿主只看配置的外壳。
- **feishu-cc 的做法**：[读代码 `packages/bridge/src/host/config-schema.ts` 的 `parseConfig`，`host/loader.ts` 的 `buildPlugin`、`sliceConfig`；一手文档 feishu-cc 规格 §5.2]
  - YAML 只在入口解析校验一次，之后一路信任带类型的结果。
  - 工厂收到 `FactoryInput`，`config` 一项只含它在 `sections` 里声明过的段。
  - 宿主在 `buildPlugin` 里接住工厂抛的错，并检查对象名必须等于目录名，二者不对都不装这个插件、发一条提示。
- **重载**：重载就是用新配置再调一次工厂、再 `use()` 一次，只重载读的段变了的那些插件。[一手文档 feishu-cc 规格 §5.2“配置驱动”]

### 1.10 契约版本

- **内核**：没有任何版本比较，见第 0.1 节第 10 条。[一手文档 内核规格 §18.1–§18.5]
- **dreamux-next 的 kit**：ADR 0002 定了以下几条。[一手文档 `docs/adr/0002-…`；读代码 `packages/plugin-api/test/compat/1.0.ts`、`1.1.ts` 存在]
  - 契约没有自己的版本号，破坏它就是拥有它的插件升大版本。
  - kit 从 1.0.0 起，单独定版本；每个插件都要对 kit 写版本范围。
  - 小版本只能新增可选的东西：字段、事件种类、钩子、服务、方法。
  - 由插件实现的成员只能以可选方式新增，否则为旧版写的运行时插件第一次被调用就会抛 TypeError。
  - 兼容夹具只做类型检查，发布后就冻结。
- **dreamux-next 的 ADR 0001**：加任何扩展点之前，要先有一个具名的第二使用方，不能只为一个下游开口。[一手文档 `docs/adr/0001-extension-points-need-a-non-flowx-user.md`]
- **feishu-cc**：插件都在一个包里，同一个版本，所以不要上面这一套。[一手文档 feishu-cc `docs/requirements.md` §1.6 第 3 条]

### 1.11 规模和测试覆盖

| 项 | 数字 | 来源 |
|---|---|---|
| 源码 | 9 个文件，2,966 物理行；非空非注释 2,347 行（`runtime.ts` 1,240、`spec.ts` 298、`api.ts` 308、`explain.ts` 187、其余 5 个文件 314） | [读代码 `wc`；一手文档 内核规格 §14.1] |
| 导出 | 7 个值、40 个类型；作者要学的概念约 11 个 | [一手文档 内核规格 §14.2、§14.3] |
| 测试 | 35 个测试文件，`test/` 下共约 11,549 行（含夹具和类型测试）；规格记 384 个 | [读代码；一手文档 内核规格 §16] |
| 最近一次记录 | 2026-12-20 的 `coverage/tests.jsonl`：380 个通过，1 个 todo（R8a，下面解释）。门槛把 2 个打包测试排除在外，跳过 1 个测内存的测试（R11e），所以 381 + 2 + 1 = 384 | [读代码 `coverage/tests.jsonl`、`quality/gate.json`；推断] |
| 手写变异目录 | feishu-cc 票 43：320 条，杀死 314，存活 6 条，和 `survivors.json` 一致。M5 又加了 7 条、改写 2 条（§18.19），本次没有重数 | [一手文档 `docs/plan.md` M4 状态、内核规格 §18.19；读代码 `survivors.json`] |
| mutator | feishu-cc 票 43：416 个变异，存活 25 个，复看又杀死 2 个，剩下 23 个等于基线（等价 12、防御 7、规格未规定 4） | [一手文档 `docs/plan.md`；读代码 `quality/mutation-baseline.json`] |
| 复杂度 | M3 第 7 单元（feishu-cc 票 21）之后，没有 CRAP ≥10 的函数；`quality/` 下只有 `gate.json`、`lint-baseline.json`、`mutation-baseline.json`，没有覆盖率或复杂度的豁免 | [一手文档 `docs/plan.md` M3 状态；读代码] |
| 完整检查的耗时 | M4 退出时（feishu-cc 票 43）5 小时 12 分（mutator 292 分钟，内核的手写目录 19 分钟） | [一手文档 feishu-cc `CONTRIBUTING.md`] |

- R8a 是一条评审留下的测试，故意断言内核按设计不满足的一件事：一批新装的插件逐个激活。
- 迁入时的代码评审记下：测试都经包的入口调用内核，没有一处直接导入 `src/` 的内部文件。之后有没有变，本次没查。[一手文档 `docs/research/kernel-code-review.md` §5.1]
- 内核规格 §16 有一张“场景到测试”的对照表，G1 到 G15 每条保证都对得上具体测试。

### 1.12 已知缺陷，以及修了没有

| 缺陷 | 谁发现 | 现状 | 出处 |
|---|---|---|---|
| 晚建成的片段不在回收账上：`settled()` 提前返回，新旧两代同时持有资源，子片段晚于父片段回收 | 迁入前的代码质量评审 | 迁入时打补丁。补丁没盖住“父作用域关闭”那种变体，M3 第 6 单元改了结构：片段一开始构建就记账，正在打开的作用域从 `open()` 起就算父作用域的子节点 | `PROVENANCE.md` 补丁 1；内核规格 §18.13；测试 `test/scopes-staging.test.ts` 的 U6-close-while-child-opens |
| 依赖成环、环下游还有依赖方时，报 TypeError 而不是 `CYCLE` | 同上 | 已修，并补了要剪两轮才剪完的测试 | `PROVENANCE.md`；内核规格 §18.7 |
| setup 超时之后，晚到的 dispose 出错被悄悄吞掉 | 同上 | 已修，交给 `onError` | `PROVENANCE.md`；`test/review-fixes-2.test.ts` RF3 |
| 一批里同时升级和新装：可能只提交了一半；先后关系反转时报“已回滚”实际没回滚，之后每次排序都报成环 | ub 评审（按用户的 ub-mode 编码原则做的评审，`docs/research/kernel-ub-review.md`）、M3 第一批的独立评审 | 已修：`use()` 拒绝混合批次 | 内核规格 §18.10 |
| 插件在 `deps` 里写了自己：栈溢出；层层依赖时耗时指数级上升 | M3 第二批的收尾评审 | 已修：`use()` 拒绝，状态计算不再递归 | 内核规格 §18.14 FX1 |
| setup 自己抛 `SCOPE_CLOSED`，被当成内核正在关闭，同一次求值里无限重跑 | 同上 | 已修：改为问内核状态，不看错误码 | 内核规格 §18.14 FX2 |
| `onError` 抛错时 `use()` 跟着失败，回滚中断，留下没人接的 reject | 代码质量评审、收尾评审 | 已修 | 内核规格 §18.14 FX3 |
| 被取走的在建片段不中止，升级失败的报告最多晚 `setupTimeoutMs` 才到 | 收尾评审 | 已修：新增 `cancelled` 状态，中止它的信号；被取走的构建不算插件失败 | 内核规格 §18.14 |
| “切换时等正在打开的作用域”这个修复本身引入三处回归 | 合并后的增量评审 | 撤回这个修复，G10 改写成现行边界（见下一节） | 内核规格 §18.15 |
| 抛出 `String()` 转不了的值时：setup 漏关资源，`use()` 同步抛错，回收中途停下，留下没人接的 reject | 增量评审 | 已修：`message()` 永不抛错；`isKernelError()` 不读取那个值 | 内核规格 §18.15 IR4 |
| 按键调用时，键的 `String()` 抛错，调用以原始错误 reject，不是 `KernelError` | M4 原型 | 已修，改报 `INVALID` | 内核规格 §18.17 |
| 服务契约两边的方法表不一致时，错记在使用方头上；实现上的 getter 抛错原样漏出 | M4 评审（feishu-cc 票 56） | 已修，记为提供方的 `HANDLER` | 内核规格 §4.5、§18.17 |
| `onError` 写成配置对象的方法时，`this` 指向内核内部 | M4 lint | 已修 | 内核规格 §18.18 |
| `optional` 掩盖了“发布者在跑，但钩子种类不符” | M5 | 已修 | 内核规格 §18.19 |

**按设计保留、Relay 要知道的限制**：[一手文档 内核规格 §8.4 G1、G7、G10，§15.1 第 6–8 条、第 17 条、第 19 条]

| 限制 | 说明 |
|---|---|
| 一批新装插件逐个激活 | 这一批装到一半时，调用可能看到只装上了一部分（R8a） |
| 切换时还在打开的作用域 | 按“切换之后才打开”处理：新版在那里失败只隔离在那个作用域，整批升级不回滚 |
| 回滚的等待 | 回滚要等被它取走的构建结束，最多等 `setupTimeoutMs` |
| 原子性的范围 | 只对单次调用、单批升级成立，不对宿主的一次操作成立：同一条消息的几次调用，可能前一次是 v1，后一次是 v2 |
| 在进行中的调用 | 只算钩子和服务调用，插件自己起的定时器不算 |
| 超时 | 调用默认没有超时 |
| G15 的等待在队列外 | 一种极少见的交错下，队列会被卡住，最长 `disposeTimeoutMs` |
| `String()` 会抛错的值 | 除了按键调用的键，其余地方这类值抛的错原样漏出 |

### 1.13 feishu-cc 的宿主层怎么用这个内核

这一节是 Relay“核心只留安全底线”最直接的先例。

**宿主模块**[一手文档 feishu-cc 规格 §5.2]

| 模块 | 职责 |
|---|---|
| 加载器 | 插件是插件根目录下带 `index.ts` 的子目录 |
| 配置驱动 | 解析配置，按变化重载插件 |
| 故障边界 | 见第 1.8 节 |
| 作用域约定 | 作用域一律显式命名 |
| 加载后自查 | 查两个插件挂同一个分派键 |
| 调用约定 | 怎么发观察事件、怎么调拦截和分派 |
| 生命周期操作 | 只有配置驱动和故障边界能发起 |
| 宿主契约模块 | 插件从这里导入钩子、作用域种类和核心服务的令牌 |
| 本机接口 | Unix socket、令牌校验、按路径分派 |

**核心是宿主代码，不是插件**

- `packages/bridge/src/host/core-plugin.ts` 的 `corePlugin` 把 `Core` 上的十一个对象各自绑成一个内核服务，例如 `core/sessions`、`core/delivery`、`core/questions`。[读代码；一手文档 feishu-cc 规格 §4.1 第 6 条、§5.6]
- 它不在插件根目录下，不随配置重载换代，也永远不会被故障边界停用。
- 插件经 `deps` 和 `ctx.use` 调这些服务。

**不变量放在动作里，谁写什么只靠约定**

- 原文：“‘谁写’一栏说明分工，是约定，不设机关……把每个服务拆成读、写两个令牌再按插件发放能做到机械检查，代价是令牌翻倍加一张发放表，换来的只是分工被违反时早一步发现，不做。”[一手文档 feishu-cc 规格 §4.3 首段]
- 背后的数据规则：共享数据只有核心一个写入者；插件私有的数据放在宿主按插件名隔离的存储里；读取全开放；核心动作按真实需求给全。[一手文档 feishu-cc `docs/requirements.md` §10，规格 §4.1]

**工厂收到的东西**

- 原文：“凡是要认‘你是谁’的东西，只能由宿主在调工厂时按插件名绑好。”[读代码 `packages/bridge/src/host/contract.ts` 的 `FactoryInput`，`packages/bridge/src/core/plugin-store.ts` 的 `PluginStore.usable`、`STALE_STORE`；一手文档 feishu-cc 规格 §5.2]
- `FactoryInput` 含这些东西：`config`、`store`、`log`、`clock`、`report`、`current`、`cacheDir`、`installed`。
- `store` 的句柄每一代一个。新一代切换上去之后、或者插件被停用之后，宿主把旧句柄关掉，之后再用它读写会抛 `STALE`。

**走内核服务和直接交对象，差在哪**（feishu-cc 记为已测试，原型甲 Q2、Q4）[一手文档 feishu-cc 规格 §4.1 第 6 条、§5.5 第 13–14 条]

| 情况 | 走内核服务 | 直接交对象 |
|---|---|---|
| 旧一代被回收之后迟到的调用 | 得到 `STALE`，写不进去 | 照常写进去 |
| 所在调用已被中止之后再调核心 | 经处理函数里现取的门面：当场被拒（`TIMEOUT`），核心不执行。经 `setup()` 里存下的门面：照常写入 | 照常写进去 |

所以要这层保护，必须在处理函数里现取门面。

**配置驱动的顺序**[一手文档 feishu-cc 规格 §5.2“配置驱动”“和需求记录的偏离”]

1. 先升级在跑的插件；
2. 再启动不在跑的插件；
3. 再停用配置里关掉的插件；
4. 最后自查。

feishu-cc 的评估原来给的是“先装，再升级，最后停用”，M4 实测后改成上面的顺序。

**调用约定**[一手文档 feishu-cc 规格 §5.2、§5.4；读代码 `packages/bridge/src/host/dispatch.ts` 的 `Dispatch`、`DISPATCH_LIMIT_MS`，`packages/bridge/src/host/session-scopes.ts` 的 `SessionScopes`]

- 观察事件由宿主在自己的 `AsyncResource` 里发：每个会话一条串行队列，每次调用上限 10 秒，结果一律接住。
- 拦截分两步：先 `waterfall` 改写，再单独调一个 `first` 钩子问有没有人否决，这样后面的插件撤销不了前面的否决。
- 会话作用域只由核心开、关，插件既拿不到生命周期操作，也开不了作用域。

**写插件的 16 条规矩**[一手文档 feishu-cc 规格 §5.5]，其中和 Relay 最相关的几条：

- 第 2 条：长时间等待不写成一次钩子调用。
- 第 6 条：插件不直接访问状态库。
- 第 10 条：挂在会话上的插件状态必须能重建。
- 第 11 条：插件拿不到生命周期操作。
- 第 16 条：接外部回调的插件，在第一次 `await` 之前就把回调交给核心。原因是排空只等内核看得见的调用；先 await 别的东西再调核心，就可能跨过切换、拿到 `STALE`。

**规模**[读代码 `wc`；推断]

| 部分 | 行数 |
|---|---|
| `src/core` | 6,122 |
| `src/host` | 4,666 |
| `plugins/claude-code` | 3,405 |
| `plugins/feishu` | 3,504 |

“安全底线”的核心加宿主，比全部插件加起来还大。

---

## 2. 证据：dreamux-next 的插件化

### 2.1 L0、L1、L2

- **数字**：[读代码 `wc`；转引 dreamux-next.md §1]
  - L0 内核：源码 1,412 行；`test/` 下 61 个 `.ts` 文件，含夹具和宿主样例。
  - L1 宿主 `packages/dreamux/src`：3,884 行。
  - claude-code：5,768 行；codex：7,247 行。
- **L1 的契约**：[读代码 `packages/plugin-api/src/contract.ts`]
  - 回合是账本里的一行，不是一个作用域。
  - 作用域：`dispatcher`、可选的 `group`、`agent`。
  - 宿主钩子：
    - `agent.beforeLaunch`：`collect` 种类，出错即抛，每一代启动时收集提示词、技能、MCP 服务器和运行时本身，任一处失败就拒绝这次启动；
    - `agent.event`：`parallel` 种类，L1 从不等它。
- **L1 记下的“切面、事实、动作”分工**：钩子是切面，事件同步事实，Command（统一的调用口）是动作。[一手文档 `.scratch/plugin-balance/design.md` §2，引 dreamux-next 的上游项目的设计记录 R48]

### 2.2 kit 的设计

| 部分 | 内容 |
|---|---|
| 唯一依赖 | 插件只 import kit。内核包自述：“Not a contract: plugins never import it; the kit re-exports what they use.”插件包的 `.` 只导出工厂，`./api` 只导出句柄和类型，并且只 import kit |
| 宿主能力插件 | 以 kit 的名字和版本出现，提供 5 个服务：`agents`（`spawn`、`submit`、`deliver`、`interrupt`、`close`、`relaunch`、`relaunchStale`、`recentActivity`、`runtimes`、`describe`）、`scopes`、`paths`、`config`、`lifecycle` |
| 发布的钩子 | `invoke`：按键的 `first`，键是 Command 命名空间或 MCP 服务器名，每次调用都找此刻服务这个键的那一版插件。`runtimes`：`collect`，列出可用的运行时 |
| 调用方 | `Caller`：Agent（取自租约）或经本机控制 socket 来的操作者。注释原文：“never from the arguments”。`SubmitInput.attrs` 只是提示，原文：“A hint, never a permission check” |
| 命令行贡献 | 可选的 `./cli` 出口：`commands`、`doctor`、`onboard`，只有命令行进程加载 |
| 目录 | 每个插件一个 `state`、一个 `cache` 目录；`offLimits()` 列出 Agent 绝不能碰的路径，给需要沙箱的运行时用 |

来源：[读代码 dreamux-next `packages/kernel/package.json` 的 description，`packages/plugin-api/src/contract.ts` 的 `agents`、`invoke`、`runtimes`、`Caller`、`SubmitInput`、`CliContribution`、`Paths`；一手文档 `docs/adr/0002-…`]

**feishu-cc 里对应的东西**：`packages/bridge/src/host/contract.ts`（宿主契约模块）就是事实上的 kit。[读代码 `grep` 计数]
- `src/plugins` 下有 42 处导入它，另有 7 处直接从内核导入 `hook`、`service`、`provide`、`KernelError` 和类型。
- 没有单独定版本的包。

### 2.3 claude-code 和 codex 作为插件

**两个插件共有的部分**[读代码 两个包的 `src/index.ts`、codex `src/provider.ts` 的 `codexPlugin`]

- 都对 kit 和 `paths`、`agents` 两个服务写了依赖。
- 都在 `taps` 里挂 `runtimes`，配置里的每个运行时名列一项。
- 都在 `agent` 作用域的处理函数里：
  - 用 `ctx.resource('proc', …)` 放一个进程槽，每个 Agent 只有一个活进程，升级时连同进程一起被收养；
  - 响应 `agent.beforeLaunch`，返回 `{ runtime: RuntimeContribution }`。

**中性契约本身**[读代码 kit 的 `RuntimeHandle`、`Admission`、`CreateCtx`，`packages/dreamux/src/l1.ts` 的 `L1.admitted`]

- `RuntimeHandle` 有四个方法：`start`、`submit`、`interrupt`、`stop`。
- `submit` 返回的受理结果有五种：`submitted`（带一个 `settled` Promise）、`stopped`、`skipped`、`failed`、`ambiguous`。
- `CreateCtx` 给出这一代的 `activity` 汇点（这一代结束后写进来的全部丢弃）、`state`、`signal`，以及 MCP 描述。
- 遇到 `ambiguous`（受理情况不明），L1 当场把这一行结算成 `failed`。它只在内存里，没有“待核对”这一态。

**各自的具名扩展**[读代码 两个包的 `src/api.ts`]

| 插件 | 扩展 | 作用 |
|---|---|---|
| claude-code | `claudeCodeHook`（`claude-code/hook`） | 按 CC 的钩子事件名分派，10 秒为限，超时按“继续”回答 |
| claude-code | `claudeCodeApi.control` | 把任意 CC 控制请求原样转过去，加新的控制动作不用发新版插件 |
| codex | `codexApi` | 模型和推理强度 |

- `codex/api` 的注释记着一个代价：dreamux-next 的上游项目曾想把“模型和推理强度”放进中性契约，原文：“this took a change to the neutral contract and a stub in every other runtime (#451)”，于是改成插件自己的服务。

**原生审批：两个插件都没交给人**

- codex：`src/approval.ts` 的 `createFailFastApprovalHandler` 对审批请求一律抛错，原文：“approvals are not supported in this version”。[读代码]
- claude-code：
  - CC 发来的权限请求（`can_use_tool`）一律自动回 `allow`；平时跑在 bypassPermissions 模式下，这类请求本不出现，这是兜底 [读代码 `src/stream.ts` 的 `buildCanUseToolAllow`、`src/control-rpc.ts` 的 `ClaudeCodeControlRpc.onControlRequest`]；
  - `src/provider.ts` 的 `disableFeatures` 永远带上 `userInterrupt`，即禁用 AskUserQuestion，原文：“nobody answers it unattended”[读代码]；
  - “审批和提问进聊天”的扩展点 `claude-code/permission` 推迟了。[读代码 `src/api.ts` 头注释]
  - 对 Relay 的含义：dreamux-next 的现成做法是“没人回答就自动允许”，和“原生请求由人只答一次”正相反，这部分不能复用。[推断]

### 2.4 租约：每一代一份凭据，代结束就吊销

- **发放**：`Leases.mint` 给这一代的每个 MCP 服务器生成一个 16 字节的随机令牌，令牌映射到冻结的目录和调用方（Agent 引用、代次、角色）。[读代码 `packages/dreamux/src/mcp-lease.ts` 的 `Leases.mint`、`Leases.get`、`Leases.revoke`]
- **校验**：`Leases.get` 找不到令牌就报 `LEASE_REVOKED`。
- **吊销**：L1 在 `L1.teardown` 里先吊销令牌，注释原文：“its shims are live processes: they lose their right before the runtime is asked to stop”，然后才停运行时。`L1.detach` 也吊销。[读代码 `packages/dreamux/src/l1.ts`]
- **调用**：本机控制 socket 上的 `mcp.toolcall` 先按令牌找到租约，再检查工具在这个租约的目录里，最后在调用方自己的 agent 作用域里以租约里的身份调 `invoke`。[读代码 `packages/dreamux/src/admin.ts` 的 `mcp.toolcall`、`mcp.describe` 两个处理函数]
- **局限**：令牌只在内存里，守护进程一重启全部失效；那时每一代本来也都结束了。[读代码；推断]

### 2.5 仓库记下的教训，按一手出处

**`compare-upstream-next.md` §4 记的毛病**

- 会话 id 只存在内存里，原文：“daemon 一重启，Dispatcher 和所有 TeamLeader 都换成新会话，之前聊的全忘”。[一手文档]
- 去重窗口也只在内存里：`LIMITS.dedupeKeys` 是 1024，`L1.windows` 是一个 `Map<string, Set<string>>`。[读代码 `l1.ts`]
- 还有：卸载时不检查要删的目录；插件名里的 `/`、`..` 能拼出越界的路径。

**`design.md` §0 和 §2：动作太底层**[一手文档]

- 原文：“dreamux-next 是放开的动作太底层（`agents.close` 这种零件谁都能调，绕过 Team 的规矩）”。
- 用零件拼“换负责人”时，出了三个具名失败：
  - 负责人的归属变成了拼它的插件，那个插件一停用，负责人就拒收消息；
  - 正在跑的那一轮被直接结算，欠总管 Agent 的汇报丢了；
  - close 和 spawn 之间进来的消息被拒收。

**`design.md` §3：三条规则**[一手文档]

1. 数据只归主人，插件不写核心的文件。
2. 动作是数据主人提供的 Command，插件只能调其中刻意开放的一小部分；“能调哪几个，就是权限”；插件能调的 Command 不会自动变成 Agent 的 MCP 工具。
3. 运行时插件必须实现的方法，不为新流程而加：缺了会做错的才设为必须，缺了只是效果差一点的做成可选能力。

**`target-architecture.md` §2：五种接法**[一手文档]

| 接法 | 内容 |
|---|---|
| 参数槽 | 插件关掉时，参数一起消失，带这个参数的新请求被明确拒绝 |
| 检查点 | 只能拒绝，不能改别的；检查自己出错算拒绝，并点名是哪个插件 |
| 流程步骤 | 主人按顺序等它做完，有超时 |
| 启动注入 | 只能加，不能删核心的提示词 |
| 小对象 | 只有几个方法；原文：“所有插件拿到的是同一个小对象，不按插件授权；拿不到主人本体，所以也没法强转成本体” |

每种接法都配有“不这么做会怎样”的具名失败。

**`target-architecture.md` §5：一个包里怎么守住“不能绕过数据的主人”**[一手文档]

- 内置插件和第三方插件用同一套接口；
- 只交小对象，不交主人本体；
- 用 import 规则卡住插件，不许导入内核的存储模块；
- 主人的方法要有测试守着；
- 装配集中在一个函数里。

**以上文档的身份**：都按 2026-10-14 的群讨论写成，发言人不是仓库主人。target-architecture 讲的主要是在 dreamux-next 的上游项目上做融合版的代码路径，到 HEAD 时仍在等仓库主人确认（HEAD 的提交说明：“local work until the account owner confirms”）。[一手文档 文档头；读代码 `git log -1`]

---

## 3. 对 Relay 的分析

### 3.1 Relay 的核心四项，和 feishu-cc 的对应物

| Relay 的核心（安全底线） | feishu-cc 的对应物 | 差距 |
|---|---|---|
| 会话账本 | `sessions` 表：会话 ID 唯一；随注册而来的状态（忙闲、在等什么、当前回合）在启动时清空，等持有者重新注册再填（feishu-cc 规格 §3.4 启动第 4 步）。`bindings` 表：会话和话题双向唯一 | Relay 的会话键是“设备 + Agent + 配置实例 + 原生会话 ID”，另记运行代次和事件游标（`docs/kickoff/relay-design.md` 第三节）；feishu-cc 只有单机 |
| 送达与去重 | `inbound` 表：键就是幂等键，记状态、尝试号、确认它的实例、结果，了结后保留 7 天。`delivery` 服务：`listable`、`confirm`、`report`、`lost`、`reconcile`、`withdraw`，命令 ID 是 `<键>~<尝试号>`。协议规则 5–8 | Relay 要分层记录：手机待发、常驻进程已落盘、Agent 已排队、已进入回合、结束。另有“待核对”，对应 feishu-cc 的 `unknown`，且同样不自动重发 |
| 配对与授权 | `core/pairing.ts` 的 `Pairing`：配对码 10 分钟有效，最多试 5 次。入口 `inbound.claim` 查白名单。本机 socket 加令牌 | Relay 要设备身份、凭据代次、吊销即失效，还有经中转的端到端保护 |
| 待决事项归属 | `questions` 表：一个工具调用最多一个打开的问题，用部分唯一索引守住；`Questions.close` 只在仍为 `open` 时写 | Agent 那一侧没接通：mod 对 `answer` 命令回 `unsupported`，原文“this mod does not answer questions yet”（`packages/mod/src/commands.ts`；feishu-cc 规格 §7.1 写“留给飞书答选择题（§7.6，M8）”）；Relay 的待决事项有三种来源：原生请求、Agent 的提问、助手发现 |

来源：[读代码 `packages/bridge/src/core/questions.ts` 的 `Questions.close`、`packages/bridge/src/core/delivery.ts` 的 `Delivery.confirm`、`packages/bridge/src/core/pairing.ts` 的 `PAIR_CODE_MS`、`PAIR_TRIES`；一手文档 feishu-cc 规格 §4.2、§4.3、§6.2，`packages/mod/src/protocol.ts` 规则 5–7]

**插件类别的对应**

| Relay 的插件 | feishu-cc / dreamux-next 的对应物 |
|---|---|
| Agent 接入 | feishu-cc 的 `claude-code` 适配插件：经 `agent.adapter`（按 Agent 种类分派的宿主 `first` 钩子）接核心下发的事，再经核心服务写回；dreamux-next 的 `RuntimeContribution` |
| 连接与中转 | feishu-cc 的 `feishu` 能力插件：长连接、发送队列和限流 |
| 提醒渠道 | 只有飞书卡片，没有独立的提醒渠道插件 |
| 预览与运行环境 | 两个项目都没有 |
| Super Agent 的观察与委托 | 两个项目都没有；最近的是 dreamux-next 的 Dispatcher 角色插件，但那是一个 Agent，不是观察者 |

来源：[一手文档 feishu-cc 规格 §5.6、§6.2]

**适配接口的形状**：feishu-cc 明确选了“核心下发、适配插件回写，不是一次调用等到结果”。[一手文档 feishu-cc 规格 §6.2；推断]

- 理由的原文：“协议里一条命令的结果可能来不止一次、可能在桥接程序重启之后才来、可能永远不来（协议规则 5–8），一次 `submit(): Promise<结果>` 表达不了”。
- dreamux-next 的 `RuntimeHandle.submit(): Promise<Admission>` 正是这种一次调用等结果的形状，而且只在内存里。
- Relay 要分层送达、要“待核对”，应该照 feishu-cc 的形状。

### 3.2 复用、改、避开的明细

**可原样复用**（照搬语义；代码要不要照搬见第 0.5 节）

| 元素 | 出处 | 对 Relay 的理由 |
|---|---|---|
| 核心是宿主代码，经能力插件 `core` 交出服务，不被故障边界停用，不随配置换代；核心出错就退出、由 launchd 拉起 | feishu-cc `host/core-plugin.ts` 的 `corePlugin`；feishu-cc 规格 §5.2 | 正是“核心只留安全底线”的落法：底线代码不进插件的生命周期 [推断] |
| 共享数据只有核心写；涉及多条记录的约束放进一个 SQLite 事务；插件私有数据放进按插件名隔离、能并进同一事务的存储 | feishu-cc 需求 §10、规格 §4.1、§4.3 的 `transaction` | 送达状态、去重、待决事项要在崩溃后保持一致 [一手文档] |
| 先确认后执行；结果不明不自动重发；只有执行它的那个实例的账本证明没开始，才作为新尝试重排 | feishu-cc `packages/mod/src/protocol.ts` 规则 5–7；`Delivery.confirm`、`Delivery.reconcile` | 和 Relay 的“拿不到证据就停在待核对，绝不自动重发”同义 [读代码] |
| 用带条件的更新关闭问题，先答先得 | `Questions.close`（`UPDATE … WHERE status = 'open'`） | “原生请求只答一次”在核心这一侧的现成做法 [读代码] |
| 工厂拿到按插件名绑好的句柄，换代或停用时作废 | `FactoryInput`、`PluginStore.usable` | 按能力授予的现成载体（第 3.4 节）[读代码] |
| 故障边界：只数没人接的异常；认栈上最上面的插件帧；跳过五种内核错误；停用、60 秒后重试、1 小时内再犯一直停；认不出就退出 | `host/fault.ts` 的 `FaultBoundary` | 插件出错不拖垮核心 [读代码] |
| 生命周期操作只由宿主发起，在宿主自建的 `AsyncResource` 里串行执行 | feishu-cc 规格 §5.2“生命周期操作” | 避开 `REENTRANT`；插件拿不到停别人、装别人的能力 [一手文档] |
| 加载后自查：两个插件挂同一个分派键 | feishu-cc 规格 §5.2“加载后自查” | 内核本身查不出 [一手文档] |
| 拦截分两步：`waterfall` 改写，再单独问 `first` 否决 | feishu-cc 规格 §5.2“调用约定”，ub 评审 §2.9 | 后面的插件撤销不了前面的否决 [一手文档] |
| 观察事件进分发队列：每会话一条串行队列，10 秒上限，结果一律接住 | `host/dispatch.ts` 的 `Dispatch` | 顺序有保证，也不会留下没人接的 reject [读代码] |
| 接外部回调的插件，在第一次 `await` 之前把回调交给核心 | feishu-cc 规格 §5.5 第 16 条 | 适用于 Relay 的连接与中转插件 [一手文档] |
| 中性运行时契约加按 Agent 的具名扩展；插件实现的成员只以可选方式新增；必须方法只给“缺了会做错”的 | dreamux-next kit 的 `RuntimeHandle`、ADR 0002、design.md §3 规则 3 | 和“支持 ACP 的 Agent 直接接入，表达不了的做具名扩展”的方向一致；协议细节归 Relay 票 03、08 [推断] |
| 调用方身份取自凭据，不取自参数；一代结束先吊销它的凭据，再停它 | dreamux-next 的 `Leases`、`Caller` | Super Agent 和 Agent 都是模型驱动的，参数是可以伪造的 [读代码] |
| 插件名等于目录名；内置插件放在一个包里，每个插件一个目录 | feishu-cc `buildPlugin`；需求 §1.6 第 3 条 | 单人项目，没有第三方插件 [一手文档] |

**要改**

| 元素 | 现状 | Relay 要怎样 |
|---|---|---|
| 谁能调哪个核心动作 | feishu-cc 对所有插件开放，靠评审守 | 按插件角色发放（第 3.4 节）。理由：Relay 的插件类别信任差别大；`docs/kickoff/relay-design.md` 要求“观察器没有发送、审批和修改工具”，这是结构上的保证，不是评审约定 [推断] |
| 读取 | feishu-cc 读取全开放 | Super Agent 只能读“授权范围内的最小片段”（relay-design“观察与委托”），读也要按能力给 [推断] |
| 原生请求的回答 | feishu-cc：核心记录有了，mod 对 `answer` 回 `unsupported`，规格写 M8 再定。dreamux-next：Codex 遇审批直接报错，CC 的权限请求一律自动允许 | 回答的能力绑在请求标识、实例、回合上；适配插件只转交核心已接受的回答，并回报原生那边受理了没有（第 3.5 节）[推断] |
| 配对 | 飞书账号白名单加配对码 | 设备身份加凭据代次，由核心逐条动作核对（第 3.5 节）[推断] |
| 代际切换、resource 收养 | 为不重启改配置而设，收养在 feishu-cc 里没用上 | Relay 若不要求不重启改配置，可以去掉；但保留“停用先排空再回收”[推断] |
| 适配插件的判断 | `isRightAsker` 由适配插件判，核心照收 | 写明适配插件在可信基里；在协议里让核心拿到能核对的事实（实例、代次、回合），归 Relay 票 08、09 [推断] |

**要避开**

| 做法 | 证据 | 后果 |
|---|---|---|
| 去重表、会话 id 只放在内存里 | dreamux-next 的 `L1.windows`、`AgentRec.sessionId` | 重启后同一条命令可能执行两次，会话被换掉 [读代码] |
| 给插件零件动作，或主人的本体、数据目录 | dreamux-next 的 `agents.close`、`agents.spawn`；design.md §2 | 绕过数据主人的规矩 [一手文档] |
| 按调用栈认调用方，再拿它定归属或权限 | dreamux-next 的 `L1.spawn` 用 `PluginRoots.whose(new Error())` 定 Agent 归哪个插件 | 打包方式一变就认不出；跨插件调用时只认最内层那个，未必是真正发起的那个 [读代码；推断] |
| 把回合、待决事项、长等待写成一次钩子调用 | feishu-cc 规格 §5.5 第 2 条；内核规格 §15.2 Q2、Q3 | 排空 5 秒后被中断，同一次调用里别的插件也一起被中断 [一手文档] |
| 一个插件一个 npm 包，加安装器和版本目录 | feishu-cc 需求 §1.6 第 3 条；target-architecture.md 的“不新增 npm 包” | 单人项目没有收益 [一手文档] |
| 插件能调的动作自动变成 Agent 的工具 | design.md §3 规则 2 | Super Agent 会自己决定去做本人没授权的事 [一手文档；推断] |
| 中性接口随手加必须实现的方法 | design.md §3 规则 3；`codex/api` 的注释 | 外部 Agent 接入方升级后跑不起来 [一手文档] |
| 把插件打包成单个文件 | feishu-cc 规格 §5.2；转引 dreamux-next.md §5.2 | 故障边界认不出肇事插件，只能整个进程退出 [一手文档] |
| 把插件自己写的 `deps` 当成授权 | 内核规格 §4.4：`UNDECLARED`、`NOT_OWNER` 只核对插件自己的声明 | 任何插件写上一行 `deps` 或 `optional` 就能调核心的写动作 [读代码；推断] |
| 没人回答就自动允许原生权限请求 | dreamux-next claude-code `src/stream.ts` 的 `buildCanUseToolAllow` | 和“原生请求由人只答一次”正相反：手机没收到、没答，Agent 也照样执行 [读代码；推断] |

### 3.3 威胁模型

| 威胁 | 例子 | 结构手段管不管得住 | 证据 |
|---|---|---|---|
| 插件缺陷 | 漏查、调错动作、旧一代迟到写入、在错的会话上操作 | 管得住：不变量放在核心动作里，能力按角色给，凭据带代次 | feishu-cc 规格 §4.3、§5.2；第 3.4 节 [推断] |
| 恶意或被篡改的插件代码 | 直接打开状态库、改写对象、import 内部模块 | 同进程管不住，只有单独开进程才行；两个项目的插件都和宿主同进程。Relay 的插件全是自己写的，这一条可以接受 | 内核规格开头；转引 dreamux-next.md §2.3 [推断] |
| 同一系统用户下能跑 shell 的 Agent | bypass 模式的 Claude Code 读状态库、连本机 socket、冒充适配插件 | 文件权限管不住；只能靠 Agent 自带的沙箱。dreamux-next 只在 Linux 上真跑核实过：打开 CC 自带沙箱后，Agent 写不了 dreamux 的根目录，也连不上它的 socket | 转引 dreamux-next.md §2.6；feishu-cc 规格 §17 第 2 条 [一手文档] |
| 网络这一侧 | 被吊销的手机、重放的旧动作、能读正文的中转 | 不归插件结构管，归核心的配对与授权：每条动作都由核心核对 | `docs/kickoff/relay-design.md`“连接与隐私” [一手文档] |
| 可信基 | Agent 接入插件握着原生通道；核心本身 | 只能靠评审和测试 | feishu-cc `Delivery.confirm` 的 `isRightAsker` [读代码] |

### 3.4 按能力授予：怎么落地

本节全部是 [推断]：它是在两个项目的证据上给 Relay 的设计建议，交给 Relay 票 11 定。

**第一步：角色表写在宿主代码里**，按插件目录登记角色，不由插件自报。

**第二步：两种发放方式并用**

- **走内核服务的**：保住内核的两层保护：旧一代 `STALE`，调用中止后当场拒绝。
  - 插件照旧把服务写进 `deps` 或 `optional`。
  - 宿主在 `use()` 之前检查这两处写的核心服务都在这个角色的白名单里，不在就拒装，像 `buildPlugin` 检查名字那样。两处都要查，因为写进 `optional` 的服务同样能 `ctx.use`。
- **要认“你是谁”的写动作**：方法多带一个宿主发的不透明凭据，照 dreamux-next 的租约。
  - 核心按凭据查出插件名、角色、代次。
  - 凭据跟着插件的一代生成，换代或停用时作废，照 `PluginStore.usable`。
  - 从配对或委托派生的凭据，配对被吊销或委托被收回时作废。
  - 这样补上了“提供方看不到调用者”这个缺口。

**第三步：import 规则**：lint 禁止插件目录 import 核心的存储模块和 `node:sqlite`，照 target-architecture §5 第 3 条。feishu-cc 只有约定，没有这条 lint。[读代码 feishu-cc `.oxlintrc.json` 只对 mod 包限制了 import]

**第四步：角色到能力的初稿**

| 角色 | 能拿到 | 拿不到 |
|---|---|---|
| Agent 接入 | 报会话事实（在线、忙闲、当前回合、实例）；写会话更新；列出可执行的动作；确认开始、回报结果、报告实例丢失、对账；开原生请求；收到核心已接受的回答并回报原生那边受理了没有 | 自己挑目标会话；判断配对；直接改待决事项 |
| 连接与中转 | 把入站信封原样交给核心唯一的入口（带设备凭据）；发出站帧；报连接状态 | 做出授权结论；送达；挑目标 |
| 提醒渠道 | 订阅“有一件事需要你决定”和不透明标识；发提醒 | 正文；任何动作 |
| 预览与运行环境 | 查询并使用按会话、项目、端口、版本绑定的短期预览授权；代理选定的本机服务 | 送达；没授权的端口 |
| Super Agent：观察 | 授权范围内的只读片段；写一条助手发现 | 发送、审批、修改（relay-design 原文：“观察器没有发送、审批和修改工具”） |
| Super Agent：委托执行 | 绑在一件委托和它的授权代次上的执行能力；每次调用，核心都重新比对代次 | 委托范围以外的会话；代次过期的能力（relay-design：“接手或撤回会改变授权代次。执行前再次比对”） |

**代价**：每个写动作多一个参数，加一张角色表，加载时检查一次。不必像 feishu-cc 估的那样让令牌翻倍：不拆读写令牌，只按角色发令牌的子集。

**管不住的**：同进程的恶意代码，以及可信基里的 Agent 接入插件（第 3.3 节）。

### 3.5 四条规则，各自落在哪里

**1. 零错投**

| 层 | 做法 | 依据 |
|---|---|---|
| 核心 | 插件只交会话键，核心解析出目标；送达前，在同一个事务里重读事实：绑定还在，持有者实例是此刻最新的那个，运行代次没变 | feishu-cc 规格 §17 第 1 条、`Delivery.confirm`；协议规则 5（只有该会话持有者最新的那个实例来问，才回 `execute`）[读代码] |
| 能力 | 连接与中转插件、Super Agent 观察插件根本拿不到送达能力 | 第 3.4 节 [推断] |
| 证据 | 名字、路径、进程号都不能单独定位目标；看到两个活跃的写入者就先核对，禁止猜目标 | relay-design 第三节 [一手文档] |

**2. 零重复执行**

| 层 | 做法 | 依据 |
|---|---|---|
| 核心 | 动作标识就是主键，落在 SQLite 里，不在内存。同一个标识配不同内容就拒绝。先写“已确认”再让 Agent 执行。实例丢了，结果记为不明，不自动重发；只有那个实例重新注册、它的账本里没有这条命令（说明从没开始），才作为新尝试重排 | feishu-cc `inbound` 表、协议规则 5–7、`Delivery.lost`、`Delivery.reconcile`；relay-design“发送和恢复”第 3 条 [读代码；一手文档] |
| 持久性 | WAL（SQLite 的预写日志）模式，加 `synchronous=FULL` 和 `fullfsync=ON`：macOS 上的 `fsync` 不保证数据落盘 | feishu-cc 规格 §4.2（feishu-cc 记为已测试）[一手文档] |
| 反例 | dreamux-next 的去重窗口在内存里，重启就丢；受理情况不明时直接记成失败 | `L1.windows`、`L1.admitted` [读代码] |

**3. 原生请求只答一次**

| 层 | 做法 | 依据 |
|---|---|---|
| 核心 | 待决事项的记录里有：原生请求标识、发起实例、运行代次、回合。回答用带条件的更新，只在仍为 open 时写，所以先答先得；后来的一端看到“已处理”；回合切换后，旧按钮失效 | `Questions.close`；relay-design 第三节“审批与提问”一行 [读代码；一手文档] |
| 能力 | 手机拿到的回答能力绑在这一件待决事项上。适配插件只转交核心已经接受的回答，并回报原生那边受理了没有。终端先答了，适配插件回报“已在别处处理” | [推断] |
| 缺口 | 两个项目都没把这件事接通到原生那一侧。feishu-cc：`AgentAdapter.answer` 写着“M8 定”，mod 对 `answer` 命令回 `unsupported`。dreamux-next：Codex 审批直接失败；CC 的权限请求一律自动允许，`claude-code/permission` 推迟了 | feishu-cc 规格 §6.2、§7.1，`packages/mod/src/commands.ts`；dreamux-next codex `src/approval.ts`，claude-code `src/stream.ts` 的 `buildCanUseToolAllow`、`src/api.ts` [一手文档；读代码] |

**4. 吊销后旧凭据无效**

| 层 | 做法 | 依据 |
|---|---|---|
| 核心 | 配对记录带凭据代次；每条入站动作由核心核对设备和代次，传输插件不缓存授权结论。吊销时：代次加一；关闭现有连接；拒绝旧凭据、旧队列、没完成的敏感动作；由这次配对派生的预览授权、回答能力、委托能力一起作废 | relay-design“连接与隐私”；dreamux-next `Leases.revoke` 发生在停运行时之前 [一手文档；读代码] |
| 插件这一代 | 宿主发出的句柄和凭据，在换代或停用时作废，照 `PluginStore.usable`；经内核服务的调用，旧一代自动 `STALE` | feishu-cc 规格 §4.1 第 6 条、§5.2（feishu-cc 记为已测试）[一手文档] |
| 注意 | 存在 `setup()` 里的门面，在“所在调用已被中止”之后照常写入。Relay 要么规定在处理函数里现取门面，要么让凭据检查来兜底 | feishu-cc 规格 §5.5 第 14 条 [一手文档] |

---

## 4. 未解决

1. **复用内核代码和启动文档冲突**。`docs/kickoff/relay-design.md` 原文：“新建实现，不复制旧项目的私有内核、配置、账号、会话记录和授权。”Relay 票 11 要么改掉这一条，要么只复用设计（第 0.5 节）。
2. **Relay 要不要不重启就改配置**。这决定了要不要代际切换和 resource 收养，也就决定了复用整包还是自写精简版。归 Relay 票 11。
3. **按角色发放能力，和 feishu-cc“不设机关”的决定相反**。第 3.4 节的理由是推断：Relay 的插件信任差别更大，relay-design 要求观察器结构上就没有动作能力。代价和收益还没有实测。归 Relay 票 11。
4. **如果复用，谁是主版本**。dreamux-next、feishu-cc、Relay 会有三份代码；包名 `@excitedjs/dreamux-kernel` 和导出条件 `dreamux-source` 也是沿用下来的。归 Relay 票 11。
5. **复用内核就要 Node 24 或更新，以及可擦除的 TypeScript 语法**。归 Relay 票 14。
6. **原生请求的回答，两个项目都没接通到原生那一侧**。核心记录能保证先答先得，但适配插件能不能把回答只交给那一个请求，要看 Claude Code 的接入面。归 Relay 票 02、07、09。
7. **零错投依赖 Agent 接入插件报的持有者事实**，它在可信基里。协议里要让核心拿到能核对的实例、代次、回合。归 Relay 票 08、09。
8. **dreamux-next 的“五种接法”“小对象”出自不是仓库主人的群讨论**，到 HEAD 时仍待确认，不能当成用户已经认可的设计。
9. **数字的时点**：内核的变异数字是 feishu-cc 票 43（2026-12-12）的，M5 之后手写目录又加了条目；测试数和 2026-12-20 的记录对得上。本次都没重跑。

## 5. 待实测清单

1. **复用内核前的兼容性**：在 Relay 选定的 Node 版本和 macOS 上，跑 feishu-cc 内核的 384 个测试和手写变异目录。本次没跑；feishu-cc 规格 §3.2 写本机是 Node 26.13.0；需求 §1.6 记着 2026-12-05 在 26.13.0 上跑过当时的 232 个内核测试。
2. **能力凭据的吊销原型**：做一个最小宿主，检查下面四种情况之后，旧凭据、宿主注入的句柄、`setup()` 里存下的门面是否全部被拒：
   - 插件换代；
   - 插件被停用；
   - 配对被吊销；
   - 委托被收回。
3. **原生请求先答先得，端到端**：手机和终端同时回答同一个 Claude Code 权限请求。检查：
   - 核心只接受一个回答；
   - 另一端显示“已处理”；
   - Agent 只收到一次回答。

   依赖 Relay 票 02、07、09 的接入面结论。
4. **故障边界能不能认出插件**：在 Relay 实际的构建和打包方式下（tsc 输出或打包成单文件），检查插件抛出没人接的异常时，栈帧能不能落到插件目录。
5. **长等待不受排空影响**：长轮询、等手机回答这类等待，原型里确认它们都不是一次钩子调用，配置换代时不被 5 秒排空中断。
6. **同一用户的 Agent 能做什么**：在 macOS 上检查 bypass 模式的 Claude Code 能不能读 Relay 的状态库、连本机 socket、冒充 Agent 接入插件；再检查开了 CC 自带沙箱之后挡不挡得住。dreamux-next 只在 Linux 上核实过。
7. **launchd 拉起**：宿主认不出肇事插件、以退出码 1 退出后，LaunchAgent 的 KeepAlive 能不能把它拉起来。feishu-cc 把这件事排在 M7。
8. **只在需要不重启改配置时测**：连接与中转插件换代时，“在第一次 `await` 之前把回调交给核心”在 Relay 的连接下，时序是否成立。
