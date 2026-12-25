# 17: 核心：持有者答不答（`sessions.setHolding`），“交接中”“终端没有响应”两行，重新排队的 `inbound.requeued`

Status: resolved
Blocked by: None

## 做成什么

“排不排队”在 M6 加的四行里的两行，事实由适配插件经一个新动作报给核心（决策票 08）。做完之后，核心照规格 §4.4“M6 加的行”的“持有者答不答”“交接中”“终端没有响应”三条和“行序”里这两行的位置做，逐条不在这里重抄：

- 动作 `sessions.setHolding(sessionId, holding)`（`answering`、`handover`、`silent`），值变了才写、才改 `holding_since`；`setup()` 里报的照“没报上”同一规矩推到宿主说适配插件在运行时再处置（票 54）。
- 新迁移加 `sessions.holding`、`holding_since` 两列和 `inbound.requeued` 一列（规格 §4.2 `sessions`、`inbound` 两行）：本票的迁移是版本 6，即 `MIGRATIONS`（`packages/bridge/src/core/migrations.ts`，现有五项）末尾加一项；票 18 的 `inbound.move` 是版本 7，排在它后面（两张票并行，合并时照这个顺序排）。`holding` 两列在建核心时清空，`liveness` 转 `detached`、`blocked` 时同一事务里清空。
- `inbound.requeued`（0/1，CHECK，默认 0）：`src/core/inbound-rows.ts` 的 `newAttempt` 清成 0；`src/core/routing.ts` 的 `requeue`（在原来的位置重新排队）写 1；会话变成 `detached` 时转回 `queued` 的 `sent`（尝试不变）同一事务里也写 1；这样的 `queued` 的当前尝试被问、换新尝试留在 `queued`（`src/core/delivery.ts` 的 `listedBefore`，它也调 `newAttempt`）时同样写 1，不被清掉。`src/core/routing.ts` 的 `settleWaits` 对这一列为 1 的行按“重新排队”判（`moment` 取重新排队，跳过“在等人操作”那一行），其余按“到来”；不只在回到 `answering` 时，等任何事落定时都一样（规格 §4.2 `inbound` 一行、§4.3“变成 detached”、§4.4“交接中”末尾）。这样交接中被问错了人重排的、续接前已交出过的，新持有者注册时开着选择框也照样转 `sent`，和用户 2026-12-09 定的“终端开着选择框时已列出的不撤回”（需求 §7）一致。
- 判断的事实多 `holding`、`holding_since`；`waiting_for` 加 `handover`、`silent`；新原因 `{ code: 'not-answering' }`；`timed-out` 的 `waitingFor` 多 `handover`、`silent`（规格 §4.3“M6 的改动”的“新原因”）。
- 进入 `handover` 时 `sent` 和等 `handover`、`silent` 的 `queued` 一起从此刻算 30 秒；判定 `silent` 之前交出的和之后 30 秒内到来的同一时刻到点，过了这个点才到的当场 `failed`（`not-answering`）；变回 `answering` 时等 `handover`、`silent` 的一起重判（经 `settleWaits`：`requeued` 为 1 的按重新排队那一刻，其余按到来）；交接中、没有响应时转 `detached`、`blocked`，等这两种的也重判；重启后 `setup()` 报 `handover` 的情形。
- 问错了人重新排队的（规格 §4.3“`confirm` 回 `void` 的各格”）走同一对列，30 秒照旧从头算（决策票 04 第 4 项）。

## 依据

- 规格 §4.2 `sessions` 一行（`holding`、`holding_since`）、`inbound` 一行（`requeued`）；§4.3“票 34 的实现”的“重新排队”、“变成 detached”、“判断”的 `moment`；§4.3“M6 的改动”的 `setHolding`、新原因；§4.4“排不排队”表的“交接中”“终端没有响应”两行、表后“终端没有响应怎么知道”、“M6 加的行”的前三条和“行序”、“测试”；§7.2“持有者没有响应”。
- `docs/plan.md` M6 第 3 条第 4 点里 `holding` 的部分；第 6 条“核心接缝”里交接、没有响应的各项。
- 决策票 08（含 2026-12-18 的两次更正）；需求 §7 2026-12-06“飞书发来的话什么时候排队”第三条。

## 在哪里测

核心接缝（brief 第 4 处），`packages/bridge/test/core-world.ts` 的写法，真 SQLite、假时钟：

- `packages/bridge/test/core-decide.test.ts`：交接中、没有响应各一行，加行序一条（这两行在 `detached` 后、“在等人操作”前）。
- 核心动作这一层：交接和没有响应的进入、恢复、30 秒到点各一条；重启后 `setup()` 报 `handover`；没有响应、重启、报 `handover`、终端回来报 `answering`，等着的 `sent` 和等过 `silent` 的 `queued` 都照常执行、其间的 30 秒从报 `handover` 那一刻算；没有响应、开始交接、再回 `answering`，两种一起重判；判定之后到来的和判定前交出的同时到点；过了判定 30 秒才到的当场 `failed`（`not-answering`）；交接中、没有响应时转 `detached`、`blocked` 的重判；迁移的 CHECK（每个取值插得进、别的被拒）。
- 重新排队的（`requeued`）：交接开始之后旧持有者为一句 `sent` 问 `start`、被重排成 `queued` 等 `handover`，新持有者注册时快照说 `waiting`：这句照样转 `sent`、没有 `rejected` 的 `inbound.state`，同一时刻交接中新到来的一句照“在等人操作”被拒；会话变成 `detached`，已交出的 `sent` 转回 `queued`（`requeued` 为 1），续接后新持有者注册时快照说 `waiting`：这几句照样转 `sent`、不被拒；转回 `queued` 之后旧尝试被问（`listedBefore` 换新尝试）的仍是 1、续接后照样不被拒；不经 `requeue` 的新尝试（“重新发送”）把 `requeued` 清回 0、之后按到来判；迁移给已有的行默认 0。

