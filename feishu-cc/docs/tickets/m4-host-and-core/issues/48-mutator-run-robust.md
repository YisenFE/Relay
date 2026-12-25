# 48: 门槛的变异运行经得住偶发失败：失败的测试有名字，未变异的一遍可重试，`new` 名下的杀死也复查

Status: resolved
Blocked by: 47

## 做成什么

票 43 第一次完整的 mutator 改写（2026-12-10，5 小时 51 分）白跑了，有三处原因，都在门槛：

1. **失败的测试没有名字。** 桥接程序 `src/host/self-check.ts` 的 worker 在未变异代码上跑测试时有一个测试失败，输出只列了 5 个被取消的测试文件。票 47 的 `scripts/src/first-failure.ts` 在失败结果送到测试运行器之前就给运行器发了 SIGTERM（三个小文件的复现里，失败的测试消失，变成 `fail 0, cancelled 3`）。改成失败的测试照样被报告：名字、文件、错误至少要到日志里。做法由你定，比如先把名字写到 stderr，或者等结果送达后再结束运行。杀死的判定和提早结束带来的省时都要保住。
2. **一次偶发的未变异失败让整个工作区没有结论。** mutator 给每个文件先在 worker 里跑一遍未变异的测试，这一遍失败就是 “Worker build failed”，mutator 退出 2，整个桥接程序的结果作废。查清门槛能否只对**未变异**的那一遍重试一次（例如测试命令认出 worker 里的副本和真实源码没有差别；票 47 量时间时用过这种比对），重试也失败才算失败。这一遍不带变异，重试不会削弱任何杀死的证据。若 mutator 自己的机制做不到，写清原因和替代办法。
3. **负载下 `new` 指令名下的假杀死让改写失败。** 一轮里出现了 2 个：`fault.ts` 的 `stackOf`/`firstLine` 两个 `??`→`||`，安静的机器上原地打上，545 个测试全过。`killedListed` 只复查基线已有条目名下被杀死的变异。改成迁移里 `new` 指令名下被杀死的变异也走同样的复查。复查后仍被杀死的，照旧让改写失败，并报出来。

## 依据

- 先读 `brief.md`、`CONTRIBUTING.md`（mutator 一节、复看、“One survivor”）。
- 票 43 的 Comments：2026-12-10 晚的长跑一条，以及它前面的预检两条。日志在 `/private/tmp/claude-501/s/796444270905/scratchpad/t43d/2-rewrite.log`（`Worker build failed for src/host/self-check.ts` 一段），复现和重放的脚本也在那个目录。
- 票 47 的 Comments 和它的两个提交（8624dcb、58ef36e）。
- 代码：`scripts/src/first-failure.ts`、`scripts/src/gate-config.ts` 的 `mutatorCommand`、`scripts/src/mutator-step.ts`、`scripts/src/mutation.ts`（`killedListed`、`judgeMutations`）、`scripts/src/context.ts`（`settle`）、`scripts/src/main/watchdog.ts`。

## 在哪里测

门槛自己的测试（`scripts/test/`，包括 e2e 里真跑 mutator 的夹具）。三处各有一条测试：去掉改动时测试失败。门槛外的运行一律 `nice -n 15`，并发上限 2。可以在桥接程序上对一两个文件跑一次部分 mutator，确认真实场景，但不跑完整 mutator、完整检查、catalog 或全量基线改写。

## 验收

- [x] 首个失败的测试在提早结束的运行里照样有名字和错误（e2e 测试证明）；全过的运行和提早结束的省时不变。
- [x] 未变异那一遍偶发失败时重试一次，两次都失败才是 worker 失败；或者写清为什么做不到、换成了什么。
- [x] `new` 名下被杀死的变异经过复查；复查后存活的按 `new` 收进基线；仍被杀死的让改写失败并报出。
- [x] CONTRIBUTING 同步改；`npm run check` 通过。

## 不在这张票里

- 那 12 个没归类的幸存者：票 49。
- 完整改写和完整检查：票 43。

## Comments

