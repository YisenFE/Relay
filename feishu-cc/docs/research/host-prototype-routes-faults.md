# 宿主原型实测：会话端点的两种挂法、请求顺序、故障边界和关停

- 测试日期：2026-12-09
- 环境：Node v26.13.0（macOS）。内核取自本仓库提交 `e059f0d`（分支 feishu-cc-m4）的 `packages/kernel/src/`，按绝对路径导入 `packages/kernel/src/index.ts`（Node 直接剥类型运行，不经 `dist/`，也就不需要 `--conditions=dreamux-source`）。所有脚本只经同一个 `common.ts` 导入内核，进程里只有一份内核。
- 方法：一次性原型脚本，全部在 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/`。共用的辅助在 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/common.ts`。HTTP 服务器用 `node:http`，监听这个目录里的 Unix socket。每个脚本用 `nice -n 15 node <脚本>` 运行，输出存在同目录的 `out-*.txt`（各节给出完整路径）。**这个临时目录可能被系统清掉**。下面贴的是脚本的原样打印：只截取片段，删掉的行或行内省略的部分用 `...` 标出，其余没有改写。
- 时间缩放：
  - R1 的四个脚本都用真实时间：长轮询 25 s，内核默认 `drainTimeoutMs` 5000 ms。
  - R2、R5 缩到 1/10：长轮询 2500 ms，`drainTimeoutMs` 500 ms。
  - R4 的“停用后 60 秒重试”缩到 1/100，即 600 ms。
  - R3 不涉及等待。
- 本文只记事实，不给设计建议。标 [已测试] 的是脚本跑出来的；标 [文档] 的是从内核规格 `packages/kernel/docs/kernel-spec.md`、内核源码或 `packages/mod/src/protocol.ts` 读来、没有单独跑过的。
- 术语：
  - 挂法 H（钩子）：宿主声明一个按键的 `first` 钩子 `endpoint`，键是端点名；适配插件 `claude-code` 按键挂处理函数；宿主每收到一个 HTTP 请求，就调一次 `kernel.root.call(endpoint, 名字, 请求体, …)`，把返回值写回响应。
  - 挂法 R（路由）：宿主装一个能力插件 `feishu-cc-host`，它提供服务 `host/routes`，方法是 `register(name, handler)`，返回注销函数；适配插件在 `setup()` 里登记；宿主收到请求时直接调登记的函数，不经内核调用。原型的路由表保留每一次登记，按对象身份注销（旧一代的注销不会删掉新一代的登记），分派给同名中**最新**的一条。R2 里“没有 404”“同时有两条”“暂存中的新版先接请求”这几条，都是这张表的性质；换一张按名字覆盖、按名字删除的表，结果会不同（没有测）。
  - 暂存（staging）：新一代的 `setup()` 正在运行、还没提交的阶段。提交（commit）：内核把新一代换上、旧一代转入退役的那个同步步骤。排空（drain）：退役时等旧一代进行中的调用结束，最多 `drainTimeoutMs`，超时就中止它们。

## 总表

| 问题 | 测到的结果 | 出现“否定”了吗 |
|---|---|---|
| R1a H：长轮询挂着时升级 | `use()` 在新版 `setup()` 结束后约 1 ms 返回（新版 setup 300 ms，`use()` 共约 301 ms），不等挂着的调用。旧处理函数的 `ctx.signal` 在提交后整 5000 ms（`drainTimeoutMs`）中止。处理函数在中止那一刻同步答一个正常值，宿主拿到的仍是 `ABORTED`。暂存期间新到的请求由旧版处理，提交后到的由新版处理，都没有被拒 | **只靠 `ctx.signal` 时出现**：处理函数在排空时给不出正常值，宿主拿到 `ABORTED`。逐个请求的结果：所有 `ping` 都是 200；升级前就挂着的 `poll`，在 `return-on-signal`、`ignore-signal` 下 5 s 后 `500 ABORTED`，在 `handoff`、`host-arg-signal` 下 200；暂存期间到的 `poll`，只有 `host-arg-signal` 下是 200，其余三种都是 5 s 后 `500 ABORTED`。`host-arg-signal` 指宿主把自己的一个 `AbortSignal` 当钩子参数传入、在 `use()` 返回后中止它；`handoff` 指新版在 `setup()` 里经一个被收养的资源通知旧版 |
| R1b H：调用超时 | 没有默认超时：不带选项的调用挂 30.5 s 照常返回。`.with({ timeout })` 对单次调用有效。把 `hook.first(...).with({ timeout })` 直接当宿主成员写进 `defineHost`，这个钩子的每次调用都带上它（规格 §3.2 没写这种用法）。单次调用可以用 `.with({ timeout: undefined })` 关掉，也可以设 31000。**意外**：`timeout: 0`、`Infinity`、`2**31` 都在约 1 ms 后报 `TIMEOUT`，后两个是 Node 的 `setTimeout` 溢出 | 没有 |
| R1c H：20 个长轮询挂着时升级 | 新版没有 `setup()` 时，`use()` 用 0–1 ms。只靠计时器的 20 个请求，全部在 5008 ms 时得到 `500 ABORTED`；用宿主信号参数时，20 个在 2 ms 内全部得到 200 | 只靠计时器时 20 个全是 `500 ABORTED`；用宿主信号参数时 20 个全是 200 |
| R2a R：请求挂着时升级 | 顺序：新版 setup 登记新路由 → 新版 setup 结束 → 提交 → 旧版 setup 的 `ctx.signal` 中止、旧版 `dispose('upgrade')`、注销旧路由 → `use()` 返回。`use()` 不等挂着的请求。约 200 ms 的窗口里，同一个名字有新旧两条登记（新版暂存期间就开始接请求，这是原型路由表“最新者优先”的结果）。升级期间每 1 ms 发一次 ping，215 次里一次 404 都没有。清理用 `ctx.signal`、`ctx.resource` 时，setup 抛错或超时后路由都能撤掉；用 setup 返回的 `dispose` 时撤不掉 | 没有。但用 `dispose` 清理，并且新版在登记之后才失败（升级回滚）时，**新版的路由留在表里，旧版仍是活的，请求却一直分派到被回滚的新版代码** |
| R2b R：旧代处置之后 | 旧处理函数在自己的片段处置后，经 `setup()` 里拿的门面或新拿的 `ctx.use(...)` 调服务，都得到 `STALE`。没有内核调用占住旧一代时，旧 setup 的 `ctx.signal` 在提交时立即中止，处理函数靠它当场答了 200 和正常值。有一个内核调用占住旧一代时，它推迟到排空结束（500 ms）才中止 | 没有 |
| R2c R：`ctx.resource` 跨代交接等待集合 | 能跑通。新版收养（`open` 返回 `previous` 本身）时，新版拿到旧版登记的两个等待者，事件到来时连同自己的一个一起回答，3 个请求都是 200。新版谢绝时，旧版的 `close` 在退役时回答旧的两个（“retry”），新版只答自己的 | 没有 |
| R3 顺序 | 同一条连接（流水线）和两条连接，各 200 对：处理函数被调用的顺序等于请求体读完的顺序，直接调、经钩子调、经服务方法调都是 0 次乱序（每个钩子只有一个处理函数）。请求体读完的顺序也等于发送顺序（0/200）。处理函数第一步是 0–20 ms 的随机异步操作时，乱序 91/200（同一连接）和 90/200（两条连接）。按实例串行的队列让乱序变成 0，p50 延迟从约 10 ms 升到约 15–16 ms，p95 从约 20 ms 升到约 32 ms | 不涉及（没有“否定”定义） |
| R4 故障边界 | 在 `uncaughtException`、`unhandledRejection` 回调里直接 `await kernel.disable(name)`：故障发生在 `use()` 之后时成功；故障发生在插件的 `setup()` 还在跑时（`setup` 起的定时器、`setup` 里没人接的 reject）得到 `REENTRANT`，故障插件保持 `active`。用启动时建的 `AsyncResource` 包一层后，7 个场景都成功（setup 期间的那两种排在 `use()` 之后，约 190–200 ms）。栈：每种来源的 `error.stack` 都有插件目录；alpha 在定时器里调 beta 的服务，beta 再起定时器抛错时，栈上只有 beta；beta 的方法同步抛错时，外层 `KernelError` 的栈上只有 alpha，`cause` 的栈上依次是 beta、alpha，`KernelError.plugin` 是 beta。重试：`disable` 之后用 `enable(name)`、`use(同一对象)`、`use(新对象)` 都重新激活；`setup` 失败（`failed`）后同样三种都能重试 | 不涉及。**意外**：进程级回调运行在抛错的那个回调的异步上下文里，所以会继承那次 `use()` 的上下文；“宿主自己的代码”也会拿到 `REENTRANT` |
| R5 关停 | 先答挂着的请求再 `root.close()`：总共 3 ms（10 个长轮询、5 个 session 作用域）。不答就直接 `root.close()`：`settled()` 用 501 ms（等排空），挂着的请求得到 `500 ABORTED`。`root.close()` 之后：钩子调用、`open()` 得到 `SCOPE_CLOSED`；`use()`、`enable()` 得到 `SCOPE_CLOSED: kernel is closed`；`disable()` 和再一次 `root.close()` 静默 resolve | 不涉及 |

