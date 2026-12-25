# 19: 内核源码通过仓库的 tsconfig.base.json

Status: resolved
Blocked by: None

## 做成什么

内核（`packages/kernel`）的源码改用仓库统一的编译选项（根目录的 `tsconfig.base.json`）做类型检查，零错。这是 U7（M3 第 7 单元：拆函数降 CRAP、内核改用仓库的编译选项）里 tsconfig 的那一半，M4 的第一张实现票。

做完之后，别的工作区（首先是桥接程序）导入内核时，tsc 用导入方自己的设置检查内核源码也不再报内核的错。2026-12-09 画决策图时用继承 `tsconfig.base.json` 的临时配置实测内核源码 54 个错；2026-12-09 写这张票时复测：源码 54 个，内核测试 110 个（都是临时配置，未入库）。

内核原来的 tsconfig 同时负责为打包测试构建 `dist/`，而 `tsconfig.base.json` 是只检查、不输出的；改完后打包测试照样能构建、能过。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“Importing another workspace”一节写了导入内核要带的条件，和“内核的发现会连带报出来”这件事）。
- plan M3 的 U7 一行、M3“状态（2026-12-09）”第一条、M4 第 0 条第 1 项。
- 决策票 01（内核余项的顺序）。
- 规格 §3.2（只用可擦除的语法，tsc 只做类型检查）、§3.4“找到内核源码”。
- 现有配置：内核包根目录和它的测试目录各有一个 tsconfig，开头的注释写了它们各管什么（前者为打包测试构建 `dist/`，后者给门槛做类型检查）；内核门槛配置的 `typecheck` 项。

## 在哪里测

不属于 brief 的三处接缝，是门槛和内核自己的测试。

- 门槛的 `typecheck` 步骤：内核源码按 `tsconfig.base.json` 的选项检查。
- 内核的打包测试（门槛的 `test` 步骤排除了它，见内核 `quality/gate.json` 的 `test.exclude`）在本票里单独跑一次：`nice -n 15`，`--test-concurrency=2`。
- 改源码去掉类型错误可能动到手写变异目录的定位原文：`catalog-plan` 步骤（快检查里有）会指出定位原文不再恰好出现一次的条目，同一个提交里改写。变异目录本身的完整运行留给票 43 的完整检查。

## 验收

- [x] 内核源码按 `tsconfig.base.json` 的全部选项做类型检查，0 个错；门槛 `typecheck` 里有这个工程。
- [x] 内核测试的类型检查：要么也换到 `tsconfig.base.json` 并 0 错，要么留在内核原来的选项上，并在内核的 `quality/gate.json` 或 tsconfig 的注释里写明理由和打算何时换；两种都可以，提交说明写明选了哪种。
- [x] 为让源码过检查做的改动不改变行为：内核的全部测试照常通过，没有新增 `@ts-expect-error` 或类型断言去压错误，确需保留的逐条在提交说明里写理由。
- [x] 打包测试单独跑一次通过（构建出 `dist/`、装进临时工程能导入），在提交说明里写下命令和结果。
- [x] 在一个继承 `tsconfig.base.json`、带 `dreamux-source` 条件的工程里只导入内核的类型，tsc 不报任何内核源码里的错（可以是桥接程序的 tsconfig 加上这个条件，再加一个只做类型导入的测试文件；桥接程序运行时导入内核和门槛配置里的 node 条件是票 25 的事；票 25 沿用这里加的 tsconfig 条件）。
- [x] `catalog-plan` 通过：被改写的变异目录条目在同一提交里改好。
- [x] `npm run check` 通过。

## 不在这张票里

- U7 的 CRAP 那一半（内核剩下的函数离开 CRAP 基线）：票 21。
- setup 和钩子处理函数的 `ctx` 分两种类型、删“提供方缺方法”检查：票 20。
- 桥接程序的工程配置、门槛配置和入口脚本：票 25。
- 内核包的 `exports` 改成默认指向源码：plan M4“以后再议”，不做。
- 拆文件和统一格式（U8）：票 42。

## Comments

