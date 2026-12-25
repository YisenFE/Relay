# 插件内核代码质量评审：dreamux-next 的 L0 内核能不能原样采用

- 日期：2026-12-05。对象：用户私有仓库 dreamux-next 的 `packages/kernel`，即 L0（它三层架构里最底层、不认识任何业务词的通用插件内核），克隆提交 `65b2298`。下文代码路径相对 `packages/kernel`，写“文件 + 符号”。
- 文中“spec”指内核包里的 `docs/kernel-spec.md`（1,506 行的规格文档）。评审三项：代码风格、架构、测试质量。严重程度四档：阻断（不能采用）、重要（采用前应修）、次要（方便时修）、挑剔（可以不修）。
- 来源标记：[读代码] [跑工具]（本机 macOS + Node 26.13.0 实际运行，含我写的度量脚本和探针）[读文档] [推断]。
- 没改评估副本的 src。原始克隆只读过文件，唯一在里面执行过的命令是收尾时一次只读的 `git status`，用来确认它没被改动。修复只在另一份试验副本里做过（第 6 节）。收尾核对结果：评估副本的 src、test 与克隆逐字节一致，克隆的 `git status` 干净。
- eslint 没法离线装（本机 npm 缓存里没有），我从公开 npm 源把它装进 scratchpad 里的独立沙箱，在本地运行；没有把任何代码发往外部。
- [plugin-kernel-evaluation.md](plugin-kernel-evaluation.md) 只用来定位。它评估功能是否匹配，本文评估代码质量。**本文修订了它第 0 节第 1 条“4 个源文件一字不改”的结论**：内核有 3 处值得修的缺陷，见第 2 节。

## 0. 结论

**裁决：b，即“采用，但要先做列出的改动”。** 具体是 3 处内核修复（试验副本里合计 +18/−2 行）和 4 条宿主层约定。没有阻断项。下面按用户的条件分开回答。

1. **架构：够 solid。** 对外接口小，能力多：作者面对 7 个值导出和 `ctx` 的 6 个成员，换来分代热替换、原子提交、在途调用排空（drain）、resource 按身份交接和错误归因。`api.ts` 不持有状态，`order.ts` 是纯函数。核心状态机的关键不变量有显式守卫。弱点是 `runtime.ts` 的一个类承担约 7 类职责，其中约 200 行本可以拆出去。[读代码]
2. **代码风格：算不上优秀，但不影响正确性。** 代码写得很密：runtime.ts 有 135 行超过 120 字符，最长 249。插件声明在运行时一直按 `any` 处理，runtime.ts 的类型覆盖率是 93.7%。`Runtime.validate` 的圈复杂度是 50。注释质量高，错误模型统一。我不建议在副本里改风格，原因有二：330 个变异用例按源码原文定位，一改就整体失效；以后也没法直接同步上游的修复。[跑工具][推断]
3. **测试：强，但有盲区。** 232 个测试全部通过公开入口调用内核。330 个变异由一个没写这份代码的代理独立编写 [读文档]，杀死 320 个；存活的 10 个，理由大多站得住。尽管如此，我仍找到 3 个缺陷（1 个重要、2 个次要），其中 2 个落在测试没覆盖的组合场景里。[跑工具]
4. 3 处修复都在试验副本里做过：原有 232 个测试全过，新增 6 个回归测试也通过，全部 330 个变异重跑结果见第 6 节。重要的那个缺陷有一种变体（父作用域关闭时，它下面正有子作用域在打开）试验补丁没覆盖，要靠宿主层约定绕开。最好先修在 dreamux-next，再把修好的版本原样拷过来（第 7 节第 1 项）。[跑工具]

## 1. 取证数据