## R1 端点挂成按键的宿主钩子

### R1a 长轮询挂着时升级 [已测试]

脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r1a-hook-upgrade.ts`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r1a.txt`。

做法：
- 宿主声明 `endpoint: hook.first<[string, AbortSignal], unknown>('endpoint', { keyed: true })`；第二个参数是宿主自己的信号，只在第 4 种模式里用。
- v1 的 `poll` 处理函数等一个 25 s 的计时器。时间顺序：200 ms 时调 `use(v2)`，v2 的 `setup()` 用 300 ms；暂存期间再发一个 `poll`（`p-during-staging`）和一个 `ping`；提交后再发一个 `ping`。
- 四种模式：
  1. `return-on-signal`：处理函数在 `ctx.signal` 中止时同步 resolve 一个正常值。
  2. `ignore-signal`：处理函数不理会 `ctx.signal`。
  3. `handoff`：新版在 `setup()` 开头，经一个被收养的资源（`ctx.resource('shared')` 里的 `EventTarget`）发 `superseded` 事件，旧处理函数收到就作答。
  4. `host-arg-signal`：宿主每一代持有一个 `AbortController`，把它的 signal 当钩子参数传给处理函数；`use()` 返回后，宿主中止旧的那个、换一个新的。

关键输出：

```
=== mode: return-on-signal ===
[   212ms] v2 setup start
[   316ms] client: ping during staging -> 200 {"servedBy":"v1","body":"during-staging"}
[   512ms] v2 setup end
[   512ms] use() resolved after 301ms [{"name":"claude-code","version":"2","state":"active"}]
[   513ms] client: ping after commit -> 200 {"servedBy":"v2","body":"after-commit"}
[  5514ms] v1 poll(p-before) handler ctx.signal aborted after 5509ms: ABORTED: endpoint aborted after 5000ms drain: retiring claude-code (upgrade)
[  5514ms] v1 poll(p-during-staging) handler ctx.signal aborted after 5200ms: ABORTED: endpoint aborted after 5000ms drain: retiring claude-code (upgrade)
[  5514ms] host: call poll (started 5ms) rejected: ABORTED: endpoint aborted after 5000ms drain: retiring claude-code (upgrade)
[  5514ms] v1 setup ctx.signal aborted: ABORTED: claude-code @ root disposed (upgrade)
[  5514ms] v1 dispose(upgrade)
[  5515ms] client: poll p-before answered 500 {"error":"ABORTED"}
[  5515ms] client: poll p-during-staging answered 500 {"error":"ABORTED"}
[  5515ms] settled; errors reported: none

=== mode: handoff ===
[ 11223ms] v2 setup start
[ 11223ms] v1 poll(p-before) handler: superseded by the next version, answering after 201ms
[ 11224ms] client: poll p-before answered 200 {"servedBy":"v1","body":"p-before","result":"answered-on-superseded"}
[ 11326ms] client: ping during staging -> 200 {"servedBy":"v1","body":"during-staging"}
[ 11524ms] use() resolved after 301ms [{"name":"claude-code","version":"2","state":"active"}]
[ 16525ms] v1 poll(p-during-staging) handler ctx.signal aborted after 5200ms: ABORTED: endpoint aborted after 5000ms drain: retiring claude-code (upgrade)
[ 16526ms] client: poll p-during-staging answered 500 {"error":"ABORTED"}

=== mode: host-arg-signal ===
[ 17030ms] use() resolved after 302ms [{"name":"claude-code","version":"2","state":"active"}]
[ 17030ms] v1 poll(p-before) handler: host signal aborted, answering after 502ms
[ 17030ms] v1 poll(p-during-staging) handler: host signal aborted, answering after 200ms
[ 17030ms] host: aborted the previous generation signal
[ 17030ms] v1 setup ctx.signal aborted: ABORTED: claude-code @ root disposed (upgrade)
[ 17030ms] v1 dispose(upgrade)
[ 17031ms] client: poll p-before answered 200 {"servedBy":"v1","body":"p-before","result":"answered-on-host-signal"}
[ 17031ms] client: poll p-during-staging answered 200 {"servedBy":"v1","body":"p-during-staging","result":"answered-on-host-signal"}
[ 17031ms] client: ping after commit -> 200 {"servedBy":"v2","body":"after-commit"}
```

