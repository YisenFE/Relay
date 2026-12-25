# 20: 内核 ctx 分成两种类型，删激活时的“提供方缺方法”检查，带键钩子的参数转不成字符串时按内核错误拒绝

Status: resolved
Blocked by: 19

## 做成什么

U9（M3 第 9 单元：内核对外接口的收尾）剩下的两项，加 M3 合并后增量评审留下的一个毛病，做完后内核对插件的接口定形，宿主和第一个插件照它写：

1. `setup()` 拿到的 `ctx` 和钩子处理函数拿到的 `ctx` 是两种类型。把只在其中一处有意义的成员用在另一处，tsc 在编译期报错，而不是运行时才发现。
2. 激活时不再检查“服务的提供方缺了契约里的方法”。缺方法照样报 `INVALID`，只是晚到真的调用这个方法的那一刻。（2026-12-09 主会话更正：反过来，激活时的检查保留，删调用时的，见验收第 2 条和 Comments。）
3. 调一个按键分派的钩子时，第一个参数 `String()` 会抛（比如一个 `toString` 抛错的对象），调用方拿到的是 `KernelError`，进内核的 `onError`（2026-12-09 主会话更正：不进 `onError`，见验收第 3 条）；现在拿到的是一个以原始错误 reject 的 Promise，不是 `KernelError`、不进 `onError`、`explain().inflight` 里也不留痕迹（M4 原型甲实测，见下）。

内核规格同步改：对外接口的清单、`INVALID` 的说明、错误模型。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- plan M3 的 U9 一行，M3“状态（2026-12-08）”第二条和最后一段，“状态（2026-12-09）”第二条和最后一条（带键钩子毛病的实际形态），M4 第 0 条第 2 项，M4“以后再议”里内核规格 §9.1 那一条（修掉之后核对那句话）。
- 规格 §5.1“M4 开工时做”（做完把它们写回那里的清单）。
- 内核规格 §4.4（`ctx`，含“读类型错误”那张表）、§4.5（服务，表里 `INVALID`（激活时）一行）、§9.1、§9.2 的 `INVALID`、§9.3、§18.15。
- 原型甲（M4 宿主原型实测之一，规格 §3.4 起这样称呼）Q8：带键钩子第一个参数转不成字符串时的实测形态。
- 现有代码：`packages/kernel/src/runtime.ts` 的 `Runtime.call`（取键的那一步）；类型在内核的公共类型声明里，类型测试在内核的类型测试文件里（门槛的 mutator 排除了它，confirm 跑它）。
- 决策票 01。

## 在哪里测

内核自己的测试，不属于 brief 的三处接缝。

- 类型改动先加 `@ts-expect-error` 的类型测试，证明用错地方在编译期报（plan U9 一行的验证方式）。
- 删激活时检查：原来测“激活时缺方法报 `INVALID`”的测试改成“激活成功，调到缺的方法时报 `INVALID`”。
- 带键钩子：新测试构造一个 `String()` 会抛的第一个参数，断言调用方得到 `KernelError`、`onError` 收到它、调用不同步抛出也不留下挂着的 Promise。
- 本票在门槛外跑内核测试时用 `nice -n 15`、`--test-concurrency=2`。变异和变异目录的完整运行留给票 43；本票改到的被变异目录定位的原文，在同一提交里改写，`catalog-plan` 要过。

## 验收

- [x] `setup()` 的 `ctx` 和处理函数的 `ctx` 是两种类型；类型测试里各有一条 `@ts-expect-error` 证明把对方独有的成员用错地方会在编译期报错。
- [x] 一个服务绑定少了契约里的某个方法，激活时以 `INVALID` 拒绝（消息点名缺的方法，照旧）；`Runtime.invokeService` 里调用时的缺方法检查删掉，绑定后再删掉方法时调用得到 `HANDLER`，记在提供方头上（2026-12-09 主会话改写，见 Comments）。
- [x] 带键钩子的第一个参数 `String()` 会抛时，调用得到 `KernelError`（`isKernelError()` 为真，原错误在 `cause` 上），和其他调用方错误一样不进 `onError`；不带键的钩子行为不变（2026-12-09 主会话改写，见 Comments）。
- [x] 内核规格同步：§4.4、§4.5 的表、§9.1、§9.2、§9.3 按新行为改，§18 加一节记下这三项和理由；§9.1“内核抛出或归因的每个错误都是 `KernelError`”按修好后的行为核对一遍。
- [x] plan M4“以后再议”里“M4 原型发现的内核文档小问题”五条，本票动内核规格时一起改，逐条：（1）内核规格 §9.1“内核抛出或归因的每个错误都是 `KernelError`”按修好带键钩子之后的行为核对（原型甲 Q8）；（2）§3.5 补上一批新装里排在失败者之后、只有顺序关系的成员也激活（原型甲 Q5）；（3）会话作用域处理函数失败时错误消息写成 “failed in setup @ root/session:...”，读的人可能误以为根上的 `setup()` 失败：改消息或在规格里写明，选一种（原型甲 Q7）；（4）§3.2 补上把 `hook.first(...).with({ timeout })` 这样的派生句柄直接写进 `defineHost` 当成员的用法，以及 `timeout` 取 0、`Infinity` 或 2^31 时立刻超时（原型乙 R1b，原型乙是 M4 宿主原型实测的另一份）；（5）§3.5 和 §8.4 G7 的措辞覆盖 `REENTRANT` 落到宿主进程级 `uncaughtException`、`unhandledRejection` 回调上的情形（原型乙 R4）。做完从 plan“以后再议”里删掉这一条。
- [x] 规格 §5.1 的清单写上这两项已做，删掉“M4 开工时做”那一条；plan M3 状态里 U9 余项标为完成。
- [x] 内核全部测试通过；`catalog-plan` 通过。
- [x] `npm run check` 通过。