| 检查 | 结果 | 说明 |
|---|---|---|
| `tsc --noEmit`，用仓库的 strict 配置 | 0 错 | [跑工具] |
| 再开 5 个更严的编译选项 | `noUncheckedIndexedAccess` 11、`exactOptionalPropertyTypes` 17、`noImplicitReturns` 5、`noPropertyAccessFromIndexSignature` 32、`isolatedDeclarations` 0 | 大多是机械性的，真问题只有 `Ordered.group` 一处（3.6） |
| 仓库自己的 eslint | 0 错 | 对内核只生效 4 条语法规则（禁止同步 IO、eslint-disable 必须写理由），所以这个 0 说明不了多少 |
| 外部标尺：typescript-eslint 的 `strictTypeChecked` 和 `stylisticTypeChecked`，加复杂度规则（仓库没采用） | 485 条。行长 163，由 any 派生的 `no-unsafe-*` 128，`no-explicit-any` 37，一行多语句 35，非空断言 21，复杂度 14 | 只作参照。16 条 `no-unnecessary-condition` 多是误报：要么是给无类型调用方的防御性 `?.`，要么是 TS 收窄没算到 await 期间状态会变 |
| 函数度量：78 个方法和具名函数 | 中位数 7 行、圈复杂度 3、嵌套 1。离群：`Runtime.validate` 51 行/复杂度 50，`Runtime.absorb` 42 行/33/嵌套 7，`computeOrder` 22，`Runtime.open` 17/嵌套 6，`Runtime.unmet` 17 | 用编译器 AST 统计 |
| 类型逃逸 | `any` 37 个：api.ts 17 个几乎都在泛型默认值里，可以接受；runtime.ts 17 个在值层面。`as` 30，`!` 21，`as unknown as` 1，用 `Object.assign` 改状态 8 处，`@ts-ignore` 和 eslint-disable 都是 0 | |
| 类型覆盖率（标识符推断成 any 的比例） | api.ts 98.6%，order.ts 98.8%，runtime.ts 93.7%：284 个 any，集中在 `absorb` 56、`validate` 39、`explain` 39、`addTaps` 28 | |
| 测试 | 顺序跑：232 个，230 过，0 失败，2 个 todo（R8a、R8b，内核自带的“已知、按设计会失败”的测试）。16 份并发重负载：计时类测试 0 失败，R11e（反复热重载时测内存不涨）的堆增长阈值 2 MB 超了 1 次 | 负载下 tarball 测试（把包打成 tgz、装进空项目再跑的测试）也失败过，原因是 16 份同时在一个目录里 `npm pack`，是我的测法造成的，不计 |

## 2. 缺陷（都用探针复现过）

### 2.1 晚建成的片段，回收不在账上 · 重要 · `src/runtime.ts` 的 `Runtime.attach`、`Runtime.open`

- **触发条件**：某个作用域正在打开，插件的作用域处理函数还没返回。这时发生下列任一情况：该插件被 `disable`/`remove`；升级被回滚；`root.close()`；或者这个作用域的父作用域被关闭。片段（fragment，一个插件版本在一个作用域里注册的东西）要等处理函数返回才建成，在此之前它不在任何账上。建成后，前三种情况由 `Runtime.attach` 用 `void this.release(...)` 直接回收，既不进 `jobs`，也不进按插件名记录的 `draining`；父作用域关闭的情况由 `Runtime.open` 在下一轮检查时交给 `retire()`，但那时父作用域的片段早已回收完。[读代码]
- **后果**（探针复现）[跑工具]：
  - `kernel.settled()` 在这个片段的 `dispose` 跑完之前就返回了。spec 第 3.5 节写的是：`settled()` 要等“每个后台退役（drain 和 dispose）”结束，“测试和关停时用它”。如果关停时恰好有消息正在打开作用域，`root.close(); await settled(); process.exit()` 会把这次 dispose 截断，作用域里持有的子进程或文件可能没被收拾。
  - 父作用域关闭的情况下，子片段晚于父片段 dispose，不符合 spec 第 6 节“最深的先 dispose”。对 feishu-cc 来说，这可能是最常见的一种：会话关闭时，恰好有一条消息的作用域正在打开。
  - `disable` 后紧接 `enable`：旧一代的片段还没释放“端口”，新一代的处理函数就已经跑起来，两边同时持有。G15 是 spec 的一条保证：按名字重新激活之前，先等上一代退役完。它对已经登记的退役确实等了，所以这里是 G15 没覆盖到的边角，不是整条保证失效。
- **建议**，按把握程度分两步：
  - 第一步，机械修改（+2/−1）：`Runtime.attach` 里的晚建成片段改走 `Runtime.retire([f], [], …)`。这样片段一旦建成，`settled()` 和按名字的等待就能看到它。但如果 `settled()` 或 `enable()` 在构建还没结束时就被调用，仍会提前返回（探针确认）。
  - 第二步，试验补丁（约 9 行助手函数加 4 个调用点），补上“构建还在进行”这段窗口：`holdBuilds(g)`，在一代退出 live（正在服务）或 staging（已暂存、尚未提交）状态的 4 个地方（`Runtime.commit`、`Runtime.disable`、`Runtime.close` 关根作用域时、`Runtime.discard`），把它还在进行的构建登记进 `jobs` 和 `draining`。它引入了一种新的等待：`enable`/`use` 要等旧一代还在跑的作用域处理函数结束，最长等 `setupTimeoutMs`。测试全过，但这需要上游认可，并写进 spec 第 15.1 节的已知限制。
  - 两步都**不覆盖**父作用域关闭的变体：插件代在那时仍是 live，`holdBuilds` 不会触发。上游要修，得让 `Runtime.close` 记下并等待它下面正在打开的子作用域。这改动更大，我没有试。在那之前靠宿主层约定绕开（第 6 节第 1 条）。
