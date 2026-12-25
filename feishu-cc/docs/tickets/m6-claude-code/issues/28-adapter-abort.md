# 28: 适配插件：中断（`op: 'cancel'` 和 mod 的 `abort`）

Status: resolved
Blocked by: 19, 27

## 做成什么

中断在适配插件的那一半（决策票 05）：核心经 `delivery.cancel` 判过、撤回过之后发 `{ op: 'cancel', sessionId, promptId }`（票 19），适配插件把它变成 mod 的 `abort` 命令。做完之后，照规格 §7.5“适配插件里的 `abort`”逐条：

- ID 是 `abort:<randomUUID>`；`start`、`done`、`unfinished` 的处理先按前缀分流，`abort:` 开头的自己处理、从不交给 `delivery`，不认识的 `abort:` ID 也回 200。
- `cancel` 的处理函数：交接中、没有已注册的持有者、持有者被判没有响应 → `{ failed }`；当前回合的 `promptId` 不是请求里的 → `{ ended: true }`；否则记一条（带 `turnId`、持有者、时刻、`confirmed`），重查挂着的轮询，回 `true`；同一 `turnId` 已有没了结的不另记。
- 列出：和可列的命令一起列给持有者、放在最前面；在等人操作时照列；交接中什么都不列；从记下起过了 30 秒就不再列（在列的那一刻判，不挂定时器）。
- `start` 回 `execute` 的条件同规则 5，回之前记 `confirmed`；其余一律 `void`、不带 `again`、就此作废。`done`、`unfinished` 的 `aborted`、`stale` 都去掉这一条，`stale` 另记日志 `claude-code.abort-stale`（命令 ID、`turnId`；规格 §7.5“适配插件里的 `abort`”）；对账时没列的 abort 也去掉、不重排。当前回合不再是这个 `turnId`、另一个成员成了持有者时也丢掉。只放内存。

## 依据

- 规格 §7.5“中断”“适配插件里的 `abort`”“撤回的时机”“终端按 Esc”“按的人在飞书看到什么”；§4.2“不在核心表里的”；§20 第 27、28 条。
- 协议规则 5、6、7、8（票 13 改写后的）、1。
- `docs/plan.md` M6 第 5 条第 2 点。
- 决策票 05、02。

## 在哪里测

适配插件的逻辑（brief 第 1 处），假端口、假时钟、真核心（`delivery.cancel` 从核心一侧调进来，走真的 `agent.adapter`）：

- `cancel` 的三种回答各一条；同一 `turnId` 重复不另记。
- 列出：最前面；等人操作时照列；交接中不列；30 秒后不再列。
- `start`：持有者最新实例 → `execute` 一次，再问 → `void`；旧实例、换了持有者 → `void` 且不重排。
- `done` 的 `aborted`、`stale`，`unfinished` 里的和没列的，不认识的 `abort:` ID：都回 200、都去掉、核心的 `delivery` 一次也没被调；`stale` 记一条 `claude-code.abort-stale`，`aborted` 不记。
- 丢掉：`turn.start`、`turn.complete`、快照换了当前回合；另一个成员成了持有者。
- 端到端在核心接缝上：`delivery.cancel` 回 `sent`，排着的话 `rejected`（`interrupted`），随后 `turn.complete`（`aborted`）不重复撤回。

## 验收

- [x] 上面每条有测试、全过；`abort:` 开头的 ID 从不进 `delivery`。
- [x] 规格 §7.5“适配插件里的 `abort`”写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 核心的 `delivery.cancel`：票 19。
- 按钮、提示、回合卡片：M7 第 2 条。

## 碰同一批文件

票 26 的 `start`、`done`、对账处理（前缀分流处）、票 26 的轮询（列出）、票 25 的 `agent.adapter` 分派处（加 `cancel`）、`plugin.ts` 挂载、测试世界。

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

2026-12-19，实现（分支 `worktree-agent-a4ad5d50c784a79c1`）：

- 做了什么：加 `packages/bridge/src/plugins/claude-code/abort.ts`（`agent.adapter` 的 `cancel` 函数和这一代的 `Aborts`：记、列、确认、结果、对账、丢掉）。共享文件只动了几行：`adapter.ts`（`OPS` 加 `cancel`）、`generation.ts`（字段 `aborts`，`change` 结尾在 `Polls.settle` 之前调 `Aborts.settle`）、`events.ts`（读当前回合的 `Events.running`）、`poll.ts`（`silent` 改成公开，持有者的答案把 abort 放在最前面）、`start.ts`（开头按 `isAbort` 分流，票 26 留的）、`done.ts`（abort 交给 `Aborts.done`）、`register.ts`（核心对账之后 `Aborts.reconcile`，被取代的实例也调）。测试 `packages/bridge/test/claude-code-abort.test.ts` 12 个；测试名写进规格 §7.5“适配插件里的 `abort`”末尾的“票 28 的实现”。
- 改了已有测试：`claude-code-plugin.test.ts` 里“an op with no function yet answers nothing”那条：插件自己的 `op` 现在都有函数了，改成只测“另一个 agent 的键没人接”（测试名跟着改）。
- 本票替票里没定的事定了（都写进规格 §7.5“票 28 定的几处”，标 [设计]）：
  1. 丢掉收在一处：每个改成员的事务结尾 `Aborts.settle`，持有者的最新实例不再是记下的那个、或当前回合不再是那个 `turnId` 就去掉；交接开始、持有者进程重载也一并去掉（比票里的“另一个成员成了持有者”早一步，看不出差别，理由见规格）。
  2. `start` 回 `execute` 的条件：没人确认过、会话持有者的最新实例正是问的实例（经第 1 条就是记下的那个）。
  3. abort 的任何结果都去掉这一条、不交给核心；只有 `stale` 记 `claude-code.abort-stale`，这一条已去掉或不认识时 `turnId` 记 `null`（`turn.complete` 多半先到，只记认得的会漏掉大半）。
  4. `{ failed }` 的原因文字两种（没有已注册的持有者或在交接中；持有者没有响应），只进核心的 `unreachable` 原因。
  5. 同一 `turnId` 不另记按“同一会话、同一 `turnId`”比。
- 证明：`npm run check` 通过。先写的测试，接上之前 12 个都按预期失败（`cancel` 没有函数，核心拿到 `undefined`）。门槛外手动做了 23 个变异（列出的条件和 30 秒边界、`settle` 的两个条件、`start` 的两个条件和作废、`done` 的去掉和 `stale` 判断、`reconcile` 的三个条件和 `isAbort` 过滤、`cancel` 的没有响应、重复和跨会话、列出的顺序、被取代实例的对账、`settle` 的调用），先活下来 4 个：`done` 只对 `aborted` 不记（补了 `failed` 不记的断言）、`reconcile` 不比实例、不比 `confirmed`（补了断言）、`else listed.add` 等价（改写掉）；再跑都杀掉。mutator 没跑（主会话在集成分支上跑）。
- 没测的：桥接程序重启或换代后丢掉 abort（§20 第 27 条，只在内存，推论）；持有者在 `start` 那次事务里才被看出进程结束之外的其他“事务中途换了持有者”时序；在一次事务抛错、成员从存储重建（存着的持有者变成“选中、未注册”）之后 abort 被丢掉，没构造；没跑真的 Claude Code 和 mod（本票不需要）。abort 只在被丢掉时删，持有者进程结束而会话一直没人持有时，那条留在内存里直到这一代结束（每次按按钮最多一条）。
