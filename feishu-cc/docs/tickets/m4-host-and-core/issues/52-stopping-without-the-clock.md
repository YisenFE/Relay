# 52: 停机不等排空，用不受负载影响的办法证明

Status: resolved
Blocked by: 50

## 做成什么

`packages/bridge/test/endpoint.test.ts` 的 “stopping answers the 20 held polls, kept-alive connections and all, before the kernel closes: no 500 ABORTED, exit 0” 用真实时钟断言 `Date.now() - since < DRAIN_MS`，证明收尾没有等内核的排空（5 秒）。负载下它用了 7.4 秒、失败：票 50 的负载复现里 16 遍挂了 2 遍（见票 50 的 Comments）。它要是挂在完整检查复看的金丝雀里，桥接程序就没有结论，票 43 约 6 小时的完整检查白跑；别的测试已经这样白跑过一次。

换一种负载打不破的办法证明同一件事：收尾放手让挂着的轮询作答，而不是等排空。可以给这个测试一个远长于任何负载延迟的排空（如果测试设得了排空），或者从回答、日志里证明，或者用假时钟驱动。产品代码不改；不改产品就做不到不靠计时证明的，停下来汇报。另外搜桥接程序测试里别的真实时钟时间断言（`Date.now()`、`performance.now()` 和一个上限比），在 Comments 里列出并写判断；同样脆弱的，按同样的规矩修。

## 依据

- 先读 `brief.md`、`CONTRIBUTING.md`、spec §3.4“收尾”、§5.2“放手信号”“调用约定”。
- `packages/bridge/src/host/bridge.ts` 的 `Bridge.stop`，`src/host/endpoints.ts` 的 `SessionEndpoints`，`src/host/server.ts` 的 `stopServing`、`write`，`src/host/dispatch.ts` 的 `Dispatch.close`；内核的排空（`packages/kernel/src/runtime.ts` 的 `Runtime.retire`）。
- 票 50 的 Comments（负载复现、变异基线的做法和脚本）。

## 在哪里测

桥接程序自己的测试。负载复现照票 50：一份副本里 4 遍桥接程序的全部测试并跑，每遍 `nice -n 15`、`--test-concurrency=2`，同时有界地建删文件制造 fseventsd 积压。门槛外的运行一律 `nice -n 15`、并发上限 2。不跑 mutator、完整检查、catalog 或基线改写。

## 验收

- [x] 这个测试不再用真实时钟断言收尾的时长，照样证明收尾不等排空；收尾真的等排空时（在产品里原地改、跑完还原）它失败。
- [x] Comments 列出桥接程序测试里别的真实时钟时间断言和判断；同样脆弱的已修。
- [x] 修后，4 遍并跑加人为制造积压连续 3 轮，改过的测试都不挂。
- [x] **变异基线不变旧**：`packages/bridge/quality/mutation-baseline.json`（ec05cd3）的每一条都在原地打上，跑本票改过的测试文件，仍然存活；每条之后 `git diff --quiet -- packages/bridge/src` 成立。有哪条被杀死就停下来汇报，不提交。
- [x] `npm run check` 通过。

## 不在这张票里

- 完整检查：票 43。

## Comments

