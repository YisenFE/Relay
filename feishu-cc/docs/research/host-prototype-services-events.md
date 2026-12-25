# 宿主原型实测：核心经服务还是经工厂参数，广播经宿主钩子

- 测试日期：2026-12-09
- 环境：Node v26.13.0（macOS），内核取自本仓库提交 `e059f0d`（分支 feishu-cc-m4）的 `packages/kernel/src/`，按绝对路径导入 `packages/kernel/src/index.ts`（Node 直接剥类型运行，不经 `dist/`）。
- 方法：一次性原型脚本，每个问题一个，全部放在 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/`。所有脚本只经同一个 `lib.ts` 导入内核（保证只有一份内核拷贝，`instanceof KernelError` 才可信）。每个脚本用 `nice -n 15 node <脚本>` 运行，输出存在同名 `.out` 文件里。**这个临时目录可能被系统清掉**；下面贴出的输出是脚本的原样打印（只截取了片段，没有改写）。
- 本文只记事实，不给设计建议。标 [已测试] 的是脚本跑出来的；标 [文档] 的是从内核规格 `packages/kernel/docs/kernel-spec.md` 或源码读来、没有单独跑过的。
- 术语。摆法 P：核心是宿主代码，由宿主自己装的插件 `core-host` 用 `provide(token, impl)` 绑成服务 `host/core`，别的插件在 `deps` 里写这个服务，用 `ctx.use(token)` 拿门面调用（规格 §3.8 的写法）。摆法 H：宿主调插件工厂函数时把核心对象当参数直接传进去，不经内核服务。两种摆法下广播都由核心调宿主钩子完成（`scope.call(hook, ...)`）。
- 原型宿主（`lib.ts` 的 `host`）：根上一个 `first` 钩子 `rootCmd`（A 挂在上面；`first` 默认 `throw` 策略，A 的失败和超时会传回宿主调用方）；两个 `parallel` 广播钩子 `event`（默认 `report` 策略）和 `eventT`（`errors: 'throw'`）；Q8 用的带键钩子 `kcmd` 和不带键钩子 `ucmd`；作用域种类 `session`（不限父作用域，原型里都开在 root 下）。默认 `drainTimeoutMs=300`、`disposeTimeoutMs=200`、`setupTimeoutMs=1000`。

## 总表

| 问题 | P 的结果 | H 的结果 | 出现“否定”了吗 |
|---|---|---|---|
| Q1 同步穿透（只 P） | 同步。提供方同步返回值，使用方拿到的就是值（不是 Promise）；同步抛错时使用方同步拿到 `KernelError`，`code=HANDLER`、`phase=service`、`plugin=core-host`，原错误在 `cause` 上。`transaction(fn)` 套三层、回调里调同一门面的别的方法和工厂注入的普通对象，全程同步；回调里抛错，提供方能用真实 SQLite 的 `ROLLBACK` 回滚 | 不适用 | 没有。意外：回调里使用方自己抛的错，记在提供方 `core-host` 的账上（`errors` 计数和 `lastError`） |
| Q2 插件处理函数里触发另一作用域的宿主钩子 | 调得通，没有 `KernelError`。B 抛错按钩子策略走：`report` 进 `onError`，`throw` 让核心那次调用 reject，A 等着它时传回 A。给广播设的超时，在两种策略下都会让调用 reject。A 那次调用超时或被中止，**不会**中止给 B 的广播（它不是 A 的子调用）。唯一差别：A 的调用已经中止后，再经“处理函数 ctx 拿到的门面”调核心，门面当场抛 `TIMEOUT`，核心不执行，也就没有广播；经 `setup()` 里拿的门面调则照常执行 | 同 P，但中止之后调核心照常执行、照常广播 | 没有出现 `NOT_OWNER`、`REENTRANT`；已经发起的广播不会被 A 的超时或中止掐掉。**但接近“否定”的一处要照实说**：P 下 A 的调用中止之后，它再经处理函数门面写入时，写入本身被拒（`TIMEOUT`），所以那条广播根本不会发生。掐断点在写入这一步，不在广播这一步 |
| Q3 广播放进核心自己的队列，脱离调用上下文发起 | 内核唯一的环境上下文是它私有的生命周期 `AsyncLocalStorage`。在 A 的 `setup()` 里写入、广播直接发或用 `setImmediate` 发时，B 的处理函数在那次 `use()` 的上下文里运行，此时它请求生命周期操作会得到 `REENTRANT`；用 `AsyncResource` 或 `AsyncLocalStorage.snapshot()` 发则脱离，同样的请求排在那次 `use()` 之后执行成功。从普通处理函数写入时，四种方式都没有差别。Q2 的各项在队列形态下结果相同：A 超时既不中止正在跑的广播，也不取消还排在队里、A 超时后才发出的广播；B 抛错进 `onError`，传不回 A；排队中的广播在 `explain().inflight` 里看不到，发出后才出现。每会话串行队列：B 看到的顺序是 1、2、3；用 `hook.with({ timeout })` 设超时，慢的第 1 个超时后队列接着发 2、3，而 B 的第 1 个处理函数还在跑 | 同 P | 没有。（`setImmediate` 不脱离上下文，这本身是 Node 的行为） |
| Q4 重载期间 | B 升级：`use()` 等到新版在 session 作用域建好片段就提交（约等于新版 session 处理函数的 150ms），不等排空。旧处理函数的 `ctx.signal` 在提交后约 `drainTimeoutMs`（300ms）时中止。挂着的那次宿主钩子调用以 `ABORTED` reject（`report` 策略的 `parallel` 也一样）。升级中发的事件到旧版，提交后发的到新版。A 升级后，旧一代的迟到定时器调核心：旧片段还在退役（被一个挂着的调用占住）时写得进去；旧片段处置之后两种门面都得到 `STALE`，写不进去 | B 升级的结果同 P。A 旧一代的迟到定时器经注入对象调核心：无论旧片段是否已处置，**都照常写进去** | 不是“否定”，是两种摆法的实质差别（见下文“P 和 H 的实质差别”） |
| Q5 工厂重调是不是升级 | 是升级（换代）：同名、同 `version`、配置不同的新对象会让新 `setup()` 运行、旧片段以 `dispose('upgrade')` 处置；连同一个对象再 `use()` 一次也是换代。混合批次被拒：`INVALID`、`phase=validate`，什么都不变，`explain().rejected` 里列着。一批升级中有一个新版 setup 失败：`UPGRADE_FAILED`，整批回滚，已经建好的新版以 `dispose('rollback')` 处置，排在失败者之后的成员的新版 setup 根本没运行，全员仍是旧版。一批新装中有一个 setup 失败：`use()` 以 `ACTIVATION_FAILED` reject；排在它之前和之后（只有顺序关系、不依赖它）的成员都激活了，依赖它的成员 `inactive`，失败者 `failed`；`enable(name)` 或 `use(新对象)` 都能重试 | 同 P | 没有 |
| Q6 宿主装的能力插件（只 P） | 能力插件没装时，`deps` 写服务的插件处于 `inactive`，理由是 `missing provider for service host/core`；写插件名的，理由是 `missing plugin core-host`。能力插件装上后这些插件自动激活。插件激活后能力插件被 `disable`：依赖方变成 `degraded`，不拆；调用得到 `INACTIVE`。服务绑在 root 上时，session 作用域的片段（建造时）和 session 作用域上的处理函数都能用 | 不适用 | 没有 |
| Q7 作用域开关的代价和坏作用域 | 10 个插件、每个都有 session 片段：5 个作用域时，升级一个插件中位 0.17ms，`explain()` 中位 0.06ms；50 个作用域时分别是 0.45ms 和 0.32ms（片段处理函数很轻，见正文）。新版只在一个作用域里建失败时，整次升级以 `UPGRADE_FAILED` 失败；关掉那个作用域后再升级就成功。`close()` 后用同一个 id 重新 `open()` 可行，片段重建：刚 `await close()` 完、`settled()` 之后、旧作用域还有调用在排空时三种情况都可行 | 同 P（50 个作用域时 0.50ms 和 0.54ms） | 没有 |
| Q8 `Runtime.call` 的第一个参数 | 带键钩子：返回的 Promise reject，拿到的是原始错误（`Error` 或 `TypeError`），**不是** `KernelError`，也不是同步抛出；不带键钩子不受影响。`explain().inflight` 里不留痕迹 | 同 P | 已知的小毛病确实存在，但形态和 `docs/plan.md` 的记载不同：是 reject，不是同步抛出 |

## P 和 H 的实质差别（只列测到的）

1. **A 旧一代的迟到调用。** [已测试] 脚本 `q4-reload.ts` 第 2 部分。P 下，旧片段处置之后，旧代码经门面调用核心得到 `STALE`，写不进去；旧片段还在退役时（被一个挂着的调用占住，最长到 `drainTimeoutMs`）仍写得进去。H 下，旧代码握着注入的对象，处置后照常写，内核无从拦截。
2. **调用已中止后再调核心。** [已测试] 脚本 `q2-cross-scope.ts` 第 9 步。P 下，经处理函数 `ctx.use()` 拿到的门面在所属调用中止后再调，当场抛 `TIMEOUT`（或 `ABORTED`），提供方不执行。经 `setup()` 里拿的门面调，照常执行（门面不挂在任何调用上）。H 下照常执行。
3. **失败归谁。** [已测试] P 下，核心方法抛出的错误被包成 `KernelError`（`phase=service`），记在 `core-host` 的账上；`transaction(fn)` 的回调里使用方自己抛的错也记在 `core-host` 头上（`q1-sync.ts`）。H 下，核心那一层不经内核：`q2-cross-scope.ts` 第 4 步 H 的错误链比 P 少 `core-host` 那一层，直接由 A 的钩子帧包装 B 的错误 [已测试]。核心自己同步抛出的原始错误在 H 下会由使用方的钩子帧包装、记在使用方头上，这一点读自 `Runtime.attribute`，没有单独测 [文档]。
4. **可见性。** [已测试] P 下，核心的每次方法调用在 `explain().inflight` 里列为 `host/core.<方法>`，持有 `core-host` 的片段（`q1-sync.ts` 的 `L3 inflight=`）；`explain().services` 列出服务的提供方和使用方，`deps` 不满足时插件处于 `inactive` 并说明理由（`q6-capability.ts`）。H 下这些都没有：核心调用对内核不可见。
5. **没有差别的地方。** [已测试] 广播本身（宿主钩子调用）在两种摆法下表现一致：调得通，不是 A 调用的子调用，错误、超时和 `inflight` 的显示都相同（Q2、Q3）；升级和批次行为相同（Q4 第 1 部分、Q5）；作用域代价同一量级（Q7）；Q8 与摆法无关。

## 和规格、计划不一致或规格没写的地方

1. **Q8，不是 `KernelError`。** 规格 §9.1 说“内核抛出或归因的每个错误都是 `KernelError`”。实际上，带键宿主钩子的第一个参数 `String()` 会抛时，调用方拿到的是原始的 `Error`/`TypeError`（`instanceof KernelError=false`）。`docs/plan.md` 记的是“仍会同步抛给调用方”，实测是返回一个 reject 的 Promise：`Runtime.call` 是 async 函数，`String(args[0])` 在它里面执行。复现脚本 `q8-call-arg.ts`。[已测试]
2. **一批新装中有一个失败时，排在它之后的成员。** 规格 §3.5 说 `ACTIVATION_FAILED` 的情况下“激活在它之前的成员保持激活”，没说之后的。实测排在失败者之后、只有顺序关系的成员也激活了，`use()` 在这之后才 reject，reject 的错误只点名失败者。复现脚本 `q5-batches.ts` 的 d)。[已测试]
3. **session 作用域处理函数失败时的措辞。** session 作用域处理函数失败，错误的 `phase` 是 `setup`，消息写“p0 failed in setup @ root/session:s3”（`q7-scopes.ts`）。规格 §9.1 的 `Phase` 没有单独的作用域处理函数阶段，所以这和规格不矛盾，只是读消息的人可能误以为是根上的 `setup()` 失败了。[已测试]
4. 除上面三条外，测到的行为都和规格所写一致，包括：§5“超时和中止总是 reject”（Q2 第 5 步、Q4 第 1 部分）；§4.5 的 V2（规格给“已中止的调用里调门面，当场抛错、不执行提供方”这条保证起的编号）、`STALE`；§15.1 第 9 条（坏作用域让整次升级失败）；§3.5 混合批次 `INVALID`；§8.6 同名 `use()` 不论版本都是升级。

---

## Q1 同步穿透（只 P）

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q1-sync.ts`。`core-host` 提供 `host/core`，方法有 `get`、`put`、`boom`（同步抛错，原错误带 `code='E_CORE'`）和 `transaction(fn)`。实现用 `node:sqlite` 的内存库：最外层执行 `BEGIN`，成功时 `COMMIT`，抛错时 `ROLLBACK`，里层只计深度；回调返回 Promise 时拒绝执行。使用方 `consumer` 是一个工厂函数，注入一个普通对象 `helper`。在 `rootCmd` 处理函数里，分别用处理函数 `ctx.use()` 拿的门面和 `setup()` 里存下的门面，各跑一遍：一个用 `trySync` 判断返回的是值、Promise 还是同步抛出。

