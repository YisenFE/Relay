# 40: 核心接上扩展点：事件出口接到分发队列，拦截和分派，会话作用域的开关时机，插件状态告诉核心

Status: resolved
Blocked by: 30, 33, 36, 37

## 做成什么

票 33 起核心把要广播的事件交给“核心的事件出口”，票 30 立起了宿主的分发队列和会话作用域端口；这张票把两边接起来，并补上核心直接调的拦截和分派。做完之后能看到：

- **事件出口接到分发队列**：核心每次提交后交给事件出口的事件（`inbound.state`、`session.registered`、`session.liveness`、`session.state`、`session.update`、`turn.completed`、`session.forgotten`、`takeover.changed`、`binding.changed`）经分发队列真的到达订阅它们的夹具插件，按会话串行。会话相关的在那个会话的作用域上发，其余在 `root`；`inbound.state` 有会话的在会话上发，还没有会话的（等选择、开会话还没登记上）在 `root` 上发，挂在 `root` 的订阅者两种都收到。`sessions.update` 在本票实现：转发一条中性更新，不落库，在会话的作用域上发 `session.update`。
- **拦截**：核心处理一句话时直接调、等结果，不进分发队列：先 `inbound.rewrite`（`waterfall` 改写），再单独调 `inbound.veto`（`first` 否决）。拦截钩子出错、超时（10 秒）或被中止时，那句话不执行，转 `rejected`，原因写明，附“重新发送”。话题里的话和开会话的第一句话都走这一步。
- **分派**：`card.action`、`menu.click`、`command.terminal`、`command.chat` 由核心直接调、等结果，不进分发队列。键没有处理函数时调用方拿到“没有处理”；处理函数出错时记日志、把错误作为结果交回调用方，不变成未捕获异常。
- **会话作用域什么时候开、什么时候关**（经票 30 的端口）：核心第一次要在某个会话上分发事件或送达时开它，开完再发；启动时不给已知会话逐个开；会话被遗忘时关；会话没有进程开着（`detached`）而又没有还没了结的入站消息、它的分发队列也空了时关，下次有动静再按需开。
- **宿主把插件状态的变化告诉核心**：插件停用、启动失败、恢复时，宿主调核心的内部入口，核心把它当作“这个 agent 的适配插件在不在”的事实输入（收到之后的处置在票 36，已在核心接缝测过）。
- **重载因会话作用域失败时点名会话**：配置重载因为某个会话作用域里新版本建不出来而失败时，宿主提示写明是哪个会话，不自动关掉它重试。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §5.2 表里“调用约定”一行、“调用约定”全文、“配置驱动”里会话作用域那一条；§5.3 全文；§5.4 的“谁的钩子”“在哪个作用域上调”、拦截表、分派表；§5.5 第 2、10、12 条（第 12 条写了拦截钩子的时限 10 秒）；§4.3“M4 要实现的动作”里 `sessions.update`、`inbound.click`、`menu`、`terminalCommand`；§4.4 路由表“话题里的话”一行（拦截出错转 `rejected`）、“开会话路径”的“改写与否决”、“适配插件不在或还没报上会话时”（宿主告诉核心）。
- plan M4 第 2 条第 4 点（拦截钩子出错、超时或被中止时转 `rejected`）、第 3 条第 5 点（会话作用域按需开、跟着终端关；插件状态变化时宿主告诉核心）。
- 决策票 03、17、18（G7、G10 保持不改）。
- 原型甲（M4 宿主原型实测之一，规格 §3.4 起这样称呼）Q2（从插件在 `root` 上的处理函数调核心、核心在另一个作用域上调宿主钩子，调得通）、Q7（关掉作用域再升级就成功）。

## 在哪里测

两处接缝：

