# 34: 入站状态表的其余各格：实例没了、重新注册对账、重问 `start`、回报的各种结果，以及“重新发送”“不发了”

Status: resolved
Blocked by: 33

## 做成什么

规格 §4.4“状态与转换”表里由 mod 实例的动作和两个按钮触发的格子，全部按表实现。做完之后，假的适配插件把协议里发生的事（某个实例确认、重问、回报、没了、重新注册）翻成核心的动作，核心的状态和协议规则 5–8 一致；“至多一次”在这些情形下都成立：

- **重新排队**（规格 §4.4“要点”的“在原来的位置重新排队”）：新开一次尝试（尝试号加一，清空 `confirmed_by` 和 `result`），位置不变，然后交给“`queued` 等的事落定”的那个判断去定去向。本票只管前半：新开尝试、位置不变、交给判断；判断本身票 33 立了一个最小的入口（能交给持有者 → `sent`，否则 `queued`），票 35 把它换成完整的判断（已遗忘 → `failed`；blocked、没接管、没绑定 → `rejected`；detached → `queued` 并续接；适配插件不在 → `queued` 30 秒；否则 `sent`），各个去向在票 35 测。下面凡说“重新排队”都是这一条。
- `delivery.confirm`：问的不是该问的人（`isRightAsker` 为假，比如它已被取代或不再持有）→ 回 `void`，只要命令没被别的实例确认、也没被撤回，就重新排队，`again` 里给出新尝试；确认过它、还没回报的同一个实例再问（这一行是 `submitting`，或是还没回报的 `unknown`）→ 回 `void`、重新排队、`again` 给新尝试；为一个已经回过 `void` 的旧尝试再问 → 再回 `void`，`again` 里给出这句话现在的那次尝试，尝试号不再加。没有重新排队时（被撤回、被别的实例确认、回报过 `failed` 的 `unknown`）`again` 为空。
- `delivery.report`：`dropped` → `dropped`；`unsupported` → `failed`，写明原因；`failed`（Claude Code 抛错）→ `unknown`，记下已经回报过、结果和错误文字；`sessionLeft` → 重新排队。还没回报的 `unknown` 迟到的结果和 `submitting` 同一套映射（`accepted`、`ran`、`dialog` → `delivered`；`dropped` → `dropped`；`unsupported` → `failed`；`sessionLeft` → 重新排队），不同的只有 `failed`：记下结果，仍是 `unknown`，成为终局。一个 `done` 落在从没被确认过的尝试上：忽略，记日志。
- `delivery.lost(instance)`：这个实例确认过、还没回报的当前尝试记 `unknown`。
- `delivery.reconcile(instance, unfinished)`：这个实例确认过、还没回报、而清单里没有的当前尝试，`submitting` 和因实例没了得来的 `unknown` 都算，重新排队；回报过结果的（包括回报过 `failed` 的 `unknown`）不碰；清单里带结果（已完成）的命令当作这条命令的回报收下，等同 `report`（mod 在注册被接受后就把它们从账上去掉、不会再发 `done`）。
- `delivery.withdraw(key)`：撤回这条消息还没人确认的最新尝试，不论传进来的是它的哪一次尝试的 ID；撤回之后不再列出，有人为它问 `start` 回 `void` 且不重新排队；已确认的不撤回，返回“已经发出”。
- “重新发送”（`delivery.resend(key, attempt)`）：`dropped`、`failed`、`unknown`、因没接管以外的原因 `rejected` 的消息，尝试号加一，按当时的状态重新路由。
- “不发了”（`delivery.discard(key, attempt)`）：`unknown`，以及还没人确认的 `queued`、`sent` → `discarded`（后者就是撤回）。
- 这两个按钮先校验这条消息此刻仍处在按钮对应的状态、尝试号对得上，否则返回“状态已经变了”。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.2 `inbound` 一行（每次新尝试清空 `confirmed_by` 和 `result`，`lost` 和 `reconcile` 只看当前尝试）；§4.4“状态与转换”表（`queued` 的“不发了”、`sent`、`submitting`、`dropped`、`failed`、`unknown`、`rejected` 各行）和“要点”的“至多一次”（含“在原来的位置重新排队”、`done` 落在从没确认过的尝试上）“按钮先校验状态”；§4.3“M4 要实现的动作”里 `delivery` 的 `confirm`、`report`、`lost`、`reconcile`、`withdraw` 和面向按钮的 `resend`、`discard`；§7.2“先确认、后执行”第 1、3、5、6、7、9 条；§6.2。
- 协议规则 5（`void` 和 `again`，“or one queued before”）、6（取第一个结果；`sessionLeft`；`unknown` 不再发）、7（对账，“unknown ones included”；被取代的实例只取 `finished`）、8（每次尝试一个 ID；撤回）。
- plan M4 第 2 条第 5 点（入站转换表一格一个测试、列出的那些格子）。
- 决策票 07（核心按协议列出全部未确认的命令；实例是不透明标识）、09。
- 可以参照、不搬不导入：`packages/mod/e2e/bridge.ts` 的 `ReferenceBridge.finish`、`ReferenceBridge.reconcile`（回报过的不再对账）；`packages/mod/src/commands.ts` 的 `Commands.report`（mod 收到回报确认后就把命令从自己账上去掉）、`Commands.registered`（注册被接受后去掉清单里已完成的）；`ReferenceBridge.voided`（`unknown` 且是同一个实例再问时也重排）。

