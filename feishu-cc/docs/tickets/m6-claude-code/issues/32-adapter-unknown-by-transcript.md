# 32: 适配插件：按转录把 `unknown` 改成 `delivered`

Status: resolved
Blocked by: 23, 26, 31

## 做成什么

`unknown` 的送达命令，跟着的转录里出现了它，就改成 `delivered`（决策票 10 第 7 项）。做完之后，照规格 §7.2“先确认、后执行”第 11 条：

- 跟随交出一条开启回合、`origin` 是 mod 提交的用户条目时，经核心的读（票 23）取这个会话还没回报的 `unknown` 行，按排队顺序找第一行正文逐字相同（`message.content` 等于列出的 `sendText ?? text`）、条目的 `sentAtMs` 不早于这一行的 `createTime`、还没对应过别的命令的，对它调 `delivery.report(命令 ID, { outcome: 'accepted' })`；同一条目只对一行。
- 只在跟着的会话里做（接管中）；停止接管之后才出现的条目不对账。

## 依据

- 规格 §7.2“先确认、后执行”第 6、11 条；§4.3“M6 的改动”的“读还没回报的 `unknown` 行”、“票 34 的实现”的 `report`；§7.4 第 4 条（来源）。
- `docs/plan.md` M6 第 1 条第 11 点。
- 决策票 10 第 7 项；实测 `docs/research/m6-transcript.md` 第 4 节（正文逐字相同）。

## 在哪里测

适配插件的逻辑（brief 第 1 处），真核心、假的跟随端口：

- 一行 `unknown`、转录里出现同正文的 mod 条目 → 变 `delivered`。
- 正文不同、来源是终端、`sentAtMs` 早于 `createTime`、回报过 `failed` 的 `unknown`，都不改。
- 两行同正文都 `unknown`、转录只出现一条 → 只改较早那行；再出现一条 → 改另一行。
- 没接管的会话不对账。

只对真的跑的契约用例“`unknown` 按转录改成 `delivered`”在票 41。

## 验收

- [x] 上面几条有测试、全过。
- [x] 规格 §7.2 第 11 条写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 核心的读：票 23。话题里的提示随 `inbound.state` 更新：M7。

## 碰同一批文件

票 31 的跟随（交出条目处）；测试世界。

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

2026-12-19，实现（分支 `worktree-agent-a7224f84c6cb3e5dc`，本地提交）：

- 做了什么：新文件 `packages/bridge/src/plugins/claude-code/delivered.ts`（`Delivered`：`handed`、`changed`、`forget`，在一个核心事务里读 `delivery.unreported`、按排队顺序 `report(id, accepted)`）；测试 `packages/bridge/test/claude-code-delivered.test.ts` 6 条（票里列的四类各有，另加“先到的条目”“已被别的命令认领的条目不留”“开跟时从同步进度交出的条目算、之前的不算”）。共享文件只动几行：`follow.ts`（`Followers` 持有一个 `Delivered`，`close` 时 `forget`，新方法 `stateChanged`；`SessionTranscript` 构造多收它、`handOver` 每交一条更新给它看）、`plugin.ts`（`inbound.state` 多调一行 `followers.stateChanged`，文件头的目录说明加一句）。`transcript.ts`：开启回合的用户 `message_chunk` 的 `content` 加 `sentAtMs`（条目原值，没有为 `null`），`isEntry` 导出给 `delivered.ts` 用；`claude-code-transcript.test.ts` 三处期望跟着加 `sentAtMs`，并钉住 mod 提交的条目带数字的 `sentAtMs`。规格 §7.2“先确认、后执行”第 11 条标 [已测试]、补“实现”一段和测试名；§6.1“M6 交出的那一层”的 `content` 加 `sentAtMs`。
- 本票替票里没定的事定了（写进规格第 11 条的“实现”，标 [设计]）：
  1. **条目和行谁先谁后都对上**，不只在交出条目那一刻对。原因：V19 的情形里，挂起的提交在回合结束时进会话，mod 的重载也在那时放行，新实例注册让旧实例的行转 `unknown`，和条目写进转录先后不定；票里的做法（交出条目时读 `unknown` 行）在条目先到时永远对不上，而这正是第 11 条要救的主要情形 [推断，没用真 Claude Code 量过先后]。做法：没对上的条目留在内存里，这个会话每有一次 `inbound.state` 再对一遍；这个会话里没有 `submitting`、正文相同、`createTime` 不晚于它的行时就丢掉（限住内存，也让经 `done` 正常回报的那句的条目不去错配后来同正文的一句）。没有改任何记录过的决定，只是让第 11 条第一句说的“转录里出现了它就改”在两种先后下都成立；主会话若认为该按票面只做一个方向，删 `Delivered.changed` 那一支和 `Followers.stateChanged` 即可。
  2. 只算跟随交出的条目；开跟时文件里同步进度之前的不算（M6 没人推同步进度，所以开跟时文件里已有的都不算）。停跟一个会话就忘掉为它留着的条目。
  3. 正文比的是交出的 `text`（`userText`），mod 提交的 `message.content` 是字符串，两者相同 [已测试，实测第 4 节]；`content` 是数组的条目不会是 mod 提交的。
- 证明：先写测试，对没有实现的代码 3 条失败（应改成 `delivered` 的那几条，`actual: ['unknown', undefined]`）。`npm run check` 通过。门槛外手动变异 13 个，全被 `claude-code-delivered.test.ts` 杀掉：`>=` 改 `>`、去掉正文比较、去掉 `source` 判断、不从候选里去掉已对上的行、不按 `submitting` 丢条目（全留）、按队列全部而不只 `submitting` 留、`forget` 不删、`changed` 不再对、`handOver` 不交给它、`settle` 一律删、取最后一行而不是最早一行、`plugin.ts` 不调 `stateChanged`、回报成 `ran`。mutator 没跑（主会话在集成分支上跑）；`changed` 里 `sessionId ?? ''`、`settle` 里空表删与不删、`submittedOf` 的 `typeof` 判断可能留下等价变异体。
- 没测的：真 Claude Code 里条目和 `lost` 的先后（上面第 1 条的推断）；只对真的跑的契约用例在票 41；话题里的提示随 `inbound.state` 更新归 M7。
