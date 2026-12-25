# 33: 一句话走完全程：登记、交给持有者、确认开始、回报结果，崩溃在任意两步之间都至多执行一次

Status: resolved
Blocked by: 28

## 做成什么

核心的第一条完整的路：在一个已绑定、接管中、有进程开着（`attached`）的会话的话题里，飞书发来一句话，核心把它登记、路由成 `sent`，适配插件取到它列给持有者，持有者的实例确认开始（`submitting`），回报结果（`delivered`）。做完之后能看到：

- 状态库加一个迁移，建 `sessions`、`bindings`、`takeover`、`inbound` 四张表和它们的约束（规格 §4.2 各行）。
- **核心服务**经能力插件 `core` 绑成内核服务，插件写进 `deps`、用 `ctx.use` 调：
  - `sessions`：`upsert`（不带启动凭据的登记）、`setLiveness`、`setState` 只写字段（各自的连带处置在票 35、36）、`get`、`list`；
  - `bindings`：`get`、`byThread`、`rebind`、`unbind` 和“会话与话题两个方向都唯一”的约束；`ensure(sessionId)` 的签名定下：没有绑定就经一个建话题的端口建话题（网络调用，不在事务里），建成后在一个事务里写绑定；M4 只有测试里的假端口；
  - `takeover`：`set`、`get`、`list`；
  - `inbound`：`claim(message)`、`click(action)`、`get`、`list(sessionId, state)`；
  - `delivery`：`listable(sessionId)`、`confirm(commandId, instance, isRightAsker)`、`report(commandId, result)`、`queue(sessionId)`。
- **入口检查**（规格 §4.4“入口”第 1–3 步）：
  - 白名单：消息看发送人，卡片点击看操作人，名单取当前生效配置的 `security.allowlist`；不在名单里的消息只记日志、不登记，卡片点击返回“无权操作”。
  - 消息去重：`claim` 在一个事务里做“消息 ID 不存在则插入”，同一消息再来返回“不是第一次见到”和它现在的状态。
  - 卡片点击去重：同一张卡片、同一个按钮值，10 秒内重复的只处理第一次；过了 10 秒照常处理。过了入口的点击由核心调 `card.action` 分派，把处理函数的结果交回调用方。
  - 定路径：消息的 `create_time` 早于本次长连接建立的时刻（随消息一起交来）算 `catchup`，否则 `live`；登记时写进这一行，之后不重算。`catchup` 的话 → `discarded`。
  - 一句话是斜杠命令还是普通的话（`inbound.kind`）按文本判：话题里以 `/` 开头的是斜杠命令。
- **路由骨架**（话题里的话这一行）：`live` 的话找话题绑定的会话；没接管 → `rejected`；接管中 → 先过 `inbound.rewrite`（改写）、`inbound.veto`（否决，被否决 → `rejected`），然后交给判断入口。
- **最小的判断入口**：本票立一个核心里的判断入口，“排不排队”的到来时判断和“`queued` 等的事落定 / 在原来的位置重新排队”之后的判断都经它。本票里它只有两种去向：能交给持有者（会话 `attached`、仍在接管、绑定还在）→ `sent`，否则 `queued`。票 34 的重新排队调它；票 35 把它换成完整的判断（各行的去向）。
- **交给持有者**：`listable(sessionId)` 按这个会话的队列顺序（飞书 `create_time`，相同时按消息 ID）列出全部 `sent` 的命令；命令 ID 是“入站键 + 尝试号”，跨会话唯一。有新的 `sent` 时核心经 `agent.adapter` 告诉适配插件“这个会话可列的命令变了”。
- **确认和回报**：`confirm` 对这一行是 `sent`、会话仍在接管、绑定还在、还没人确认、`isRightAsker` 为真的命令回 `execute`，在同一个事务里把状态改成 `submitting`、记下 `confirmed_by`，**落库之后才返回**；已被别的实例确认过的命令（`submitting`）再被别的实例问，回 `void`、不重新排队、`again` 为空。接管或绑定已不在时的 `void` 和转到的状态在票 36。`report` 回报 `accepted`、`ran`、`dialog` → `delivered`，结果记进 `inbound.result`；同一命令再次回报只认第一个、每次都确认收到。
- **核心的事件出口**：本票立起这个端口：核心每次提交之后，把要广播的事件（`inbound.state` 带新状态，以及本票动作产生的 `session.registered`、`session.liveness`、`session.state`、`takeover.changed`、`binding.changed`）交给它。本票里它只接测试的收集器；接到分发队列是票 40 的事。之后票 34–39 的状态变化都在这个出口上断言事件。
- **至多一次**：在上面任意两步之间丢掉核心对象、重新打开同一个库，状态与崩溃前最后一次提交一致；一条已确认的命令不会再回第二个 `execute`。