## 在哪里测

brief 的核心接缝：真的 SQLite 放临时目录，假时钟，假的适配插件调 `confirm`、`report`、`lost`、`reconcile`、`withdraw` 触发各格。**表里每格一个测试。**

本票管的格子：

| 状态 | 格子（事件 → 下一个状态） |
|---|---|
| `queued` | “不发了”（撤回）→ `discarded` |
| `sent` | 问 `start` 的不是该问的人 → `void`，重新排队，`again` 给新尝试 |
| `sent` | 为一个已回过 `void` 的旧尝试再问 `start` → 再回 `void`，`again` 给现在的尝试，尝试号不加 |
| `sent` | “不发了”（撤回）→ `discarded` |
| `submitting` | 回报 `dropped` → `dropped` |
| `submitting` | 回报 `unsupported` → `failed`，写明原因 |
| `submitting` | 回报 `failed` → `unknown`，记下已回报、结果和错误文字 |
| `submitting` | 回报 `sessionLeft` → 重新排队 |
| `submitting` | 确认它的同一个实例再问 `start` → `void`，重新排队，`again` 给新尝试 |
| `submitting` | 确认它的实例没了（`lost`）→ `unknown` |
| `submitting` | 那个实例重新注册、清单里没有它 → 重新排队 |
| `submitting` | 那个实例重新注册、清单里带着它的结果 → 当作回报收下 |
| `dropped` | “重新发送” → 尝试号加一，重新路由 |
| `failed` | “重新发送” → 尝试号加一，重新路由 |
| `unknown`（没回报的） | 迟到的 `accepted`、`ran`、`dialog` → `delivered`；`dropped` → `dropped`；`unsupported` → `failed`；`sessionLeft` → 重新排队；`failed` → 记下结果，仍 `unknown`，成为终局（各一个） |
| `unknown`（没回报的） | 确认它的实例重新注册、清单里没有它 → 重新排队 |
| `unknown`（没回报的） | 确认过它的同一个实例再问 `start` → `void`，重新排队，`again` 给新尝试 |
| `unknown`（回报过 `failed` 的） | 对账、重问 `start` 都不碰它，`again` 为空 |
| `unknown` | “重新发送” → 尝试号加一，重新路由；“不发了” → `discarded` |
| `rejected`（没接管以外的原因） | “重新发送” → 尝试号加一，重新路由 |
| （任一） | 一个 `done` 落在从没被确认过的尝试上 → 忽略，记日志 |

表里“重新排队”的格子，测试只断言三件事：新开了一次尝试（尝试号加一、`confirmed_by` 和 `result` 已清空）、位置不变、交给了判断入口。判断出来的去向不在本票断言，在票 35 测。

**全表各格归哪张票**（实现者核对用；M4 退出时整张表的测试要全绿，票 43）：

