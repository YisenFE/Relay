# DeepSeek Harness 与其他优秀插件架构调研

- 日期：2026-12-21
- 对应票：`docs/wayfinder/relay-plan/tickets/05-research-plugin-architectures-survey.md`
- 调研对象与版本：
  - DeepSeek Harness（下称 DSH，DeepSeek 开源的 Agent 宿主，命令名 `dsh`）：`github.com/deepseek-ai/deepseek-harness` master 提交 `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`（2026-12-17，合并 0.3.0-rc.4 发布分支）；对应发布标签 `dsh-v0.3.0-rc.4`（提交 `22a53e17f6b4c38096bfa655da76c46f2f9887b3`）；npm `@deepseek-ai/dsh` 的 `latest` 为 `0.3.0-rc.4`。
  - Cordis（DSH 所用的插件框架）：`github.com/cordiverse/cordis` main 提交 `8dece7f6eaa8ee464ac62a2982476056f635cecf`（2026-12-21）；npm `cordis` 的 `latest` 为 `4.0.0-rc.16`（RC 即发布候选版）。
  - VS Code：官方文档仓库 `github.com/microsoft/vscode-docs` main 提交 `98fd20ed40dfda56a143a4f10fa7f244e70ad07a`（2026-12-20，所读页面审定日期 2026-12-15）。
  - OpenCode：官网 opencode.ai 的链接指向 `github.com/anomalyco/opencode`；dev 提交 `0e7aa845c89825512a6d6de527fb060b3ce5fdf6`（2026-12-21），最新发布 v2.6.6（2026-12-20）。
  - Claude Code：code.claude.com 官方文档的 Markdown 原文，2026-12-21 抓取，文中按版本标注的特性最高到 v2.1.349。
- 验证状态：本文全部结论来自阅读文档和代码，没有实测，按规划图的约定一律视为「待验证」。
- 来源标签：
  - [一手文档]：项目官方仓库里的 README、文档、发布说明，或官方文档站、npm 注册表元数据。
  - [读代码]：本次在浅克隆里直接读到的源码，写「文件路径 + 符号名」。
  - [推断]：由上述事实推出、没有直接出处的判断。
- 路径约定：「DSH `x`」「Cordis `x`」「OpenCode `x`」指各自仓库内路径；VS Code 路径指 vscode-docs 仓库内路径；Claude Code 路径指 `https://code.claude.com/docs/en/` 下的页面。只读调研，没有运行任何下载来的代码。

## 0. 结论先行

**1. DSH 的「一切皆插件」怎么落地。** 整个产品是启动时由配置行拼成的一棵 Cordis 插件树，模型适配、工具注册、会话日志、沙箱、Agent 循环都只是可被上层补丁替换的普通行，官方明说「There is no privileged core to patch」（1.2）。各项机制：

- 生命周期：每次插件实例化是一个 fiber（带状态机的实例），插件的每项注册都是可撤销的 effect（副作用，卸载时自动撤销）（1.3）。
- 注入：`inject` 只声明就绪依赖，不是访问控制；不声明也能用 `ctx.get` 取到同一隔离域内已就绪的服务（1.4）。
- 作用域：每个 Agent 一个作用域，预设用隔离域（1.5）。
- 热重载：配置重组可用；代码替换依赖 Node 内部接口，且在 profile（用户的插件组合配置）重组路径上，模块被驱逐后替换失败则旧版不再运行、也不恢复；headless（无界面运行）、SDK（给程序调用的开发包）、ACP（Agent Client Protocol，Zed 牵头的 Agent 与客户端协议）三类组合默认关闭它（1.6）。
- 错误隔离：加载期失败时，可选配置行只告警，必需行中止启动；运行期的游离异常让整个宿主退出（1.7）。
- 配置：用 schema 校验，不合法就不启动（1.8）。
- 权限与沙箱：只管模型发起的动作，包括封闭的审批结果、只能收紧的 guard（工具执行前的最终检查函数，只能拒绝）和子进程沙箱；插件代码本身在进程内拥有全部权限，DSH 多处明说这一点（1.9）。
- 分发：插件以 npm 包形式的 bundle（DSH 的插件分发包）发布，由 Plugin Manager（DSH 内置的插件安装与启停服务）管理，兼容性只对一个 DSH 版本号（1.10）。

**2. Cordis 是否仍是底座，现在是否稳定。** 仍是底座，但用的是 DSH 自己维护的分叉：发布物依赖 `@deepseek-ai/cordis ~4.2.1`，它对应上游 4.0.0-rc.12，外加 18 项自有补丁，不依赖 npm 上的 `cordis`；分叉的 API 已与上游 main 分开（2.1）。上游现状：

- README 仍写「The API is not yet stable and may change without notice」。
- 4.0 从 2024-11-11 的 alpha.0 起预发布约 25 个月，现为 rc.16，`latest` 已指向这个 RC。
- rc.10 至 rc.16 每版都有破坏性变更，核心源码有 90 处 `@experimental`，没有找到正式版计划（2.2）。

此前否决的两条理由都成立；本次还补充了三类证据：逐版的破坏性变更、`@experimental` 计数、DSH 自己停在 rc.12（2.3）。

**3. 与其他宿主对照（第 3、4 节）。** VS Code 用独立进程挡住扩展拖垮界面，但扩展与 VS Code 同权限；契约靠 `engines.vscode`、稳定 API 和 proposed API（未定稿的实验 API，只在 VS Code 预览版 Insiders 可用）。OpenCode 服务端插件同进程、全权限，上下文与对外客户端同形；它的实验性桌面 GUI（图形界面）插件按清单授予能力，未声明即失败。Claude Code 多数组件在进程外：settings hook 是写在设置文件里、事件发生时运行的 shell 命令或 HTTP 请求等；MCP 服务器（MCP 即 Model Context Protocol，给模型接外部工具的协议）是外部进程。mod（插件里跑在 Claude Code 进程内的 JS/TS 事件处理代码）在进程内，所有访问都经它唯一的宿主 API 对象 `$` 中介、可静态审查，但不收束权限，失败默认放行。

**4. 对 Relay 的含义（第 5 节，均为 [推断]）。**

- 接口：按能力授予窄接口，核心独占写账本、去重、授权和结案。
- 隔离：沿用已有方案同进程起步，但接口从第一天按可跨进程设计，并给插件回调包错误边界；Agent 本体始终在进程外。
- 契约版本：每个扩展点各自 MAJOR.MINOR，跨发布周期的线协议另做版本协商。
- 热重载：不做进程内代码热替换，用「撤销再重装」加「进程重启后从账本恢复」。
- Cordis：不建议采用，上游和 DSH 分叉都不用；借鉴 effect、按依赖就绪激活、带 `next()` 的拦截链这些思想，自写精简内核。
- DSH 最值得照搬的是守住不变量的几种接口形状（5.6）：封闭结果、服务内先判定、单一决定位、只能收紧、身份冻结、先审计后返回。
- 本次调研没有发现推翻上游决定的事实；DSH「无特权核心」的代价反而支持 Relay「核心只留安全底线」的决定。

## 1. DSH 的「一切皆插件」怎么落地

### 1.1 定位与成熟度

- DSH 自称「开发者预览」，README 用大写写明「THERE WILL BE COMPATIBILITY-BREAKING CHANGES」。[一手文档] DSH `README.md`「Developer preview」一节。
- 安全声明：未经安全审计，不能视为安全或可用于生产；「untrusted plugins may damage the host computer」；沙箱、审批和权限控制只能降低风险、不保证隔离。[一手文档] DSH `SAFETY.md`。
- GitHub 上全部发布都标为预发布，`releases/latest` 返回 404（没有正式版）。[一手文档] GitHub API `repos/deepseek-ai/deepseek-harness/releases`，2026-12-21 查询。

