# 50: 桥接程序的测试不再等真实的目录监听事件

Status: resolved
Blocked by: 46

## 做成什么

票 46 之后，产品不再只靠 `fs.watch`：`ConfigFile` 每 `POLL_MS`（2 s）比对一次文件，保存最迟 2.2 s 被读到（spec §16.1“监听”）。但桥接程序里还有一批测试，改完配置后要等真实的监听事件，而且是在假时钟上等，比对的计时器不会走。mutator 大量建删文件之后，fseventsd 有积压，事件晚到 10 s 以上，这些测试就超时。票 43 因此白跑了一次 5 小时的完整检查：复看的金丝雀挂在其中一个上，桥接程序没有结论。快检查也挂过一回，挂了 4 个。

已知的 5 个，名字、断言和当时的条件都在票 43 的 Comments 里：

- `config-update.test.ts` 的 “config.update writes the file …; the echo queues none”
- `config.test.ts` 的 “a configuration invalid at start stalls the bridge …; put right, the start goes on”
- `reload.test.ts` 的 “a file put back the way it was while a reload runs is applied after it …”
- `reload.test.ts` 的 “a new object that clashes with a plugin installed after its own record …”
- `endpoint.test.ts` 的 “a plugin the fault boundary pauses answers what it held at once; retried a minute later …”

找出**所有**这样等待的测试，不只这 5 个：改了配置文件，然后等真实的监听事件或者等 reload 发生。把它们改成确定地驱动读入，比如在假时钟上拨过 `POLL_MS + DEBOUNCE_MS`，让比对读到；票 46 在 `config.test.ts` 新加的测试就是这么做的。也可以用一个测试辅助函数统一做这件事。每个测试原来证明的事都要留住。专门证明监听本身的测试（监听报了就约 200 ms 读到）留一条就够，并写清它在负载下为什么仍然稳定，或者为什么可以接受。产品代码不改。

## 依据

- 先读 `brief.md`、`CONTRIBUTING.md`、spec §16.1。
- 票 46 的 Comments 和提交 4b24566、0eaa68c；票 43 的 Comments（2026-12-11 两次长跑那几条）。
- 现有辅助函数：`packages/bridge/test/helpers.ts`（`FakeClock`、`writeConfig`、`until`、`delivered` 之类）。

## 在哪里测

桥接程序自己的测试。负载下的复现照票 46 的做法：一份副本里 4 遍并跑，每遍 `nice -n 15`、`--test-concurrency=2`。最好再在跑测试的同时制造一次 fseventsd 积压，比如在另一个目录里大量建删文件，做法由你定，规模要有界。门槛外的运行一律 `nice -n 15`、并发上限 2。不跑 mutator、完整检查、catalog 或基线改写。

## 验收

- [x] Comments 列出找到的全部这类测试，以及每个改成了什么。
- [x] 修后，在 4 遍并跑加人为制造积压的条件下连续 3 轮，这些测试都不挂；单独跑照旧全过。
- [x] **变异基线不变旧**：`packages/bridge/quality/mutation-baseline.json` 的每一条都在原地打上，跑本票改过的测试文件，仍然存活。改测试一旦杀死了哪条，就会让 ec05cd3 写的基线变旧，接下来的完整检查必失败。真有这种情况，停下来汇报，不要提交。
- [x] `npm run check` 通过。

## 不在这张票里

- 完整检查：票 43。
- scripts 完整 mutator 留下的进程组：票 51。

## Comments