- **核心**：真的 SQLite，假时钟，夹具插件挂拦截钩子和分派钩子。拦截：改写生效；否决 → `rejected`；`inbound.rewrite`、`inbound.veto` 各自抛错、超时（假时钟走过 10 秒）、被中止 → `rejected`，原因写明。分派：没有处理函数、处理函数抛错。会话作用域的开关时机：用一个记录调用的作用域端口断言何时开、何时关。
- **宿主**：从“启动桥接程序”入口测，用订阅观察钩子的夹具插件和 `status` 观察。测：一句话从 `received` 到 `delivered` 的每次状态变化都按顺序到达订阅 `inbound.state` 的夹具插件；票 33–39 各种动作产生的事件各至少一种到达（`session.registered`、`session.liveness`、`session.state`、`session.update`、`turn.completed`、`session.forgotten`、`takeover.changed`、`binding.changed` 各一个）；还没有会话的消息的 `inbound.state` 在 `root` 上发；会话作用域按需开、遗忘时关、detached 且无事时关，`status` 里开着的数随之变化；用配置把一个假的适配插件关掉，核心收到了“这个适配插件不在”的输入（只断言输入到了核心，不重复测 30 秒后 `failed`）；重载因某个会话作用域建不出来而失败，宿主提示点名那个会话。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 订阅 `inbound.state` 的夹具插件，在一句话从 `received` 到 `delivered` 的每次状态变化后按顺序各收到一次；挂在 `root` 上的订阅者也收到还没有会话的消息的状态。
- [x] `session.registered`、`session.liveness`、`session.state`、`session.update`、`turn.completed`、`session.forgotten`、`takeover.changed`、`binding.changed` 各有一个测试证明对应动作提交后夹具插件收到；`sessions.update` 不落库。
- [x] `inbound.rewrite` 改写后的文字是送进会话的那句；`inbound.veto` 否决 → `rejected`；两个钩子任一抛错、超时 10 秒或被中止 → `rejected`，原因写明。开会话的第一句话同样如此。
- [x] `card.action`、`menu.click`、`command.terminal`、`command.chat` 的键没有处理函数时调用方拿到“没有处理”；处理函数抛错时调用方拿到错误、日志有记录、故障边界不计数。
- [x] 会话作用域在第一次要发事件或送达时才开；启动时不开；会话被遗忘时关；detached、没有还没了结的入站消息、分发队列空了时关；之后有动静再开。
- [x] 用配置停用假的适配插件后，核心收到这个适配插件不在的输入；再打开后收到它恢复的输入。
- [x] 重载因某个会话作用域里新版本建不出来而失败时，宿主提示写明是哪个会话。
- [x] `npm run check` 通过。

## 不在这张票里

- 分发队列本身、作用域端口本身、宿主自己发的 `config.changed` 和 `host.notice`：票 30。
- 适配插件不在时核心一侧的排队和 30 秒：票 36。
- `local.endpoint` 的分派、放手信号、请求顺序：票 32。
- 卡片点击的白名单和 10 秒去重：票 33；菜单和终端命令的入口：票 38。
- 插件发布的观察钩子（`feishu.connection` 等）由发布者自己调：M5 起。
- 改内核的 G7、G10（内核规格 §8.4 的“不会自锁”和“升级期间开关的作用域”两条保证）：不做（plan M4 第 6 条）。

## Comments