### 1.2 组合方式：一棵由配置行拼成的插件树

- 运行中的 `dsh` 是启动时由有序层拼成的插件树：profile（存在用户目录里的命名组合）列出它叠加的 bundle（分发格式，内容是 Cordis 配置行和它们挂载的代码），用户自己的 `cordis.patch.yml` 叠在最上层；任意一行都可被上层补丁替换，`dsh --profile web --dump-config` 可打印本机实际启动的树。[一手文档] DSH `docs/architecture.md`「Profiles and bundles」。
- 官方表述：「Every part of the product is a plugin, including the model adapter, the tool registry, the session log, and the agent loop itself」；「There is no privileged core to patch」，注册是插件卸载时会撤销的 effect（可撤销的副作用）。[一手文档] DSH `docs/architecture.md`「Cordis」。
- 最小完整树可以直接核对：独立 bundle `sdk-minimal` 不叠加 `dsh-base`，它的补丁文件就是整棵树；其中模型服务 `@deepseek-ai/dsh-llm`、模型适配 `@deepseek-ai/dsh-llm-deepseek-api-key`、会话 `@deepseek-ai/dsh-session-store` 与持久化 `@deepseek-ai/dsh-session-persistence-jsonl`、工具 `@deepseek-ai/dsh-tools`、Agent 接口 `@deepseek-ai/dsh-agent`、循环 `@deepseek-ai/dsh-agent-loop`、沙箱 `@deepseek-ai/dsh-sandbox-local` 与 `@deepseek-ai/dsh-sandbox-policy`、子进程 `@deepseek-ai/dsh-subprocess-local` 都只是普通的配置行。该文件把 `sandbox-policy` 的 `mode` 默认写成 `danger-full-access`。[读代码] DSH `packages/bundle/sdk-minimal/cordis.patch.yml`。
- 服务图由脚本生成，共 139 个 `ctx.<key>` 服务，分为 core（主干）、seam（可替换的能力接缝）、bundle（组合点，与分发格式的 bundle 同名不同义）、service（独立服务）四种角色。[一手文档] DSH `docs/capability-seams.md`（由 `scripts/gen-doc-graphs.ts` 生成）。
- 「接缝」（seam）的定义：服务定义、服务提供者、消费者三个角色齐全才算；文件系统和子进程提供者共用一个执行世界，把它们换成远程沙箱，Bash、PTY（伪终端）和 LSP（语言服务协议）随之一起搬走。[一手文档] DSH `docs/architecture.md`「Capability seams」。

题目点名的五项各自怎么成为插件：

| 部件 | 落地方式 | 出处 |
|---|---|---|
| 模型适配 | 继承 `LlmAdapter`、实现 `stream()`，用 `ctx.llm.registerAdapter(providers, adapter)` 注册；适配器契约写死若干规则：`usage` 先于 `finish`、一次调用只是一次提供方尝试（禁用库内重试）、两条错误路径统一成 `LlmFailure` 等 | [一手文档] DSH `docs/subsystems/llm-streaming.md`「The adapter contract」「Service and provider contracts」 |
| 工具注册 | `ctx.tools` 是带作用域的工具注册表；每次调用走共享管线：`tool/call` 先落日志 → `tools/pre-execute` 瀑布 → 单调 guard → `tools/execute` 瀑布 → 工具体 → `tools/post-execute` 瀑布 → `tools/result` 通知 → `tool/result` 落日志 | [一手文档] DSH `docs/tool-execution-pipeline.md`；DSH `docs/subsystems/tools.md`「Execution: extensible waterfalls plus monotonic policy」 |
| 会话 | 只追加的事件日志是模型上下文的唯一来源，规则是「Model-visible means logged」；存储后端实现 `SessionPersistence`（JSONL、SQLite 两种实现） | [一手文档] DSH `docs/architecture.md`「Session log」「Where new behavior goes」 |
| 沙箱 | `ctx.sandbox` 接缝：消费者把即将执行的 argv 交给后端包装；本地后端用各平台的进程沙箱机制（Linux bwrap/Landlock、macOS Seatbelt、Windows ACL）；模式只管文件效果（`read-only` / `workspace-write` / `danger-full-access`），网络和进程可见性不在其内；后端如实报告 `full` 或 `partial` 强制程度 | [一手文档] DSH `docs/subsystems/sandbox.md`「Modes and enforcement」 |
| Agent 循环 | `core/agent` 声明 `Agent` 接口、活跃注册表和创建工厂接缝（`ctx.agents`），`core/agent-loop` 是唯一的具体驱动（`ctx.agentLoop`）；扩展插件只依赖前者、从不依赖后者，所以循环可替换 | [一手文档] DSH `docs/subsystems/core.md`「The spine, package by package」；DSH `docs/capability-seams.md` 中 `ctx.agentLoop` 一行 |

### 1.3 插件生命周期

- DSH 运行的是自带的 Cordis 副本（见 2.1）。该副本里一次插件实例化叫 fiber，状态枚举 `FiberState` 只有 `PENDING`、`LOADING`、`ACTIVE`、`FAILED`、`DISPOSED`、`UNLOADING` 六个数值状态。[读代码] DSH `vendor/cordis/src/fiber.ts` 的 `FiberState`。
- 插件以 `ctx.plugin()` 挂载，`ctx.inject(deps, callback)` 在依赖齐备时运行子插件、依赖变化时卸载重跑。[读代码] DSH `vendor/cordis/src/registry.ts` 的 `RegistryService.plugin`、`RegistryService.inject`。
- 注册即 effect：提示词片段、工具 schema、适配器、提供者和监听器都通过 `ctx.effect()` 或 `ctx.on()` 安装，重载和卸载时按可预期的顺序撤销；有顺序要求的放进同一个 effect。[一手文档] DSH `docs/cordis-primer.md`「Cordis In Five Ideas」「Practical Rules」。
- DSH 对 Cordis 的生命周期打了自有补丁 P2：关闭三处重入式卸载的缺口（setup 中途开始卸载、异步清理期间的可见性、`UNLOADING` 时禁止新建 effect）。[一手文档] DSH `vendor/README.md`「Local modifications」P2。
- `AgentHandle` 的 `dispose()` 被明确设计成一种能力：消费者中只有持有句柄的创建者能拆掉该 Agent，`ctx.agents.get(id)` 只返回裸 `Agent`。[一手文档] DSH `docs/subsystems/core.md`「Creation and ownership」。

### 1.4 上下文与服务注入

- 服务在上下文上占一个稳定键（如 `ctx.tools`、`ctx.llm`、`ctx.sessions`），其他插件按键取用而不是导入具体实现；插件用 `inject` 声明依赖，依赖就绪前不启动，加载顺序由依赖表达。[一手文档] DSH `docs/cordis-primer.md`「Cordis In Five Ideas」。
- `inject` 是就绪声明，不是访问控制：未声明就访问 `ctx.foo` 会抛出 `cannot get property "foo" without inject`，但同一副本的 `ctx.get(name)` 文档写明「Read a service from the store without the inject requirement」：任何插件都能用它取到同一隔离域内、提供者处于活跃状态的服务，无需声明。[读代码] DSH `vendor/cordis/src/reflect.ts` 的 `ReflectService` 代理 `get` 陷阱与 `ReflectService.get`。
- 事件有五种分发模式（`emit`、`waterfall`、`parallel`、`serial`、`bail`），模式是事件公开契约的一部分；`waterfall` 是环绕式中间件，监听器调用 `next()` 委派、不调用就短路。[一手文档] DSH `docs/cordis-primer.md`「Dispatch Modes」「Cordis Waterfall Semantics」；[读代码] DSH `vendor/cordis/src/events.ts` 的 `DispatchMode`。

