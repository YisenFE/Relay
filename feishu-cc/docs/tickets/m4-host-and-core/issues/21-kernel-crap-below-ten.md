# 21: 内核剩下的函数离开 CRAP 基线

Status: resolved
Blocked by: 20

## 做成什么

内核里 CRAP（复杂度加覆盖的综合分，门槛的 `crapper` 步骤按它判，10 以上算不合格）还在 10 以上、靠基线豁免的函数，拆到 10 以下，内核的 CRAP 基线清空。这是 U7（M3 第 7 单元）里 CRAP 的那一半；tsconfig 的那一半是票 19。

写这张票时（2026-12-09）基线里有 13 个函数：`computeOrder`，以及 `Runtime` 的 `begin`、`call`、`dispatch`、`explain`、`invokeService`、`open`、`resource`、`soft`、`swap`、`tapsFor`、`use`、`validate`。以开工时内核的 CRAP 基线文件为准。

只是拆函数，内核的行为不变。按 U7 一行的验证要求，内核的 lint 基线也清空或逐条写明保留理由，从这里起内核和新代码用同一套门槛。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“What the tools must see”：有逻辑的函数是具名顶层函数或具名类的方法；“Baselines”“Moving code: a migration”：移动代码要写迁移文件，基线跟着走）。
- plan M3 的 U7 一行和它的验证列；M3“状态（2026-12-08）”里 U7 已离开基线的三个函数；M4 第 0 条第 3 项（不挡宿主，在集成分支上并行，M4 的完整检查之前做完）。
- 决策票 01。
- 现有代码：`packages/kernel/src/runtime.ts` 的 `Runtime` 各方法，`packages/kernel/src/order.ts` 的 `computeOrder`；内核 `quality/` 下的 CRAP 基线和 lint 基线。

## 在哪里测

内核自己的测试，不属于 brief 的三处接缝。

- 拆出来的函数要被现有测试调用到（覆盖步骤），不为凑分新写测试，除非拆出了没有测试走到的分支。
- 拆函数会移动内核手写变异目录定位的原文：同一个提交里改写那些条目，`catalog-plan` 要过；变异基线里的条目随函数改名的，用迁移文件搬（CONTRIBUTING“Moving code: a migration”）。
- 在门槛外跑内核测试、mutator 时用 `nice -n 15`，`--test-concurrency=2`。门槛没有只跑一个工作区的 mutator 选项（`npm run check -- mutator` 跑全部工作区，在进程预算下约一个半小时），本票不必跑；对拆动最大的几个函数，各手工打上一两条代表性的变异跑内核测试，确认仍被杀死。完整的 mutator 和变异目录留给票 43 的完整检查。

## 验收

- [x] `crapper` 复跑，内核没有 CRAP ≥ 10 的函数；内核的 CRAP 基线文件清空（或按门槛规则删掉）。
- [x] 内核的 lint 基线清空，或留下的每条在提交说明里写明保留理由（例如变异目录文件本身的发现）。
- [x] 内核全部测试通过，行为不变：没有改测试的断言，只为跟上改名的函数改过测试里引用的名字。
- [x] 变异基线随函数改名用迁移文件搬好；手写变异目录的每条定位原文仍恰好出现一次（`catalog-plan` 通过）；手工打上的代表性变异都被杀死，写进提交说明。mutator 存活数不多于开工前，由票 43 的完整检查确认。
- [x] plan M3 状态里 U7 标为完成（CRAP 和 tsconfig 两半都做完时）。
- [x] `npm run check` 通过。

## 不在这张票里

- 内核改用 `tsconfig.base.json`：票 19。
- 拆 `runtime.ts`、`explain.ts` 两个文件和统一格式（U8）：票 42。本票只拆函数，不拆文件、不跑格式化。
- 5 条只靠超时判死的目录变异、目录变异的时限：票 22。

## Comments

- 2026-12-09，票 20：`Runtime.call` 的 CRAP 没变（16）：取键挪进新方法 `Runtime.keyOf`（键 `String()` 会抛时按 `INVALID` 拒绝并进 `onError`），`call` 里的三元式原样。`Runtime.invokeService` 里调用时的缺方法检查删掉了（主会话同日更正），基线从 12.0293 收紧到 11（内核规格 §18.17）。