- 2026-12-09，做完。内核的工程配置分成三份：`packages/kernel/tsconfig.json` 继承 `tsconfig.base.json`、带 `dreamux-source` 条件、只含 `src/`，门槛的 `typecheck` 跑它（oxlint 给 `src/` 的类型规则也按它）；原来的 `tsconfig.json`（内核原来的选项，为打包测试构建 `dist/`）原样改名为 `tsconfig.build.json`，prepack 改成 `tsc -b tsconfig.build.json --force`；`test/tsconfig.json` 照旧继承它，只管测试。内核门槛配置的 `typecheck` 是 `tsconfig.json` 和 `test/tsconfig.json` 两个工程的数组。
- 内核测试选了“留在原来的选项上”：在 `tsconfig.base.json` 下测试文件报 110 个错，大多是数组按下标读出的值可能是 undefined，改要动大部分测试文件而测试内容不变。理由和打算何时换写在 `test/tsconfig.json` 开头和 `docs/plan.md` M4 第 0 条第 1 项：排在票 42（U8）之后，单独一张票或并进票 42；票 42 的 Comments 记了一笔。`test/types.test.ts` 的类型测试也留在原来的选项上（改成继承 `tsconfig.build.json`）。
- 改源码去掉 54 个错，不改行为：可选字段在声明上补 `| undefined`（照实描述内核本来就放进去的值，含公开类型 `Hook.options`、`ScopeKind.parent`、`Frame` 的三个字段）；tap 的 group 定成 `0 | 1 | 2`；按索引签名读的字段改用方括号；查不到时补 `return undefined`；`orderTaps` 里 `splice(i, 1)[0]` 改成展开；`use()` 里 `if (upgrades.length)` 改成类型守卫 `nonEmpty(upgrades)`；`computeOrder` 的环路类型定成非空列表，找环的那一步和 `enable()` 取唯一状态改用新函数 `first()`（空列表时抛一个写明是内核缺陷的 `Error`，走不到）。没加 `!`、`as`、`@ts-expect-error`。写进内核规格 §18.16。
- 手写变异目录改写了 6 条（同一提交）：P-prepack-no-build（prepack 原文变了）、O-cycle-names-leftover（原文变了；替换文本也改成在新选项下照样通过类型检查的写法）、SH-tap-entry-shape、SH-keyed-tap-object-accepted、X11d-arrays-not-copied（方括号）、LC-enable-keeps-failure（`first(...)`）。
- 打包构建和 `test/types.test.ts` 为什么不用 `tsconfig.base.json`：门槛的目录变异和 mutator 复看在工作区的副本里跑测试，副本只含工作区自己的文件（`scripts/src/workbench.ts` 的 `makeCopy`），没有仓库根的 `tsconfig.base.json`。第一个提交（5a1b415）让这两处继承了内核的新 `tsconfig.json`，照门槛的做法复制一份实测：`types.test.ts` 和打包测试 10 个里失败 8 个（TS5083 读不到 `tsconfig.base.json`），票 43 的目录会因此判不出结果。第二个提交改回内核原来的选项，同样复制一份再跑：10 个全过；在副本的 `src/` 里故意写错一处类型，`types.test.ts` 报的是副本里的文件，说明副本里的类型测试查的是副本的源码。要让测试换到 `tsconfig.base.json`，门槛的副本得先带上它，记在 plan 同一项。
- 第一个提交时还核对过：目录里每条只改 `src/` 的变异（309 条）分别按 `tsconfig.base.json` 和原来的选项做类型检查，结果逐条相同（293 条都通过，16 条两边都报错，原来就有）；变异基线里 23 条存活者也逐条相同。第二个提交让类型测试回到原来的选项，这项比较就只是将来换选项时的参考。脚本没入库。
- 变异基线：本票改到的行里，没有一行是 `packages/kernel/quality/mutation-baseline.json` 某条的 `line`（按 `git diff -U0` 删掉的行逐条比对，0 条）。新增的 `first`、`nonEmpty` 两个函数和改过的行会产生新的变异点，mutator 和目录的完整运行留给票 43。
- lint 基线：只换选项、源码还没动时，`src/runtime.ts` 的 `no-unnecessary-condition` 从 9 个降到 8 个（变严了，旧选项下算多余的一处判断在新选项下不再多余），已用 `npm run baselines -- lint` 收紧；改源码没有新增 lint 发现。
- 没测的：mutator 和目录的完整运行（票 43）；门槛给桥接程序 node 带条件、运行时导入内核（票 25）。
