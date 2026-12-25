# 41: 可观测性：完整的状态汇总，日志按天轮转，`feishu-cc logs`

Status: resolved
Blocked by: 31, 32, 40

## 做成什么

`feishu-cc status` 拿到的是规格 §18 定的完整状态汇总，日志按天轮转，能用 `feishu-cc logs` 跟着看。做完之后能看到：

- **状态汇总**经管理端点 `POST /admin/status` 取，停工状态下也能取，含这几部分：
  - 桥接程序自身：版本、进程号、启动时间、是否处于停工状态及原因；
  - 配置：生效的那份是什么时候读进来的；文件里有没有一份更新的没生效、原因是什么；
  - 插件：每个插件的状态和理由（来自 `explain()`），被故障边界停用的标明暂停中、等重试还是已一直停用，因为抢键被停用的也标明；记在 `core` 名下的错误数不当作核心的故障显示（内核把每次被拒的服务调用都记在提供方账上）；
  - 会话：已知的会话数、各处在什么情况（attached/blocked/detached）、开着几个会话作用域；
  - 队列：各状态的入站消息数；
  - 最近的问题：宿主提示、内核 `onError` 报的、分发队列自己记下的被拒调用，最近若干条。
- **`feishu-cc status`** 在三种情况下各说清楚：在运行（上面的汇总，人读得懂的排版）；停工（停工和原因，三种原因各自的说法）；没运行（令牌文件不在或连不上：“桥接程序没在运行”）。
- **日志**：JSON 行，字段有时间、级别、插件、会话 ID、事件和错误；写到日志目录的 `bridge.log`，按天轮转，保留 14 天；`log.include_content` 为假（默认）时不写消息正文。
- **`feishu-cc logs`**：跟随查看日志，桥接程序没运行时也能用。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §18 全文；§3.3（日志路径、保留 14 天）；§3.5 的 `status`、`logs`；§3.4“停工状态”；§5.2“工厂收到的东西”的 `log`；§16.2 `log.include_content`；§17 第 3 条（日志默认不写消息正文）。
- plan M4 第 5 条最后一句（日志和按天轮转；`status`、`logs`），退出标准第 7 条第 5 点（`status` 经管理端点拿到状态汇总，停工状态下也能）。
- 决策票 12（管理端点）、13（`status` 怎么判断没运行）。

## 在哪里测

brief 的两处接缝：

- **宿主**：从“启动桥接程序”入口测，经 Unix socket 取 `POST /admin/status`，检查各部分都在且与事实一致：用夹具插件制造一个被故障边界停用的插件（经假的进程事件来源）、一个因抢键停用的插件、一份没生效的配置、几个不同 `liveness` 的会话和不同状态的入站消息、一次观察钩子超时，再看汇总。日志轮转用假时钟跨过一天，检查新文件和 14 天前的文件被删；`include_content` 默认时日志行里没有消息正文。
- **命令行**：把 `feishu-cc` 当子进程跑：`status` 在运行、停工（至少一种原因）、没运行三种情况下各说什么；`logs` 在桥接程序没运行时也能打印已有的日志并跟随新写入的行（有界地等待新行，测完结束子进程）。命令行测试的路径都指到临时目录。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] `POST /admin/status` 的结果含桥接程序自身、配置、插件、会话、队列、最近的问题六部分，各部分的值与测试制造的事实一致。
- [x] 被故障边界停用的插件在汇总里标明是等重试还是已一直停用；因为抢键停用的标明原因。
- [x] 一份校验通过但没生效的配置：汇总的“配置”部分写明有更新的文件没生效和原因。
- [x] 记在 `core` 名下的被拒调用不显示成核心的故障。
- [x] 观察钩子超时、内核 `onError`、宿主提示都出现在“最近的问题”里，条数有上限。
- [x] `feishu-cc status` 在运行时打印汇总；停工时打印停工和原因（库比代码新、库打不开、配置无效各自的说法）；没运行时打印“桥接程序没在运行”。
- [x] 日志是 JSON 行，字段含时间、级别、插件、会话 ID、事件、错误；跨过一天后写到新文件，超过 14 天的被删。
- [x] `log.include_content` 为假时，入站消息的处理日志里没有消息正文；为真时有。
- [x] `feishu-cc logs` 在桥接程序没运行时也能打印已有日志，并跟随新写入的行。
- [x] `npm run check` 通过。