- 2026-12-11，主会话开这张票：原本打算推迟到 M4 的记录之后，但第一次完整检查就挂在这类测试上，改为现在做，挡票 43。
- 2026-12-11，实现（票 50）。脚本和日志在 scratchpad 的 `t50/` 下，不入库；副本用完已删。

  **找到的全部这类测试**：桥接程序里改完配置再等真实监听事件的，都经 9 个辅助函数（“写一遍，等 `config.event`，每秒没等到就重写，10 次后失败，然后拨 `DEBOUNCE_MS`”），没有别的等法（按 `config.event`、`watch reported`、`DEBOUNCE_MS`、`writeFileSync`、`writeConfig`、`reload`、`save` 搜遍了 `test/`）。按文件，用到的测试数：
  - `reload.test.ts` 的 `save`、`reload`：30 个测试里 28 个（票 43 的两个在这里）；
  - `fault.test.ts` 的 `save`、`reload`：26 个里 9 个；`dispatch.test.ts` 的 `save`、`reload`：17 个里 7 个；
  - `endpoint.test.ts` 的 `reload`：19 个里 6 个（票 43 的金丝雀那个在这里）；`status.test.ts`：3 个里 1 个；`wiring.test.ts`：9 个里 2 个；
  - `loader.test.ts` 的 `saved`：21 个里 3 个；
  - `config.test.ts` 的 `saved`、`delivered`：24 个里 13 个（票 43 的“invalid at start stalls …”在这里）；
  - `config-update.test.ts` 的 `evented`：6 个里 1 个（票 43 的回声测试）。
  没改的：`cli.test.ts` 那个 status 测试用真实时钟，等的是比对（2.2 秒内），给了 10 秒，不等监听；`config.test.ts` 的“a stalled bridge stops … and its watch with it”只断言停下后 300 毫秒内没有事件，事件晚到只会让它照样通过，不会让它挂。

  **改成了什么**：`test/helpers.ts` 加了 `FakeClock.runNow(ms)`（把设给 `ms` 的待到计时器当场跑掉，时钟不动）和 `polled(clock, logFile)`：断言假时钟上恰好有一个 `POLL_MS` 的计时器，当场跑掉，断言 `config.polled` 正好多了一条。9 个辅助函数都改成“写文件 → `polled` → 拨原来那么多（`DEBOUNCE_MS`，`fault.test.ts` 那个可以传 `ms`）”，变成同步的，调用处去掉了 `await`。每个测试证明的事不变：时钟走的和原来一样多，读入的时刻、`loadedAt` 这些断言的时间一个都没改。比对的 `due()` 会先取消之前晚到的事件排下的读，所以一次保存只在拨完时读一次，和真实事件什么时候来无关。保存的内容和最后读入的相同时比对什么都不做，`polled` 当场失败，不会悄悄空过。
  - 为什么不照票里举的例子拨 `POLL_MS + DEBOUNCE_MS`：每次保存时钟就多走 2.2 秒，`DRAIN_MS`（1 s）、例子插件的 `TIMER_MS`（1 s）、故障重试的那几个测试（`RETRY_MS - 2 * DEBOUNCE_MS` 之后保存）这些假时钟上的计时器就会在保存时提前到点，测试证明的事会变，几十处时刻断言也得改。`runNow` 相当于“这次保存正好落在比对到点的前一刻”，比对的相位本来就是任意的；比对要多久才到点由票 46 的那两个测试照真实相位证明，它们没改。
  - `config.test.ts` 里比对推不动的 4 处（内容和最后读入的相同时比对不读）：“each event restarts the 200 ms timer …”改成两次比对当作两次事件（比对和监听走同一个 `due()`）；“the several events of one save …”、写回保持注释那个测试的结尾、`config-update.test.ts` 的回声测试改用 `helpers.ts` 的 `reread`：先写一份别的内容让比对发现，读之前把文件改回去，于是读到的和最后读入的相同、被哈希挡掉。原来这三处断言 `config.unchanged >= 1`，现在是正好多 1。
  - **留下的唯一一个等真实监听的测试**：`config.test.ts` 的“a save through a temporary file, and one the way vim saves by default, are both read”。三次保存（原地写、临时文件改名、vim 那样）都等监听事件，假时钟一直停在第一次比对之前，结尾断言 `config.polled` 是 0，所以读到的都是监听读的。顺序改成原地写在先，启动前的文件也是原地写的，再等启动前这些事件都发完（`eventsPast`：在上一级目录自己挂个监听，等到一个之后写的标记文件的事件）才启动：这样第一次保存的事件只带 `config.yaml` 这个名字。不这么做的话，实测把 `ConfigFile.changed` 的 `name !== CONFIG_FILE` 改成 `===` 这个变异会存活：刚建好的配置目录会报一个名字是 `c`（目录自己）的事件，它触发了读。改了之后这个变异被这个测试杀死（当时 `WATCH_TRIES` 是 30，等满后失败；在副本里测的）。每次最多等 `WATCH_TRIES` = 120 秒，每秒没等到就重写一遍。为什么在负载下仍然稳定：每次等的时候文件已经写好，不管先来的是这次保存的事件还是上一次晚到的，读到的都是这次的内容，时钟只在等到之后才拨；剩下的只有“监听 120 秒一个事件都不报”，这是接受的风险（下面第 2 轮的探测见过 60–104 秒的沉默）。120 秒是按实测定的：和第 1 轮修后的负载同时跑的探测（另起进程，监听一个建好 2 秒的目录，每 2 秒原地写一次，共 140 次）全部收到，中位数晚 4.8 秒，p95 晚 42 秒，最晚 54 秒。这个测试平时约 0.1 秒，负载下第 1 轮 4 遍是 10.6–11.7 秒。

  **负载下的复现**（副本里 4 遍桥接程序的全部测试并跑，每遍 `nice -n 15`、`--test-concurrency=2`；同时另一个进程在 scratchpad 的一个目录里有界地建删 30 万对文件，`nice -n 15`，约 4.5–5.5 分钟，跑完删掉目录）：
  - 修前一轮：4 遍都失败，失败 6、12、13、9 个，共 40 个，每个都是约 10 秒：38 个“the watch reported no event for the save”，2 个“the watch reported the write”。
  - 修后第 1 轮（`WATCH_TRIES` 还是 30）：两遍全过；另两遍各挂 1 个，都是 `endpoint.test.ts` 的“stopping answers the 20 held polls … before the kernel closes”，断言 “stopping did not wait for the drain”（7.4 秒，限 `DRAIN_MS`）。它不改配置、不等监听，见下面“找到的别的问题”。同时跑的探测就是上面那组 54 秒的数字，于是把 `WATCH_TRIES` 定成 120。
  - 改成 120 之后连续 3 轮，12 遍每遍 555 个全过，不同条件下监听那个测试用了 2.9–16.1 秒。第 2 轮同时又跑了一次探测：140 次写入里 118 次收到，中位数晚 3.5 秒，p95 晚 14.8 秒，最晚 22.8 秒，最后 22 次（约 44 秒）在之后的 60 秒里都没收到事件。所以“监听长时间一个事件都不报”在这种负载下确实会出现；监听那个测试每秒重写一次、最多 120 秒，这 4 轮里没碰上。
  - 单独跑：改完后 `npm run check` 的 test 一步（主工作树，`FEISHU_CC_GATE_PROCESSES=4`），桥接程序 555 个全过；改过的 9 个测试文件单独跑一遍（副本里，`nice -n 15`、`--test-concurrency=2`）155 个全过，约 28 秒。

  **变异基线**：`packages/bridge/quality/mutation-baseline.json` 的 94 条，每条用 mutator 自己的找点代码（`mutator.functions.sites_in_file`，只读，经 `.tools/venv`）照门槛的命名（`functionName`、`lineText`、`numbered`）解析到唯一的一段字节，94 条全部唯一对上；然后在主工作树里逐条原地打上，跑本票改过的 9 个测试文件（`nice -n 15`、`--test-concurrency=2`，每条限 300 秒），从备份还原，每条之后 `git diff --quiet -- packages/bridge/src` 都干净（`trap` 管 EXIT、INT、TERM）。结果 94 条全部存活，每条都是 155 个全过（每条 33–35 秒）。基线不会因本票变旧。
  - 反过来，新幸存者：本票之后监听那条路只剩一个测试守着，所以在副本里把 `config-file.ts` 里跟读入有关的 12 个变异（`stop`、`changed`、`poll`、`due`、`read`、`take`、`noticeUnknown`、`fingerprint`、`readText` 里的）逐个打上、跑这 9 个文件：11 个被杀死，存活的 1 个就是基线里已有的 `readText` 的 `&&`→`||`。另外 `start` 的 `true`→`false` 和 `stop` 的 `this.watcher?.close()` 去掉 `?.` 也被杀死。别的源文件没逐个验：别的测试文件只改了保存的方式，假时钟走的和原来一样多。
  - 本票没改 `src/`，基线条目原文里的行一行都没动：0 条。

  **找到的别的问题**（不在本票范围，没改）：`endpoint.test.ts` 的“stopping answers the 20 held polls, kept-alive connections and all, before the kernel closes …”用真实时钟断言收尾在 `DRAIN_MS` 内答完（票 43 的 Comments 里说它是规格 §3.4 `Connection: close` 的证据，所以留着），在修后第 1 轮的人为负载下 4 遍挂了 2 遍（7.4 秒）。修前那一轮它没挂（那一轮挂的 40 个全是等监听的）。它会不会在门槛运行里挂、要不要改，留给票 43 或主会话定。

  **没测的**：监听那个测试在 mutator 运行时的负载下要等多久没量（mutator 的时限按未变异运行算，这个测试平时约 0.1 秒）；探测第 2 次看到的“长时间不报”的原因（fseventsd 丢事件还是只是晚）没查；Linux 上没测；完整检查和 mutator 照规定没跑，留给票 43。
