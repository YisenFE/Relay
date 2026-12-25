# 44: 内核测试也通过仓库的 tsconfig.base.json，门槛的工作区副本带上它

Status: resolved
Blocked by: 42

## 做成什么

U7（M3 第 7 单元）说“从这里起内核和新代码用同一套编译选项”。票 19 只把内核源码换到了 `tsconfig.base.json`，内核测试、内核的类型测试（`test/types.test.ts`）和打包测试的构建（`packages/kernel/tsconfig.build.json`）还用内核原来的选项。这张票把剩下的换过去，做完后内核包里没有第二套编译选项。

两件事，顺序如下：

1. 门槛的工作区副本带上仓库根的 `tsconfig.base.json`。手写变异目录和 mutator 复看用的副本（`scripts/src/workbench.ts` 的 `makeCopy`）只含工作区自己的文件，副本里跑 tsc 的测试读不到根上的配置就失败（票 19 照门槛的做法复制一份实测：两个测试 10 个里失败 8 个）。副本怎么带上它（复制、链接，或副本保留到仓库根的相对位置）由实现者定，写进 CONTRIBUTING 讲副本的地方。
2. 内核测试的类型检查、`test/types.test.ts`、打包测试的构建都改成继承 `tsconfig.base.json`，测试文件 0 错（票 19 实测 110 个，大多是数组按下标读出的值可能是 undefined）。改测试只为过类型检查，不改测试断言和测试的内容。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“The mutation catalog”“mutator's second look”里副本的说法）。
- 票 19 的提交（5a1b415、79621e3）和它的 Comments；票 42 的 Comments。
- plan M3 的 U7 一行，M4 第 0 条第 1 项。
- 规格 §3.2。
- 现有代码：`packages/kernel/tsconfig.json`、`packages/kernel/tsconfig.build.json`、`packages/kernel/test/tsconfig.json`；`scripts/src/workbench.ts`。

## 在哪里测

门槛（`scripts`）自己的测试和内核的测试，不属于 brief 的三处接缝。

- 门槛：副本里能读到 `tsconfig.base.json` 的测试，照门槛现有测试的写法（夹具工作区）。
- 内核：照票 19 的做法，按门槛的方式复制一份内核工作区，在副本里跑 `test/types.test.ts` 和打包测试，全过；在真实目录里也全过。
- 门槛外跑任何测试用 `nice -n 15`，`--test-concurrency=2`。mutator 和目录的完整运行留给票 43。

## 验收

- [x] 门槛的工作区副本里能读到仓库根的 `tsconfig.base.json`，有测试证明；CONTRIBUTING 写明。
- [x] 内核测试、`test/types.test.ts`、打包测试的构建都继承 `tsconfig.base.json`，tsc 0 错；`packages/kernel/tsconfig.build.json` 若不再需要就删掉。
- [x] 测试断言和测试内容没有改，没有新增 `@ts-expect-error`、类型断言或非空断言去压错误（确需保留的逐条在提交说明里写理由）。
- [x] 按门槛的方式复制的副本里，`test/types.test.ts` 和打包测试全过；命令和结果写进提交说明。
- [x] `catalog-plan` 通过（改到的定位原文同一提交改写）；改到的变异基线条目原文列进 Comments。
- [x] plan M4 第 0 条第 1 项的“留下一件”标为已做，M3 的 U7 写明两半都做完。
- [x] 内核 `test/` 下留着的 lint 基线条目（票 21 的 Comments 逐类列了）逐条看：换选项时能顺手改的改掉，留下的按文件和规则写明理由；测试断言照旧不改。
- [x] `npm run check` 通过。

## 不在这张票里

- 拆文件和统一格式：票 42（本票排在它之后，免得格式化再改一遍测试）。
- 内核包的 `exports` 改成默认指向源码：plan M4“以后再议”，不做。

## Comments

- 2026-12-09，主会话开这张票：票 19 问内核测试换选项算不算 U7、要不要单独开票。按 U7 那一行“从这里起内核和新代码用同一套编译选项”，算；改动是机械的，越早做要改的测试越少，所以排进 M4，放在票 42 之后、票 43 之前。
- 2026-12-09，主会话：票 21 建议把内核留着的 lint 条目分给票 42（`src/`）和票 44（`test/`），照此加进验收。
- 2026-12-09，主会话：票 45 发现 `scripts/src/catalog.ts` 里 `TIMES_UNMUTATED` 的注释仍用现在时说 LC 的测试进程空转到内存耗尽，票 45 之后已不是这样；本票动 `scripts` 时顺手改成过去时（倍数 60 的来历）。
- 2026-12-09，主会话：内核的打包测试把 `dist/` 留在 `packages/kernel` 里（被 gitignore）。有它时别的工作区不带 `dreamux-source` 条件也能解析内核，桥接程序“不带条件跑 `run` 应报 `ERR_MODULE_NOT_FOUND`”的测试曾因此真的起来并挂住，留下孤儿进程（票 27 查到）。本票动打包构建时让打包测试结束后删掉它建的 `dist/`（或改建到临时目录），并在提交说明里写明。

