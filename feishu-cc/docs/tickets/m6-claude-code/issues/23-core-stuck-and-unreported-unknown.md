# 23: 核心：`delivery.stuck` 和事件 `inbound.stuck`，读还没回报的 `unknown` 行

Status: resolved
Blocked by: None

## 做成什么

适配插件要的两样小东西，核心只加读和广播，不加写动作（决策票 08、10）。做完之后：

- `delivery.stuck(commandId)`：核对这是某行的当前尝试、处在 `submitting`，广播 `inbound.stuck`（键、会话、尝试号、已过多久），不落库、不改状态，每条命令只广播一次；规格 §5.4 事件表加 `inbound.stuck` 一行（规格 §4.4“M6 加的行”的“终端还没执行完上一条”、§4.3“M6 的改动”的 `delivery.stuck`）。
- 一个读：一个会话里还没回报的 `unknown` 行（命令 ID、列出的正文 `sendText ?? text`、`createTime`），按排队顺序（规格 §4.3“M6 的改动”的“读还没回报的 `unknown` 行”、§7.2 先确认后执行第 11 条）。改成 `delivered` 照旧走 `delivery.report(命令 ID, { outcome: 'accepted' })`，确认它对还没回报的 `unknown` 可用。
- `packages/bridge/src/core/model.ts` 的 `SessionUpdate.uuid` 注释改成“`committed` 为假时是空串”（规格 §6.1“M6 交出的那一层”末）。

## 依据

- 规格 §4.3“M6 的改动”的 `delivery.stuck`、“读还没回报的 `unknown` 行”、“新事件”；§4.3“票 34 的实现”的 `report`；§4.4“M6 加的行”的“终端还没执行完上一条”；§7.2 先确认后执行第 10、11 条；§5.4；§6.1。
- `docs/plan.md` M6 第 3 条第 4 点的 `delivery.stuck`、第 6 点（读 `unknown` 行）、第 8 点（`SessionUpdate.uuid`）。
- 决策票 08 第 4 项、10 第 7 项。

## 在哪里测

核心接缝（brief 第 4 处），核心动作这一层：

- `stuck`：当前尝试、`submitting` → 一条 `inbound.stuck`，字段齐；同一条再调不再广播；不是当前尝试、不在 `submitting`、不认识的 ID → 不广播、不抛；状态库没有变化。
- 读：只给这个会话还没回报的 `unknown`（回报过 `failed` 的、别的会话的、别的状态的都不给），按排队顺序；对其中一行 `report(accepted)` 后它变 `delivered`、不再被读到。

## 验收

- [x] `delivery.stuck` 和 `inbound.stuck` 有测试；§5.4 有这一行。
- [x] 还没回报的 `unknown` 行的读有测试；`report(accepted)` 把它改成 `delivered`。
- [x] `SessionUpdate.uuid` 的注释改了。
- [x] 规格 §4.3 这两条写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 适配插件按 `running` 计时调 `stuck`：票 27。按转录对账调 `report`：票 32。
- `inbound.stuck` 在飞书里怎么说：M7 第 0 条。

## 碰同一批文件

`src/core/delivery.ts`（票 19、20）、`src/core/model.ts`；`src/host/` 的事件表（票 21 也加一个事件）；`test/core-world.ts`（票 17–22、39 都往里加）。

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

- 2026-12-18 实现（本票的实现会话）：
  - `delivery.stuck(commandId, elapsedMs)` 和 `delivery.unreported(sessionId)` 在 `packages/bridge/src/core/delivery.ts`（`Delivery.stuck`、`Delivery.unreported`），令牌的方法表在 `src/host/contract.ts`；事件 `inbound.stuck` 是 `CoreEvent` 的一种（`src/core/model.ts` 的 `StuckCommand`），宿主的钩子和作用域在 `src/host/hooks.ts`（`observed`、`OBSERVED_AT`，在 session 上），发出在 `src/host/core-events.ts` 的 `postOnSession`。读给的是 `Unreported`（`src/core/model.ts`）：命令 ID、`sendText ?? text`、`createTime`。`SessionUpdate.uuid` 的注释改了。
  - 测试：`packages/bridge/test/core-stuck.test.ts` 五条（stuck 四条、读一条），`test/wiring.test.ts` 的 “inbound.stuck reaches the subscriber …”，`test/dispatch.test.ts` 的钩子清单加了 `inbound.stuck`，观察者夹具多挂这个钩子。测试名写进规格 §4.3“M6 的改动”的两条和 §5.4 的 `inbound.stuck` 一行。
  - 票里没说、我定的（写进规格 §4.3“M6 的改动”的 `delivery.stuck`，[设计]）：签名多一个 `elapsedMs`，“已过多久”由适配插件给，因为核心不存确认的时刻；“每条命令一次”按命令 ID 记在 `Delivery` 的内存里，提交之后才记，所以调用它的事务回滚了不算广播过；新尝试是另一条命令，可再广播一次；重启后丢了记录，可能再广播一次（适配插件重启后也重新计时）。
  - `quality/unmeasured-baseline.json` 加了 `stuck: true,`、`unreported: true,` 两条，理由照同表其余令牌方法。
  - 没测的：没有真适配插件调它们（票 27、32）；`elapsedMs` 不校验，原样转出。`npm run check` 通过；没跑变异。