### 2026-12-09 实现（票 21）

**做了什么**：只拆函数，行为不变，测试一个没改。13 个函数都降到 10 以下，内核的 CRAP 基线文件由 `npm run baselines -- crapper lint` 删掉；oxlint 按自己的算法另判 `Runtime.exclusive` 为 10（默认参数也算一分），一起拆了，lint 基线去掉复杂度的 8 条。现在内核最高的是 `Runtime.open`、`Runtime.use` 的 9，其次 8。提交 5e1228c。

**怎么拆的**：只把同步的片段搬进新函数（闭包、开头的检查、过滤、catch 体），原文照搬；没有把含 `await` 的一段包进新的 async 函数，所以不多一轮微任务：`open()` 仍在同一个同步步里查到“没缺的”并转成 open，`swap()` 最后一次检查和 `commit()` 之间仍没有 await。`dispatch()` 不再是 async，直接返回该种钩子那个 async 循环函数的 promise，轮次和原来一样。新函数（都在原文件）：

- `order.ts`：`computeOrder` → `edges`、`providers`、`edge`、`sorted`、`withCycle`。
- `runtime.ts` 的 `Runtime` 方法：`refuseLifecycle`（自 `exclusive`）；`refuseOpen`、`missing`、`isolate`（自 `open`）；`resourceRefusal`、`keepResource`（自 `resource`）；`admit`、`ownerOf`（自 `call`）；`timeout`（自 `begin`）；`runTap`（自 `dispatch`）；`admitService`、`unavailable`（自 `invokeService`）；`tapProblem`（自 `soft`）；`checkStaged`（自 `swap`）；`upgradesOf`（自 `use`）；`shown`、`holdersOf`、`pluginJSON`、`servicesJSON`、`boundAt`、`scopeJSON`（自 `explain`）。
- `runtime.ts` 的顶层函数：`who`（自 `call`）、`addTaps`（自 `tapsFor`）、`refuseClashes`（自 `validate`）、`runWaterfall`、`runFirst`、`runNotify`、`runParallel`、`runCollect`（自 `dispatch`）、`hookJSON`、`keysOf`、`consumersOf`、`byHookThenOrder`、`tapJSON`（自 `explain`）。

**变异基线**：本票改到的行里没有 `packages/kernel/quality/mutation-baseline.json` 的条目原文。23 条内核条目逐条用脚本核对：原文仍恰好一行，仍在同名函数里（`Runtime.begin` 的 `{ once: true }`、`Runtime.open` 的 `name ?? ++this.seq`、`Runtime.use` 的两条都留在原函数，拆法特意绕开了它们）。本票条目数 0，票 43 不必为本票写迁移。新写的代码没有新的运算符或字面量（只有转发调用和类型），照理不添 mutator 的存活者；搬走的代码上原来没有存活者，换了函数名的变异点在票 43 的完整检查里应照样被杀死。

**手写变异目录**：16 条定位原文跟着代码改写，同一个提交（列在 5e1228c 的提交说明里）；`C-notify-concurrent`、`C-parallel-sequential` 改成两种钩子互换循环函数，和原来的变异是同一个改动。定位原文换了所在函数的其余条目，替换文本用到的名字在新函数里都还在作用域里（参数名特意沿用：`what`、`who`、`gens`、`key`、`parent`、`options`、`label`、`node`、`ctrl`、`left`、`allTaps`），逐条看过。`survivors.json` 里的六条都不在搬动的代码里。