| 状态 | 格子 | 票 |
|---|---|---|
| `received` | 立即路由（话题里的话、`catchup` → `discarded`） | 33 |
| `received` | 单聊主界面的文字命令 → `handled`、其他话 → `awaiting_pick` | 38 |
| `received` | 桥接程序启动时还在这个状态的，按登记时的路径重新路由 | 35 |
| `awaiting_pick` | 选了会话 → 路径改为 `pick`，按话题里的话路由；24 小时没选 → `discarded` | 38 |
| `awaiting_pick` | 点“新建会话”，提交后转入开会话路径 | 37 |
| `queued` | 会话 detached → 续接，期间仍 `queued`；续接失败或超时 → `failed`；等过上限 → `failed` | 35 |
| `queued` | 等的事落定时按“排不排队”重新判断，该 `rejected`、`failed` 的照办；再查接管和绑定，否则 → `rejected`；查过之后 → `sent` | 35 |
| `queued` | 会话已被遗忘 → `failed`；被撤回（停止接管或解除绑定、变成 blocked）→ 那一行的状态；转回 `queued` 前列出过的尝试被问 `start` → `void`，尝试号加一，仍 `queued` | 36 |
| `queued` | “不发了”（撤回）→ `discarded` | 34 |
| `queued` | 新开的会话登记并建好话题后 → `sent`；建话题失败 → `failed` | 37 |
| `sent` | mod 确认开始 → `submitting` | 33 |
| `sent` | 换了持有者、桥接程序重启 → 不变 | 35 |
| `sent` | 不该问的人、旧 `void` 尝试再问、“不发了” | 34 |
| `sent` | 该问的人来问 `start`，但会话已不在接管、绑定已不在或已被遗忘 → `void`（`again` 为空），转 `rejected`（被遗忘则 `failed`） | 36 |
| `sent` | detached → 转回 `queued`；被遗忘 → `failed`；被撤回（回合被中断、blocked、停止接管或解除绑定、适配插件不在或没报上满 30 秒；M4 里 `sent` 的“等过上限”只有最后这一种，交接中、终端没有响应这些给 `sent` 设上限的行在 M6） | 36 |
| `submitting` | 回报 `accepted`、`ran`、`dialog` → `delivered` | 33 |
| `submitting` | 别的实例来问 `start` → `void`，不重排，`again` 为空 | 33 |
| `submitting` | 其余各格 | 34 |
| `dropped`、`failed` | “重新发送” | 34 |
| `unknown` | 上表各格（迟到的九种结果、同一实例再问、对账） | 34（迟到的 `dialog` 只让那条命令 `delivered`，不撤回别的话，用户 2026-12-09 定） |
| （任一） | “重新排队”之后判断出来的各个去向（`failed`、`rejected`、`queued` 并续接、`queued` 30 秒、`sent`） | 35 |
| （任一） | `done` 落在从没确认过的尝试上 → 忽略、记日志 | 34 |
| `unknown` | 转录里对上了这句话 → `delivered`（规格 §7.2 先确认后执行第 11 条） | 不在 M4：要读转录，M4 没有对应的核心动作，留给 M6 |
| `rejected` | 点“接管并发送” → 打开接管，重新路由 | 38 |
| `rejected` | 其余原因“重新发送” | 34 |

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 上面“本票管的格子”每格一个测试，全部通过。
- [x] `void` 回答里的 `again`：重新排队时是新尝试的 ID（包括同一个实例为还没回报的 `unknown` 再问）；为旧尝试再问时是现在那次尝试的 ID；撤回、被别的实例确认、回报过 `failed` 的 `unknown` 时为空。
- [x] 每个“重新排队”的格子：新尝试的尝试号加一、`confirmed_by` 和 `result` 为空、在队列里的位置不变，并且调到了判断入口。
- [x] `withdraw` 用这条消息任何一次尝试的 ID 都找到最新尝试；撤回后 `listable` 不再列出，为它问 `start` 回 `void` 且不重新排队；已确认的命令 `withdraw` 返回“已经发出”、状态不变。
- [x] `reconcile` 的清单里带结果的命令当作回报收下（之后同一命令再来 `done` 只确认、不改结果）；回报过 `failed` 的 `unknown` 在对账和重问 `start` 时都不变。
- [x] 一个 `done` 落在从没被确认过的尝试上：状态不变，日志里有一条。
- [x] `lost`、`reconcile` 只看当前尝试：旧尝试上残留的确认信息不影响它们（新尝试已清空 `confirmed_by`）。
- [x] “重新发送”“不发了”在状态不对或尝试号对不上时返回“状态已经变了”，什么都不改。
- [x] 每格之后丢掉核心对象、重新打开同一个库，状态不变（至少对 `confirm` 回 `void` 并重新排队、`lost`、`reconcile` 三种各做一次）。
- [x] 本票新增的每种状态变化，在核心的事件出口上用收集器断言收到了对应的事件（`inbound.state` 带新状态，或规格 §5.4 写的那个事件）。
- [x] `npm run check` 通过。