### 2026-12-09 实现（票 44）

**两个提交**：6b5bdfb（门槛的副本带上 `tsconfig.base.json`）和其后一个（内核换选项、测试、`test/` 的 lint 条目、文档）。

**副本怎么带上它**：选复制。`scripts/src/workbench.ts` 的 `makeCopy` 把 `ROOT_FILES`（现在只有 `tsconfig.base.json`）复制到副本根下，和副本里的工作区保持仓库里的相对位置，在副本的 `git init` 之前，所以每次重置也会还原它。仓库没有这个文件时不复制（`scripts` 自己的测试用的夹具仓库就没有）：两边各有一个测试（`scripts/test/workbench.test.ts`）。没用链接：tsc 会按真实路径解析，`${configDir}` 之类就落回真实仓库。CONTRIBUTING“The mutation catalog”加了一段讲副本里有什么、没有什么。

**编译选项**：`test/tsconfig.json` 继承内核的 `tsconfig.json`（它继承 `tsconfig.base.json`）；`test/types.test.ts` 的临时配置也继承它；`tsconfig.build.json` 留着但改成继承 `tsconfig.json`，只加输出要的选项（`noEmit: false`、`rewriteRelativeImportExtensions`、`composite`、`rootDir`、`outDir`、`tsBuildInfoFile`）。不删它：`tsconfig.base.json` 是 `noEmit`，打包测试要真的写出 `dist/`；把这些写进 prepack 的命令行也行，但命令更长、`P-prepack-no-build` 的定位原文要改，不比一个只有输出选项的文件好。内核包里原来那套从 dreamux-next 带来的选项没了。

**113 个错怎么改的**（不改断言和测试内容；没新增 `as`、`!`、`@ts-expect-error`）：

- 按下标、`find()`、捕获组读出来再用的值，包一层 `defined()`（新文件 `test/defined.ts`）：返回原值，值是 undefined 时以 `AssertionError` 失败。通过的运行里值都有，什么都不变；值是 undefined 时原来大多在接着的属性读取上抛 `TypeError`，少数（日志行计数的键、交给 `use()` 的插件）会把 undefined 往下传，现在提前失败：测试只会更早失败，不会因此通过。同一个值在类型收窄下读三次的（`validation.test.ts` 的 `failsToActivate`），先读进局部变量。
- 索引签名的键改用方括号（`byName['notes']`、`st()['tapper']`）；`weather.ts`、`greeter.ts` 只在部分情况下返回片段的处理函数末尾补 `return undefined`；`html.ts` 由判断 `modules.length` 改成判断 `modules[0]`（元素是对象，真假相同）；聊天宿主的命令名解构时默认 `''`（`split()` 至少返回一个元素，默认值不会生效）。
- `validation.test.ts` 的 SH-undefined-keys 故意给每个可选键传 `undefined`，在 `exactOptionalPropertyTypes` 下过不了。内核规格 §4.1 写明“值为 `undefined` 的键算没有，所以 `note: enabled ? handler : undefined` 不用展开”，这是类型和文档不一致：桥接程序（用 `tsconfig.base.json`）照文档这样写会报错。所以改的是 `src/api.ts` 的公开类型，不是测试：`PluginDef` 和 `Fragment` 的每个可选键声明成 `?: T | undefined`（和票 19 给 `Hook.options` 的做法一样），`setup`、`dispose` 因此从方法改成函数类型的属性（方法不能写 `| undefined`）。属性的参数按逆变检查、方法不是，但 `setup` 的 `ctx` 和作用域处理函数的类型相同，后者本来就是属性，所以没加新的约束。实测：内核源码、测试、7 个类型测试文件（9 个类型测试全过、`@ts-expect-error` 个数不变）、本工作树的桥接程序，tsc 都 0 错。写进内核规格 §18.16 末段。另一个工作树里的票 28 在写桥接程序：只放宽了类型，照理不会有新错，合并时它的 typecheck 会说明。
- `rv-hot-reload.test.ts` 一条错误消息里的数改成 `String(...)`：换选项后这个文件的 `restrict-template-expressions` 从 6 条变成 7 条，lint 基线只能收紧不能放宽，就在代码里改掉；消息文字不变。`rv-controls.test.ts` 换选项后多出的 `no-floating-promises` 是 `ctx.resource` 的重载因为 `conns[...]` 可能是 undefined 落到了返回 Promise 的那个，`defined()` 之后自然消失。