`ignore-signal` 和 `return-on-signal` 的时间、结果相同，只是处理函数不作答。

事实：
- `use()` 在新版 `setup()` 结束后约 1 ms resolve，不等旧调用 [已测试]。
- 旧处理函数的 `ctx.signal` 在提交后 5000 ms 中止，原因是 `endpoint aborted after 5000ms drain` [已测试]。
- 处理函数在中止监听里同步 resolve，宿主仍拿到 `ABORTED` [已测试]。原因读自源码 `packages/kernel/src/runtime.ts` 的 `Runtime.race`：它的 `onAbort` 在 abort 事件分派时同步 reject，而处理函数 resolve 的 Promise 要到微任务里才被 `then` 接到，所以 reject 先落定 [文档]。这与规格 §5“Timeouts and aborts always reject”一致。
- 这次 `ABORTED` 只 reject 宿主的调用，没有进 `onError`（`errors reported: none`）[已测试]。
- 暂存期间新到的请求由 v1 处理，提交后由 v2 处理，没有被拒 [已测试]。
- 旧处理函数被排空中止之前，旧 setup 的 `ctx.signal` 和 `dispose` 都不会发生：它们在排空之后才发生，所以旧一代没有内核给的“我要退役了”的提前信号 [已测试]。
- `handoff` 的局限：`superseded` 在新版 setup 开头发出，只到达那时已经挂着的请求；暂存期间到的那个请求挂在旧一代的新目标上，没人通知它，5 s 后 `ABORTED`。另外，如果新版 setup 随后失败、升级回滚，那些请求也已经答掉了（这条没有测）。
- `host-arg-signal` 的局限（没有测）：在提交和 `use()` resolve 之间到达的请求进了 v2，但拿到的仍是旧的宿主信号，会被立刻答掉。

### R1d 钩子挂法 + 被收养的等待集合 [已测试]

R2c 的对照。脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r1d-hook-adopt.ts`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r1d.txt`。v1 的处理函数把 resolve 放进资源 `waiters`，v2 收养这个资源，在自己 setup 之后 300 ms 或 6000 ms 回答等待者。

```
=== v2 answers adopted waiters 300 ms after its setup ===
[   353ms] v2 answers 1 waiter(s)
[   353ms] old call resolved +352ms: answered by v2 (A)

=== v2 answers adopted waiters 6000 ms after its setup ===
[  5409ms] old call rejected +5054ms: ABORTED: endpoint aborted after 5000ms drain: retiring claude-code (upgrade)
[  6407ms] v2 answers 1 waiter(s)
```

事实：
- 在排空窗口（5000 ms）以内，新版能替旧调用给出正常值。超出窗口时，旧调用先被 `ABORTED`。
- 被中止的那个等待者仍留在集合里，v2 后来“回答”的是一个已经结束的请求。

### R1b 调用超时 [已测试]

脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r1b-timeouts.ts`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r1b.txt`，真实时间约 31 s。

```
[     0ms] defineHost accepted members that are derived handles (.with)
(node:14722) TimeoutOverflowWarning: Infinity does not fit into a 32-bit signed integer.
Timeout duration was set to 1.
(node:14722) TimeoutOverflowWarning: 2147483648 does not fit into a 32-bit signed integer.
Timeout duration was set to 1.
[     3ms] bounded.with({timeout: 0}), handler 1000ms: rejected after 1ms -> TIMEOUT: bounded timed out after 0ms
[     3ms] bounded.with({timeout: Infinity}), handler 1000ms: rejected after 1ms -> TIMEOUT: bounded timed out after Infinityms
[     4ms] plain.with({timeout: 2**31}), handler 100ms: rejected after 2ms -> TIMEOUT: plain timed out after 2147483648ms
[   202ms] plain.with({timeout:200}), handler 1000ms: rejected after 200ms -> TIMEOUT: plain timed out after 200ms
[   303ms] bounded (member .with timeout 300), handler 1000ms: rejected after 301ms -> TIMEOUT: bounded timed out after 300ms
[   303ms] host.bounded (the member read back from the host), handler 1000ms: rejected after 301ms -> TIMEOUT: bounded timed out after 300ms
[  1003ms] bounded.with({timeout: undefined}), handler 1000ms: resolved after 1001ms -> slept 1000
[ 30503ms] plain, no options, handler 30500ms: resolved after 30501ms -> slept 30500
[ 30503ms] plain.with({timeout:31000}), handler 30500ms: resolved after 30501ms -> slept 30500
[ 30503ms] long (member timeout 31000), handler 30500ms: resolved after 30501ms -> slept 30500
[ 30503ms] errors reported to onError: none
```

事实：
- 钩子调用没有默认超时 [已测试]，与规格 §15.1 第 8 条一致 [文档]。
- 单次调用：`h.with({ timeout })` 生效 [已测试]。
- 单个钩子：`defineHost` 接受派生句柄 `hook.first(...).with({ timeout: 300 })` 当成员；不论用模块里的常量还是 `host.bounded` 调，都按 300 ms 超时 [已测试]。规格 §3.2 只说 `.with` 是“per-call options”，没写可以当成员用。
- 钩子带超时时，单次调用用 `.with({ timeout: undefined })` 能关掉（`packages/kernel/src/api.ts` 的 `makeHook` 里 `with` 合并 `CallOptions` 时后者覆盖；`packages/kernel/src/runtime.ts` 的 `Runtime.begin` 只在 `timeout !== undefined` 时设计时器 [文档]）[已测试]。
- 30 s 以上可以设（31000 有效）[已测试]。
- **意外**：`timeout: 0`、`Infinity`、`2**31` 都在 1–2 ms 内 `TIMEOUT`；后两个由 Node 的 `TimeoutOverflowWarning` 改成 1 ms。规格没有写这几个值的含义，这里不算规格不一致，只是一个陷阱。