- 2026-12-11，主会话开这张票：票 50 的负载复现里这个测试挂了 2 遍，它在复看的金丝雀里挂就会让票 43 的完整检查没有结论，挡票 43。
- 2026-12-11，实现（票 52）。脚本和日志在 scratchpad 的 `t52/` 下（照搬票 50 的 `t50/bin/`，只把目录改成 `t52`、给 `mutants.sh` 加了 `SITES` 参数，另加 `pm.py`/`pm.sh` 原地改产品、`fsites.py` 按函数列变异点），不入库；副本用完已删。

  **三条路里走得通的一条**：
  - 测试设不了排空：排空是内核的 `drainTimeoutMs`（默认 5000），桥接程序造内核时不传它（`packages/bridge/src` 里没有这个词），要设就得改产品。
  - 假时钟驱动不了排空：内核的排空用的是全局的 `setTimeout`（`packages/kernel/src/runtime.ts` 的 `within`），不是宿主的 `Clock`。用 node 的假定时器接管全局 `setTimeout` 会连 HTTP、`sleep`、`until` 一起接管，这个测试走真的 socket，不可行。
  - 从回答和日志证明，走得通，不改产品：夹具的轮询处理函数只在放手信号中止时作答；放手要是没在排空到点之前来，内核到点就以 `ABORTED` 中止这次调用、当场拒绝（`Runtime.retire`，处理函数之后给什么都不算），本机接口答 `500 ABORTED` 并记 `endpoint.failed`。所以“20 个都是 200 且 `released: true`、没有 `endpoint.failed`”本身就说明放手在排空到点之前，和机器多忙无关。原来的计时断言在这之上什么也没多证明，只多了负载下的误报。

  **改了什么**（只动测试和文档）：
  - `endpoint.test.ts` 的“stopping answers the 20 held polls …”：去掉 `Date.now() - since < DRAIN_MS`；回答的断言加上每个都带 `Connection: close`，再断言没有 `endpoint.failed`。加 `Connection: close` 是因为计时断言原来还守着规格 §3.4 的另一条：收尾之后写出的回答关掉 keep-alive 连接（`server.ts` 的 `write`），不关的话收尾要等 Node 的 keep-alive 超时（5 秒）。现在直接看回答头。`helpers.ts` 的 `Reply` 为此多了 `connection`（回答的 `Connection` 头），别的测试没有整个比较 `Reply` 的，读不到这个字段，行为不变。
  - `DRAIN_MS` 常量没人用了，删掉；`releasedReply` 的注释写明为什么看回答不计时。

  **别的真实时钟时间断言**（按 `Date.now()`、`performance.now()`、`hrtime`、`new Date()` 搜遍 `packages/bridge/test/`）：
  1. `endpoint.test.ts` 的“a plugin the fault boundary pauses answers what it held at once …”：`Date.now() - since < DRAIN_MS`（5 秒）。同样脆弱：票 50 的 24 遍负载运行里这个测试整个最长 5.6 秒（计时那段是其中一部分）。同样多余：后面紧跟着断言 `[200, true]`。**已修**，同上，加断言没有 `endpoint.failed`。
  2. `dispatch.test.ts` 的“stopping aborts the calls in flight without recording them …”：`Date.now() - began < 2000`。上限更紧，票 50 的负载运行里这个测试整个最长 1.75 秒。它不是多余的：去掉 `Dispatch.close` 里的中止，处理函数等到排空（5 秒）被内核中止，`heard` 照样是 `held:aborted`、`dispatch.refused` 照样空，只有时间不同。**已修**：夹具 `sessioner` 在中止原因是内核的错误时记下 `reason:<会话>`；宿主中止给的是普通 `Error`，排空给的是 `ABORTED`。测试改成断言 `reason:s1` 没有记。
  3. `cli.test.ts` 的“run starts the bridge; status shows …”：`|Date.now() - started| < 60_000`，查的是启动时间是不是个像样的时间戳。没改：60 秒的上限对的是一次 `run` 加一次 `status`，票 50 的负载运行里整个测试最长 4.2 秒，差一个数量级还多。
  4. 不是断言、是等待的（列出供参考，没改）：`helpers.ts` 的 `until`（默认 5 秒，`held` 也用它）、`config.test.ts` 的 `delivered`（等监听，票 50 定的 120 秒）、`cli.test.ts` 那个 10 秒的 status 循环（票 50 判过）。它们在负载下只会等得更久，到上限才失败；票 50 的 24 遍负载运行日志里没有一次 `condition not reached`。把 `until` 的默认值调大会让靠它超时被杀的变异每个都多花时间，不值得无凭据地调。另外 `sleep(n)` 之后断言“什么都没发生”的那些，负载只会让它们照样通过，不会误报。

  **收尾真等排空时测试失败**（`pm.sh`：在主工作树原地改产品，只跑那一个测试，`nice -n 15`、`--test-concurrency=2`，跑完 `git checkout` 还原、`git diff --quiet -- packages/bridge/src` 成立）：
  - `Bridge.stop` 去掉 `this.sessionEndpoints?.close()`：20 个回答都是 500、没有 `released`，失败在新断言上（7 秒）。
  - 把它挪到 `await this.engine?.settled()` 之后：同样 500，失败（6 秒）。
  - `server.ts` 的 `write` 去掉 `if (!server.listening) response.shouldKeepAlive = false`：回答带 `keep-alive`，失败在新断言上。
  - `Dispatch.close` 去掉中止那一行：`reason:s1` 是 `{ code: 'ABORTED', scope: 'root/session:s1' }`，失败在新断言上。
  - 故障边界那个：`Bridge` 里去掉 `endpoints.committed(plugins)`：回答 `[500, undefined]`，失败在新断言上。

  **变异基线**：`t52/sites.json` 用票 50 的 `resolve.py` 重新解析，94 条全部唯一对上、和票 50 的完全相同（`packages/bridge/src` 自 ec05cd3 没动过）。在主工作树逐条原地打上，跑本票改过的两个测试文件（`endpoint.test.ts`、`dispatch.test.ts`，`nice -n 15`、`--test-concurrency=2`，每条限 300 秒），还原，每条之后 `git diff --quiet -- packages/bridge/src` 都成立：**94 条全部存活**，每条都是 36 个全过（7–15 秒）。机器上当时没有别的测试在跑。
  - 反过来，新幸存者：去掉的断言原来可能是某些变异的唯一杀手。把 `Bridge.stop`、`Bridge.quiet`、`SessionEndpoints.close`、`SessionEndpoints.call`、`Dispatch.close`、`Dispatch.send`、`server.ts` 的 `write` 里的全部 22 个变异（`fsites.py` 照门槛的命名列出；`swap`、`committed`、`stopServing` 里没有变异点）原地打上跑改过的两个文件：19 个杀死，存活 3 个：`Bridge.stop` 的 `this.late = true`→`false`、`this.options.exit(1)`→`exit(0)`（都在收尾超时那条路上，这两个文件里假时钟从不走到 `STOP_LIMIT_MS`），和 `this.store?.close()` 的 `?.`→`.`（只在状态库停工、没有库时有差别）。这 3 个用改之前的两个文件跑也照样存活：它们不在 ec05cd3 的基线里，就是当时整套测试里别的文件杀死了它们，本票没改那些文件，不受影响（具体是哪个文件杀的没逐个查）。
  - 本票没改 `src/`，基线条目原文里的行一行都没动：0 条。

  **负载下**（副本里 4 遍桥接程序的全部测试并跑，每遍 `nice -n 15`、`--test-concurrency=2`；同时 `nice -n 15` 有界地建删 30 万对文件，约 4.7–5 分钟，跑完删掉目录；照票 50 的 `round.sh`）：连续 3 轮，12 遍每遍 555 个全过。改过的三个测试最长：收尾那个 1.8 秒，故障边界那个 2.0 秒，分发队列那个 0.8 秒。说实话，这 3 轮的负载比票 50 挂掉那一轮轻（那一轮收尾那个用了 7.4 秒），这里没有复现出超过排空的时长；但新断言不看时间，时长多少都一样，这 3 轮证明的只是它们在负载下照样通过。

  **没测的**：完整检查和 mutator 照规定没跑，留给票 43；Linux 上没测；上面那 3 个非基线幸存者具体被哪个文件杀死没逐个查。
