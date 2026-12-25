# 39: 核心：排在还没归类完的斜杠命令后面（`classifying`、等 `classify` 和它的 30 秒）

Status: resolved
Blocked by: 18, 20

## 做成什么

`classify` 是异步的：一条斜杠命令在等适配插件归类时还在 `received`，判断的“前面还有”不数 `received`，后来的一句普通的话会先被判成 `sent`、在旧对话里执行（决策票 08 的 2026-12-18 两次更正）。票 20 做了屏障的三种取值和 `moveTo` 的收口；本票在同一个事实、同一处收口上加这一种。做完之后，核心照规格 §4.4“M6 加的行”的“排在换会话后面（屏障）”第二段（“还没归类完的斜杠命令也挡在前面”）做：

- 事实 `behindMove` 加 `classifying`：同一话题里按队列顺序在它前面有一行还在 `received` 的斜杠命令（`kind = 'slash'`）。
- `waiting_for` 加 `classify`：从这句开始等算 30 秒 → `failed`（`timed-out`、`classify`）；重启时 `received` 的重新路由，等它的按落库的 `waiting_since` 接着计时。
- 那一行写下路由结果（离开 `received`）时，同在 `moveTo` 收口（票 20 留的那一处），把这个会话里等 `classify` 的按“到来”重新判断：它成了屏障，重判出来改等 `move`、停表；没成（普通命令、被拒，含 `classify` 出错、超时、适配插件不在转的 `rejected`），就往下判。
- 两者都挡时取屏障的那一种（`unrun`、`landing`、`unsettled`），`classifying` 只在前面没有屏障时取。

## 依据

- 规格 §4.4“M6 加的行”的“排在换会话后面（屏障）”第二段、“行序”、“测试”；§4.4“路由（消息）”表后一段（`classify` 的四种结局，票 18）；§4.3“票 53 的实现”的“写结果前再查”。
- `docs/plan.md` M6 第 3 条第 4 点里 `classifying` 的部分；第 6 条核心接缝里等 `classify` 的各项。
- 决策票 07、08（含 2026-12-18 的两次更正）。

## 在哪里测

核心接缝（brief 第 4 处），测试里挂一个回答 `classify` 的假适配插件（票 18 的写法），能让它晚答或一直不答：

- `core-decide.test.ts`：`classifying` 一条；“前面既有屏障又有还在归类的斜杠命令”取屏障的那一种一条。
- 核心动作这一层：一句普通的话在斜杠命令等 `classify` 时到来，等它归类，是屏障就改等 `move`、不是就转 `sent`；被拒的（`agent-refused`、`intercept-failed`、`agent-absent`）后面的话往下判；那条斜杠命令一直留在 `received`（`route` 抛错）时后面的话 30 秒到点 `failed`（`classify`）；重启后等 `classify` 的按落库的 `waiting_since` 接着计时；一句话前面既有一道还没执行的屏障、又有一条还在等 `classify` 的斜杠命令：它等 `move`，不是 `classify`。

“落定时随屏障挪到 B、在 B 上改等 `classify`”要 `sessions.moved`，在票 21 测。

测试逐条以规格 §4.4“M6 加的行”的“测试”和计划 M6 第 6 条为准。

## 验收

- [x] `core-decide.test.ts` 有 `classifying` 和取哪一种各一条。
- [x] 上面核心动作这一层的用例全有、全过。
- [x] 重判接在票 20 的 `moveTo` 那一处，没有另开一处（评审时看得出）。
- [x] 规格 §4.4 屏障第二段里本票做的写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 屏障的三种取值、确定没执行的收口：票 20。
- 适配插件怎么归类：票 29。落定：票 21。
- M7 的提示（前面那条斜杠命令没能归类完、这句没有执行，附“重新发送”）：M7 第 0 条。

## 碰同一批文件

`src/core/decide.ts`、`test/core-decide.test.ts`（票 17、20 在前）；`src/core/routing.ts`（票 17、18、20 在前，票 21 在后）；`src/core/changes.ts`、`waits.ts`（票 17、20 在前，票 21 在后）；`src/core/model.ts`；`test/core-world.ts`（票 17–23）。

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

### 2026-12-18 实现（票 39）

做了什么：
- `src/core/decide.ts`：`Behind` 加 `classifying`（不带 `since`），`MOVE_WAITS` 加 `classifying: 'classify'`，`CLASSIFY_LIMIT_MS` 30 秒；新的纯函数 `behindOf(barrier, classifying)` 定“两者都挡取屏障”。
- `src/core/model.ts`：`WAIT_FOR` 加 `classify`。`src/core/waits.ts`：`WAITS.classify`（30 秒 → `failed`）。
- `src/core/inbound-rows.ts`：`factsOf` 经 `classifyingBefore`（同一 `thread_id`、队列顺序在前、`state = 'received'`、`kind = 'slash'`）和 `behindOf` 得 `behindMove`；`moveTo` 先读这一行原来的状态，一行斜杠命令离开 `received`（`leftClassifying`）时和屏障一样调 `barrierMoved`。没有另开一处。
- `src/core/routing.ts`：`BARRIER_WAITS` 改名 `BEHIND_WAITS`、加 `classify`，`barrierMoved` 照旧重判；判出来仍等其中一种的经 `rewait` 只改等、不发事件。
- 测试：新文件 `test/core-classifying.test.ts`（10 条），`core-decide.test.ts` 加 `classifying` 一行和 `behindOf` 一条，`core-waits.test.ts` 钉的 `WAITS` 多 `classify`。票 20 留下没测的补在 `test/core-barrier.test.ts`：屏障经中断（`delivery.cancel`）、遗忘、解除绑定、变成 `blocked` 撤回时后面每条只一个 `inbound.state`（四条），等 `move` 的跨重启一条。
- 规格 §4.4 屏障一段后加“票 39 的实现”，票 20 那段的测试名、“行序”的测试名补上。

票里没定、我定的（写进规格“票 39 的实现”）：
- “同一话题”按 `inbound.thread_id` 认；不在话题里的行（主界面）前面没有在归类的斜杠命令。
- 触发条件是“斜杠命令从 `received` 移到任何别的状态”（路由结果、被拒、离线丢弃都算），不只认路由结果那一下：`moveTo` 先读原来的状态，代价是每次移动多一次按主键的读。
- 屏障被点“重新发送”回到 `received`：后面等着的（`move`、`landing`、`move-unknown`）改等 `classify`，从按下那一刻算 30 秒、不发事件（和在屏障后面改等同一规矩）；归类回来是屏障就改回等 `move`、停表。
- “取哪一种”放在纯函数 `behindOf` 里，`core-decide.test.ts` 的那一条测它；判断函数本身只见一个取值。

怎么测的：晚答的 `classify` 用测试手里的 Promise（`Answers`）；“`route` 抛错”用注入一个会抛错的 `decide`（`WorldOptions.decide`）在写路由结果那一下抛；`agent-absent` 用一个拦截插件把斜杠命令压在 `inbound.rewrite` 里，其间停掉它的适配插件。

没测的：落定时随屏障挪到 B、在 B 上改等 `classify`（要 `sessions.moved`，票 21）。真实宿主里适配插件停掉时宿主会告诉核心（`adapterChanged`），那条斜杠命令被拒（`agent-absent`）后重判出来的是“没报上”那一行、等 `report`；测试世界停插件时不告诉核心，所以 `agent-absent` 那条测到的是核心仍当它在跑、后面的话转 `sent` 的情形。
