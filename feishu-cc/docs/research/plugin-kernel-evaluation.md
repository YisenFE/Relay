# 插件内核评估：dreamux-next 的 L0 内核能不能直接当 feishu-cc 的底座

- 日期：2026-12-05。对象：用户私有仓库 dreamux-next 的 `packages/kernel`，即 L0（它三层架构里最底下那层通用插件内核，不认识任何业务词）。克隆最后一次提交 `65b2298`（2026-10-15）。下文代码路径都相对克隆根目录，写“文件 + 符号”。
- 方案标签：**A** 原样拷贝；**B** 拷贝后做有针对性的修改；**C** 用现成 npm 库；**D** 参考它自己写一个精简内核。
- 来源标记：[读代码] [跑测试]（本机 macOS + Node 26.13.0 实际跑过）[读文档] [一手来源]（npm 注册表、GitHub 源码和发布记录）[推断]。
- 已有概览 [dreamux-next.md](dreamux-next.md) 只用来定位，本文的结论是重新取证得出的。feishu-cc 仓库里没有改任何代码，只写了这份报告。

> **2026-12-05 修订**：随后的代码质量评审（[kernel-code-review.md](kernel-code-review.md)）在内核里找到 3 处缺陷（1 个重要、2 个次要），并判定代码风格未达“优秀”。下文“4 个源文件一字不改”的结论因此不再成立，修在哪里、风格改不改待用户定，见 `../requirements.md` 第 1.6 节第 1 条。

## 0. 结论

1. **选 A**：内核的 4 个源文件（`src/api.ts`、`src/runtime.ts`、`src/order.ts`、`src/index.ts`）一字不改，连同测试拷进 feishu-cc。第 4 节逐条看过 B 的 9 处候选修改，都更适合写在宿主层（feishu-cc 自己负责加载插件、读配置、处理故障的那部分代码），不值得动内核源码。源码不动还有一个好处：仓库里那 330 个变异用例（故意把代码改坏，看测试抓不抓得住）是按源码原文定位的，源码不动就仍然能用。[读代码]
2. 它不是“刚好够用”的最小内核。有一部分是给第三方插件和多版本共存准备的：版本范围、`conflicts`（互斥声明）、拒绝降级、跨副本识别 `KernelError`。feishu-cc 用不上这些。它们约占 1,118 行里的 60–80 行，对应 230 个测试里的约 17 个、330 个变异用例里的约 39 个。删掉运行时也省不下什么，所以留着不用（第 4 节第 9 条）。[读代码]
3. 要花功夫的是宿主层，约 400 行（第 5 节）。其中 3 条是**这个内核带来的**，不处理就会出错（探针 4、5、6）；其余是任何方案都要写的。[推断]
4. **C 不行**：没有一个库能同时满足热更新配置、故障隔离和生命周期回收（需求 2、4、5）。cordis 最接近，但官方 README 写明 API 未稳定，4.0 已经预发布两年多。[一手来源]
5. **D 是唯一像样的替代**。它不做“新旧两版插件并存、一步切换”（下称代际切换），改配置时由插件原地应用新配置。内核约 450–600 行，概念少一半。这个行数是这样估的：dreamux 的三个带代际切换的候选原型内核分别是 1,100、1,353、1,224 行，去掉代际切换和多层作用域后大约减半。代价有三：
   - 测试要从零写，估 1–1.5 千行；
   - 失去两项现成保证：一是整批原子提交，任何一处失败就全部不变；二是停用或重启插件时，先等它正在处理的调用跑完；
   - 长连接不再由内核兜底，要靠插件原地应用配置来保住。

   只有你更看重“内核能一眼读完”，而不是“现成的保证和测试”时才选它。[推断]

## 1. 实证

### 1.1 跑测试

