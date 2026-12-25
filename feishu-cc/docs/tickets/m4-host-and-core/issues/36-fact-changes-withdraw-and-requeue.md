# 36: 事实变化时的处置：撤回、转回排队并续接、遗忘；适配插件不在或还没报上会话时的 30 秒

Status: resolved
Blocked by: 35

## 做成什么

“排着的话轮到它时按当时的状态重新判断”落到“全部列出”上的做法：会话的事实一变，核心在同一个事务里处置这个会话里还没人确认开始的话。做完之后能看到（逐条对应规格 §4.4“判断在核心”的“事实变化时”）：

1. **会话变成等人操作**（适配插件经 `sessions.setState` 报 waiting：等回答问题、授权、计划审批，或终端开着选择框）：等待期间新来的话按表不执行（票 35 的到来时判断）；等待开始之前已经是 `sent` 的话**不撤回**，等待结束、会话空闲后照常执行（协议规则 6：“Commands listed before are not affected”）。
2. **一条斜杠命令回报 `dialog`**（它在终端里打开了选择框）：不撤回任何话，也不开始等待（协议规则 6：“a `dialog` result starts no wait”），这条命令照票 33 记为 `delivered`。选择框开着期间算不算等人操作，只看适配插件经 `sessions.setState` 报的活动（`waiting`），按第 1 条处置：此前已列出、排在它后面的话仍是 `sent`，不撤回，活动回到空闲后照常执行；选择框开着期间新来的话按票 35 的到来时判断 → `rejected`，提示到电脑上关掉它再重新发送。迟到的 `dialog`（选择框已经关了才到，或还没回报的 `unknown` 迟到的 `dialog`）同样只让那条命令 `delivered`，没有别的后果。这是用户 2026-12-09 定的，取代设计稿里“回报 `dialog` 时撤回排在后面的”。
3. **回合被中断**（`sessions.setState` 报回合以中断结束）：撤回这个会话里还没确认的全部话 → `rejected`，原因写“回合已被中断”。
4. **会话变成 detached**（`sessions.setLiveness`）：记 `detached_since`；还没人确认的 `sent` 转回 `queued`（位置和尝试号不变，只是不再可列），并经 `spawn.resume` 发起续接，2 分钟上限从这一刻算。这不是撤回：续接后这些话照常执行。有人为转回 `queued` 之前列出过的那次尝试问 `start` → 回 `void`，尝试号加一，留在原位，仍是 `queued`。
5. **会话被遗忘**（`sessions.forget`）：`sent` 和 `queued` 一样撤回，转 `failed`。之后这个会话上的“在原来的位置重新排队”（票 34 的重排、票 35 的判断）一律判成 `failed`：本票把“已遗忘 → `failed`”加进票 35 的判断。
6. **会话变成 blocked**：这个会话里还没人确认开始的全部话（`queued` 和 `sent` 都算）撤回 → `rejected`，原因同 `blocked` 那一行。
7. **停止接管、解除绑定**（`takeover.set` 关、`bindings.unbind`）：撤回这个会话里还没人确认开始的全部话 → `rejected`，连已经交给持有者的队头那句也撤回；该问的人（`isRightAsker` 为真）为某句问 `start` 时，核心再查这一行是不是 `sent`、会话仍在接管、绑定还在：接管或绑定已不在 → 回 `void`（`again` 为空），按撤回处理，转 `rejected`；会话已被遗忘 → 回 `void`（`again` 为空），转 `failed`。不转的话回过 `void` 的 ID 不能再列出（规则 8），这一行会挂死。
8. **`queued` 的话等的事落定了**（续接后会话 attached、适配插件报上了会话的情况）：调票 35 的“落定 → 重新判断”动作，能交给持有者的转为 `sent`。本票负责在这两种事实到来时触发它。
9. **适配插件不在或还没报上会话时**：这个会话所属 agent 的适配插件没在运行（被故障边界停用、启动失败），或还没报上这个会话的情况（桥接程序刚启动；适配插件刚恢复），给这个会话的话 → `queued`，报上来后按当时的情况判；30 秒还没报上来 → `failed`，原因写明，附“重新发送”。已经是 `sent`、还没人确认的同样处理：从这一刻起计 30 秒，到点撤回 → `failed`。这一种去向同样加进票 35 的判断：在原来的位置重新排队时适配插件不在或还没报上会话 → `queued`，30 秒。宿主在插件状态变化时告诉核心，这是宿主内部的调用、不是服务动作；本票实现核心一侧收到这个调用后的处置，宿主一侧的接线在票 40。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.3 `delivery.confirm`（该问的人来问而接管、绑定已不在或已遗忘时的 `void` 和转到的状态）；§4.4“状态与转换”表 `queued`（被撤回的几种）、`sent`（该问的人来问而接管不在）两行，“要点”的“在原来的位置重新排队”（已遗忘、适配插件不在两种去向）；§4.4“判断在核心”的“事实变化时”全部各条和它后面的“适配插件不在或还没报上会话时”、“状态与转换”表里下面列的格子；§4.3“M4 要实现的动作”里 `sessions` 的 `setLiveness`、`setState`、`forget`，`takeover` 的停止接管，`bindings` 的 `unbind`；§17 第 1 条（只送进绑定的、处于接管状态的会话）。
- 协议规则 1（blocked：“treat the messages queued and not yet handed out … the same way”）、5（转回前列出过的尝试被问 `start`）、6（等人操作时已列出的不受影响）、7、8（撤回）。
- plan M4 第 2 条第 4 点（事实变化时的处置和适配插件不在时的排队各写测试）。
- 决策票 07 的 Comments“‘排不排队’逐行核对”那张表：本票验收的对照（见“在哪里测”）。
- **用户 2026-12-09 定**：plan §3 第 15 项（飞书发的斜杠命令在终端里打开选择框后，排在后面、还没开始执行的话）：不撤回，和等回答问题一样，选择框关掉、会话空闲后照常执行；选择框开着期间新来的话仍不执行（需求 §7 同日“都按推荐”一段；规格 §4.4“事实变化时”）。即上面第 2 条。

