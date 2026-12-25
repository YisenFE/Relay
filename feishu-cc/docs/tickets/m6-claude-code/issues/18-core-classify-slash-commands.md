# 18: 核心：路由时经 `classify` 归类斜杠命令，`inbound.move` 列

Status: resolved
Blocked by: None

## 做成什么

斜杠命令在路由时问一次适配插件怎么归类（决策票 07）。核心不认命令名，只按回答处置。做完之后：

- `agent.adapter` 多 `op: 'classify'`：`packages/bridge/src/core/model.ts` 的请求类型加它（`sessionId` 可空，开会话路径按要开的 agent 问，规格 §6.2 草图的签名），回 `{ refuse: 原因 }` 或 `{ movesSession: 布尔 }`。
- 斜杠命令过了 `inbound.rewrite`、`inbound.veto` 之后、写下去向的那个事务之前问一次，四种结局照规格 §4.4“路由（消息）”表后一段：`refuse` → `rejected`、原因 `{ code: 'agent-refused', text }`、不附“重新发送”；`movesSession` 为真 → 这一行记 `move = 'pending'`；出错、超时（10 秒）、被中止 → `rejected`、`intercept-failed`、附“重新发送”；没有处理函数回答 → `rejected`、新原因 `{ code: 'agent-absent' }`、附“重新发送”。普通的话不问；`catchup` 的照旧 `discarded`。“重新发送”重路由时重问、重写 `move`。
- 新迁移加 `inbound.move` 列（`pending`、`landed`、空，CHECK；规格 §4.2 `inbound` 一行）：本票的迁移是版本 7，排在票 17 的版本 6 后面（`MIGRATIONS` 现有五项；两张票并行，合并时照这个顺序排）。重新排队的 `inbound.requeued` 不在本票，在票 17 的版本 6。
- 规格 §5.4 事件表里 `agent.adapter` 一行、§11.4 `rejected` 一行照改。

## 依据

- 规格 §4.4“路由（消息）”表和表后一段；§4.3“M6 的改动”的“斜杠命令的归类”“新原因”“`agent.adapter` 多两种 `op`”；§4.2 `inbound` 的 `move`；§6.2 `classify`；§7.5“谁认这些命令”；§11.4；§5.4 `agent.adapter`。
- `docs/plan.md` M6 第 3 条第 3 点。
- 决策票 07（含 2026-12-18 更正）。

## 在哪里测

核心接缝（brief 第 4 处），核心动作这一层、真 SQLite、假时钟，测试里挂一个回答 `classify` 的假适配插件（照 M4 核心接缝里调 `agent.adapter` 的写法）：

- `refuse` → `rejected`（`agent-refused`，文字原样，提示不附“重新发送”）。
- `movesSession: true` → 这一行 `move = 'pending'`，照常判断去向；`false` → `move` 为空。
- 处理函数抛错、10 秒不回、被中止 → `rejected`（`intercept-failed`，附“重新发送”）。
- 没有处理函数（适配插件不在）→ `rejected`（`agent-absent`，附“重新发送”）。
- 普通的话不调 `classify`；“重新发送”重问一次、重写 `move`。
- 迁移：`move` 的 CHECK 逐个取值插过。

## 验收

- [x] 请求类型有 `classify`；路由按上面四种结局处置，各有测试。
- [x] `inbound.move` 的迁移（版本 7）有测试；`movesSession` 写 `pending`。
- [x] 普通的话不问；“重新发送”重问。
- [x] 规格 §4.4 表后一段、§4.3 归类一条、§11.4、§5.4 本票做的写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 屏障后面的话怎么等（`behindMove`）：票 20；等 `classify` 的那一种：票 39。
- 落定：票 21。
- 适配插件里判哪些拒、哪些换会话的纯函数和原因文字：票 29。
- 原因码在飞书里怎么说：M7 第 0 条。

## 碰同一批文件

`src/core/model.ts`（票 17、19–23）、`src/core/migrations.ts`（票 17，版本 6 在前）、`src/core/routing.ts`（票 17、20、21、39）、`src/core/inbound-rows.ts`（票 17、20、21）、`test/core-world.ts`（票 17、19–23、39 都往里加）。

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

2026-12-18，实现（分支 `worktree-agent-abfb3f655ec576f14`，基于 `feishu-cc-m6` 9b0cb62）：

- 做了什么：`src/core/model.ts` 加 `ClassifyRequest`（`AdapterRequest` 多一种）、`AdapterAnswer` 多 `{ refuse }`、`{ movesSession }`，`Reason` 多 `agent-refused`、`agent-absent`，`intercept-failed` 的 `hook` 多 `agent.adapter`（类型 `Intercepting`）；`src/core/routing.ts` 的 `classify`、`askClassify`、`sortedBy` 在拦截之后、写去向的事务之前问一次，话题里的话和开会话路径（`routeNew`，按 `spawn.agent`、`sessionId` 为空）都走；`src/core/migrations.ts` 的 `addMove`（版本 7）；`src/core/inbound-rows.ts` 读回两种新原因；`src/core/delivery.ts` 的 `resendable` 不收 `agent-refused`；`src/core/spawn.ts` 的 `startSpawn` 多收一组列（写 `move`），`newSession` 按 `ticket` 判（`AdapterAnswer` 变宽后的类型收窄，行为不变）。
- 测试：`packages/bridge/test/core-classify.test.ts`（11 条），`packages/bridge/test/core.test.ts` 的版本 7 三条；`test/core-world.ts` 的假适配插件多 `classify` 选项（默认 `{ movesSession: false }`）和 `classified` 记录，只动了这几处。
- 票里没定、我定的（写进规格 §4.4 表后“票 18 的实现”和 §4.2 `move`）：问的 `text` 是拦截改写后的那句；答的既不是 `refuse` 也不是 `movesSession` 当成出错（`intercept-failed`，文字写明答了什么）；日志事件 `inbound.classify-failed`；拒绝、出错、不在都把 `move` 写空，归类之前就了结的尝试不改 `move`（这些行不在队列里、`confirmed_by` 已清，票 20、21 不会认）；`Inbound` 不交出 `move`；核心的 `delivery.resend` 对 `agent-refused` 回 `changed`。
- 没测的：会话没登记、查不到 agent 时记 `agent-absent` 那一支（防御，走不到）。
- 给合并：`inbound-rows.ts` 的 `BARE_REASONS`、`TEXT_REASONS` 被格式化成一行一项，票 19、23 也加原因的话按项合并；`MIGRATIONS` 第 7 项是 `addMove`。

