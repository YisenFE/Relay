# 35: “排不排队”的判断和等待上限，桥接程序重启后接着计时、重新路由

Status: resolved
Blocked by: 34

## 做成什么

一句话登记、过了改写和否决之后，核心按规格 §4.4“排不排队”表判断它：交给持有者（`sent`）、等一件有上限的事（`queued`），还是不执行（那一行写的状态）。等的事有上限，过了按那一行处置；桥接程序重启后接着计时。做完之后能看到：

- **判断函数**：核心里一个按行可测的判断函数，替换票 33 立的最小判断入口（到来时、`queued` 等的事落定时、在原来的位置重新排队之后都经它），覆盖 M4 的这些行：
  - 同一会话前一条还没结果、会话正忙（回合进行中）→ `sent`：持有者每次长轮询都列出全部 `sent` 的命令，mod 只在会话空闲时一次确认一条，所以这两行都直接列出（规格 §4.4“排不排队”表下的注：表里写的“排队”在全部列出的做法下是 `sent`）；
  - 会话没有进程开着（`detached`）→ `queued`，经 `spawn.resume` 发起后台续接，上限 2 分钟，过了 → `failed`；
  - 会话在等人操作（等回答选择题、授权、计划审批，或终端开着选择框）→ `rejected`，原因写明在等什么（取 `sessions.waiting_for`）；
  - 开着这个对话的终端都没在用 feishu-cc（`blocked`）→ `rejected`，原因写明到电脑上重新打开 mod 或关掉那个终端再重新发送；
  - 会话没接管 → `rejected`（附“接管并发送”）；没有绑定 → `rejected`；
  - 电脑离线时发的（`catchup`）→ `discarded`。
- **等待上限**：用注入的时钟计；每条在等的话落库“从何时起在等”（`waiting_since`）和“等什么”（`waiting_for`）；到点撤回这句话还没人确认的最新尝试（协议规则 8），按那一行写的处置（续接超过 2 分钟 → `failed`）。这套机制也给票 36（适配插件不在或没报上会话的 30 秒）和票 37（开会话的 2 分钟）用。
- **`spawn.resume`**：真实现，核心经 `agent.adapter` 分派给适配插件；只回“已发起”或立即失败的原因，立即失败 → `failed`，原因写明；成败以会话登记上来为准。
- **桥接程序重启后**（规格 §3.4 启动顺序第 7 步里“重新路由”和“恢复计时”两件，在装完插件之后、开 socket 之前）：停在 `received` 的按登记时写下的路径重新路由；按落库的 `waiting_since` 恢复各条上限的计时，停机期间已经过了上限的立刻按那一行处置；`queued`、`sent` 原样（换了持有者、重启都不改 `sent`，持有者重新注册之前不列命令由适配插件管）；`submitting` 原样，等确认它的实例重新注册时对账；`sessions` 里随注册而来的 `state`、`waiting_for`、`prompt_id` 清空，`liveness` 和 `detached_since` 留着。
- **`inbound` 保留 7 天**：按了结的时刻算，过了 7 天的行被清理；还没了结的行不清（规格 §4.2 `inbound` 一行）。
- **`queued` 的话等的事落定 → 重新判断**：等的事落定时（会话 attached、新开的会话建好话题、适配插件报上了会话），先按“排不排队”重新判断，该 `rejected` 或 `failed` 的照办；再查会话仍在接管、绑定还在，否则 → `rejected`；查过之后 → `sent`。这一步在本票做成核心里的一个动作，票 36（续接后 attached、适配插件报上会话）和票 37（开会话建好话题）都调它。
- **在原来的位置重新排队之后的去向**（规格 §4.4“要点”）：票 34 的重新排队（不该问的人、同一实例重问、`sessionLeft`、对账时清单里没有）新开尝试后交给这个判断：blocked、没接管、没绑定 → `rejected`（按那一行处置）；detached → `queued` 并发起续接，2 分钟从这一刻算；否则 `sent`。另两种去向随它们的事实在票 36 加进同一个判断：会话已被遗忘 → `failed`（遗忘的动作在票 36）；适配插件不在或还没报上会话 → `queued`，30 秒。规格举的例子要能挡住：持有者执行一句话时退出、会话变成 blocked 之后才到的 `sessionLeft`，那句话转 `rejected`，不能被重排成 `sent` 挂死。
- **等选会话的 24 小时**也在重启后恢复的计时里（`waiting_for` 记“等选会话”，从 `waiting_since` 算；过期的处置在票 38）。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.4“排不排队”的规则和表（M4 的行）、“判断在核心”的“到来时”“等待的上限”“M4 做的行”、“状态与转换”表的 `received`、`queued`、`sent` 行里下面列的格子、“桥接程序启动时”一段；§4.2 `sessions` 行的约束（启动时清空的字段）和 `inbound` 行的约束（保留 7 天、按 `waiting_since` 恢复计时）；§4.3“M4 要实现的动作”里 `spawn` 的 `resume`；§3.4“启动顺序”第 7 步（含等选会话的 24 小时）；§4.4“要点”的“在原来的位置重新排队”和“排不排队”表下的注；§5.2 `clock`；§5.5 第 8 条；§7.7（后台续接）；§6.2 `resume`。
- 协议规则 1（只等程序自己会做完的事）、8（到点撤回）、18（重启后随注册而来的状态没了）。
- plan M4 第 2 条第 4 点（判断函数按行表格式地测）、第 5 点（等待上限用假时钟，重启后按落库的起点恢复计时）、第 6 点（桥接程序重启后对账）、第 5 条（启动顺序）。
- 决策票 08（“排不排队”的判断在核心，M4 做事实已在手的行）、16（重启）。