- **怎么跑的**：把内核拷到 `/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/packages/kernel`，外面套一个最小工作区。根目录的 package.json 只列 typescript 5.9.3 和 @types/node 24.19.0，与原仓库锁定的版本相同。然后 `npm install --ignore-scripts`。semver 装成了 7.8.6：原锁文件是 7.8.5，范围 `^7.8.5` 允许升到 7.8.6。
- **跑之前的筛查**：用 grep 在测试源码里查子进程、网络、HOME 和临时目录的用法；`test/hosts/` 下的玩具插件没有逐个读。
  - `test/tarball.test.ts`（2 个测试）会 `npm pack` 再 `npm install`，要碰网络和 `~/.npm`，**没跑**。
  - 有 11 个测试会起子进程，但只起本机的 node：`test/types.test.ts` 里 7 个用 node 跑 tsc，`test/x-leak.test.ts` 的 3 个和 `test/rv-controls.test.ts` 的 R11e（测重载反复进行时的内存）用 node 跑本地基准脚本。它们不碰网络也不碰 HOME，单独跑了一轮。
  - 其余测试全在进程内。
- **结果** [跑测试]：

| 批次 | 测试数 | 通过 | 失败 | 跳过 | todo |
|---|---:|---:|---:|---:|---:|
| 进程内 | 218 | 216 | 0 | 0 | 2 |
| 起 node 子进程的（含同文件里 1 个进程内测试） | 12 | 12 | 0 | 0 | 0 |
| 合计 | 230 | 228 | 0 | 0 | 2 |
| `tarball.test.ts`（没跑） | 2 | – | – | – | – |

- **说明**：
  - 2 个 todo 是 `test/known-by-design.test.ts` 的 R8a、R8b，这是内核自带的两个“已知、按设计”测试。它们故意断言一个已知限制：一批里新装的插件是逐个激活的，调用可能看到只装了一半。这两个测试按设计会失败，和 macOS、Node 26 无关。
  - 总数 232 与规格 `docs/kernel-spec.md` 第 16 节一致。没有失败，也就不存在 macOS 或 Node 26 的兼容问题。
  - 进程内的 218 个连跑 3 次，结果相同；起子进程的那批只跑了 1 次。
  - 用 `tsc --noEmit` 检查 src，没有报错。
  - 体量：测试 K11（检查内核不生成代码、并打印体量的那个）打印出 4 个文件共 1,608 行（用 TypeScript 打印器规范化后）、1,118 行（原始非空非注释行）。
  - **没跑变异测试**：运行器 `scripts/mutate.mjs`（226 行）不在内核包里，它依赖 git 和整个工作区，要移植才能跑。
  - **没细读的材料**：`docs/plugin-api.md` 只看了目录；`00-synthesis.md` 读到第 328 行；`wheels/*.md` 只读了 hookable 和 cordis 两篇的结论部分，其余结论都用一手来源重新核实过。

### 1.2 针对 feishu-cc 的探针

脚本在 `/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/probes/`，都在拷贝上跑 [跑测试]。