### R1c 20 个长轮询挂着时升级 [已测试]

脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r1c-twenty-polls.ts`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r1c.txt`。20 个请求经 keep-alive agent 发出，`explain().inflight` 数到 20 后升级；新版**没有 `setup()`**。

```
=== answerOnHostSignal: false ===
[    10ms] inflight: 20
[    10ms] use() took 0ms
[  5019ms] poll outcomes: {"500 ABORTED":20} last answered at +5008ms after use() started
[  5019ms] settled() after a further 0ms; errors: none

=== answerOnHostSignal: true ===
[  5027ms] inflight: 20
[  5028ms] use() took 1ms
[  5029ms] poll outcomes: {"200 \"v1:answered\"":20} last answered at +2ms after use() started
[  5029ms] settled() after a further 0ms; errors: none
```

## R2 端点挂成插件在 setup 里登记的路由

脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r2-routes.ts`，用法 `node r2-routes.ts <a|b|c|cleanup|staging> [dispose|signal|resource] [pinned]`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-<参数用短横连起来>.txt`，例如 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-a-signal.txt`。时间 1/10：`drainTimeoutMs` 500，长轮询 2500 ms。

### 选哪种清理 [已测试]

规格 §4.3、§4.4、§4.6 [文档]：
- setup 返回的片段里的 `dispose(reason)` 是片段消失时的普通清理。
- `ctx.signal`（setup 里的那个）在 setup 超时、片段处置、片段建造中被收走时中止。
- `ctx.resource(key, open, close)` 登记一个按键的值，下一代可以收养；它的 `close` 只由最后一个持有者调用。规格说“下一代可能接手的东西放进 `ctx.resource`，不放进 `dispose`”。

`cleanup` 部分把三种都跑了一遍，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-cleanup.txt`（每种：setup 成功后 `disable()`；setup 登记后抛错；setup 登记后挂住、`setupTimeoutMs` 100）：

```
=== cleanup by dispose; setup THROWS after registering ===
[    26ms] registry: +v1/poll -> v1
[    26ms] use rejected: ACTIVATION_FAILED: ... setup failed after registering
[    47ms] registry after: v1
=== cleanup by dispose; setup HANGS after registering (setupTimeoutMs 100) ===
[   149ms] use rejected: ACTIVATION_FAILED: ... claude-code setup @ root did not settle within 100ms
[   170ms] registry after: v1
=== cleanup by signal; setup THROWS after registering ===
[   194ms] registry: -v1/poll -> (empty)
[   215ms] registry after: (empty)
=== cleanup by signal; setup HANGS after registering (setupTimeoutMs 100) ===
[   317ms] registry: -v1/poll -> (empty)
[   338ms] registry after: (empty)
=== cleanup by resource; setup THROWS after registering ===
[   361ms] registry: -v1/poll -> (empty)
=== cleanup by resource; setup HANGS after registering (setupTimeoutMs 100) ===
[   486ms] registry: -v1/poll -> (empty)
```

`disable()` 的情况三种都撤掉了。

`staging` 部分：v2 登记后 200 ms 抛错，升级回滚，三种清理各跑一次。输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-staging.txt`：

```
=== R2 staging: v2 registers in setup, then fails 200 ms later; cleanup by dispose ===
[   285ms] timeline: ["7ms first v1","34ms use(v2) called","34ms first v2","235ms use rejected: UPGRADE_FAILED"]
[   287ms] registry after: v1+v2; state: {"name":"claude-code","version":"1","state":"active",...}

=== R2 staging: v2 registers in setup, then fails 200 ms later; cleanup by signal ===
[   570ms] timeline: ["289ms first v1","319ms use(v2) called","320ms first v2","521ms use rejected: UPGRADE_FAILED","521ms first v1"]
[   570ms] registry after: v1; state: {"name":"claude-code","version":"1","state":"active",...}

=== R2 staging: v2 registers in setup, then fails 200 ms later; cleanup by resource ===
[   855ms] timeline: ["572ms first v1","603ms use(v2) called","604ms first v2","804ms use rejected: UPGRADE_FAILED","804ms first v1"]
[   855ms] registry after: v1; state: {"name":"claude-code","version":"1","state":"active",...}
```

事实：
- 只有 `dispose` 在 setup 失败或超时时撤不掉已登记的路由：setup 没有返回片段，`dispose` 也就没有登记 [已测试]。
- 用 `dispose` 清理时，升级回滚后被回滚的 v2 的路由留在表里，表里最新的是它，所以请求继续进入 v2 的代码，而 `explain()` 说活的是 v1 [已测试]。
- 用 `ctx.resource` 清理，在升级时 `open` 拿到的 `previous` 是旧一代的注销函数（`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-a-resource.txt`：`v2 resource route:poll: previous is the old unregister function`）；新版登记自己的、返回新的注销函数，于是是谢绝，旧的那份在旧一代退役时由它的 `close` 注销 [已测试]。
- 下面 a、b 用 `ctx.signal`，它在失败、超时、停用、升级四种情况下都撤掉了路由，也不带“可被收养”的含义。`ctx.resource` 和 `dispose` 的 a 部分也跑了（`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-a-resource.txt`、`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-a-dispose.txt`），升级时的时序与 `signal` 相同。用资源时 `dispose` 先于资源 `close` 运行，日志里 `use() resolved` 那一行出现时 `v1/poll` 还没注销，下一行（约 1 ms 后）才注销。

### R2a 请求处理到一半时升级 [已测试]

`node r2-routes.ts a signal`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-a-signal.txt`。v1 的 `poll` 挂着（2500 ms 计时器），另一个循环每 1 ms 发一次 `ping`；150 ms 时 `use(v2)`，v2 setup 用 200 ms。

```
[   106ms] explain().inflight while the route handler hangs: []
[   156ms] v2 setup start
[   156ms] registry: +v2/poll -> v1+v1+v2
[   156ms] registry: +v2/ping -> v1+v1+v2+v2
[   356ms] v2 setup end
[   357ms] v1 setup ctx.signal aborted: ABORTED: claude-code @ root disposed (upgrade)
[   357ms] registry: -v1/poll -> v1+v2+v2
[   357ms] registry: -v1/ping -> v2+v2
[   357ms] v1 dispose(upgrade)
[   357ms] use() resolved after 201ms; registry now v2+v2
[   408ms] ping outcomes during the upgrade: {"200 v1":37,"200 v2":178}
[   408ms] settled() 0ms after use() resolved+50ms
[  2507ms] client: poll answered 200 {"servedBy":"v1","body":"timer-1","via":"timer","list":"captured facade -> STALE: ...","fresh":"fresh ctx.use -> STALE: ..."}
```