**手工打上的代表性变异**（提交 5e1228c 之后的干净树上，按目录的写法逐条打上、跑它的命令再加 `nice -n 15`、`--test-concurrency=2`，跑完 `git checkout --` 还原，最后 `git status` 干净）：27 条全部被杀死（退出 1），每条 11 到 20 秒。改写过定位原文的 13 条：K5-open-not-isolated、X4j-reported-twice、C-notify-concurrent、C-parallel-sequential、C-report-silent、E-INACTIVE-code、G4-adopt-no-hold、G3-open-failure-ignored、X-ownerState-missing、X-plugin-inflight-zero、X-consumers-empty、O-dep-edge-reversed、O-before-ignored；原文没改、换了所在函数的 14 条：R6a-nested-call-refused、E-NOT_OWNER-any-plugin、R9-no-prospective-owner、G12-open-builds-below-failed-parent、D-call-default-timeout-short、K5-late-value-not-closed、O-cycle-names-leftover、G7-REENTRANT-off、E-STALE-service、X10d-wrong-kind-not-reported、E-CONFLICT-two-providers、C-waterfall-extra-args-dropped、X-keys-unordered、SW-commit-after-close（`spin`，只跑 `bounded.test.ts`）。没打 `LC-failed-retried`（每个测试进程吃约 4 GB）。一处值得知道：C-parallel-sequential 和 C-notify-concurrent 打上后另一个循环函数没人用了，`test/types.test.ts` 里跑的 tsc 因此报未使用的函数而失败；它们不只靠这个被杀：C-parallel-sequential 有 X9e（并行钩子的超时）失败，C-notify-concurrent 有 K7 失败。

**lint 基线留下的条目和理由**（按“文件 × 规则”，括号里是条数）：

- `mutations.mjs`（6 种规则共 33 条，`no-unsafe-*`、`restrict-template-expressions`）：目录是门槛导入的不加类型的 JS，条目是 `rt`、`spin` 这些辅助函数造的对象字面量，类型感知的规则在它上面只看得到 `any`。要清得改成 TS 或补 JSDoc，目录文件不是被度量的代码，不值。
- `test/**`（533 条）：本票的验收不许改测试（只许跟着改名）；内核测试在票 44 之前还按内核原来的编译选项检查，票 44 要重写大部分测试文件，在那里一起看更省。
- `src/api.ts`：`no-explicit-any`（17）、`no-unsafe-return`（1）是对外类型面上有意的 `any`：`Hook`、`Service`、`Binding`、`ScopeKind` 的默认类型参数和 `AnyHook`，换成 `unknown` 会让具体的钩子赋不进“任意钩子”（处理函数参数是逆变的），`Members` 的注释写明了为什么只放最窄的索引类型；`plugin: (def: any) => def` 是只给类型用的恒等函数。`no-invalid-void-type`（7）：处理函数“可以什么都不返回”就是用 `R | null | void` 写的。`consistent-indexed-object-style`（2）、`consistent-type-definitions`（1）：`Members` 和 `KeyedTaps` 的写法，改成 interface 或 `Record` 会改变可赋值性（interface 没有隐式索引签名），对外的类型由 `test/types.test.ts` 钉着，不为风格改。`no-unnecessary-type-arguments`（1）同在 `AnyHook` 那行。
- `src/order.ts`：`no-non-null-assertion`（7）：按名字取图里一定在的节点；本票规则不许加 `!`，去掉要么加运行时检查（新的变异点），要么改结构，不属于拆函数。
- `src/runtime.ts`：
  - `no-unnecessary-condition`（8）：给不按类型写的调用方留的防御性检查（`kind?.id`、`h?.keyed`、`s?.id` 等），变异基线里正是标成 `defensive` 的那几条，目录有 `M5-*`、`E-UNDECLARED` 守着；删掉就改了 JS 调用方看到的行为。
  - `no-explicit-any`（7）和随之而来的 `no-unsafe-*`（10）：`type Fn`、`isKind`、`isThenable` 的参数、处理函数未加类型的返回值 `out`、`late`；换成 `unknown` 要写收窄代码，而这些行是目录定位原文（`F-invalid-fragment-dispose-skipped`、`F-late-fragment-not-disposed` 等）。
  - `no-non-null-assertion`（7）：同 `order.ts`；`DISPOSE_LINE`、`CLOSE_LINE` 两条定位原文就含 `!`。
  - `no-confusing-void-expression`（12）、`no-meaningless-void-operator`（1）、`unbound-method`（1）：`(e) => console.error(e)`、`() => clearTimeout(t)` 一类简写；其中 `this.sink = o.onError ?? ((e) => console.error(e))` 是变异基线原文，`undo.push(() => clearTimeout(t))` 是 `G14-timeout-timer-kept` 的定位原文。
  - `restrict-template-expressions`（7）：错误消息里插 `string | undefined` 和数字；改成 `String()` 会动多条定位原文所在的行。
  - `prefer-promise-reject-errors`（2）、`use-unknown-in-catch-callback-variable`（4）：内核把插件抛出或 reject 的原值原样传下去（归因、`cause` 都靠它），这是约定，不是疏忽。`only-throw-error`（1）：`checkStaged` 的 `throw failed.failure`，`find` 的条件收窄不到属性上，值其实一定是 `KernelError`；这行是目录 `G3-open-failure-ignored` 的定位原文。
  - `require-await`（1）：`close()` 是 async 而没有 await，对外签名是 `Promise<void>`，async 让里面的任何抛出都变成 reject。`no-unnecessary-type-assertion`（1）：`createKernel` 的 `.kernel as Kernel<M>`，运行时不起作用，改它和拆函数无关。`unicorn(no-useless-spread)`（1）：`swap()` 里 `for (const node of [...this.live()])` 的展开不是多余的：循环体里有 await，展开在开始时把作用域列表定下来，去掉就成了边 await 边遍历生成器，改了行为。
  - 建议：`src/` 下这些在票 42 改写定位原文时一起看，`test/` 的在票 44 时一起看；两张票的验收没改，写进了 plan M3 2026-12-09 状态的“U7 完成”一条，主会话可以改。