| # | 测什么 | 结果 | 对 feishu-cc 意味着什么 |
|---|---|---|---|
| 1 | 先改“空闲提醒”插件的配置；再改“长连接”插件的非凭据配置；最后换 App ID | 第一次长连接不动；第二次新一代收养了旧连接，没有重开；第三次新开 1 条，旧的排空后关闭 | “热更新不断长连接”能做到。前提是宿主只重载配置变了的插件，并且连接放在 `ctx.resource` 里 |
| 2 | 会话级的计时状态放闭包，还是放 `ctx.resource` | 重载配置后，闭包里的丢了，resource 里的还在 | 要跨配置重载保留的状态必须放 resource |
| 3 | 子进程（如 `caffeinate`）已被新一代收养，但当初挂在旧一代的 `ctx.signal` 上 | 重载配置后子进程被杀 | 被收养的子进程只能交给 resource 的 close 回收，不能绑 `ctx.signal` |
| 4 | 某插件 setup 里起的定时器抛错，这时 `use()` 还没结束，故障处理直接调 `kernel.disable()` | 报 REENTRANT（生命周期操作重入），坏插件照跑。改成在启动时取一个 `AsyncLocalStorage.snapshot()`，经它调用就成功 | 定时器继承了 `use()` 的异步上下文。宿主的故障队列和配置队列必须跑在自己的上下文里；dreamux 的 `packages/dreamux/src/loader.ts` 中 `Driver.enqueue` 就是这么做的 |
| 5 | 一次重载里，在跑的 A 持有长连接且换了 App ID，之前失败过的 B 拿到新配置后仍然失败 | 一批 `use([A', B'])`：报 ACTIVATION_FAILED（激活失败），但 A 已换上新配置并重连。先单独 `use([B'])` 再 `use([A'])`：B 失败时 A 没动；A 失败时只需 `disable(B)`。全程 0 次重连 | “全部通过才生效”只有在一批全是在跑插件的升级时，才由内核保证。混在一起的批次要宿主按“先装、再升级、最后停用”排序，失败时只需停用刚装上的 |
| 6 | 提供服务的插件被停用后，使用方去调这个服务 | 报 HANDLER，`culprit`（被认定的肇事插件）是**使用方**；两边在 `explain()` 里的 errors 计数都是 0 | 熔断要是按 `culprit` 计数，提供方一停，使用方也会被连带停掉。应该按 errors 计数，或者跳过 INACTIVE 这类错误 |
| 7 | notify 钩子上挂一个永不返回的处理函数 | 带超时：调用报 TIMEOUT，排在它后面的插件收不到事件；换成 parallel：其他插件照常收到；不带超时：调用一直挂着 | 观察型事件用 parallel 加超时，宿主不 await |
| 8 | 两个插件挂同一个斜杠命令名 | 不报错，按排名靠前的那个生效，`keys()` 只列一次 | 命令重名会悄悄吞掉一个，宿主要在加载后自查 |
| 9 | `config` 里放一个 Date | 报 INVALID | 有的 YAML 解析器会把没加引号的日期解析成 Date（js-yaml 默认如此）[推断]，这样会被拒。传给内核的应该是校验后的规范化对象 |
| 10 | 12 个插件，在会话作用域上调一次钩子 | waterfall 约 7.2 µs，notify 约 5.9 µs | 流式输出这类高频事件不构成瓶颈 |
| 11 | Node 26 加载 `node_modules` 里的 .ts 文件 | 报 ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING | 从源码目录直接跑 .ts 没问题；做成 npm 包安装就得先编译（内核已支持 `tsc -b`） |

对应代码 [读代码]，都在 `src/runtime.ts`，`orderTaps` 除外：

- 探针 3：`Runtime.release` 回收旧 fragment 时中断它的 signal。
- 探针 4：`Runtime.exclusive`。
- 探针 5：`Runtime.use` 先提交升级，再写入不在跑的成员；`Runtime.statuses` 随后报 ACTIVATION_FAILED。
- 探针 6：`Runtime.invokeService` 报 INACTIVE 时记的是使用方；`Runtime.attribute` 对内核自己的错误不计数。
- 探针 7：`Runtime.dispatch` 在调用被中断后直接抛出，notify 循环随之停止。
- 探针 8：`Runtime.tapsFor` 加 `src/order.ts` 的 `orderTaps`。
- 探针 9：`Runtime.validate` 用 `isJSON` 检查 `config`。

## 2. 内核对 7 条需求的覆盖（A 的底子）

1. **加载和顺序**：内核本身不加载代码，那是宿主的事。顺序完全来自声明：按 `deps`、`after`、`before` 做拓扑排序，同级按名字排，有环就报 CYCLE（`src/order.ts` 的 `computeOrder`）。按目录加载内置插件，要宿主写约 30 行。[读代码]
2. **配置**：
   - `config` 字段只用来展示。重配的做法是：用新配置造一个同名、同版本的插件对象，再 `use()`。内核先在所有已打开的作用域里把新一代建好，然后同步一步切过去，旧一代排空后回收。任何一处失败就整批回滚，旧一代照常运行（`src/runtime.ts` 的 `Runtime.swap`、`Runtime.commit`、`Runtime.retire`）。[读代码][跑测试]
   - 逐段校验靠宿主调用每个插件的工厂函数，内核不管。
   - 限制见探针 5。