## 不在这张票里

- 按钮之间先后点击的校验（选择器先点 A 再点 B、先“重新发送”再“不发了”都只有第一次生效）、“选会话”“接管并发送”：票 38。本票的“重新发送”“不发了”只管自己对状态和尝试号的校验。
- 转回 `queued` 前列出过的尝试被问 `start`、该问的人来问而接管或绑定已不在：票 36。
- 重新排队之后的完整判断和它的各个去向：票 35（本票用票 33 立的最小判断入口）。
- 回报 `dialog`（包括还没回报的 `unknown` 迟到的 `dialog`）之后排在后面的话不撤回、选择框开着期间新来的话 `rejected`：票 36、35（用户 2026-12-09 定，原写“撤回排在后面的话”）。
- 等待上限、重启后的对账时机：票 35。
- 观察事件接到分发队列、夹具插件真的收到：票 40。本票的事件只在核心的事件出口上用收集器断言（出口由票 33 立起），不碰分发队列。
- 按转录对账（`unknown` → `delivered`）：M6。

## Comments

- 2026-12-09，票 34（实现）：
  - 代码（`packages/bridge/src/core/`）：`delivery.ts`（`confirm` 的其余格子、`report` 收全部结果、`lost`、`reconcile`、`withdraw`、`resend`、`discard`）；新文件 `routing.ts`（`route` 从 `inbound.ts` 的 `InboundEntry` 搬来，成了顶层函数，入口和“重新发送”共用；`requeue` 是唯一的“重新排队”；`tellListable` 从 `Delivery.listableChanged` 搬来）；`commits.ts`（`Commits.after`：提交之后才执行的副作用，随回滚丢掉）；`inbound-rows.ts`（`confirmedRows`、`newAttempt`，`readResult` 放宽，`moveTo` 能写整数）；`model.ts`（`Result`、`UnfinishedCommand`、`Withdrawn`、`Pressed`）；`core.ts` 跟着改构造。设计写进规格 §4.2 `inbound` 一行末尾和 §4.3 新的“票 34 的实现”一段，票 33 那段的 `confirm`、`report` 两条改成指向它。
  - **改到的宿主文件**：只有 `src/host/contract.ts` 的 `delivery` 令牌多了五个方法（`lost`、`reconcile`、`withdraw`、`resend`、`discard`），各一行；`defineHost` 没动。`packages/bridge/quality/unmeasured-baseline.json` 手写加了这五行的 `true -> false`，理由照抄同一令牌已有的那几条。
  - 自己定的（理由在规格“票 34 的实现”里）：
    - `again` 一律按回答时这一行的样子给：是另一次尝试、处在 `queued` 或 `sent` 就给。所以重新排队成 `queued`（会话 detached）时也给新尝试的 ID：协议规则 5 的 “queued and not yet confirmed” 指桥接程序这边没确认的，mod 保留位置到下一次轮询没列出它为止，无害；票 35 的判断送去 `rejected`、`failed` 时自然为空。
    - 同一个实例再问 `submitting` 或还没回报的 `unknown`：不看 `isRightAsker` 就重新排队（规则 5 “whatever its role is now”）。旧尝试再问：不论 `isRightAsker` 都不重排。
    - `withdraw` 收消息的键或任何一次尝试的命令 ID，先按键找：规格 §4.3 写的是 `withdraw(key)`，票的验收要“任何一次尝试的 ID”，两样都收；结果落 `discarded`（§4.4“撤回即取消”）；回 `already-sent` 的只有可能已经执行了的 `submitting`、`delivered`、`unknown`，确定没执行的 `dropped` 和因 `unsupported` 而 `failed` 虽然被确认过，回 `not-waiting`（复看时改：起初按 `confirmed_by` 不空判）。等过上限、回合被中断那两种撤回落别的状态，归票 35、36，到时从 `delivery.ts` 里抽一个“撤回到某状态”的内部函数。
    - `unsupported` 的原因只记在 `result` 里，不写 `reason` 列：`reason` 留给核心自己的判断（没接管、被否决，票 35 的各种 `failed`）。`inbound.state` 事件不带 `result`，M7 的提示插件要文字时读 `inbound.get`；分发是异步的，读到时可能已是新尝试，要是这成了问题，票 38 或 M7 可以给事件加 `result`。
    - 重新排队成 `sent` 时，提交之后经 `agent.adapter` 发“可列的命令变了”，不等它（同步动作）；票 33 Comments 里留给票 36 的“提交之后执行的副作用队列”在本票做了（`Commits.after`），票 36 的撤回、转回 `queued` 直接用。重新排队成 `queued` 和撤回都不发：撤回之后 mod 问 `start` 得 `void`，至多一次不受影响。
    - “重新发送”的中间状态是 `received`：校验、新开尝试、清空 `send_text` 在一个事务里，所以同一按钮按两次只有第一次生效；路由期间崩溃停在 `received`，重启时重新路由归票 35。`route` 现在只会路由“话题里的话”，`pick`、`new`、`watch` 路径的重新发送随票 37、38 往 `route` 里加。
  - 测试：新文件 `test/core-cells.test.ts`（44 个：“本票管的格子”每格一个，同一实例再问的两格各按 `isRightAsker` 真假跑两遍，`unknown` 迟到的结果七种各一个，另有 `again` 为空的三种、`withdraw` 三个（可能已执行的三种状态、确定没执行的四种和没有这条消息）、`lost` 跨会话、只看当前尝试、按钮校验、`Commits.after` 随提交和回滚、重新排队成 `queued` 不发通知、四次崩溃后重开）。重新排队的格子按票的要求只断言新尝试、位置不变（`queue` 里仍在 `om_a`、`om_c` 之间）、判断入口被调用一次，状态只断言“等于判断入口给的”。改了的旧测试：`core-delivery.test.ts` 里“confirm 回 void 什么都不改”去掉了“问的不是该问的人”（现在会重排），崩溃后“没人得到第二个 execute”那条去掉了同一实例再问（现在会重排，挪到新文件的崩溃测试“confirm 提交后、回答到 mod 之前崩溃，同一实例以该问的人再问”里）；`core-tables.test.ts` 的读回 `result` 改成 `dropped` 读得回、`aborted`、`stale` 被拒，“告诉没登记的会话”改成经 `confirm` 重新排队触发。
  - 验证：`FEISHU_CC_GATE_PROCESSES=4 npm run check` 全过（中途 dryer 报过两处重复：`Delivery` 和 `Commits` 的构造函数、两个按列查行的函数，分别改成 `route` 顶层函数和共用的 `rowsWhere`）。门槛外 `nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2` 跑核心测试全过。手动变异 9 处，每处都有测试失败后恢复：同一实例判断去掉“是这个实例”、对账不看清单、`Commits` 回滚不丢副作用、`again` 不给 `queued` 的、“重新发送”不看 `not-taken-over`、`withdraw` 不按尝试 ID 找、对账不收带结果的、重新排队成什么都发通知、“重新发送”不清 `send_text`。起初没被杀的两处（回滚不丢副作用、`again` 不给 `queued`）补了测试：回滚之后再提交一次看副作用没漏出来；detached 时问的不是该问的人得到 `queued` 的新尝试 ID。收尾 `pgrep -fl "feishu-cc.ts run"` 为空。
  - `Commits.flush` 先交事件、再跑副作用：事件出口抛错时，这次提交的副作用留在队列里，随下一次提交才跑。出口出错怎么办归票 40，到时一起定。
  - 没测的：`report` 收到 `aborted`、`stale`（类型不收，运行时没有分支）；适配插件在自己的事务里调这些动作时“插件提交之后才回答 mod”（M6）。
  - 票里的一处笔误：全表 `unknown` 一行写“迟到的九种结果”，协议规则 6 里送达命令的结果去掉中断的 `aborted`、`stale` 是七种（`accepted`、`ran`、`dialog`、`dropped`、`unsupported`、`sessionLeft`、`failed`），本票按七种各一个测试，和“本票管的格子”那一行一致。
  - 协议和规格之间没发现不一致。变异基线条目原文改到 0 条：bridge 没有 `mutation-baseline.json`，内核和 mod 一个文件没动。
