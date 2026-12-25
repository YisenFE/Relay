# 53: 启动时同一条消息不会被路由两次

Status: resolved
Blocked by: 41

## 做成什么

M4 评审（2026-12-12，Fable）的发现 1，运行确认的正确性缺陷：`route` 在等拦截钩子（`inbound.rewrite`、`inbound.veto`）或主聊天文字命令的处理函数期间不占住这一行，写结果的事务也不查这一行是否还是 `received`、还是同一次尝试。`Core.recover` 在插件激活之后才跑（§3.4 启动顺序第 7 步），会把 `claim` 或 `claimSpawn` 正卡在拦截里的那一行再路由一遍。后果：已送达的消息退回 `sent`、同一个 ID 再次列出（换了 mod 实例就被第二次提交，破坏协议的至多一次）；开会话的表单启动两次会话；主聊天的文字命令执行两次；拦截钩子也跑两遍。复现在评审的 `scratchpad/repro/double-route.test.ts`、`double-spawn.test.ts`。

两层都做：
1. 按键记在途的路由：同一个键的第二次 `route` 不再自己路由（不再调拦截钩子、命令、不再新开会话）。
2. 每个写路由结果的事务（`decideRoute`、`startSpawn`、`awaitPick`、`runCommand` 的两处、`settleAs`）要求这一行仍是 `received`、尝试号没变，否则什么都不写、返回这一行现在的状态。

另两处同一类的：
- 评审的“小毛病”：`setNotice` 没有状态和尝试号的守卫，迟到的记录会压住新状态的提示重播。给它同样的守卫。
- 评审的发现 8：桥接程序停机途中 `Bridge.install` 仍跑 `recover`，内核已关，`received` 的行被改成 `rejected` 或别的状态，而不是留着等下次启动。停机时不跑。

## 依据

- 评审报告：`/private/tmp/claude-501/s/796444270905/scratchpad/review/m4-review.md` 的发现 1、8 和“小毛病”里 `setNotice` 那条。
- 协议 `packages/mod/src/protocol.ts` 规则 5、6、8（至多一次：一个 ID 回报过、作废过或被新尝试替换后不再列出）。协议不改。
- 规格 §3.4 启动顺序第 7 步，§4.3“票 35 的实现”的“桥接程序启动时”、“票 37 的实现”、“票 38 的实现”的“提示”，§4.4 入口一段。
- 代码：`packages/bridge/src/core/routing.ts` 的 `route`、`routeNew`、`routeLoose`、`runCommand`、`intercept`、`settleAs`、`decideRoute`；`src/core/spawn.ts` 的 `startSpawn`；`src/core/core.ts` 的 `Core.recover`；`src/core/notices.ts` 的 `setNotice`；`src/host/bridge.ts` 的 `Bridge.install`。

## 在哪里测

核心接缝（`test/core-world.ts`）测路由和 `setNotice`，宿主接缝（`test/loader.test.ts`，慢插件根目录）测停机。门槛外的运行一律 `nice -n 15`、`--test-concurrency=2`。不跑完整检查、完整 mutator、catalog 或基线改写；新代码按评审修复的共同要求跑部分 mutator。

## 验收

- [x] 三个复现变成桥接程序的测试：重复路由（已送达的不退回 `sent`、不再列出）、重复新开（只启动一次会话）、重复文字命令（处理函数只跑一次）；每个在不修时失败、修后通过，两边都实测。
- [x] 每个写路由结果的事务在这一行已不是 `received`、或尝试号变了时什么都不写，有测试；`setNotice` 同样，有测试。
- [x] 停机途中不跑 `recover`，`received` 的行留着；有测试，不修时失败。
- [x] 规格 §3.4、§4.3、§4.4 写明守卫，标 [已测试] 并点名测试。
- [x] 新代码的变异都被杀死，或写进 `new-survivors.md` 并说明；改到的变异基线条目原文列在 Comments。
- [x] `npm run check` 通过。

## 不在这张票里

- 完整检查：票 43。
- 评审的发现 3–6、9：另一张票，另一条线。

## Comments