事实：
- 顺序：v2 setup 登记 → v2 setup 结束 → 提交 → v1 的 setup signal 中止 → 注销 v1 → `v1 dispose(upgrade)` → `use()` resolve，都在同一毫秒里 [已测试]。
- 从 156 ms 到 357 ms 同时有两条登记。原型表“最新者优先”，所以 v2 从暂存开始（还没提交）就接 ping。215 次 ping 没有一次 404 [已测试]。
- `use()` 不等挂着的请求，`settled()` 也不等：旧一代没有被任何内核调用占住，退役立刻处置。路由函数挂着时 `explain().inflight` 是空的 [已测试]。挂着的请求照常由 v1 的旧代码在 2500 ms 时作答，内核不再管它。

### R2b 旧代处置之后 [已测试]

上面同一次输出的最后一行：v1 的计时器在片段处置后触发，经 setup 里拿的门面（`svc.list()`）和新拿的 `ctx.use(sessions).list()` 调服务，都得到 `STALE: claude-code used host/sessions.list through a context whose fragment @ root was disposed`。这与规格 §4.5 一致。

`node r2-routes.ts b signal`（`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-b-signal.txt`）：处理函数监听 setup 的 `ctx.signal`。

```
[   357ms] v1 setup ctx.signal aborted: ABORTED: claude-code @ root disposed (upgrade)
[   358ms] v1 handler(sig-1) answers on setup ctx.signal after 351ms
[   358ms] use() resolved after 202ms; registry now v2+v2
[   358ms] client: poll answered 200 {"servedBy":"v1","body":"sig-1","via":"setup-signal"}
```

`node r2-routes.ts b signal pinned`（`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-b-signal-pinned.txt`）：升级前宿主发起一次 v1 的 `tick` 钩子调用（处理函数挂 2000 ms），占住 v1。

```
[   359ms] use() resolved after 202ms; registry now v1+v1+v2+v2
[   859ms] v1 tick handler ctx.signal aborted: ABORTED: tick aborted after 500ms drain: retiring claude-code (upgrade)
[   860ms] host: tick call rejected: ABORTED: tick aborted after 500ms drain: retiring claude-code (upgrade)
[   860ms] v1 setup ctx.signal aborted: ABORTED: claude-code @ root disposed (upgrade)
[   860ms] registry: -v1/poll -> v1+v2+v2
[   860ms] v1 handler(sig-1) answers on setup ctx.signal after 853ms
[   861ms] client: poll answered 200 {"servedBy":"v1","body":"sig-1","via":"setup-signal"}
```

事实：
- 旧 setup 的 `ctx.signal` 在旧片段处置时中止。没有内核调用占住旧一代时，就是提交那一刻；有占住时，要等排空结束 [已测试]。
- 处理函数靠它能当场答一个正常值，宿主（这里直接调路由函数）拿到 200 [已测试]。

### R2c 用 `ctx.resource` 跨代交接等待集合 [已测试]

`node r2-routes.ts c`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r2-c.txt`。最小写法（从脚本简化，去掉了日志和字段）：

```ts
const waiters = ctx.resource('waiters',
  (prev: Waiters | undefined) => (adopt && prev ? prev : { set: new Set<Waiter>() }),
  (w) => { for (const x of w.set) x.resolve({ result: 'retry' }); w.set.clear() })  // 只由最后一个持有者调用
const off = ctx.use(routes).register('poll', (body) => new Promise((resolve) => { waiters.set.add({ body, resolve }) }))
```

```
=== R2c: waiters resource, next version ADOPTS it ===
[   106ms] v2 setup: waiters resource holds 2 (A@v1,B@v1)
[   106ms] v1 dispose(upgrade)
[   408ms] v2: event; answering 3 waiter(s)
[   409ms] client: poll A answered +406ms 200 {"servedBy":"v2","body":"A","registeredBy":"v1","result":"event"}
[   409ms] client: poll B answered +406ms 200 {"servedBy":"v2","body":"B","registeredBy":"v1","result":"event"}
[   409ms] client: poll C answered +406ms 200 {"servedBy":"v2","body":"C","registeredBy":"v2","result":"event"}