- **测试和变异**：原有 232 个测试全过。新增 4 个回归测试：只做第一步时，调用发生在打开结束之后的 3 个能通过；加上第二步，调用发生在构建进行中的第 4 个也通过，原来的探针随之翻转。变异方面，`F-attach-reason`（检验晚建成片段按什么原因回收的变异）的定位原文没了，要按新代码改写，改写后被杀死；另有 9 个变异的原文旁边插了新行，逐个跑过，仍被杀死。值得同步回 dreamux-next。[跑工具]

### 2.2 依赖图有环时，命名环路的代码自己崩溃 · 次要 · `src/order.ts` 的 `computeOrder`

- **问题**：拓扑排序剩下的节点不只是环上的，还有环下游的依赖方。命名环路时代码沿出边走，走到一个没有剩余出边的下游节点就拿到 `undefined`，接着 `[...out.get(undefined)!]` 抛出 TypeError。[读代码]
- **复现** [跑工具]：执行 `use([{ name: 'x', version: '1.0.0', deps: ['y'] }, { name: 'y', version: '1.0.0', deps: ['x'] }, { name: 'a', version: '1.0.0', deps: ['y'] }])`，拒绝时给出的是 `TypeError: out.get is not a function or its return value is not iterable`，而不是 `CYCLE`（`ordering cycle: x → y → x`），`explain().rejected` 也是空的。校验发生在任何改动之前，所以状态没坏；坏的是错误信息，以及“拒绝要登记”这条约定。
- **建议**：开始走之前，反复剪掉“没有剩余后继”的节点。2 行，不碰原有的行。两个 `O-cycle-*` 变异（检验“有环就拒绝”和“报错点名环路”）的原文不受影响，仍被杀死。加 1 个回归测试。值得同步。

### 2.3 setup 超时之后，晚到片段的 dispose 出错被悄悄吞掉 · 次要 · `src/runtime.ts` 的 `Runtime.build`

- 如果 `setup()` 超过 `setupTimeoutMs`（默认 10 秒）才返回，内核仍会调用它返回的 `dispose`，但出错时被 `.catch(() => undefined)` 吞掉。这和 spec 第 9.3 节的“Nothing fails silently”不符。[读代码][跑工具]
- **建议**：改成交给 `onError`，1 行。`F-late-fragment-not-disposed`（检验晚到片段仍会被 dispose 的变异）的原文不变，仍被杀死。加 1 个回归测试。值得同步。

### 2.4 其他发现，不改内核

表中现象都经探针复现 [跑工具]；严重程度和处理方式是我的判断 [推断]。

| 发现 | 位置 | 严重 | 处理 |
|---|---|---|---|
| 宿主的 `onError` 自己抛异常时，后台退役会产生未处理的 Promise 拒绝，进程以退出码 1 崩溃（探针复现） | `Runtime.release` 里的 `bounded`，以及 `Runtime.retire` | 次要 | 在宿主层给传入的 `onError` 包一层 try/catch。内核默认用的 console.error 不会抛 |
| 不传名字的作用域叫“种类:序号”，而序号和调用 id 共用一个计数器。它可能撞上宿主显式给的数字名，报 `CONFLICT`；名字还会随之前调用了多少次而变 | `Runtime.open`、`Runtime.begin` | 挑剔 | spec 第 3.6 节只说默认名是序号、撞名报 `CONFLICT`，所以不算违背 spec。宿主层约定：永远显式传名字 |
| 冻结快照只冻了一层：`use()` 之后改 `config` 对象，`explain()` 显示的也跟着变 | `src/runtime.ts` 的 `snapshot` | 挑剔 | spec 第 4.1 节“改原对象无效”的说法略夸大。宿主层：每次重载都传新对象 |
| 无类型的输入抛裸 TypeError：`deps: 42`、`root.call(undefined)`；`deps: 'html'` 会被当成 h、t、m、l 四个插件 | `Runtime.validate`、`Runtime.call` | 挑剔 | 只有绕过类型（`as never` 或纯 JS）才会碰到。feishu-cc 的插件用 `host.plugin()` 写，不改 |

## 3. 代码风格

### 3.1 写得太密，部分命名有歧义 · 次要 · 主要在 `src/runtime.ts`