## 不在这张票里

- 终端里的 `/feishu status`、单聊主界面的 `/status`：M6、M7（数据来自同一份汇总）。
- 汇总里的“飞书连接”：M5。
- LaunchAgent 的标准输出和标准错误去哪：M7。

## Comments

- 2026-12-09，票 26：`POST /admin/status` 已有 `bridge.stalled`（`null` 或 `{ reason, message }`）和 `problems`（每条 `time`、`event`、`message`，由 `src/host/problems.ts` 的 `Problems` 记，不设上限）。`feishu-cc status` 停工时退出码定为 0（规格 §3.5），合三种情况验收时可以改。
- 2026-12-09，票 26、27 合并：`problems` 现在最多留 20 条（`src/host/problems.ts` 的 `RECENT_PROBLEMS`，票 27 定），每条仍是 `time`、`event`、`message`；`bridge.stalled` 的 `reason` 多了 `config-invalid`。两种停工同时成立时 `bridge.stalled` 只给状态库的那一种，配置的问题在 `config.pending`（规格 §3.4“停工状态”）；本票合三种情况验收时若要 `status` 列出全部原因，从那一段重提。
- 2026-12-09，票 30：`POST /admin/status` 多了 `sessions`，现在只有 `scopes`（开着的会话作用域数，数内核 `explain()` 里根下 `session` 种类的作用域），`feishu-cc status` 还不印；“最近的问题”里多了分发队列记的 `dispatch.refused`（`Problems.record`，不是宿主提示、不广播 `host.notice`），内核 `onError` 的还没进去。
- 2026-12-09，票 31：内核 `onError` 进“最近的问题”已在票 31 做（`src/host/fault.ts` 的 `FaultBoundary.reported`：先 `Problems.remember`，事件 `kernel.error`，再记一行 error 的日志，都在 try/catch 里）；`ACTIVATION_FAILED`、`UPGRADE_FAILED` 只记日志、不进“最近的问题”（配置驱动已各发一条宿主提示）。`src/host/problems.ts` 头注释里“归票 41”那句已改。故障边界新增的日志事件：`fault.skipped`、`fault.ignored`、`fault.unattributed`、`fault.unhandled-rejection`，宿主自己的错是 `host.fault`（原 `bridge.install-failed`）；宿主提示 `plugin.paused`、`plugin.stopped`、`plugin.retry-failed`。`status` 的 `plugins[].held` 对激活失败、等重试的插件也记 `paused`（`message` 是“启动失败”）。
- 2026-12-09，票 41 做完（实现者的交接，逐条处理上面几条）：
  - 票 26 的“最近的问题”条数上限：核对过，`src/host/problems.ts` 的 `RECENT_PROBLEMS` 是 20，`test/problems.test.ts` 测着；本票没改。
  - 两种停工同时成立时 `status` 只报状态库那一种：照规格 §3.4“停工状态”已记的 [设计] 保留，没改成列出全部原因。理由同那一段：状态库那种只有重启才解除、用户要先处理它，配置的问题已经在 `config.pending` 里，列全部只在少见的同时出现时省一次重启后再看原因，不值得给 `bridge.stalled` 换成列表、给命令行多一套排版。
  - 票 30 的 `sessions` 不印、`onError` 没进“最近的问题”：`sessions` 现在有 `known`、`liveness`（四项，含 `unknown`）、`scopes`，`feishu-cc status` 印成一行；`onError` 进“最近的问题”票 31 已做，本票在一份汇总里和宿主提示、`dispatch.refused` 一起测了（`test/status.test.ts`）。
  - 票 31 的新日志事件和提示名：没再改名，规格 §18“宿主提示”那张清单已含它们。
  - 票 25 的退出码 0/3/1、停工时 0：保留停工时 0，理由写进规格 §3.5 `status` 一行（退出码只答“在不在、答没答话”，停工用文字说、程序读 `bridge.stalled`）。这一条是产品里看得到的差别，但规格已记了“停工时退出码也是 0”且票只说“可以改”，没有新的理由推翻，所以没停下来问用户。