- 2026-12-10，主会话开这张票：票 43 长跑停下后，代理列出这三处，第 2 处是主会话加的。三处都是门槛内部的事，主会话定为都修。挡票 43。
- 2026-12-11，实现（票 48）：

  **1. 失败的测试有名字**。丢名字有两层原因：一是票 43 记的那样，测试文件进程在 `afterEach` 里就给运行器发 SIGTERM，这时失败结果还没报给运行器，运行器的报告只列被取消的文件；二是 mutator 打印失败的未变异运行时只留最后 20 行（`engine.py` 的 `_output_tail`），日志里那段恰好是 5 个被取消文件 × 4 行，所以就算结果到了运行器，31 个文件的桥接程序里也会被挤出去。所以没选“等结果送达再结束”（永不结束的文件等不到，省时会丢）。做法：发 SIGTERM 之前，测试文件进程把失败**同步**写进命令指定的文件（`scripts/src/first-failure.ts` 的 `endRunAtFailure`、`failedTest`：文件、套件和测试名、错误的前 8 行；文件以非 0 退出时写文件和退出码；`wx` 打开，第一个失败的赢），运行器结束后命令把它打印出来（`scripts/src/after-failure.ts` 的 `afterFailure`），正好落在 mutator 那最后 20 行里。杀死的判定没变（运行器照样被叫停、退出 1），提早结束照旧。
  - 测试命令的形状变了（`scripts/src/gate-config.ts` 的 `mutatorCommand`）：外层 shell 不再 `exec`，一直当进程组的组长到最后；测试用 `sh -c 'FEISHU_CC_TEST_RUNNER=$$ exec "$@"' sh node …` 跑，运行器拿到的还是自己的进程号；看门狗盯外层 shell，shell 退出后收拾整个组；看门狗起不来照样只丢清理。
  - 全过的运行多一个 `sh` 进程：单个测试文件的运行中位数 1177 → 1194 ms（各 10 次）。被杀死的变异多跑一次 `after-failure.ts`，约 50 ms（桥接程序约 880 个杀死，合计约 44 worker 秒）。

  **2. 未变异那一遍重试一次：做得到**。读了 mutator 的源码（`.tools/mutator/src/mutator/`）：`engine.py` 先在工作区里跑一次未变异的测试计时（`_remember_baseline`），每个文件在 worker-0 里再跑一次（`workers.py` 的 `_probe_worker`，worker 里被测文件是原样字节的副本），之后才跑变异；变异在 `runner.run` 之前写进 worker 的副本，跑完写回原样（`_execute`）。测试命令不知道自己是哪一遍，但能看出跑的代码是不是工作区自己的：不在 worker 里（`<root>/target/mutation-workers/run-*/worker-*`）就是计时那一遍，mutator 从不原地变异；在 worker 里，只有每个普通文件（副本；其余都是指回真实目录的链接）都和真实目录同一位置的文件字节相同，才算没有变异。真实目录里没有的文件、既不是文件也不是目录和链接的东西，都算证明不了，不重试。只有这时才重跑一次，命令的状态取第二次的；变异的运行永远只跑一次，mutator 对每个变异的结论还是它那一次运行的。重跑过的未变异运行记进 `target/unmutated-failures.log`，mutator 步骤不论结论都打印（`mutator-step.ts` 的 `reportNotes`），偶发失败的测试第二次过了也看得见。计时那一遍若重跑，用时算两次的，只会让变异的时限更长。第一次运行里没结束的文件会活到第二次结束，之后看门狗一起收拾（e2e 量过）。
  - 真实场景（桥接程序）：用 mutator 自己的 `create_workers` 给 `src/host/self-check.ts` 建了一个真 worker，在里面按 `mutatorCommand` 跑 `run` 的 31 个测试文件（545 个全过，51 秒），跑完 worker 里没有测试留下的文件，判断是“未变异、会重跑”；副本改一个字节后判断是“有变异、不重跑”。之后删掉了那个 worker。
  - 替代办法（没用上）：mutator 退出 2 之后，门槛只对有变异点却没有快照的文件再跑一次 mutator。

  **3. `new` 名下的杀死也复查**。`scripts/src/mutation.ts` 的 `killedListed` 把迁移里 `new` 名下被杀死的点也交给复看第 3 步（任何失败都算杀死）；复查后存活的回到幸存者里，照 `new` 带标签收进基线；仍被杀死的让改写失败，报 `survivors[i].new: … is killed, by mutator and again in its recheck in a full copy: a test kills it, so it is no survivor`（`listedNew`、`notListed`；原来报的是 “no survivor of this run is …”，分不出是被杀死还是名字对不上）。复查两次超时照旧是没有结论。adopt 加 `new` 时只复查 `new` 名下的杀死。

  **测试**：
  - e2e（`scripts/test/e2e.test.ts`，真 mutator、真 node 测试运行器）：“mutator's unmutated run that fails in its worker names its first failed test last …”：worker 里必失败的测试排第一、后面 7 个文件被取消，日志里 `Worker build failed` 那段末尾有 `test/a.test.ts > fails in a worker` 和错误，步骤记下两次失败；“… fails once in its worker runs again …”：只在 worker 里第一次失败的测试，mutator 照样给出结论（步骤通过）并记下一次重跑；“… runs a failed run again only when its worker holds no mutant …”：同一个偶发失败，副本相同时重跑并通过，副本不同时不重跑、退出非 0、不记；原来的 “ends at its first failed test” 加了检查：两次运行里不结束的文件进程最后都被结束，用时仍在 20 秒内（实测 0.7 秒）。
  - 单元：`test/after-failure.test.ts`（新）、`test/first-failure.test.ts`、`test/mutation.test.ts`、`test/steps.test.ts`、`test/gate-config.test.ts`。
  - 去掉改动测试就失败（手工打，逐个还原）：不打印记录 → 第一条 e2e 失败；不写记录 → 那条 e2e 和单元测试失败；从不重跑 → 4 条失败；总当作未变异 → 3 条失败（含那条 e2e）；`killedListed` 不收 `new` → 2 条失败。
  - scripts 自己的部分 mutator（驱动 `t43c/ws-mutator.ts`，`quality/` 的写被拦下，`FEISHU_CC_GATE_PROCESSES=4`）：先跑改到的 5 个文件，报出新代码的 8 个幸存者（`parseOrder` 两个 `??`、`workerOf` 循环下标和 `?.` 四个、`failedTest` 的 `??` 和 `>`），不改的话票 43 的改写会因此失败；改掉（路径参数用 `filled`，`workerOf` 改成正则，补了 stack 为空串和正好 8 行的测试）后重跑那两个文件，51 个变异全杀死；另 3 个文件只剩基线已有的 `judge` 那条 `??`。
  - 桥接程序的部分 mutator（`src/host/fault.ts`、`src/host/self-check.ts`，`--rewrite-baselines --migrate` 用 adopt 加这两个文件的 6 条 `new`，`FEISHU_CC_GATE_PROCESSES=8` 即门槛默认的 4 个 worker × 2，`nice -n 15`）：00:02–00:24，47 个变异杀死 41、存活 6，6 条 `new` 全对上，金丝雀全绿，步骤通过。新命令真跑通了；`self-check.ts` 的未变异运行这次一次就过，没有重跑记录，`new` 名下也没有杀死要复查（这两条路径靠上面的测试）。跑完 `packages/bridge/quality/` 下仍只有 `gate.json` 和 `unmeasured-baseline.json`。
  - `FEISHU_CC_GATE_PROCESSES=4 npm run check` 通过。

  **给票 43**：变异基线条目原文：0 条（scripts 基线里 `mutator-step.ts judge` 那行没动；`planSecondLook` 那条在 HEAD 上已是 gone）。新入口 `scripts/src/main/after-failure.ts` 在 `scripts/quality/coverage-baseline.json` 加了豁免（同 `first-failure.ts`）。

  - 提交后补：新命令在内核和 mod 里未变异地各跑一遍（照各自 `quality/gate.json` 组出，在真实工作区目录，`nice -n 15`）：内核 358 个、mod 354 个测试全过，退出 0，没有重跑记录，测试数和票 47 那次相同（内核的按名跳过经过两层 shell 也照样生效）。e2e 里等看门狗结束进程的固定 1 秒改成最多 10 秒的轮询，免得负载下偶发失败。

  **没测的**：完整 mutator 和完整检查；内核、mod 在新命令下的 mutator（只跑了上面的未变异运行）；真实负载下的偶发失败重跑（只有 e2e 里人为造的）；Linux（命令用 POSIX `sh`，路径按 `/` 分隔）。
