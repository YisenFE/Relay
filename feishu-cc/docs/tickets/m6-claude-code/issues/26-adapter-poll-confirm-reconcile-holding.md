# 26: 适配插件：长轮询和放手、先确认后执行、对账、持有者答不答

Status: resolved
Blocked by: 17, 25, 40

## 做成什么

送达命令走通的那一层（决策票 03、04、08）。`abort` 那几条是票 28；这里的 `start`、`done`、`unfinished` 只处理入站的命令，但要留出按 `abort:` 前缀分流的位置。做完之后：

- 长轮询（`POST /sessions/{id}/poll`）：挂着的轮询按会话放在内存里；三种时候重查规则 4（核心经 `agent.adapter` 发 `listableChanged`，处理函数回 `true`；`root` 上挂的 `takeover.changed` 到了；改了成员的事务提交了）；放手信号到时照参考桥接程序的 `pollAnswer` 当场算一次再答，不答空的 `commands`；选中未注册的、不认识的、被取代的当场答（规格 §7.2“长轮询和放手”）。轮询也在事务里判身份。
- `start`：经 `delivery.confirm` 决定，“该问的人”是持有者的最新实例、会话不在交接中；`done`：`delivery.report`，一律回 200；注册里的 `unfinished` 经 `delivery.reconcile` 对账；实例没了调 `delivery.lost`（规格 §7.2“先确认、后执行”第 1–9 条，§4.3“`confirm` 回 `void` 的各格”）。
- `again` 指过的尝试被撤回：`start` 回 `void` 时在 `again` 里给过的尝试，这个实例的轮询还没列过它就被撤回（30 秒上限，或中断）时，记日志 `claude-code.again-withdrawn`（命令 ID、实例），每条一次，不做别的（规格 §20 第 30 条：M7 日常试用时看它多常见）。记在内存里，列给了这个实例、或这个实例被取代、离开时就丢掉。
- 持有者答不答：注册被接受时报 `answering`，选中的成员变了、它还没注册时报 `handover`，持有者 10 秒没有轮询（答完上一个、手上也没挂着）时由每 2 秒的检查（票 40）报 `silent`；`setup()` 里对存着的持有者报 `handover`（规格 §4.4“M6 加的行”的“持有者答不答”“终端没有响应”，§7.2“持有者没有响应”）。
- 处理函数在回答之前除了挂长轮询不做任何异步的事（规格 §7.2“顺序”）。

## 依据

- 规格 §7.2“长轮询和放手”“先确认、后执行”“顺序”“持有者没有响应”；§4.3“`confirm` 回 `void` 的各格”、“票 34 的实现”；§4.4“M6 加的行”前三条；§5.2“规则 14 的顺序”；§20 第 30 条（`claude-code.again-withdrawn`）。
- 协议规则 1、4、5、6、7、8、14、15、18。
- `docs/plan.md` M6 第 1 条第 6、8、9 点；第 6 条“同一实例的注册加 `start` 照原型乙 R3 的流水线发 200 对”。
- 决策票 03、04（第 2、4 项）、08（第 2、3 项）。

## 在哪里测

适配插件的逻辑（brief 第 1 处），假端口、假时钟、真核心：

- 长轮询：三种重查各一条；放手时答的是“25 秒到点会答的那个”（持有者带接管和可列的命令，待命带持有者的进程号），不是空的；选中未注册的、不认识的、被取代的进来当场答。
- `start`：持有者的最新实例 → `execute`；旧实例、交接中、待命的 → `void` 并在 `again` 给新尝试；同一次尝试重问的回答。`done` 重复、迟到都回 200、只取第一个。
- `again-withdrawn`：`again` 指过、还没列给这个实例就被撤回 → 记一次日志；列给了之后再撤回、或撤回的不是 `again` 指过的 → 不记。
- 对账：注册带 `unfinished` 时，没列的按新尝试重排、列了带结果的照回报处理；实例没了 → `unknown`。
- 持有者答不答：注册被接受报 `answering`；选中的变了报 `handover`；10 秒没有轮询报 `silent`，下一个轮询或注册回 `answering`；`setup()` 对存着的持有者报 `handover`。
- 顺序（规则 14）：同一实例的注册加 `start` 照原型乙 R3 的流水线发 200 对，0 次乱序（规格 §19“M6 的接缝”最后一点）。

## 验收

- [x] 长轮询的三种重查、放手时的回答、当场答的几种，各有测试。
- [x] `start`、`done`、对账、`lost` 各有测试；入站命令的处理留出 `abort:` 前缀分流的位置。
- [x] 日志 `claude-code.again-withdrawn` 记与不记各有测试。
- [x] `answering`、`handover`、`silent` 什么时候报，各有测试；10 秒从答完上一个轮询算。
- [x] 200 对流水线 0 次乱序。
- [x] 规格 §7.2 本票做的几段写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `abort` 的列出、确认、作废：票 28。
- 事件、快照、`used`、卡住的命令：票 27。
- 契约测试的真的一边：票 34、41。

## 碰同一批文件

票 25 建的注册处理函数、`plugin.ts` 挂载、`agent.adapter` 的分派处（加 `listableChanged`）、测试世界；票 40 的检查（加 `silent`）；`members.ts`（票 33 在后）。票 29、30、31 可能和本票并行，各在自己的文件里。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试、契约测试的参考一边照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-19，实现（分支 `worktree-agent-a671084c3a4e7bfea`）：