- **数据**：runtime.ts 共 994 行，其中 135 行超过 120 字符，40 行超过 160，12 行超过 200，最长 249；外部标尺统计出 35 处一行写了多条语句。spec 第 14.1 节自己也承认原始行数“flatters the kernel”：用打印器规范化后，runtime.ts 是 1238 行。仓库没有格式化工具，一致性全靠作者手工维持。[跑工具][读文档]
- **代价**：改一行，diff 里看不出改的是哪一段；`Runtime.validate`、`Runtime.explain` 这样的长函数里有大量单字母变量（`d`、`r`、`p`、`c`），接手维护的人读得慢。[推断]
- **命名**：`live` 有三个意思：`Runtime.live()` 是遍历已挂上作用域的生成器，`Rec.live` 是正在跑的那一代，`'live'` 又是代的一个状态值。“kind”也有三个意思：钩子种类、作用域种类，以及 `isKind` 实际检查的 `type` 字段。动词式的方法名则很准确，并且和 spec 用词一致：`ensure`、`build`、`attach`、`take`、`release`、`retire`、`commit`、`discard`。[读代码]
- **建议**：副本里不动。feishu-cc 以后配格式化或 lint 工具时，要把内核目录排除在外，否则一格式化，变异原文和上游补丁就全部失配。

### 3.2 插件声明在运行时一直是 `any` · 次要 · `src/runtime.ts` 的类型 `Def`

- `type Def = AnyPlugin & Record<string, any>`。校验通过以后，运行时仍然直接读原始对象：`def.deps ?? []`、`typeof dep === 'string' ? parseDep(dep) : …` 这类写法在 `Runtime.validate`、`Runtime.unmet`、`Runtime.soft`、`Runtime.explain` 和 `computeOrder` 里各写一遍。字段名写错（比如 `def.optinal`），tsc 发现不了。runtime.ts 的 284 个 any 标识符大多来自这里。[跑工具][读代码]
- 更好的做法是“先解析成类型，再使用”：让 `validate` 产出规范化的声明，把依赖分成“插件名加版本范围”和“服务 id”两种，其余代码只读它。这是上游该做的重构，副本里不做。

### 3.3 两个职责过重的函数 · 次要 · `Runtime.validate`、`Runtime.absorb`

- `Runtime.validate` 一个函数做 13 类检查：名字和版本格式、config、同批重名、降级、对象形状、deps 里写了钩子、依赖项类型、范围语法、范围会不会被打破、发布者唯一、提供者唯一、互斥、环路，51 行，圈复杂度 50。`Runtime.absorb` 同时解析插件对象和片段两种输入，圈复杂度 33，嵌套 7 层。这两个函数恰好也是 any 最集中的地方。[跑工具][读代码]
- 建议在上游拆成“一类检查一个小函数”。如果在副本里拆，会失配形状检查区的 21 个和 validate 区的 26 个变异。

### 3.4 状态迁移分散，部分靠 `Object.assign` · 次要 · `Runtime.close`、`Runtime.commit`、`Runtime.discard`、`Runtime.use`、`Runtime.enable`、`Runtime.disable`

- 代和片段的状态都是字符串联合类型，迁移分散在十来个方法里，其中 8 处用 `Object.assign(rec, {...})` 批量改字段。我验证过：在 `Object.assign` 里把状态值或字段名写错，tsc 不报错，写成普通赋值才会报。没有一个集中的“合法迁移”函数，迁移是否合法靠幂等守卫（`Runtime.take` 只接受 built 状态，`Runtime.release` 只执行一次）和测试来保证。[跑工具][读代码]
- 上游可以加一个断言迁移的辅助函数；副本不动。

### 3.5 做得好的地方

- 注释大多写“为什么”和不变量。例如 `Runtime.swap` 末尾写着“no await between the last check above and this synchronous commit”，`Runtime.retire` 写着为什么要脱离生命周期上下文。源码里只有 9 处引用 spec 编号，大部分注释离开 spec 也能读懂；拷贝时连 spec 一起拷。[读代码]
- 错误模型统一：16 个错误码；每经过一层就包一个新的 `KernelError`，用 `cause` 串成链，`culprit` 指向最内层出错的插件；报错信息具体到该怎么改，比如 `'taps' is a callback: taps: (tap) => [tap(hook, handler)]`。[读代码]
- 没有魔法超时：三个超时都是具名选项，带默认值。[读代码]

### 3.6 挑剔项