## 不在这张票里

- CRAP 降到 10 以下：票 21（`Runtime.call` 的 CRAP 在那里降，本票只修行为，不为降分拆函数）。
- 宿主的钩子调用辅助函数、第一个插件：票 25 之后各票。
- 内核包的 `exports` 改成默认指向源码：plan M4“以后再议”，不做。
- 内核规格 §8.4 的 G7、G10 两条保证（“不会自锁”和“升级期间开关的作用域”）：定了不改（plan M4 第 6 条），本票只改上面第（5）条说的 G7 措辞。

## Comments

2026-12-09，实现者（结果在内核规格 §18.17，下面是后来者要知道的事）：

- **ctx 只能单向分开。** 钩子处理函数的 `ctx` 没有自己独有的成员（§4.4 的表里只有 `resource` 两边不同），所以 `SetupCtx` 是 `Ctx` 的扩展，能传给要 `Ctx` 的地方，这是对的。验收“各有一条”按两个方向的误用落实：钩子处理函数里取 `ctx.resource`（宿主钩子键、`taps` 处理函数、`setup()` 返回的片段里的钩子键各一条），以及把钩子处理函数的 `ctx` 交给要 `SetupCtx` 的代码（一条），共 4 条，在 `test/types/t7-ctx-kinds.ts`。为了不出 lint 新发现，误用写成解构（`const { resource: _late } = ctx`）而不是调用：调用错误类型会报 `no-unsafe-call`；已实测把 `resource` 加回 `Ctx` 时这 4 条全变成“没用上的 @ts-expect-error”。
- **新增的抑制和改过的断言，逐条：** `test/types/t7-ctx-kinds.ts` 4 条 `@ts-expect-error`（就是验收要的类型测试）；`test/validation.test.ts` 的 SH-resource-open-outside-build 1 条 `@ts-expect-error`：它本来就测“纯 JavaScript 在钩子处理函数里调 `resource` 报 `INVALID`”，现在这行在类型上报错，注释写明；`src/runtime.ts` 的 `Runtime.ctx` 里原有的 `as Ctx['resource']` 改成 `as SetupCtx['resource']`（同一个转换换了类型名，不是新增）。新测试里要传“类型是 string、实际不是”的值时，没用 `as`：用只有一个签名写着 `string`、实现返回 `unknown` 的函数造（`throwing()`、`bare()` 等）。
- **与已记录的设计有出入，值得重提**：删的是哪一个“缺方法”检查。本票、决策票 01 的结论和规格 §5.1 都写“删激活时的、留调用时的”，照此做了。但决策票 01 的理由引的是 `docs/research/kernel-ub-review.md` §5.4（“绑定后又改掉实现对象时从 `INVALID` 变成 `HANDLER`”），而评审 §2.5 的原意正相反：激活时的检查留着，删调用时那个因此几乎走不到的检查。现在的做法让缺方法的提供方照常激活、晚到调用时才暴露；评审的做法在 `use()` 时就以 `INVALID` 拒绝，宿主按规格 §3.4 第 5 步把它去掉并提示。我倾向评审的做法（早暴露），但这是决策票 01 定的，留给主会话决定要不要重开；内核规格 §18.17 第 2 条和 §18.8 末条都写明了两种说法。
- **调用时的 `INVALID` 记在提供方名下。** 原来这条错误的帧是消费方（那时它几乎走不到）。现在它是缺方法的唯一出口，错的是提供方，所以帧改成提供方，`culprit` 随之；经钩子处理函数漏出去时照常被包成消费方帧的 `HANDLER`。
- **带键钩子的键：进 `onError` 这一点和 §9.3 第一行的其他拒绝（`NOT_OWNER`、`SCOPE_CLOSED` 等只拒绝调用方、不报告）不一样。** 照验收做了，理由写成“内核运行了调用方的代码（键的 `toString`）而它抛了”；不记任何插件的错误数。宿主的分发队列会自己把被拒的调用记进“最近的问题”（规格 §5.2），所以这种错会被记两次；插件经 `ctx.call` 调、处理函数没接住而钩子是 `report` 策略时，`onError` 还会再收到包在外面的 `HANDLER`（门槛外探针实测；KK2 只钉了接住的情形）。主会话觉得不合适可以改成只拒绝。已在票 30 留言。错误码选 `INVALID`：它不在故障边界跳过的五种里（规格 §5.2），插件没接住时照常计数，这是对的（是插件自己的错）。
- **§9.1 的核对**：对声明类型的参数成立。用 `toString` 会抛的值实测别的入口：`open()` 的名字、`enable`/`disable`/`remove` 的名字、`ctx.data()` 的种类都漏出原始错误，资源的键是这种值时之后每次 `explain()` 都抛。都要类型被绕过才碰得到，没修，记进内核规格 §15.1 第 19 条。
- **plan 的位置不对**：验收说五条在 plan M4“以后再议”里、做完从那里删掉；实际它们在 M4 第 0 条第 2 项，“以后再议”里只有两条无关的。所以在第 0 条第 2 项逐条标了去向，“以后再议”没删东西。
- **原型甲 Q7 选了写进规格**（§9.1），不改消息：作用域路径已经说明是哪个处理函数，消息被六个测试文件的断言钉着，`Runtime.attribute` 那行还是变异基线的条目原文。
- **基线**：窄着重写了两个，`npm run baselines -- lint` 打印 `dropped from packages/kernel/quality/lint-baseline.json: test/x-failloud-owner.test.ts typescript(no-explicit-any): 13 findings, better than its baseline 14`（删掉的旧 X13 测试带一个 `as any`）；`npm run baselines -- crapper` 打印 `dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.invokeService: CRAP 12.0, better than its baseline 12.0293`（缺方法的分支现在有测试走到）。`Runtime.call` 的 CRAP 没变（取键挪进新方法 `Runtime.keyOf`，`call` 里的三元式不变）。
- **变异基线条目原文**：本票改到的行里，没有一行是 `packages/kernel/quality/mutation-baseline.json` 的条目原文（0 条；改后逐条核对 23 条的 `line` 都还在源码里）。手写目录：`X13-binding-missing-method` 的原文随激活时检查删掉，改写成 `X13-provider-missing-method`（指向 `Runtime.invokeService` 的检查）；`C-keyed-reaches-all-keys` 的原文改写；新增 `C-key-error-raw`、`C-key-error-unreported`。这四条都在门槛外原地套上跑过一次，测试失败（被杀）。
- **没测的**：mutator 和目录的完整运行（票 43）；mutator 会在 `Runtime.keyOf` 和放开后的 `Runtime.invokeService` 上生成新的变异，结果要到票 43 才知道。
- **下游留言**：票 21（`Runtime.keyOf`、CRAP 的变化）、票 30（重复记录）、票 43（新变异）各加了一条 Comments。

