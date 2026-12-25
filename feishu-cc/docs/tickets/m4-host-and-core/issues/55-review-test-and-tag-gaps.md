# 55: 评审指出的测试和标签缺口：作废句柄、监听防抖、重试计时、配置标签、停机释放

Status: resolved
Blocked by: 52

## 做成什么

M4 的评审（Fable，2026-12-12，报告在 scratchpad 的 `review/m4-review.md`，不入库）在 HEAD b80797a 上找到几处 [已测试] 标签说得比测试多、几处没被测试守着的行为。这张票处理其中的发现 3、4、5、6、9 和小毛病里的 “a stalled bridge stops… and its watch with it” 一条（发现 1 另有一张票）。每一处要么加一条真能证明规格说法的测试，要么把标签改回 [设计] 并写明理由；能测的先测。

- **发现 3**：规格 §5.2 “作废的存储句柄抛 `KernelError`（`STALE`），故障边界跳过它，旧一代的定时器不会停掉新一代”。现在一半测句柄抛什么（只比 `code` 和 `message`，只测了写），一半把夹具自己 `new` 的 `KernelError` 送进故障边界，两半没接起来。要一条测试让旧一代的定时器经真句柄读、写各一次，抛出的错误交给故障边界，插件仍 `active`。
- **发现 4**：票 50 之后，“监听事件经 200 毫秒防抖才读”只在定时比对那条路上有测试。监听的那条测试要断言事件到了、防抖没到点时还没读。
- **发现 5**：“60 秒后重试”那条测试里差 1 毫秒的断言是空的（停用还没出队，重试到点了也看不出来）；`RETRY_MS`、`REPEAT_MS`、`KEEP_SETTLED_MS`、`WAITS.spawn` 只经导出常量引用，数字本身没被钉住。
- **发现 6**：§16.1 “读不到文件也记哈希”没有测试；“不和正在生效的比”引的测试要核对它是不是真的守着这一点，引真守着的。
- **发现 9**：停机时三项释放没有测试：`ConfigFile.stop` 取消排上的防抖读，`FaultBoundary.close` 结束 60 秒重试，`Bridge.goOn` 的 `stopping` 判断。
- **小毛病**：`config.test.ts` 的 “a stalled bridge stops as a running one does, and its watch with it” 只等 300 毫秒，分辨不出监听关没关。

产品代码不改。规格的标签和引用同步改。

## 依据

- 评审报告的发现 3、4、5、6、9 和小毛病一节；`CONTRIBUTING.md`；规格 §5.2 “工厂收到的东西”“故障边界的实现”、§16.1 “监听”和它的实现段。
- `packages/bridge/src/core/plugin-store.ts` 的 `PluginStore.check`，`src/host/config-file.ts` 的 `ConfigFile`，`src/host/fault.ts` 的 `FaultBoundary`，`src/host/bridge.ts` 的 `Bridge.goOn`、`Bridge.quiet`。
- 票 50、52 的 Comments（变异基线的做法和脚本）。

## 在哪里测

桥接程序自己的测试。门槛外的运行一律 `nice -n 15`、`--test-concurrency=2`。不跑 mutator、完整检查、catalog 或基线改写。

## 验收

- [x] 每条新测试在评审说的那个变异下失败（原地打上、跑、还原），不打时通过。
- [x] 规格里这几处的标签和引用照实：有测试证明的写明是哪条测试，没有的改回 [设计] 并写明理由。
- [x] **变异基线不变旧**：`packages/bridge/quality/mutation-baseline.json` 的每一条都在原地打上，跑本票改过的测试文件，仍然存活；每条之后 `git diff --quiet -- packages/bridge/src` 成立。有哪条被杀死就停下来汇报，不提交。
- [x] `npm run check` 通过。

## 不在这张票里

- 发现 1（启动时同一条消息被路由两次）：另一张票。
- 完整检查：票 43。

## Comments