- `Ordered.group` 用数字 0、1、2 表示 pre、普通、post，靠注释说明含义；`Runtime.explain` 拿它当下标取 `ORDER`，开更严的编译选项会报错。把类型写成 `0 | 1 | 2` 就行。[读代码][跑工具]
- 2 处多余的断言：`createKernel` 的 `as Kernel<M>`，`Runtime.invokeService` 的 `as Fn`。另有 1 处错误的断言：`Runtime.explain` 里的 `Object.values(members) as AnyHook[]`，成员里其实还有作用域种类，靠紧跟着的 `filter` 补救。[跑工具]
- 可能是死代码 [推断]：
  - `Runtime.ensure` 对同一对（代，作用域）的并发去重。按当前的调用路径，我找不到能触发它的情形；存活变异 `G11-built-twice` 的理由也说，80 次并发打开都没触发过。
  - `src/order.ts` 的 `orderTaps` 的回退路径：`findIndex` 返回 −1 时会默默取最后一个。这只在挂钩约束有环时才会出现，而环在 `use()` 时就已经被拒绝了。
- 测试注释还在描述已删除的机制：`test/rv-hot-reload.test.ts` 里 R4、R7（spec 第 17.1 节记录的两个已修评审发现：remove 后马上 use 不等旧代退役；按名字等待卡住整个队列）的说明提到 `rec.retiring`，spec 第 17.3 节说它已经移除。[读代码][读文档]

## 4. 架构

### 4.1 模块边界；runtime.ts 近 1,000 行放在一个文件里是否合理

- `api.ts` 只放词汇：类型、工厂函数、`KernelError`，没有运行时状态。`order.ts` 是纯函数：插件拓扑排序、调用内的挂钩排序、semver 包装，可以单独测。两者边界清楚。[读代码]
- `runtime.ts` 里的 `Runtime` 一个类有 51 个方法、16 个字段。按作者自己的分区：作用域 78 行，片段 185 行，调用 153 行，服务 53 行，插件生命周期 275 行，自省 53 行。[跑工具]
- **判断**：作用域、片段、代、调用、服务这几块共享同一批私有状态和不变量，约 600 行，放在一起是对的；硬拆只会多出接口，耦合并不会减少。但另外约 200 行和状态机耦合很低，本可以拆成 3 个文件：依赖和版本策略（`Runtime.validate`、`Runtime.unmet`、`Runtime.soft`），形状解析（`Runtime.absorb`、`Runtime.addTaps`），自省（`Runtime.explain`）。纠缠的证据是：`Runtime.validate` 为了复用 `absorb`，伪造了一个片段对象（`as unknown as Frag`）。spec 第 17.2 节列了评审中被拒绝的修改，其中没有讨论过拆分。结论：文件长度可以接受，写法太密比文件太长更伤可读性。[读代码][读文档][推断]

### 4.2 SOLID 逐条

| 原则 | 是否成立 | 不成立的地方和代价 |
|---|---|---|
| 单一职责 | 部分成立 | `Runtime` 同时管策略、解析、状态机和自省（4.1）。代价：最复杂的两个函数和状态机挤在一个类里，改一条校验规则要在 1,000 行里找 |
| 开闭 | 有意不追求 | 加一种钩子要改 6 处：`Kind`、`Returned`、`CallResult`、`defaultPolicy`、`hook`、`Runtime.dispatch`。spec 明确只要 5 种钩子，用 `switch` 是对的 |
| 里氏替换 | 不适用 | 除 `KernelError` 外没有继承 |
| 接口隔离 | 小瑕疵 | setup 和钩子处理函数共用一个 `Ctx` 类型，在钩子处理函数里调 `ctx.resource()` 能通过编译，运行时一定报 INVALID。拆成两种 ctx 要多教作者一个类型；作者选择了少一个概念 |
| 依赖倒置 | 部分成立 | 直接用 `setTimeout`、`Date.now`、`console.error`、`AsyncLocalStorage`，时间没法注入，测试用的是真实计时器。不过 16 份并发重负载下计时类测试 0 失败，实际代价小 |

### 4.3 深模块

- 作者面对的接口：7 个值导出（`hook` 下的 5 个工厂、`service`、`provide`、`scope`、`defineHost`、`KernelError`、`createKernel`），`ctx` 的 6 个成员，`Kernel` 的 7 个成员。换来的能力：分代暂存再同步提交、在途调用排空、resource 按身份交接、所有权检查、错误归因、由声明决定的确定性顺序。示例插件 `test/author/feed.ts` 约 20 行就写出了“连接跨版本复用、每个房间一个订阅、外加计数器”。这是典型的深模块。[读代码]
- 作者大约要学 11 个概念（spec 第 14.3 节）。其中 resource 交接和 `STALE`（通过已回收片段的旧 ctx 调用时报的错）来自热重载本身，属于必要的复杂度。[读文档]