2026-12-09，主会话对上面两处重提的决定（都选 (b)），实现者照改：

- **缺方法**：主会话改，理由：决策票 01 误读了评审 `docs/research/kernel-ub-review.md` §2.5，评审要删的是调用时那个只在绑定后改掉实现对象才走得到的检查。现在：`packages/kernel/src/spec.ts` 的 `bind` 恢复激活时的检查（和本票之前的代码逐字相同），`Runtime.invokeService` 里调用时的检查删掉。测试：X13 回到 `test/x-failloud-owner.test.ts`、SH-provides-shape 的非对象绑定那行回到 `test/validation.test.ts`，都改成不用 `as` 造实现（`halfKv()`、`nothing()` 两个重载函数）；新增 X13-removed-after-binding（`Reflect.deleteProperty` 删掉已绑定实现上的方法后调用：`HANDLER`、帧和 `culprit` 是提供方、`phase` 是 `service`、`cause` 是 `TypeError`、提供方错误数 1）。上面“与已记录的设计有出入”“调用时的 `INVALID` 记在提供方名下”两条因此作废。手写目录的 `X13-binding-missing-method` 照旧（原文又在了），`X13-provider-missing-method` 撤掉。
- **带键钩子的键**：主会话改，理由：和内核规格 §9.3 第一行的其他调用方错误一致，宿主的分发队列也不会记两次。`Runtime.keyOf` 只抛 `INVALID`，不再调 `onError`；KK1、KK2 断言 `onError` 什么也没收到。目录变异 `C-key-error-unreported` 换成反方向的 `C-key-error-reported`（多报一次 `onError`），`C-key-error-raw` 跟着新代码改了原文；两条加上 `X13-binding-missing-method`、`C-keyed-reaches-all-keys` 都在门槛外原地跑过，被杀。上面“带键钩子的键：进 `onError`……”那条作废。§9.1 的核对结论照旧。
- **基线**：`npm run baselines -- crapper` 打印 `dropped from packages/kernel/quality/crap-baseline.json: src/runtime.ts Runtime.invokeService: CRAP 11.0, better than its baseline 12`。lint 基线没有变化（恢复的两条测试没用 `as any`，`x-failloud-owner.test.ts` 的 no-explicit-any 仍是 13）。
- **变异基线条目原文**：这次改到的行仍然没有 `mutation-baseline.json` 的条目原文（0 条，23 条原文都还在源码里）。
- 票 01 的 Answer 加了一行更正（原文没删），`map.md` 里本票那一行、`docs/plan.md`、`docs/spec.md` §5.1、内核规格 §4.5、§9.2、§9.3、§16、§18.8、§18.17 和票 21、30、43 的留言都按新行为改了。