**关键输出**（`q1-sync.out`，处理函数门面那一遍；`setup()` 门面那一遍的结果相同）：

```
    4ms get("missing"): returned undefined (typeof undefined)
    4ms put("a","1"): returned 1 (typeof number)
    5ms get("a"): returned "1" (typeof string)
    5ms boom(): threw synchronously KernelError{code=HANDLER phase=service plugin=core-host hook=host/core.boom scope=root msg="core-host failed in host/core.boom @ root: provider sync boom"}
      <- cause Error{msg="provider sync boom"}
    5ms   boom instanceof Error: true  original code on cause: E_CORE  same object as provider threw: false
    5ms nested transaction: returned "L1(L2(L3))" (typeof string)
    5ms     L1 put=1
    5ms     L2 get="1"
    5ms     L3 put=1
    5ms     L3 inflight=[{"hook":"rootCmd","scope":"root","plugins":["consumer"]},{"hook":"host/core.transaction","scope":"root","plugins":["core-host"]},{"hook":"host/core.transaction","scope":"root","plugins":["core-host"]},{"hook":"host/core.transaction","scope":"root","plugins":["core-host"]}]
    5ms    counts after commit: {"begin":1,"commit":1,"rollback":0}  rows: [{"k":"a","v":"1"},{"k":"handler-x","v":"1"},{"k":"handler-y","v":"stamped:y"}]
    5ms throwing transaction: threw synchronously KernelError{code=HANDLER phase=service plugin=core-host hook=host/core.transaction scope=root msg="core-host failed in host/core.transaction @ root: consumer callback throws at L2"}
      <- cause Error{msg="consumer callback throws at L2"}
    6ms    counts after rollback: {"begin":2,"commit":1,"rollback":1}  doomed rows: []
    6ms async callback: threw synchronously KernelError{code=HANDLER ... msg="core-host failed in host/core.transaction @ root: transaction callback returned a Promise"}
...
    6ms explain core-host errors/lastError: 8 "transaction callback returned a Promise"
    6ms explain consumer errors: 0
    6ms onError count: 0
```