### 4.4 状态管理、并发与不变量

- **代切换**：先暂存，再一次同步提交，旧一代在后台退役：先排空在途调用，超时就中断，然后从最深的作用域开始 dispose。`Runtime.commit` 前后没有 await，所以“一个调用要么只看到旧版、要么只看到新版”是由代码结构保证的。resource 用持有计数（`Cell.holders`）交接，回滚时只放掉暂存方那一份。[读代码]
- **并发**：生命周期操作经一个 Promise 队列串行执行，用 `AsyncLocalStorage` 检测重入。打开作用域不排队，靠“反复重扫，直到一次同步检查发现什么都不缺”来处理并发。[读代码]
- **不变量**：多数有显式守卫：`Runtime.take` 只接受 built，`Runtime.release` 只执行一次，可见性规则集中在 `Runtime.visible` 一处。已知限制在 spec 第 15.1 节如实列出，比如第 17 条讲的是在队列外等待时可能出现的交错。[读代码][读文档]
- 缺口就是 2.1：建成之前的片段不在退役账本上。这也是我唯一能证明“守卫不完整”的地方。[跑工具]

### 4.5 spec 与代码是否一致

- 大体一致：导出数（7 个值、38 个类型）、G1–G15 保证表和测试的对应关系、状态图都对得上。[读文档][读代码]
- 不一致 6 处，都已复现 [跑工具]：
  1. `settled()` 的承诺（2.1）；
  2. G15 的边角（2.1）；
  3. “错误都是 KernelError”（2.2 的 TypeError，以及无类型输入）；
  4. “Nothing fails silently”（2.3）；
  5. “冻结快照，改原对象无效”其实只冻了一层（2.4）；
  6. “最深的先 dispose”在父作用域关闭的交错里不成立（2.1）。

## 5. 测试质量

### 5.1 测的是行为还是实现细节

- 测的是行为。所有测试都经包入口 `@excitedjs/dreamux-kernel` 使用内核：25 处直接导入，其余经测试夹具间接导入，没有一处导入 src 内部文件。断言主要落在调用结果和 `explain()` 上；`explain()` 是公开的自省接口，测试里用了 140 次。另有类型层测试（`test/types/`），用 tsc 验证作者写错时会得到什么报错。[跑工具]
- 例外是 K12：这个测试扫描 src 的文本（含注释），禁止出现 feishu、session、agent、channel、room、turn 等业务词。这是有意的架构约束。对 feishu-cc 的直接影响是：我们在副本里写的补丁和注释都不能出现这些词。第 6 节的修复遵守了这一点，测试通过。[读代码][跑工具]

### 5.2 存活变异逐条（survivors.json：故意改坏代码后测试仍全过、作者认为可以接受的变异）

| 变异 | 作者的理由 | 我的判断 |
|---|---|---|
| `E-SCOPE_CLOSED-open-builds-first` | 只改变两种拒绝的先后顺序 | 成立。另一个可观察的差别是不传名字的作用域会多耗一个序号，spec 对此没有规定 |
| `G11-built-twice` | 80 次并发打开都没触发 | 理由诚实。我推断这段去重当前不可达（3.6）[推断] |
| `F-failed-generation-keeps-building` | 只是白干活 | 基本成立。不只是白干：还会多跑几次插件的处理函数，之后再回滚 |
| `G11-dispose-rank-order` | spec 只规定最深的先 dispose | 事实成立，但应该规定下来：同一深度上，依赖方先于被依赖方 dispose，关停时有用。现在没有测试钉住，将来顺序被弄反也没人会发现 |
| `X7c-commit-no-rank` | 实际等价 | 不是等价，是测不到：升级提交和 `evaluate()` 重算排名之间至少隔一个微任务，这期间开始的调用会用旧排名给新挂钩排序 [读代码][推断]。代码本身没错 |
| `P-tsbuildinfo-published` | 无害 | 成立。与 feishu-cc 无关，我们拷的是源码 |
| `G4-previous-in-new-scope` | 两种结果都正确 | 成立。spec 第 4.6 节写明，升级期间新开的作用域给不给旧值看时机 |
| `F-setup-signal-reason` | spec 没规定中止原因 | 成立：中止发生在同一时刻，只是原因不同 |
| `A-hook-empty-id`、`A-service-empty-id` | spec 没规定 | 成立：spec 确实没写 id 必须非空 |

### 5.3 盲区

- 变异是人手写的，只能检验作者想到的性质。我找到的缺陷正好落在两类组合场景里：
  - 依赖图的形状（环加环的下游）：命名环路的那段循环没有任何变异碰到过。
  - “作用域打开到一半”和生命周期操作的交错：相关的 `F-attach-reason` 只检验回收时给的原因，不检验回收有没有被跟踪。[读代码][推断]
