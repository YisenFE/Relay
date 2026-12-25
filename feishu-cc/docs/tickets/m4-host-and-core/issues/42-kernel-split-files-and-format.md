# 42: 拆 `runtime.ts`、`explain.ts`，内核纳入统一格式

Status: resolved
Blocked by: 20, 21, 22

## 做成什么

U8（M3 第 8 单元：内核拆文件、统一格式）剩下的部分，排在 M4 所有动内核的票之后：格式化会让手写变异目录的定位原文大面积改写，放最后只改一次。做完之后：

- 内核的 `runtime.ts` 按职责拆成几个文件，`explain()` 的实现拆到它自己的 `explain.ts`（`spec.ts`、`order.ts`、`state.ts` 已经在 M3 建好）。拆文件只移动代码，行为不变。
- 内核纳入仓库的统一格式（oxfmt，行宽 120、单引号、不加分号），门槛的 `format` 步骤对内核也生效。
- 格式化那个提交证明只动了格式：TypeScript 7 的 JS 接口没有打印器，原定的打印器比对做不了；开工时在两种做法里选一种——比较格式化前后去掉位置信息的语法树，或比较编译产物——并先用一个故意改了语义的例子验证它能发现差异，然后用它证明格式化提交没有改语义。
- 拆文件和格式化动到的手写变异目录定位原文、变异基线条目，在同一个提交里改写或用迁移文件搬（CONTRIBUTING“Moving code: a migration”）。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“Moving code: a migration”“The mutation catalog”：移动定位原文的人在同一个提交里改写那条变异）。
- plan M3 的 U8 一行和它的验证列（“格式化提交要证明只动了格式……开工时选一种并先用一个故意改了语义的例子验证它能发现差异；拆文件的提交过门槛”），M3“状态（2026-12-08）”的 U8 一条，“状态（2026-12-09）”第四条，M4 第 0 条第 4 项。
- 决策票 01（U8 排最后的理由）。
- 规格 §3.2（格式化工具和格式）。
- 现有代码：`packages/kernel/src/runtime.ts`（`Runtime` 类和 `Runtime.explain`）；内核的手写变异目录；内核的 `quality/` 下各基线。

## 在哪里测

内核自己的测试和门槛，不属于 brief 的三处接缝。

- 拆文件的提交和格式化的提交分开，各自过 `npm run check`。
- 语义比对的工具：先在一个故意改了语义的例子上证明它报差异，再用在格式化提交上，结果写进提交说明。
- 门槛外跑内核测试、mutator 用 `nice -n 15`，`--test-concurrency=2`。门槛没有只跑一个工作区的 mutator 或目录的选项，本票不跑完整的变异；`catalog-plan` 证明定位原文都找得到，语义比对证明格式化没改语义，拆文件只移动代码。mutator 和目录的结论由票 43 的完整检查确认。

## 验收

- [x] `runtime.ts` 拆成按职责分开的几个文件，`explain()` 的实现在 `explain.ts`；内核全部测试通过，测试断言没有改。
- [x] 内核纳入 oxfmt，`format` 步骤对内核生效且通过。
- [x] 选定的“只动了格式”的证明方法在一个故意改了语义的例子上报出差异；用它比较格式化前后，报告没有语义差异；两者的命令和结果写在格式化提交的说明里。
- [x] 手写变异目录的每条定位原文仍恰好出现一次（`catalog-plan` 通过）；变异基线随代码搬动用迁移文件处理。
- [x] 内核的 CRAP、lint 基线没有因拆文件变松。
- [x] plan M3 的 U8 标为完成。
- [x] 内核 `src/` 下留着的 lint 基线条目（票 21 的 Comments 逐类列了）逐条看：能改的在本票改掉（改到定位原文的同一提交改写目录），留下的按文件和规则写明理由。
- [x] `npm run check` 通过。

## 不在这张票里

- 拆函数降 CRAP：票 21（本票只拆文件）。
- 内核包的 `exports` 改成默认指向源码：plan M4“以后再议”，不做。

## Comments

- 2026-12-09，票 19：内核测试的类型检查还留在内核原来的选项上（`packages/kernel/test/tsconfig.json`），在 `tsconfig.base.json` 下测试文件报 110 个错。`docs/plan.md` M4 第 0 条第 1 项把换过去排在本票之后（单独一张票，或并进本票的格式化），本票的验收没有因此改。
- 2026-12-09，主会话：上一条说的换选项开成票 44，排在本票之后、票 43 之前。
- 2026-12-09，主会话：票 21 建议把内核留着的 lint 条目分给票 42（`src/`）和票 44（`test/`），照此加进验收。

### 2026-12-09 拆文件（票 42，第一个提交）

**怎么拆的**：`runtime.ts` 按职责分成四个文件，再加 `state.ts` 收一个函数；代码原样搬，只有 `explain()` 一处不是纯文本搬动：