### 1.5 作用域

- 每个 Agent 一个作用域：`core/scope` 提供不透明的 `ScopeKey`（出厂循环直接用活的 `Agent` 对象作键），同一个注册上下文既决定「对哪个 Agent 可见」也决定「随谁的生命周期撤销」；注册表按「全局层 + 精确作用域层」合并。[一手文档] DSH `docs/subsystems/scope.md`。
- 让某个会话拥有不同能力集，用 agent preset（预设）组合；预设里的服务行需要 `isolate` 隔离域。[一手文档] DSH `docs/architecture.md`「Where new behavior goes」。
- 审批请求按作用域过滤分发：绑定到某个 Agent 的监听器只收到该 Agent 的请求。[一手文档] DSH `docs/subsystems/approval.md`「`approval/request` — waterfall」。

### 1.6 热重载

- `dsh-hmr` 把模块替换、Include（Cordis 的配置文件拼装插件）刷新和 profile 配置变更排进同一队列；包安装在队列之外。关闭或不配置 HMR（热模块替换）时，改动在重启后生效；headless、SDK、ACP 三类 bundle 默认在 YAML 里关掉它。[一手文档] DSH `packages/boot/hmr/README.md`「Summary」「Use this package」。
- 要区分两种「热」：配置重组（按新配置卸载、重建 fiber，靠 effect 撤销）与代码替换（驱逐 Node 模块缓存后重新导入）。后者的已知限制包括：依赖 Node 加载器内部接口；动态 `import()`、Worker 和 TSX 加载线程保留旧缓存；兼容性检查只在 DSH 组合配置行时进行，Loader（Cordis 按配置行导入并挂载插件的组件）导入模块时不检查。[一手文档] DSH `packages/boot/hmr/README.md`「Known Limitations and Deferred Work」。
- 替换失败时是否回到旧版，分两条路径：
  - Plugin Manager 安装、或 profile 目录下的包文件变化，触发 profile 重组。这条路径上，重组在停掉任何插件之前失败，则所有插件照常运行；一旦旧模块已被驱逐，替换失败即「its previous code no longer runs」，已知限制里写「the previous version is not restored」。
  - 源码监视触发的模块重载，文档写的是替换失败时「removes partially activated replacements and restores the previous modules and plugin implementations」。
  - [一手文档] DSH `packages/boot/hmr/README.md`「Use this package」「Understand the implementation」「Known Limitations and Deferred Work」。
- Plugin Manager 在没有 HMR 时返回 `restart-required`。[一手文档] DSH `packages/boot/plugin-manager/README.md`「Summary」。

### 1.7 错误隔离

- 进程内的「软隔离」做得很细：模块导入失败、`apply()` 同步或异步抛错、配置校验失败、依赖服务缺失，对可选配置行只告警、其余插件继续，对必需行则停止启动；热重载时保留成功的兄弟插件。[一手文档] DSH `packages/boot/app-boot/README.md`「Startup and reload failures」表。
- 但进程级错误没有隔离：插件在 `apply()` 返回的 Promise 之外留下的未处理 rejection，或任意同步回调抛出的未捕获异常，一律「Fatal: dispose the app and exit nonzero, regardless of entry id」。[一手文档] 同上表；[读代码] DSH `packages/boot/app-boot/src/index.ts` 的 `installFailLoud` 为 `unhandledRejection` 和 `uncaughtException` 注册处理器，写诊断后以非零码退出。
- 接缝层面的兜底：审批答复者抛错被归为 `unavailable`（失败即拒绝）；工具体抛错或未知工具变成结构化错误结果，不结束回合；`tools/result` 观察者的失败被吞掉。[读代码] DSH `packages/interaction/user-approval/src/index.ts` 的 `ApprovalService.decide`；[一手文档] DSH `docs/subsystems/tools.md`「Execution: extensible waterfalls plus monotonic policy」。
- DSH 把上游两个修复提前合入：`emit()` 在某个监听器抛错时继续调用其余监听器，并把错误聚合成 `AggregateError`。[一手文档] DSH `vendor/README.md` 的 U4（该文件把「提前合入的上游修复」编号为 U1–U4，见 2.1）。

### 1.8 配置 schema

- 插件导出 `Config` schema，Cordis 在 `apply` 之前校验；校验失败则 fiber 进入 `FAILED`，插件不会以半配置状态启动。DSH 用 Schemastery（与 Cordis 同作者的 schema 库），Cordis 本身接受任何 Standard Schema（跨库通用的校验器接口）校验器。[一手文档] DSH `docs/cordis-tutorial/05-config.md`。
- DSH 自有补丁增加 `volatile` 字段：只改这类字段时原地提交新引用、不重挂插件。[一手文档] DSH `docs/cordis-tutorial/05-config.md`「Volatile fields」；DSH `vendor/README.md` P8。
- 配置字段有生成的目录 `docs/config-catalog.md`；JSON Schema 输出遵循「pre-stable」兼容策略。[一手文档] DSH `packages/boot/app-boot/README.md`「Open: YAML config dump stability」。

### 1.9 权限与沙箱：管的是模型发起的动作，不管插件本身

DSH 在「模型调用工具」这条路上设了几道难以被插件排序绕开的闸：

- 审批：结果是封闭集合 `allowed-once` / `rejected` / `cancelled` / `unavailable`，只有 `allowed-once` 放行且只对被问的那一个动作有效；缺失、不归属、抛错或返回非法值的答复者一律变成 `unavailable`；第一个答复占据唯一的决定位；问与答成对写入审计事件，写不进日志就不返回决定。[一手文档] DSH `docs/subsystems/approval.md`「Identity and outcome」「Dispatch and audit」。
- `never` 策略在服务自身的请求路径里判定，早于任何监听器，注释说明原因：后注册的 `prepend: true` 监听器会排到任何「监听器形态的闸」之前，只有服务自己的路径能守住承诺。[读代码] DSH `packages/interaction/user-approval/src/index.ts` 的 `ApprovalService.decide`。
- 工具 guard 是单调的：类型 `ToolGuard` 只能返回拒绝理由或 `undefined`，没有「允许」；`ToolsService.checkGuards` 在 pre-execute 策略和审批之后逐层检查，任一 guard 拒绝即拒绝，所以监听器顺序无法把拒绝翻回允许。参数不可改写（历史、审计、界面、执行必须一致），调用身份冻结。[读代码] DSH `packages/core/tools/src/contracts.ts` 的 `ToolGuard`、`packages/core/tools/src/index.ts` 的 `ToolsService.guard` 与 `ToolsService.checkGuards`；[一手文档] DSH `docs/subsystems/tools.md`。
- 子进程沙箱见 1.2 表格；权限预设 `workspace-write` / `danger-full-access` 打包了沙箱模式和审批策略两个开关。[一手文档] DSH `docs/capability-seams.md` 中 `ctx.permissionPresets` 一行。

插件代码本身则拥有宿主进程的全部权限，DSH 在多处明说：