**读法。**
- 同步值穿透门面后仍是同步值。同步抛错在使用方那里同步抛出。使用方拿到的不是原错误对象，而是一个包装它的 `KernelError`：`code=HANDLER`、`phase=service`、`plugin=core-host`、`hook=host/core.<方法>`。原错误（连同它的 `code` 字段）在 `cause` 上。[已测试]
- 嵌套三层的 `transaction`、回调里的 `get`/`put` 和注入的 `helper.stamp` 全程同步，没有报错。L3 里看到 `inflight` 中有三个 `host/core.transaction` 调用，各持有 `core-host` 的片段。[已测试]
- L2 回调里抛错时，L2 那层 `transaction` 把它包成 `KernelError`；L1 再收到时，因为是同一帧（同一插件、同一钩子、同一作用域、同一阶段），原样往外传，最终只包了一层（`cause` 链只有两级）。提供方 catch 后执行了 `ROLLBACK`，数据库里没有 doomed 行。[已测试]
- 意外：回调里使用方自己的错误被记在提供方头上。8 次错误都计入了 `core-host`（每遍 4 次：`boom` 两次、throwing transaction 一次、async callback 一次），`consumer` 计 0。原因 [文档]：`packages/kernel/src/runtime.ts` 的 `Runtime.invokeService` 把提供方方法里同步抛出的任何东西都交给 `Runtime.attribute`，归到提供方。
- 源码里的原因 [文档]：`Runtime.invokeService` 在提供方返回值不是 thenable 时直接 `return r`，所以门面是同步的。

**没测的。** 门面在钩子调用之外使用（宿主直接拿门面），原型里没有这种用法。

## Q2 从插件处理函数里触发另一个作用域上的宿主钩子

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q2-cross-scope.ts`，P、H 各跑一遍。核心持有 session `s1` 的句柄，有两个方法。`write` 是同步的：内部同步发起 `s1.call(event|eventT, ev)`，把结果包进对象里返回。`writeAwait` 是异步的：可选地 `await sleep(delay)`，再广播并 await 它。A 挂在根上的 `rootCmd`，B 在 session 作用域上挂 `event` 和 `eventT`。第 10 步是正对照：A 用 `ctx.call` 调自己发布的钩子 `a/inner`，C 挂在上面而且慢，A 超时后看 C 是否被中止，以确认“子调用会被连带中止”这个机制确实存在、可以观察到。

**关键输出**（`q2-cross-scope.out`，P；H 除注明处外相同）：

```
--- 1 sync write -> broadcast, B ok [rootCmd 'sync']
    5ms core: broadcasting #1 'hello' on root/session:s1 via event
    5ms B: got #1 'hello' (mode ok)
    9ms A: inflight right after write: [{"hook":"rootCmd","scope":"root","plugins":["A"]},{"hook":"event","scope":"root/session:s1","plugins":["B"]}]
    9ms host call of A: resolved "A ok"

--- 3 B throws, parallel default policy (report) [rootCmd 'sync']
  [onError] KernelError{code=HANDLER phase=call plugin=B hook=event scope=root/session:s1 msg="B failed in event @ root/session:s1: B throws on #3"}
  715ms A: broadcast outcome: resolved "broadcast #3 resolved"
  715ms host call of A: resolved "A ok"

--- 4 B throws, errors:throw hook, A awaits the broadcast [rootCmd 'awaitT']
 1068ms host call of A: rejected KernelError{code=HANDLER phase=call plugin=A hook=rootCmd ...}
      <- cause KernelError{code=HANDLER phase=service plugin=core-host hook=host/core.writeAwait ...}
      <- cause KernelError{code=HANDLER phase=call plugin=B hook=eventT scope=root/session:s1 ...}
      <- cause Error{msg="B throws on #4"}

--- 5 B slow, broadcast timeout=50 (report policy), A awaits [rootCmd 'awaitTimeoutB']
 1471ms B: ctx.signal aborted on #5: KernelError{code=TIMEOUT phase=call plugin=undefined hook=event scope=root/session:s1 msg="event timed out after 50ms"}
 1471ms host call of A: rejected KernelError{code=HANDLER phase=call plugin=A hook=rootCmd ... msg="A failed in rootCmd @ root: core-host failed in host/core.writeAwait @ root: event timed out after 50ms"}

--- 7 A writes (B slow starts), then A times out at 50ms: is B aborted? [rootCmd 'writeThenHang' timeout=50]
 2225ms B: got #7 'before-abort' (mode slow)
 2276ms host call of A: rejected KernelError{code=TIMEOUT phase=call plugin=A hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}
 2426ms B: slow handler for #7 finished (signal.aborted=false)
 2427ms A(bg): broadcast outcome: resolved "broadcast #7 resolved"

--- 8 A calls an async write that broadcasts 100ms later; A times out at 50ms [rootCmd 'awaitDelayed' timeout=50]
 2679ms host call of A: rejected KernelError{code=TIMEOUT ... msg="rootCmd timed out after 50ms"}
 2729ms core: broadcasting #8 'after-delay' on root/session:s1 via event
 2730ms B: got #8 'after-delay' (mode ok)

--- 9 A calls write AFTER its call timed out (facade from handler ctx / injected) [rootCmd 'writeAfterAbort:handler' timeout=50]
 3081ms A: my call is aborted (TIMEOUT); now calling core.write via facade from handler
 3081ms A: write after abort threw KernelError{code=TIMEOUT phase=call plugin=core-host hook=host/core.write scope=root msg="rootCmd timed out after 50ms"}

--- 9b same, P facade captured in setup() [rootCmd 'writeAfterAbort:setup' timeout=50]
 3484ms core: broadcasting #9 'after-abort' on root/session:s1 via event
 3484ms B: got #9 'after-abort' (mode ok)

--- 10 positive control: A ctx.call(a/inner) -> C slow; A times out at 50ms [rootCmd 'control' timeout=50]
 3887ms C (control): ctx.signal aborted: KernelError{code=TIMEOUT phase=call plugin=undefined hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}

--- 11 A aborted by caller signal at 30ms while B slow is running (A awaits broadcast)
 4271ms host call of A: rejected KernelError{code=ABORTED phase=call plugin=A hook=rootCmd scope=root msg="rootCmd was aborted while A was handling it: host aborts"}
 4441ms B: slow handler for #10 finished (signal.aborted=false)