- `explain.ts`（自省，内核规格 §10）：`Explain`、`ScopeJSON` 两个对外类型，`ORDER`，原来的 `Runtime.explain` 和它的六个辅助方法改成顶层函数 `explain(rt)`、`shown(rt, n)`、`holdersOf(rt, name)`、`pluginJSON(rt, r, status)`、`servicesJSON(rt, recs, statuses)`、`boundAt(rt, r, id)`、`scopeJSON(rt, n)`，函数体里 `this.` 换成 `rt.`、`this.shown(` 换成 `shown(rt, ` 之类，别的字不动；`hookJSON`、`keysOf`、`consumersOf`、`byHookThenOrder`、`tapJSON` 原样搬。`explain()` 读运行时用的是这里声明的接口 `Books`（`host`、`plugins`、`calls`、`retirements`、`rejected`、`root` 和 `ranked()`、`status()`、`live()`、`visible()` 四个查询），所以 `Runtime` 的这四个方法去掉了 `private`（类不导出，对外没有变化）。`explain.ts` 不导入 `runtime.ts`，没有环。
- `records.ts`：运行时的记录类型 `Rec`、`Gen`、`Frag`、`Cell`、`Res`、`TapRec`、`Node`、`Retirement`、`Call`（只加 `export`）和常量 `HOST`。`runtime.ts`、`explain.ts` 都读它们。
- `kinds.ts`：五种钩子各自的循环 `runWaterfall`、`runFirst`、`runNotify`、`runParallel`、`runCollect` 和类型 `Run`（只加 `export`）。
- `state.ts`：`outward`（状态对外的样子），`runtime.ts` 的 `statuses` 和 `explain.ts` 的 `pluginJSON` 都用。
- `index.ts`：`Explain`、`ScopeJSON` 改从 `explain.ts` 导出，对外的名字不变。

没再往下拆 `Runtime` 类：剩下的作用域、片段、调用、服务、生命周期都读写同一套记录和同一个类的私有状态，拆成几个类或几组函数要改每个方法的写法，那不是“只移动代码”。现在 `runtime.ts` 1031 行（拆前 1215）。

**变异基线**：`packages/kernel/quality/mutation-baseline.json` 的 23 条里，`runtime.ts` 的 18 条都在留下的函数里（`Runtime.attribute`、`begin`、`constructor`、`ctx`、`facade`、`keys`、`node`、`open`、`publisherOf`、`race`、`statuses`、`use` 和 `deepestFirst`），文件、函数名和原文都没变；`explain()` 和五个循环上原来没有条目。拆文件搬动的变异基线条目数为 0。给票 43 的迁移文件（只是把整文件的去向写全，不配对任何变异条目；lint 已经用它重写）：

```json
{
  "moves": [
    {
      "from": "packages/kernel/src/runtime.ts",
      "to": ["packages/kernel/src/explain.ts", "packages/kernel/src/kinds.ts", "packages/kernel/src/records.ts", "packages/kernel/src/state.ts"]
    }
  ],
  "adopt": []
}
```

**lint 基线**：`npm run baselines -- lint --migrate=<上面的文件>` 打印 `src/runtime.ts -> src/explain.ts typescript(no-non-null-assertion): 1 finding`、`src/runtime.ts -> src/explain.ts typescript(no-unnecessary-condition): 1 finding`，每条规则的总数没变。CRAP 基线文件不存在（票 21 删了），crapper 照样通过。

**手写变异目录**：21 条随代码搬了文件，同一提交改写：五个循环上的 `C-waterfall-null-replaces`、`C-waterfall-extra-args-dropped`、`C-first-stops-on-null`、`C-collect-keeps-undefined`、`C-collect-drops-null` 改用 `kd`（`src/kinds.ts`），定位原文没变；`explain()` 上的 16 条（`M6-*`、`X-*`）改用 `ex`（`src/explain.ts`），其中 `M6-unresolved-inverted`、`X-empty-fragments-shown`、`X-retiring-empty` 的定位和替换原文里 `this.` 换成 `rt.`，`X-plugin-inflight-zero` 的 `this.holdersOf(r.name)` 换成 `holdersOf(rt, r.name)`，变异本身不变。

**测试**：门槛外照内核规格 §16 跑一遍全部（含打包测试，`nice -n 15`、`--test-concurrency=2`）：369 个，368 过、1 个 `todo`（`known-by-design`）。打包测试建的 `dist/` 跑完手动删了。

### 2026-12-09 `src/` 的 lint 条目（票 42，第二个提交）

在格式化之前改，这样目录定位原文和变异基线原文的大改写只在格式化提交里发生一次。全部只改写法、不改行为（下面那处例外单列）：