- 2026-12-09，票 41 的取舍，后来者该知道的：
  - 记在 `core` 名下的错误：汇总里干脆不给任何插件的错误数（`plugins` 的字段没变），测的是 `explain()` 里 `core.errors > 0` 时汇总和命令行仍是“core：active”、没有理由和 `held`。要加错误数的话（M6、M7 的 `/status` 想要），`core` 的那个要另起名字说成“被拒的调用”。
  - `sessions`、`queue` 在状态库造成的停工时是 `null`（不是 0），配置造成的停工照常有数：两者读自状态库本身（`src/core/summary.ts`），不经核心。读计数时库读不了，两者给 `null`、记 `status.unreadable`，汇总照常答。原来 `Bridge.announce` 经 `status()` 取身份，删了表的那个 `loader.test.ts` 测试因此暴露出来；现在 `announce` 直接用身份。
  - 日志的“一天”按 UTC（和 `time` 一致，测试不随时区变；北京时间早上 8 点换文件）。一个进程只有一个 `LogSink`，插件的 `log` 是 `Log.bound(名字)`，`DriverParts.logs`（目录）换成了 `log`。哪天的文件看第一行的 `time`，所以重启、第二个 `feishu-cc run` 写的那一行都不会让旧日志被覆盖；`bridge.log.<那天>` 已在时追加而不覆盖。
  - `log.include_content`：做成日志本身的机制，`LogExtra.content` 只在生效配置为真时并进 `detail`；核心新加一行 `inbound.claimed`（每条收下并路由后的消息，`InboundEntry.claim`、`claimSpawn`）带正文作 `content`。核心接缝的 `test/core-world.ts` 把这一行分到 `claims`，`logs` 里看不到它，原有对 `logs` 的整表断言因此不变。插件写正文的规矩加在规格 §5.5 第 15 条。
  - `feishu-cc logs`：先印最后 100 行，照原样印 JSON 行，200 毫秒轮询、换文件时读完旧的再读新的。门槛的覆盖率只认进程内的调用，所以 `logs` 在 `cli.test.ts` 里经 `runCli` 测，子进程测试另测一遍（含不带 `dreamux-source` 条件也能跑）。
  - `src/cli/follow.ts` 的 `codeOf` 换成不用 `as` 的写法，`cli.ts` 原来那个带 `as NodeJS.ErrnoException` 的删了、改用它。
- 2026-12-09，没测的：`feishu-cc status` 在子进程里配状态库打不开那一种（进程内 `cli.test.ts` 测了；子进程测了库比代码新、配置无效）；日志改名与另一个进程写入恰好同时（`renameSync` 时文件已被另一进程改走会抛错）没构造；真实时钟跨零点没跑，轮转全靠假时钟。
- 2026-12-09，变异基线：`packages/bridge/quality/mutation-baseline.json` 还不存在（桥接程序第一次进 mutator 在票 43），本票改到的行里没有作为基线条目原文出现的，列 0 条。
- 2026-12-09，票 41 复看后补的（第二个提交）：`feishu-cc status` 原来只印配置的 `rejected`、`unstarted`，运行中改成校验不过的文件（`config.pending`）和生效那份读进来的时刻（`loadedAt`）命令行都不印；现在不停工时印这两行，停工时不印（只说一个原因）。规格 §18 里“另一个进程已改过名”那条写明是同一进程里另开一个写日志的对象代测的；`test/status.test.ts` 里等观察钩子开始处理改成等假时钟上多出两个定时器，不再真睡 20 毫秒。
