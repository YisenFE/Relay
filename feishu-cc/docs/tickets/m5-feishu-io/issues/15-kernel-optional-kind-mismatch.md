# 15: 内核：`optional` 写了钩子时，种类不符照样报

Status: resolved
Blocked by: None

## 做成什么

插件挂了一个别的插件发布的钩子（发布的钩子，内核规格 §1 的 published hook），又在 `optional` 里写了这个钩子本身时，内核现在把三种问题都压掉：没有发布者、发布者不在、发布者发布的种类和它挂的不一样。第三种是代码写错了：挂上的处理函数永远不会被调用，插件却显示 `active`。做完之后，`optional` 只压前两种；种类不符时，挂它的插件是 `degraded`，`explain()` 里的理由写明它按什么种类挂、发布者按什么种类发布。

M5 的 `feishu` 插件要在 `optional` 里写 `power.event` 这个钩子本身，id 是 `power/event`（规格 §5.4“谁的钩子”“钩子的 id”），M10 之前没有 `power` 插件；这一改保证将来 `power` 插件发布的种类和 `feishu` 挂的不一致时看得出来，而不是静静地收不到唤醒。

同时改内核规格两处措辞：§4.2 里 `optional` 那一行和 “Taps are not requirements” 一条，写明 `optional` 写钩子本身时只让“没有发布者”“发布者不在”不算问题、写插件名时只让“发布者不在”不算问题，种类不符照样报；§4.4 补一句：`setup()` 或作用域处理函数拿到的 `ctx.signal`，在内核处理掉这个片段时于 `Runtime.release` 里同步中止，早于 `dispose()`。`feishu` 插件的 attached 栈（长连接资源里记着哪几代挂在这条连接上的栈，规格 §2）靠这个先后出栈（规格 §8.1），所以要写成内核承诺的行为，并有测试钉住。

`optional` 里写的是发布者的插件名、而不是钩子本身时，同样只压“发布者不在”，种类不符照样报；发布者没装时照旧报（挂它的插件 `degraded`），这是现在的行为，不改。规格 §5.4“谁的钩子”写明了这一条（2026-12-16 主会话定）。理由：种类不符在哪种写法下都是代码错了，压掉它没有任何好处。若实现时发现内核里有依赖旧行为的地方，停下来在票末 `## Comments` 写明，再决定。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（内核是有变异目录的工作区：“The mutation catalog”）。
- 规格 §5.4“谁的钩子”从“内核在 `optional` 写了钩子时”起的三句（M5 改成只压两种；写插件名时种类不符同样报）；§8.1“跨换代：资源和 attached 栈”（为什么依赖信号先于 `dispose()` 中止）。
- 计划 M5 第 2 条第 1 点。
- 决策票 06 第 5、6 条（原型 37 个用例的结论：只写插件名时发布者没装会让挂它的插件 `degraded`；`optional` 压掉种类不符）。
- 现有代码：`packages/kernel/src/runtime.ts` 的 `Runtime.soft`（两处 `continue` 压掉了全部三种）、`Runtime.tapProblem`（三种问题的文字）、`Runtime.release`（先 `abort` 再跑 `dispose()`）；`packages/kernel/docs/kernel-spec.md` §4.2 的 `optional` 一行和 “Taps are not requirements”、§4.4 的 `signal` 一行。
- 现有测试：`packages/kernel/test/order-and-blame.test.ts` 里 “X5-opt-optional-hook-not-silenced” 那一条（`optional` 写钩子、没有发布者时压掉理由），本票在它旁边补种类不符的情形。

## 在哪里测

brief 的第 5 处接缝：内核自己的测试，用内核测试的夹具宿主（`packages/kernel/test/fixture.ts`），测试名照内核测试的写法带规格节号。

要有的测试：

- `optional` 写钩子本身：没有发布者 → `active`、没有理由；发布者装了但不在（`failed` 或 `inactive`）→ `active`、没有理由；发布者在、种类不符（种类不同，或一个按键一个不按键）→ `degraded`，理由写明两边的种类。
- `optional` 写发布者的插件名：没有发布者 → `degraded`，理由写明没有插件发布它（现在的行为）；发布者装了但不在 → `active`、没有理由；发布者在、种类不符 → `degraded`，理由写明两边的种类。
- 没写 `optional`：三种都照旧是 `degraded`（不回退）。
- 种类相符、发布者在：挂上的处理函数被调用，`active`。
- `setup` 的信号：内核处理掉一个片段时（停用、升级被接受后旧一代、升级被拒时新建的片段），`ctx.signal` 中止的时刻早于这个片段的 `dispose()` 开始执行，同步发生在同一轮 `Runtime.release` 里。