- `restrict-template-expressions`（7）：错误消息里的数字和 `string | undefined` 用 `String()` 包起来。和模板字面量只在值是 Symbol 时不同；这几个值类型上都是数，其中只有 `setupTimeoutMs` 的消息在计时器之前造：宿主若给它传 Symbol，以前 `run()` 一开头抛 TypeError、片段停在 `building`，现在在 `setTimeout` 处失败、按 setup 失败回滚。只有乱传参数才走到，记在这里。
- `no-confusing-void-expression`（12）、`no-meaningless-void-operator`（1）：`(e) => console.error(e)`、`() => clearTimeout(t)` 一类改成花括号体，`return void ctrl.abort(...)` 改成先调再 `return`；返回值本来就是 `undefined`。
- `use-unknown-in-catch-callback-variable`（4）：回调参数标 `unknown`。
- `no-explicit-any`（7）和随之的 `no-unsafe-*`（10）：`type Fn` 换成 `spec.ts` 的 `Callable`；`isKind`、`isThenable` 的参数改成 `unknown`，读属性处断言成 `{ type?: unknown }`、`{ then?: unknown }`；`receive` 的 `out`、`settleLate` 的 `late` 改成 `unknown`，读 `dispose` 前断言成 `{ dispose?: unknown } | null | undefined`，读的次数和顺序都没变（`isFn` 判一次、赋值或调用再读一次，调用时的 `this` 仍是插件返回的对象）；`signal.reason` 标 `unknown`；作用域句柄 `call` 的 `as Promise<any>` 改成 `as Promise<CallResult<typeof h>>`。
- `only-throw-error`（1）：`checkStaged` 先取 `?.failure` 再抛。`no-unnecessary-type-assertion`（1）：`createKernel` 去掉 `as Kernel<M>`。`unicorn(no-useless-spread)`（1）：`swap()` 的 `[...this.live()]` 换成 `Array.from(this.live())` 并注明是快照（循环里有 await，不能边遍历生成器边改树）。
- `explain.ts` 的 `no-unnecessary-condition`（1）：`(... as AnyHook[]).filter((m) => m.type === 'hook')` 去掉断言、改成类型谓词过滤，过滤本身留着（成员里还有作用域种类）。
- `api.ts`：`Members` 改成 `Readonly<Record<...>>`（`consistent-indexed-object-style` 1 条、`consistent-type-definitions` 1 条；类型完全相同，票 21 更正里已实测两套 tsc 和类型测试都过）；`AnyHook` 写成 `Hook`（每个类型参数都取默认值，和原来的 `Hook<Kind, any[], any, boolean>` 是同一个类型），`no-unnecessary-type-arguments` 1 条和 `no-explicit-any` 2 条随之没了。

`npm run baselines -- lint` 打印（两次，第二次是 `AnyHook`）：

```
lint: dropped from packages/kernel/quality/lint-baseline.json: src/api.ts typescript(consistent-indexed-object-style): 1 finding, better than its baseline 2
lint: dropped from packages/kernel/quality/lint-baseline.json: src/api.ts typescript(consistent-type-definitions): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/explain.ts typescript(no-unnecessary-condition): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-explicit-any): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-meaningless-void-operator): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-unnecessary-type-assertion): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-unsafe-assignment): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-unsafe-call): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-unsafe-member-access): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(no-unsafe-return): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(only-throw-error): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(restrict-template-expressions): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts typescript(use-unknown-in-catch-callback-variable): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/runtime.ts unicorn(no-useless-spread): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: src/api.ts typescript(no-explicit-any): 15 findings, better than its baseline 17
lint: dropped from packages/kernel/quality/lint-baseline.json: src/api.ts typescript(no-unnecessary-type-arguments): none now, drop it from the baseline
```

`src/` 从 99 条降到 49 条（提交 ec823b4 的说明写成“dropped 52 findings, src/ 99 -> 47”，算错了，以这里为准：去掉 50 条）。

**变异基线原文**（本提交改到的两条，票 43 用；格式化提交还会再改，最终的新原文见格式化那一节）：

- `src/runtime.ts`，`Runtime.constructor`（`??` → `||`）：`this.sink = o.onError ?? ((e) => console.error(e))` → `this.sink = o.onError ?? ((e) => { console.error(e) })`
- `src/runtime.ts`，`Runtime.open`（`??` → `||`）：``const node = this.node(kind, parent, `${kind.id}:${name ?? ++this.seq}`, data)`` → ``const node = this.node(kind, parent, `${kind.id}:${name ?? String(++this.seq)}`, data)``

**手写变异目录**：13 条定位原文跟着改写，变异本身不变：`D-call-default-timeout-short`、`D-call-default-timeout-long`（常量 `CALL_TIMEOUT` 和 `withDefaultCallTimeout`）、`D-onError-default-silent`、`S-default-name-repeats`、`G9-setup-unbounded`、`F-late-fragment-not-disposed`（`late` → `l`）、`F-invalid-fragment-dispose-skipped`（`out` → `o`）、`V2-already-aborted-signal-ignored`（去掉 `ctrl.abort(...)` 那句，照样直接返回）、`G14-timeout-timer-kept`、`G14-listener-leak`、`X9d-sync-service-error-unattributed`（`Fn` → `Callable`）、`X9d-service-error-blames-consumer`、`G3-open-failure-ignored`（`if (failure && !failure) throw failure`：和原来的 `&& !failed.rec` 一样永远不抛）。