=== R2c: waiters resource, next version DECLINES it ===
[   512ms] v1 closes the waiters resource; answering 2 with "retry"
[   512ms] client: poll A answered +102ms 200 {"servedBy":"v1","body":"A","result":"retry"}
[   512ms] client: poll B answered +102ms 200 {"servedBy":"v1","body":"B","result":"retry"}
[   813ms] v2: event; answering 1 waiter(s)
[   814ms] client: poll C answered +404ms 200 {"servedBy":"v2","body":"C","registeredBy":"v2","result":"event"}
```

事实：
- 收养时，v1 的 `dispose` 不碰集合，资源也没有关闭；v2 接着回答 v1 登记的请求 [已测试]。
- 谢绝时，旧集合由 v1 的 `close` 在退役时回答 [已测试]。
- 两种情况下都没有请求落空。

## R1 与 R2 测到的行为差别（只列事实）

| 方面 | H（钩子） | R（路由） |
|---|---|---|
| `use()` 等不等挂着的请求 | 不等（R1a、R1c） | 不等（R2a） |
| 旧一代什么时候处置 | 挂着的调用占住旧一代，排空结束（默认 5000 ms）后才处置（R1a） | 没有内核调用占住时，提交时立即处置（R2a）；有别的调用占住时，等排空（R2b pinned） |
| 挂着的请求怎么结束 | 只靠 `ctx.signal`：排空结束时宿主拿到 `ABORTED`，处理函数在中止时同步作答也一样（R1a）。宿主信号参数或新版主动通知时，能拿到正常值（R1a），被收养的等待集合要在排空窗口内回答（R1d） | 内核不中止它。旧处理函数照常跑到自己结束；靠 setup 的 `ctx.signal` 能在处置时当场作答（R2b）；收养等待集合后可以在任意时刻由新版回答（R2c） |
| 升级期间新请求谁处理 | 暂存期间旧版，提交后新版，切换点就是提交（R1a） | 由宿主的路由表决定；原型的“最新者优先”让暂存中的新版从登记那一刻就接请求，早于提交（R2a、staging） |
| 新版升级失败（回滚） | 旧版继续服务，由内核保证（规格 §8.4 的 G3：升级失败什么都不改变 [文档]，本次没有在 H 下单独测） | 用 `ctx.signal` 或 `ctx.resource` 清理时，回滚后回到 v1；用 `dispose` 时，被回滚的 v2 的路由残留，继续接请求（staging） |
| 旧代码在处置之后调服务 | 旧调用被中止前，旧片段还没处置（未在 H 下单独测 `STALE`） | 得到 `STALE`（R2b） |
| 在 `explain().inflight` 里看得见 | 每个挂着的请求是一条 `endpoint` 调用（R1a、R1c 输出） | 路由函数挂着时 `inflight` 是空数组（R2a 输出） |
| 调用超时 | 内核的 `.with({ timeout })` 能用（R1b） | 没有测（路由函数不经内核调用，`.with` 用不上） |
| 请求顺序 | 处理函数同步进入，保序（R3） | 同（R3 的“经服务方法”和“直接”两行） |

## R3 顺序 [已测试]

脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r3-order.ts`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r3.txt`。

做法：
- 每对两个请求 A、B，请求体 2 KB。
- “same”：在一条原始 TCP 连接上一次 `write` 两个请求（HTTP 流水线）。“two”：两条连接，先写 A、同一 tick 里再写 B。一对都处理完再发下一对，共 200 对。
- 宿主在 `req.on('end')` 里记下读完顺序，然后分派。直接调；经 `kernel.root.call` 调钩子；经插件在 setup 里拿到、交给宿主的服务门面调。每个钩子只有**一个**处理函数。
- 后四行在分派前加一个 0–20 ms 的随机 `setTimeout`（模拟读进程表）；“async+queue”用按实例串行的最小队列（`serial(instance, work)`：把 work 接在这个实例的上一个 Promise 后面）。

```
conn=same dispatch=direct  firstStep=none        pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=0.0ms p95=0.0ms max=0.1ms
conn=same dispatch=hook    firstStep=none        pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=0.0ms p95=0.0ms max=0.3ms
conn=same dispatch=service firstStep=none        pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=0.0ms p95=0.0ms max=0.1ms
conn=two  dispatch=direct  firstStep=none        pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=0.0ms p95=0.0ms max=0.0ms
conn=two  dispatch=hook    firstStep=none        pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=0.0ms p95=0.0ms max=0.0ms
conn=two  dispatch=service firstStep=none        pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=0.0ms p95=0.0ms max=0.0ms
conn=same dispatch=hook    firstStep=async       pairs=200  body-end order != send order: 0  handler order != body-end order: 91  latency end->answered p50=10.2ms p95=20.0ms max=20.9ms
conn=same dispatch=hook    firstStep=async+queue pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=16.2ms p95=31.5ms max=39.5ms
conn=two  dispatch=hook    firstStep=async       pairs=200  body-end order != send order: 0  handler order != body-end order: 90  latency end->answered p50=10.4ms p95=19.2ms max=20.7ms
conn=two  dispatch=hook    firstStep=async+queue pairs=200  body-end order != send order: 0  handler order != body-end order: 0  latency end->answered p50=14.9ms p95=31.9ms max=40.3ms
```

事实：
- 钩子调用和服务方法调用在到达插件处理函数之前没有 `await`（`packages/kernel/src/runtime.ts` 的 `Runtime.call` → `Runtime.dispatch` → `Runtime.invoke`、`Runtime.invokeService` 都同步进入处理函数 [文档]），实测保序 [已测试]。一个钩子有多个处理函数、前面的是异步时，后面的处理函数什么时候运行没有测。
- 同一连接上的流水线请求：第二个请求在第一个还没回答时就交给了处理函数（不然 async 那行不会乱序）[已测试]。
- 两条连接上“先写先读完”在这台机器、这 200 次里成立，这不是保证 [已测试]。
- 对端期望 [文档]：`protocol.ts` 规则 14 要求每个实例的请求按到达顺序处理，不许后到的请求越过先到的，异步步骤也不行。

## R4 故障边界的上下文 [已测试]

脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r4-faults.ts`，宿主合同 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r4-host.ts`，两个假插件 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/plugins/alpha/index.ts`、`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/plugins/beta/index.ts`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r4.txt`。

做法：
- 进程级回调 `process.on('uncaughtException' | 'unhandledRejection')`：按 `error.stack`（及 `cause` 链）里第一个 `m4-proto-b/plugins/<名字>/` 认出插件，然后 `await kernel.disable(名字)`。
- 回调分两种：直接调（direct）；用一个**启动时**建的 `AsyncResource('fault-boundary')` 的 `runInAsyncScope` 包一层（asyncresource）。
- 七个场景（下面 6 有两个变体）：
  1. `setup` 里起的 `setInterval`，在 `use()` 之后抛错。
  2. 同上，但在 setup 还在跑时抛错（setup 等 200 ms）。
  3. setup 里一个没人接的 reject，setup 还在跑。
  4. 钩子处理函数里一个没人接的 reject。
  5. 宿主在计时器里 `emit`，插件的 `EventEmitter` 监听器抛错。
  6. alpha 在自己的计时器里调 beta 的服务：(a) beta 在它起的计时器里抛错（`calls-beta-later`）；(b) beta 的方法同步抛错（`calls-beta-now`）。

关键输出（direct）：

```
=== source: interval-after-setup; handler: direct ===
[    52ms] uncaughtException (asyncId 6): Error: alpha: thrown in setInterval callback
[    53ms]   stack[0] Error: plugin dirs in order = ["alpha"]
[    53ms]   [direct] await kernel.disable('alpha') resolved in 0.4ms; state now disabled
=== source: interval-during-setup; handler: direct ===
[   316ms] uncaughtException (asyncId 17): Error: alpha: thrown in setInterval callback
[   317ms]   [direct] await kernel.disable('alpha') REJECTED: REENTRANT: 'disable' requested while 'use' is running (from one of its handlers); it would wait for itself
[   506ms] use(alpha) -> [{"name":"alpha","version":"1","state":"active"}]
[   768ms] end state: alpha=active beta=active
=== source: reject-during-setup; handler: direct ===
[   769ms] unhandledRejection (asyncId 0): Error: alpha: unawaited rejection during setup
[   769ms]   [direct] await kernel.disable('alpha') REJECTED: REENTRANT: 'disable' requested while 'use' is running (from one of its handlers); it would wait for itself
[  1220ms] end state: alpha=active beta=active
=== source: unawaited-rejection; handler: direct ===
[  1221ms] unhandledRejection (asyncId 0): Error: alpha: unawaited rejection in a handler
[  1221ms]   [direct] await kernel.disable('alpha') resolved in 0.1ms; state now disabled
=== source: emitter; handler: direct ===
[  1484ms] uncaughtException (asyncId 50): Error: alpha: thrown in EventEmitter listener
[  1485ms]   stack[0] Error: plugin dirs in order = ["alpha"]
[  1485ms]   [direct] await kernel.disable('alpha') resolved in 0.3ms; state now disabled
=== source: calls-beta-later; handler: direct ===
[  1769ms] uncaughtException (asyncId 63): Error: beta: thrown in a timer its method started
[  1769ms]   stack[0] Error: plugin dirs in order = ["beta"]
[  1770ms]   [direct] await kernel.disable('beta') resolved in 0.2ms; state now disabled
=== source: calls-beta-now; handler: direct ===
[  2043ms] uncaughtException (asyncId 73): HANDLER: beta failed in beta/svc.boomNow @ root: beta: thrown synchronously in its method
[  2043ms]   stack[0] KernelError: plugin dirs in order = ["alpha"]; KernelError.plugin=beta culprit={"plugin":"beta","hook":"beta/svc.boomNow","scope":"root","phase":"service"}
[  2043ms]   stack[1] Error: plugin dirs in order = ["beta","alpha"]
[  2043ms]   [direct] await kernel.disable('alpha') resolved in 0.1ms; state now disabled
```

asyncresource 下七个场景都成功，setup 期间的两个排在 `use()` 之后：

```
=== source: interval-during-setup; handler: asyncresource ===
[  2607ms] uncaughtException (asyncId 95): Error: alpha: thrown in setInterval callback
[  2798ms] use(alpha) -> [{"name":"alpha","version":"1","state":"active"}]
[  2798ms] alpha dispose(disable)
[  2799ms]   [asyncresource] await kernel.disable('alpha') resolved in 191.1ms; state now disabled
=== source: reject-during-setup; handler: asyncresource ===
[  3250ms] use(alpha) -> [{"name":"alpha","version":"1","state":"active"}]
[  3251ms]   [asyncresource] await kernel.disable('alpha') resolved in 200.4ms; state now disabled
```

对照（插件代码里请求生命周期操作）：

```
[  4574ms] host call act/disable-self -> requested
[  4574ms] handler: disable(alpha) resolved
[  4596ms] host call act/disable-self-wrapped -> requested
[  4596ms] handler: wrapped disable(alpha) resolved
[  4617ms] setup: setup-disables-self: disable(alpha) -> REENTRANT: 'disable' requested while 'use' is running (from one of its handlers); it would wait for itself after 0ms
[  4617ms] use(alpha whose setup awaits disable(alpha)) -> [{"name":"alpha","version":"1","state":"active"}]
[  4918ms] onError ACTIVATION_FAILED: activation of alpha@1 failed and was rolled back: alpha setup @ root did not settle within 300ms
[  4918ms] use(alpha whose setup awaits AsyncResource-wrapped disable(alpha)), setupTimeoutMs 300 -> "ACTIVATION_FAILED: ..." after 301ms
[  4918ms] setup: setup-disables-self-wrapped: disable(alpha) resolved after 301ms
[  4918ms] alpha dispose(rollback)
[  5018ms] alpha=disabled
```

事实：
- 测到的：故障来自 setup 还在运行时起的定时器或 reject 时，进程级回调里直接 `await kernel.disable` 得到 `REENTRANT`，故障插件保持 `active`；故障发生在 `use()` 结束之后时成功 [已测试]。
- 解释（推断，没有单独验证）：内核用私有的 `AsyncLocalStorage` 判断 `REENTRANT`（`packages/kernel/src/runtime.ts` 的 `Runtime.exclusive` 读字段 `lifecycle`，操作结束时把 `done` 置真）[文档]。回调大概运行在抛错那段代码的异步上下文里，继承了那次 `use()` 的存储。`unhandledRejection` 回调打印的 `executionAsyncId()` 是 0，Node 怎样为它恢复上下文这里没有查证。
- 用启动时建的 `AsyncResource` 包住后，回调脱离那个上下文：`disable` 排在正在进行的 `use()` 之后，在它结束时执行 [已测试]。
- 钩子处理函数里同步调 `kernel.disable(自己)`：不论包不包，都成功（规格 §3.5“from an ordinary hook handler is fine”）[已测试]。setup 里不包：`REENTRANT`。setup 里包了并 `await`：等自己，直到 `setupTimeoutMs` 让激活失败（`ACTIVATION_FAILED`），之后排着的 `disable` 才执行，插件最终是 `disabled` [已测试]。
- 栈：七个场景的 `error.stack`（`calls-beta-now` 是它的 `cause` 链）都有插件源文件目录 [已测试]。
  - `calls-beta-later`：栈上只有 beta，alpha 不在（新的计时器回调没有调用方帧）。
  - `calls-beta-now`：外层是内核包的 `KernelError`，它的栈只有 alpha（构造于 alpha 的计时器调服务时）；`cause` 的栈依次是 beta、alpha。`KernelError.plugin` 和 `culprit.plugin` 都是 `beta`。脚本按“第一个出现的目录”认人，于是停用了 **alpha**，这是脚本规则的结果，不是内核的选择。
- 停用后的重试（600 ms 代表 60 s），输出：

```
=== retry after disable, by enable (600 ms for 60 s) ===
[  5019ms] after disable: alpha=disabled
[  5620ms] alpha setup #2
[  5620ms] enable -> {"name":"alpha","version":"1","state":"active"} alpha=active
=== retry after disable, by use-same-object (600 ms for 60 s) ===
[  6221ms] use-same-object -> [{"name":"alpha","version":"1","state":"active"}] alpha=active
=== retry after disable, by use-new-object (600 ms for 60 s) ===
[  6823ms] use-new-object -> [{"name":"alpha","version":"1","state":"active"}] alpha=active
=== retry after a failed setup, by enable ===
[  6823ms] use -> "ACTIVATION_FAILED: ... alpha setup #1 fails" alpha=failed (activation of alpha@1 failed and was rolled back: ...)
[  7425ms] alpha setup #2
[  7425ms] enable -> {"name":"alpha","version":"1","state":"active"} alpha=active
=== retry after a failed setup, by use-same-object ===
[  8026ms] use-same-object -> [{"name":"alpha","version":"1","state":"active"}] alpha=active
=== retry after a failed setup, by use-new-object ===
[  8628ms] use-new-object -> [{"name":"alpha","version":"1","state":"active"}] alpha=active
=== enable() of a live plugin, and disable() of a disabled one ===
[  8628ms] enable(live alpha) -> {"name":"alpha","version":"1","state":"active"}
[  8628ms] disable(disabled alpha) -> "resolved" alpha=disabled
```

  - `disabled` 和 `failed` 两种状态，`enable(name)`、`use(同一对象)`、`use(新对象)` 都把插件重新激活 [已测试]。
  - 规格 §8.1 状态机写的是 `disable() → disabled; enable() → re-evaluated`，§3.5 写 `enable` 会清除失败、重新评估 [文档]。
  - 区别 [文档]：`enable` 沿用内核读进来的 plugin spec（§4.1：只读一次对象）；`use(对象)` 换上新对象。本次 `use(同一对象)` 也重跑了 setup（`alpha setup #2`）。
  - 对活插件 `enable()` 没有副作用；对已停用插件再 `disable()` 静默 resolve [已测试]。