## 在哪里测

brief 的核心接缝，外加纯函数：

- **纯函数**（表格式）：判断函数按 M4 的行一行一个测试，输入是会话此刻的事实（接管、绑定、`liveness`、`state`、`waiting_for`、路径），输出是去向和原因。
- **核心**：真的 SQLite 放临时目录，假时钟，假的适配插件（经 `agent.adapter` 收续接，可以设成立即失败或“已发起”）。测：到来时各行的去向；detached 时发起续接、2 分钟用假时钟走过 → `failed`；续接立即失败 → `failed`；重启（丢掉核心对象、重新打开同一个库、重新走启动时的恢复）后 `received` 被重新路由、计时按落库的起点接着走（停机时已过上限的立刻处置）、`sessions` 的三个字段被清空、`queued`、`sent`、`submitting` 原样；按了结时刻 7 天清理；`queued` 落定后重新判断的各种去向。

本票管的“状态与转换”表格子（每格一个测试；全表归属见票 34）：
- `received`：桥接程序启动时还在这个状态的，按登记时写下的路径重新路由；
- `queued`：等的事落定时按“排不排队”重新判断，该 `rejected`、`failed` 的照办；再查接管和绑定，否则 → `rejected`；查过之后 → `sent`；
- `queued`：会话 detached → 续接，期间仍是 `queued`；续接失败或超时 → `failed`；等过上限 → `failed`；
- 任一“在原来的位置重新排队”之后：blocked、没接管、没绑定 → `rejected`；detached → `queued` 并续接；否则 → `sent`（每种去向一个测试，各用票 34 的一种重排触发至少一次，含 blocked 之后才到的 `sessionLeft`）；
- `sent`：换了持有者、桥接程序重启 → 不变。（M4 里 `sent` 的等待上限只有适配插件不在或没报上会话的 30 秒，在票 36。）

“排不排队”表里本票管的行：同一会话前一条还没结果、会话正忙、会话没有进程开着而在续接、会话在等人操作（到来时）、`blocked`（到来时）、会话没接管、没有绑定、电脑离线时发的。M4 不做的行（交接中、排在飞书发的 `/clear` 或 `/branch` 后面、终端没有响应、终端还没执行完上一条，归 M6；“跟不跟”卡片，归 M7）不写进判断函数。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 上面列的“状态与转换”各格每格一个测试，全部通过。
- [x] 判断函数对上面每一行各有一个表格式测试，去向和原因与规格 §4.4 的表一致。
- [x] 会话正忙时来的话是 `sent`，和前面还没结果的话一起按顺序被 `listable` 列出。
- [x] `detached` 的会话来一句话：`queued`，假的适配插件收到续接；假时钟走过 2 分钟还没登记上 → `failed`，原因写明。
- [x] 续接立即失败 → `failed`，原因是适配插件给的。
- [x] 会话在等人操作时来的话 → `rejected`，原因写明在等什么；`blocked` 时来的话 → `rejected`，原因写明到电脑上处理。
- [x] 重启后：停在 `received` 的行被重新路由；一条停机前已等了 90 秒的 `queued`，重启后再过 30 秒到点 → `failed`；停机期间已过上限的立刻 → `failed`。
- [x] 重启后 `sessions` 的 `state`、`waiting_for`、`prompt_id` 为空，`liveness`、`detached_since` 保留；`queued`、`sent`、`submitting` 的行没有变。
- [x] 了结超过 7 天的 `inbound` 行被清理；了结不到 7 天的、还没了结的（不论多久）都不清理。
- [x] `queued` 的话等的事落定后：仍在接管、绑定还在、按表可交给持有者的 → `sent`；按表该不执行的 → 那一行的状态；接管已关或绑定已没 → `rejected`。各一个测试。
- [x] 重新排队之后的去向：会话 blocked 时到的 `sessionLeft` → `rejected`；停止接管之后到的重排 → `rejected`；detached 时的重排 → `queued`、发起续接、2 分钟从这一刻算；可交给持有者时 → `sent`。
- [x] 等选会话的 `awaiting_pick` 行：重启后按落库的 `waiting_since` 接着计 24 小时。
- [x] 本票新增的每种状态变化，在核心的事件出口上用收集器断言收到了对应的事件（`inbound.state` 带新状态，或规格 §5.4 写的那个事件）。
- [x] `npm run check` 通过。