```

H 下与 P 不同的两处，原样摘自 `q2-cross-scope.out` 的 H 部分。第 4 步的错误链少了 `core-host` 那一层；第 9 步的写入照常执行：

```
--- 4 B throws, errors:throw hook, A awaits the broadcast [rootCmd 'awaitT']
 5680ms core: broadcasting #4 'awaited-T' on root/session:s1 via eventT
 5680ms B: got #4 'awaited-T' (mode throw)
 5680ms host call of A: rejected KernelError{code=HANDLER phase=call plugin=A hook=rootCmd scope=root msg="A failed in rootCmd @ root: B failed in eventT @ root/session:s1: B throws on #4"}
      <- cause KernelError{code=HANDLER phase=call plugin=B hook=eventT scope=root/session:s1 msg="B failed in eventT @ root/session:s1: B throws on #4"}
      <- cause Error{msg="B throws on #4"}

--- 9 A calls write AFTER its call timed out (facade from handler ctx / injected) [rootCmd 'writeAfterAbort:handler' timeout=50]
 7693ms A: my call is aborted (TIMEOUT); now calling core.write via injected object
 7693ms core: broadcasting #9 'after-abort' on root/session:s1 via event
 7693ms B: got #9 'after-abort' (mode ok)
 7693ms host call of A: rejected KernelError{code=TIMEOUT phase=call plugin=A hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}
      <- cause KernelError{code=TIMEOUT phase=call plugin=undefined hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}
 7693ms A: write after abort returned n= 9 ; outcome: resolved "broadcast #9 resolved"
```

H 的其余各步和 P 逐项相同（同一文件里可以对照）。

**读法。**
- 调得通。不论同步发起，还是在 `await` 之后发起，都没有 `NOT_OWNER`、`REENTRANT` 或任何 `KernelError`。[已测试]
- B 抛错：`report` 策略下进 `onError`，广播的 Promise 照常 resolve，A 不受影响；`throw` 策略下广播 reject，A 若 await 它，就收到包装后的错误。[已测试]
- 给宿主钩子调用设超时，用的是 `host.event.with({ timeout: 50 })`。超时后 B 的 `ctx.signal` 中止，广播 reject `TIMEOUT`，`report` 策略下也一样（规格 §5“超时和中止总是 reject”）。B 的处理函数不会被强行停下，它跑完了（`finished (signal.aborted=true)`）。[已测试]
- A 那次调用超时（第 7、8 步）或被调用方的 signal 中止（第 11 步），都不影响核心发起的广播：B 的 `ctx.signal` 没有中止，广播照常完成；在 A 超时之后才发起的广播（第 8 步）也照常送达。正对照（第 10 步）里，A 用 `ctx.call` 发起的子调用随 A 的超时一起中止。说明宿主调用确实不是 A 调用的子调用。[已测试]
- `explain().inflight` 把 A 的那次调用和广播列成两条平级记录（`rootCmd`@root 持有 A，`event`@root/session:s1 持有 B），没有父子字段。[已测试]
- 第 9 步是 P、H 的差别：A 的调用中止后，P 的处理函数门面当场抛 `TIMEOUT`，核心不执行；`setup()` 门面和 H 的注入对象照常执行。[已测试]
- 源码里的原因 [文档]：`packages/kernel/src/runtime.ts` 的 `Runtime.handle` 里，`call` 调 `this.call(n, h, args, undefined)`，没有传调用者，也没有传父调用；`Runtime.begin` 只跟随作用域、父调用和调用选项的 signal。第 9 步的拒绝来自 `Runtime.invokeService` 里的 `if (call.ctrl.signal.aborted)` 那一分支（规格 §4.5 的 V2）。

**没测的。** B 所在的 session 作用域在广播途中被关闭。

## Q3 核心自己的队列，脱离调用上下文发起

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q3-queue.ts`。核心维护每会话一条 Promise 链，广播排在链上。把排队这一步放进四种上下文：`direct`（原地）、`setImmediate`、`AsyncResource`（在核心创建时 new 出来，用 `runInAsyncScope`）、`AsyncLocalStorage.snapshot()`（核心创建时取）。

`AsyncLocalStorage.exit` 测不了：内核的 `AsyncLocalStorage` 实例是私有字段（`Runtime` 的 `lifecycle`），宿主拿不到这个实例去 `exit()`。所以用 `snapshot()` 代替，它恢复的是取快照时所有存储的状态。

“是否脱离 A 的调用上下文”的探针：内核唯一的环境上下文就是这个生命周期存储（`Runtime.exclusive` 用它判 `REENTRANT`），调用的父子关系是显式传递的。所以让 B 的处理函数请求一次生命周期操作 `disable('dummy')`，看会不会得到 `REENTRANT`。写入点分两种：A 的 `setup()` 里（那次 `use()` 还挂着，setup 写完后 `await sleep(80)`），以及 A 的普通处理函数里。

**关键输出**（`q3-queue.out`，第二次运行，P。H 的对应各行结果相同，只有时间戳不同；“Q2's items under the queue” 的 `detach=AsyncResource` 那一段，结果也和下面 `direct` 那段相同）：

```
--- [P] detach=direct
    4ms B: disable('dummy') from #1: KernelError{code=REENTRANT phase=lifecycle plugin=undefined hook=undefined scope=undefined msg="'disable' requested while 'use' is running (from one of its handlers); it would wait for itself"}
   85ms use(A) -> resolved ["active"]
  107ms B: disable('dummy') from #2: ok
  202ms outcomes: #1 ok #2 ok #3 ok | onError: none
--- [P] detach=setImmediate
  203ms B: disable('dummy') from #1: KernelError{code=REENTRANT phase=lifecycle plugin=undefined hook=undefined scope=undefined msg="'disable' requested while 'use' is running (from one of its handlers); it would wait for itself"}
  285ms use(A) -> resolved ["active"]
  306ms B: disable('dummy') from #2: ok
--- [P] detach=AsyncResource
  401ms core: dispatch #1 'probe-from-setup'
  401ms B: start #1 'probe-from-setup'
  482ms use(A) -> resolved ["active"]
  483ms B: disable('dummy') from #1: ok
  505ms B: disable('dummy') from #2: ok
--- [P] detach=ALS.snapshot
  603ms core: dispatch #1 'probe-from-setup'
  603ms B: start #1 'probe-from-setup'
  685ms use(A) -> resolved ["active"]
  685ms B: disable('dummy') from #1: ok
  706ms B: disable('dummy') from #2: ok

--- [P] detach=direct: Q2's items under the queue
  801ms core: dispatch #1 'slow-a'
  801ms L: start #1 'slow-a'
  825ms A: inflight while its broadcast is queued/running: [{"hook":"rootCmd","scope":"root","plugins":["A"]},{"hook":"event","scope":"root/session:s1","plugins":["L"]}]
  851ms (a) A writes slow-a (L takes 200ms), A times out at 50ms -> rejected KernelError{code=TIMEOUT phase=call plugin=A hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}
      <- cause KernelError{code=TIMEOUT phase=call plugin=undefined hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}
 1003ms L: end #1 (signal.aborted=false)
 1003ms core: #1 resolved
 1024ms core: dispatch #2 'slow-blocker'
 1024ms L: start #2 'slow-blocker'
 1046ms A: inflight while its broadcast is queued/running: [{"hook":"rootCmd","scope":"root","plugins":["A"]},{"hook":"event","scope":"root/session:s1","plugins":["L"]}]
 1076ms (b) A writes behind a 200ms event, A times out at 50ms -> rejected KernelError{code=TIMEOUT phase=call plugin=A hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}
      <- cause KernelError{code=TIMEOUT phase=call plugin=undefined hook=rootCmd scope=root msg="rootCmd timed out after 50ms"}
 1225ms L: end #2 (signal.aborted=false)
 1225ms core: #2 resolved
 1226ms core: dispatch #3 'queued-b'
 1226ms L: start #3 'queued-b'
 1226ms core: #3 resolved
 1247ms core: dispatch #4 'throw'
 1247ms L: start #4 'throw'
 1247ms core: #4 resolved
 1267ms A: inflight while its broadcast is queued/running: [{"hook":"rootCmd","scope":"root","plugins":["A"]}]
 1568ms (c) A writes an event L throws on -> resolved "A late"
 1590ms outcomes: #1 ok #2 ok #3 ok #4 ok | onError: HANDLER:L

--- [P] per-session serial queue, 3 events, B's #1 takes 200ms; broadcast timeout=none
 2832ms B order: start#1 end#1 start#2 end#2 start#3 end#3 | outcomes: #1 ok #2 ok #3 ok | inflight now: []

--- [P] per-session serial queue, 3 events, B's #1 takes 200ms; broadcast timeout=100
 2934ms B: #1 signal aborted (TIMEOUT)
 2934ms core: #1 rejected KernelError{code=TIMEOUT phase=call plugin=B hook=event scope=root/session:s1 msg="event timed out after 100ms"}
 2934ms core: dispatch #2 'e2'
 3033ms B: end #1
 3185ms B order: start#1 start#2 end#2 start#3 end#3 end#1 | outcomes: #1 TIMEOUT #2 ok #3 ok | inflight now: []

--- a fire-and-forget host call that rejects, without a catch (does it surface as unhandledRejection?)
 6372ms [unhandledRejection] KernelError{code=HANDLER phase=call plugin=T hook=eventT scope=root/session:s9 msg="T failed in eventT @ root/session:s9: T throws"}
```

