# 54: 适配插件在 setup() 里的会话报到不会被抹掉

Status: resolved
Blocked by: 53

## 做成什么

M4 评审（2026-12-12，Fable）的发现 2，阅读确认、设计层面：“会话已报到”的标记 `sessions.reported` 清零两次，一次在宿主说适配插件“又在运行”时（`Adapters.changed` → `Core.adapterChanged` → `changes.ts` 的 `adapterChanged`，在它的 `use()` 提交之后），一次在启动第 7 步的 `Core.recover`，都晚于插件的 `setup()`。按协议规则 17 在启动时检查成员、在 `setup()` 里 `setLiveness` 的适配插件（M6），报的全被抹掉，之后没人重报，发给这些会话的话等满 30 秒转 `failed`，而不是去续接或交给持有者。代码符合规格 §3.4 第 7 步和 §4.3，坑在规格里；`packages/bridge/test/wiring.test.ts` 的适配插件测试在重载之后手动再报一次绕过它。

改设计：想清楚报到什么时候算过时（桥接程序启动、适配插件被关掉或删掉、升级成新一代且新一代在提交前就报、适配的 agent 种类变了、不碰它的重载），写进本票和规格；适配插件在 `setup()` 里和之后报的一律留着，只丢来源已经不在的。

## 依据

- 评审报告：`/private/tmp/claude-501/s/796444270905/scratchpad/review/m4-review.md` 的发现 2。
- 协议 `packages/mod/src/protocol.ts` 规则 17（启动时检查每个成员）、18（重启后持有者要重新注册）。协议不改。
- 规格 §3.4 启动顺序第 4、7 步，§4.3“票 36 的实现”的“没报上”“报上”“30 秒”“宿主内部的调用”，§4.4“适配插件不在或还没报上会话时”“桥接程序启动时”，§5.4“核心接上扩展点的实现”的“宿主告诉核心适配插件在不在”；plan M6 第 0 条。
- 代码：`packages/bridge/src/core/core.ts` 的 `Core` 构造函数、`Core.recover`；`src/core/changes.ts` 的 `adapterChanged`、`countSent`；`src/core/inbound-rows.ts` 的 `sessionFacts`；`src/core/parts.ts` 的 `Parts`；`src/core/notices.ts` 的 `replayNotices`；`src/host/adapters.ts` 的 `Adapters.changed`。

## 在哪里测

核心接缝（`test/core-world.ts`）测各时机的清零、30 秒的计时和重播；宿主接缝（`test/wiring.test.ts`，夹具适配插件在 `setup()` 里报到）测启动、升级、关掉、不碰它的重载和故障边界的重试。门槛外的运行一律 `nice -n 15`、`--test-concurrency=2`。不跑完整检查、完整 mutator、catalog 或基线改写；新代码按评审修复的共同要求跑部分 mutator。

## 验收

- [x] 规格写明报到在哪些时机过时、为什么，标签如实；本票 Comments 写下各情形的推理。
- [x] 启动时在 `setup()` 里报的留着，有测试，旧代码上失败。
- [x] 升级之后照样留着，有测试，旧代码上失败。
- [x] 适配插件被关掉，它的报到被丢掉，有测试。
- [x] 不碰适配插件的重载留着报到，有测试。
- [x] `wiring.test.ts` 里重载之后手动再报的绕法去掉。
- [x] 新代码的变异都被杀死，或写进 `new-survivors.md` 并说明；改到的变异基线条目原文列在 Comments。
- [x] `npm run check` 通过。

## 不在这张票里

- 完整检查：票 43。
- 评审的其余发现：别的票。

## Comments

