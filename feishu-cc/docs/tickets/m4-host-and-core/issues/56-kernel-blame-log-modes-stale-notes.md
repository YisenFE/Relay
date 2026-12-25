# 56: 内核换了方法检查后的错误归属写清楚；日志只给本人读写；两处过时的说法

Status: resolved
Blocked by: 20, 41

## 做成什么

M4 的评审（Fable，2026-12-12，报告在 scratchpad 的 `review/m4-review.md`，不入库）的发现 7 和小毛病里 `LogSink` 那一条，加两处过时的说法。

- **发现 7（内核）**：票 20（8ca9707）删了 `Runtime.invokeService` 里调用时的方法检查。之后提供方绑 `service('kv', {get})`、使用方在 `deps` 里写同 id 的 `service('kv', {get, put})` 再调 `put()`，得到的是记在提供方头上的 `HANDLER`，以前是记在使用方头上的 `INVALID`。内核规格 §18.17 说只有 `use()` 之后被改掉的实现才走到这里，不对。内核行为不改：规格写明这个情形和错记在谁头上，加一条点名这个情形的测试。评审点名的另三处没有测试的行为改变（`onError` 不是函数时 `createKernel` 抛 `TypeError`；实现上抛错的 getter 被包成 `HANDLER`；`setupTimeoutMs` 是 Symbol 时错误的归属变了）逐条核对代码，属实的各加一条测试、在内核规格讲那个接口的地方写明，不属实的写明。
- **内核规格 §14.1**：“TypeScript 7 的 JavaScript 接口里没有打印器”对照现在的代码和依赖核对，过时就改。
- **`CONTRIBUTING.md`**：开头说完整检查约两小时；票 43 实测是 5 小时 12 分（2026-12-12）。照实写。
- **日志的权限（小毛病）**：`packages/bridge/src/host/log.ts` 的 `LogSink` 用默认模式建日志目录和文件（0755/0644），`log.include_content` 打开时里面有消息正文。目录改成 0700、文件 0600：新建时、按天轮转时、发现已有的目录或文件更宽时都是。规格 §18 写明，带测试。

## 依据

- 评审报告的发现 7 和小毛病一节；`CONTRIBUTING.md`；内核规格 §3.4、§4.5、§14.1、§16、§18.17、§18.18；规格 §5.1（票 20 那条）、§17 第 3 条、§18 “日志”。
- `packages/kernel/src/runtime.ts` 的 `Runtime.constructor`、`Runtime.invokeService`、`Runtime.run`、`Runtime.receive`，`src/spec.ts` 的 `bind`；提交 8ca9707、611f182、ec823b4。
- `packages/bridge/src/host/log.ts` 的 `LogSink`；`src/host/bridge.ts` 里 socket 目录的 0700 写法（`mkdirSync` 带 `mode` 再 `chmodSync`）。
- 票 43 的 Comments（2026-12-12 完整检查的用时）。

## 在哪里测

内核和桥接程序各自的测试。门槛外的运行一律 `nice -n 15`、`--test-concurrency=2`。只对 `src/host/log.ts` 跑部分 mutator；不跑完整 mutator、完整检查、catalog 或基线改写。

## 验收

- [x] 内核规格写明同 id 两份契约不一致时调用的错误归属，有一条点名这个情形的测试；另三处逐条核对，属实的各有测试和文档。
- [x] 内核行为不改（`packages/kernel/src/` 一行不动）。
- [x] 内核规格 §14.1 的说法与现在的 TypeScript 7 对得上。
- [x] `CONTRIBUTING.md` 写的是实测的用时。
- [x] 日志目录 0700、文件 0600：新建、轮转、发现更宽时都收窄；测试检查各个模式，包括轮转出来的文件；规格 §18 写明，标签照实。
- [x] **变异基线不变旧**：内核 `mutation-baseline.json` 的每一条、内核目录 `survivors.json` 里列着的变异，和桥接程序 `src/host/log.ts` 的每条基线条目，都原地打上、跑本票新加或改过的测试文件，仍然存活；每条之后 `src/` 和开始时一致（比整个 `src/` 的哈希：`log.ts` 的改动还没提交，`git diff --quiet` 用不上）。
- [x] `src/host/log.ts` 的部分 mutator 没有不带理由的新幸存者。
- [x] `npm run check` 通过。