- 「installed Host code executes in-process outside the workspace sandbox」。[一手文档] DSH `packages/boot/plugin-manager/README.md`「Use this package」。
- 版本兼容检查「are not a sandbox against malicious package code」。[一手文档] DSH `packages/boot/app-boot/README.md`「Profiles」。
- 给 Agent 动态写插件用的 `node:vm` 沙箱「isolates globals but is not a security boundary」，要像对待 bash 权限一样对待。[一手文档] DSH `packages/extensions/cordis-host-runner/README.md`。
- 浏览器端的脚本隔离域「is not a security sandbox」，同源 iframe「is not hostile-code isolation」。[一手文档] DSH `packages/client/script-realm/README.md`、`packages/client/script-realm-iframe/README.md`。
- DSH 运行 Claude Code mods 的桥接层：mod 在进程内运行，拥有 Node 全局对象和进程全部权限，「No sandbox is applied to mods」。[一手文档] DSH `docs/subsystems/claude-code-mods.md`「Packaging and loading」。

[推断] 上述闸门防的是「合作插件之间的排序错误和策略冲突」，防不住「插件不声明依赖就用 `ctx.get()` 取同域服务、直接 `import('node:child_process')`、或直接写会话文件」。DSH 用 API 形状（单调 guard、封闭结果、服务内判定、冻结身份）守住不变量，而不是用隔离。

### 1.10 插件分发与契约版本

- 插件就是 npm 包，`package.json` 的 `dsh.bundle` 指向补丁文件；profile 用 `dsh.profile.bundles` 排序；Plugin Manager 通过 pnpm（与 npm 兼容的包管理器）从注册表、Git、tarball 或本地链接安装，失败时还原清单和锁文件；pnpm 11 拦下的依赖构建脚本需单独批准。[一手文档] DSH `docs/architecture.md`「Profiles and bundles」；DSH `packages/boot/plugin-manager/README.md`。
- 兼容性只对一个版本号：插件用 `engines.dsh` 或对 `@deepseek-ai/dsh*` 的 peer 依赖声明范围，与运行时的单一 DSH 版本比对；不兼容可在 `compatibility.json` 里按「精确插件版本 × 精确 DSH 版本」豁免，需显式接受风险，升级不继承豁免。在读过的文档里没有见到按接口或按能力划分的版本 [推断]。[一手文档] DSH `packages/boot/app-boot/README.md`「Profiles」；DSH `packages/boot/plugin-manager/README.md`「Version compatibility and exemptions」。
- 变更节奏：`docs/upgrade-guide` 下有 25 个版本目录（v0.1.7-rc.2 到 v0.3.0-rc.3），共 294 篇 `guide.md` 迁移指南。[读代码] 对 DSH `docs/upgrade-guide` 计数。
- 插件市场：用户自配索引源，默认不配置、不发请求；GitHub 话题 `dsh-plugin` 用于发现。[一手文档] DSH `packages/boot/plugin-market/README.md`；DSH `README.md`「Community and support」。

### 1.11 外部 Agent 接入：放在进程外

- 委派给 ACP Agent、Codex、Claude Code 的子 Agent 提供者，都经 `ctx.subprocess` 在独立进程里运行。[一手文档] DSH `docs/capability-seams.md` 中 `ctx.subprocess`、`ctx.subagents` 两行。
- Claude Code 提供者每次运行一个全新、无人值守的会话，经 Agent SDK（锁定 `@anthropic-ai/claude-agent-sdk` 0.3.263）驱动；不支持续接、恢复，`AskUserQuestion` 关闭，权限请求一律拒绝（bypass 模式除外）。[一手文档] DSH `packages/subagent/subagent-claude-code/README.md`；[读代码] 该包 `package.json` 的 `dependencies`。
- DSH 自身也以 ACP 服务端暴露（`dsh-acp`，`@agentclientprotocol/sdk` 1.4.0），面向「trusted programs」。[一手文档] DSH `packages/acp/acp/README.md`；[读代码] 该包 `package.json`。

[推断] 对 Relay 的直接参考：连「一切进程内」的 DSH，接外部 Agent 产品时也走进程边界；但它的 Claude Code 接入是新开会话、无人值守，与 Relay「接同一段原生会话、回答原生请求」的目标不同，不能照搬。细节归票 02（Claude Code 会话接入面调研）和票 03（ACP 能否作为 Relay 接入协议的调研）。

## 2. Cordis 现状

### 2.1 DSH 当前发布是否仍以 Cordis 为底座

是，但用的是 DSH 自己维护的分叉副本，不是 npm 上的 `cordis`：

- DSH 把 Cordis 及其基础库以源码形式复制进仓库，改名到 `@deepseek-ai` 作用域，理由是「the harness fully owns its framework layer (auditable, patchable, pinned)」。清单记录：`@deepseek-ai/cordis` 对应上游 `cordis` **4.0.0-rc.12**，提交 `01b396240ce47cf2779c40af9bc445bb748fe112`；Loader 对应上游 `@cordisjs/plugin-loader` 1.0.0-rc.9。[一手文档] DSH `vendor/README.md`「Manifest」。
- 发布标签 `dsh-v0.3.0-rc.4` 上的清单与 master 相同（仍是 rc.12 + 同一提交）。[一手文档] GitHub API 读取该标签下的 `vendor/README.md`。
- 实际发布物：`@deepseek-ai/dsh@0.3.0-rc.4` 的 98 个依赖里有 `@deepseek-ai/cordis ~4.2.1`、`@deepseek-ai/cordis-plugin-loader ~1.2.1`、`@deepseek-ai/cordis-plugin-include ~1.2.1`，没有上游 `cordis`。`@deepseek-ai/cordis` 的版本号跟随 DSH 发布（`latest` 4.2.1，2026-12-15），与上游的 4.0.0-rc.x 编号无关。[一手文档] `npm view @deepseek-ai/dsh@0.3.0-rc.4 dependencies`、`npm view @deepseek-ai/cordis dist-tags time`，2026-12-21 查询；DSH `vendor/README.md` 对版本号的说明。
- 本地改动登记：构建类 8 项（B1–B8）、提前合入上游修复 4 项（U1–U4）、自有补丁 18 项（P1–P18），P2 生命周期加固、P7 配置访问、P8 volatile 配置、P10 Loader 生命周期都标「DSH-owned; keep on every sync」。[一手文档] DSH `vendor/README.md`「Local modifications」。
- 分叉副本与上游现行 API 已明显分开：副本是 `ctx.plugin()`、`ReflectService`、`RegistryService`、`EventsService`、`CordisError`、六个数值的 `FiberState`、`parallel` / `serial` / `waterfall`；上游 main 已是 `ctx.use()`（`plugin` 留作弃用别名）、`ServiceRegistry`、`ComponentRegistry`、`EventEmitter`、`FiberError`、八个字符串状态（新增 `VALIDATING`、`UPDATING`），分发方法改名为 `emitAsync` / `bailAsync` / `cascade`。[读代码] DSH `vendor/cordis/src/*.ts` 与 Cordis `packages/core/src/*.ts` 的导出类与枚举；[一手文档] Cordis 发布说明 v4.0.0-rc.13 至 rc.16。

[推断] 「用 Cordis」因此有两种含义：跟上游 RC（每版都有破坏性变更），或依赖 DSH 的分叉（版本跟 DSH 走，补丁为 DSH 的需要服务）。DSH 这个最大的下游用户自己也停在上游的 rc.12、靠补丁日志维持。

### 2.2 上游 Cordis 的版本与稳定性

