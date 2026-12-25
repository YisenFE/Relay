# 34: 契约测试的真的一边：`claude-code` 夹具插件，共用用例对两边都过

Status: resolved
Blocked by: 15, 26, 27, 28, 29, 33, 40

## 做成什么

同一组契约用例再对真的桥接程序跑一遍（决策票 01 第 5 项）。票 15 定了 `Side`、只有参考一边；本票加真的一边，让全部共用用例两边都过。只对真的跑的那些是票 41。做完之后：

- 一个夹具插件根目录里放名叫 `claude-code` 的夹具：import 真插件模块的构造函数，用假端口（假进程表、假进程记录、假的执行 `claude`、假任务状态、假跟随）调它，照 M5 `test/fixtures/feishu-real-plugins/` 的同名夹具；假端口经一个共享模块交给测试操纵（照 `test/fixtures/real-feishu.ts` 的 `realFeishu`）。真的一边配 M5 的假 `feishu` 服务和真核心，从“启动桥接程序”的入口起（规格 §7.2“适配插件的结构和测试”的“契约测试一组用例跑两遍”）。
- `Side` 的真的一边：从飞书一侧排一句话走 `inbound.claim`（规则 9 那条也从这里驱动）、按中性的词读状态、谁是持有者、`liveness`、带着和丢了存储重启、撤回、设接管、假进程表和记录。
- 票 15 搬过来的全部共用用例对真的一边也过。`Side` 上“只对真的跑”的标记留给票 41 用。

## 依据

- 规格 §7.2“适配插件的结构和测试”“参考桥接程序”；§19“本机接口”一行、“M6 的接缝”第 3 点。
- `docs/plan.md` M6 第 6 条第 2 点、第 7 条第 1 点（契约测试全绿）。
- 决策票 01 第 5 项、11 第 2 项、12 第 1 节第一行。

## 在哪里测

就是本票的产物：`packages/bridge/test/` 里同一组共用用例两遍都过。真的一边每个用例起一次桥接程序（约 100 毫秒），测试多了要看桥接程序的 `test` 步骤和 mutator 的用时：慢得明显时照 `CONTRIBUTING.md`“How a workspace is checked”调 `mutator.run`、`confirm`，写明理由。

## 验收

- [x] `claude-code` 夹具插件和共享模块在 `packages/bridge/test/fixtures/` 下，照常过类型检查。
- [x] 全部共用用例对两边都过。
- [x] 规则 9 那条从 `inbound.claim` 驱动。
- [x] 共用用例的测试名逐条对上计划 M6 第 7 条第 1 点，写进本票 `## Comments`（收尾票 38 要抄；只对真的跑的那些在票 41 的 `## Comments`）。
- [x] 规格 §7.2“契约测试一组用例跑两遍”、§19 本机接口一行写上测试文件名。
- [x] `npm run check` 通过。

## 不在这张票里

- 只对真的跑的用例、参考桥接程序没做的三件事：票 41。
- 门槛外连真 Claude Code 的：票 36、42、37。
- 给参考桥接程序加功能：不加。

## 碰同一批文件

票 15 的契约测试文件和 `Side`（票 41 在后，加只对真的跑的用例）；`package.json`、`quality/gate.json`：票 15 改过 mod 的 `package.json`（`e2e/bridge.ts` 的子路径）和 mod 的 `gate.json`（`outside` 对 `e2e/` 的说明），票 35 再给 mod 的 `package.json` 加 `e2e/run.ts` 那边的子路径；本票若要调 mutator 就改桥接程序的 `quality/gate.json`（票 24、36 也改它的 `outside`）。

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
  - 真的一边 `REAL`（`packages/bridge/test/claude-code-contract.test.ts` 的 `startReal`），`SIDES` 是参考的和真的两边，共用用例各跑一遍：参考的一边 49 个、真的一边 49 个，全过。真的一边经“启动桥接程序”的入口起，插件根目录是票 25 的 `test/fixtures/claude-code-plugins/`（`claude-code` 夹具用 `test/fixtures/machine.ts` 的假端口调构造函数；`reach` 交出核心的服务）加 M5 的假 `feishu` 服务（`test/fixtures/fake-feishu-plugins/`），真核心。票里说的“夹具插件和共享模块”就是票 25 已放进 `test/fixtures/` 的这两个（共享模块是 `machine.ts`、`reached.ts`），本票没有另造一份，只给 `reach` 加听 `session.state`、`reached.ts` 加 `states`。
  - 从飞书一侧排一句话：假 `feishu` 服务的 `message`（照真插件的 `handOn`）把会话话题里的消息交给 `inbound.claim`；规则 9 那条也走这里。中断是在会话正跑的回合的卡片上按“中断”（`delivery.cancel`）。
  - `test/claude-code-world.ts` 加了三样给真的一边用：假时钟的起点（`world` 第 4 个参数）、`walk`、`forget`（停掉、删状态库、再起）。
  - 先失败：加上真的一边、用例还没改时，真的一边 49 个里 29 个失败，原因都是用例写死了参考桥接程序的做法（见下），没有一条是适配插件违反协议。