## R5 关停 [已测试]

脚本：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r5-shutdown.ts`，输出 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/out-r5.txt`。H 挂法，10 个长轮询、5 个 `session` 作用域，`drainTimeoutMs` 500。处理函数听宿主信号参数作答。

```
=== stop accepting -> answer hanging requests -> root.close() -> settled() ===
[    14ms] 10 polls in flight, 5 sessions open
[    14ms] step 1: server.close() called (no new connections)
[    15ms]   a new connection now: ENOENT: connect ENOENT /private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r5-true.sock
[    16ms] step 2: all 10 hanging requests answered after 2ms: ["200 \"shutting-down\""]
[    17ms] step 3: root.close() resolved in 1ms
[    17ms] session s4 fragment dispose(close)
...
[    17ms] root fragment dispose(close)
[    17ms] step 4: settled() resolved in 0ms
[    17ms] server 'close' callback at +3ms; total shutdown 3ms
-- after root.close():
[    17ms]   root.call(endpoint, ping) -> rejected SCOPE_CLOSED: cannot call endpoint: scope root is closed
[    17ms]   root.open(session) -> rejected SCOPE_CLOSED: cannot open session under closed scope root
[    17ms]   use(new plugin) -> rejected SCOPE_CLOSED: kernel is closed
[    17ms]   use(claude-code v2) -> rejected SCOPE_CLOSED: kernel is closed
[    17ms]   enable(claude-code) -> rejected SCOPE_CLOSED: kernel is closed
[    17ms]   disable(claude-code) -> undefined
[    17ms]   root.close() again -> undefined
[    17ms]   explain().plugins: ["claude-code:disabled (kernel closed)"]

=== contrast: stop accepting -> root.close() with requests still hanging -> settled() ===
[    23ms] step 3: root.close() resolved in 0ms
[   524ms] session s4 fragment dispose(close)
[   524ms] step 4: settled() resolved in 501ms
[   525ms]   the hanging requests got: ["500 ABORTED"] by 502ms
[   525ms] server 'close' callback at +502ms; total shutdown 502ms
```