内核的变异目录和变异基线：本票改了 `Runtime.soft`，`catalog-plan` 若报目录里某条的查找原文不再恰好出现一次，照 CONTRIBUTING“The mutation catalog”改那一条；变异基线的条目若点到改动的行，照“Baselines”处理。完整的变异运行在票 35，本票不跑。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 插件挂一个发布的钩子、`optional` 里写着这个钩子本身，而发布者按另一种种类发布时，挂它的插件是 `degraded`，理由写明“按什么种类挂、发布者按什么种类发布”；按键与不按键不一致也算种类不符。
- [x] 同样写着钩子本身，没有任何插件发布它时，挂它的插件是 `active`、没有理由；发布者装了但 `failed` 或 `inactive` 时也是 `active`、没有理由。
- [x] `optional` 里写的是发布者的插件名时：发布者装了但不在是 `active`、没有理由；种类不符是 `degraded`、理由写明两边的种类；没有任何插件发布它时照旧 `degraded`（规格 §5.4“谁的钩子”）。
- [x] 没写 `optional` 时三种情形照旧都是 `degraded`，现有内核测试不改断言就通过（改了断言的，在票末写明是哪一条、为什么）。
- [x] 内核处理掉一个片段时，`setup()` 收到的 `ctx.signal` 在这个片段的 `dispose()` 开始之前就已中止，有测试钉住。
- [x] `packages/kernel/docs/kernel-spec.md` §4.2 `optional` 一行和 “Taps are not requirements” 写明：写钩子本身只压没有发布者、发布者不在，写插件名只压发布者不在，两种写法下种类不符都照样报；§4.4 写明信号在 `Runtime.release` 里同步中止、早于 `dispose()`。
- [x] 规格 §5.4“谁的钩子”里“M5 改成只压……”和“写的是发布者的插件名时……”两句由 [设计] 改为 [已测试]，写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `src/plugins/power/contract.ts`、`feishu` 插件挂 `power.event`、名叫 `power` 的夹具插件：票 25。
- 内核“排空看不见外部回调发起的工作”不改，靠规格 §5.5 第 16 条的规矩（决策票 06 第 6 条）；它在 `feishu` 插件的票 24、30、31 里落实。
- 完整的变异运行和基线收尾：票 35。

## Comments

2026-12-16，实现（分支 `m5-t15`）。

**做了什么**：`Runtime.soft` 只在发布者不在跑（没装，或装了但 `inactive`、`failed`、`disabled`）时问 `optional` 能不能免掉，由新的顶层函数 `publisherOptional` 回答：写钩子本身免掉没装和不在跑，写插件名只免掉不在跑；发布者在跑时不问，种类不符照样进理由。内核规格 §4.1 的 `optional` 一行、§4.2 “Taps are not requirements”、§4.4（表里的 `signal` 一格加一段“When a setup signal aborts”）、§16 的测试表和测试数（384）、新的 §18.19 都改了；`docs/spec.md` §5.4“谁的钩子”两句改成 [已测试]，§8.1 attached 栈那句写上两个信号测试。

**自己定的三件事**：

1. **`optional` 按条目的种类对上**：钩子条目只对钩子 id，插件名只对发布者的名字。原来是把所有条目的 id 放进一个集合，服务的 id 和挂的钩子 id 相同时，也会压掉这条挂载的理由；在改之前的代码上跑新测试 `X5-opt-any-kind-of-entry`，确实得到 `active`。理由：票要求两种写法压的东西不同，只有按种类对上才分得开；服务写进 `optional` 本来只管 `ctx.use` 可以是 `undefined`。
2. **理由里写出“按键”**：种类不符的理由由 `kindOf` 写，按键的写成 `keyed parallel`，例如 `taps pub/event as keyed parallel, but pub publishes it as parallel`。不按键的写法没变，K8 的断言原样通过。理由：验收要求理由写明两边的种类，且按键不一致也算种类不符；原来的写法在这种情形下读作 “as parallel, but … publishes it as parallel”，看不出哪里不符。
3. **信号的“同步”怎么测**：`F-signal-aborted-after-dispose` 测三种情形（升级被接受后的旧一代、升级被拒时新建的一代、停用）下 `dispose()` 开始时信号已经中止。可是把中止推迟一个微任务，仍然早于 `dispose()`，这条测试杀不掉。所以另加了 `F-signal-abort-deferred`：照 attached 栈的写法，每一代在 `setup()` 里压栈、在信号上出栈，测试在每一轮微任务里经栈顶调一次服务，走完升级、回滚、停用，一次 `STALE` 都不能有。它的循环有上限，内核若在这条路上等定时器，测试会失败，而不是把事件循环饿死。

**依赖旧行为的地方**：没有。现有内核测试一条断言都没改，全部通过；桥接程序的测试也全部通过。桥接程序的测试夹具里，在 `optional` 里写钩子的都从发布者的模块导入同一个钩子对象，种类一致。

**票里的小出入**：票说的“§4.2 里 `optional` 那一行”实际在内核规格 §4.1 的插件对象表里。两处都改了。

**测了什么**（门槛外的都用 `nice -n 15`、`--test-concurrency=2`）：
- 新测试先在改之前的代码上跑：`X5-opt-any-kind-of-entry` 和种类不符那一条失败（得到 `active`），其余新测试通过（它们钉的是不变的行为）。
- 内核变异目录：改写了 2 条（`X5-opt-optional-hook-not-silenced`、`X5-opt-optional-publisher-not-silenced`，同一个变异落到新代码上），新增 9 条，从 320 条变成 329 条。新增的是 `X5-opt-hook-not-inactive`、`X5-opt-name-excuses-missing`、`X5-opt-any-kind-of-entry`、`X5-opt-hook-hides-wrong-kind`、`X5-opt-name-hides-wrong-kind`、`X10d-keyed-mismatch-not-reported`、`X10d-keyed-not-named`、`F-signal-aborted-after-dispose`、`F-signal-abort-deferred`。这 11 条都在门槛外手工改进代码跑过一次，相关测试文件都失败（被杀）。`F-signal-abort-deferred` 在真代码上连跑 15 次全过，在变异上 15 次全被杀。
- `npm run check`（`FEISHU_CC_GATE_PROCESSES=5`）通过；crapper 给 `Runtime.soft` 的复杂度是 8，CRAP 8.0。

**没测的，留给票 35**：完整的 mutator 和 catalog 没跑。新函数 `publisherOptional`、`kindOf` 和改过的 `Runtime.soft` 在 mutator 下有没有幸存者，要到那时才知道；按 mutator 的算子逐个推过，预计都会被新测试杀掉。

**变异基线**：本票改到的行，在三个工作区的 `quality/mutation-baseline.json` 里都不是条目原文，要列的条目是 0 条。