**读法。**
- 和 Q2 一样，广播都不是 A 调用的子调用（“Q2's items under the queue” 一段，测了 `direct` 和 `AsyncResource` 两种，P、H 各一遍）：
  - (a) A 超时时，L 正在处理 A 的广播，L 的 `ctx.signal` 没有中止，广播照常完成；
  - (b) A 的广播排在一个 200ms 的事件后面，A 超时（1076ms）之后才发出（1226ms），照常送达；
  - (c) L 抛错进 `onError`（`HANDLER:L`），A 的调用照常 resolve；
  - 排在队里、还没发出的广播在 `explain().inflight` 里看不到，(b) 中 1046ms 那条只列着正在跑的 `slow-blocker`。

  [已测试]
- 四种方式唯一的可观察差别出现在写入发生在生命周期操作的处理函数里（这里是 A 的 `setup()`）、而且那次操作还没结束的时候。`direct` 和 `setImmediate` 把那次 `use()` 的上下文带进了 B 的处理函数，B 请求生命周期操作时得到 `REENTRANT`。`AsyncResource` 和 `snapshot()` 真正脱离了，B 的 `disable` 排进队列，等 `use(A)` 结束后成功（B 在 401ms 开始处理，`disable` 在 483ms 成功，`use(A)` 在 482ms 结束）。从普通钩子处理函数写入时，四种方式没有差别。[已测试]
- 每会话串行队列：B 看到的顺序是 1、2、3。超时用 `hook.with({ timeout })` 设，它属于调用选项 `CallOptions`（`packages/kernel/src/api.ts` 的 `CallOptions`）。第 1 个超时后，队列马上发 2、3。这时 B 的第 1 个处理函数还在跑（`end #1` 在 2、3 之后），也就是说，超时之后 B 同时在处理两个事件，串行只到“调用”这一层，管不住处理函数本身。[已测试]
- 一次宿主钩子调用 reject 了却没人接，会变成进程级的 `unhandledRejection`。[已测试]

**没测的。** 队列里的广播碰上 B 正在升级的情况（Q4 第 1 部分在非队列形态下测了）。`setImmediate` 和 `snapshot()` 两种方式没有跑“Q2 的各项”那一段，只跑了 `REENTRANT` 探针。`AsyncLocalStorage.exit` 测不了，原因见上，用 `snapshot()` 代替。

## Q4 重载期间

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q4-reload.ts`，`drainTimeoutMs=300`，`disposeTimeoutMs=200`。

第 1 部分：B@1 在 session `s1` 上处理 #1 时挂 1000ms；接着 `use(B@2)`，B@2 的 session 处理函数要 150ms；在升级途中（+50ms）发 #2，升级提交后发 #3。

第 2 部分：A@1 的 `setup()` 设两个忘了清的定时器，分别在升级后约 +100ms 和 +700ms 触发。P 下，定时器分别经两种门面调核心：`setup()` 里存下的门面，以及一次 `rootCmd` 处理函数里存下的门面。H 下经注入对象调核心。分两种情况：有一个挂着的 A@1 调用占住旧片段，直到排空超时；没有挂着的调用。

**关键输出**（`q4-reload.out`）：

```
================ [P] part 1: upgrade B while its handler hangs (drainTimeoutMs=300) ================
    4ms B@1: got #1 'hang'
   25ms use(B@2) starts; B@2 session handler takes 150ms
   77ms event sent DURING the upgrade (staging):
   77ms B@1: got #2 'during'
  176ms B@2: session handler built
  176ms use(B@2) resolved after 151ms: [{"name":"B","version":"2","state":"active"}]
  176ms explain().retiring right after commit: [{"plugin":"B","version":"1","scope":"root","reason":"upgrade","heldBy":0},{"plugin":"B","version":"1","scope":"root/session:s1","reason":"upgrade","heldBy":1}]
  177ms B@2: got #3 'after-commit'
  477ms B@1: #1 ctx.signal aborted, reason KernelError{code=ABORTED phase=lifecycle ... msg="event aborted after 300ms drain: retiring B (upgrade)"}
  478ms outcome of the hanging #1: #1 rejected after 475ms: KernelError{code=ABORTED phase=call plugin=B hook=event scope=root/session:s1 msg="event aborted after 300ms drain: retiring B (upgrade)"}
  478ms B@1: session fragment signal aborted
  478ms B@1: session fragment dispose(upgrade)
  479ms settled 453ms after use() started; retiring now: []

================ [H] part 1: upgrade B while its handler hangs (drainTimeoutMs=300) ================
  480ms B@1: got #1 'hang'
  553ms B@1: got #2 'during'
  653ms use(B@2) resolved after 152ms: [{"name":"B","version":"2","state":"active"}]
  653ms outcomes: #2 resolved after 0ms | #3 resolved after 0ms
  955ms B@1: #1 ctx.signal aborted, reason KernelError{code=ABORTED phase=lifecycle plugin=undefined hook=undefined scope=root/session:s1 msg="event aborted after 300ms drain: retiring B (upgrade)"}
  955ms outcome of the hanging #1: #1 rejected after 476ms: KernelError{code=ABORTED phase=call plugin=B hook=event scope=root/session:s1 msg="event aborted after 300ms drain: retiring B (upgrade)"}
  955ms B@1: session fragment dispose(upgrade)