- 堆增长测试 R11e 在极端负载下超阈值 1 次，算轻度不稳定，CI 机器负载高时可能偶发失败。[跑工具]

## 6. 改动清单（按收益排序）

内核那几条都在试验副本里做过：`tsc` 0 错；原有 232 个测试全过，新增 6 个回归测试全过。全部 330 个变异在修复副本上重跑过（`F-attach-reason` 用改写后的版本）：杀死 320 个，存活的正好是 survivors.json 列出的那 10 个，与上游记录的 320/330 相同。起初还多活了一个打包类变异 `P-prepack-no-build`，原因是我的副本里残留着之前构建出的 `dist/`；删掉 `dist/` 后单独重跑，它被杀死。[跑工具]

| # | 改动 | 层 | 规模 | 对测试和变异的影响 | 是否同步回 dreamux-next |
|---|---|---|---|---|---|
| 1 | 宿主层约定：关闭任何作用域之前（包括关停时的根作用域），先停止在它下面开新作用域，并等正在打开的子作用域打开完（2.1） | 宿主 | 约 20 行，记录每个作用域下正在进行的打开 | 无 | 不需要；上游修好 `Runtime.close` 后可以去掉 |
| 2 | 晚建成片段改走 `retire()`（2.1 第一步） | 内核 | +2/−1 | `F-attach-reason` 的原文要改写；新增 3 个测试 | 值得：它违背了 spec 写明的 `settled()` 承诺 |
| 3 | 宿主传给内核的 `onError` 包一层 try/catch（2.4） | 宿主 | 几行 | 无 | 可选。在内核构造函数里包更稳，但会让 `D-onError-default-silent`（检验默认 `onError` 不静默的变异）的原文失配 |
| 4 | `computeOrder` 先剪掉没有后继的剩余节点（2.2） | 内核 | +2 | 没有原文失配；新增 1 个测试 | 值得：真 bug，修复零风险 |
| 5 | 晚到 dispose 的错误交给 `onError`（2.3） | 内核 | 改 1 行 | 没有原文失配；新增 1 个测试 | 值得 |
| 6 | `holdBuilds` 试验补丁（2.1 第二步） | 内核 | +13 | 没有原文失配；新增 1 个测试 | 先请上游评估这种新的等待，认可后再拷 |
| 7 | 加 1 个测试，钉住“同一深度上依赖方先 dispose” | 测试 | 1 个测试 | 会杀死存活变异 `G11-dispose-rank-order`，要把它从 survivors.json 删掉 | 值得，同时写进 spec |
| 8 | 宿主层约定：作用域一律显式传名字；每次重载传新的 config 对象 | 宿主 | 约定 | 无 | 不需要 |

**副本里不要动的**：行密度和命名、`Def` 的 any、拆分 `runtime.ts`、`Object.assign` 式的迁移、把 `validate` 和 `absorb` 拆小。原因是 330 个变异都按源码原文定位，运行器 `scripts/mutate.mjs` 找不到原文就判失败；只要把 runtime.ts 重排一次格式，271 个针对它的变异绝大多数会失效，上游的修复也没法再按补丁同步。要改就在上游改（第 7 节第 2 项）。

## 7. 需要你定的事

1. **内核的修复放在哪里改。**
   - 你会看到什么：如果不修，飞书桥接程序重启、热重载或关闭某个会话时，要是恰好有消息正在建立作用域，那个作用域占用的资源（子进程、文件）可能还没收拾就被丢下，或者新旧两份同时占着。另外，依赖关系写出环时，报错是一句看不懂的 TypeError。
   - 选项：
     - (a) 先在 dreamux-next 修好确定的 3 处（晚建成片段改走 `retire()`、环路命名、晚到 dispose 报错），连同改写那 1 个变异和新增的测试；`holdBuilds` 那个试验补丁请上游评估要不要接受新的等待。然后把修好的 4 个源文件原样拷进 feishu-cc。
     - (b) 只在 feishu-cc 的副本里改。
     - (c) 不改内核，只靠宿主层约定。
   - 推荐 (a)。dreamux-next 是你自己的仓库，修一处两边都受益；feishu-cc 里仍是逐字节相同的拷贝，以后同步就是整文件覆盖，变异目录也只需要维护一份。(b) 会让两边分叉，上游以后每次修复都得手工合并。(c) 能绕开所有“关闭作用域”的情形，但绕不开 `disable` 后马上 `enable` 的情形，环路报错也照旧。**不管选哪项，宿主层都要守“关闭作用域之前，先等它下面正在打开的子作用域打开完”这条约定**，因为父作用域关闭的那种情形目前没有内核补丁。
   - 如果不定：按原计划原样拷贝，上面这些问题留在 feishu-cc 里。