## 在哪里测

brief 的核心接缝：真的 SQLite 放临时目录，假时钟，假的适配插件（经 `sessions`、`delivery` 写入和回写，经 `agent.adapter` 收续接和“可列的命令变了”），宿主告诉核心适配插件状态变化的那个内部调用在测试里直接调。

本票管的“状态与转换”表格子（**表里每格一个测试**；全表归属见票 34）：
- `queued`：会话已被遗忘 → `failed`；被撤回（停止接管或解除绑定、变成 blocked）→ 那一行的状态；有人为它转回 `queued` 前列出过的尝试问 `start` → `void`，尝试号加一，留在原位，仍是 `queued`；
- `sent`：该问的人来问 `start`，但会话已不在接管或绑定已不在 → `void`（`again` 为空）、转 `rejected`；会话已被遗忘 → `void`、转 `failed`（各一个）；会话变成 detached → 转回 `queued`（位置和尝试号不变）并发起续接；会话被遗忘 → `failed`；被撤回，各一个：回合被中断、变成 blocked、停止接管、解除绑定、适配插件不在或没报上会话满 30 秒。

“事实变化时”的每一条（上面 1–9）各至少一个测试；第 1 条要同时断言“新来的不执行”和“已列出的不撤回”。

**对照票 07 Comments 的核对表**，按行：