- 2026-12-12，主会话开这张票：M4 评审的发现 2，挡票 43。
- 2026-12-12，实现（票 54）。脚本和日志在 scratchpad 的 `t54/` 下，不入库。

  **报到什么时候过时**（结论写在规格 §4.3“票 36 的实现”的“没报上”，逐个情形列了测试）：报到属于报它的适配插件，那个插件停了才过时；报的时机不限，`setup()` 里报的从宿主说它在运行那一刻起算数。原先的两处清零都挂在“有东西开始”上（启动的 `recover`、宿主说“又在运行”），而 `committed` 在 `use()`/`enable()` 之后才来，所以按构造就晚于 `setup()`；改成只挂在“来源没了”上：
  - 桥接程序启动：上次运行的来源都没了。清零挪到 `Core` 构造函数（规格 §3.4 启动顺序第 4 步，宿主在 `Bridge.goOn` 里建核心，早于装 `core` 和各插件）。会话随注册而来的 `state`、`waiting_for`、`prompt_id` 一起挪：同一个理由（协议规则 18），留在 `recover` 里只会让人以为它们和插件有先后关系。
  - 关掉、删掉、故障边界暂停或停用、因依赖变 `inactive`：宿主说“停了”，清这个 agent 的会话（原样）。
  - 停过又起来（配置打开、60 秒重试成功）：“停了”时已清，到“在运行”之间的报到只能是新起来的它在 `setup()` 里报的，留着。
  - 同一插件升级：宿主本来就什么都不说（票 40），上一代的和新一代 `setup()` 里的都留着；插件没停，成员表在它的插件存储里跨代延续。升级被内核拒绝时新一代 `setup()` 报的也留着，算作旧一代的，没有构造。
  - 种类变了：旧种类“停了”、新种类“在运行”，前两条的组合。
  - 不碰它的重载：什么都不说，留着。
  - 被另一个插件替换（同一个键换了插件，没有中间的“停了”）：这是唯一做不到“`setup()` 里报的都留着”的情形。新插件 `setup()` 里报的和旧插件报的在同一列里分不开，核心的服务不知道调用方（内核调服务方法只传参数，`Runtime.invokeService`）。选了一起清掉（`Adapters.changed` 先说旧的“停了”再说新的“在运行”）：留着会让新插件不认识的会话按旧插件的值交出去，持有者没了也没人发现、话一直停在 `sent`；清掉的代价是新插件要再报一次、这期间的话等 30 秒，失败有“重新发送”。要两全得让服务知道调用方，内核不提供，不值得为少见的换法改内核。规格标 [设计]，`docs/plan.md` M6 第 0 条写了。

  **评审建议的两条里选了哪条**：清零挪到建核心时，不另给适配插件一个“现在可以报了”的时机。协议规则 17 要适配插件在启动时查每个成员，`setup()` 就是那个时机；再加一个订阅点，等于让每个适配插件多一步、漏了就是这个缺陷。挪的位置选构造函数而不是 `Bridge.install` 里单独一步：建核心就是一次运行的开始，测试世界（`core-world.ts` 的 `reopen`）也自然带上。构造函数在 `Bridge.goOn` 里调，库拒绝这几次写时原先没人接（`loader.test.ts` 删掉 `sessions` 表的那个测试挂了 15 秒），所以 `goOn` 加了 `try`，交给 `faulted`，和 `recover` 抛错一样。

  **顺带要改的三处**（Opus 顾问复看时提出，我核实后做了）：
  1. `countSent` 不看报没报：启动时和“在运行”时会给 `setup()` 里已报上的会话的 `sent` 计 30 秒，同样的值再报一遍什么都不做，到点 `failed`。改成跳过算作已报上的会话（`inbound-rows.ts` 的 `countsReported`）。
  2. 在 `setup()` 里报了、随后自己启动失败的适配插件从没被说成在运行，原先“适配插件不在”的集合（`Parts.down`）是空的，它的会话就算报上，话交出去却没人列给持有者、也不计时。改成“在运行”的集合（`Parts.running`），建核心时为空，宿主说“在运行”才加入；判断里报上 = 列为 1 且它的 agent 在运行。没有适配插件在运行的 agent 的会话因此也算没报上（`core-entry`、`core-waits` 里给 `nobody`、`broken` 两个 agent 的测试补了“在运行”）。
  3. 报到的处置推迟到适配插件在运行：`setLiveness` 原先当场按值处置。`setup()` 里报 `detached` 会当场发起续接，那时适配插件还没提交，续接失败、那句话转 `failed`（宿主接缝实测）；停着时报的 `attached` 会停掉 30 秒的计时，适配插件没回来话就一直停在 `sent`。现在没被说成在运行时只记下值和“已报上”，宿主说它在运行时按记着的值做一次第一次报上的处置（`changes.ts` 的 `adapterChanged` 调 `livenessReported`）。

  **重播**：启动时 `setup()` 里的报到（推迟到“在运行”，在 `recover` 之前）会挪动消息，比如报 `blocked` 把话撤回成 `rejected`。原先 `recover` 重播此刻全部缺提示的行，这句话会先随挪动广播一次、再被重播一次，正是票 38 排顺序要避免的。改成构造函数里记下缺提示的行（键、状态、尝试号），`recover` 只重播到那时仍停在那里、仍缺提示的（`notices.ts` 的 `unnoticed`、`replayNotices` 的 `only`）。服务动作 `inbound.replayNotices()` 不带清单，照旧。

  **测试**（`nice -n 15`、`--test-concurrency=2`）：
  - 新文件 `packages/bridge/test/core-reports.test.ts` 8 个；`wiring.test.ts` 加 4 个、改 1 个（去掉重载之后手动再报的绕法：夹具适配插件现在在 `setup()` 里报 `wired.found` 列的会话，并读 `claude` 段好让改 `claude.config_dirs` 升级它）。
  - 在 HEAD 的 `src` 上（测试是本票的，脚本 `t54/oldsrc.sh` 换上 HEAD 的 `src`、跑完还原）这 12 个里 11 个失败，2 个文件共 21 个测试，12 失败（另一个失败是改过的那条 “the core hears …”）。
  - 在旧代码上也过的：“the start: a sent message of a session reported in a setup() whose adapter then failed counts 30 s for a report”，它守的是新的 `countSent` 只跳过“在运行”的 agent（去掉 `countsReported` 里的 `running.has` 时它失败，部分 mutator 里杀死的就是这类）。“关掉之后清零”“不碰它的重载留着”两处断言在旧代码上本来就成立（旧代码在这两处没错），它们在 “the core hears …” 里，那条测试在旧代码上因为重新打开那一步失败。升级那条在旧代码上失败只因为启动那一处：旧代码升级本身不清零（`Adapters.changed` 同一插件不调），新一代 `setup()` 里报的 `s2` 在旧代码上也留着。
  - 推迟处置的两条（“a report made while the adapter is stopped is only recorded …”、“an adapter that reports a session detached in setup() at the start …”）在只把 `setLiveness` 改回当场处置时都失败（`t54/try.sh`）。
  - 改了的已有测试：`core-changes` 的 “(a replaced adapter)” 那条改成先“停了”再“在运行”（宿主现在这样说替换）；同文件另一 agent 的会话补“在运行”；`core-cells` 两条崩溃后不 `recover` 就问 `start` 的，重开后先报一次 `attached`（建核心时已清零，原先靠没跑 `recover` 留着上次的报到）；`core-route-once` 两条在同一个核心上调 `recover` 的，原先 `recover` 清零让话转 `queued`，现在不清，期望改成 `sent`（测的“只拦截一次”不变）；`core-wiring` 那个裸核心补“在运行”；`core-entry`、`core-waits` 见上面第 2 条。`core-world.ts` 照宿主的做法装好假适配插件后说“在运行”，`runs: false` 时不说。

  **没测的**：故障边界 60 秒后的重试、删掉插件目录、一直停用、因依赖变 `inactive` 在宿主接缝上没有单独测（和测了的走同一个 `committed` 与 `Adapters.changed`）；升级被内核拒绝时新一代 `setup()` 的报到没有构造；`recover` 自己抛错交给 `faulted` 那一处现在没有测试（删表的测试在建核心时就被拒），规格标 [设计]。

  **部分 mutator**（门槛自己的 `runCheck(['mutator'])`，`t54/ws-mutator.ts`，拦截 `quality/` 下的写入，`nice -n 15`、`FEISHU_CC_GATE_PROCESSES=4`，约 77 分钟）：变异 `src/core/changes.ts`、`core.ts`、`inbound-rows.ts`、`notices.ts`、`parts.ts`、`sessions.ts`、`routing.ts`（票 53 的两条测试期望改了，一并跑）、`src/host/adapters.ts`、`src/host/bridge.ts`。
  - 各文件（杀死，存活）：`changes.ts` 2，0；`core.ts` 1，5；`inbound-rows.ts` 68，8；`notices.ts` 10，0；`routing.ts` 46，6；`sessions.ts` 16，1；`adapters.ts` 11，0；`bridge.ts` 44，9；`parts.ts` 没有变异点。共 227 个，存活 29；复看：29 个在完整副本里 0 个被杀。
  - 29 个存活都是基线已有的条目（原文没变）。门槛报“新的幸存者”只有票 53 已列出的那两条 `routing.ts` 原文变化（`beforeInterception`、`routeLoose`），各配一条 `gone`；本票的代码没有幸存者，`new-survivors.md` 没有要写的。其余 `gone` 是没在这次变异范围里的文件，部分运行的正常结果。
  - `countSent`、`adapterChanged`、`reportedSessions` 没有变异点（`if`、SQL 文本和三元式 mutator 不变）；它们的分支由 `countsReported`（`inbound-rows.ts`，全杀）、`setLiveness` 里的 `&& this.parts.running.has(...)`（两个方向都杀）和上面的测试守着。

  **原文变了的变异基线条目**：没有。改到的文件里 22 条基线条目（`core.ts` 5、`inbound-rows.ts` 8、`bridge.ts` 9）的原文逐条在文件里找得到；`sessions.ts` 那 1 条所在的行没动。

  **基线条目不变旧**：`changes.ts`、`core.ts`、`inbound-rows.ts`、`notices.ts`、`parts.ts`、`sessions.ts`、`routing.ts`（两条按票 53 的新原文）、`adapters.ts`、`bridge.ts`、`driver.ts` 的 38 条基线条目逐条原地打上，跑引用 `core-world.ts` 的 15 个测试文件加 `wiring.test.ts`（每次 316 个测试），38 条全部存活，每条之后 `src` 和开跑时的快照逐字相同（`t54/bin/mutants.sh`，比快照而不是 `git diff`，因为本票的改动还没提交）。第一遍因为 `t54/backup` 被 `try.sh` 占成了文件，脚本在打上第一条之后没能还原就停了，我按快照手动还原 `core.ts`、核对 `src` 与快照一致后修了脚本重跑，上面是重跑的结果。

