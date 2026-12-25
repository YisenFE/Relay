# 51: scripts 的完整 mutator 不再留下进程组

Status: resolved
Blocked by: 48

## 做成什么

票 43 的长跑里，scripts 每跑一次完整的 mutator，结束前约 2 分钟会留下一组进程：一个 `node -e …spawn('sh'…)` 的组长，加上 worker 里一个被变异过的 `watchdog.ts`。这组进程不占 CPU，但一直留在用户的机器上，违反 CONTRIBUTING“Nothing left behind”。来源是 `scripts/src/watchdog.ts`（或 `main/watchdog.ts`）的某个变异，具体是哪个没查。

先找出是哪个变异、为什么它的进程逃过了 mutator 的进程组清理和门槛的看门狗，再修。产品代码不在范围内。修法由你定，比如让这类测试的子进程处在能被清理的组里，或者给测试加一个收尾。要求修完后同样的变异不再留下任何进程，杀死的证据不能变弱。

## 依据

- 票 43 的 Comments，2026-12-11 第 6 点“留下的进程”。
- `scripts/src/watchdog.ts`、`scripts/src/main/watchdog.ts`、它们的测试，以及 CONTRIBUTING 的 “Nothing left behind” 和看门狗一节。

## 在哪里测

scripts 自己的测试。可以用票 43c 的驱动 `/private/tmp/claude-501/s/796444270905/scratchpad/t43c/ws-mutator.ts` 只对 watchdog 相关文件跑部分 mutator（不写 `scripts/quality/` 下的任何东西），前后各看一次有没有残留进程。一律 `nice -n 15`、并发上限 2。不跑完整 mutator、完整检查、catalog 或基线改写。

## 验收

- [x] 找出是哪个变异、怎么逃掉的，写进 Comments，要有实测。
- [x] 修后对同样的文件跑部分 mutator，跑完没有残留进程；杀死数不降。
- [x] **变异基线不变旧**：`scripts/quality/mutation-baseline.json` 里，本票动过的文件的条目都仍然存活（部分运行的结果可以作证）；本票改到的、作为条目原文出现的行：0 条。若做不到，停下来汇报，不要提交。
- [x] `npm run check` 通过。

## 不在这张票里

- 桥接程序依赖监听的测试：票 50。

## Comments

- 2026-12-11，主会话开这张票：票 43 长跑报出，挡票 43 的完整检查（修它要动 docs 之外的东西，所以要排在记录之前）。
- 2026-12-11，实现者（分支 m4-t51）：
  1. **是哪个变异**：`scripts/src/watchdog.ts` 的 `watchdog` 里 `if (order.mode === 'start')` 的 `=== -> !==`（mutator 报作 `src/watchdog.ts:72 === -> !==`）。它让 `start` 去做 `watch`、不返回。实测：修前对 `src/watchdog.ts src/main/watchdog.ts` 跑部分 mutator（9 个变异全杀），跑完留下两组，各是一个 ppid 1 的 `node -e …spawn('sh'…)`（测试里 `run` 的启动者）、它的 `sh -c "$NODE" … start $$ $PPID; exec …` 和 worker 里的 `watchdog.ts start <sh> <启动者>`，过了启动者的 30 秒仍在（已杀）。在原地套上这个变异直接跑 `test/watchdog.test.ts` 也一样：照测试命令的样子带 `FEISHU_CC_TEST_RUNNER` 和 first-failure 预载跑，留下同样两组（第一个测试失败时第二个测试的 `run` 已经起了，所以是两组）；不带预载普通地跑，`after` 钩子跑到了，什么也不留。
  2. **怎么逃掉的**：三者互相等：`sh` 等不返回的“start”，“start”（实为 watch）等 `sh` 或启动者结束，启动者手里还握着 `sh` 子进程的句柄（ref 的子进程让 node 不退出，`setTimeout` 到了也不退；`node -e` 实测 4 秒对 0.65 秒）。三者都在运行的进程组之外：启动者和 `sh` 各自 `detached`。清理本来靠文件的 `after` 钩子（杀启动者的组），但票 48 之后 mutator 的运行在第一个失败的测试处就被结束，钩子不跑；看门狗只杀运行自己的组。
  3. **修法**：只动测试。`run` 的启动者在 `LIFE_MS`（30 秒）时先 SIGKILL 它起的 `sh` 的组（只在 `sh` 还没结束时，免得组号已归别人），再 `process.exit()`，不依赖被测的看门狗。`children.ts` 只把 `LIFE_MS` 导出。CONTRIBUTING“Nothing left behind”加了一条：起在运行的组之外的进程，不能把结束留给 `after` 钩子。
  4. **修后实测**：同样的部分 mutator 仍是 9 杀 0 存活（`=== -> !==` 仍被杀），跑完等 45 秒，进程表里没有 `watchdog.ts start|watch`、`feishu-cc-watchdog-` 或 `spawn('sh'` 的进程；原地套变异带 first-failure 预载跑，测试失败（退出 1）、45 秒后无残留；不套变异普通地跑 7 个全过、无残留。所有运行都在 `nice -n 15`、并发 2（mutator 用门槛的 `FEISHU_CC_GATE_PROCESSES=4`）下。
  5. **变异基线**：`scripts/quality/mutation-baseline.json` 里没有 `watchdog.ts` 的条目；本票只改测试文件和文档，没有改到任何作为条目原文的行：0 条。改动没有加断言，不会杀死列出的存活者。
  6. **没做的**：别的测试文件（`processes.test.ts`、`mutator-run.test.ts`）也起 detached 的进程，没有按这条规则逐个查；本票的部分运行只变异了看门狗的两个文件，对它们说明不了什么。完整的 mutator 跑完后看进程表就能知道（票 43）。
  7. **门槛**：第一次 `FEISHU_CC_GATE_PROCESSES=4 npm run check` 在 test 步失败，8 个桥接程序的测试等文件监听超时（config、dispatch、fault、loader、reload，正是票 50 的事；另一个门槛同时在跑）。这 5 个文件单独 `nice -n 15` 再跑 118 个全过；第二次完整的 `npm run check` 通过。
  8. **给票 43 的话**：每次留下的是两组，不是一组：第一个测试失败时，first-failure 的 SIGTERM 到达之前同一文件的第二个测试已经调了 `run`。修后正常的运行组最多活 `LIFE_MS`（30 秒），所以完整 mutator 之后看进程表要等 30 秒以上再看。本票没跑完整 mutator，结论来自部分运行。修法只保证测试自己起的脚本和它们的组按时结束；被测代码在自己会话里起的进程（真的看门狗的 `watch`）仍然只靠那段代码结束，现有 9 个变异实测都结束了，但那是逐个成立的，不是构造上保证的（CONTRIBUTING 照此写明）。
