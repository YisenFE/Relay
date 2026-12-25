# 01: 内核还没做完的几项，哪些必须排在 M4 的哪一部分之前

Type: grilling
Blocked by: None
Status: resolved

## Question

M3（内核重构这个里程碑）还剩几项没做，M4（宿主层与核心）要在内核上写宿主。逐项定：它必须在 M4 的哪一部分动工之前做完，还是可以和 M4 并行，或者放到 M4 之后；做完之前 M4 怎么绕开它。要排的项：

1. U7（M3 第 7 单元）的两半：把 CRAP（按复杂度和覆盖率算的风险分）降到 10 以下；内核改用仓库的 `tsconfig.base.json`。
2. U8（M3 第 8 单元，拆文件和统一格式）剩下的：拆 `runtime.ts`、`explain.ts`，内核纳入 oxfmt。
3. U9（M3 第 9 单元，内核对外接口）剩下的：setup 和钩子处理函数的 `ctx` 分成两种类型；删“提供方缺方法”检查。
4. 手写变异目录里 5 条只靠超时判死的变异，和 LC-failed-retried 的时限问题。
5. M3 合并后留下、等“下次动内核或门槛时做”的三件：`Runtime.call` 里 `String(args[0])` 遇到会抛的参数同步抛给调用方；`check:recorded` 的记录看不出 mod 的完整类型检查被跳过；改过的 `packages/mod/dev/types.ts` 没真跑过 `npm run types`。

另外定：`docs/spec.md` §5.1 现在把 U9 的两项写成“重构后的对外接口”，在做完之前这一节怎么写才如实。

## 为什么还没定

- `docs/plan.md` M3 一节的“状态（2026-12-08）”：“U9 剩下 ctx 类型分开、删‘提供方缺方法’检查”；“U8 剩下 `runtime.ts`、`explain.ts` 的拆分和统一格式”；U7 “剩下的条目以 `packages/kernel/quality/crap-baseline.json` 为准”。“合并后再议”把超时判死的 5 条和 LC-failed-retried 都写成“放在 U7 补测试时做”。M4 一节没有说这些要不要先做。
- `docs/plan.md` M2 的状态：“别的包导入内核时会用仓库更严的编译选项把内核源码一起检查（现在报 66 个错），内核要在 M3 里通过 `tsconfig.base.json`”。`CONTRIBUTING.md` “Importing another workspace”：导入内核的工作区，tsc 会用它自己的设置检查内核的 `src/`，“until M3 brings the kernel under this repository's `tsconfig.base.json`, that reports the kernel's own findings”。本图画图时（2026-12-09）在会话临时目录写了一个继承 `tsconfig.base.json`、带 `customConditions: ["dreamux-source"]`、只包含 `packages/kernel/src/**/*.ts` 的 tsconfig，用仓库里的 tsc 跑（`nice -n 15`），报 54 个错（TS4111 17 个、TS2379 10 个、TS2375 7 个等）。也就是说，`packages/bridge` 一导入内核，它的 typecheck 就过不了。
- `docs/spec.md` §5.1：“`use()` 拒绝混合批次；setup 和钩子处理函数用的 `ctx` 分成两种类型”，写在“重构后的对外接口是”下面。代码里 `packages/kernel/src/api.ts` 的 `Ctx` 仍是一个类型（`resource` 写着 “Setup and scope handlers only”），`packages/kernel/src/spec.ts` 里仍有 “binds service … without method(s)” 的检查；`packages/kernel/docs/kernel-spec.md` §4.5 也仍把“绑定缺方法”列为 `INVALID`。
- `packages/kernel/quality/crap-baseline.json` 现有 13 个函数（`computeOrder`、`Runtime.call`、`Runtime.explain`、`Runtime.open` 等）。
- ctx 分成两种类型会改插件作者写的类型：M4 要写的插件（示例插件、核心如果是插件）写在改动之前还是之后，决定了它们要不要再改一遍（`docs/research/kernel-ub-review.md` §2.7、§5.4）。

## 已知的选项

