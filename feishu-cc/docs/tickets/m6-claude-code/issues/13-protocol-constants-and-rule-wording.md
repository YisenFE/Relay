# 13: 协议：mod 的退避上限、`SESSION_MOVING`，规则 4、8、9、17、18 的写法

Status: resolved
Blocked by: None

## 做成什么

照 `docs/plan.md` M6 第 2 条“M6 改协议”逐点改 `packages/mod/src/protocol.ts`，原话在计划里，这里不重抄。都是常量和规则的写法，不改任何消息，`PROTOCOL_VERSION` 留在 3（规格 §7.1 协议版本一段）。做完之后：

- 协议导出 mod 的退避上限常量；`packages/mod/src/backoff.ts` 的 `CAP_MS` 改用它；规则 4 的 “1, 2, 4, then 5 s” 和规则 18 的 “(5 s)” 改为引用它（决策票 04 第 2 项）。桥接程序以后从这里读（票 40 的 6 秒）。
- 规则 8 照计划的原话改写：撤回的两个时刻、abort 的“作废不重排”“30 秒不再列”两条例外（决策票 05 第 3、5 项）。
- 加 `SESSION_MOVING`（`clear`、`reset`、`new`、`branch`）和它的判断函数，比较的写法和 `refusedFromFeishu` 一致（小写、去掉两头空格）；`refusedFromFeishu` 不动；规则 9 加一句说三份名单在哪（决策票 07 第 4 项，规格 §7.5“名单都在”）。
- `RESUME_ALIASES` 的注释改成“经 Claude Code 自己的解析核对”（决策票 11 第 4 项，核对本身在票 35）；规则 17 末句改成“当场读，或者不阻塞地读”（决策票 03 第 3、5 项）；`PROTOCOL_VERSION` 的注释写进什么时候升版本的规矩（决策票 11 第 3 项，规格 §7.1）。
- `docs/research/m6-slash-commands.md` 补一条“`$.command.run` 区分大小写、不去掉空格”，标 [已测试]（计划 M6 第 2 条末，规格 §7.5 已写）。

## 依据

- `brief.md`“实现什么”的“协议”一条；`docs/plan.md` M6 第 2 条。
- 规格 §7.1（协议版本）、§7.5“谁认这些命令”“名单都在”“大小写不对的命令名一律拒绝”、§7.2“进程在不在”。
- 决策票 03、04、05、07、11 的 `## Answer`。

## 在哪里测

mod 的单元测试（`packages/mod/test/protocol.test.ts` 等）：`SESSION_MOVING` 的判断函数对名单里每个名字、带两头空格的、大写的（按小写比较时算在名单上，拒不拒由票 29 的归类定）、不在名单上的（`fork`、`resume`）各一条；退避的测试改用导出的常量，序列仍是 1、2、4、5 秒封顶。mod 的其余测试照常通过。

## 验收

- [x] 协议导出退避上限，`backoff.ts` 不再有自己的 5000；规则 4、18 的正文引用它；mod 的退避测试照常通过。
- [x] 规则 8、9、17 和 `RESUME_ALIASES`、`PROTOCOL_VERSION` 的注释和计划 M6 第 2 条的原话一致。
- [x] `SESSION_MOVING` 和判断函数有测试；`refusedFromFeishu` 的行为不变（原有测试不改照过）。
- [x] `PROTOCOL_VERSION` 仍是 3；没有任何消息的读法（reader）变化；mod 的 `test/fakes.ts`、参考桥接程序不用改。
- [x] `docs/research/m6-slash-commands.md` 补了那一条，标 [已测试]。
- [x] `npm run check` 通过。

## 不在这张票里

- 适配插件里的归类纯函数和原因文字：票 29。
- 端到端核对别名（`catcher/`）：票 35。
- 改任何消息、升协议版本：M6 不做。实现中别的票若发现非改消息不可，停下交主会话，照计划 M6 第 2 条最后一点在那张票里一起升到 4。

## 碰同一批文件

`packages/mod/src/protocol.ts` 只有本票改。`packages/mod/test/` 下的文件票 14、15 也改（不同文件为主，合并时留意 `fakes.ts`）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在本票改；不改消息，`PROTOCOL_VERSION` 留在 3。
- 参考桥接程序（`packages/mod/e2e/bridge.ts`）一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-18，实现（Opus 实现者）：

- 做了什么：`packages/mod/src/protocol.ts` 导出 `BACKOFF_CAP_MS = 5000`，`packages/mod/src/backoff.ts` 删掉自己的 `CAP_MS`、改从协议导入；规则 4 写成 “1, 2, 4 s, then BACKOFF_CAP_MS each time”，规则 18 写成 “within its longest backoff (BACKOFF_CAP_MS)”。规则 8 照计划原话改写撤回的两个时刻，去掉 “after an `abort` was reported `aborted`”，加 abort 的两条例外（作废、`stale` 都丢掉不重排；默认从接受中断起最多列 30 秒）。规则 9 末尾加一句说三份名单和 `movesSession` 在哪。加 `SESSION_MOVING`（`clear`、`reset`、`new`、`branch`）和 `movesSession(name)`，去掉两头空格、按小写比较，同 `refusedFromFeishu`；`refusedFromFeishu` 没动。`RESUME_ALIASES` 的注释改成经 Claude Code 自己的解析核对（`command.run` 钩子不调 `next`），版本号按实测改成 2.1.353。规则 17 末句改成“当场读（macOS `kern.proc.pid` 一次约 0.013 ms），或者不阻塞地读”。`PROTOCOL_VERSION` 的注释写进规格 §7.1 的升版本规矩，值仍是 3；没有任何 reader 变化，`test/fakes.ts`、`e2e/bridge.ts` 没改。
- 验收怎么证明：`packages/mod/test/protocol.test.ts` 的 “rule 9: /clear, its aliases reset and new, and /branch move the process to another session, compared as rule 9 compares”（名单每个名字、带空格、大写、`fork`、`resume`、`continue`、`model`、空串）；`refusedFromFeishu` 原有的 “rule 9: the aliases of /resume are refused too, …” 一字没改照过；`packages/mod/test/environment.test.ts` 的 “the loop backs off 1, 2, 4, then the protocol's cap of 5 seconds”（断言常量是 5000、序列 1、2、4、5、5、5 秒）；`test/instance.test.ts`、`test/commands.test.ts` 里两条退避序列的断言改用常量，照过。mod 全部测试 356 条通过；`npm run check` 通过。
- 本票没写死、我定的：判断函数取名 `movesSession`；规则 8 的 30 秒写成 “Policy, by default”，和规则 1 的 30 秒同一类（规格 §7.5“适配插件里的 `abort`”本来说它同规则 1 的默认上限）；abort 作废不重排的理由（回合是那个进程自己的）一并写进规则 8。
- 文档：规格 §7.5“名单都在”一条拆开标：名单和 `movesSession` 改 [已测试]（写了测试名），“适配插件从那里读”仍 [设计]（票 29）。`docs/research/m6-slash-commands.md` 的大小写一条在 to-spec 时已写在“结果 [已测试]”下，本票只把条目标题改成“`$.command.run` 区分大小写、不去掉空格”并单独标 [已测试]。
- 没测的：规则正文是注释，没有测试能证明写法；桥接程序从协议读退避上限（6 秒）归票 40，本票没碰桥接程序。