- 2026-12-12，票 54 跟进（第一个提交 ce02e15 之后，Opus 顾问复看提的）：
  - **抢键时不把没停过的适配插件说成被替换**：内核按依赖排序、没有先后关系的按名字（`packages/kernel/docs/kernel-spec.md` 的 “Plugin rank”），`explain().taps` 也按这个排。新来的插件和在跑的适配插件挂同一个键、名字又排在前面时，`Adapters.changed` 原先按“排第一的”认适配插件，会对没停过的旧插件说“停了、再在运行”，清掉它的报到；加载后自查随后停用新来的，又一次“停了、再在运行”。票 54 之前“在运行”本身就清，所以不是回退，但正是本票要堵的那类丢报到。改成原先在适配的那个只要还挂着这个键就仍算（`adapters.ts` 的 `adaptersOf` 收上一次的表）。测试加在 `wiring.test.ts` 的 “an adapter replaced by another on its agent kind …” 末尾，在 ce02e15 的 `src` 上失败、修后通过。
  - **ce02e15 的 Comments 里“去掉 `countsReported` 里的 `running.has` 时它失败”当时是推断**，现在实测了：`try.sh` 把那一句改成不看 `running`，`core-reports.test.ts` 里 “… whose adapter then failed counts 30 s …” 和 “a session of an agent whose adapter the host never said runs …” 两条失败。
  - **基线条目不变旧，补跑**：ce02e15 只跑了 10 个文件的 38 条。`src/core` 其余文件和 `src/host/core-plugin.ts`、`endpoints.ts` 的 17 条（`delivery.ts` 3、`questions.ts` 3、`spawn.ts` 3、`bindings.ts`、`cards.ts`、`inbound.ts`、`store.ts`、`summary.ts`、`sync.ts`、`waits.ts` 各 1；后两个宿主文件没有条目）同样逐条打上、跑那 16 个测试文件，全部存活，`src` 每次和快照一致。
  - **启动失败的 `setup()` 留下的报到**：列仍是 1，之后重试成功时一起算数，重试时没再报的会话按失败那次的值处置。规格补了这一句，标 [设计]，没有构造。
  - **部分 mutator**：只变异 `src/host/adapters.ts`（门槛自己的 `runCheck(['mutator'])`，约 17 分钟）：12 个全杀，没有幸存者；`adapters.ts` 没有基线条目，本次改动没有动任何基线条目的原文。