**T5 和 `NotInPublishes`/`NotInDeps` 的 `// oxfmt-ignore`**：留着，不改。票 42 留给本票的是“键去掉转义、让类型错误的文字更干净”，但那得同时改 T5 的正则，本票验收不许改断言；收益只是插件作者看到的消息里少一个反斜杠。要做就单开一张票，连同 T5 一起改。

**打包测试的 `dist/`**：`test/tarball.test.ts` 的 `after` 连同临时目录一起删掉 `packages/kernel/dist`。prepack 必须在包目录里写 `dist/`（`npm pack` 打的是包目录，`files` 是 `dist`），所以不能改建到临时目录。测试进程被 SIGKILL 时 `after` 不跑，`dist/` 会留下。跑完全部内核测试后 `ls packages/kernel/dist`：不存在。

**实测**（门槛外都是 `nice -n 15`、`--test-concurrency=2`）：

- 全部内核测试（`node --conditions=dreamux-source --test 'test/**/*.test.ts'`，含打包测试）：370 个，369 过、1 个 `todo`（`known-by-design`，和票 42 一样）；K11 打印 `kernel: 9 files, 2347 raw non-blank non-comment lines`（`api.ts` 少一行、`explain.ts` 比规格表多一行是票 42 最后一个提交的，表已改）。
- 按门槛的方式复制：脚本直接调门槛的 `createWorkbench(root, 'packages/kernel', …)`（走 `makeCopy`），在副本里：`test/types.test.ts` 9 过 0 败；`test/tarball.test.ts` 2 过 0 败；副本 `src/state.ts` 末尾写一行类型错误，`types.test.ts` 7 败，报的是 `src/state.ts(103,14): error TS2322`（真实目录的 `src/state.ts` 没动，所以查的是副本）；副本的 prepack 改成 `node -e 0`，打包测试 2 败；对照：删掉副本里的 `tsconfig.base.json`，两个测试 11 个里败 9 个（TS5083 读不到它），和票 19 当时的现象一样。脚本没入库。
- 目录变异 `P-prepack-no-build` 在真实目录手工打上（`dist/` 不存在）：打包测试 2 败，被杀死；还原后 `git diff package.json` 为空。
- `survivors.json` 列的 6 条存活者逐条打上：在新选项下 tsc（`test/tsconfig.json`）都 0 错；各跑自己的命令仍都通过（5 条 367 过，`P-tsbuildinfo-published` 2 过），票 43 不会看到它们“现在被杀死”。
- 没重做的：票 19 第一个提交里“309 条只改 `src/` 的目录变异在两套选项下类型检查结果逐条相同”的比较。那时比的就是 `src/` 和 `test/types/` 在 `tsconfig.base.json` 下的结果，本票没改 `test/types/`，`src/` 只放宽了公开类型。

**变异基线**：本票改到的行（`scripts/src` 和 `packages/kernel/src` 按 `git diff -U0` 删掉的行）里没有一行是任何 `quality/mutation-baseline.json` 条目的 `line`：0 条。`makeCopy` 新的一行和 `ROOT_FILES` 会给 mutator 新的变异点，票 43 的完整检查确认。

**`test/` 的 lint 条目**（533 条 → 509 条）。`npm run baselines -- lint` 两次打印：

```
lint: dropped from packages/kernel/quality/lint-baseline.json: test/hosts/bundler/host.ts typescript(no-unnecessary-condition): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/author/feed.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/bench/bench-leak.ts typescript(no-meaningless-void-operator): 1 finding, better than its baseline 2
lint: dropped from packages/kernel/quality/lint-baseline.json: test/bench/churn-leak.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/bench/churn-leak.ts typescript(no-meaningless-void-operator): 1 finding, better than its baseline 2
lint: dropped from packages/kernel/quality/lint-baseline.json: test/defaults.test.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/fixture.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/mechanisms.test.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/reload.test.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/review-fixes.test.ts typescript(no-unnecessary-type-arguments): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/rv-controls.test.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/rv-hot-reload.test.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/scopes-staging.test.ts typescript(no-unnecessary-type-arguments): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/validation.test.ts typescript(no-unnecessary-type-arguments): none now, drop it from the baseline
lint: dropped from packages/kernel/quality/lint-baseline.json: test/x-hot-reload.test.ts typescript(no-confusing-void-expression): none now, drop it from the baseline
```