示例里的“适配插件”是一个假的适配插件夹具：挂 `agent.adapter`（用一个测试用的 agent 种类），经 `delivery` 的动作回写。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.1、§4.2（`sessions`、`bindings`、`takeover`、`inbound` 各行和“不在核心表里的”）、§4.3 表里这几个服务的行和“M4 要实现的动作”里 `bindings`、`takeover`、`inbound` 的 `claim`、`click`、`delivery` 面向适配插件的 `listable`、`confirm`、`report`；§4.4“入口”第 1–3 步、“路由（消息）”表的“话题里的话”一行、“状态与转换”里下面列的格子、“要点”的“至多一次”“在原来的位置重新排队”（判断入口要服务的那一步）“顺序”；§4.3 `delivery.confirm`（核心按“这一行是 `sent`、仍在接管、绑定还在”和自己的记录决定）；§6.2（核心下发、适配插件回写）；§7.2“先确认、后执行”第 1、2、3、5 条；§5.4 分派表的 `card.action`、`agent.adapter`，拦截表的 `inbound.rewrite` → `inbound.veto`；§17 第 1 条。
- 协议规则 4（列出全部还没确认的命令，按消息到达的顺序）、5（`execute` 的条件）、18（一个库、一个事务）。
- plan M4 第 2 条第 2、3、4 点、第 2 条最后一点（崩溃一致性）。
- 决策票 07（成员和持有者归适配插件，核心只记不透明的实例标识）、08（入口、路由骨架在核心）、09（适配接口：核心下发、适配插件回写）、10（`bindings.ensure` 经端口）。
- 可以参照、不搬不导入：`packages/mod/e2e/bridge.ts` 的 `ReferenceBridge`（列命令、确认、回报的参考做法）。

## 在哪里测

brief 的核心接缝：在核心的动作这一层测，真的 SQLite 放临时目录，假时钟，假的适配插件（经 `agent.adapter` 收“可列的命令变了”，经 `delivery` 回写），假的建话题端口。

本票管的“状态与转换”表格子，每格一个测试（全表各格归哪张票见票 34）：
- `received`：立即路由（话题里 `live` 的话路由成 `sent`；`catchup` 的话 → `discarded`）；
- `sent`：mod 确认开始 → `submitting`；
- `submitting`：回报 `accepted`、`ran`、`dialog` → `delivered`（各一个）。

另测：入口检查四项各写测试（白名单的消息和点击、消息去重、卡片点击 10 秒内去重和 10 秒后照常、定路径的两种）；`kind` 的判断；`listable` 的顺序（`create_time` 相同时按消息 ID）；已被别的实例确认的命令再被问回 `void`；回报只认第一个；`bindings` 两个方向唯一（同一话题绑第二个会话、同一会话绑第二个话题都被拒）、`rebind`、`unbind`；`ensure` 经假端口建话题后写绑定、端口失败时不写绑定。

**事件出口**：核心接缝的测试给事件出口接一个收集器，断言每次提交后交出的事件和顺序；回滚的事务不交出事件。