逐条以规格 §4.4“M6 加的行”的“测试”和计划 M6 第 6 条为准。

## 验收

- [x] `sessions.setHolding` 和三列的迁移（版本 6）有测试；`holding` 两列在建核心时、转 `detached`、`blocked` 时清空。
- [x] `requeued` 由 `newAttempt` 清、`requeue` 和转 `detached` 写，`settleWaits` 按它分“重新排队”“到来”，上面两条“新持有者快照说 `waiting`”的用例过。
- [x] `core-decide.test.ts` 有交接中、没有响应两行各一条，行序一条。
- [x] 上面“在哪里测”的核心接缝用例全有、全过。
- [x] 规格 §4.2、§4.3“变成 detached”、§4.4“M6 加的行”里本票做的说法写上测试名（判断仍标 [推断] 的照留）。
- [x] `npm run check` 通过。

## 不在这张票里

- 适配插件什么时候报 `answering`、`handover`、`silent`（10 秒没有轮询）：票 26。
- 用 `sessions/<pid>.json` 认出持有者已在别的会话上：不做（`packages/mod/docs/limits.md` 第 1 条）。
- 屏障那一行：票 20、39；`delivery.stuck`：票 23。

## 碰同一批文件

`src/core/model.ts`（票 18–23 都改）、`src/core/migrations.ts`（票 18，版本 7）、`src/core/decide.ts` 和 `test/core-decide.test.ts`（票 20、39，在后）、`src/core/sessions.ts`、`changes.ts`、`waits.ts`（票 19、20、21 在后）、`src/core/inbound-rows.ts`（票 18、20、21）、`src/core/routing.ts`（`requeue`、`settleWaits`；票 18、20、21、39）、`test/core-world.ts`（票 18–23、39 都往里加）。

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

2026-12-18，实现（分支 `worktree-agent-a4b7d39690ac0c599`）：

- 做了什么：迁移版本 6（`src/core/migrations.ts` 的 `addHoldingRequeued`）加 `sessions.holding`、`holding_since`、`inbound.requeued`；`sessions.setHolding`（`src/core/sessions.ts`）和它的处置 `holdingReported`、`holdOn`（`src/core/changes.ts`）；判断加 `handover`、`silent` 两行，排在 `detached` 后、`waiting` 前（`src/core/decide.ts`），`WAITS` 加两种各 30 秒；新原因 `not-answering`；建核心时、转 `detached`、`blocked` 时清空 `holding` 两列；`requeued` 由 `newAttempt` 清、`requeue`、转 `detached`、`listedBefore` 写 1，`settleWaits` 按它取 `moment`。测试在 `test/core-holding.test.ts`（新）、`core-decide.test.ts`、`core.test.ts`；`core-entry`、`core-tables`、`core-waits`、`dispatch` 几个测试只随新字段改了期望值。
- 票里没定、我定的（都写进了规格 §4.2、§4.4“M6 加的行”，标 [设计]）：
  1. 判断的事实 `holding` 取 `{ value, since }`，另加 `now`；`queued` 的去向可带 `since`，`silent` 一行据此把 `waiting_since` 定为判定时刻。正好 30 秒那一刻到来的算“过了”，当场 `failed`（`not-answering`），和定时器到点同一刻。
  2. `setup()` 里报的推到 `Core.adapterChanged(agent, true)`：那时对这个 agent 所有 `holding` 不为空的会话照“值变了”再处置一遍（`handover` 从那一刻起算，`silent` 仍从 `holding_since` 起算）。不另记哪些是 `setup()` 里报的；代价是适配插件被故障边界重试时，交接中的话的 30 秒从再起来那一刻重算一次。
  3. 进入交接、没有响应时改等的 `sent` 只取不等什么的和已在等 `handover`、`silent` 的；等 `report` 的不动。
  4. `requeued` 不随 `inbound.get` 交出（`Inbound` 不加字段），只有核心读（`wasRequeued`）；`Session` 多交出 `holding`、`holdingSince`。`setHolding` 不发事件、不看 `liveness`。
  5. `src/host/contract.ts` 的 `sessions` 令牌加 `setHolding`；它在顶层常量里，照同文件别的方法在 `quality/unmeasured-baseline.json` 加了一条。
- 没测的：变异没跑（主会话在集成分支上跑）；适配插件什么时候报这三种值是票 26 的事，这里只用假适配插件直接调动作。