第一条是换选项本身带来的（`files[id]` 现在可能是 undefined，`raw === undefined` 的检查不再多余）。其余是顺手改的：处理函数和定时器回调的简写 `(c) => c.close()`、`() => gate.resolve()` 改成花括号体，`() => void finalized++` 同样，`reload.test.ts` 的 `return resolve(...)` 改成先调再 `return`，`hook.notify<[]>(...)` 去掉等于默认值的类型参数；返回值本来就是 `undefined`，行为不变。

挑选的原则：不动断言表达式里的东西（即使等价），不动 `test/types/` 下的类型测试文件（它们的内容就是要钉住的类型行为，`@ts-expect-error` 的个数被 `types.test.ts` 数着），不改运行时行为。留下的按规则（括号里是条数和文件）：

- `restrict-template-expressions`（102，27 个文件）：门槛配置不许数字、布尔进模板，测试和夹具的消息、名字（`` `m${i}` ``、`` `${c.url}:${c.open}` ``）大量这样写；逐个包 `String()` 只为风格，102 处、多数在断言消息里。
- `no-unsafe-member-access`（91）、`no-unsafe-call`（42）、`no-unsafe-return`（22）、`no-unsafe-assignment`（18）、`no-unsafe-argument`（10）、`no-explicit-any`（48）：集中在 `x-failloud-owner`、`x-errors`、`x-order-cascade`、`x-leak`、`validation`、`mechanisms`、`types.test.ts`：测试有意用 `any` 去读拒绝原因（`(e: any) => e.culprit.plugin`）、给内核喂不合类型的输入、读子进程打印的 JSON；改成有类型的写法要重写这些测试的断言。
- `no-non-null-assertion`（49，23 个文件）：大多在断言里（`p.lastError!`、`find(...)!`）；换成 `defined()` 等于改断言写法，而且 `!` 也覆盖 null，不能机械替换。
- `use-unknown-in-catch-callback-variable`（34）：`.catch((e) => ...)` 里接着读 `e.code`，标成 `unknown` 就得加收窄，改的是断言。
- `no-empty-function`（29）：`() => {}` 是有意的空处理函数和空 dispose；在函数体里塞注释只为过规则。
- `require-await`（15）：没有 await 的 async 处理函数，async 本身是测试的内容（返回 Promise、拒绝而不是抛出）；其中 7 条在 `test/types/`。
- `ban-ts-comment`（11）、`restrict-plus-operands`（1）：都在 `test/types/p-judge.ts`（正确性评审的类型探针原样移植），不动类型测试文件。
- `no-unnecessary-condition`（9）：`e?.code ?? ...` 这类读的是拒绝的值，类型说它不会是空，运行时由被测代码决定；`bench-leak.ts` 的 `if (!gc)` 是没加 `--expose-gc` 时真会走到的保护；`fixture.ts` 的 `constructor?.name` 防的是没有原型的对象。删掉就改了失败时的行为。
- `no-unnecessary-type-assertion`（8）：`mechanisms.test.ts` 的 4 条 `as never` 标明“故意传不合法的形状”，另外 4 条在断言里或和上一条同一处（`fixture.ts`）。
- `no-meaningless-void-operator`（5）：`bench-leak.ts`、`churn-leak.ts` 的 `note: () => void m.length` 读 `m` 是为了让闭包留住它（内存探针），改成返回数会改变处理函数的返回值；另 3 条在 `test/types/`。
- `require-array-sort-compare`（4）：对字符串数组 `.sort()`；加比较函数会把按 UTF-16 码元排序变成别的语义，且都在断言里。
- `prefer-const`（2）：`kernelRef`、`areaScope` 先声明、被闭包引用、之后才赋值一次，改 `const` 要挪动测试的结构。
- `prefer-includes`（2）、`no-base-to-string`（1）、`no-unnecessary-type-conversion`（1）：都在断言里。
- `prefer-nullish-coalescing`（1，`tarball.test.ts`）：`e.stdout || e.message` 在 stdout 是空串时要取 message，换成 `??` 不等价。
- `complexity`（1，`fixture.ts` 的 `jsonClean`）：测试辅助函数，拆它是改测试代码的结构，不在本票。
- `consistent-type-definitions`（1）、`no-invalid-void-type`（1）、`no-confusing-void-expression`（1）：前一条是 `fragments-calls.test.ts` 的局部类型别名，只为风格；后两条在 `test/types/t1-kinds.ts`。