## 不在这张票里

- 事实变化时的处置（变成等人操作，含终端开着选择框时已列出的不撤回、回合被中断、变成 detached 时 `sent` 转回 `queued`、blocked、停止接管、遗忘）和适配插件不在或还没报上会话时的 30 秒：票 36。
- 开会话的第一句话和它的 2 分钟：票 37。
- 单聊主界面的 `awaiting_pick` 和 24 小时：票 38。
- 启动时重播缺提示的行（启动顺序第 7 步的第三件）：票 38。
- 拦截钩子出错时转 `rejected`：票 40。
- 排在飞书发的 `/clear` 或 `/branch` 后面的屏障（含它以“已执行”以外的方式了结时解除）：M6。plan M4 第 2 条的测试清单里列了“飞书发的 `/clear` 以‘已执行’以外的方式了结时屏障解除”，但规格 §4.4“以后加的行”和 brief“不在范围内”都把这一行放在 M6，以规格为准，不做。
- 观察事件接到分发队列、夹具插件真的收到：票 40。本票的事件只在核心的事件出口上用收集器断言（出口由票 33 立起），不碰分发队列。

## Comments

- 2026-12-09，票 35（实现）：
  - 代码（`packages/bridge/src/core/`）：`decide.ts` 换成纯函数 `decide(facts, moment)`，行是一张函数表 `RULES`，输出去向和判出它的行名；新文件 `waits.ts`（`WAITS` 上限表、`Timers`、`armWait`、`restoreWaits`、`expire`）、`spawn.ts`（`resume`、`startResume`）；`routing.ts`（`route` 先过一遍判断取拦截之前的两行，`place` 写去向和等待，`requeue` 按“重新排队”判断，新的 `settleWaits` 是“`queued` 等的事落定”那个动作）；`inbound-rows.ts`（`moveTo` 每次改状态清空等待两列、写或清 `settled_at`，`factsOf`/`sessionFacts`/`factsAlone`，`purgeSettled`，`readReason` 收新原因）；`sessions.ts`（`setLiveness` 变了就调 `settleWaits`）；`inbound.ts`（登记前清理）；`core.ts`（`Core.recover`、`Core.close`）；`migrations.ts`（迁移 3 `addSettledAt`）；`model.ts`（`WaitFor`、新的 `Reason`、`Inbound.waitingSince`/`waitingFor`、`AdapterRequest` 的 `resume`、`AdapterAnswer`）。设计写进规格 §4.3 新的“票 35 的实现”一段，§4.2、§3.4 第 7 步、§4.4 入口一段、§5.4 `agent.adapter` 一行、票 33/34 两段里指向本票的句子跟着改了标签。
  - **改到的宿主文件**：`src/host/bridge.ts`：`Bridge.goOn` 把 `core` 传给 `install`，`Bridge.install` 在 `driver.start` 之后 `await core.recover()`（启动顺序第 7 步，仍在 `installing` 里，所以在开 socket 之前），`recover` 抛错交给 `Bridge.fault`（记 `bridge.install-failed`、以 1 退出；不然 `installing` 被拒，`startBridge` 和收尾都会抛）；`src/host/contract.ts`：`agentAdapter` 的返回类型 `true` 改成 `AdapterAnswer`（多 import 一个类型）。`defineHost` 没动。`packages/bridge/quality/unmeasured-baseline.json` 里 `agentAdapter` 那一条的 `line` 原文跟着改了（手写文件，理由不变）。
  - 自己定的（理由在规格“票 35 的实现”里）：
    - 重新排队跳过“会话在等人操作”那一行（规格“在原来的位置重新排队”列的去向里没有它），所以会话等人操作时被重排的话是 `sent`，有测试。
    - `liveness` 为空（登记了还没报）→ `queued` 等报上（`report`），30 秒 → `failed`。这是票 36 那一行里事实已经在手的一种，不留一个没有上限的 `queued`；票 36 加“适配插件没在运行”“重启后还没报上”两种事实和 `sent` 的 30 秒，可以直接用 `WAITS.report` 和 `settleWaits`。
    - 续接一个会话同时只有一次在途（内存里记发起时刻，到 2 分钟上限、会话 `attached` 或立即失败为止），在途期间来的话不再发起；过了上限下一句话再发起，哪怕更早的话还在等（复看时改：起初按“这个会话已有别的话在等续接”判，续接不声不响失败时会一直不再发起）。立即失败让这个会话全部在等续接的话 `failed`；没有处理函数、处理函数抛错也算立即失败；重启后不重发续接。
    - 等选会话的 24 小时到点 → `discarded`（原因 `timed-out`、`pick`）：状态表就是这么写的，为了让“重启后接着计 24 小时”有看得见的结果；选择器标“已过期”和造出 `awaiting_pick` 行仍是票 38 的。测试用 SQL 插一行 `awaiting_pick`。
    - “了结”取 `received`、`awaiting_pick`、`queued`、`sent`、`submitting` 以外的全部状态；清理在启动时和每次 `claim` 登记之前，不开定时器。迁移 3 加 `settled_at`（版本 2 已发布，不改），回填 `create_time`。
    - `moveTo` 默认清空 `waiting_since`、`waiting_for`：票 36 若要一句话改状态（或新开尝试）后仍等同一件事、不重新计时（比如“转回 `queued` 前列出过的尝试被问 `start`，尝试号加一，仍是 `queued`”），要把原来的两列显式传进 `set`，否则等待被清掉、上限不再起作用。
  - 测试：新文件 `test/core-decide.test.ts`（13：每行一个，外加读行的顺序、重新排队时的差别）、`test/core-waits.test.ts`（22）、`test/core-restart.test.ts`（15）；`test/loader.test.ts` 加两条宿主接缝：启动恢复、恢复的第一个事务被拒时以 1 退出；`test/core.test.ts` 改成版本 3、加迁移 3 回填一条。改了的旧测试：`core-entry.test.ts` 删了旧的三列事实组合表（换成新文件的表），观察判断入口那条改成每句话判断两次（拦截前、后），并多了一次续接请求；`core-cells.test.ts` 的 `decided` 记 `Decision`、`told` 只数 `listableChanged`；`core-tables.test.ts` 换掉入口的写法。夹具 `test/core-world.ts`：假适配插件按选项回答 `resume`（可以是 Promise），`reopen` 先 `core.close()` 取消旧核心的定时器（不然重启测试会被旧核心的定时器“替”通过），收尾关库前看 `isOpen`。
  - 验证：`FEISHU_CC_GATE_PROCESSES=4 npm run check` 全过。门槛外 `nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2` 跑核心测试全过。手动变异 21 处（脚本在临时目录），起初两处没被杀：到点处置不比 `waiting_since`（补了“重排后又等同一件事，旧定时器不动它”）、“前面还有”的查询把 `<` 改 `<=`（补了观察重排时 `ahead` 的测试），之后 21 处都有测试失败，均已恢复（复看后又加 6 处：续接在途不按上限结束、永不结束、`attached` 不结束、立即失败不结束、宿主不调 `recover`、`recover` 抛错不交给 `fault`，变异脚本这次也跑 `test/loader.test.ts`，27 处全被杀）：去掉 `restoreWaits`、去掉重新路由、不清会话字段、启动不清理、登记不清理、到点不比等待、过期不当场处置、`moveTo` 不清等待、`settled_at` 不随重开清空、重排按“到来”判、每句话都续接、`setLiveness` 不落定、`attached` 不落定续接、立即失败什么都不做、两处关库检查、等待起点错位、等人操作的行不分时机、拦截前不查接管。
  - 没测的：真时钟；桥接程序收尾时定时器还挂在系统时钟上（库已关的检查让它什么都不做，进程随后 `exit`），宿主没调 `core.close()`。
  - 留给后面的票：票 36 见上面 `moveTo` 一条和“`liveness` 为空”一条，`setLiveness` 变成 `blocked`、`detached` 时的撤回和转回 `queued` 不在本票；另有两处要票 36 处理：（1）会话变成 `detached` 时没人清 `sessions.state`，进程在 `waiting` 时死掉的话，续接后 `setLiveness('attached')` 里落定排着的话时读到的还是旧的 `waiting`，会转 `rejected`，除非适配插件先写活动再写 `liveness`（协议规则 10：持有者离开后它的活动“no longer holds”）；（2）`Core.recover` 的重新路由在开 socket 之前，读到的 `liveness` 一定只是上次所知，可能据此发起续接或按 `blocked` 拒绝，规格 §4.2 说这时不该这样，“重启后还没报上会话”的事实加进判断后这里自然改对；票 37 往 `WAIT_FOR`、`WAITS` 加 `spawn`（2 分钟），建好话题后调 `settleWaits`，`spawn` 服务令牌和 `resume` 一起绑；票 38 造 `awaiting_pick` 行时写 `waiting_since`、`waiting_for: 'pick'`，到点已经会转 `discarded`；票 40 接事件出口。
  - 变异基线条目原文改到 0 条：bridge 没有 `mutation-baseline.json`，内核、mod、`scripts` 一个文件没动。
  - 协议和规格之间没发现不一致。