================ [P] part 2: ... an in-flight call holds A@1 until the drain timeout ================
  989ms use(A@2) resolved after 1ms; retiring: [{"plugin":"A","version":"1","scope":"root","reason":"upgrade","heldBy":1}]
 1089ms A@1 timer +130ms: setup-facade.write -> 1
 1089ms A@1 timer +130ms: handler-facade.write -> 2
 1290ms A@1: hanging call aborted (ABORTED)
 1290ms A@1: root fragment dispose(upgrade)
 1688ms A@1 timer +730ms: setup-facade.write threw KernelError{code=STALE phase=service plugin=A hook=host/core.write scope=root msg="A used host/core.write through a context whose fragment @ root was disposed"}
 1688ms A@1 timer +730ms: handler-facade.write threw KernelError{code=STALE ...}
 1891ms rows the core holds: ["A@1 timer +130ms setup-facade","A@1 timer +130ms handler-facade"]

================ [P] part 2: ... no in-flight call ================
 1924ms A@1: root fragment dispose(upgrade)
 1924ms use(A@2) resolved after 1ms; retiring: []
 2023ms A@1 timer +130ms: setup-facade.write threw KernelError{code=STALE ...}
 2024ms A@1 timer +130ms: handler-facade.write threw KernelError{code=STALE ...}
 2623ms A@1 timer +730ms: setup-facade.write threw KernelError{code=STALE ...}
 2825ms rows the core holds: []

================ [H] part 2: ... an in-flight call holds A@1 until the drain timeout ================
 2958ms A@1 timer +130ms: injected core.write -> 1
 3159ms A@1: root fragment dispose(upgrade)
 3556ms A@1 timer +730ms: injected core.write -> 2
 3759ms rows the core holds: ["A@1 timer +130ms injected","A@1 timer +730ms injected"]

================ [H] part 2: ... no in-flight call ================
 3791ms A@1: root fragment dispose(upgrade)
 3891ms A@1 timer +130ms: injected core.write -> 1
 4492ms A@1 timer +730ms: injected core.write -> 2
 4692ms rows the core holds: ["A@1 timer +130ms injected","A@1 timer +730ms injected"]
```

（第 2 部分的 P 输出里夹着两行 `B@1: #1 hanging handler returned`：那是第 1 部分里被中止、但没有停下的 1000ms 处理函数自己跑完了，不属于第 2 部分。）

**读法。**
- B 升级：`use()` 在新版所有片段建好时提交并 resolve（151ms，约等于 B@2 的 session 处理函数耗时），不等旧版排空。[已测试]
- 旧处理函数的 `ctx.signal` 在提交后约 300ms 中止（= `drainTimeoutMs`），理由是 `ABORTED`，"retiring B (upgrade)"。挂着的那次宿主钩子调用以 `ABORTED` reject。这是 `report` 策略的 `parallel` 钩子，照样 reject。中止之后旧片段才处置（`dispose(upgrade)`）。被中止的处理函数并不会停下，1000ms 到了它自己返回。[已测试]
- 升级途中（暂存期间）发的 #2 到旧版 B@1；提交后发的 #3 到新版 B@2。[已测试]
- A 升级后的迟到定时器，P 下的结果取决于旧根片段是否已处置，和门面从哪里拿的无关：
  - 旧片段被一个挂着的调用占住、还在退役时，两种门面都写得进去；
  - 旧片段处置后，两种门面都得到 `STALE`，核心不执行；
  - 没有挂着的调用时，旧片段在提交的同一时刻就处置了，第一个迟到定时器（+100ms）就已经是 `STALE`。

  [已测试]
- H 下，两种时机、两种情况都照常写进去，内核不知道。[已测试]
- 源码里的原因 [文档]：`Runtime.invokeService` 的 `STALE` 判断看的是使用方片段的 `state === 'disposed'`，不是看提交与否。

**没测的。** 让旧片段的 `dispose` 变慢、拉长退役期（用挂着的调用代替了）；B 的升级碰上作用域正在关闭。

## Q5 工厂重调是不是升级

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q5-batches.ts`，P、H 各一遍。工厂函数 `factory(arr, name, config)` 是 P 时声明 `deps: [coreToken]`，是 H 时在闭包里握着核心。`setup()` 写一行到核心，并返回一个会打印处置理由的 `dispose`。

**关键输出**（`q5-batches.out`，P；H 相同）：

```
--- a) same factory, new config, same name and version
    5ms rootCmd -> X says hello
    5ms X@1.0.0(bonjour): setup ran
    5ms X@1.0.0(hello): dispose(upgrade)
    5ms use(factory again, greeting=bonjour) -> resolved [{"name":"X","version":"1.0.0","state":"active"}]
    5ms rootCmd -> X says bonjour
    5ms X@1.0.0(hello): setup ran
    5ms X@1.0.0(bonjour): dispose(upgrade)
    5ms use(the very same object x1 again) -> resolved [{"name":"X","version":"1.0.0","state":"active"}]

--- b) one batch: a new object of running X + a brand-new plugin N
    6ms use([X(new), N]) -> rejected KernelError{code=INVALID phase=validate plugin=N ... msg="a batch upgrades running plugins or gives plugins that are not running a new object, not both: N is not running, X is; use() them separately"}
    6ms states: core-host@1.0.0:active, X@1.0.0:active | rejected: [{"name":"N","reason":"a batch upgrades running plugins ..."}]
    6ms rootCmd -> X says hello

--- c) batch of upgrades [X, Y, Z]; Y@2 setup fails
    6ms X@2.0.0(v2): setup ran
    6ms Y@2.0.0(v2): setup throws
    6ms X@2.0.0(v2): dispose(rollback)
    7ms use([X@2, Y@2, Z@2]) -> rejected KernelError{code=UPGRADE_FAILED phase=upgrade plugin=Y ... msg="upgrade of X@1.0.0→2.0.0, Y@1.0.0→2.0.0, Z@1.0.0→2.0.0 rolled back; old version(s) still active: Y failed in setup @ root: Y setup fails"}
    7ms after: core-host@1.0.0:active, X@1.0.0:active, Y@1.0.0:active, Z@1.0.0:active
    7ms rootCmd -> X says hello | onError: UPGRADE_FAILED

--- d) batch of installs [P1, P2, P3, P4], order P1 < P2 < P3 (after), P4 deps on P2 by name; P2 setup fails
    7ms P1@1.0.0(p1): setup ran
    7ms P2@1.0.0(p2): setup throws
    7ms P3@1.0.0(p3): setup ran
    7ms use([P1..P4]) -> rejected KernelError{code=ACTIVATION_FAILED phase=setup plugin=P2 ... msg="activation of P2@1.0.0 failed and was rolled back: P2 failed in setup @ root: P2 setup fails"}
    7ms states: ..., P1@1.0.0:active, P2@1.0.0:failed(activation of P2@1.0.0 failed and was rolled back: ...), P3@1.0.0:active, P4@1.0.0:inactive(plugin P2 is failed), ... | onError: ACTIVATION_FAILED
    7ms P2@1.0.0(p2): setup ran
    7ms P4@1.0.0(p4): setup ran
    7ms enable('P2') (setup now succeeds) -> resolved {"name":"P2","version":"1.0.0","state":"active"}
    7ms enable('P2') while it still fails -> rejected KernelError{code=ACTIVATION_FAILED ...}
    7ms P2@1.0.0(p2-retry): setup ran
    7ms use(P2 new object) -> resolved [{"name":"P2","version":"1.0.0","state":"active"}]