3. **扩展点**：
   - 5 种钩子：notify（依次执行，只观察）、parallel（并发执行，只观察）、waterfall（依次改写）、first（第一个返回结果的生效，可当否决或分派）、collect（收集各家结果）。
   - `{ keyed: true }` 按名字分派，`ctx.keys()` 能列出所有名字，可以用来做 /help。
   - 服务：`service<T>(id, {方法: true})` 声明，`ctx.use()` 取用，每次调用都现找当前的提供方（`src/api.ts` 的 `hook`、`service`；`src/runtime.ts` 的 `Runtime.dispatch`、`Runtime.facade`）。[读代码]
   - 否决没有专门的钩子种类：用 waterfall 返回带取消标记的对象，或者用 first 返回决定。
   - 限制见探针 7、8。
4. **故障**：
   - 调用内：report 策略的钩子出错时只报给 `onError`，其余插件照跑。错误每经过一层就包一层，`culprit` 指向最内层出错的插件。setup 失败只让这个插件进入 failed 状态（`src/api.ts` 的 `KernelError`；`src/runtime.ts` 的 `Runtime.attribute`、`Runtime.evaluate`）。[读代码]
   - 内核没有的：出错后自动停用、定时重试，以及对未捕获异常的进程级处理。这些在 dreamux 的 L1 里：`packages/dreamux/src/fault.ts` 的 `FaultBoundary` 按栈帧落在哪个插件目录认人，停用该插件，60 秒后重建一次，1 小时内再犯就一直停着。[读代码][读文档 `docs/design.md` 第 10 节]
   - macOS 上的两个缺口：
     - 认不出肇事插件时，`FaultBoundary.onUncaught` 会调 `die` 让进程以 1 退出，交给服务管理器拉起。dreamux 只做了 systemd，launchd 被列为推迟（`docs/design.md` 第 15 节），所以在 macOS 上没人负责把桥接程序拉起来。
     - setup 失败的插件（failed）内核不会重试，`fault.ts` 也不会。
     - 这两项都要宿主补上（第 5 节）。[读代码][读文档]
5. **生命周期**：
   - 回收手段：fragment（一个插件在一个作用域里登记的全部东西）的 `dispose(reason)`、`ctx.resource` 的 close，回收时 `ctx.signal` 会被中断。
   - 都有时限：setup 10 秒，dispose 5 秒，排空 5 秒。回收前先等在途调用结束（`src/runtime.ts` 的 `KernelOptions`、`Runtime.release`）。[读代码]
   - 定时器和子进程不会自动追踪，插件要自己把它们挂到 dispose、close 或 signal 上（规格第 15.1 节第 7 条）。
6. **类型**：
   - 钩子句柄带参数和返回值类型，处理函数的类型按钩子种类推断。
   - `ctx.call` 只接受本插件发布的钩子，`ctx.use` 只接受声明过的服务；写错时报错信息直接点名缺了什么（`NotInPublishes`、`NotInDeps`）。
   - 类型测试本机通过 [跑测试]。
   - 缺口：resource 的 `previous` 要手写类型；结构相同的两个发布钩子在类型上可以互换，但运行时会拦下。
7. **体量**：
   - `runtime.ts` 一个文件近千行，很多行超过 160 字符。
   - 写插件要懂约 11 组概念、约 60 个名字（dreamux 自己的极简评审 `.scratch/plugin-redesign/assets/l0-kernel/reviews/minimalism-critic.md` 的统计）。[读文档]
   - 运行时依赖只有 semver（ISC 许可，自身无依赖）。[一手来源]

## 3. 打分

口径：0 不满足 / 1 大部分要自己写 / 2 基本满足，但有已知缺口 / 3 满足。打分是端到端的，按“方案本身 + 它需要的宿主层”算，宿主层清单见第 5 节。C1 指“hookable 或 tapable 负责执行钩子，其余自写”；C2 指“整套用 cordis”。