| 核对表的行 | 本票的处置 |
|---|---|
| 同一会话前一条还没结果、会话正忙 | 票 35（到来时）；本票不改 |
| detached，后台续接中 | 到来时在票 35；本票管第 4 条（变成 detached 时已列出的转回 `queued`） |
| 会话变成 detached 时已经列出、还没人确认的话 | 第 4 条 |
| 会话在等人操作 | 第 1 条 |
| 终端开着选择框（一条斜杠命令回报 `dialog`） | 第 2 条（已列出的不撤回，用户 2026-12-09 定，见上）；开着期间新来的话在票 35 |
| blocked | 第 6 条 |
| 会话没接管（含停止接管、解除绑定之后） | 第 7 条 |
| 回合被中断 | 第 3 条 |
| 适配插件不在或还没报上会话 | 第 9 条 |
| 确认过某条命令的同一个实例再为它问 `start` | 票 34 |
| 电脑离线时发的、开会话的第一句、单聊主界面里的话 | 票 35、37、38 |
| 交接中、终端还没执行完上一条、排在飞书发的 `/clear` 或 `/branch` 后面、终端没有响应 | M6，不做（事实要等适配插件） |
| 话题上有没选的“跟不跟”卡片 | M7，不做 |

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 上面列的 `queued`、`sent` 各格每格一个测试，全部通过。
- [x] 会话有两句 `sent` 时变成等人操作：两句都还是 `sent`、仍被 `listable` 列出；等待期间新来的一句 → `rejected`，原因写明在等什么。
- [x] 一条斜杠命令回报 `dialog` 后，此前已列出、排在它后面的话仍是 `sent`，不撤回；会话的活动回到空闲后持有者来问 `start` 得到 `execute`。
- [x] 选择框开着（活动是 `waiting`）期间新来的话 → `rejected`，原因写明到电脑上关掉选择框再重新发送；只有 `dialog` 回报、活动没有报 `waiting` 时不据此拒绝，迟到的 `dialog` 回报也不撤回、不拒绝任何话。
- [x] 适配插件报回合以中断结束：这个会话里还没确认的全部话 → `rejected`，原因“回合已被中断”。
- [x] 会话变成 detached：还没确认的 `sent` 都转回 `queued`，位置和尝试号不变，`listable` 不再列出；假的适配插件收到续接；假时钟从这一刻走过 2 分钟没登记上 → `failed`。
- [x] 为转回 `queued` 前列出过的尝试问 `start`：回 `void`，尝试号加一，仍是 `queued`、位置不变。
- [x] 续接后会话 attached：这些 `queued` 重新判断后变成 `sent`，按原来的顺序列出。
- [x] 会话被遗忘：`sent` 和 `queued` 都 → `failed`。
- [x] 会话变成 blocked：还没确认的 `queued` 和 `sent` 都 → `rejected`，原因写明到电脑上处理。
- [x] 停止接管或解除绑定：还没确认的全部话 → `rejected`，包括队头那句。
- [x] 该问的人为一句 `sent` 的话问 `start` 时接管已关或绑定已没（撤回还没来得及做的那一刻也算）：回 `void`、`again` 为空，这句话转 `rejected`；会话已被遗忘时转 `failed`。两种情况下这个 ID 都不再被列出。
- [x] 会话被遗忘之后到的重排（如 `sessionLeft`）→ `failed`；适配插件不在时到的重排 → `queued`，30 秒为限。
- [x] 适配插件被停用后，给它的会话来一句话 → `queued`；30 秒内恢复并报上会话，按当时情况判成 `sent`；30 秒还没报上 → `failed`，原因写明。已是 `sent` 的话在适配插件被停用时开始计 30 秒，到点 → `failed`。
- [x] 桥接程序重启后、适配插件第一次报上某个会话之前，给这个会话的话 → `queued`，30 秒为限。
- [x] 每一种撤回之后丢掉核心对象、重新打开同一个库，撤回了的话不会再被列出或得到 `execute`。
- [x] 本票新增的每种状态变化，在核心的事件出口上用收集器断言收到了对应的事件（`inbound.state` 带新状态，或规格 §5.4 写的那个事件）。
- [x] `npm run check` 通过。

## 不在这张票里

- 到来时的判断和等待上限的机制：票 35。
- 宿主在插件状态变化时调核心（停用、启动失败、恢复）的接线：票 40。本票测试里直接调核心一侧。
- `session.forgotten`、`turn.completed`、`session.liveness` 等事件接到分发队列，遗忘时关闭会话作用域：票 40。本票的事件只在核心的事件出口上用收集器断言（出口由票 33 立起）。
- “`queued` 的事落定 → 重新判断 → `sent` 或按那一行处置”这一步本身：票 35（本票调它）。新开的会话登记并建好话题后转 `sent`：票 37。
- 排在飞书发的 `/clear` 或 `/branch` 后面的屏障和它的解除：M6（plan M4 第 2 条的测试清单列了它，以规格 §4.4“以后加的行”为准）。
- M6、M7 才有事实的各行：见上表。

## Comments

### 2026-12-09：用户定了选择框那一行

用户对 plan §3 第 15 项答“都按推荐”：回报 `dialog` 不再撤回排在后面的话。第 2 条从“撤回 → `rejected`”改成“不撤回，并入第 1 条”，`sent` 格子里删掉“排在一条回报 `dialog` 的斜杠命令后面”这种撤回，验收的那一条换成“已列出的仍是 `sent`、空闲后 `execute`”和“选择框开着期间新来的 `rejected`”，“等用户确认的事”一行改成用户已定。