- 2026-12-09，票 30：分发队列是 `src/host/dispatch.ts` 的 `Dispatch`（`Bridge.dispatch`），`emit(钩子, 'root' | { session }, ...参数)` 同步返回，会话上的事件由队列先经 `src/host/session-scopes.ts` 的 `SessionScopes`（`Bridge.scopes`）开作用域再发，所以“第一次要发事件时开”已经成立，本票再接“送达时开”和关的规则。“分发队列空了才关”要的“这个会话的队列空没空”队列现在不给，加一个读法即可（按会话的那一串排空时已经丢掉）。`src/host/hooks.ts` 里核心喂的钩子的参数类型（`RegisteredSession`、`SessionState`、`SessionUpdate`、`CompletedTurn`、`Binding`、`InboundChange`）只照规格 §5.4 写了最少的字段，接上核心时和核心的记录对齐。
- 2026-12-09，票 30 与票 33 接上之后：观察钩子的参数里 `session.liveness`、`session.state` 的 `activity`、`binding.changed` 已用核心的 `Liveness`、`Activity`、`Binding`（`binding.changed` 收的就是 `CoreEvent` 里那条 `Binding | null`）。和 `CoreEvent` 还不一样、接出口时要定的：`session.registered` 钩子收 `{ id, agent, cwd }`（`RegisteredSession`），核心交整条 `Session`；`takeover.changed` 钩子收 `enabled: boolean`，核心交整条 `Takeover`；`session.state` 钩子收 `{ activity, waitingFor }`（`SessionState`），核心交 `state`、`waitingFor`、`promptId`；`inbound.state` 钩子收 `{ key, session, state: string, replay }`（`InboundChange`），核心交 `sessionId`、`state: InboundState`、`attempt`、`reason`、`replay`。`Core` 现在建在 `Bridge.goOn` 里、`Dispatch` 之前，不给 `events` 端口：接的时候把 `Dispatch` 提到 `Core` 之前建，或给 `Core` 一个转发到它的出口。
- 2026-12-09，票 31：宿主在插件状态变化时“告诉核心”要接在这几处（都在生命周期队列里跑）：停用是 `src/host/driver.ts` 的 `Driver.hold`（故障边界的暂停和一直停用经 `Driver.suspend` 走到这里，抢键也是）和 `Driver.disableOff`（配置关掉）；启动失败是 `Driver.report` → `Driver.retryFailed`（这一批里的和被内核顺带激活而失败的都到这里）；恢复是 `Driver.again`（故障边界 60 秒后的 `enable`，成败由 `Driver.retried` 读 `explain()`）和 `Driver.commit`（重载给了新对象）。故障边界本身在 `src/host/fault.ts` 的 `FaultBoundary`，它只做决定、不直接调内核。
- 2026-12-09，实现（票 40）。设计和测到的写在规格 §5.4“核心接上扩展点的实现”，这里只记交接的去向、取舍和没测的。
  - 交接逐条的去向：
    - 票 30（经 `Bridge.dispatch` 投事件、经 `Bridge.scopes` 开关作用域）：`Bridge.goOn` 改成先建 `SessionScopes`、`Dispatch`，再建 `Core`，`events` 是 `src/host/core-events.ts` 的 `coreOutlet`，`scopes` 是同一文件的 `coreScopes`。“这个会话的队列空没空”的读法做成 `Dispatch.whenDrained(会话, then)`：把 `then` 排在那个会话的队尾，轮到时它还是队尾才跑（只读“有没有那一串”不够：关是异步的，要排在已投的事件之后，又要在它之后再有事件时作罢）。钩子参数的四处差别（`session.registered`、`takeover.changed`、`session.state`、`inbound.state`）一律改成核心的记录，`turn.completed` 也是，`hooks.ts` 里票 30 的 `RegisteredSession`、`SessionState`、`SessionUpdate`、`CompletedTurn`、`InboundChange` 删掉或挪进 `src/core/model.ts`（`SessionUpdate`、`SessionState`、`CompletedTurn`、`InboundChange` 现在在那里），理由见规格。`dispatch.test.ts` 跟着改了两处参数和成员表（宿主钩子 18 个）。
    - 票 31（接在 `Driver.hold`、`disableOff`、`retryFailed`、`again`、`commit`）：没有逐个接，改成在 `DriverParts.committed` 里读一次 `explain().taps` 比 `agent.adapter` 的键（`src/host/adapters.ts`）。`committed` 本来就在这五处之后各调一次（`retryFailed` 前的 `submit` 也调），比较整个集合还能接住驱动没点名的情形（依赖的插件停了、它跟着变 `inactive`）；`driver.ts` 只为下面那条改了一处。
    - 票 33（事件出口被丢掉；拦截钩子出错时 `claim` 以那个错误拒绝、行停在 `received`；`card.action` 没有处理函数时返回“已处理”）：出口接上；拦截钩子出错、超时、被中止都转 `rejected`（原因 `intercept-failed`），`claim` 不再因此拒绝；`card.action` 没有处理函数时返回 `{ outcome: 'unhandled' }`，处理函数抛错时 `{ outcome: 'failed', error }`。
    - 票 34（事件出口抛错时副作用留到下一次提交）：`Commits.flush` 先取出事件和副作用，出口抛错时副作用照跑、再抛；测试直接对 `Commits`。
    - 票 36（从插件名找到 agent、在暂停、停用、启动失败、恢复时调 `Core.adapterChanged`；`turn.completed` 的参数；`session.forgotten` 关作用域）：agent 从 `explain().taps` 里 `root` 上 `agent.adapter` 的键读，见上；`turn.completed` 的参数是 `{ promptId, ended }`，不带摘要；遗忘时核心说“不需要了”，宿主排在那个会话的队尾关。
    - 票 37（开会话的第一句话也走拦截）：同一个 `intercept`，测了两个钩子 × 三种失败。
    - 票 38：`menu.click`、`command.terminal`、`command.chat` 三个钩子和参数类型（`MenuClick`、`TerminalCommand`、`ChatCommand`）本票声明在契约模块里，通用的结果处理是 `src/core/calls.ts` 的 `dispatchKeyed`；票 38 的入口照 `InboundEntry.click` 那样经它调。已在票 38 的 Comments 留了一条。
  - 取舍：
    - 拦截的超时用宿主时钟自己中止（`bounded`），不用内核调用选项的 `timeout`（Node 的定时器，假时钟管不到），和分发队列同一个做法，上限就是 `DISPATCH_LIMIT_MS`。
    - 收尾时 `root.close()` 中止在途的拦截，那句话也按“被中止”转 `rejected`（规格 §5.5 第 12 条没有分收尾），收尾的写入可能落在库关掉之后，那时写不进、记日志，行停在 `received`、下次启动重新路由。没测收尾这一条。
    - `core-restart.test.ts` 的三个测试原来用“抛错的 `inbound.rewrite`”模拟路由中途崩溃，现在拦截出错不再让路由抛错，改成抛错的判断入口（`WorldOptions.decide`）；`core-delivery.test.ts` 的“claim 之后、路由之前崩溃”先关掉旧核心的连接再让它的 rewrite 失败（活着的旧核心会把那句话转 `rejected`）。
    - 适配插件在 `setup()` 里报的 `liveness` 会被随后的“又在运行”清掉：约束写进规格，留给 M6。
  - 没测的：故障边界 60 秒后重试成功、启动失败、因依赖变 `inactive` 时宿主告诉核心（都走同一个 `committed`，宿主接缝只测了配置关、开和 `Driver.suspend` 暂停）；收尾时在途的拦截；会话作用域里挂的拦截或分派钩子（规格写明都在 `root` 上调）；`dispatchKeyed` 给 `menu.click`、`command.*` 的真入口（票 38）。
  - 共用文件：`src/core/core.ts`（`CorePorts.scopes`、`Commits` 的出口换成 `publish`、两段注释、三个默认的空函数）、`src/host/contract.ts`（`sessions` 令牌加 `update`、三个分派钩子、`hooks.ts` 转出的类型列表缩短）、`src/core/parts.ts`（`ScopePort`、`Parts.scopes`）、`src/host/bridge.ts`（`goOn` 的建造顺序）。`quality/unmeasured-baseline.json` 加了四条（三个钩子的 `keyed: true`、`update: true`），手写，带理由。
  - 变异基线：桥接程序没有 `quality/mutation-baseline.json`，改到的行在任何变异基线里作为条目原文出现的 0 条。