```

**读法。**
- 同一工厂、新配置、同名同版本：内核当作升级，换代执行，新 `setup()` 运行，旧片段以 `dispose(upgrade)` 处置，钩子立即换成新行为。同一个对象再 `use()` 一次也换代。宿主不需要改 `version` 或别的字段（规格 §4.1、§8.6：版本从不比较）。[已测试]
- 混合批次：`INVALID`，`phase=validate`，点名那个不在运行的成员，什么都不变，已在跑的 X 没换。[已测试]
- 一批升级中有一个失败：整批回滚，`UPGRADE_FAILED`（同时进一次 `onError`）。已经建好的 X@2 以 `rollback` 处置；排在 Y 之后的 Z@2，`setup()` 根本没运行（输出里没有 `Z@2.0.0 setup`）；全员仍是旧版，继续服务。[已测试]
- 一批新装中有一个失败：
  - 排在它之前的 P1 激活；排在它之后、只有顺序关系的 P3 也激活了；依赖它的 P4 处于 `inactive(plugin P2 is failed)`；失败的 P2 处于 `failed`。
  - `use()` 在这些都发生之后以 `ACTIVATION_FAILED` reject，只点名 P2。
  - 重试：`enable('P2')` 会再跑一次同一个对象的 `setup()`，成功后 P4 随之激活；`use(新对象)` 也能重试。仍然失败时，`enable()` 再次 reject `ACTIVATION_FAILED`。

  [已测试]

## Q6 宿主装的能力插件本身（只 P）

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q6-capability.ts`。四个使用方的声明各不相同：`C-token` 是 `deps: [token]`；`C-name` 是 `deps: ['core-host']` 加 `optional: [token]`；`C-both` 是 `deps: [token, 'core-host']`；`C-opt` 只写 `optional: [token]`。每个使用方都在根上挂 `rootCmd`，在 session 作用域处理函数里调用核心（建造时一次），并在 session 片段里挂 `event`（处理函数里再调一次）。

**关键输出**（`q6-capability.out`）：

```
--- 1) consumers installed while core-host was never installed
    3ms use(C-token: deps [token]) -> resolved [{"name":"C-token","version":"1.0.0","state":"inactive","reason":"missing provider for service host/core"}]
    3ms use(C-name: deps ['core-host'], optional [token]) -> resolved [{... "state":"inactive","reason":"missing plugin core-host"}]
    3ms use(C-both: deps [token, 'core-host']) -> resolved [{... "state":"inactive","reason":"missing provider for service host/core; missing plugin core-host"}]
    3ms use(C-opt: optional [token] only) -> resolved [{"name":"C-opt","version":"1.0.0","state":"active"}]
    4ms [never installed] explain().services: [{"token":"host/core","consumers":["C-both","C-name","C-opt","C-token"],"boundAt":[]}]
    4ms rootCmd -> resolved "C-opt: ctx.use returned undefined"

--- 2) the host installs core-host
    5ms C-both: session handler (build) @ s1: row 1
    5ms C-name: session handler (build) @ s1: row 2
    5ms C-token: session handler (build) @ s1: row 3
    5ms use(core-host) -> resolved [{"name":"core-host","version":"1.0.0","state":"active"}]
    9ms [installed] explain().services: [{"token":"host/core","provider":"core-host","providerState":"active","consumers":["C-both","C-name","C-opt","C-token"],"boundAt":["root"]}]
    9ms C-token: session tap #3 @ s2: row 15

--- 3) disable(core-host)
    9ms states: core-host@1.0.0:disabled, C-both@1.0.0:degraded(provider core-host of service host/core is disabled; plugin core-host is disabled), C-name@1.0.0:degraded(plugin core-host is disabled), C-opt@1.0.0:active, C-token@1.0.0:degraded(provider core-host of service host/core is disabled)
    9ms [disabled] explain().services: [{"token":"host/core","provider":"core-host","providerState":"disabled","consumers":[...],"boundAt":[]}]
    9ms rootCmd -> rejected KernelError{code=HANDLER phase=call plugin=C-both hook=rootCmd ...}
      <- cause KernelError{code=INACTIVE phase=service plugin=C-both hook=host/core.write scope=root msg="service host/core unavailable to C-both: provider core-host is disabled"}
    9ms C-name: session tap #4 @ s2: ctx.use -> undefined
   10ms C-token: session tap #4 threw KernelError{code=INACTIVE phase=service plugin=C-token hook=host/core.write scope=root/session:s2 ...}
   10ms C-token: session handler (build) @ s3: threw KernelError{code=INACTIVE ... scope=root/session:s3 ...}

--- 4) enable(core-host)
   10ms states: core-host@1.0.0:active, C-both@1.0.0:active, C-name@1.0.0:active, C-opt@1.0.0:active, C-token@1.0.0:active
```

**读法。**
- 能力插件从没装过时，`deps` 写服务的插件和写插件名的插件都处于 `inactive`，理由各自说明缺什么。宿主装上能力插件后，它们自动激活，已开着的 session 作用域里随即建好它们的片段。[已测试]
- 能力插件被 `disable` 后，依赖方变成 `degraded`，理由写明提供方 disabled，不拆，不重跑。
  - 写了服务的依赖方，调门面得到 `INACTIVE`（`phase=service`）；
  - 用 `optional` 拿服务的，`ctx.use` 返回 `undefined`；
  - `degraded` 的插件在新开的作用域 s3 里照样建片段，片段里调核心同样得到 `INACTIVE`。

  重新 `enable` 后全员恢复 `active`。[已测试]
- `explain().services` 的显示：从没装过时，只有 `token`、`consumers` 和空的 `boundAt`，没有 `provider` 字段；装上后显示 `provider`、`providerState:"active"`、`boundAt:["root"]`；disable 后显示 `providerState:"disabled"`、`boundAt:[]`。`inactive` 的插件也列在 `consumers` 里。`plugins[].deps` 把服务写成 `service:host/core`，把插件名原样写。[已测试]
- 服务绑在 root 上时，session 作用域处理函数建造期间和 session 片段的钩子处理函数里都能用（输出里的 `row 1` 到 `row 19` 是核心依次写入的第几行）。[已测试]

**没测的。** 用 `remove('core-host')` 代替 `disable`；一个“受限变体”替换能力插件（规格 §3.8 提到可替换）。

