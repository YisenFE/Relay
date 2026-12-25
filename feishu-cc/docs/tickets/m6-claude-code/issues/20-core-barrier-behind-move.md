# 20: 核心：排在换会话后面的屏障（`behindMove` 的三种屏障取值，确定没执行时在 `moveTo` 一处收口）

Status: resolved
Blocked by: 17, 18

## 做成什么

“排不排队”在 M6 加的第四行的屏障部分：排在一条飞书发的 `/clear`、`/branch` 后面（决策票 07、08）。屏障行由票 18 记 `move = 'pending'`；排在还没归类完的斜杠命令后面（`classifying`、等 `classify`）是票 39；落定（话和话题跟过去）是票 21。做完之后，核心照规格 §4.4“M6 加的行”的“排在换会话后面（屏障）”第一段和“行序”做：

- 事实 `behindMove` 的三种屏障取值 `unrun`、`landing`、`unsettled`（票 39 再加 `classifying`，留出位置）；`landing` 和落定（票 21）共用同一组条件的写法，不各写各的。
- `waiting_for` 加 `move`（不挂定时器）、`landing`、`move-unknown`（各 30 秒 → `failed`，`timed-out` 带各自的 `waitingFor`），起点照规格那一段（屏障的 `settled_at`、各句开始等的时刻）。
- 屏障回报 `ran`、`accepted`（`delivery.report`、`reconcile`）、转 `unknown`（回报 `failed`、`lost`）、重排成新尝试时，后面的话在同一事务里改等对应的一种；还没回报的 `unknown` 收下 `failed` 回报不重写 `settled_at`。
- 屏障确定没执行时，后面等 `move` 的按“到来”重判，在 `moveTo` 一处收口（票 39 的“斜杠命令离开 `received`”也接在这一处）；屏障被 `withdrawAll` 撤回时，不先重判这批要撤的。
- 判断函数加这一行，行序照规格（`blocked` 之后、`detached` 之前）。

## 依据

- 规格 §4.4“排不排队”表的屏障一行、“M6 加的行”的“排在换会话后面（屏障）”第一段、“行序”、“测试”；§4.3“票 36 的实现”的“撤回”、“保留 7 天”（`settled_at`）；§9.7 第 1 步；§20 第 34 条。
- `docs/plan.md` M6 第 3 条第 4 点里屏障的部分；第 6 条核心接缝里屏障的各项（含从 M4 挪来的“确定没执行的了结一条‘屏障当场解除’”）。
- 决策票 08、09（含 2026-12-18 的两次更正）。

## 在哪里测

核心接缝（brief 第 4 处）：

- `core-decide.test.ts`：屏障一行一条（三种取值各一），行序一条。
- 核心动作这一层：每种确定没执行的了结（撤回、`unsupported`、`dropped`）一条“屏障当场解除、后面的话重新判断”；`ran` 起 30 秒到点 `failed`（`landing`）；转 `unknown` 起 30 秒到点 `failed`（`move-unknown`），迟到的 `failed` 回报不重算 30 秒，迟到的 `ran` 改等 `landing`；重排成新尝试的改回等 `move`、停表；撤回屏障时它后面的话每条只一个 `inbound.state`、不先转 `sent`；重启后按落库的 `waiting_since` 接着计时。

“其间注册照常落定”“转 `unknown` 期间注册不落定”这几条要 `sessions.moved`，在票 21 测；等 `classify` 的几条在票 39 测。

测试逐条以规格 §4.4“M6 加的行”的“测试”和计划 M6 第 6 条为准。

## 验收

- [x] `core-decide.test.ts` 有屏障一行（三种取值）和行序。
- [x] 上面核心动作这一层的用例全有、全过。
- [x] 解除和改等都在 `moveTo` 一处，没有散在各动作里（评审时看得出）。
- [x] 规格 §4.4 屏障第一段里本票做的写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `classifying`、等 `classify` 和它的 30 秒、两者都挡时取哪一种：票 39。
- `sessions.moved`、落定、挪话、改绑、带过接管：票 21。
- M7 的“跟不跟”卡片那一行：M7。

## 碰同一批文件