2. **要不要为了“风格最优”重写内核。**
   - 你会看到什么：产品行为不变，变的是以后读和改内核的难度。
   - 选项：
     - (a) 接受现有风格，副本不动；
     - (b) 在 dreamux-next 单独立项重构：统一格式化，拆出策略、解析、自省 3 个文件，引入规范化的声明类型去掉 any，把 `validate` 拆小，同时重写变异目录。
   - 推荐 (a)。现有的风格问题只影响可读性，不影响正确性；feishu-cc 也不打算经常改内核。重构的成本不小：大部分变异要重新定位（只针对 runtime.ts 的就有 271 个），spec 第 14 节的行数要重算；而能证明的缺陷都能用小补丁加宿主层约定处理，用不着重构。如果你坚持“做到最优”，就选 (b)，并且要在 dreamux-next 里做，不要在副本里做。
   - 如果不定：等同于 (a)。

## 8. 复现

脚本都在 scratchpad 里，可能会被清理；需要长期保留请告诉我。2.2 的复现代码已经直接写在正文里。

- 度量脚本：
  - `/private/tmp/claude-501/s/647837354025/scratchpad/review/metrics.mjs`：函数行数、圈复杂度、嵌套深度、超长行；
  - `/private/tmp/claude-501/s/647837354025/scratchpad/review/escapes.mjs`：逐处列出 any、as、!；
  - `/private/tmp/claude-501/s/647837354025/scratchpad/review/typecov.mjs`：类型覆盖率。
- eslint：仓库原配置在 `/private/tmp/claude-501/s/647837354025/scratchpad/review/lint/repo`，外部标尺在 `/private/tmp/claude-501/s/647837354025/scratchpad/review/lint/strict`。
- 探针（断言旧行为，测试通过即证实缺陷存在），用 `node --test` 运行：
  - `/private/tmp/claude-501/s/647837354025/scratchpad/review/probes/review-probes.test.ts`
  - `/private/tmp/claude-501/s/647837354025/scratchpad/review/probes/cycle-probe.test.ts`
  - `/private/tmp/claude-501/s/647837354025/scratchpad/review/probes/onerror-throws.ts`：直接用 node 跑，看退出码。
  - 父作用域关闭的变体：原版 `/private/tmp/claude-501/s/647837354025/scratchpad/review/probes/nested-close.kernel-eval.test.ts`，修复版 `/private/tmp/claude-501/s/647837354025/scratchpad/review/probes/nested-close.fixed.test.ts`（两者都复现）。
- 修复试验：
  - 副本：`/private/tmp/claude-501/s/647837354025/scratchpad/review/fixed`（两步都做），`/private/tmp/claude-501/s/647837354025/scratchpad/review/step1`（只做第一步）；
  - 新增的回归测试：`/private/tmp/claude-501/s/647837354025/scratchpad/review/fixed/packages/kernel/test/review-fixes-2.test.ts`；
  - 差异：`/private/tmp/claude-501/s/647837354025/scratchpad/review/fixes.diff`；
  - 变异原文检查：`/private/tmp/claude-501/s/647837354025/scratchpad/review/check-finds.mjs`；
  - 单独运行指定变异：`/private/tmp/claude-501/s/647837354025/scratchpad/review/run-mutants.mjs`。

## 9. 主会话复核（2026-12-05）

- 第 2 节的探针在原版内核副本上 15 个全部通过，也就是缺陷全部重现；`onerror-throws.ts` 退出码为 1。
- 修复副本相对原版只改了 `src/order.ts`、`src/runtime.ts` 两个文件（+18/−2），新增 1 个测试文件。全部测试 238 个：236 个通过，0 个失败，2 个是自带的已知待办项。新增的 6 个回归测试全部通过。
- 变异测试：分片重跑记录（`shard*.out`）为 319 个杀死、11 个存活。多出来的存活者是 `P-prepack-no-build`，主会话在没有 `dist/` 的副本里单独重跑，结果为杀死。合计 320/330 被杀死，存活名单与 `survivors.json` 的 10 个一致。
- runtime.ts 共 994 行，其中 135 行超过 120 字符，最长 249 字符，与第 1 节一致。
- 修复差异、回归测试和探针已复制到 [kernel-review-artifacts/](kernel-review-artifacts/)，免得临时目录被清理。探针里的 import 仍指向临时目录下的副本，只作留档。