- 本票定的（写进规格 §7.2“适配插件的结构和测试”契约测试那一条，[已测试]；§19“本机接口”一行写上了测试文件和组名）：
  1. 尝试的 ID：真的一边是核心的 `<key>~<n>`；用例里凡是尝试的 ID 都写 `run.attempt(key, n)`（原来第一次尝试直接写 `key`），`Run.attempt` 的说明去掉“第一次就是 key 本身”。
  2. 状态：读核心的 `inbound` 行，比当前次早的尝试是 `requeued`；`queued`、`sent` → `listed`，`submitting` → `confirmed`，`delivered`、`dropped`、带结果的 `unknown`/`failed` → `done`，不带结果的 `failed` → `rejected`，`discarded` → `withdrawn`。
  3. 接过的事件：真的适配插件不告诉别人收了哪些事件，改成数核心报出的 `session.state`：用例的 `activity(seq)` 把 `seq` 写在 `waitingFor` 里，`taken` 两边都只数 `activity` 事件。为了看得出重放，规则 3 那条第二次发的是 `[1, 2, 3]`（原来是 `[2, 3]`，重放最后一个看不出来），旧加载那一步多发一个 `activity(8)`、断言它没被应用。
  4. 中断：列给持有者的 `abort` 的 ID 是适配插件自己起的（`abort:<uuid>`），用例比较时不看（`abortsUnnamed`）；那条用例的注册带上正跑的回合（`turn`），中断按在这个回合上。
  5. “没人设过接管的会话默认接管”：真的一边起来时（和丢了存储之后）把用例用到的四个会话设成接管，相当于 M7 的 `takeover.default_new`。
  6. 真的一边起来、重启、丢了存储重启之后都把假时钟走过第一次检查（6 秒），用例面对的是已经起来的桥接程序。
- 用例对真的一边不过、按协议判是用例的问题而改的（没有改适配插件）：
  1. 规则 9 那条、“记录里有进程、没有成员”那条、“没发出去的话”那条：话发给了从没注册过的会话。真的核心只认注册过的会话（话题也只在注册之后才有），没注册过的会话的话停在 `queued` 等适配插件的报告；参考桥接程序谁都收。改成先让那个会话注册过（后两条再让成员的进程结束或离开）。
  2. 改了假进程表、假记录，或成员离开之后马上看排不排队的六条，改成先走 `LIVENESS_CHECK_MS`：真的适配插件在每 2 秒的检查里判 `liveness`（票 40 的设计，离开也交给检查）；协议规则 1、17 只要求排着话时每 `LIVENESS_CHECK_MS` 查一次，参考桥接程序当场读进程是它的做法。
  3. “记录里有进程、没有成员”那条不再断言先排上的那句仍是 `listed`：协议只说这时不续接，没说已排的话怎样；真的核心 `blocked` 时全部拒绝。
  4. “规则 1、18：读哪些配置目录的记录”那条：丢了存储之后、另起一个装过 mod 的桥接程序时，各先让 `s-1` 从另一个配置目录（`/u/other`）注册过、进程结束，这样只有装过 mod 的目录能让记录算数；注册的辅助函数加了 `configDir`。
