# 47: 查清桥接程序 mutator 约 11 小时花在哪里，不降标准地缩短它

Status: resolved
Blocked by: 46

## 做成什么

票 43 的探测按门槛参数（4 个 worker，`--test-concurrency=2`，`nice -n 15`）跑桥接程序的 mutator，三次合计约 40600 s，984 个变异点，平均每个变异约 165 worker 秒；而桥接程序全套测试在门槛里约 30–80 s。这还不含复看。完整检查因此从约 4 小时变成约 15 小时，以后每次合并前都要付；票 43 还要连跑两次（改写基线一次、留记录一次）。

先量清时间花在哪里（每个变异跑了哪些测试、多久；超时被记成杀死的变异各等了多久；测试里哪些固定等待在变异下被等满），再缩短。标准不降：杀死的证据不能变弱，被排除出 `run` 的测试要有 `confirm` 照跑，变异点不能少。可以考虑的方向（由量出来的结果定，不是清单）：变异下会被等满的轮询时限、整套测试里少数慢测试、门槛给 mutator 的测试选择或时限算法。

## 依据

- 先读 `brief.md`、`CONTRIBUTING.md`（mutator 一节、`quality/gate.json` 的 `mutator.run`/`confirm`、超时记作杀死）。
- 票 43 的 Comments 里桥接程序部分；探测的日志和数据：`/private/tmp/claude-501/s/796444270905/scratchpad/t43b/`（`run-1.log`、`run-2.log`、`run1-metrics/`、驱动脚本 `bridge-mutator.ts`）。
- 门槛代码：`scripts/src/main/mutator.ts`、`scripts/src/workbench.ts` 及 mutator 的时限算法。

## 在哪里测

门槛和桥接程序的测试。量时间时只跑桥接程序的部分文件，用探测的驱动脚本，`nice -n 15`、并发上限 2；整次 mutator 留给票 43。

## 验收

- [x] Comments 写清量出的分布：前几位耗时来源，各占多少，用什么量的。
- [x] 改动后在同一组文件上前后对比，用时和杀死数都写进提交说明；杀死数不降（除去证实是误记的）。
- [x] 若量出来缩不下来或代价不值，写清理由和预计的完整检查用时，不硬改。
- [x] `npm run check` 通过；动了门槛的，CONTRIBUTING 同步改。

## 不在这张票里

- 负载下的监听误报：票 46。
- 完整检查和基线改写：票 43。

## Comments