| 需求 | A | B | C1 | C2 | D |
|---|---|---|---|---|---|
| 1 按目录加载、依赖和顺序 | 3：声明式拓扑排序 + 环检测，加载器约 30 行 | 3：同 A | 1：tapable 只有单个钩子上的 `stage`、`before`，hookable 没有排序 | 2：有 inject 门控，但顺序随激活先后变，重启后会漂移 [读文档] | 3：可照抄 `computeOrder` |
| 2 分段校验、全过才生效、不断长连接 | 3：升级整批原子、失败回滚、收养连接；混合批次靠宿主排序（探针 1、5） | 3：同 A | 1：全部自写 | 1：`update` 默认重启该插件，没有整批原子提交 | 2：先全部校验再逐个应用，失败尽力回退，没有原子提交 |
| 3 观察、拦截改写否决、按名分派、服务 | 3：5 种钩子 + 按键分派 + 服务；重名要宿主自查 | 3：同 A | 1：hookable 的回调只能返回 void；tapable 没有服务，API 形状用户否过 | 1：事件一个出错就中断后续，没有 collect，没有“只有拥有者能触发” [读文档] | 3：照抄语义 |
| 4 认出肇事插件、停用、稍后重试 | 3：调用内的隔离和归因是现成的；宿主层要补上移植的 `fault.ts`、熔断、launchd 拉起和激活失败重试，缺这些就只算 1 | 3：同 A | 2：全部自写 | 2：apply 失败会回滚，但事件出错带不出插件名 [读文档] | 2：自写；没有排空，停用会在调用进行中回收资源 |
| 5 定时器、子进程、连接都能回收 | 3：dispose、resource、signal、排空、时限 | 3：同 A | 1：hookable 有注销函数，tapable 注册后卸不掉；两者都不管资源 | 3：effect 可撤销，可嵌套 | 2：dispose + signal，停用时不等在途调用 |
| 6 类型完整、契约清楚 | 3 | 3 | 2：hookable 返回值类型丢失 | 2：Proxy 实现的 ctx，靠声明合并补类型 | 2：可抄 `api.ts` 的类型 |
| 7 体量与单人维护相称 | 1：约 1.1 千行高密度代码，约 60 个概念名，部分功能用不上 | 1：同 A，还多一个分叉要维护 | 2：库加上与 D 相当的胶水，要懂两套模型 | 0：API 未稳定 | 3：约 450–600 行，概念少 |
| 合计 | 19 | 19 | 10 | 11 | 17 |

| 维度 | A | B | C1 | C2 | D |
|---|---|---|---|---|---|
| 复杂度 | 内核原样不读；宿主层约 400 行 | 同 A，再加内核改动 | 胶水约 400–550 行，与 D 相当 [推断] | 钩子层要重建 | 内核约 450–600 行 + 宿主层 [推断] |
| 维护风险 | 低：不改就不用维护，风险集中在宿主层规则 | 中：与 dreamux-next 分叉，改动处的变异用例失效 | 中高：tapable 卸不掉，需要重建钩子对象 | 高：API 随时会变 | 中：新代码可能重踩 dreamux 评审已经踩过的坑，例如回收时不等在途调用、setup 卡住拖住全局（`judgements/correctness.md`） |
| 测试资产 | 230 个直接能跑，变异用例仍然适用 | 改动处要补测 | 只有库自身的测试 | 同左 | 从零写，约 1–1.5 千行 [推断] |
| macOS / Node 26 | 本机全部通过 [跑测试]；进程级拉起要自己补 launchd | 同 A | 4 个库都能在 Node 26.13 加载并跑通一次调用 [跑测试] | 同左 | 不涉及平台相关代码 [推断] |
| 许可证 | MIT（仓库 LICENSE，版权人 YisenFE，即你本人），semver 是 ISC | 同 A | MIT | MIT | 自有 |

### 3.1 npm 候选的一手核实