**崩溃一致性**：在 `claim` 之后、路由之后、`confirm` 提交之后回答之前、`report` 之后各丢一次核心对象，重新打开同一个库，检查状态和“至多一次”。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 已绑定、接管中、`attached` 的会话的话题里来一句话：`claim` 返回第一次见到，状态 `sent`；假的适配插件收到“这个会话可列的命令变了”，`listable` 列出它，命令 ID 是入站键加尝试号。
- [x] 同一会话里先后来的几句话，`listable` 按 `create_time` 排，相同时按消息 ID。
- [x] 假的适配插件以 `isRightAsker` 为真调 `confirm`：回 `execute`，状态 `submitting`，`confirmed_by` 是那个实例标识；回答之前这次提交已落库。
- [x] 另一个实例为同一条已确认的命令再问：回 `void`，不新开尝试，`again` 为空。
- [x] 判断入口：会话 `attached`、在接管、有绑定时给 `sent`，其余给 `queued`；话题里的话和票 34 的重新排队都经它（测试能替换或观察这个入口）。
- [x] 回报 `accepted`、`ran`、`dialog` 各自让状态变成 `delivered`，结果记进 `inbound.result`；第二次回报不改结果。
- [x] 同一消息 ID 再 `claim`：返回不是第一次见到和它现在的状态，不新增一行。
- [x] 发送人不在 `security.allowlist` 里：不登记、只记日志；卡片点击的操作人不在名单里：返回“无权操作”，不调 `card.action`。
- [x] 同一张卡片同一个按钮值 10 秒内点两次，`card.action` 只被调一次；假时钟走过 10 秒后再点，照常调。
- [x] `create_time` 早于本次长连接建立时刻的话登记为 `catchup` 并转 `discarded`；不早于的登记为 `live`。
- [x] 话题里以 `/` 开头的登记为斜杠命令，其余为普通的话。
- [x] 没接管的会话的话题里来一句话 → `rejected`；`inbound.veto` 有插件否决 → `rejected`，原因写明。
- [x] `bindings` 拒绝让一个话题绑两个会话、一个会话绑两个话题；`ensure` 经假端口建话题后写绑定，端口失败时没有绑定被写下。
- [x] 在上面四个步骤之间各丢一次核心对象再重新打开同一个库，状态和最后一次提交一致，没有一条命令得到第二个 `execute`。
- [x] 一句话从 `received` 到 `delivered`，事件出口上的收集器按顺序收到每次状态变化的 `inbound.state`；会话登记、接管、绑定、`liveness`、`state` 的写入各交出对应的事件；回滚的事务什么都不交出。
- [x] `npm run check` 通过。

## 不在这张票里

- “状态与转换”表其余各格和 `withdraw`：票 34。
- “排不排队”的其余各行（正忙、detached、等人操作、blocked、没绑定……）、等待上限、重启后恢复：票 35。
- 事实变化时的撤回和转回 `queued`：票 36。开会话路径、`spawn`：票 37。
- 单聊主界面的话（`awaiting_pick`、文字命令 → `handled`）、`menu`、`terminalCommand`、按钮动作：票 38。
- 拦截钩子出错、超时或被中止时转 `rejected`；`card.action` 没有处理函数或处理函数出错时的行为；事件出口接到分发队列；会话作用域什么时候开关：票 40。
- 配对例外（入口第 0 步）、菜单点击按事件 ID 去重：M5。

## Comments