- 2026-12-11，票 50 收尾时补的（提交 065bb63 之后）：
  - `ConfigFile.changed` 的 `!==`→`===` 只剩监听那个测试守着，又在负载下验了一次：副本里打上这个变异，同样 4 遍并跑加 30 万对文件建删，4 遍都只挂这一个测试（“the watch reported no event for the save”，约 125 秒），其余 554 个全过。之后副本删掉。
  - 改正：065bb63 的提交说明写在副本里跑了 `config-file.ts` 的 14 个变异，实际是 15 个（还有 `stop` 里 `this.cancelRead?.()` 去掉 `?.` 那个，也被杀死）：14 个杀死，存活的 1 个是基线里的 `readText`。
  - 第 2 轮探测见过 60–104 秒没有事件，所以 `WATCH_TRIES` 的注释和规格 §16.1 原先只写“最晚 54 秒”不对，已改成把这段沉默写明、作为接受的风险。
  - 给票 43 的门槛时间：监听那个测试最多 4 次等待（`eventsPast` 和三次保存）各 120 秒。票 47 量到 mutator 每次运行的时限是未变异整套测试单独跑一次用时的 10 倍（当时 480–660 秒），复看的是 600 秒。运行在第一个失败的测试处结束，所以 `changed` 那个变异在等满 120 秒后就算杀死。负载下监听沉默得够久时，一次未变异的运行（或存活者的运行）会在这个测试里等上几分钟：两次以上的长沉默才会碰到时限，碰到了就被记成超时（杀死）。这次 4 轮里这个测试最长 16 秒。
  - `endpoint.test.ts` 的 “stopping answers the 20 held polls …” 在修后带负载的 16 遍里挂了 2 遍（都在第 1 轮）。它要是在复看的未变异运行里挂，金丝雀照样会红、桥接程序照样没有结论，和票 43 那次一样；这个本票没改。