- 做了什么：`packages/bridge/src/plugins/claude-code/` 加 `poll.ts`（处理函数 `poll`，这一代的 `Polls`：挂着的轮询、重查、到点和放手时的回答、持有者答不答）、`start.ts`、`done.ts`、`listable.ts`（`op` `listableChanged`）、`commands.ts`（命令、结果、`unfinished` 在协议和核心之间的翻译，`abort:` 前缀的 `isAbort`）、`again.ts`（`claude-code.again-withdrawn`）。共享文件只动了几行：`generation.ts`（`polls`、`again`、`peek`、`gone`，`change` 在事务结尾调 `Polls.settle`、提交后答轮询，`ended` 多调 `gone`）、`plugin.ts`（挂三个端点、`takeover.changed`、`inbound.state`）、`adapter.ts`（`OPS` 加 `listableChanged`）、`register.ts`（对账、被取代时只取 `finished`、记联系时刻）、`leave.ts`（`gone`）、测试世界 `claude-code-world.ts`（交出 `socket`）。测试 `packages/bridge/test/claude-code-poll.test.ts` 11 个、`claude-code-commands.test.ts` 9 个；测试名写进规格 §7.2“长轮询和放手”“`setup()` 里报什么”“持有者没有响应”“先确认、后执行”（第 11 条之前的实现段）“顺序”、§20 第 30 条、§19“M6 的接缝”、§4.4“持有者答不答”的指向。
- 本票替票里没定的事定了（都写进规格，标 [设计]）：
  1. 重查不分三种时候，而是每个改成员的事务（`Generation.change`）结尾都把挂着的全部按规则 4 看一遍、提交后答；`listableChanged` 和 `takeover.changed` 各开一个空事务触发。是三种时候的超集，一处收口。
  2. 持有者答不答也在同一处判、对存储里有选中成员的会话报（有选中成员就一定是 `attached`，不另查核心）；“10 秒”是 `SILENT_MS`，写成 `poll.ts` 里的字面量 10000（顶层常量不能带运算，门槛的 `measured` 不认），测试钉住它等于 `BACKOFF_CAP_MS` 的两倍；联系时刻是桥接程序答完轮询或注册的那一刻，只记在内存。
  3. 放手时用内存里的成员当场算答案（`Generation.peek`），不开事务、不存成员、不报 `holding`：已退下的一代若开事务，会盖掉新一代 `setup()` 报的 `handover` 和存下的成员。到点或放手时算答案抛错，那个轮询回 500。
  4. “该问的人”按路径里的会话判（`Members.holderOf(会话) === 实例`），不另查命令排在哪个会话：mod 只对列给它的会话问，核心按命令 ID 判。
  5. `again-withdrawn` 的“撤回”按状态认：这次尝试离开 `queued`、`sent` 去了 `discarded`、`failed`、`rejected` 就算（人撤回、点“不发了”、上限、中断、停止接管等整批撤回），经 `root` 上挂的 `inbound.state` 看到；实例没了（被取代、离开、进程结束）就忘掉它的全部。被下一次尝试取代的那条留到实例没了为止，不会再被记。
  6. `abort:` 的分流：`done`、`unfinished` 现在就分流（不论结果都不交给核心，可观察：核心不记 `delivery.report-ignored`）；`start` 现在不分流：核心对读不出的 ID 本来就回不带 `again` 的 `void`，加了那一支和不加看不出差别（变异体等价），票 28 在 `start.ts` 开头加。
- 碰到的已有测试：票 40 的 “setup() reports attached at once …” 里 `s-1` 的话重启后从 `sent` 改成 `queued` 等 `handover`（`setup()` 现在对存着的持有者报 `handover`，规格本来就这么定，票 40 的评论也说了归本票）；票 25 的挂载清单多了五个挂载；`agent.adapter` 的“没有函数的 `op`”那条去掉了 `listableChanged`。
- 证明：`npm run check` 通过。先写的测试，挂载之前对端点回 404 失败（8 个；两条 `holding` 的因 `Generation.change` 先接上而先过）。门槛外手动做了约 35 个变异（`poll.ts` 的到期初值、联系时刻、`>=`、交接、选中检查；`again.ts` 的各个条件；`start`、`done`、`commands.ts`、注册的对账和 `gone`、`listableChanged`、`takeover.changed` 的重查、提交后不答），活下来的补了测试后都杀掉；剩两个判为等价：`Polls.gone` 删联系时刻（实例没了就不会再是持有者，只省内存）、早先 `start` 的 `abort:` 分流（已删）。还有规则 14 的流水线测试：在门槛外把注册的处理函数改成先等 0–3 毫秒，测试失败。mutator 没跑（主会话在集成分支上跑）。
- 没测的：桥接程序正在停、放手信号已经中止时才到的轮询，只在单元测试里用假的 `Generation` 测了（经入口要卡在“放手”和“根关闭”之间发请求，时机测不稳）；已退下的一代在被 `dispose` 之前那几毫秒里每 2 秒的检查若恰好触发，会报 `holding`（票 40 的 `liveness` 同样），没构造；没跑真的 Claude Code（本票不需要）。