- README 仍写「**Cordis is under active development. The API is not yet stable and may change without notice.**」，文档链接后注明「official documentation is still under construction」。这句不稳定声明在 2026-08-13 的提交 `fab126f` 加入，2026-08-29 的 `b3df558` 保留，main `8dece7f` 依旧。[一手文档] Cordis `packages/core/README.md`；GitHub API 该文件的提交历史。
- 文档站首页是「Under Construction」，提示改读源码 JSDoc。[一手文档] Cordis `docs/guide/index.md`。
- npm 时间线：最后一个正式版是 3.18.1（2024-09-17）；4.0.0-alpha.0 发于 2024-11-11，此后 alpha.1–8、beta.0–7、rc.0–16，最新 rc.16 发于 2026-12-20。[一手文档] `npm view cordis time`，2026-12-21 查询。
- dist-tag：`latest` 指向 `4.0.0-rc.16`（直接 `npm install cordis` 就装到 RC），`next` 仍停在 `4.0.0-beta.5`（2025-06-01）。[一手文档] `npm view cordis dist-tags`。
- GitHub 上 v4.0.0-rc.9 至 rc.16 八个发布都没有勾选「prerelease」，但标签名是 RC、发布说明满是破坏性变更。[一手文档] GitHub API `repos/cordiverse/cordis/releases`。
- 破坏性变更逐版出现：rc.10 至 rc.16 每版发布说明都有「Breaking Changes」一节，rc.9 只有缺陷修复。挑最大的几项：rc.13（2026-11-12）把插件更名为组件、`ctx.plugin()` 改为 `ctx.use()`、所有 `@cordisjs/plugin-*` 包改名；rc.14（2026-11-25）官方服务挪进 `std:` 命名空间；rc.15（2026-12-07）用 `@cordisjs/spec` / `group` / `include` 取代 `@cordisjs/loader`；rc.16（2026-12-20）把内置宿主挪到 symbol 键、日志移出核心、事件方法改名、配置校验改为异步并改变 `FiberState` 的取值。[一手文档] Cordis GitHub 发布说明 v4.0.0-rc.9 至 rc.16。
- 上游核心源码里仍有 90 处 `@experimental` 标记（`component.ts` 15、`context.ts` 7、`events.ts` 11、`fiber.ts` 28、`reflect.ts` 13、`service.ts` 12、`utils.ts` 4），包括 `ServiceRegistry.provide`、`Context.services`、`Context.components` 这类核心入口；配置更新与优雅关停在文档里标「experimental」。[读代码] Cordis `packages/core/src/*.ts` 计数；[一手文档] Cordis `docs/guide/advanced/fiber.md`。
- 没有找到通往 4.0.0 正式版的公开计划：仓库没有 milestone；按「stable」「release」「roadmap」搜索 issue 没有相关条目；讨论区最新十个帖子里，除逐个 RC 的发布帖外都是其他话题，没有一个谈正式版。仍有生命周期缺陷未关，例如 #358「Re-plugging a provider while its previous instance is still unloading leaves it FAILED permanently」（2026-11-17 开）。[一手文档] GitHub API `milestones`、`gh search issues`、讨论区列表，2026-12-21 查询。

### 2.3 核实此前的否决理由

| 此前的理由 | 现在的一手事实 | 结论 |
|---|---|---|
| 官方 README 写明 API 未稳定 | main `8dece7f` 的 README 仍是这句话，且发布说明逐版有破坏性变更、核心有 90 处 `@experimental` | 成立，并有补充证据 |
| 4.0 预发布两年多 | 4.0.0-alpha.0 于 2024-11-11 发布，到 2026-12-21 约 25 个月，仍是 rc.16；`latest` 已指向 RC，但没有任何稳定声明与之配套 [推断] | 成立（略超两年） |
| （新增）它是 DSH 的稳定底座，可以「跟着 DSH 用」 | DSH 自己停在 rc.12 并维护 18 项补丁；分叉副本的 API 已与上游分开 | 不能把「DSH 在用」当作「Cordis 已稳定」的证据 [推断] |

## 3. 对照：其他插件架构

三者各取一个对「必须守住底线的宿主」有参考价值的侧面：VS Code 的进程隔离与契约纪律，OpenCode 的「上下文即客户端」与按清单授予能力，Claude Code 的进程外组件与经单一 API 中介的进程内扩展。

### 3.1 VS Code 扩展宿主

- 进程隔离：扩展跑在独立的 Extension Host 进程里，不能直接访问界面 DOM（页面元素树），目的是让行为不端的扩展不影响启动、不拖慢界面操作、不改界面。[一手文档] `api/extension-capabilities/overview.md`「No DOM Access」；`api/advanced-topics/extension-host.md`「Stability and Performance」。
- 宿主可以有多个：本地 Node.js、浏览器 WebWorker、远程（容器、SSH、WSL）；扩展用 `extensionKind` 声明偏好的运行位置。[一手文档] `api/advanced-topics/extension-host.md`。
- 进程隔离不等于权限收束：文档写明扩展宿主与 VS Code 本身权限相同（原文产品名处是文档模板变量），扩展可以读写文件、发网络请求、启动外部进程、改工作区设置。防恶意扩展靠首次安装时的发布者信任对话框（1.97 起）、市场的恶意软件扫描、签名校验和封禁名单。[一手文档] `docs/configure/extensions/extension-runtime-security.md`。
- 激活事件：扩展在 `package.json` 的 `activationEvents` 里声明何时激活（`onCommand`、`onLanguage`、`onStartupFinished` 等），宿主按需懒加载；1.74 起，自己贡献的命令、语言、视图不必再显式声明对应事件。[一手文档] `api/references/activation-events.md`。
- 贡献点：`contributes` 字段里的 JSON 声明（命令、菜单、视图、设置等），宿主不运行扩展代码就知道它提供什么。[一手文档] `api/references/contribution-points.md`。
- API 版本：`engines.vscode` 必填且不能是 `*`；官方称「we take Extension API compatibility seriously」，尽力避免破坏性变更；新 API 先作为 proposed API，只在 Insiders 版可用、不得用于已发布扩展，需用 `enabledApiProposals` 显式开启。[一手文档] `api/references/extension-manifest.md`；`api/advanced-topics/using-proposed-api.md`。
- 信任分级：扩展用 `capabilities.untrustedWorkspaces`（`true` / `false` / `'limited'`）声明在受限模式下能否运行、哪些设置要受信任才生效。[一手文档] `api/extension-guides/workspace-trust.md`。
- 重载的单位是整个扩展宿主进程：有「Developer: Restart Extension Host」命令；切换 profile 时 VS Code 重启扩展宿主而不重载窗口，组件可以参与重启、在重启前保存未保存的改动。[一手文档] `release-notes/v1_42.md`、`release-notes/v1_79.md`。

### 3.2 OpenCode

当前是 V2 插件 API（文档另有 V1 迁移指南）。一个插件包可以有服务端、终端界面、桌面 GUI、RPC 契约几个部分。[一手文档] OpenCode `services/site/src/docs/content/build/plugins/index.mdx`「Parts」。

服务端部分（主体）：