- **U7 的 tsconfig 那一半先做，其余并行或放后**：宿主代码从第一天就能导入内核并过 typecheck。代价是先动内核源码，手写变异目录的定位原文要跟着改，M4 开工前要跑一次 `check:full`（约两小时）。
- **M4 先绕开**：bridge 的 tsconfig 暂时不检查内核源码（比如对内核另立一个宽松的工程，或给 bridge 的 typecheck 记基线）。代价是门槛多一处例外，`CONTRIBUTING.md` 里“同一套编译选项”的承诺推迟兑现。
- **U9 的 ctx 分型放在宿主写插件之前**：插件只写一遍；代价是 M4 开工更晚。放在后面：M4 的插件以后要随类型改动再过一遍（只影响在钩子处理函数里误用 `ctx.resource` 的写法，`kernel-ub-review.md` §5.4 说“正确的代码不用改”）。
- **删“缺方法”检查**：照计划删（`kernel-ub-review.md` §5.4：只改错误码，绑定后又改掉实现对象时从 `INVALID` 变成 `HANDLER`）；或重新评估要不要删（它在 kernel-spec §4.5 里是有文档的行为）。它改的是内核对绑定的校验，宿主代码不直接依赖它。
- **U8 的格式化和拆文件**：事实是它会让手写变异目录的定位原文大面积失配、要随之改写；它只动 `packages/kernel/`。排法：和 M4 并行（两条分支同时动 `packages/` 下的不同目录，各自跑门槛），或放到 M4 合并之后，或放在 M4 之前（M4 开工更晚）。
- **5 条超时判死的变异和 LC-failed-retried**：事实是它们影响的是 `check:full` 的证据强弱和时长（LC-failed-retried 在门槛的进程预算下超时）。排法：随 U7 一起做，或单独一张实现票，排在 M4 的完整检查之前或之后。
- **留下的三件**：`Runtime.call` 那一处只在调用方把会抛的值作为第一个参数传给 `call` 时出现（宿主若把外来参数直接传给钩子调用就可能碰到），可以排在宿主的钩子调用约定之前或之后；`check:recorded` 的记录和 `npm run types` 两件只涉及 mod 和门槛。

## Answer

定（2026-12-09，主会话）。去处：`docs/plan.md` 的 M3 状态（2026-12-09）、M4 第 0 条和第 3 节第 11 项；`docs/spec.md` §5.1。

1. **U7 的 tsconfig 那一半最先做**，是 M4 的第一张实现票：内核源码通过仓库的 `tsconfig.base.json`。理由：桥接程序一导入内核，tsc 就用桥接程序的设置检查内核源码，画图时实测报 54 个错；绕开（给桥接程序另立宽松工程或记基线）是在门槛上开例外，而这件事本来就欠着。
2. **U9 剩下的两项紧跟其后**，排在第一个插件和宿主的钩子调用辅助函数之前：setup 和钩子处理函数的 `ctx` 分成两种类型；删激活时的“提供方缺方法”检查（调用时的检查 `Runtime.invokeService` 里还在，缺方法照样报 `INVALID`，只是晚到调用那一刻）。带键钩子的第一个参数转不成字符串时的毛病并进这张票：实测调用以原始的错误 reject，不是 `KernelError`，也不进 `onError`（`docs/research/host-prototype-services-events.md` Q8；计划里记的“同步抛出”不准），而宿主马上要把外来参数传给钩子调用。理由：插件只按最终的类型写一遍。
   - **更正**（2026-12-09，主会话，票 20 实现时发现）：上面“删激活时的‘提供方缺方法’检查（调用时的检查还在……）”读反了 `docs/research/kernel-ub-review.md` §2.5：评审要删的是 `Runtime.invokeService` 里调用时那个只在绑定后改掉实现对象才走得到的检查，激活时的检查保留（那时调用抛 `TypeError`，按 `HANDLER` 记在提供方头上，评审 §5.4）。票 20 按更正后的做。
3. **不挡宿主、在同一条集成分支上并行做**：U7 的 CRAP 那一半；5 条只靠超时判死的目录变异各补一个“有界等待加断言”的测试；目录变异的时限改成按未变异运行时长的倍数算（LC-failed-retried）。它们只动 `packages/kernel/`，放在 M4 的完整检查之前做完，一次完整检查同时覆盖两边。
4. **U8（拆 `runtime.ts`、`explain.ts`，内核纳入统一格式）排在本事项所有动内核的票之后**：格式化会让手写变异目录的定位原文大面积改写，放最后只改一次。
5. **门槛的两件小事单独一张票**，随时可做：`check:recorded` 的记录写下被跳过的类型检查工程。`npm run types` 真跑一次要启动后台会话，是用户在本机做的事，单独一张 `ready-for-human` 的票。
6. **§5.1 的写法**：U9 两项从“重构后的对外接口”里拿出来，写成“M4 开工时做”，并指向实现票；做完再改回。