事实：
- Unix socket 上 `server.close()` 之后，新连接得到 `ENOENT`（socket 文件被删掉）[已测试]。
- `root.close()` 本身立即 resolve；挂着的调用由 `settled()` 等到排空结束，再以 `ABORTED` 结束 [已测试]。
- 片段从深到浅处置：session 先，root 后 [已测试]。
- 关闭之后，调用、`open`、`use`、`enable` 都被拒；`disable` 和再次 `close` 不报错 [已测试]。规格 §3.6、§9.2 的 `SCOPE_CLOSED` 条目与此一致 [文档]。

## 与规格不一致之处

- 没有发现内核行为与规格冲突的地方。
- 一处规格措辞没有覆盖到的情况，照实记下。规格 §3.5 和 §8.4 的 G7（“不会自锁”那条保证）说 `REENTRANT` 来自“另一个操作的处理函数内部”（a `setup()`、一个它构建的作用域处理函数）。实测中，**宿主的**进程级 `uncaughtException`/`unhandledRejection` 回调也会得到 `REENTRANT`，条件是故障来自正在运行的 setup 起的定时器或 Promise。原因推断是 `AsyncLocalStorage` 随异步上下文传播（见 R4）。复现：`/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-b/r4-faults.ts` 的 `interval-during-setup`、`reject-during-setup` 两个场景（direct）。规格 §15.1 第 7 条说过定时器“不被跟踪”为进行中的调用，但没有提到它们继承生命周期上下文。
- R1b 两处规格没写的事实（不算冲突）：派生句柄可以当宿主成员用；`timeout` 取 `Infinity` 或不小于 2^31 时会立刻超时。

## 没测成或没测的部分

- R1：`host-arg-signal` 在提交和 `use()` resolve 之间到达的请求（会拿到旧信号）没有构造出来测。`handoff` 模式下新版随后回滚的情况没有测。H 挂法下旧代码在处置后调服务的 `STALE` 没有单独测（R2b 测了 R 挂法）。H 挂法下升级回滚没有测，依据规格 G3。
- R2：按名字覆盖、按名字删除的路由表没有测，R2a 的“没有 404”只对原型的表成立。R2 没有测请求刚好在注销那一刻到达的竞态（215 次 ping 没撞上）。
- R3：一个钩子挂多个处理函数时的顺序没有测；200 对是在这台机器当时的负载下量的，乱序次数会随负载变。
- R4：栈里完全没有插件目录的故障没有构造（例如 Node 内部代 socket 发出、没人监听的 `'error'` 事件）。故障发生在**另一个**插件的 `use()` 进行中、而故障插件的定时器起于更早的操作时，上下文是哪一个，没有测。
- R5：R 挂法下的关停没有单独测；依据 R2a，`root.close()` 不会等也不会中止路由函数里挂着的请求，这一点是推断，没有测。
- 机器在被人使用，所有计时数字都有几毫秒的抖动。