- 在 OpenCode 服务端进程内加载：`load(entrypoint)` 调用的 `importModule` 在 Bun 下就是一次 `import(specifier)`；运行时把插件对 `effect`（Effect，OpenCode 采用的 TypeScript 运行时库）和 `@opencode/plugin` 的导入重定向到宿主自己的模块实例，以共享 fiber、日志和 Schema 的内部状态。[读代码] OpenCode `packages/plugin/src/host.ts` 的 `load`、`packages/util/src/runtime/import.bun.ts` 的 `importModule`、`packages/plugin/src/runtime.ts` 的 `ensurePluginRuntime`；[一手文档] OpenCode `packages/plugin/README.md`「Packaging And Runtime effect」。
- 接口形态：插件上下文「is essentially an OpenCode server client」，读取和动作方法与对外客户端同形，另加变换、运行时钩子、注册、插件选项等插件专用方法，按领域分组（`ctx.session`、`ctx.permission`、`ctx.agent` 等）。[一手文档] OpenCode `build/plugins/server.mdx`「Context」；`build/plugins/migrate-v1.mdx`「Migrate the context」。
- 权限不收束：V1 提供的 Bun shell 助手 `$` 在 V2 去掉，改成插件「import and manage the process API your plugin uses」，即自行导入进程 API。[一手文档] OpenCode `build/plugins/migrate-v1.mdx`。
- 生命周期：`setup` 可返回清理函数；钩子和变换的注册归属插件，卸载时自动清理。[一手文档] OpenCode `build/plugins/server.mdx`「Lifecycle」；`build/plugins/migrate-v1.mdx`。
- 钩子：多个插件可注册同一钩子，按插件顺序运行，后者看到前者的修改。权限钩子 `evaluate` 可以把结果改成 allow、ask 或 deny，但「An explicit configured `deny` is final and does not invoke the hook」；插件还能用 `ctx.permission.reply` 直接回答待决的权限请求。[一手文档] OpenCode `build/plugins/server.mdx`「Hooks」「Permissions」。
- 分发与升级：`opencode.json` 的 `plugins` 列表（npm 包、Git、本地目录），`-` 前缀禁用；跟随版本范围的包启动时和每 24 小时检查更新、自动安装并重载，「If the new version fails to load, the previous one keeps running and stays installed」；两个承担组织策略的内置插件不允许被仓库配置移除。[一手文档] OpenCode `services/site/src/docs/content/plugins.mdx`「Control」「Manage」「Reload」。
- 契约版本：读过的文档里没见到服务端插件有独立的契约号 [推断]；文档只要求「Use versions compatible with the OpenCode release you target」。[一手文档] OpenCode `build/plugins/index.mdx`「Publish」。

桌面 GUI 部分（文档标为实验性）：

- `plugin.toml` 写 `contract = "1.22"`，格式 MAJOR.MINOR，「A 1.x host runs earlier 1.x plugins」。[一手文档] OpenCode `build/plugins/gui/index.mdx`。
- 按清单授予能力：「A plugin gets only the privileged capabilities its plugin.toml declares. Any call that needs an undeclared capability fails」，能力包括 `process`、`network`、`workspace-write`、`terminal`、`secrets` 等；首次运行前让用户确认来源和所请求的能力，批准绑定插件文件的 SHA-256，文件一变就要重新批准。[一手文档] 同上「Capabilities」。
- 带 `--plugin-hot` 启动时保存即原地重载。[一手文档] 同上「Run and reload」。

### 3.3 Claude Code 插件体系

- 插件是一个目录加 `.claude-plugin/plugin.json` 清单，组件包括 skills、commands、agents、hooks、MCP 服务器、LSP 服务器、输出样式、workflows 等；清单可声明 `engines.claude-code` 的 semver（语义化版本）范围（v2.1.323 起）、`dependencies`、`userConfig`；`network.hosts` 只供列出，不拦截任何主机。[一手文档] `plugins-reference.md`「Fields」。
- 多数组件在进程外或只是声明：settings hook 是事件发生时运行的 shell 命令（JSON 从 stdin 进，结果走退出码和 stdout）、HTTP 请求等；MCP 服务器是外部进程或服务；skill 只是 Markdown。[一手文档] `hooks.md`；`plugins/mods/overview.md`「Compare mods, settings hooks, skills, and MCP servers」。
- Mod（进程内扩展）：「Functions in a plugin that Claude Code calls in its own process」；hooks 模块「has no Node.js APIs, no timer globals such as `setTimeout`, and no network or file access of its own」，访问文件、进程、网络只能经 `$` 的各命名空间（`$.fs`、`$.process`、`$.http`、`$.session`、`$.mcp` 等），所以 `claude plugin validate` 能在不运行 mod 的情况下列出它处理哪些事件、调用什么。[一手文档] `plugins/mods/api.md`「Reach files, processes, and the network」；`plugins/mods/overview.md`「What a hook can do with an event」。
- 中介不等于收束：mod「aren't sandboxed」，能读写用户可访问的任何文件、启动程序、发网络请求、读环境变量与密钥、改写提示词和工具调用、在用户被询问前批准工具调用；`$.fs` 和 `$.process` 的调用可以绕过权限规则与 `PreToolUse` hook。[一手文档] `plugins/mods/overview.md`「What a mod can reach」；`plugins/mods/admin.md`「Know what happens by default」。
- 内置 guard：机器上有托管设置，或会话用 Team / Enterprise 登录时，Claude Code 在所有用户 mod 之前加载 `sec-default@builtin`，阻止用户 mod 改写系统提示词、托管指令和设置读取结果，并保证 deny 规则拒绝的调用仍被拒绝、ask 规则仍要询问；文档同时说明「None of these controls sandboxes a mod」。[一手文档] `plugins/mods/admin.md`「Know what happens by default」「Know which controls still apply」。
- 失败默认放行：没有 `.catch` 的 hook 抛错、超时或返回形状不对时，如果还没调用 `next` 就被跳过，由下一个处理器顶上；要「失败即拒绝」须自己加 `.catch`。hook 有执行时间上限（v2.1.339 起单个事件 40 秒），超时同样被跳过。[一手文档] `plugins/mods/events.md`「Handle a hook that fails」；`plugins/mods/reference.md`「Limits」。
- 重载：会话打开期间从 shell 安装或更新了 mod，在会话里运行 `/reload-plugins` 载入。[一手文档] `plugins/mods/overview.md`「Install or update a mod」。

[推断] 对 Relay 的旁注：Relay 的 Claude Code 适配很可能有一半是跑在 Claude Code 进程里的 mod，受上述时间上限、默认放行的失败语义和 `engines.claude-code` 约束。这条边界的细节归票 02；这里只记它对插件契约的影响：Relay 的「Agent 接入插件」天然跨进程、跨发布节奏。

## 4. 对照表

三个容易混在一起的性质分列：接口窄不窄（插件拿到的是按能力授予的接口还是底层上下文）、有没有崩溃隔离（进程边界）、权限有没有收束（插件能否绕过接口直接碰文件、网络、进程）。单元格的出处见第 1–3 节对应条目；标「未核实」的是本次没有读到一手说明的。