- 2026-12-12，主会话开这张票：评审的发现 3、4、5、6、9 和一条小毛病，都是测试和标签的缺口，挡票 43。
- 2026-12-12，实现（票 55）。只改测试和文档，产品代码一行没动。脚本和日志在 scratchpad 的 `t55/` 下（照搬票 52 的 `bin/`，`REPO` 改成第二工作树，`pm.py` 换成本票的变异），不入库。

  **每条发现怎么处理的**（测试都在 `packages/bridge/test/` 下；“变异”都是原地改产品、跑那个测试文件、从备份还原，每次之后 `git diff --quiet -- packages/bridge/src` 成立）：
  - **发现 3**：新夹具 `fixtures/fault-plugins/lingerer/`（读 `takeover`，每一代留两个不取消的定时器，10 分钟后读、20 分钟后写自己的存储），新测试 `fault.test.ts` 的 “an old object's timers read and write through its switched-off store handle: the STALE they throw is skipped, the new object runs on”。换代之后旧一代的读和写各抛一次，测试把抛出的错误原样当作未捕获的异常交给故障边界：仍是 `active`、`held` 为 `null`、没有提示、没有退出、日志两条 warn 的 `fault.skipped`（首行 `KernelError: …: lingerer`），旧一代的 `late-1` 没写进去，新一代自己的定时器照常写下 `late-2`。变异：`PluginStore.check` 改抛 `Object.assign(new Error(…), { code: 'STALE' })`，失败在 `active` 那一句（实际 `disabled`），28 过 1 挂。没放进 `reload.test.ts` 的 `keeper`：`FakeClock.advance` 在第一个抛错的定时器处停下，给 `keeper` 加第二个定时器，它会在那个文件之后的 `polled()` 里抛出来。
  - **发现 4**：`config.test.ts` 的 “a save through a temporary file, and one the way vim saves by default, are both read” 三次保存各自在监听报了之后调新的辅助函数 `debounced`：配置还是原来的，拨到差 1 毫秒仍没读、读的次数没变，再拨 1 毫秒正好读一次。`delivered` 返回和这几步之间没有 `await`，后来的事件插不进来，负载下也一样。变异：`ConfigFile.changed` 里 `this.due()` 换成 `this.read()`，失败在 “the event came: not read at once”。
  - **发现 5**：
    - “a minute after the first fault …” 里那句空断言删了：拨到 `RETRY_MS - 1` 时停用还没出队，什么都看不出；计时改成提前 1 毫秒时那一条照样过，本票复现了。这个测试的用处是“停用还没做完，60 秒就走完”那条时序，所以照旧一次拨满 60 秒、中间不 `idle()`，注释写明边界在下一条。
    - 新测试 “the retry comes a minute after the fault, not a millisecond sooner”：停用做完之后 `walk(RETRY_MS - 1)` 仍是 `disabled`、`setups` 为 1，`walk(1)` 后 `active`、`setups` 为 2。变异：`FaultBoundary.later` 的 `RETRY_MS` 换成 `RETRY_MS - 1`，失败在差 1 毫秒那一句（实际 `active`）。
    - 字面值：`RETRY_MS` 60 000 钉在上面那条里，`REPEAT_MS` 3 600 000 钉在 “a fault more than an hour after the last counts as the first again” 里，`KEEP_SETTLED_MS` 7 天钉在 `core-restart.test.ts` 的 “a row settled more than 7 days ago is deleted …” 里，`WAITS` 的四项（续接 2 分钟、报上 30 秒、选会话 24 小时、开会话 2 分钟，连同去向）在 `core-waits.test.ts` 新加的 “the limits of the waits are the spec’s: …” 里一起钉住。值取自规格 §5.2、§4.2、§4.4，和代码一致，没有对不上的。照评审的改法各改一次（`RETRY_MS` 30 秒、`REPEAT_MS` 30 分钟、`KEEP_SETTLED_MS` 1 天、`WAITS.spawn` 90 秒），各自失败在钉的那一句。
  - **发现 6**：
    - 读不到也记哈希：新测试 `config.test.ts` 的 “deleted, then put back as it was, the file is taken in again: the read that failed was the last one taken in”。删掉后状态是“配置文件不在”；原样放回，比对发现变化、读入，`config.loaded` 多一次，`pending` 回到 `null`。变异：`take` 里读不到时不记哈希（`if (typeof text === 'string') this.lastHash = hash`），比对发现不了放回的文件，失败在 `polled` 的 “the poll found the file changed”。
    - “不和正在生效的比”：先核对，再改引。变异是在 `Bridge.goOn` 里加 `if (JSON.stringify(config) === JSON.stringify(driver.inEffect)) return`（读到的和配置驱动正在生效的相同就不排重载）。跑 `reload.test.ts`、`config.test.ts`、`config-update.test.ts`，挂 3 个：评审点名的 “of the reloads queued while one runs only the last is made”、“an upgrade the kernel refuses fails the reload: …”，加上 `config.test.ts` 的 “made invalid while running, …”（评审说“另外三条”只点了两条的名，第三条是这条）。原先引的 “a file put back the way it was while a reload runs …” 照样过：挂着的那次重载卡在第 2 步时，第 1 步已经让它的配置生效，改回的那份和生效的不同。规格改引这三条，写明原引的为什么分辨不出。
  - **发现 9**：
    - `ConfigFile.stop`：新测试 `config.test.ts` 的 “stopping cancels a read the debounce has made due: the file is not read after”。比对排上读，假时钟上有一个 200 毫秒的计时；收尾之后没有了，拨过去也不读。变异：去掉 `stop` 里的 `this.cancelRead?.()`，失败在 “stopping cancelled it”。
    - `FaultBoundary.close`：新测试 `fault.test.ts` 的 “stopping ends the retry a fault set: no timer waits for it any more”，看假时钟上 60 秒的计时（`FakeClock.pending(RETRY_MS)`）：收尾前 1，收尾后 0。收尾之后内核和 socket 都没了，计时到点时重试只会走 `Driver.again` 里 `closed` 那条返回，看不到别的差别，所以直接看计时。变异：去掉 `close` 里结束各停的那一行，失败在 “stopping cancelled it”。
    - `Bridge.goOn` 的 `stopping`：`quiet()` 先取消了监听、比对和防抖读，收尾时还能进 `goOn` 的只有写回（排空期间跑完的调用经 `config.update` 写）。新测试 `config.test.ts` 的 “a write-back while the bridge stops is taken in, and queues no reload”：发 SIGTERM 后当场 `bridge.config.write` 一个没有插件目录的 `plugins.ghost`，写成功、`config.loaded` 是 2，没有 `config.unknown-plugin`，以 0 退出。变异：去掉 `this.stopping ||`，那次重载照跑、发出提示，失败在 “no reload ran for it”。测试直接调 `ConfigFile.write`，没经插件的 `config.update`：两者到 `goOn` 是同一个入口（`loaded`），规格 §4.3 票 39 一条写明了。
  - **小毛病（停工的桥接程序关监听）**：改成看进程的活动句柄，一个打开的 `fs.watch` 是一个 `FSEventWrap`：启动前记下个数，启动后多一个，收尾后少回去。原先写文件后等 300 毫秒看有没有 `config.event`，删了。关掉的句柄要等事件循环一轮的收尾阶段跑完关闭回调才离开列表，那一阶段排在本轮的 immediate 之后，而停工的桥接程序收尾时一个宏任务都不等，所以断言前等两次 `setImmediate`。只等一次时 3 次都失败，等两次 3 次都过；这是事件循环的阶段顺序，和负载无关。变异：去掉 `stop` 里的 `this.watcher?.close()`，失败在 “stopped, it watches nothing”，随后这个测试文件的进程因开着的监听不退出，到 200 秒的时限被杀（mutator 里首个失败就结束运行）。

  **不带变异时都过**：改过的 4 个文件（`config.test.ts` 27 个、`fault.test.ts` 29 个、`core-restart.test.ts` 和 `core-waits.test.ts` 共 40 个）单独跑全过；`npm run check` 通过。

  **变异基线**：`t55/sites.json` 用票 50 的 `resolve.py` 在本工作树重新解析，94 条全部唯一对上，和票 52 的 `sites.json` 内容相同（`packages/bridge/src` 自 ec05cd3 没动过）。在本工作树逐条原地打上，跑本票改过的 4 个测试文件（`nice -n 15`、`--test-concurrency=2`，每条限 300 秒），还原，每条之后 `git diff --quiet -- packages/bridge/src` 都成立：**94 条全部存活**，每条都是 96 个全过（9–27 秒）。
  - 反过来查新幸存者：本票删了两处断言（发现 5 的空断言、停工监听那条的 300 毫秒等待），它们可能是某些变异唯一的杀手。把 `ConfigFile.stop`、`ConfigFile.changed`、`ConfigFile.start`、`FaultBoundary.close`、`FaultBoundary.later`、`Bridge.quiet` 的全部 9 个变异点（照门槛的命名列出）原地打上，跑改过的 `config.test.ts`、`fault.test.ts`：8 个被测试断言杀死（其中 6 个断言失败后进程不退出，到时限被杀），1 个存活，是基线已有的 `FaultBoundary.later` 的 `?.`→`.`（`defensive`）。
  - 本票没改 `src/`，基线条目原文里的行一行都没动：0 条。

  **没测的**：完整检查和 mutator 照规定没跑，留给票 43。Linux 上没测：`FSEventWrap` 是 Node 的 `fs.watch` 句柄在各平台上的名字，但只在 macOS 上跑过。负载下的多轮复现没做：新断言都不看真实时钟，监听那条在 `delivered` 之后到断言之间没有 `await`。被时限杀掉的变异运行在 `$TMPDIR` 留下的 4 个 `fcc-*` 目录（配置、故障两个测试文件各两个，时间对得上）已按字面路径删掉；另有一个 06:09 的 `fcc-gw3DH3`（核心接缝的库）对不上本票的哪次运行，没动。
  - 票 43 的 Comments 里退出标准第 3 条写的 “60 秒后重试：…‘a minute after the first fault …’。差 1 毫秒时还没拉起”，差 1 毫秒那半句现在由 “the retry comes a minute after the fault, not a millisecond sooner” 证明，票 43 收尾时改引。