### 2026-12-09 `unbound-method` 是个真缺陷（票 42，第三个提交）

`KernelOptions` 把 `onError` 声明成方法，TypeScript 因此把它里面的 `this` 定成选项对象；内核却把它存成运行时对象的属性 `this.sink` 再 `this.sink(e)`，宿主若把 `onError` 写成用 `this` 的方法，看到的是内核的 `Runtime`（实测：`this` 的键是 `host,sink,setupMs,drainMs,disposeMs…`）。改成 `o.onError?.bind(o)`，先写了失败的测试 OE1（`test/on-error-this.test.ts`，新文件，没改已有断言），加了目录变异 `D-onError-unbound`（去掉 `?.bind(o)`），手工打上跑 OE1 和 `defaults.test.ts`：1 个失败，被杀死。桥接程序传的是箭头函数（`packages/bridge/src/host/bridge.ts` 的 `createBridge` 里），看不出差别。内核规格 §3.4 和新的 §18.18 第 3 条写了。这是本票唯一改行为的地方，单独一个提交。

- 变异基线原文：`src/runtime.ts`，`Runtime.constructor`（`??` → `||`）：上一节的 `this.sink = o.onError ?? ((e) => { console.error(e) })` → `this.sink = o.onError?.bind(o) ?? ((e) => { console.error(e) })`。`??` 两边的值不变（绑定后的函数和原函数一样永远是真值），这条照旧是等价存活者。新的变异点 `?.` → `.` 在没给 `onError` 时于构造处抛 TypeError，`defaults.test.ts` 的 D-onError-default-silent 等不传 `onError` 的测试会杀死它（没跑 mutator，票 43 确认）。
- 目录：`D-onError-default-silent` 的定位原文同一提交改写。
- lint：`npm run baselines -- lint` 打印 `src/runtime.ts typescript(unbound-method): none now, drop it from the baseline`。

### 2026-12-09 格式化（票 42，第四个提交）

**范围**：`.oxfmtrc.json` 去掉内核的 `src/**`、`test/**`、`mutations.mjs`、`package.json`、`survivors.json` 五条忽略，`packages/kernel/docs/**` 留着（和仓库的 `docs/**` 一样，文档不归格式化管）。oxfmt 改了 69 个文件：`src/` 9 个、`test/` 58 个、`mutations.mjs`、`package.json`（oxfmt 给 `package.json` 的顶层键排了序，`exports` 没动）；`survivors.json` 本来就合格式。

**“只动了格式”的证明方法**：选“比较去掉位置信息的语法树”，不比编译产物。工具 `docs/research/kernel-format-proof/ast-equal.mjs`：用仓库自己的 TypeScript 7（`typescript/unstable/sync` 的 JS 接口能取到语法树，`getSourceFile` 加 `forEachChild`）解析新旧两版，按先序比较每个节点的种类和它不是子节点的内容（标识符名、字面量的值、一元和类型运算符、`extends`/`implements`、`import type`、`let`/`const`/`using`、`?.`）。归一掉的是不改程序的写法：括号（树的形状已经说明谁和谁结合）、字面量的写法（引号、转义、数字分隔符，比的是值）、属性名写成标识符、字符串还是数字、语句列表里的空语句。注释另比：按出现顺序比每条注释的文字（空白折叠）。JSON 比解析后的值，`package.json` 的顶层键允许换序、`exports` 的顺序必须一样。

**先在故意改了语义的例子上验证**（都报出差异，退出 1）：

- 合成的例子（`node docs/research/kernel-format-proof/ast-equal.mjs <old> <new> ...`）：一个只改格式的版本（引号、转义、`10_000` 写成 `10000`、属性名去引号、箭头参数括号、多余括号、分号、尾逗号、多余的 `;`、换行）报 `same tree (71 nodes), same comments (1)`；十个改语义的各报一处：`(x + 1) * 2` → `x + 1 * 2`、`return (a * b) + 1` → `return a * (b + 1)`（重新结合）、字符串 `"it's"` → `"its"`、`10_000` → `1_000`、`??` → `||`、`let` → `var`、`++n` → `--n`、`import type` → `import`、`p?.q` → `p.q`、改一条注释的字。JSON：换行重排报 same，换键序、改值各报 DIFFERENT；`package.json` 顶层换序报 same、`exports` 里条件换序报 DIFFERENT。
- 真代码上：格式化后的 `src/runtime.ts` 分别改 `o.setupTimeoutMs ?? 10_000` 的 `??` 为 `||`、`deepestFirst` 里加一对改变结合的括号、`5000` 改 `5_00`、一条错误消息的字，和格式化前的 `runtime.ts` 比，四次都在对应的节点报 DIFFERENT（如 `old line 113 "7 QuestionQuestionToken", new line 186 "7 BarBarToken"`）。