| | DSH（Cordis 分叉） | VS Code 扩展宿主 | OpenCode 服务端插件 | OpenCode 桌面 GUI 插件（实验） | Claude Code command hook / MCP 服务器 | Claude Code mod |
|---|---|---|---|---|---|---|
| 接口形态 | 放开：共享上下文，不声明 `inject` 也能用 `ctx.get` 取同域已就绪的服务 | 宽 API + 声明式贡献点 | 与对外客户端同形的上下文 + 钩子 | 按清单授予的能力 | 事件 JSON 进、决定出 | 一切经 `$` 中介，但 `$` 本身很宽 |
| 进程边界（崩溃隔离） | 无：同进程；游离异常让整个宿主退出 | 有进程边界（独立扩展宿主进程）；崩溃后的行为未核实 [推断] | 无：同服务端进程 | 未核实 | 有：command hook 每次事件起一个进程；MCP 服务器是外部进程或服务 | 无：同 Claude Code 进程；失败或超时的 hook 被跳过 |
| 权限收束 | 无：插件在工作区沙箱之外、拥有进程全部权限 | 无：与 VS Code 同权限 | 无：插件自行导入进程 API | 文档声明有：未声明能力的调用失败；执行机制未核实 | 未核实（未读到对 hook 进程或 MCP 服务器的沙箱说明） | 无：用户全部权限 |
| 宿主如何守不变量 | 服务内判定、只能收紧的 guard、封闭结果、冻结身份、审计成对 | 不让扩展碰 DOM；受限模式 | 配置的 deny 最终有效；策略插件不可移除 | 能力清单 + 按文件哈希批准 | hook 只能经退出码和 stdout 把决定交回宿主，由宿主执行 | 内置 guard 下 deny / ask 规则优先于 mod |
| 生命周期 | fiber 状态机 + 可撤销的 effect | 激活事件懒加载 | `setup` 返回清理函数，注册自动清理 | window / app 两半 | command hook 每次事件一个进程；MCP 服务器的生命周期未核实 | `register(on)`，重载时重跑 |
| 契约版本 | 单一 DSH 版本号（`engines.dsh` 或 peer），预览期高频破坏 | `engines.vscode` + 稳定 API + 仅 Insiders 的 proposed API | 跟随 OpenCode 发布 | `contract = MAJOR.MINOR`，同主版本向后兼容 | 插件级 `engines.claude-code` | 插件级 `engines.claude-code` |
| 热重载 | 配置重组可用；代码替换依赖 Node 内部接口，profile 重组路径上替换失败不恢复旧版 | 重启整个扩展宿主进程 | 配置目录变更自动重载；新版加载失败则保留旧版 | `--plugin-hot` 原地重载 | command hook 每次调用都是新进程；MCP 服务器未核实 | `/reload-plugins` |
| 分发与信任 | npm / pnpm bundle、可选索引市场；兼容检查不防恶意 | 官方市场 + 签名 + 扫描 + 发布者信任 | npm / Git / 本地目录 | 首次运行前确认能力 | 插件市场 | 插件市场；`claude plugin validate` 静态列出调用 |

## 5. Relay 应采用 / 避开的模式

前提（来自仓库，不是本次调研的发现）：规划图把第三方插件市场列为范围外，「插件化指架构可扩展，不含对外分发插件」（`docs/wayfinder/relay-plan/map.md`「Out of scope」），所以 Relay 要防的是一方代码的缺陷和不变量被意外绕过，不是恶意插件；kickoff 对齐票（票 00，产品理解对齐）已定「核心只留安全底线、其余插件化」。以下每项都是给票 11（插件架构决策票）的输入，最终由票 11 结合票 04（另一张插件内核调研票）决定。本节的推荐全部是 [推断]，依据是第 1–3 节标了出处的事实。

### 5.1 按能力授予接口，还是放开底层

- 你会看到的差别：放开底层时，任一插件都能直接写会话账本、直接调 Agent 发送；按能力授予时，插件只能「报告事实」和「提出请求」，写账本、去重、授权判断、结案待决事项只发生在核心里。
- 证据：DSH 选了「没有特权核心」，于是每个要守的不变量都得在拥有它的服务内部单独加固（审批的 `never` 在服务路径内判定、guard 只能拒绝、结果封闭、身份冻结），而且明说挡不住插件代码本身（1.9）。Cordis 的 `inject` 只是就绪声明，不声明也能用 `ctx.get` 取同域已就绪的服务（1.4）。Claude Code mod 把一切访问收进 `$`，换来静态审查能力，但 `$.fs` / `$.process` 仍可绕过权限规则（3.3）。OpenCode GUI 插件按清单授予能力、未声明即失败（3.2）；它是对照对象里唯一真正按能力授予的例子，但文档标为实验性，执行机制本次未核实。
- 选项：一是放开（共享上下文，如 DSH）；二是按插件类别各给一个窄的宿主接口对象，构造时注入；三是在二的基础上再加一份很小的声明清单（实现了哪些扩展点、请求哪些能力、契约版本）。
- 推荐三。理由：Relay 的硬约束（送达分层、绝不自动重发、原生请求只答一次）本质都是「谁能写哪条记录」，窄接口让绕过在类型层面就写不出来；清单让手机端能显示「哪些插件在跑、各自能做什么」，代价只是一份 JSON。插件都是一方代码，所以窄接口的价值在防误用和便于测试，不当作安全边界。
- 若不定：插件可能绕过「先落盘再交给适配器」直接发送，出现重复发送或错误的送达状态，只能靠代码评审发现。

### 5.2 进程内，还是独立进程

- 你会看到的差别：同进程时，一个插件的游离异常可能让常驻进程整个掉线，手机看到设备离线、在途动作停在「待核对」；独立进程时只有那个插件掉线，代价是进程间通信和更多部署件。
- 证据：DSH 同进程，游离的未处理 rejection 或未捕获异常「regardless of entry id」都让宿主退出（1.7）；VS Code 用独立进程挡住扩展拖垮界面，但不收束权限（3.1）；DSH 接外部 Agent 产品一律放进程外（1.11）；OpenCode 的插件上下文与对外客户端同形（3.2），说明「可远程化的接口形状」与进程内运行可以兼得。kickoff 技术方案已写「观察、验收、委托先是本机进程内可单测的模块。等有真实隔离或扩容需求再拆进程」（`docs/kickoff/relay-design.md`「一、第一条工作链路」第 5 条）。
- 选项：一是全部同进程、接口随意；二是同进程起步，但接口从第一天按可跨进程设计（全异步、参数和返回值可 JSON 序列化、不传共享可变对象、不暴露核心内部对象），并给每个插件回调包错误边界；三是一开始就把插件放进子进程或 Worker。
- 推荐二，与已有方案一致，新增的只是「接口按可跨进程设计」和「错误边界」两条。Agent 本体本来就在进程外（Claude Code、Codex 各自的进程）。拆分时机的判断标准 [推断]：处理大量外部输入、可能阻塞事件循环、或发布节奏与常驻进程不同的插件先拆。
- 若不定：接口一旦写成共享对象，日后拆进程要改所有插件；没有错误边界和游离异常策略，常驻进程会随任一插件的缺陷掉线。

### 5.3 契约版本

- 你会看到的差别：没有契约版本时，手机上缓存的旧网页、或独立升级过的 Claude Code 端 mod，与新版常驻进程之间可能静默不兼容，表现为状态显示错误而不是明确报错。
- 证据：DSH 只有一个产品版本号，预览期 25 个版本、294 篇迁移指南（1.10）；Cordis 每个 RC 都有破坏性变更（2.2）；VS Code 是 `engines.vscode` + 稳定 API + 只在 Insiders 可用的 proposed API（3.1）；Claude Code 是 `engines.claude-code`（3.3）；OpenCode GUI 是 `contract = MAJOR.MINOR`、同主版本向后兼容（3.2）。
- 选项：一是像 DSH 用一个全局版本号；二是每个扩展点各自一个 MAJOR.MINOR 契约版本，插件在清单里声明，核心拒绝主版本不匹配者；三是在二之上把真正跨发布周期的线协议（手机网页与常驻进程、常驻进程与 Claude Code 内的 mod、常驻进程与中转）单独做版本协商，同仓库同进程的 TypeScript 接口交给编译器。
- 推荐三，并照 VS Code 的做法把实验性字段放在显式开关后面，不进稳定契约。
- 若不定：跨进程两端升级不同步时没有可判定的失败点，可能把「没送达」显示成「已送达」，直接违背送达分层的承诺。