- 共用用例的测试名，对计划 M6 第 7 条第 1 点“会话端点的契约测试全绿”（`packages/bridge/test/claude-code-contract.test.ts`，`the reference bridge` 和 `the real bridge` 两组同名各一份；只对真的跑的在票 41）：
    1. “rule 1: the member used last holds; one used no later stands by, told the holder’s pid and the takeover”
    2. “rule 1: when the holder leaves, the session is handed over until the member chosen registers”
    3. “rule 11: a leave counts only from the newest instance of the process”
    4. “rule 1: another member taking the session answers the holder’s held poll at once; what it confirmed stays its”
    5. “rule 2: a use as it happens takes the session by one more, once; a use held up, or not fresh, only raises”
    6. “rule 3: repeats are dropped, a non-holder’s ignored; a `used` event is adopted from the holder alone”
    7. “rule 5: `execute` only to the holder for a command nobody confirmed; asked again, `void`, queued again in its place”
    8. “rule 7: a confirmed command not listed is queued again; a listed one stays the instance’s”
    9. “rule 10: a registration of another session leaves the old one; nothing moves with it”
    10. “rule 9: /resume in any form, and a dialog command without arguments, are refused; /clear, /branch are queued”
    11. “rule 6: after a dialog, and while the session waits on the person, new messages are not sent; listed ones stay”
    12. “rule 6: the wait on the person is the holder’s: it ends when its process ends; a registration says it too”
    13. “rule 6: the wait is the activity events’: a `dialog` result after the event that closed the dialog starts none”
    14. “rule 6: while the session waits on the person an abort is still sent; with only a terminal whose mod is off, not”
    15. “rule 8: withdrawing a message takes back its latest attempt, whichever of its ids names it”
    16. “rule 8: a command withdrawn before anyone confirmed it is listed no more, answered void, and not queued again”
    17. “rule 6: `sessionLeft` queues the message again as a new attempt on the session it was queued on”
    18. “rule 5: a start asked again after a /clear is `void`, and the message is queued anew where it was”
    19. “rule 7: a confirmed command its instance does not list after a /clear is queued again where it was”
    20. “rule 17: once the holder’s process is gone, the member chosen is asked within LIVENESS_CHECK_MS; its commands are unknown”
    21. “rule 11: a leave from the newest instance makes what it confirmed and never reported unknown”
    22. “rule 2: the holder’s use takes one more than a member that left, used later; sent again, it only raises”
    23. “rule 17: a process the bridge cannot read is answered `unverified`; a member it cannot read again stays”
    24. “rule 17: a member whose process just ended is unknown to a poll at once, not standing by”
    25. “rule 18: a restart that kept its store keeps its members, the holder as chosen, the takeover and the queue”
    26. “rule 18: after a restart, the stored holder keeps a tie, as the holder would”
    27. “rule 1: a session only a terminal with its mod off is on is not resumed: its messages are rejected”
    28. “rule 1: the last eligible member ending, with one whose mod is off still on the session, rejects the queue”
    29. “rules 1 and 18: the records read are in the config dirs the mod was installed into and those registrations named”
    30. “rule 1: a process Claude Code’s records show on the session, no member, keeps it from being resumed”
    31. “rule 17: a registration from a pid with no process running makes no member, and is answered `unverified`”
    32. “rule 17: a session whose members all ended has no eligible member, and no holder”
    33. “rule 10: a holder that moves to another session hands this one to the member used last of those left”
    34. “rule 16: the newest load of a process takes its member over; an older one is answered `replaced`, `void`”
    35. “rule 16: an older load that registers a use before it heard it was replaced counts the use for its process”
    36. “rule 1: on a tie the holder stays, or else the member that joined first is chosen”
    37. “rule 2: a use observed USE_ON_THE_SPOT_MS before it arrives is still on the spot”
    38. “rule 3: a `used` event from a member that does not hold changes nothing”
    39. “rule 4: the holder’s poll is answered at once when its takeover is not the bridge’s”
    40. “rule 4: a takeover set from Feishu answers the holder’s held poll at once”
    41. “rules 5, 7 and 16: what a replaced load confirmed is unknown, asked again it is queued anew; only its finished count”
    42. “rules 5 and 7: a command listed as running stays confirmed; one standing by may ask again about one it asked before”
    43. “what nobody knows: a leave changes nothing, a poll is asked to register, a done is acknowledged”
    44. “rule 12: hello is answered with the protocol version and the bridge’s own; a wrong token gets 401 everywhere”
    45. “the takeover is off for a session nobody set it for, unless the bridge starts so; set for one, it stays”
    46. “a request the bridge cannot read is answered with an error, not cut”
    47. “a message not sent stands as its own latest attempt; an unknown id has no session”
    48. “rule 16: an older load that registers for a session where its process is no member changes nothing there”
    49. “rule 2: a `used` sent again after a newcomer tied the holder does not raise the holder’s time again”
- 用时：`npm run check` 的 `test` 步骤 107.7 秒 → 114.0 秒；这个文件单跑约 5.5 秒（真的一边每个用例约 100 毫秒）。没有调 mutator 的 `run`、`confirm`。
- 手动变异看了一个：`Members.before` 的 `>` 改成 `>=`，真的一边规则 1、规则 2 的用例失败（参考的一边在 mutator 的工作区里跑未变异的那份，杀不了 `members.ts` 的变异体，见文件开头）。同时看到“规则 1：平局时持有者留着……”那条在这个变异下两边都挂住到测试超时（轮询不当场答）；这条以前就这样，mutator 有 `--test-timeout=60000` 和第一次失败就停，不影响判定，没改。
- 没测的：mutator 没跑（主会话在集成分支上跑）；没连真的 Claude Code（不在本票）；`Side.real` 标的只对真的跑的用例归票 41。
- 交主会话：离开（规则 11）之后 `liveness` 到下一次检查（≤2 秒）才变，这 2 秒里新来的话先排上、检查时再拒；协议没要求当场，按票 40 的设计没动。若要离开当场判，改 `leave.ts` 在事务末尾跑一次检查即可。