- 2026-12-09，票 28：`core` 的 `transaction` 已在（`src/core/core.ts` 的 `Core`，令牌是 `src/host/contract.ts` 的 `transaction`），核心动作加在 `Core` 上、`core` 插件（`src/host/core-plugin.ts`）把新的服务令牌绑上去。票 28 时没有核心写动作，所以“插件经 `ctx.use` 让插件存储和核心表一起提交、一起回滚”只在核心接缝上用测试自己的表验过；请在宿主接缝的夹具 `test/fixtures/plugins/transacting` 里补一次真的核心表写入（`test/loader.test.ts` 读它的结果）。`core` 读 `security`、`takeover` 时取当前生效的配置，`Core` 现在还没拿配置。
- 2026-12-09，票 33（实现）：
  - 代码（`packages/bridge/src/core/`）：`model.ts`（核心收发的数据和事件的类型）、`columns.ts`（读回一行时逐列校验，不断言类型）、`commits.ts`（`Commits`：事务加事件出口，最外层提交之后才交出事件，回滚和保存点回滚丢掉各自那部分）、`decide.ts`（判断入口 `decide`）、`sessions.ts`、`takeover.ts`、`bindings.ts`、`inbound.ts`（入口 `InboundEntry`）、`inbound-rows.ts`（`inbound` 行的读写、事实、命令 ID）、`delivery.ts`、`parts.ts`（各服务共用的部件和端口、`Refused`）、`migrations.ts`（`createCoreTables`，版本 2）、`core.ts`（`Core` 组装各服务；构造参数改成 `CorePorts`）。设计写进规格 §2（“事件出口”）、§4.2（四张表的实现、`reason` 和 `send_text` 两列）、§4.3 末尾“票 33 的实现”、§4.4“入口”之后一段、§5.4 的 `agent.adapter` 和 `inbound.rewrite`/`inbound.veto` 两行。
  - **改到的宿主文件**（给并行的票 29 合并看）：`src/host/bridge.ts` 只改了 `Bridge.goOn`：先建内核再建 `Core`，`Core` 收 `{ clock, config, log, hooks: kernel.root }`，`config` 是 `() => this.config.current ?? config`。票 29 有了“重载没生效时生效的仍是上一份”之后，请把这个函数指到真正生效的那一份（规格 §4.3“票 33 的实现”的“配置”一条标了 [设计]）。`src/host/contract.ts`：加了四个宿主钩子（`agent.adapter`、`card.action`、`inbound.rewrite`、`inbound.veto`，放进 `defineHost`）、五个服务令牌、转出核心的类型；票 30 往同一个 `defineHost` 里加观察钩子和作用域种类。`src/host/core-plugin.ts`：`core` 插件多绑五个服务。
  - 自己定的：
    - 每个服务一个对象（几个服务都有 `get`、`list`）；`claim`、`click`、`ensure` 异步，其余同步（适配插件要在 `transaction(fn)` 里调）。
    - `inbound` 多两列：`reason`（JSON，`not-taken-over` 或 `vetoed` 加理由；规格 §4.2 原来没有放原因的地方，“原因写明”和票 38 的“接管并发送”都要它）、`send_text`（改写后的那句；`text` 留原文，“重新发送”时不会改写两遍）。迁移里 CHECK 列全了后面票才用到的取值，SQL 写成字面量。
    - 命令 ID 一律 `<键>~<尝试号>`（第一次也带 `~1`），从最后一个 `~` 拆；mod 拼路径时 `encodeURIComponent`，分隔符不受限。
    - `confirm` 默认 `void` 且什么都不改：只有本票那一格回 `execute`。`report` 的参数类型本票只收 `accepted`、`ran`、`dialog`（`DeliveredResult`），没有为别的结果写临时的运行时分支。
    - `queue` 列 `queued`、`sent`、`submitting`（`submitting` 也在“前面还有”里）。
    - “可列的命令变了”由 `claim` 在转 `sent` 的提交之后发、并等它；出错只记日志。
    - `bindings.ensure` 同一会话并发调共用一次建话题；建话题期间这个会话已被绑上、或端口给的话题已被别人绑着，都拒绝，什么都不写。
    - 卡片点击的 10 秒去重在内存里，重启清零。
    - 单聊主界面的话和没绑定的话题里的话，本票登记后停在 `received`（票 38 路由）；拦截钩子出错时 `claim` 以那个错误拒绝、行停在 `received`（票 40）。
    - 读回 `result` 用协议的 `commandResult`（`@feishu-cc/mod/protocol`），再收窄到本票的三种。
  - 票 28 留的两件都做了：夹具 `transacting` 在两个事务里各经 `takeover` 写一次核心表（一个提交、一个随抛错回滚），`test/loader.test.ts` 读表断言；它还按配置里的白名单 `claim` 两次，一个登记、一个被拒，证明 `core` 读的是生效的配置。
  - 测试：`test/core-world.ts`（核心接缝的夹具）、`test/core-tables.test.ts`（17）、`test/core-entry.test.ts`（16）、`test/core-delivery.test.ts`（16）；`test/core.test.ts` 改了构造和版本 2 的迁移、加了 CHECK 和唯一约束；`test/loader.test.ts` 改了 `core` 提供的服务列表和 `transacting` 那一条。
  - 验证：`FEISHU_CC_GATE_PROCESSES=4 npm run check` 全过。门槛外 `nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2` 跑新测试全过。手动变异 16 处（见提交说明），最后每处都有测试失败，之后恢复原样。起初没被杀的两处：`report` 里的“还没有结果”（多余：第一次回报后就不是 `submitting` 了，删掉）、`confirm` 不看 `sent`（`queued` 的行会被执行，补了测试）；“`ensure` 不共用”第一次让并发测试挂住而不是失败，改了测试让它以断言失败。`confirm` 里“没人确认过”的条件也是多余的（`sent` 就是没人确认过），删了。
  - 没测的：断电丢最后一次提交（规格 §4.2 已写明代价）；适配插件在自己的事务里调 `confirm` 时“插件提交之后才回答 mod”是 M6 的事，本票只测到回滚时什么都不留；事件出口抛错时怎样（票 40）；拦截期间停止接管或解除绑定（测的是期间变成 detached，三者走同一次重读）。
  - 基线：`packages/bridge/quality/unmeasured-baseline.json` 手写加 23 条：五个服务令牌的方法表里每个 `true`（21 条，等价，理由同票 28 那一条）和两个按键钩子的 `keyed: true`（2 条，不等价，测试会杀，只是顶层常量 mutator 看不到）。没有用 `npm run baselines` 改写任何基线。内核和 mod 一个文件没动，变异基线条目原文改到 0 条。
  - 留给后面的票：
    - 票 34：`confirm` 的其余格子（问的不是该问的人、同一实例重问、旧尝试和 `again`）按 `Delivery.confirm` 现在的默认 `void` 改；`DeliveredResult` 和 `inbound-rows.ts` 的 `readResult` 放宽到协议规则 6 的全部结果；重新排队调 `parts.decide`。
    - 票 35：用完整的判断换掉 `decide`；重启时把停在 `received` 的行重新路由。
    - 票 36：停止接管、解除绑定、blocked 时的撤回；`confirm` 在接管或绑定已不在时转 `rejected`。注意：同步动作（比如 `confirm` 里重新排队成 `sent`）要发“可列的命令变了”时，不能像 `claim` 那样直接等，要在 `Commits` 里加一个提交之后才执行的副作用队列（和事件一起，随回滚丢掉）。
    - 票 38：单聊主界面和没绑定的话题。
    - 票 40：事件出口接分发队列（`Core` 的 `events` 端口，桥接程序现在丢掉）；拦截钩子出错、超时转 `rejected`；`card.action` 没有处理函数时现在返回 `{ outcome: 'handled', result: undefined }`，票 40 定“没有处理”。
  - 协议和规格之间没发现不一致。