- 2026-12-12，主会话开这张票：M4 评审的发现 1（运行确认）、8 和 `setNotice` 那条，挡票 43。
- 2026-12-12，实现（票 53）。脚本和日志在 scratchpad 的 `t53/` 下，不入库。

  **第一层，选“等它走完再读”而不是 `recover` 跳过在途的键**（`routing.ts` 的 `route`，`Parts.routing`）：
  - 会碰上写下结果之前的在途路由的只有 `recover`：`claim` 只路由刚登记的新键；按钮（`resend`、`pick`、`takeoverAndSend`）和 `claimSpawn` 的重交都先在一个事务里查这一行不是 `received`、再改回 `received`；而在途路由的那一行在写下结果之前一直是 `received`。登记一直留到告诉完适配插件，所以按钮能碰上已写下结果、还在告诉的那次（转 `sent` 后接管被关、转 `rejected`，再点“接管并发送”），它等完读到新尝试，照常路由。
  - 跳过在途的键也够挡住这个缺陷，但在途的那次失败时（判断或库出错抛错，这一行留在 `received`，等同在两步之间崩溃）它就要等下次启动。等它走完、再读这一行：成功了，这一行已不是 `received`，`routeAlone` 原样返回、什么都不调；失败了，`recover` 接着把它路由掉，和崩溃后重启一样。等的那次不跟着抛（登记的是一个不拒绝的 Promise）。
  - 登记覆盖整次 `route`（包括事后告诉适配插件），在 `finally` 里去掉。后来的那次等完不递归、直接读行：变异把 `!==` 换成 `===` 时只是多等一拍或不等（不等就重复路由，被测试杀死），不会无限循环把事件循环饿死。
  - 已知的空隙：`recover` 在等一次在途的路由，这次已写下 `sent` 还在告诉适配插件，这期间按钮把这一行改回 `received`（新尝试）并加入等待：两个等待者都读到新尝试、各路由一次，拦截钩子跑两遍；第二层挡住重复写。只在启动窗口里、恰在告诉适配插件的那一刻按按钮才会有，没构造，规格标 [设计]。

  **第二层**（`ifStillReceived`）：一个共用的守卫，所有写路由结果的事务都经过它（`decideRoute`、`startSpawn`、`awaitPick`、文字命令的 `handled`，和 `settleAs`：拦截被拒或出错、文字命令出错、拦截之前定的 `discarded` 和 `rejected`）。不放进 `moveTo`：送达、等待、事实变化也用它，那些不是路由。守卫不过时 `write` 不调，它的 `commits.after`（挂定时器、问适配插件新开会话）也不登记。`route` 和 `routeNew` 原来拦截被拒时写死返回 `'rejected'`，现在返回 `settleAs` 给的此刻状态。
  - 有第一层在，同一个核心里路由期间没有别的东西动一行 `received`，所以第二层只能由测试直接改库来造（拦截钩子或处理函数里写 SQL）。两种都测了：状态变了（`delivered`，尝试号不变）和尝试号变了（仍是 `received`），后者杀死“只比状态”的变异。
  - 守卫拒写而这一行此刻恰是 `sent`（别处写的）时，这次路由照样告诉适配插件一次：多一次“可列的命令变了”不多列任何东西，只在路由之外有人写这一行时发生；规格里标 [设计]，没构造。

  **`setNotice`**：签名改成 `setNotice(of, cardId)`，`of` 是 `NoticeOf`（`inbound.state` 事件的 `key`、`state`、`attempt`，插件把事件原样交回即可），返回是否记下。对不上时返回 false 而不抛 `Refused`：抛错会连带回滚插件自己的事务，晚到的提示是分发异步的正常结果。没有这条消息仍抛 `Refused`。改了四个测试文件里的调用（`core-notices`、`core-buttons`、`core-main-chat`、`core-waits`）。这是核心服务的接口，不是协议；M7 的提示插件按新签名写。

  **发现 8**：`Bridge.install` 在 `driver.start` 之后、`recover` 之前查 `stopping`，在收尾就整个不跑（也不写 `bridge.resumed`）。另加了一处评审没提的：`Core.recover(stopping)` 在每条消息之前问一次，`recover` 跑到一半开始收尾就停在下一条之前，不然剩下的会因内核已关全被拒。`stopping` 默认“没在收尾”，核心接缝的测试照旧不传。

  **测了什么**（`nice -n 15`、`--test-concurrency=2`）：
  - 新文件 `packages/bridge/test/core-route-once.test.ts` 14 个测试，`core-notices.test.ts` 加 1 个，`loader.test.ts` 加 1 个。
  - 在 HEAD 的 `routing.ts`、`core.ts`、`bridge.ts` 上（其余是本票的）这 16 个里 15 个失败、全部是断言或超时失败（`setNotice` 那个在 HEAD 上签名不同，单独验：去掉 SQL 里的状态和尝试号条件，它失败）；修后全过。三个复现：重复路由失败在“拦截了两次”（`2 !== 1`），重复新开和重复文字命令失败在第二次调用（拦截钩子、处理函数各跑了两次）。
  - 逐层去掉验证各测试守的是哪一层：去掉在途登记（`before !== undefined` 改成 `false`）5 个失败；去掉开头的“不是 `received` 就返回”4 个失败；守卫改成直接写 7 个失败；守卫不比尝试号 1 个失败；`recover` 不问 `stopping` 1 个失败；`install` 不查 `stopping`，宿主那个失败（`recover` 的 `stopping` 也会挡住重新路由，所以测试里加了一行停机期间过了 24 小时的 `awaiting_pick`，只有整个不跑 `recover` 它才留着）。
  - `npm run check`（`FEISHU_CC_GATE_PROCESSES=4`）通过。

  **部分 mutator**（门槛自己的 `runCheck(['mutator'])`，只变异 `src/core/routing.ts`、`src/core/core.ts`、`src/core/notices.ts`、`src/core/inbound.ts`、`src/host/bridge.ts`，拦截 `quality/` 下的写入；约 57 分钟）：
  - 各文件（变异数，存活数）：`routing.ts` 52，存活 6（都是基线已有的 `??`/`?.`，其中 2 条原文变了，见下）；`core.ts` 6，存活 5（基线的构造函数 `??`）；`notices.ts` 9，全杀；`inbound.ts` 20，存活 1（基线的 `claimSpawn` `??`）；`bridge.ts` 53，存活 9（都是基线已有的）。共 140 个，存活 21；复看：21 个在完整副本里 0 个被杀。
  - 门槛说“新的幸存者”只有两条，就是下面原文变了的两条基线条目，各自配对一条 `gone`；本票新加的代码没有幸存者，`new-survivors.md` 没有要写的。其余 `gone` 是没在这次变异范围里的文件，部分运行的正常结果。

  **原文变了的变异基线条目**（`packages/bridge/quality/mutation-baseline.json`，票 43 预先写迁移，两条都是同一个函数里的同一个变异、等价，类别和说明照旧）：
  1. `src/core/routing.ts`，`beforeInterception`，`??` → `||`：`if (gate.state === 'discarded') return settleAs(parts, row.key, gate, { session_id: sessionId ?? null })` → `if (gate.state === 'discarded') return settleAs(parts, row, gate, { session_id: sessionId ?? null })`。
  2. `src/core/routing.ts`，`routeLoose`，`??` → `||`：`return ran ?? parts.commits.run(() => awaitPick(parts, row)).state` → `return ran ?? ifStillReceived(parts, row, () => awaitPick(parts, row)).state`。
  - 函数名都没变；`route` 原来的身子搬进了新函数 `routeAlone`，`route` 名下没有基线条目。

  **基线条目不变旧**：`routing.ts`、`core.ts`、`inbound.ts`、`bridge.ts`、`spawn.ts`、`inbound-rows.ts` 的 32 条基线条目（原文变了的两条按新原文）逐条原地打上，跑本票改过和新加的 6 个测试文件（`core-route-once`、`core-notices`、`core-buttons`、`core-main-chat`、`core-waits`、`loader`，每次 93 个测试），32 条全部存活，每条之后 `src` 和开跑时的快照逐字相同（脚本 `t53/bin/mutants.sh`，比快照而不是 `git diff`，因为本票的改动还没提交）。`notices.ts` 没有基线条目。

  **评审后改的文字**（Opus 复看提的，只改注释和文档）：`NoticeOf` 的注释和规格原写“同一次尝试里一行不会两次处在同一个状态”，不对：还没回报的 `unknown` 收到 `failed` 回报仍是 `unknown`（`delivery.ts` 的 `take`），前一个晚到的提示会记在后一个上，那时崩溃就少补一次；会话 detached 时 `sent` 转回 `queued` 也不加尝试号，但 `queued` 不重播。改成点名这两处；“只有 `recover` 会碰上在途路由”改成上面的写法；§4.3 里没有断言的几句改标 [设计]（按钮的返回值、不挂定时器），票 37 和 §4.4 入口新加的两句点名了测试。`docs/plan.md` M7 第 0 条的 `setNotice` 补上要交回事件。§5.2、§5.4、§5.5 讲拦截、`setup()` 里收消息、启动的地方查过，没有和本票冲突、需要改的说法。

  **没做的**：评审建议的“改到 `sessions.reported` 的清零时机”（发现 2）不在本票。规格 §4.3 的“多告诉一次”和“同一次尝试里一行不会两次处在同一个状态”是推理，标 [设计]。