### 2026-12-09，票 36（实现）

- 代码（`packages/bridge/src/core/`）：新文件 `changes.ts`（`withdrawAll` 撤回、`livenessReported` 报上之后按新值处置、`countSent` 给 `sent` 计 30 秒、`adapterChanged`）；`sessions.ts`（`setLiveness` 在“值变了或启动、适配插件恢复以来第一次报”时处置，`setState` 收 `ended`、发 `turn.completed`、中断时撤回，新动作 `forget`，`list` 不列已遗忘的，`upsert` 清空 `forgotten_at`）；`takeover.ts`、`bindings.ts`（关接管、解绑时撤回）；`delivery.ts`（`confirm` 的两格：`queued` 的当前尝试被问 → 新尝试、等待原样；该问的人问 `sent` 而接管、绑定已不在或已遗忘 → `void`、转 `rejected`/`failed`；`startable` 换成 `decide.ts` 的 `takenBack`）；`decide.ts`（新行“已遗忘 → `failed`”，“没报上”改看 `reported` 并挪到 `blocked` 之前，`Refusal`、`takenBack`）；`inbound-rows.ts`（`sessionFacts` 读 `forgotten_at`、`reported`、agent 是否停着，`onSession`，原因多 `interrupted`、`forgotten`）；`routing.ts`（`queueFor` 从 `place` 抽出，`Final`/`withReason` 收 `failed`）；`core.ts`（`recover` 清零 `reported`、恢复定时器后给 `sent` 计 30 秒；新的宿主内部调用 `Core.adapterChanged(agent, running)`）；`migrations.ts`（迁移 4 `addForgottenReported`）；`model.ts`（`Session.forgottenAt`、`TurnEnd`、`ActivityUpdate.ended`、两个新原因、`CoreEvent` 的 `session.forgotten`、`turn.completed`）；`parts.ts`（`down`）。设计写进规格 §4.3 新的“票 36 的实现”一段，§4.2 `sessions` 一行、§4.3 票 33/34/35 三段里指向本票的句子跟着改了。
- **改到的宿主文件**：只有 `src/host/contract.ts`：`sessions` 令牌多一行 `forget: true,`。`packages/bridge/quality/unmeasured-baseline.json` 手写加了这一行的 `true -> false`，理由照抄同一令牌 `setState: true,` 那条。没碰 `server.ts`、`bridge.ts`。
- 自己定的（理由都在规格“票 36 的实现”里）：
  - “报上过没有”落库（`sessions.reported`，迁移 4），不放内存：它和 `liveness` 在同一个事务里写，插件的事务回滚时一起回滚，内存里的集合做不到；启动时清零。“适配插件不在”只在内存（`Parts.down`），宿主调 `Core.adapterChanged` 时改，同时把那个 agent 的会话 `reported` 清零。
  - “已遗忘”落库（`sessions.forgotten_at`），行不删：删了就分不出“已遗忘”和“从没登记”（后者等报上 30 秒，前者 `failed`）。再次 `upsert` 取消遗忘。
  - “没报上”那一行挪到 `blocked`、`detached` 之前，票 35 留下的“重启后的重新路由按上次所知的 `liveness` 续接或拒绝”因此改对。代价：重启后、适配插件报上来之前，会话正常的话也要等报上（30 秒上限）。
  - `setLiveness` 在“启动、恢复以来第一次报”时也处置，哪怕值和库里一样：不然重启后报 `attached` 时什么都不落定，排着的话 30 秒后 `failed`；报 `detached` 时重启前的 `sent` 不会转回 `queued`。
  - 变成 `detached` 或 `blocked` 时清空会话的活动三列（票 35 留下的第一处），不发 `session.state`。
  - `queued` 的当前尝试被问 `start` 时不经判断，等待两列原样带过去：按票 35 Comments 的提醒显式传进 `moveTo`。`again` 给新尝试（票 34 的定法）。
  - 回合结束的原因：`ActivityUpdate.ended = { interrupted, reason }`，核心只认中性的 `interrupted`，`reason` 原样放进 `turn.completed`；`turn.completed` 不带“最终回答摘要”（核心没有），参数在票 40 定。
  - 撤回不发“可列的命令变了”，和票 34 一致。
  - `rebind` 不撤回旧会话的话（规格那段写了为什么不会执行），推迟到 M7 的 `takeover` 插件那一条，写进了 plan M7 第 1 条。