**用在格式化上**：旧版是 `git archive 611f182 packages/kernel` 解出的副本，`... ast-equal.mjs <副本>/packages/kernel packages/kernel <69 个文件里除 mutations.mjs 外的 68 个>`：67 个 `same tree … same comments`，`package.json` `same value (keys sorted), same exports in the same order`；`src/api.ts` 树相同、注释多了下面说的四行，把这四行删掉再比就是 `same tree (2467 nodes), same comments (63)`。`mutations.mjs` 在改写定位原文之前单独格式化过一次，那时同样比过：树和注释都相同。

**格式化后手工改的四处**（`docs/research/kernel-format-proof/after-format.json` 逐条写了原文和理由，下面的目录核对把它们算进去）：

- `src/api.ts` 的 `NotInPublishes`、`NotInDeps`：两个属性键保持原来的单引号加转义（`// oxfmt-ignore`，上方两行注释说明）。tsc 报错时按键的原样打印，oxfmt 把 `'…plugin\'s publishes'` 改成 `"…plugin's publishes"` 后，作者看到的类型错误文字变了，T5（`test/types.test.ts`）的正则对不上而失败。语法树比对看不到这种差别（它把属性名的引号归一掉了），是测试抓到的。去掉转义、让消息更干净，得同时改 T5 的正则，本票不改测试断言，留给票 44（它要重写测试）。
- 三条 `@ts-expect-error`（`test/types.test.ts` 两条、`test/bundler.test.ts` 一条）挪到 tsc 现在报错的那一行上面：调用被拆成多行后，错误报在后面的行上，指令只管下一行，于是“未用的指令”加上真错误。注释的文字和先后次序没变。

语法树比对看不到注释的位置，`@ts-expect-error` 和 `oxlint-disable` 这类靠位置起作用的注释由类型检查（门槛的 `typecheck` 和 `types.test.ts`）、lint 步骤把关，上面就是它们抓到的。

**手写变异目录**：`docs/research/kernel-format-proof/catalog-rewrite.mjs` 对旧目录的每一条：把它打到旧文件上、格式化（再加上面的手工改动），和格式化后的文件比出差别，就是格式化后代码上的同一个变异；旧的定位和替换原文仍能得出完全一样的结果就不动，否则按差别逐行导出新原文（前后加行直到只出现一次，相隔三行以内的合成一处）。320 条里 193 条原样，127 条改写：123 条由脚本写回，4 条手工改（`D-call-default-timeout-short`、`-long` 用的常量 `CALL_TIMEOUT` 和 `withDefaultCallTimeout`，`G4-dispose-after-resources` 用的 `CLOSE_LINE`，`G15-no-waits` 的第一对）。核对（不带 `--write` 再跑一遍）：`320 of 320 mutants: applied to the formatted files, each gives exactly the formatted old mutant`，即每条打到新文件上得到的文本，逐字等于旧变异打到旧文件上再格式化的结果，编号、说明、命令也都没变。`catalog-plan`：`320 mutants, each find text found once`。

**变异基线原文**（23 条，给票 43 写迁移；“旧”是 `mutation-baseline.json` 现在写的原文，含本票前面两个提交改过的两条）。新原文是这样得出的：把这条变异打到格式化前的那一行上、格式化，和格式化后的文件比，变了的那一行就是新原文；每条都核对过在文件里只出现一次。13 条变了，10 条没变：