## Q7 作用域开关的代价和坏作用域

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q7-scopes.ts`。10 个插件 `p0` 到 `p9`，每个都有 session 处理函数：调一次核心，登记一个资源，挂一个 `event`。分别开 5 个和 50 个 session 作用域，对 `p3` 连续升级 9 次，计时 `await k.use()`（到提交为止，不含后台退役），第一次升级时打印核心收到了几次写入，以确认每个作用域都重建了片段；每次升级后先 `await k.settled()`，再计时一次 `explain()`。机器在用、进程降了优先级，所以报中位数和极值。

**关键输出**（`q7-scopes.out`）：

```
    5ms    session fragments built by that upgrade (core rows written): 5
   10ms    explain() size: 7471 bytes, taps 50
   12ms [P] 5 scopes x 10 plugins: use(upgrade p3) median 0.17ms, min 0.11, max 0.45 (n=9); explain() median 0.06ms, min 0.05, max 4.43 (n=9)
   18ms    session fragments built by that upgrade (core rows written): 50
   19ms    explain() size: 54346 bytes, taps 500
   26ms [P] 50 scopes x 10 plugins: use(upgrade p3) median 0.45ms, min 0.27, max 0.57 (n=9); explain() median 0.32ms, min 0.29, max 0.98 (n=9)
  231ms    session fragments built by that upgrade (core rows written): 5
  233ms [H] 5 scopes x 10 plugins: use(upgrade p3) median 0.11ms, min 0.10, max 0.23 (n=9); explain() median 0.08ms, min 0.08, max 0.11 (n=9)
  238ms    session fragments built by that upgrade (core rows written): 50
  249ms [H] 50 scopes x 10 plugins: use(upgrade p3) median 0.50ms, min 0.35, max 0.88 (n=9); explain() median 0.54ms, min 0.45, max 1.06 (n=9)

--- [P] a new version that fails in one session scope only
   27ms use(p0@2) -> rejected KernelError{code=UPGRADE_FAILED phase=upgrade plugin=p0 hook=undefined scope=root/session:s3 msg="upgrade of p0@1→2 rolled back; old version(s) still active: p0 failed in setup @ root/session:s3: p0@2 cannot build in s3"}
   28ms version now: 1 | onError: UPGRADE_FAILED
   28ms closed s3; use(p0@2) -> resolved [{"name":"p0","version":"2","state":"active"}]
   28ms opened s9; failed entries: [{"plugin":"p0","reason":"p0 failed in setup @ root/session:s9: p0@2 cannot build in s9"}] | onError: UPGRADE_FAILED,HANDLER
   28ms use(p0@3) -> resolved [{"name":"p0","version":"3","state":"active"}]
   28ms s9 fragments now: ["p0"]

--- [P] close() then open() with the same id
   28ms opened x: [{"fragments":["p0","slow"],"resources":["p0:state"]}]
   28ms right after await close(): reopen x -> resolved "root/session:x" [{"fragments":["p0","slow"],"resources":["p0:state"]}]
   28ms after settled(): reopen x -> resolved "root/session:x" [{"fragments":["p0","slow"],"resources":["p0:state"]}]
   50ms closed x with a call still draining; inflight: ["root/session:x"]
   50ms reopen x -> resolved "root/session:x" [{"fragments":["p0","slow"],"resources":["p0:state"]}]
   50ms event on the new x -> resolved undefined
  229ms the draining call -> resolved undefined
```

**读法。**
- 代价：5 个作用域到 50 个作用域，升级一个插件从中位 0.17ms 涨到 0.45ms（P），`explain()` 从 0.06ms 涨到 0.32ms，输出从 7KB 涨到 54KB（500 条 tap）。H 同一量级。每次升级确实在每个作用域里重建了片段：核心收到的写入数等于作用域数（5 和 50）。这里的 session 处理函数都是同步的轻操作，真实插件的处理函数要是有 I/O，升级耗时取决于最慢的那个作用域处理函数（Q4：`use()` 等新版在所有作用域建好）。[已测试]
- 坏作用域：新版只在 s3 建失败，整次升级 `UPGRADE_FAILED`，消息点名 `root/session:s3`，旧版继续服务。关掉 s3 后，同样的升级成功，与规格 §15.1 第 9 条一致。反过来，现役版本在 s9 建失败时只是隔离，记在 s9 的 `failed` 里；之后一个能在 s9 建成的新版升级成功，s9 里出现它的片段（“治愈”）。[已测试]
- `close()` 后用同一个 id 重新 `open()`：在三种时机下都可行，片段和资源都重建了；`explain()` 里同名的 session 只出现一条，旧的已经摘除。旧作用域里正在排空的调用照常完成，新作用域同时可用。[已测试]

**没测的。** 重开的作用域里资源 `open` 收到的 `previous` 是不是 `undefined`（没打印）；大于 50 个作用域；处理函数带真实 I/O 时的耗时。

## Q8 `Runtime.call` 的第一个参数

**怎么测的。** [已测试] 脚本 `/private/tmp/claude-501/s/379246573259/scratchpad/m4-proto-a/q8-call-arg.ts`。两个调用参数：一个是没有原型、`toString` 会抛错的对象；一个是 `Object.create(null)`（`String()` 抛 `TypeError`）。分别作为带键钩子 `kcmd` 和不带键钩子 `ucmd` 的第一个参数，由宿主 `k.root.call` 调用。再测插件用 `ctx.call` 调自己发布的带键钩子，用同样的键。P、H 各一遍。

**关键输出**（`q8-call-arg.out`，P；H 相同）：

```
    4ms keyed kcmd / toString throws: returned a Promise that REJECTED Error{msg="toString throws"}  instanceof KernelError=false
    8ms    inflight after: []
    9ms unkeyed ucmd / toString throws: returned a Promise that resolved "unkeyed got object"
    9ms keyed kcmd / null prototype: returned a Promise that REJECTED TypeError{msg="Cannot convert object to primitive value"}  instanceof KernelError=false
    9ms unkeyed ucmd / null prototype: returned a Promise that resolved "unkeyed got object"
   ctx.call of a keyed published hook with that key:
    9ms    ctx.call returned a Promise
    9ms    rootCmd -> ctx.call threw/rejected: Error{msg="toString throws"}
   20ms    onError: none | T errors: 0
```

**读法。**
- 带键钩子：调用不会同步抛出，而是返回一个 reject 的 Promise，reject 的值就是 `String()` 抛的原始错误，不是 `KernelError`，没有帧信息，不进 `onError`，不计入任何插件的 `errors`，`explain().inflight` 里也不留痕迹。插件经 `ctx.call` 调带键的已发布钩子，结果一样。[已测试]
- 不带键钩子不受影响：第一个参数不会被 `String()`，处理函数照常收到对象。[已测试]
- 源码里的原因 [文档]：`packages/kernel/src/runtime.ts` 的 `Runtime.call` 是 `async` 函数，`const key = h.keyed ? String(args[0]) : undefined` 在 `Runtime.begin` 之前执行，所以抛错变成 Promise 的 reject，而且没有登记调用。
- 和 `docs/plan.md` 的出入：计划里记的是“`Runtime.call` 里的 `String(args[0])` 遇到会抛的调用参数仍会同步抛给调用方”，实测是 reject，不是同步抛出。和规格 §9.1“每个错误都是 `KernelError`”不一致。

## 总的没测成的部分

- 计划要求每题在 P 和 H 下各测一遍，下面几处不对称。Q1、Q6 按题意只测了 P；Q8 与摆法无关，但仍两种都跑了，结果相同。Q5、Q7 里摆法只影响插件怎么拿到核心，两种都跑了，结果相同。
- 原型用的是内核源码（`dreamux-source` 条件对应的 `src/`），没有用构建出的 `dist/`。
- 没有跑仓库的 `npm run check`，也没有跑变异测试；原型不进仓库。