- 2026-12-09，票 33 复看后补：规格里“`sessions` 的 CHECK、`inbound` 的 `kind`/`path` 的 CHECK”标了 [已测试] 而测试只插过 `inbound.state`：`test/core.test.ts` 现在对每个枚举列逐个插全部取值、再插一个别的值被拒，`takeover.enabled` 和 `attachments` 的默认值也断言了；命令 ID 那句改标 [文档]，“插件提交之后才回答 mod”改标 [设计]。`takeover.set` 原来读两次时钟（写进库的和交出去的 `since` 在真时钟上可能差一毫秒），改成读一次。离线消息在有绑定的话题里转 `discarded` 时记下那个会话（原来没记，而转 `rejected` 的记了；提示发在会话的话题里，`inbound.state` 有会话就在会话上发）。`test/core-delivery.test.ts` 里另开的读连接改用 `atEnd` 收尾。
- 2026-12-09，与票 29 合并：`feishu-cc: tickets 29 and 33 merged: the core reads the configuration in effect, which a reload not in effect leaves as it was`。核心读的配置从 `ConfigFile.current` 改成配置驱动记下的生效那份（`src/host/driver.ts` 的 `Driver.inEffect`），规格 §4.3“配置”一条由 [设计] 改为 [已测试]；`transacting` 和 `test/core.test.ts` 照旧通过。