**没测的、留给后面的**：mutator 和整条手写变异目录没跑（票 43）；mutator 存活数不多于开工前由票 43 确认。

**更正（2026-12-09，同日复核）**：上面“lint 基线留下的条目和理由”里有三句没实测就写成了事实，44bd6bf 的提交说明里对应的句子同样作废，以这里为准：

- `src/api.ts` 的 `any`：说“换成 `unknown` 会让具体的钩子赋不进‘任意钩子’”不对。临时把 `AnyHook` 改成 `Hook<Kind, unknown[], unknown, boolean>`，内核两套 tsc 都 0 错，`test/types.test.ts` 9 个全过（已还原）。其余 16 处 `any` 没逐个试。真实理由：只动对外类型、和拆函数无关，本票不改；是否清掉留给票 42 或之后，改之前要连桥接程序和 mod 的类型检查一起看。
- `src/api.ts` 的两条风格规则：说“改成 interface 或 `Record` 会改变可赋值性”只对一半。`Members`（type 别名加索引签名，两条发现都在它那行）改成 `Readonly<Record<...>>` 或改成 interface，两套 tsc 0 错、类型测试 9 个全过；`KeyedTaps` 本来就是 interface，被报的是索引签名，改成 `Readonly<Record<...>>` 后类型测试 1 个失败。所以 `Members` 的两条只是风格、与拆函数无关、本票不改；`KeyedTaps` 那条改写法会改变类型行为。
- `src/runtime.ts` 的 `no-unnecessary-condition` 8 条：7 条是写到的防御性 `?.`（`ctx` 的 `kind?.id` 两处、`facade` 的 `s?.id` 两处、`keys` 的 `h?.` 三处）；第 8 条在 `explain()` 的 `(Object.values(this.host.members) as AnyHook[]).filter((m) => m.type === 'hook')`：类型断言让 oxlint 以为都是钩子，其实成员里还有作用域种类，这个过滤不能省。

**列为存活的目录变异仍存活**（同样的打法，干净树 44bd6bf）：X7c-commit-no-rank、G4-previous-in-new-scope、G11-dispose-rank-order 都退出 0、0 个失败（各 12 秒）。前两条的存活理由靠时序，照样存活，和“拆法没多一轮微任务”一致。

**crapper 基线重写打印的原文**（5e1228c 的提交说明里缩写了）：

```
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/order.ts computeOrder: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.begin: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.call: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.dispatch: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.explain: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.invokeService: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.open: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.resource: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.soft: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.swap: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.tapsFor: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.use: under CRAP 10 now, drop it from the baseline
  crapper: dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.validate: under CRAP 10 now, drop it from the baseline
```
