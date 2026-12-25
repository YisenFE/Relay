# 19: 核心：中断 `delivery.cancel`，回合以中断结束时只撤回不是核心中断的

Status: resolved
Blocked by: 17

## 做成什么

回合卡片上的“中断”在核心的那一半（决策票 05）。M6 没有 `render`，验收运行器经 M6 夹具插件的共享模块直接调它（票 36、42、37）。做完之后：

- `delivery.cancel(sessionId, promptId): Promise<Cancelled>`，`Cancelled` 取 `sent`、`ended`、`refused`（带 `Reason`）、`unreachable`（带原因文字）。事务里依次判、都不撤回的各种，都过了才 `withdrawAll(…, 'rejected', { code: 'interrupted' })` 并在 `Parts.cancelled` 记下这个回合是核心中断的，提交；提交之后经 `agent.adapter` 发 `{ op: 'cancel', sessionId, promptId }`，按回答给结果，照规格 §4.3“M6 的改动”第一条及其三个子点。其中“`holding` 不是 `answering`”要票 17 的列。
- 请求类型加 `op: 'cancel'`（带 `promptId`，规格 §6.2）。
- `setState` 带 `ended.interrupted` 时只在 `Parts.cancelled` 里记的不是这个回合时撤回（`src/core/sessions.ts` 的 `turnEnded`）；写进别的 `promptId` 时清掉这条记录（规格 §4.3“回合以中断结束时撤回”、§4.4“事实变化时”的“回合被中断”）。
- 不等 mod 的 `done`（规格 §4.3 同一条“不等 mod 的 `done`”）。

## 依据

- 规格 §4.3“M6 的改动”的 `delivery.cancel`、“回合以中断结束时撤回”、“测试”；§4.4“事实变化时”的“回合被中断”；§4.2“不在核心表里的”；§6.2 `cancel`；§7.5“中断”和“按的人在飞书看到什么”的表；§20 第 27、28 条。
- `docs/plan.md` M6 第 3 条第 2 点；第 6 条核心接缝里 `delivery.cancel` 的各项。
- 决策票 05（含 2026-12-18 的两次更正）、02（实测依据）。

## 在哪里测

核心接缝（brief 第 4 处），核心动作这一层，挂一个回答 `cancel` 的假适配插件：

- 事务里不接受的各一条，都不撤回：没登记 → `ended`；没接管或没绑定 → `refused`；活动为空 → `unreachable`；回合对不上 → `ended`；适配插件不在、没报上、交接中、没有响应 → `unreachable`。
- 提交之后才变的两类：适配插件回 `{ ended: true }` → 撤回了、回 `ended`；回 `{ failed }` 或没有处理函数 → 撤回了、回 `unreachable`。
- 接受：回 `sent`，排着的话当场 `rejected`（`interrupted`），随后同一回合的中断结束事件不再撤回一次（按下之后新来的话留着）。
- Esc 一路照旧：核心没中断的回合以中断结束，照样撤回。
- 写进别的 `promptId` 后记录清掉。

逐条以规格 §4.3“M6 的改动”的“测试”为准。

## 验收

- [x] `delivery.cancel` 的各种回答都有测试，不接受的各种都不撤回。
- [x] 接受时撤回，随后的中断结束事件不重复撤回；Esc 一路照旧撤回。
- [x] 请求类型有 `cancel`。
- [x] 规格 §4.3“M6 的改动”里本票的几条写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 适配插件里的 `abort`（列出、30 秒、`start` 只回一次 `execute`）：票 28。
- `render` 按回答回提示、回合卡片的样子：M7 第 2 条。

## 碰同一批文件

`src/core/model.ts`（票 17、18、20–23）、`src/core/delivery.ts`（票 20、23）、`src/core/sessions.ts`（票 17、21、22）、`src/core/parts.ts`（票 22 删 `tickets`）；`test/core-world.ts`（票 17、18、20–23、39 都往里加）。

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

2026-12-18，实现（票 19 的实现会话）：

- 做了什么：`src/core/cancel.ts` 的 `cancel`（事务里依次判、都过了才 `withdrawAll` 并提交，提交后写 `Parts.cancelled`、经 `spawn.ts` 导出的 `ask` 发 `{ op: 'cancel', sessionId, promptId }`，按回答给 `Cancelled`）；`Delivery.cancel` 转调，`delivery` 令牌加 `cancel`；`model.ts` 加 `Cancelled`、`CancelRequest`（并进 `SessionRequest` 联合），`AdapterAnswer` 加 `{ ended: true }`；`sessions.ts` 的 `setState` 写进别的 `promptId` 时清记录，`turnEnded` 只在记录不是这个回合时撤回；`decide.ts` 的 `takenBack` 只要 `forgotten`、`takenOver`、`bound` 三项（类型放宽，行为不变）。测试在 `packages/bridge/test/core-cancel.test.ts`，`test/core-world.ts` 的假适配插件多一个 `cancel` 选项。
- 票里没定、我定的（都写进了规格 §4.3“M6 的改动”）：`Cancelled` 里 `refused`、`unreachable` 都用 `reason` 字段（前者 `Reason`，后者文字）；`holding` 为空也算不是 `answering`，回 `unreachable`；适配插件对 `cancel` 回 `{ ticket }` 当 `unreachable`；`Parts.cancelled` 在提交之后写；“别的 `promptId`”含空。`AdapterAnswer` 多了一种之后，`resume` 收到意外回答时原因文字改成写出回答本身（`core-spawn.test.ts` 里一条期望跟着改），`newSession` 收到 `{ ended: true }` 同“没给启动凭据”。
- 没测的：真适配插件的 `cancel` 处理函数和 mod 的 `abort`（票 28）；按钮一侧和飞书里的提示（M7）；重启后丢记录、多撤回的那条代价（§20 第 28 条）只是内存丢失的推论，没写测试。