`src/core/decide.ts`、`test/core-decide.test.ts`（票 17 在前，票 39 在后）；`src/core/delivery.ts`（票 19、23）；`src/core/changes.ts`、`waits.ts`（票 17、21、39）；`src/core/inbound-rows.ts`（票 17、18、21）；`src/core/routing.ts`（票 17、18 在前，票 39、21 在后）；`src/core/model.ts`；`test/core-world.ts`（票 17–19、21–23、39）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

### 2026-12-18 实现（票 20）

做了什么：
- `src/core/decide.ts`：事实 `behindMove`（类型 `Behind`：`unrun`，或 `landing`、`unsettled` 带屏障的 `settled_at`），规则 `behind-move` 排在 `blocked` 之后、`detached` 之前，`MOVE_LIMIT_MS` 30 秒。票 39 在 `Behind` 里加 `classifying`、在 `MOVE_WAITS` 里加 `classify` 即可。
- `src/core/model.ts`：`WAIT_FOR` 加 `move`、`landing`、`move-unknown`。`src/core/waits.ts`：`WAITS` 加后两种（各 30 秒 → `failed`），`move` 不在里面（类型 `TimedWait`），`armWait` 对它不挂定时器。
- `src/core/inbound-rows.ts`：`factsOf` 读 `behindMove`（`behindMoveOf` 取按队列顺序最近、还挡着的屏障，`holdOf` 判取值）；`moveTo` 移动 `move = 'pending'` 的行时调 `barrierMoved`，第 5 个参数 `spared` 是不重判的键；`settledAtOf`。
- `src/core/routing.ts`：`barrierMoved`（照 `settleWaits` 的规矩重判等 `move`、`landing`、`move-unknown` 的 `queued`；仍在屏障后面的经 `rewait` 只改等、不发事件；别的经 `placeDecided` 照判断去），`decideAgain` 拆出 `placeDecided`、`momentOf`。
- `src/core/changes.ts`：`withdrawAll` 把整批的键作 `spared` 交给 `moveTo`。`src/core/delivery.ts`：`take` 在目标状态等于原状态（还没回报的 `unknown` 收下 `failed`）时带上原 `settled_at`。
- 测试：新文件 `test/core-barrier.test.ts`（11 条），`core-decide.test.ts` 三行和行序；改了旧测试的期望：`core-classify.test.ts` 里 `/clear` 后面的 `/model` 现在是 `queued`（排在屏障后面），`core-entry.test.ts` 的事实多 `behindMove: null`，`core-waits.test.ts` 钉的 `WAITS` 多两种。
- 规格 §4.3“撤回”、§4.4 屏障一段、“行序”写上实现和测试名。

票里没定、我定的（都写进规格 §4.4 屏障一段的“票 20 定的几处”，[设计]）：前面有几道屏障取最近、还挡着的那道；屏障回报 `dialog` 不算 `landing`、当不再挡；在屏障后面改等不发 `inbound.state`；屏障重排成新尝试时后面的话改等 `move`、`waiting_since` 取此刻；屏障被点“重新发送”回到 `received` 时不再挡、后面的话按“到来”重判（票 39 加 `classifying` 后改等 `classify`，接在同一处 `barrierMoved`：`received` 的斜杠命令移动时也要触发，现在只认 `move = 'pending'` 的行，票 39 要把这个条件放宽）。

给票 21：落定认的“`submitting` 加 `landing`”请写成 `state === 'submitting' || holdOf(barrier, now)?.value === 'landing'`（`src/core/inbound-rows.ts` 的 `holdOf`、`Barrier`），不另写条件。屏障记 `landed` 之后 `isBarrier` 不再认它，`moveTo` 不再为它重判。

没测的：`delivery.cancel`（票 19）撤回屏障时的“不先转 `sent`”只经 `withdrawAll` 的共用路径（停止接管那条）测到，票 19 合进来后同一条路径生效，没有单独的用例；遗忘、解除绑定、变成 `blocked` 撤屏障同理。重启后等 `move` 的行（`restoreWaits` 经 `armWait` 不挂定时器）没有单独的重启用例，`armWait` 的跳过由到来时的 `queueFor` 走到。