| 库 | 版本 / 最近发布 | 许可 / 运行时依赖 | 关键事实 |
|---|---|---|---|
| hookable | 6.1.2 / 2026-09-17 | MIT / 无 | `src/types.ts` 的 `HookCallback` 只能返回 void；串行调用丢弃返回值（我的探针拿到 null）；只按注册顺序执行（`src/hookable.ts` 用 `push`）；要求返回值、排序、链式调用的 issue #87、#98、#104、#111 仍未关闭 [一手来源][跑测试] |
| tapable | 2.3.6 / 2026-12-05 | MIT / 无 | `lib/Hook.js` 只有 `tap`/`tapAsync`/`tapPromise`/`intercept`/`withOptions`/`isUsed`，没有卸载方法；`lib/HookCodeFactory.js` 用 `new Function` 生成代码；2.3.1 改成“忽略非法 `before`”，同一天 2.3.2 就撤回了 [一手来源] |
| avvio | 9.3.1 / 2026-10-10 | MIT / `@fastify/error`、`fastq` | 只有整体 `close()`，没有单个插件的卸载或重载（README 的 API 列表；我的探针确认没有 unload）；没有钩子，也没有服务 [一手来源][跑测试] |
| cordis | 4.0.0-rc.14 / 2026-11-25 | MIT / `cosmokit`、`@standard-schema/spec` | README：“The API is not yet stable and may change without notice”；4.0 从 2024-11-11 的 alpha.0 起一直是预发布，最后一个正式版 3.18.1 发于 2024-09；`packages/core/src/fiber.ts` 的 `Fiber._updateActive` 注明默认会重启这一插件，我的探针看到 apply → dispose → apply [一手来源][跑测试] |
| @modern-js/plugin | 3.15.0 / 2026-12-03 | MIT / 依赖 `@rsbuild/core` 2.3.4 | 会带上 `@rspack/core`，它在 darwin-arm64 上的原生库约 42.5 MB，光这一条依赖链就约 49 MB [一手来源] |
| Rollup PluginDriver | rollup 4.70.0 | MIT | 不单独导出：`exports` 只有主入口和 `parseAst`、`getLogFilter`、`loadConfigFile`，要用只能 fork [一手来源] |
| @hapi/topo | 6.0.2 | BSD-3-Clause / `@hapi/hoek` | 只解决排序这一项；hapi 的插件随服务器启动一次注册，之后不能卸载 [一手来源][读文档] |

## 4. B 的候选修改，逐条

| # | 改什么 | 为什么 | 改在内核 | 改在宿主 | 结论 |
|---|---|---|---|---|---|
| 1 | 故障处理调 `disable()` 时报 REENTRANT（**内核带来的**） | 探针 4：坏插件停不掉 | `src/runtime.ts` 的 `Runtime.exclusive` 区分“处理函数里同步发起”和“它起的定时器发起”：用 AsyncLocalStorage 区分不了，要改调用约定，约 20 行，还要重测生命周期队列 | 队列跑在自己的 `AsyncResource` 里，约 3 行（同 dreamux 的 `Driver.enqueue`） | 放宿主 |
| 2 | 混合批次不是全有或全无（**内核带来的**） | 探针 5 | 让新装的成员和升级一起提交。dreamux 已否决过：新装插件的 setup 可能要用它所依赖的插件提供的服务（规格第 17.2 节）；约 50–100 行 | 先装后升级，失败时补偿 `disable`，约 15 行 | 放宿主 |
| 3 | 提供方不在时，服务错误记在使用方头上（**内核带来的**） | 探针 6：按 `culprit` 熔断会连带停掉使用方 | `src/runtime.ts` 的 `Runtime.invokeService` 改归因，约 3 行，但会改变已有归因测试的语义 | 熔断按 `explain()` 的 errors 计数，或跳过 INACTIVE/STALE/SCOPE_CLOSED，约 5 行 | 放宿主 |
| 4 | 按名分派的钩子出现重名时报错 | 探针 8 | 给钩子加 `unique` 选项并在 `Runtime.validate` 里检查，约 20 行；但作用域里登记的名字要到打开作用域时才出现，校验时看不全 | 每次 `use()` 后扫一遍 `explain().taps`，约 10 行 | 放宿主 |
| 5 | 同一个插件反复出错就自动停用（熔断） | report 策略的错误只计数、不处理（`Rec.errors`） | 停用策略要定时器和重试，属于策略而不是机制 | 约 30 行 | 放宿主 |
| 6 | 钩子调用的默认超时 | 探针 7：没有超时就会一直挂着 | 0 行 | 宿主调用时用 `handle.with({ timeout })` | 放宿主 |
| 7 | 进程级故障边界 | 插件定时器里抛的错会让进程退出 | 不属于内核 | 移植 `fault.ts`（170 行）。按目录认人要求插件不打包成一个文件（`docs/design.md` 第 10.4 节） | 放宿主 |
| 8 | `config` 只接受纯 JSON | 探针 9 | 0 行 | 传规范化后的对象，或者不传 | 放宿主 |
| 9 | 删掉用不上的第三方功能：版本范围、`conflicts`、拒绝降级、错误品牌 | 让内核更贴合需求 7 | 删约 60–80 行，去掉 semver 依赖 | – | 不做：要改约 17 个测试、约 39 个变异用例，运行时零收益 |