- 测试：新文件 `test/core-changes.test.ts`（36 个，复看后 39 个）：“事实变化时”1–9 每条至少一个（第 1 条同时断言新来的被拒和已列出的不撤回；第 2 条三个：`dialog` 后排在后面的仍 `sent`、空闲后 `execute`，选择框开着时新来的被拒、只有回报时不拒，迟到的 `dialog`）；`queued`、`sent` 本票的格子每格一个；重启前后的“没报上”（上次所知 `detached`、`blocked` 都不续接、不拒绝；重新路由的也等报上；重启前的 `sent` 计 30 秒，第二次重启接着算；第一次报的值和库里一样时照样转回或撤回）；适配插件停着时报上来也不算；七种撤回各接一次“丢掉核心、重开、恢复、报上之后不列、不 `execute`”。`core-decide.test.ts` 加了已遗忘、没报上（三种）的行、新的行序、`takenBack`。`core.test.ts` 改成版本 4，加迁移 4 一条和 `reported` 的 CHECK。
  - 改了的旧测试（行为变了，不是放宽）：`core-restart.test.ts` 里重启后重新路由的两条，先转 `queued` 等报上、报上之后才 `sent`；“启动时清空会话字段”那条改用“适配插件停着”造出 `queued`、另一个会话 `s2` 验 `liveness`、`detached_since` 留着（原写法让 `s1` 变 `detached`，现在会把 `sent` 转回 `queued`）；`core-delivery.test.ts` 的“confirm 回 void 什么都不改”去掉了接管、绑定已不在和 `queued` 被问三种（现在会转换，挪到新文件），`queue` 那条的 `om_b` 随 `detached` 转回 `queued`；`core-entry.test.ts` 观察判断入口那条多了两个事实、`om_1` 转回 `queued`；`core-waits.test.ts` 两条：“关接管之后的重排”改用被确认过的 `om_b` 在关接管后由该问的人再问（关接管已把 `om_c` 撤回了），“重排后又等同一件事”改成 `detached` 时转回 `queued`、从那一刻计时。
- 验证：`FEISHU_CC_GATE_PROCESSES=4 npm run check` 全过。门槛外 `nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2` 跑全部核心测试全过。手动变异 33 处（脚本 `/private/tmp/claude-501/s/796444270905/scratchpad/t36/mutate.py`），起初两处没被杀：“停着的适配插件不进集合”和“事实不看集合”，因为测试里适配插件一停一起会把 `reported` 清零；补了“适配插件停着时报上来也不算”之后 33 处全被杀，均已恢复。收尾 `pgrep -fl "feishu-cc.ts run"` 为空。
- 没测的：宿主一侧真的调 `Core.adapterChanged`（票 40）；真时钟。
- 留给后面的票：票 40 从插件名找到 agent、在暂停、停用、启动失败、恢复时调 `Core.adapterChanged`，定 `turn.completed` 的参数（摘要），把 `session.forgotten` 接到关闭会话作用域；M6 的适配插件把 `turn.complete` 的原因翻成 `ended.interrupted`；M7 定 `rebind` 时旧会话的话。
- 变异基线条目原文改到 0 条：bridge 没有 `mutation-baseline.json`，内核、mod、`scripts` 一个文件没动。
- 协议和规格之间没发现不一致。
- 复看后补（第二个提交）：已遗忘的会话来话时和没接管一样在拦截之前就定为 `failed`，不问拦截钩子（`src/core/routing.ts` 的 `beforeInterception`；遗忘时接管通常已停，原先会先问钩子）；宿主说适配插件“又在运行”时也给 `sent` 计 30 秒（没先说“停了”的情形，`src/core/changes.ts` 的 `adapterChanged`）；补了“插件事务回滚时 `reported` 一起回滚”的测试；`forget: true,` 那条基线理由改成指向 `test/core-changes.test.ts`；`Core.recover` 的注释和规格票 35 那段改成两个事务被拒都会抛。新测试 3 个（`core-changes.test.ts` 共 39 个），手动变异多 2 处（拦截前不认遗忘、“又在运行”不计时），连同改写的 3 处重跑都被杀。