### 5.4 热重载

- 你会看到的差别：做进程内代码热替换，改插件不用重启，但替换失败时插件停摆且旧版不回来；不做，就要靠快速重启加从账本恢复。
- 证据：DSH 的代码替换依赖 Node 加载器内部接口，Worker 和动态 `import()` 保留旧缓存；在 profile 重组路径上，旧模块被驱逐后替换失败则「the previous version is not restored」（源码监视路径会回滚）；headless / SDK / ACP 三类 bundle 默认关闭 HMR（1.6）。VS Code 的重载单位是整个扩展宿主进程（3.1）；OpenCode 自动升级时新版加载失败就保留旧版（3.2）。
- 选项：一是自建进程内代码热替换；二是配置变更和插件开关走「每个注册都返回撤销函数」的卸载重装，代码升级走重启插件所在进程（或整个常驻进程）再从账本恢复，升级时新版起不来就继续跑旧版。
- 推荐二。Relay 本来就必须处理「调用 Agent 后、存回执前崩溃」（kickoff 技术方案「发送和恢复」第 3 条），重启即升级可以复用同一条恢复路径并被同一组故障测试覆盖。
- 若不定：自建热替换要长期跟随 Node 内部接口；在人不在电脑前的场景里，替换失败等于这台设备失联。

### 5.5 Cordis 能否做 Relay 的插件内核

- 推荐不采用，上游和 DSH 分叉都不用；借鉴它的思想自写精简内核：注册即可撤销的 effect、按依赖就绪激活、带 `next()` 的拦截链。
- 理由：上游 API 仍在每个 RC 改名、改状态机、改事件接口（2.2）；DSH 分叉的版本跟随 DSH 发布、补丁服务于 DSH，且它「没有特权核心」的设计与 Relay 已定方向相反（2.1、5.1）。
- 若采用上游：每个 RC 都要迁移，rc.13 到 rc.16 连续四版都有改名和语义变化。若采用 DSH 分叉：Relay 依赖一个并非为通用用途发布的框架副本。

### 5.6 值得照搬的具体机制

下列多数约束 kickoff 技术方案已经写了（「审批绑定当前请求和参数」「先取得有效决定的一端生效」「复用标识但内容或目标变化应拒绝」「主机写入动作记录后才交给适配器」）。DSH 的参考价值在于示范插件化之后怎样不让它们被绕开，而不是新增约束：

1. 封闭的结果集合，失败即拒绝。回答原生请求的结果只有「批准一次 / 拒绝 / 撤回 / 无法回答」；缺失、抛错、返回非法值都归「无法回答」，不放行。出处：DSH `ApprovalService`（1.9）。
2. 策略在核心自己的请求路径内判定，早于任何插件。设备授权、吊销、去重检查不做成插件监听器。出处：DSH `ApprovalService.decide` 对 `never` 的处理（1.9）。
3. 单一决定位，先到先得，迟到的回答丢弃。出处：DSH「the first answer occupies the single decision slot」（1.9）。
4. 插件贡献的策略只能收紧：可以拒绝或标记，不能把核心的拒绝翻成允许。出处：DSH `ToolGuard`；同类做法见 OpenCode「配置的 deny 是最终的」、Claude Code 内置 guard 下 deny 规则优先（1.9、3.2、3.3）。
5. 身份冻结、内容不可改写：动作落账后，插件不能改正文、目标和期望回合。出处：DSH 工具管线（1.9）。
6. 先写审计再返回决定，写不进日志就不返回决定。出处：DSH 审批审计成对（1.9）。
7. 注册即可撤销：插件卸载时自动撤销它的全部注册。出处：Cordis effect、OpenCode 注册自动清理（1.3、3.2）。

### 5.7 应避开的做法

1. 「没有特权核心」：与 Relay 已定方向相反，DSH 为此付出了逐个服务加固的成本，且仍挡不住插件代码（1.9）。
2. 拿依赖注入或服务定位当访问控制：Cordis 的 `ctx.get` 绕过 `inject`（1.4）。
3. 把 `node:vm` 或同源 iframe 当沙箱：DSH 自己声明它们不是安全边界（1.9）。
4. 安全相关钩子默认放行：Claude Code mod 的 hook 失败即被跳过（3.3）。Relay 决策路径上的插件失败必须按「拒绝」或「待核对」处理。
5. 让插件直接回答原生请求：OpenCode 的 `ctx.permission.reply`、Claude Code mod 可在用户被问之前批准（3.2、3.3）。Relay 里只有核心能结案，依据是授权设备上的本人操作；术语表也写明 Super Agent 不代答（`GLOSSARY.md`「直接聊」）。
6. 全产品共用一个高频变化的版本号充当插件契约（1.10）。
7. 进程内代码热替换（1.6）。

## 未解决

1. OpenCode 服务端插件在运行期（钩子、变换）抛错时宿主怎么处理，读过的文档里没有写明。桌面 GUI 插件跑在哪个进程或引擎、崩溃是否隔离、能力清单靠什么机制强制执行，也都未核实。
2. Claude Code 的 command hook 进程和 MCP 服务器是否受沙箱约束，MCP 服务器随什么生命周期起停，本次没有读到一手说明。
3. Claude Code mod 的 hooks 模块具体在什么执行环境里运行，文档只说在 Claude Code 自己的进程、没有 Node API、有时间上限；一个同步死循环会不会卡住整个 Claude Code，未查到。
4. VS Code 扩展宿主崩溃后是否自动重启、按什么策略，读过的页面里没有一手说明，只确认了手动重启命令和切换 profile 时的重启。
5. Cordis 4.0.0 正式版有没有时间表：仓库没有 milestone，按关键词没搜到相关 issue。讨论区只看了标题，论文仓库没读，不排除计划写在那里。
6. DSH 选择「没有特权核心」的设计理由：仓库 `.agents/notes` 下有设计记录，本次没有通读。
7. 跨票线索，不在本题范围：
   - DSH 接 Claude Code 用的是 Agent SDK 一次性会话，不是 ACP（1.11）。
   - Claude Code 内置 guard 加载时，用户 mod 的批准不能跳过 ask 规则（3.3）。
   - 这两点可能影响票 08（Agent 接入协议决策）和票 09（Claude Code 接入方式决策），需由票 02 或票 07（Claude Code 实测任务）核实。

## 待实测清单

1. Relay 常驻进程的错误边界：插件回调抛出未捕获异常或未处理 rejection 时，哪些情况能被拦住、哪些仍让进程退出；重启后从账本恢复到「待核对」要多久。它决定 5.2 的错误策略。
2. 如果把 Agent 适配的常驻进程一侧放进子进程，流式事件经进程间通信的延迟和吞吐，手机端实时显示能否察觉。它决定拆进程是否值得。
3. 在当前安装的 Claude Code 版本上核对以下几点（归票 07）。它们决定「Agent 接入插件」跨进程契约的形状。
   - mod 的 hook 时间上限、失败即跳过、`.catch` 实现失败即拒绝，是否与文档一致。
   - hooks 模块没有定时器，mod 能否与常驻进程保持长连接（`$.process.open`、`$.http.fetch` 的限制）。
4. 本人的账号类型和这台机器上，内置 guard（`sec-default@builtin`）是否加载（归票 07）。它决定 Relay 的 mod 回答原生请求时与 deny / ask 规则谁先谁后。