表中行数都是估计 [推断]。结论：B 的每一项都能在宿主层做成同样的效果，代价更小，所以 **B 等同于 A，选 A**。

## 5. 落地清单（A + 宿主层）

1. **拷什么**：
   - 拷：`src/` 4 个文件、`test/`（5,327 行，删掉 `tarball.test.ts`）、`docs/kernel-spec.md`、`mutations.mjs`、`survivors.json`（后两个等移植了 `scripts/mutate.mjs` 再用）、`package.json`、`tsconfig.json`。
   - 补：根工作区的 typescript 和 @types/node，以及 `tsconfig.base.json`。kernel-eval 就是能跑通的最小布局。
2. **宿主层**（共约 400 行）[推断]：

| 模块 | 内容 | 约多少行 | 是否内核带来的 |
|---|---|---:|---|
| 加载器 | 读内置插件目录，import 每个插件的工厂函数 | 30 | 否 |
| 配置驱动 | 解析 YAML；逐段调工厂校验，全部通过才进入下一步；只重载变了的段；先装、再升级、最后停用，失败时补偿；写回文件；整个队列跑在自己的 `AsyncResource` 里 | 150 | 排序和补偿、独立上下文是 |
| 故障边界 | 移植 `fault.ts` 的按目录认人、停用、60 秒后重试、1 小时内再犯就一直停 | 120 | 经独立上下文调用是 |
| 熔断与激活失败 | 按 errors 计数，跳过 INACTIVE 一类错误；setup 失败（failed）的插件也走同一条“停用后重试”的路 | 40 | 跳过规则是 |
| launchd 常驻 | 用户级 LaunchAgent，设 KeepAlive，让以 1 退出后能被拉起 | 20 | 否 |
| 加载后自查 | 按名分派的钩子有没有重名 | 10 | 否 |
| 宿主钩子调用约定 | 观察型事件用 parallel 加超时、不 await；改写型钩子带超时 | 20 | 否 |

3. **插件作者规则**（写进 feishu-cc 的插件文档）。标“代际切换带来的”几条，是选 A 才有的额外负担：
   - setup 不要等网络。setup 超过 10 秒就算激活失败。
   - 代际切换带来的：等用户点卡片这种长时间等待，不要写成一次钩子调用，因为重载时排空 5 秒后会把它中断；应该存成作用域里的状态，等后续事件到来再处理。
   - 代际切换带来的：要跨配置重载保留的状态放 `ctx.resource`。
   - 代际切换带来的：被收养的子进程不要绑 `ctx.signal`。
   - 按名分派的处理函数要返回值，表示“我处理了”。

## 6. 共享数据归核心还是归插件

这里的共享数据指会话登记、话题绑定、同步进度、去重表。