- 2026-12-09，票 40 补一次（完工复看后）：宿主告诉核心的测试原来只读宿主自己写的日志 `core.adapter-changed`，去掉对 `Core.adapterChanged` 的调用测试照样过；现在加了核心一侧的证据（配置关掉后 `sessions.reported` 变 0，再打开、会话再报上后新来的话转 `sent`），那个变异被杀。遗忘时“关排在队尾”的变异单独跑遗忘那一段也失败，规格的说法改成实测的。决策票 03、17 的答案和实现一致（谁开谁关以规格 §5.3 为准，票 17 的 Comments 已注明）。`docs/plan.md` M6 第 1 条加了一条交接：适配插件在 `setup()` 里报的 `liveness` 会被随后的“又在运行”清掉，要在激活之后再报；它要在插件对象上挂 `agent.adapter`。
- 2026-12-09，合并于 feishu-cc-m4：票 39、票 38 cherry-pick 到本票之后，语义接合在提交“feishu-cc: tickets 38, 39 and 40 joined: text commands, the menu and /feishu go through the keyed dispatch, a text command that fails is failed, and the start's replay opens the scopes it needs”。三个分派钩子留一份，参数类型取票 38 的（`ChatCommand { key, text }`、`TerminalCommand { sessionId, args }`：`inbound` 表不存发送人），`core-wiring.test.ts` 的两个字面量跟着改；票 38 的三个入口都经 `dispatchKeyed`，上面“没测的”里“`dispatchKeyed` 给 `menu.click`、`command.*` 的真入口”已在 `test/core-main-chat.test.ts` 测了。“启动时开着的作用域是 0”的前提写进了测试：核心接缝那条库里没有消息；宿主接缝那条库里有两句缺提示的 `failed`，票 38 的启动时重播开了它们的会话作用域，会话一个 `detached`、一个已遗忘，随即关掉，测试现在也断言了这两条重播；另补一条会话上次所知 `attached` 时重启后作用域是 1。`wiring.test.ts` 里主界面那句话按票 38 转 `awaiting_pick`。变异基线条目：0 条。
