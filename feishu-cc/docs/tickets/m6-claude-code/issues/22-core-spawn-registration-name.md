# 22: 核心：开会话路径按凭据或会话名认（`Registration.name`），删 `Parts.tickets`

Status: resolved
Blocked by: None

## 做成什么

新开会话的注册怎么对上开会话行，改成按凭据或会话名认，补上两个崩溃窗口（决策票 06）。做完之后，照规格 §4.3“票 37 的实现”和“M6 的改动”的 `Registration.name`：

- `Registration` 多一个可选的 `name`；“第一步”（`sessions.upsert` 带凭据）按凭据或会话名认出还没记下会话的开会话行。
- 删掉 `Parts.tickets`；`spawn` 字段不记实例；`launchAnswered` 只在进度还是 `launching` 时写 `launched`（规格 §4.3“票 37 的实现”的“`spawn` 字段”“新开”“第一步”，§4.4“开会话路径”的“落库”）。
- “问了适配插件、凭据还没落下就崩溃”和“早登记、内存丢了”两个窗口由重启后的那次注册（按会话名）补上，补测试（`docs/plan.md` M6 第 3 条“开会话路径”一点：崩溃窗口那一半现在没构造）。

## 依据

- 规格 §4.3“票 37 的实现”全部、“M6 的改动”的 `Registration.name`；§4.4“开会话路径”；§7.8“对上号”。
- `docs/plan.md` M6 第 3 条“开会话路径”一点。
- 决策票 06。

## 在哪里测

核心接缝（brief 第 4 处），核心动作这一层、`core-spawn.test.ts` 的写法：

- 带凭据的注册认出开会话行（原有用例照过）；不带凭据、带会话名的注册同样认出。
- 崩溃窗口：问了适配插件、凭据还没落下时丢掉核心对象、重开库，之后带会话名的注册认出那一行，绑定写下、第一句话照常；早登记、内存丢了的同样。
- `launchAnswered` 在进度已过 `launching` 时不回写 `launched`。
- 会话名对不上、凭据对不上的注册不认领任何开会话行。

## 验收

- [x] `Registration.name` 和按名认出有测试；`Parts.tickets` 删了、没有用处剩下。
- [x] 两个崩溃窗口各有测试。
- [x] `launchAnswered` 的守卫有测试；`spawn` 字段里没有实例。
- [x] 规格 §4.3“票 37 的实现”里本票改的几条写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 适配插件读 `state.json` 的 `name` 填进注册、调 `claude --bg`：票 30。

## 碰同一批文件

`src/core/spawn.ts`、`inbound.ts` 的 `claimSpawn` 附近（只有本票）；`src/core/parts.ts`（票 19 加 `cancelled`）；`src/core/sessions.ts`（票 17、19、21）；`src/core/model.ts`；`test/core-world.ts`（票 17–21、23、39 都往里加）。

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

### 2026-12-18 实现（票 22）

做了什么：`src/core/spawn.ts` 的 `ticketRegistered` 改成 `spawnRegistered`，`sessions.upsert` 每次注册都调它，按凭据或会话名在 SQL 里找 `session_id` 为空的开会话行；`Parts.tickets` 和 `core.ts` 里建它的那一行删了，没有别处用；`launchAnswered` 在进度不是 `launching` 时什么都不动。测试都在 `packages/bridge/test/core-spawn.test.ts`：

- 按名认出：“a background session registering with the name it was started with and no ticket is recognised as by its ticket”；对不上的不认、已记下会话的不再认：“a registration whose name and ticket are both no waiting message’s recognises nothing; a name once its session is recorded, neither”；回滚的不认：“a registration by name in a transaction that rolls back recognises nothing; its answer coming after, neither”；“重新发送”后旧名字不认：原有的那条改名为 “"重新发送" on a message whose session never registered starts another; the earlier ticket and name are no longer recognised”，两次旧尝试的名字都试了。
- 崩溃窗口一（问了、凭据没落下）：“restart after the adapter was asked and before its ticket was recorded: the registration by name recognises the message; bound, sent”。窗口二（早登记、内存丢了）：“an early registration with no name yet, then a restart: the registration after it, by name, recognises the message”。
- `launchAnswered` 的守卫：“the session registers by name before the adapter’s answer: it arrives at once; the answer then leaves its progress, and a failure its state”。手动变异（门槛外）：去掉守卫这条失败；SQL 去掉 `session_id IS NULL` 两条失败。
- `spawn` 字段没有实例：原有的 “claimSpawn registers spawn:<card>, …” 比对整个字段，六项，没有改代码（M4 本来就没记）。
- 删掉的两条：“the session registers before the adapter’s answer with its ticket arrives: recognised when the answer comes”（`Parts.tickets` 的行为，删了）换成上面守卫那条；“an early registration rolled back is not remembered: …”换成按名回滚那条。

票里没定、我定的（写进规格 §4.3“票 37 的实现”的“第一步”，标 [设计] 或带测试的 [已测试]）：

1. `Registration.name` 不另加字段：`Registration` 本来就有 `name: string | null`（写进 `sessions.name`），用 `--name` 起的会话的名字就是会话名，适配插件填这一处。票 30 照此填。
2. 按名认时核心不看 `kind`（终端会话名字撞上属于规格已写的“代价”）。
3. 进度已过 `launching` 时，回答是立即失败也不动这一行（会话已经登记上来）；回答带的凭据也不补记。
4. 为了不让 mutation 基线里 `launchAnswered` 那条 `?.` 的条目失效，原来那一行原样留着，守卫另起一行。

没测的：适配插件读 `state.json` 填名字（票 30）；mod 注册那一刻 `state.json` 是否已有 `name`（规格 §21 V24，M6 验收）。mutation 没跑（主会话在集成分支上跑）；`spawnRegistered` 里 `row.spawn !== null` 改成 `true` 大概会存活（SQL 已用 `json_valid(spawn)` 筛过，等价），原来 `ticketRegistered` 也是这样写的、基线里没有它的条目。