| 方案 | 归核心 | 归插件 |
|---|---|---|
| A / B | 很好。会话就是内核的作用域，只有宿主能开关（作用域种类只能由宿主用 `defineHost` 声明，`ctx` 上也没有打开作用域的方法）。核心可以做成一个宿主装的“能力插件”提供服务（规格第 3.8 节），插件只能调核心开放的动作，钩子也只有拥有者能触发。这正是“数据收紧、动作放开”（dreamux-next 后来的反思：核心数据只有主人能改，插件只能调主人开放的动作） | 能做到：拥有者用 `publishes` 发布钩子、用 `provides` 提供服务、用 resource 存状态。但有三点：它开不了会话作用域，得请宿主代开；被故障边界停用时 resource 会被关闭，依赖它的插件拿到 INACTIVE（探针 6），所以数据必须落盘；熔断不能把使用方算成肇事者 |
| C1 | 只能靠约定：拥有者私有一个实例，只把 `hook` 交出去 | 同左，没有强制 |
| C2 | 可以，用根上下文的服务 | 用法顺手，但提供方离开 ACTIVE 时依赖方会收到通知（`Fiber._unload` 的注释）[一手来源]；连带重启的实验结果来自 dreamux 的 cordis 评估 [读文档] |
| D | 最简单：数据放宿主，插件拿到一个动作门面 | 要自己实现服务和依赖顺序 |

## 7. 复现

- 测试（在 `/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval/packages/kernel` 下）：进程内批次 `node --conditions=dreamux-source --test --test-skip-pattern=R11e <除 tarball、types、x-leak 外的测试文件>`；子进程批次跑 `test/types.test.ts`、`test/x-leak.test.ts`，以及 `--test-name-pattern=R11e test/rv-controls.test.ts`。
- 输出在 `/private/tmp/claude-501/s/647837354025/scratchpad/kernel-eval-out/`（`pass1.txt`、`pass2a.txt`、`pass2b.txt`、`probes.txt`、`probe-fault-reentrant.txt`、`probe-reload-blame-hang.txt`、`c-libs-load.txt`）。
- 这些都在会话临时目录里，重启后可能被清掉；本文已记下全部数字。

## 8. 建议与待你定

**建议：选 A。** 内核源码原样拷贝，再按第 5 节补上宿主层。下面三项需要你定。

1. **共享数据归属**
   - 你会看到的差别：假设去重表归“同步”插件，这个插件出错被自动停用的那 60 秒里，飞书发来的话要么进不了会话，要么失去去重保护。会话是跳过权限确认的模式，同一句话进去两次，同一条指令就执行两遍。归核心就不受插件停用影响。
   - 选项：(a) 四样全归核心，插件只能调核心开放的动作，比如“绑定话题”；(b) 全归插件，各由一个插件持有，通过服务给别的插件用；(c) 会话登记和话题绑定归核心，同步进度和去重表归同步插件。
   - 推荐 (a)：去重直接关系到指令会不会重复执行；会话本来就是只有宿主能开关的作用域；插件仍能通过钩子观察和改写流程。
   - 不定的后果：接管和同步这两个插件写不了，它们的接口取决于数据放在哪。
2. **内核放在哪**
   - 你会看到的差别：仓库里多一个自带 package.json 和测试的 `packages/kernel`，或者主包下多一个 `src/kernel/`。
   - 选项：(a) 独立工作区包，测试不改就能跑；(b) 放进主包目录，要改 23 个测试文件的导入和 4 处 `dreamux-source` 条件。
   - 推荐 (a)：内核和 dreamux-next 逐字一致，以后同步那边的修复，整个目录覆盖即可。“内置插件放一个包”说的是插件，不受影响。
   - 不定的后果：拷贝这一步做不了。
3. **按 A 落地，还是改走 D**
   - 你会看到的差别：A 会在仓库里多出约 1.1 千行平时不用读的内核和 5 千多行测试，插件按它的写法来（resource、fragment）。D 的内核约 500 行，能一眼读完，但插件要自己实现“原地应用新配置”，测试从零写。
   - 推荐 A 加第 5 节的宿主层：保证和测试都是现成的，多出来的代码平时不用碰。
   - 不定的后果：插件的写法定不下来，第一个插件开不了工。
