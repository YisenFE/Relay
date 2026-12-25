# 41: 契约测试只对真的跑的用例：只在桥接程序一侧的十条、参考桥接程序没做的三件事

Status: resolved
Blocked by: 30, 32, 34

## 做成什么

契约测试里只关系到真的桥接程序的那些（决策票 01 第 5 项、11 第 2 项）。票 34 让共用用例两边都过；本票加只对真的跑、在 `Side` 上标出的用例。做完之后：

- `docs/plan.md` M6 第 6 条清单的十条，各一个用例，在 `Side` 上标成只对真的跑：`start` 回应丢失、长轮询回应丢失、重复命令、断线重连、桥接程序重启后对账、状态库丢失、会话忙时命令停在 `sent`、`unknown` 按转录改成 `delivered`（票 32）、`blocked` 的会话不续接（票 30、40）、飞书发 `/clear` 之后的话进新会话（票 21、33）。
- 参考桥接程序没做的三件事（规格 §7.2“参考桥接程序”）也归这一类，各一个用例：等待的上限（30 秒）、对没有响应的持有者回话（判定之后 30 秒才到的当场 `failed`、`not-answering`）、中断时撤回（`delivery.cancel` 撤回排着的话）。

## 依据

- 规格 §7.2“适配插件的结构和测试”“参考桥接程序”；§19“本机接口”一行、“M6 的接缝”第 3 点；§4.4“M6 加的行”。
- 协议规则 1、5、6、7、8、10、18。
- `docs/plan.md` M6 第 6 条第 2 点（清单）、第 7 条第 1 点（契约测试全绿，含只在桥接程序一侧的各项）。
- 决策票 01 第 5 项、11 第 2 项、12 第 1 节第一行。

## 在哪里测

就是本票的产物：票 34 的契约测试文件里，经 `Side` 的真的一边跑，用票 34 的夹具插件和共享模块操纵假端口（假进程表、假记录、假的执行 `claude`、假任务状态、假跟随）。慢得明显时同票 34 的办法调 mutator。

## 验收

- [x] 计划 M6 第 6 条清单的十条各有用例、在 `Side` 上标出、全过。
- [x] 参考桥接程序没做的三件事各有用例、全过。
- [x] 测试名逐条对上计划 M6 第 7 条第 1 点，写进本票 `## Comments`（收尾票 38 要抄）。
- [x] 规格 §7.2“契约测试一组用例跑两遍”的只对真的跑那一句写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 夹具插件、`Side` 的真的一边、共用用例：票 34。
- 门槛外连真 Claude Code 的：票 36、42、37。
- 给参考桥接程序加功能：不加。

## 碰同一批文件

票 34 的契约测试文件、夹具插件和共享模块；桥接程序的 `quality/gate.json`（若调 mutator；票 24、34、36 也改）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。用例对真的一边不过时，先判是适配插件的错还是用例写的是参考桥接程序的做法：前者回到对应的实现票（或在本票修、补测试，写进 `## Comments`），后者看协议原文，协议没说的交主会话。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试、参考一边照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

- 2026-12-19 实现：
  - 13 个用例在 `packages/bridge/test/claude-code-contract.test.ts` 的 `realOnly(side)` 里，`describe(side.name)` 末尾 `if (side.real) realOnly(side)`，所以只出现在 `the real bridge` 一组。`Side` 改成按 `real` 区分的联合类型：`real: true` 那一边的 `start` 回 `RealRun`（`Run` 之外加 `world`、`core()`、`claim`、`changes`），共用用例照旧只用 `Run`。`reach` 夹具加听 `inbound.state`（`reached.changes`、`world().changes()`），用来判“没告诉飞书里的人”：这句话的变化里没有 `NOTICE_STATES` 里的状态。
  - 13 个第一次跑 11 个直接过；没过的两个都是用例写错了，不是适配插件的错：飞书重投同一条消息，入口回 `seen`，不是 `duplicate`；状态变化的第一条是 `received`。另有转录那条见下面“交主会话”第 1 条。按协议判，没有一条要改适配插件，本票没改 `src/`。
  - 手动变异核对过用例真能失败（跑完都已还原）：`Polls.silent` 恒回 `false` → 断线重连和没有响应两条失败；`waits.ts` 交接上限翻倍 → 等待上限那条失败；`decide.ts` 没有响应的上限翻倍 → 没有响应那条失败；`cancel.ts` 不撤回 → 中断那条失败；`liveness.ts` 一律报 `detached` → `blocked` 那条（和 6 条共用用例）失败；`follow.ts` 不交 `delivered.handed` → 转录那条失败；`register.ts` 不调 `sessions.moved` → `/clear` 那条失败。把 `SILENT_MS` 改成 100 秒杀不掉：用例用的是同一个常量。