- 2026-12-10，主会话开这张票：票 43 桥接程序探测报出约 11 小时；排在票 46 之后，因为那个误报会把变异误记成杀死，也会让量出的时间不准。
- 2026-12-10，实现（票 47）：

  **怎么量的**。驱动脚本照票 43 的 `t43b/bridge-mutator.ts`，另给 mutator 的每次测试运行加了记录（只在临时目录里，没入库）：开始和结束时刻、退出码（没有结束行就是 mutator 到时限杀了进程组）、被变异文件和真实源码的差异（认出是哪个变异）、每个测试一行的用时和结果（另加的 node 测试报告器）。门槛参数不变：4 个 worker、`--test-concurrency=2`、`nice -n 15`。一组 5 个文件、94 个变异：`src/host/log.ts`（30）、`src/host/endpoints.ts`（15）、`src/host/dispatch.ts`（26）、`src/core/decide.ts`（10）、`src/core/waits.ts`（13），快的（核心纯逻辑）和慢的（起真桥接程序的宿主文件）都有。改前在 0eaa68c 上跑，改后在本票的改动上跑，同一台机器、负载均值 2.5–4.7。数据和脚本在 scratchpad `t47/`（`before/`、`after/`、`tools/`）。另有一次只跑 `src/host/lifecycle.ts` 的 4 个变异验证记录方法。

  **改前的分布**（mutator 本身 4449 秒，94 个变异平均每个 166 worker 秒，和票 43 的 165 一致）：
  - 超时：11 个，每个等满时限 660 秒（mutator 的时限是未变异的整套测试单独跑一次用时的 10 倍，那次 66 秒；门槛没给 `--timeout-factor`），共 7260 worker 秒，占 46%。其中 10 个是**有测试失败之后文件永远不结束**：`bridge.test.ts` 或 `config.test.ts` 里一个测试失败（失败前多半先等满 15 秒，`stopAtEnd` 里 `until(lockIsFree, 15_000)`），桥接程序没停下、socket 还开着，这个测试文件就不结束，整次运行只能等到时限。另 1 个是事件循环饿死（`dispatch.ts` 第 100 行 `while (this.pending.size > 0)` 的 `>`→`>=`，在已解决的 promise 上空转，没有一个计时器再触发；验证时 `lifecycle.ts` 第 43 行 `idle` 的 `!==`→`===` 也是这样）。
  - 测试失败而杀死：72 个，共 7240 worker 秒，占 46%，平均 101 秒；第一个失败**被报告**时平均才到第 37 秒（node 按文件顺序报告，真正的失败更早），也就是杀死之后还平均跑了约 64 秒，至少 60% 的时间花在已经定了的结论上。node 没有“第一个失败就停”的选项（`--test-bail` 在 26.13 不存在）。
  - 存活：11 个，共 1142 worker 秒，占 7%，平均 104 秒（4 个 worker 同时跑时整套测试约是单独跑的 1.6–2 倍，最长 136 秒）。
  - 每个文件 mutator 先在未变异的 worker 里单独跑一遍整套测试（5 次各约 65 秒，其间另 3 个 worker 空闲），开头还有一次 66 秒的基线。
  - 复看 645 秒：两条命令各单独跑一次未变异（69 + 69 秒）、4 个金丝雀 143 秒、11 个存活者每个用 `confirm` 再跑**整套**测试加 `feishu-cc.test.ts`（3 轮共 363 秒）。而复看判杀死只看 worker 没跑的文件（`readSecondLook` 的 `confirmed`），桥接程序那就是 `feishu-cc.test.ts` 一个，单独跑约 2 秒。
  - 每个变异跑哪些测试：整套 `run`（mutator 的 `--test-command` 全局一条，不按文件挑）。按静态导入算过按文件挑测试能省多少：核心的每个文件都被 26/31 个测试文件导入（占测试时长 98%），宿主一半文件 12/31（53%），cli 两个 5/31；加权大约只省两成，而且 `loader.ts` 按插件目录 `import()` 夹具插件，静态图看不见，挑漏了杀死会悄悄变少。不做。
  - 等满的固定等待：失败的测试里 `stopAtEnd` 的 15 秒、`until` 的 5 秒、`post` 的 15 秒都会被等满；最贵的不是等待本身，而是之后文件不结束。另外票 46 带来一处变慢：`reload.test.ts` 的 “the core checks the allowlist …” 单独跑要 24 秒（之前不到 3 秒），因为它三次把假时钟拨一天，`ConfigFile` 每 2 秒的比对计时器每次触发 43,200 次，而 `FakeClock.advance` 每次都在全部设过的计时器（只标记、从不删除）里找下一个，越找越长。它是全套测试里 CPU 最重的一个（整套 CPU 时间 29 秒里占大半）。

  **改了什么**（都不改变哪个变异算杀死）：
  1. 门槛：变异的运行在第一个失败的测试处结束（`scripts/src/first-failure.ts` 的 `endRunAtFailure`，入口 `scripts/src/main/first-failure.ts`；`scripts/src/gate-config.ts` 的 `mutatorCommand`）。测试命令把测试运行器的进程号写进 `FEISHU_CC_TEST_RUNNER`（`$$` 是 shell 的，`exec` 后就是运行器的），并预加载这个文件；运行器起的测试文件进程里，一个测试没通过（全局 `afterEach` 看 `t.passed`）或进程以非 0 退出，就给运行器发 SIGTERM，运行器取消其他文件、退出 1，看门狗收拾剩下的。mutator 只看退出码，所以杀死的依据还是“有测试失败”；全过的运行原样跑完；饿死的照旧等时限。测试发起的子进程即使带着同样的参数和环境，它的父进程是测试文件进程而不是运行器，不会触发（e2e 测试里有这一条）。node 把失败的 todo 测试报成没通过（但不算运行失败），所以 mutator 步骤先拒绝会跑到 `test.uncounted` 里测试的 `mutator.run`（`scripts/src/mutator-step.ts` 的 `uncountedRun`）；现在只有内核有 uncounted，它的文件已被排除。
  2. 门槛：复看里存活者的 `confirm` 只跑 worker 没跑的测试文件（`mutator-step.ts` 的 `secondLookCommands`；`mutation.ts` 的 `SecondLookCommands` 多了 `recheck`），一个也没有就不再跑；基线存活者被杀后的复查仍跑全部 confirm 测试（它是任何失败都算）。判定逻辑没动，原来那些文件的失败本来就只记成负载。
  3. 测试：`FakeClock.advance` 删掉已触发和已取消的计时器（`packages/bridge/test/helpers.ts`），那个测试 24 秒 → 2.9 秒，整套测试单独跑 64 秒 → 45 秒，CPU 29 秒 → 10 秒。票 46 依赖的 `pending(ms)` 和比对计时器的行为不变。
  CONTRIBUTING 的 `confirm`、mutator 一节、复看第 2、3 步同步改了；`scripts/quality/coverage-baseline.json` 给入口文件加了豁免（和 `real-dependencies.ts` 一样）。

  **改后**（同一组 5 个文件、同样参数）：mutator 4449 → 1636 秒，复看 645 → 160 秒，mutator 步骤合计 5093 → 1796 秒（−65%）。杀死 83 → 83、存活 11 → 11，按“文件:行 变异”逐个比对完全相同；复看的结论和 11 个存活者也相同。平均每个变异 166 → 52 worker 秒：杀死的 82 个共 3229 worker 秒（66%，平均 39 秒：34 个在 15 秒内，44 个在 40–90 秒（没逐个查为什么晚：可能是第一个失败的测试文件排得靠后，或失败前先等满 5–15 秒的等待）），存活 11 个 1167（24%，平均 106 秒），饿死 1 个 480（10%，时限随基线降到 480 秒）；超时从 11 个降到 1 个。

  **完整的桥接程序 mutator 预计**：按每个文件一次未变异运行（约 48 秒）加 n×52/min(4, n) worker 秒算，46 个文件 984 个变异约 15,300 秒，约 4.2 小时（同样的算法算改前是 12.4 小时，票 43 在票 46 之前的树上实测 11.3 小时）；复看约 2 + 1 次未变异、金丝雀约 100 秒、约 88 个存活者每个约 3 秒，约 4 分钟。完整检查在票 43 原来估的“其余约 4 小时”上加 4.2 小时，至多约 8.5 小时；内核、mod、scripts 的 mutator 也用同一条命令，杀死的变异同样会提前结束，应当更短，没量。这个预计没有用完整运行验证（按规定只跑部分文件）。

  **还剩的、这次没做的**：饿死的变异仍等满 10 倍时限（改后样本里占 10%），降 `--timeout-factor` 会拿存活者被误记成杀死的风险换时间（改后最慢的存活运行 139 秒，时限 480 秒），不做；杀死得晚的那 44 个没逐个查，按测试文件排序之类的优化没试；每个文件一次未变异运行是 mutator 自己的做法（全量约 46 × 48 秒），改不了；负载下整套测试比单独跑慢 2 倍左右的原因没查。

  **给票 43 / 主会话**：
  - 变异基线条目原文：`scripts/quality/mutation-baseline.json` 的 `src/mutation.ts` `planSecondLook` `??`→`||`（equivalent）所在行 `...rechecks.map((s) => mutated(s, commands.confirm ?? commands.run)),` 改成了 `...rechecks.map((s) => mutated(s, commands.recheck)),`，那个 `??` 没了，这条变成“gone”，改写时删掉它（没有对应的新变异点）。桥接程序草稿 `t43/migration-bridge.json` 和内核草稿 `t43/migration-core.json` 里的原文：0 条。新代码里的变异点我手工打过，对应测试都会失败：首次提交时只打了 `endRunAtFailure` 的 7 个，补提交里补齐了 `endRunAtFailure` 新加的主线程判断（2 个）、`uncountedRun`（`!`、`+`）、`mutate` 里那个 `!report`、`secondLookCommands`（两处 `=== undefined`、`||`、`=== 0` 改 `!==` 和改 `1`、`!`），共 18 个；scripts 的 mutator 没跑。
  - 内核 `quality/gate.json` 里 `mutator.run.skip` 那条 R11e 的理由写 “confirm runs it”，但复看判杀死只按文件算，R11e 在 worker 跑过的文件里，它在 confirm 里失败从来杀不了存活者（改前就这样）；现在 confirm 对存活者干脆不跑它（复查仍跑）。CONTRIBUTING 的 `confirm` 一条写明了“只按整个文件算”。要不要让它真能杀，留给主会话定。
  - 没测的：完整的桥接程序 mutator 和完整检查；内核、mod、scripts 在新命令下的 mutator（`scripts/test/e2e.test.ts` 的 “the mutator step runs real mutator …” 用新命令在夹具上跑了真 mutator，过）；Linux。