## 不在这张票里

- 改内核行为（比如让激活时的校验拒绝同 id 而方法表不同的令牌）：评审的另一种建议，本票按主会话的范围只写清楚。
- 完整检查：票 43。

## Comments

- 2026-12-12，主会话开这张票：评审的发现 7、小毛病里 `LogSink` 一条，加内核规格 §14.1 和 `CONTRIBUTING.md` 开头两处过时的说法，挡票 43。
- 2026-12-12，实现（票 56）。内核 `src/` 一行没动；桥接程序只改 `src/host/log.ts`。脚本和日志在 scratchpad 的 `t56/` 下，不入库。

  **发现 7 和另三处，逐条核对**。先用 scratchpad 里的探针（`t56/probe-old.ts`，按路径导入某个提交的内核 `src/`）在三份内核上各跑一遍：票 20 之前的 5a1b415、票 42 格式化之前的 ec823b4^、现在的。四条都属实：
  - **两边契约不一致**：提供方令牌 `kv` 只有 `get`，使用方令牌 `kv` 有 `get`、`put`，两个都 `active`（激活时只按提供方自己的令牌查）。调 `put()`：5a1b415 上是 `INVALID`，`plugin` 是使用方 `cons`，谁的 `errors` 都不加；现在是 `HANDLER`，`plugin`、`culprit` 都是提供方，原因是 `TypeError`（“impl[method] is not a function”），提供方 `errors` 为 1，不进 `onError`。新测试 `test/m4-review.test.ts` 的 X13-contract-skew。消息原文是 V8 的，不钉，和 X13-removed-after-binding 一样只钉 `cause instanceof TypeError`。
  - **抛错的 getter**：要在调用时才抛，有两种走法：上面那种不一致（激活时不读 `put`），或 getter 激活时返回函数、之后才抛（激活时读一次）。getter 在激活时就抛的，`use()` 以 `INVALID`（`validate`）拒绝整个插件，那是另一条路，没变。5a1b415 上调用时抛的错原样漏给调用方（不是 `KernelError`，谁也不记）；现在是提供方的 `HANDLER`，`cause` 就是 getter 抛的那个对象。测试用第二种（不靠契约不一致），X13-getter-throws，断言激活时恰好读了一次。
  - **`onError` 不是函数**：`'x'`、`5`、`true`、`{}` 都让 `createKernel` 抛 `TypeError`（“o.onError?.bind is not a function”）；ec823b4^ 上照常建好，每次报告时 `console.error` 打 “onError threw while it reported”。`null` 不算：`?.` 短路，用默认的 `console.error`。评审和内核规格 §18.18 第 3 条原来都说“不是函数就抛”，`null` 是例外，规格改窄了。测试 OE2、OE3（`null` 时报告进 `console.error`）。
  - **`setupTimeoutMs` 是 Symbol**：ec823b4^ 上 `run()` 一开头拼消息就抛，`setup` 没跑，`ACTIVATION_FAILED` 的原因是裸的 `TypeError`，插件 `errors` 为 0；现在消息拼得出，`setTimeout` 抛，`Promise.race` 先拒，`setup` 照样在下一个微任务里跑了（`ran` 为 1），失败是插件自己 `setup` 的 `HANDLER`（`cause` 是 `TypeError`），插件 `failed`、`errors` 为 1。没有 `setup` 也没有作用域处理函数的插件不设计时，照常 `active`。测试 TO-symbol，不用假时钟。另测到（没写进测试）：这时 `setup` 返回的片段不会被 dispose（`receive` 没拿到它的返回值）；只有宿主传错类型时才会这样，写进了内核规格 §3.4，没改。
  - 都是宿主或插件用纯 JavaScript 传错类型才走得到（类型拒绝它们），所以测试里的错值经重载签名的辅助函数造，没有 `as`，照 `u9-surface.test.ts` 的写法。

  **文档**：内核规格 §3.4（错类型的两个选项）、§4.5 的失败表（`INVALID` 只按提供方令牌查；`HANDLER` 的三种走法）、§18.17 第 2 条（原说法改掉，写明以前和现在各记在谁头上、为什么不改行为）、§18.18 第 2、3 条、§16（新文件一行、测试数）。桥接程序规格 §5.1 票 20 那一条重复了“只有绑定后改掉实现对象才走得到”，一并改。内核行为不改：评审的另一个建议（激活时拒绝同 id 而方法表不同的令牌）是内核的改动，本票范围外。

  **§14.1 的“没有打印器”**：过时了一半。TypeScript 7 的主入口（`require('typescript')`）确实只导出 `version`（`PROVENANCE.md` 记的是这个）；但 7.0.2 的不稳定接口 `typescript/unstable/sync` 有 `Project.emitter.printNode`，要起一个 `tsgo` 进程。实测能用：对内核 `src/` 九个文件打印，非空行 2512，其中像注释的约 245 行（它保留注释），所以和 5.9 的 1608 不可比，没有当成接续的数。`git log` 里没有别的东西取代打印器：取代“归一化”的是票 42 起用 oxfmt 格式化源码（§18.18），§14.1 原有一句已经这么说。改成照实写；K11 测试里的同一句注释也改了（只改注释）。

  **`CONTRIBUTING.md`**：用票 43 Comments 里 2026-12-11 到 12 日那次完整检查的数：共 5 小时 12 分 44 秒，mutator 17 507.9 s（约 292 分钟，其中桥接程序约 4 小时 20 分），catalog 1 167.5 s（约 19 分钟）。那次没设 `FEISHU_CC_GATE_PROCESSES`（`t43f/checkfull-1.log` 的开头和状态记录里都没有），是默认预算；机器 18 核（`sysctl -n hw.ncpu`）。M3 的数保留并标明是 M3 的。

  **日志的权限**（`src/host/log.ts`）：
  - 目录：`mkdirSync` 带 `mode: 0o700` 建，紧接着 `chmodSync(dir, 0o700)`，所以已有的、更宽的目录也收窄。写法照 `src/host/bridge.ts` 里 socket 目录的那两行。
  - 文件：`appendFileSync` 带 `mode: 0o600`，新建的 `bridge.log` 一出现就是 0600；本进程写某天的第一行时（`LogSink.turn`），先 `narrow`：把目录里的 `bridge.log` 和 `bridge.log.<日期>` 设成 0600，别的文件不动；再按原样看要不要轮转。所以改名出来的日期文件、追加进已有日期文件的，都是 0600，早先版本留下的 0644 日期文件也在第一行时收窄。
  - 三条新测试（`test/log.test.ts`）：新建的目录 0700、`bridge.log` 0600、过一天轮转出来的日期文件和新的 `bridge.log` 0600；发现更宽的目录（0755）在打开日志时就是 0700，更宽的今天的 `bridge.log` 和旧日期文件写一行后是 0600，`bridge.log.old` 仍是 0644；更宽的、属于前一天的 `bridge.log` 轮转后是 0600，改名和追加进已有（更宽的）日期文件两条路各一次。后两条先把夹具设成 0755/0644，不靠本机 umask。
  - 逐一去掉再跑（原地改、跑 `log.test.ts`、从备份还原）：去掉目录的 `chmodSync` → 第二条挂；去掉追加的 `mode` → 第一、三条挂；去掉 `narrow` → 第二、三条挂。去掉 `mkdirSync` 的 `mode`、或把 `narrow` 挪到轮转之后，测试照过：这两处只管“新建或改名的那一刻不会更宽”，最后的模式一样，测试看不出，规格里这半句标 [设计]。两处都没有 mutator 的变异点（mutator 只改 0、1 这样的字面量和运算符）。
  - 已知的竞态，和原来一样接受：`narrow` 列目录之后、`chmod` 之前另一个进程删掉了某个日期文件，这一行的写入会抛 `ENOENT`；原来的 `rotate` 改名也有同样的窗口。单实例锁之下只有第二个 `feishu-cc run` 会写一行。

  **验收的证据**（门槛外的运行都是 `nice -n 15`、`--test-concurrency=2`）：
  - 新测试在现在的代码上过；对照：把 `Runtime.constructor` 的 `o.onError?.bind(o) ??` 改回 `o.onError ??`（目录变异 D-onError-unbound），OE2 挂，脚本本身打得上、测得出。
  - **变异基线不变旧**：内核 `mutation-baseline.json` 的 23 条全部原地打上（`t56/bin/resolve.py` 经 mutator 自己的找点定位，`t56/bin/mutants.sh` 打上、跑 `test/m4-review.test.ts`、从备份还原，每次之后 `src/` 的哈希和开始时一样），23 条都存活；内核 `survivors.json` 列着的 6 个目录变异里不在 `package.json` 上的 5 个（G11-dispose-rank-order、X7c-commit-no-rank、G4-previous-in-new-scope、A-hook-empty-id、A-service-empty-id）同样打上跑，都存活；P-tsbuildinfo-published 只跑 tarball 测试，本票没动它。`mechanisms.test.ts` 只改了注释，没有重跑。桥接程序 `src/host/log.ts` 的 3 条（`Log.write`、`errorText`、`prune`）打上跑 `test/log.test.ts`，都存活；门槛的复看在完整副本里跑全部测试，也是 0/3 被杀。
  - **基线条目原文**：本票改到的行里没有任何一行是 `packages/*/quality/mutation-baseline.json` 或 `scripts/quality/mutation-baseline.json` 的条目原文（内核 `src/` 没动；`log.ts` 的 3 条原文没变，桥接程序 94 条在改后的源码上逐条都还定位得到），所以没有要票 43 迁移的条目：0 条。
  - **`log.ts` 的部分 mutator**（门槛自己的 `runCheck(['mutator'])`，驱动 `t56/ws-mutator.ts` 照抄 `t43c/` 的，只列 `src/host/log.ts`，拦下 `quality/` 下的写，`FEISHU_CC_GATE_PROCESSES=4`；07:31–07:53，mutator 步骤 1253.5 s）：32 个变异，杀死 29，存活 3，就是基线那 3 条，原文没变；新函数 `narrow` 的 2 个（`===`→`!==`、`||`→`&&`）和 `LogSink.constructor` 的 `recursive: true`→`false` 都被杀死。4 个金丝雀全绿。步骤判失败只因为部分运行：基线里其余 91 条所在的文件这次没变异，报 “gone”；没有一条新幸存者，也没有 “killed now”。没有写进 `new-survivors.md` 的东西。
  - 内核全套测试 376 个，375 过、1 个 `todo`（R8a，按设计）；内核规格 §16 的数随之改成 376。
  - `FEISHU_CC_GATE_PROCESSES=4 npm run check` 通过（test 92.2 s）。
  - 没测的：`narrow` 和别的进程删文件撞上时的 `ENOENT`（见上）；umask 比 077 更严时新建文件会比 0600 更窄（目录有 `chmod` 兜着，文件没有），只在本机默认的 022 下测过。
- 2026-12-12，跟进（评审式自查后）：
  - 内核规格里还有一处重复旧说法的：§18.8 列“提供方缺方法”检查那条只说“之后删掉的方法”，补上两边契约不一致的情形。§9.2、§9.3 没有这个说法（`HANDLER` 那行写的是“服务方法里抛错”，仍对）。`docs/` 里没有别处写着当前的测试数 371。
  - `setupTimeoutMs` 是 Symbol 时，没有 `setup` 的插件在 ec823b4^ 上也激活失败（`ACTIVATION_FAILED`，“Cannot convert a Symbol value to a string”，`onError` 收到 1 条），现在照常 `active`：探针 `t56/probe-nosetup.ts` 实测，§18.18 第 2 条照实补上。
  - `rotate` 追加进已有日期文件用的 `appendFileSync` 不带模式：若那个文件在 `existsSync` 之后、追加之前被别的进程删掉，会以 0644 新建（在 0700 的目录里）。和上面 `ENOENT` 的窗口同一类，记下，不改。
  - 部分 mutator 之后进程表里没有本票留下的 `node --test` 或 `watchdog` 进程（看到的另一个 `ws-mutator.ts` 是主工作树里另一条线的）。