- `src/api.ts`，`makeHook`，`??` → `||`：原文不变 `` const base = { type: 'hook' as const, id, kind, keyed: o.keyed === true, errors: o.errors ?? defaultPolicy(kind) } ``
- `src/api.ts`，`makeHook`，`||` → `&&`：原文不变 `` if (typeof id !== 'string' || id === '') throw new TypeError(`a ${kind} hook needs a non-empty string id`) ``
- `src/api.ts`，`service`，`||` → `&&`：原文不变 `` if (typeof id !== 'string' || id === '') throw new TypeError('a service needs a non-empty string id') ``
- `src/order.ts`，`orderTaps`，`&&` → `||`：原文不变 `` if (!sorted.some((a) => sorted.some((b) => mustPrecede(b, a) && byKey(b, a) > 0))) return sorted ``
- `src/order.ts`，`orderTaps`，`>` → `>=`：原文不变 `` if (!sorted.some((a) => sorted.some((b) => mustPrecede(b, a) && byKey(b, a) > 0))) return sorted ``
- `src/runtime.ts`，`Runtime.attribute`，`??` → `||`：`` return this.error('HANDLER', `${plugin} failed in ${hook ?? phase} @ ${node.info.path}: ${message(e)}`, { plugin, hook, scope: node.info.path, phase }, e) `` → `` `${plugin} failed in ${hook ?? phase} @ ${node.info.path}: ${message(e)}`, ``
- `src/runtime.ts`，`Runtime.begin`，`true` → `false`：原文不变 `` s.addEventListener('abort', on, { once: true }) ``
- `src/runtime.ts`，`Runtime.constructor`，`??` → `||`：`` this.sink = o.onError ?? ((e) => console.error(e)) `` → `` o.onError?.bind(o) ?? ``
- `src/runtime.ts`，`Runtime.ctx`，`?.` → `.`：`` if (!isKind(this.host.members[kind?.id], 'scope')) throw this.error('INVALID', `${name}: ctx.data() of '${kind?.id}', which is not a scope kind of this host`, { plugin: name, scope: node.info.path, phase: 'call' }) `` → `` if (!isKind(this.host.members[kind?.id], 'scope')) ``
- `src/runtime.ts`，`Runtime.ctx`，`?.` → `.`：`` if (!isKind(this.host.members[kind?.id], 'scope')) throw this.error('INVALID', `${name}: ctx.data() of '${kind?.id}', which is not a scope kind of this host`, { plugin: name, scope: node.info.path, phase: 'call' }) ``（nth 2） → `` throw this.error('INVALID', `${name}: ctx.data() of '${kind?.id}', which is not a scope kind of this host`, { ``
- `src/runtime.ts`，`Runtime.facade`，`?.` → `.`：原文不变 `` const has = (refs: PluginSpec['optional']) => refs.some((d) => d.kind === 'service' && d.id === s?.id) ``
- `src/runtime.ts`，`Runtime.facade`，`?.` → `.`：`` if (!has(frag.gen.spec.deps) && !optional) throw this.error('UNDECLARED', `${name} uses service ${s?.id} without declaring it in deps or optional`, { plugin: name, scope: node.info.path, phase: 'call' }) `` → `` throw this.error('UNDECLARED', `${name} uses service ${s?.id} without declaring it in deps or optional`, { ``
- `src/runtime.ts`，`Runtime.keys`，`?.` → `.`：`` if (!h?.keyed) throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, { hook: h?.id, scope: node.info.path, phase: 'call' }) `` → `` if (!h?.keyed) ``
- `src/runtime.ts`，`Runtime.keys`，`?.` → `.`：`` if (!h?.keyed) throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, { hook: h?.id, scope: node.info.path, phase: 'call' }) ``（nth 2） → `` throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, { ``
- `src/runtime.ts`，`Runtime.keys`，`?.` → `.`：`` if (!h?.keyed) throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, { hook: h?.id, scope: node.info.path, phase: 'call' }) ``（nth 3） → `` hook: h?.id, ``
- `src/runtime.ts`，`Runtime.node`，`0` → `1`：`` kind, info: { kind: kind.id, name, path }, depth: parent ? parent.depth + 1 : 0, data, parent, children: new Set(), `` → `` depth: parent ? parent.depth + 1 : 0, ``
- `src/runtime.ts`，`Runtime.open`，`??` → `||`：`` const node = this.node(kind, parent, `${kind.id}:${name ?? ++this.seq}`, data) `` → `` const node = this.node(kind, parent, `${kind.id}:${name ?? String(++this.seq)}`, data) ``
- `src/runtime.ts`，`Runtime.publisherOf`，`??` → `||`：`` const hook = (prospective ? rec.staging?.spec ?? rec.spec : rec.spec).publishes.find((h) => h.id === id) `` → `` const hook = (prospective ? (rec.staging?.spec ?? rec.spec) : rec.spec).publishes.find((h) => h.id === id) ``
- `src/runtime.ts`，`Runtime.race`，`true` → `false`：原文不变 `` signal.addEventListener('abort', onAbort, { once: true }) ``
- `src/runtime.ts`，`Runtime.statuses`，`??` → `||`：`` if (failed) throw this.error('ACTIVATION_FAILED', failed.reason ?? 'activation failed', { plugin: failed.name, phase: 'setup' }) `` → `` throw this.error('ACTIVATION_FAILED', failed.reason ?? 'activation failed', { ``
- `src/runtime.ts`，`Runtime.use`，`0` → `1`：原文不变 `` if (!rec) this.plugins.set(spec.name, { name: spec.name, spec, enabled: true, rank: 0, errors: 0 }) ``
- `src/runtime.ts`，`Runtime.use`，`??` → `||`：`` const err = this.error('UPGRADE_FAILED', `upgrade of ${versions} rolled back; old version(s) still active: ${message(e)}`, { plugin: (e as KernelError).plugin ?? upgrades[0].rec.name, scope: (e as KernelError).scope, phase: 'upgrade' }, e) `` → `` plugin: (e as KernelError).plugin ?? upgrades[0].rec.name, ``
- `src/runtime.ts`，`deepestFirst`，`-` → `+`：原文不变 `` const deepestFirst = (a: Frag, b: Frag) => b.node.depth - a.node.depth || b.gen.rec.rank - a.gen.rec.rank ``（nth 2）

`Runtime.ctx` 的两条和 `Runtime.keys` 的三条原来在同一行（`nth` 2、3），格式化后各在一行，`nth` 都成了 1。给票 43 的迁移文件（只把原文变了的十个函数各自搬回自己，让旧条目和新原文上的同一个变异配对；拆文件那一节的整文件去向可以一并放进去，它不配对任何变异条目）：

```json
{
  "moves": [
    { "from": "packages/kernel/src/runtime.ts#Runtime.attribute", "to": ["packages/kernel/src/runtime.ts#Runtime.attribute"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.constructor", "to": ["packages/kernel/src/runtime.ts#Runtime.constructor"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.ctx", "to": ["packages/kernel/src/runtime.ts#Runtime.ctx"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.facade", "to": ["packages/kernel/src/runtime.ts#Runtime.facade"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.keys", "to": ["packages/kernel/src/runtime.ts#Runtime.keys"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.node", "to": ["packages/kernel/src/runtime.ts#Runtime.node"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.open", "to": ["packages/kernel/src/runtime.ts#Runtime.open"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.publisherOf", "to": ["packages/kernel/src/runtime.ts#Runtime.publisherOf"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.statuses", "to": ["packages/kernel/src/runtime.ts#Runtime.statuses"] },
    { "from": "packages/kernel/src/runtime.ts#Runtime.use", "to": ["packages/kernel/src/runtime.ts#Runtime.use"] }
  ],
  "adopt": []
}
```

lint、CRAP、覆盖、dryer 在格式化前后都通过且基线没动（lint 每个文件每条规则的条数一样）。全部内核测试（含打包测试，`nice -n 15`、`--test-concurrency=2`）：370 个，369 过、1 个 `todo`；K11 打印 `kernel: 9 files, 2347 raw non-blank non-comment lines`（格式化前 1538），内核规格 §14.1 的表和 §16 的测试数照此改了。

### 2026-12-09 收尾（票 42，第五个提交）

`explain.ts` 的 `keysOf` 用类型谓词过滤掉没有键的挂载，`t.key!` 随之去掉（`no-non-null-assertion` 1 条，`npm run baselines -- lint` 打印 `src/explain.ts typescript(no-non-null-assertion): none now`）；目录 `X-keys-unordered` 的定位原文同一提交改写成 `return [...new Set(orderTaps(keyed).map((t) => t.key))]` → `return [...new Set(keyed.map((t) => t.key))]`，手工打上跑一遍行为测试：8 个失败，被杀死。`keysOf` 上没有变异基线条目。

**`src/` 留下的 47 条 lint 条目和理由**（按文件和规则）：

- `src/api.ts`
  - `no-explicit-any`（15）、`no-unsafe-return`（1）：都在对外的类型面上：`Hook` 的参数和结果、`Service`、`Binding`、`ScopeKind` 的默认类型参数，条件类型里的匹配位置（`Hook<infer K, infer A, infer R, any>`、`Hook<any, any, any, true>` 等），`Methods<T>` 的约束 `(...args: any[]) => unknown`（换成 `unknown[]` 会拒绝参数有类型的方法，参数是逆变的），只给类型用的恒等函数 `plugin: (def: any) => def`。改哪一个都是改桥接程序和 mod 据以做类型检查的接口，而票 27 正在另一个工作树里按这些类型写桥接程序；票 21 只实测过 `AnyHook`（本票已写成 `Hook`）。要清得单开一张票，连桥接程序和 mod 的类型检查一起看。
  - `no-invalid-void-type`（7）：处理函数“可以什么都不返回”写成 `R | null | void`；换成 `undefined` 会拒绝声明为返回 `void` 的函数。
  - `consistent-indexed-object-style`（1）：`KeyedTaps` 的索引签名；票 21 实测改成 `Readonly<Record<...>>` 有一个类型测试失败。
- `src/order.ts` `no-non-null-assertion`（7）：拓扑排序里按名字取图的节点（图对每个名字都有一项）和 `while (ready.length)` 里的 `ready.shift()!`。换成检查就多一个没有输入走得到的分支，变异工具在上面只能留下等价的存活者。
- `src/runtime.ts`
  - `no-non-null-assertion`（6）：`release` 里 `f.dispose!(reason)`、`r.close!(r.cell.value)` 在 `bounded` 一个微任务之后才跑的闭包里，TypeScript 不在闭包里收窄属性；取到局部变量再调会改变插件的函数看到的 `this`，换成 `?.` 多一个测不出的变异点。`invokeService` 的 `p.services.get(s.id)!`（`provider()` 刚按 `has(id)` 找到它）、`keys` 的 `t.key!`（带键钩子的挂载都有键）、`upgradesOf` 的 `this.plugins.get(spec.name)!`（上一步刚按它过滤）、`statuses` 的 `this.plugins.get(n)!`（名字来自刚装好的批次）：同上，检查是走不到的分支。
  - `no-unnecessary-condition`（7）：给不按类型写的 JS 调用方留的防御性 `?.`：`ctx.data()` 的 `kind?.id` 两处、`facade` 的 `s?.id` 两处、`keys` 的 `h?.` 三处；变异基线把它们标成 `defensive`，目录有 `M5-*`、`E-UNDECLARED` 守着。删掉，JS 调用方拿到的就从 `INVALID`/`UNDECLARED` 变成 TypeError。
  - `prefer-promise-reject-errors`（2）：`within()`、`race()` 把原来的 reject 值原样传下去，归因和 `cause` 靠它。
  - `require-await`（1）：`close()` 是 async 而没有 await：async 让里面任何抛出都变成 reject；改成非 async 要写 `Promise.reject(e)`（同一类规则又报）或改变时序。

`mutations.mjs` 的 33 条和 `test/` 的条目不在本票（票 21 的理由；`test/` 归票 44）。

**没测的、留给后面的**：

- mutator 和整条手写变异目录没跑（票 43）。票 43 照本票的迁移文件重写变异基线；本票新写的变异点（`o.onError?.bind(o)` 的 `?.`、`checkStaged` 的 `?.failure`）照理都会被杀死，没实测。
- `NotInPublishes`、`NotInDeps` 的键去掉转义（消息更干净）要同时改 T5 的正则，留给票 44；它重写测试时一起做最省。
- 内核规格 §14.1 说 TypeScript 7 的 JS 接口没有打印器；7.0.2 的 `typescript/unstable/sync` 声明了 `Emitter.printNode`，本票没用也没试，那句话可能过时了。
- 打包测试会在 `packages/kernel` 里留下 `dist/`；本票每次门槛外跑完全部测试都手动删了（票 44 的 Comments 里主会话记了让测试自己清掉）。

### 2026-12-09 补充核对（票 42，最后一个提交，只动文档）

- **证明工具看得到修饰符和标记**：格式化提交的说明里那些故意改语义的例子没有一个是删修饰符的。补测 21 处，每处只删一个，都报 DIFFERENT：`async`（函数、对象方法）、`export`、`private`、`readonly`（类属性、接口属性）、`static`、可选标记 `?`（参数、属性、方法）、剩余参数 `...`、对象展开 `...`、生成器 `*`（类方法、对象方法）、`for await` 的 `await`、`abstract`、`declare`、`override`、`get`、非空断言 `!`、`asserts`。修饰符和这些记号在 TypeScript 7 的语法树里都是子节点，工具不用改，格式化提交的结论不变。
- **门槛外实际打上跑过的目录变异**：320/320 那项核对只覆盖格式化提交（它的“旧版”是 611f182），前面几个提交手工改写的定位原文原来只是读过。现在照 CONTRIBUTING 的写法把它们逐条打到当前代码上跑各自的命令（`nice -n 15`、`--test-concurrency=2`，跑完还原，`git status` 干净）：17 条全部被杀死（退出 1）：拆文件时 `this.` 改成 `rt.` 的 `M6-unresolved-inverted`、`X-empty-fragments-shown`、`X-retiring-empty`、`X-plugin-inflight-zero`，lint 提交改写的 13 条 `D-call-default-timeout-short`、`D-call-default-timeout-long`、`D-onError-default-silent`、`S-default-name-repeats`、`G9-setup-unbounded`、`F-late-fragment-not-disposed`、`F-invalid-fragment-dispose-skipped`、`V2-already-aborted-signal-ignored`、`G14-timeout-timer-kept`、`G14-listener-leak`、`X9d-sync-service-error-unattributed`、`X9d-service-error-blames-consumer`、`G3-open-failure-ignored`；大多 11 到 12 秒，`G14-listener-leak` 72 秒，`G9-setup-unbounded` 180 秒（它让 setup 不设时限，靠测试自己的超时失败）。只改了文件、定位原文没变的 17 条（`kd` 的 5 条和 `ex` 里另外 12 条）没再跑。`D-onError-unbound`、`X-keys-unordered` 在各自的提交里已打过。
- **`onError` 不是函数时**（只有不按类型写的 JS 会这样）：现在 `createKernel` 在 `.bind` 处抛 `TypeError`（实测 `o.onError?.bind is not a function`）；以前内核照常建起来，每次上报都打印“onError threw”。内核规格 §18.18 第 3 条补了这句。
- **最后一个提交之后的全部内核测试**（含打包测试）：370 个，369 过、1 个 `todo`；`dist/` 跑完删了。