- 本票定的（写进规格 §7.2“适配插件的结构和测试”契约测试那一条，[已测试]）：
  1. “重复命令”读作同一件事到桥接程序两次：飞书重投的同一条消息只排一次；mod 重发的结果（`done` 两次、注册的 `unfinished` 里再报一次 `finished`）只认第一个。
  2. “断线重连”读作持有者的轮询断了、不到 30 秒：判成没有响应（`silent`），话等着；mod 退避后重新注册，这句就列出来、照常执行，飞书里什么也不说。“长轮询回应丢失”读作轮询的回答丢了：mod 退避 5 秒后重新注册再轮询，同一次尝试再列一遍、只执行一次，退避期间仍是 `answering`。
  3. 转录那条先注册、后接管，照 M7 `takeover.default_new` 的顺序（`session.registered` 之后才设）。
  4. 忙时那条让持有者一直在轮询（`keepPolling`）：不轮询的话 10 秒后判成没有响应，那是另一条。
- 测试名对计划 M6 第 7 条第 1 点“会话端点的契约测试全绿，含第 6 条只在桥接程序一侧的各项”（`packages/bridge/test/claude-code-contract.test.ts`，`the real bridge` 一组；共用的 49 个见票 34 的 Comments）：
  - `start` 回应丢失：“a start’s answer lost: asked again it is void, and the message runs once as its next attempt, the person told nothing”
  - 长轮询回应丢失：“a poll’s answer lost: the mod registers again and polls, the same attempt is listed again, and runs once”
  - 重复命令：“a command twice: a message Feishu sends again is queued once; a result sent twice, and again in a registration, counts once”
  - 断线重连：“a reconnect: a holder whose polls stopped 10 s is not answering, the message waits; registering again, it is listed and runs, the person told nothing”
  - 桥接程序重启后对账：“reconciling after a restart: a finished result is taken, a running command stays, one confirmed and not listed runs again, one never confirmed is listed as it was”
  - 状态库丢失：“a lost store: the members register again, the latest used of those that come holds, what is reported of what was lost is acknowledged, and a message runs”
  - 会话忙时命令停在 `sent`：“a command left sent while the session is busy: it waits for the turn past any limit, the person told nothing, and runs once the turn ends”
  - `unknown` 按转录改成 `delivered`：“unknown turned delivered by the transcript: a newer load leaves what the old one confirmed unknown, until the transcript shows the mod submitted it”
  - `blocked` 的会话不续接：“a blocked session is not resumed: its message is rejected and no `claude` runs; once the terminal is closed, a message resumes it”
  - 飞书发 `/clear` 之后的话进新会话：“a /clear from Feishu: the message sent after it goes to the session the terminal moved to, and the topic follows”
  - 等待的上限：“the limit on waiting: a message waiting for a handover 30 s fails, is taken back, and is listed to nobody”
  - 对没有响应的持有者回话：“a holder not answering: what waited fails 30 s after it was judged so, all at once; a message after that fails at once, until it answers again”
  - 中断时撤回：“an interrupt takes back what was queued: the messages not confirmed are rejected as interrupted and their starts void; one sent after it runs; Esc in the terminal does the same”
- 用时：`npm run check` 通过，`test` 步骤 117.5 秒（这次基线跑是 158.6 秒，机器忙闲不同，两个数不好比）。这个文件单跑约 34 秒，主要是下面第 2 条的 5 秒；新加的 13 个每个 0.1–0.4 秒。没有调 mutator。
- 交主会话：
  1. 跟随转录只在 `setup()` 和 `takeover.changed` 时开（`src/plugins/claude-code/follow.ts` 的 `Followers.open`；会话还没注册的就跳过）。会话还没注册就设了接管，注册之后不会开始跟随，要等下一次接管变化或重启才开。照规格，接管只在会话注册之后才设（飞书里设接管要有话题，M7 的 `takeover.default_new` 在 `session.registered` 之后设），所以现在走不到这条路，没改。要是以后有先设接管、后注册的路，在注册事务之后对已接管的会话也 `open` 一次就行。
  2. 停桥接程序时要是还有一个续接在等它的任务（`resume.ts` 的 `ResumeWatch`，假时钟上 20 秒），停下要等约 5 秒（日志 `spawn.resume-aborted` 之后、`bridge.stopped` 之前，用的是真时间）。共用用例里有 4 条（会话转 `detached`、有话在排的）因此每条多 5 秒，测试步骤多约 40 秒（两遍）。本票自己那条在末尾把假时钟走过 `WATCH_LIMIT_MS`，就是 0.2 秒。哪里等了 5 秒没查：可能是真的停机慢了 5 秒（续接中停桥接程序），也可能只是测试里的一个连接，值得单开一张票看。
- 没测的：mutator 没跑（主会话在集成分支上跑）；没连真的 Claude Code（不在本票）；真的一边的 `forget` 删的是整个状态库，核心的表也一起丢了，所以“状态库丢失”那条测的是两样都丢；只丢插件存储、核心还在的情况没测（规格 §7.2“`setup()` 里报什么”说同样按记录报，那由票 40 的测试管）。