- 2026-12-11，票 52 收尾时补的（提交 1c2ebc8 之后）：
  - **收尾超过 5 秒时新断言照样通过，实测**：上面 3 轮负载都没把收尾拖过排空，所以又在主工作树原地做了两个改动（`pm.sh`，跑完 `git checkout` 还原，`git diff --quiet -- packages/bridge/src packages/kernel/src` 成立）：
    - `Bridge.stop` 在 `settled()` 之后多等 6 秒真实时间：收尾那个测试通过，用了 6.1 秒。原来的计时断言在这里必挂。
    - 内核 `Runtime.retire` 先起排空的计时器、再同步空转 6 秒才去等（模拟进程在排空到点前后一直抢不到 CPU）：`endpoint.test.ts` 19 个全过（收尾那个 6.1 秒，故障边界那个、换代那个各 12.1 秒），分发队列那个收尾测试也通过（6.1 秒）。也就是从放手到调用结束之间全是微任务，排空的计时器就算过期也排在它们后面；故障边界、换代这两条路上也没有宏任务的间隙。
  - 新幸存者那一轮只扫了收尾路上的 22 个变异点，没扫故障边界那条路（`tappersOf`、驱动、故障边界的函数）。那边去掉的只是一句 `< DRAIN_MS`，而紧跟着的 `[200, true]` 本身就蕴含放手先于排空，所以那句计时不可能是哪个变异的唯一杀手。
  - 被时限杀掉的变异运行（`fmut` 的第 8 个，22:34）在 `$TMPDIR` 留下两个 `fcc-*` 测试目录（`after` 钩子没跑），已按字面路径删掉；`/tmp/feishu-cc-test-*` 没有；没有留下进程。
  - 改正：1c2ebc8 的提交说明写“spec 3.4 and 5.4”，分发队列收尾那一条其实在 §5.2（宿主层）里。