- 2026-12-10，补（票 47，自查）：node 也在 worker 线程里跑 `--import` 预加载，线程里 `process.ppid` 同样是运行器、环境也一样，于是线程以非 0 退出也会结束整次运行，把存活者误记成杀死。玩具测试复现了（一个全过的测试，里面起一个从文件加载、`process.exitCode = 4` 的 worker，运行被中断；用 `eval: true` 起的 worker 没有触发）。修法：只在主线程生效（`TestProcess.mainThread`，入口传 `isMainThread`）；单元测试加一条，e2e 测试的“全过的运行”加了一个以 4 退出的 worker 线程，去掉判断时这条 e2e 测试失败（实测）。内核的 `test/bounded.test.ts` 用 worker 线程，不在 `mutator.run.exclude` 里，会碰上。桥接程序只有 `config.test.ts` 的 “while write-backs replace the file …” 起一个 `eval: true` 的 worker、最后 `terminate()`；改后那次对比里 5 次未变异运行和 11 个存活者都跑过它并通过，结论逐个相同，所以对比不受这处修正影响，没重跑。另把新命令在每个工作区未变异地跑了一遍（照 `mutatorCommand` 和各自 `quality/gate.json` 组出，并发压到 2，`nice -n 15`）：mod 354 个、scripts 262 个、内核 358 个、桥接程序 543 个测试全过，退出 0，和去掉预加载的同一条命令测试数相同；`uncountedRun` 在四个工作区都是空。
- 2026-12-10，主会话定 R11e：不搬文件，把内核 `quality/gate.json` 里 `mutator.run.skip` 的理由改成实情（复看只跑 worker 没跑的文件，它的文件 worker 跑过，所以没有哪个变异能因它被判杀死；目录步骤的未变异运行仍跑它）。理由：它本就对负载敏感，在复看里失败也不是可靠的杀死证据；搬文件要动内核的测试文件表和目录命令，换来的只是一条弱证据；改前它也从来没在复看里起过作用，现在只是让写下的理由说实话。
