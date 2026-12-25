# 33: 适配插件：进程换会话时调 `sessions.moved`（成员留实例标识串）

Status: resolved
Blocked by: 21, 26, 29

## 做成什么

落定在适配插件的那一半（决策票 08、09）：认出一个进程从会话 A 进了会话 B，告诉核心。核心认不认落定是票 21 的事，适配插件不必知道屏障。做完之后：

- 成员记录留着这个进程在这个会话上注册过的全部实例标识，不只最新的；这个成员去掉时一起去掉（规格 §7.2“状态库”的“形状”最后一段）。改在 `members.ts`。
- 注册的事务里认出“这个进程原在 A，这次注册 B”（规则 10）时，在 `upsert(B)`、`setLiveness(B)` 之后调 `sessions.moved({ from: A, to: B, instances })`，`instances` 是这个进程在 A 上用过的全部实例标识（含这次注册的）（规格 §4.4“M6 加的行”的“屏障落定”，§4.3“M6 的改动”的 `sessions.moved`）。
- 手打的换会话同样调（核心只广播 `session.moved`）。
- 先后（2026-12-18 主会话定，规格 §4.4“屏障落定”、§7.2“形状”）：mod 重载之后新实例的一次注册，既取代了旧实例（规则 16：旧实例确认过、没回报的命令转 `unknown`，即调 `delivery.lost`），又注册了 B（规则 10）时，同一事务里先调 `sessions.moved`、后调 `delivery.lost`。理由：这时屏障还在 `submitting`、由这个进程的一个实例确认，这个进程注册了 B，正是落定认的那一组；先 `lost` 的话屏障先转 `unknown`、落定不认，一条已经执行了的 `/clear` 就成了失败（后面的话 30 秒后 `failed`、话题不跟）。

## 依据

- 规格 §4.4“M6 加的行”的“屏障落定”；§4.3“M6 的改动”的 `sessions.moved`；§7.2“状态库”；§9.7 第 2 步。
- 协议规则 1、7、10、16。
- `docs/plan.md` M6 第 1 条第 10 点。
- 决策票 08、09（含 2026-12-18 设计评审的更正：按进程、不按实例）。

## 在哪里测

适配插件的逻辑（brief 第 1 处），真核心：

- 进程在 A 注册、mod 重载换实例再注册 A、再注册 B：`sessions.moved` 收到的 `instances` 是两个实例；之后 A 上这个成员去掉、标识串跟着没。
- 飞书发的 `/clear` 走完（屏障 `ran`、同一进程注册 B）：话、绑定、接管到 B（核心票 21 做的，这里从适配插件一侧驱动一遍）。
- 两种先后的结果：mod 在 `/clear` 执行之后、`done` 之前重载，新实例的注册是 B、取代了确认屏障的旧实例：落定（话在 B 上、是 `sent`，绑定、接管到 B，一条 `session.moved`），之后屏障行转 `unknown`、`move` 仍是 `landed`；对照组在核心上按反过来的先后直接调（先 `delivery.lost`、再 `sessions.moved`）：不落定，只广播 `session.moved`，后面的话等 `move-unknown`。适配插件那一侧断言调用的先后是 `moved` 在前。
- 手打换会话（没有屏障）：只有 `session.moved`。
- 别的进程注册 B 不调 `moved`。
- 存储里的成员带着标识串、重启后照样对得上。

只对真的跑的契约用例“飞书发 `/clear` 之后的话进新会话”在票 41。

## 验收

- [x] 成员留实例标识串、去掉时一起去掉，有测试；参考桥接程序的测试照常通过。
- [x] 注册事务里调 `sessions.moved` 的几种情形有测试。
- [x] 一次注册既取代旧实例又注册 B 时先 `moved` 后 `lost`，两种先后的结果各有测试（先 `moved` 的落定）。
- [x] 规格 §4.4“屏障落定”、§7.2“形状”最后一段写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 核心的落定、挪话、改绑：票 21。M7 的“跟不跟”卡片、“已开始新对话”：M7 第 1 条。

## 碰同一批文件

`members.ts`（参考桥接程序也用它，改了要连带看 `packages/mod/test/`）；注册处理函数（票 25、26、27、30 也改；`delivery.lost` 的调用处是票 26 的，本票只调整先后）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`members.ts` 改了之后，`packages/mod/test/` 里用它的测试、契约测试的参考一边照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-19，实现（分支 `worktree-agent-a8f3b98d59c2314a2`）：

- 做了什么：`src/plugins/claude-code/members.ts` 的成员多一列 `instances`（这个进程在这个会话上注册过的实例标识，按第一次注册的先后、各一次），随整份 `members` 存、`Members.restored` 和 `store()` 各自复制一份；`Members.join` 把进程从别的会话去掉时（拆成私有方法 `leaveOthers`，`join` 的复杂度超了 lint 上限）返回 `moved: { from, instances }`，这次注册的实例不在串里就补在末尾。`register.ts` 的 `registered` 在 `setLiveness(B)` 之后、被取代实例的 `delivery.lost` 之前调 `sessions.moved`。参考桥接程序不用 `moved`，`packages/mod/test/` 照常通过。
- 测试：`test/claude-code-members.test.ts` 加 4 条；新文件 `test/claude-code-moved.test.ts` 6 条（经入口、真核心，`/clear` 由插件自己归类）；`test/core-landing.test.ts` 加对照组 1 条（同一事务里先 `lost` 后 `moved`：不落定、`followed: false`、后面的话等 `move-unknown`）。为了从适配插件一侧看到 `session.moved`，`reach` 夹具在 `root` 上挂了 `session.moved`，记进 `test/fixtures/reached.ts` 的 `moved`，测试世界多一个 `moved()`（三处各几行）。`claude-code-plugin.test.ts` 的“stored whole”那条期望多 `instances`。测试名写进规格 §4.4“屏障落定”末尾和 §7.2“形状”最后一段，两处的先后从 [设计] 改 [已测试]。
- 本票替票里没定的事定了：`instances` 在成员里按第一次注册的先后排、不去旧的（一串的长度就是重载次数，规格本来这么说）；进程原是“已离开”（mod 关掉）的成员时同样算换会话、调 `moved`（它仍是 A 的成员，规则 1）。都写进规格 §7.2“形状”。
- 证明：`npm run check` 通过。先写的测试，接 `register.ts` 之前插件那组 6 条有 5 条失败（另一条“别的进程不调”本来就过）。门槛外手动变异 4 个（`moved` 和 `lost` 调换先后、不往串里补新实例、`withInstance` 不去重、只交这次注册的实例），都被杀掉。mutator 没跑（主会话在集成分支上跑）。
- 没测的：没跑真的 Claude Code（只对真的跑的契约用例在票 41）；`Sessions.moved` 拒绝（`to` 没登记）在这里走不到，因为先 `upsert(B)`，没构造。

