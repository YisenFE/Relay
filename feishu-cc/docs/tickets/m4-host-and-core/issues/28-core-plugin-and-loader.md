# 28: 能力插件 `core` 和加载器：启动时装上 `core`，加载并激活插件根目录下的插件

Status: resolved
Blocked by: 26, 27

## 做成什么

桥接程序启动时走完第 4、5 步：建内核，装上宿主创建的能力插件 `core`，再从插件根目录加载各插件、一次 `use()` 激活。做完之后能看到：

- 宿主契约模块的雏形：写宿主钩子、作用域种类和核心服务令牌的地方，插件从它导入宿主一侧的契约。本票先放 `core` 的两样东西的令牌，后面的票往里加钩子和服务。
- 状态库加一个迁移，建 `plugin_kv` 表（规格 §4.2 那一行）。
- `core` 先只提供两样：**`transaction(fn)`**（同步；`fn` 里经核心动作和插件存储的写入一起提交，`fn` 抛错就全部回滚，`fn` 返回 Promise 则拒绝执行）和**插件存储**（`plugin_kv` 表）。`core` 不在插件根目录下，不随配置重载换代，读配置时取当前生效的那一份。
- 加载器读插件根目录下的 `*/index.ts`；插件根目录是“启动桥接程序”的入参，正式运行时是桥接程序的 `src/plugins/`，测试指到夹具目录，走同一条加载路径。每个插件导出 `{ sections, factory }`。插件名必须等于目录名。
- 工厂收到按插件名备好的 `{ config, store, log, clock }`：`config` 的键是插件在 `sections` 里声明的段、值是校验过的那一段；`store` 是按插件名绑好命名空间的插件存储（`get`、`set`、`delete`、`list`，同步，值是 JSON，能参加 `transaction`），拿不到别的插件那一份；`log` 已绑好插件名；`clock` 是注入的时钟。
- 按当前配置装各插件（规格 §3.4 启动顺序第 5 步）：`plugins.<名>` 关着的不装；开着的一次 `use()`，内核按依赖顺序激活。`use()` 以 `INVALID` 拒绝时（插件形状错、撞名，整批都没装上）去掉内核点名的那个插件、发宿主提示、剩下的重新提交，直到被接受；被接受之后成败以 `explain()` 里各插件的状态为准，不看 `use()` 抛没抛；`setup()` 失败的各自记 `failed`、发宿主提示，不连累没依赖它的；`inactive` 的等它依赖的插件起来。为每个装上的插件记下“它的对象是拿哪份配置建的”（它读的各段的内容），票 29 的重载按它算要动谁。规格把这一步写成“从空配置做一次重载、只走启动一步”：本票先写这一步，票 29 把它并进重载的同一套代码。
- `feishu-cc status` 列出每个插件的状态和理由（来自 `explain()`）。

示例插件在这里出现：它是桥接程序测试目录里的夹具（不进 `src/plugins/`、不进发布物），读一个配置段，启动时被加载并激活。另备几个夹具插件：依赖别人的、`setup()` 抛错的、名字和目录名不一致的、只写自己存储的。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“What the tools must see”：`factory` 写成具名顶层函数再放进导出对象）。
- 规格 §3.1（宿主契约模块、加载器只管 `src/plugins/*`）、§5.2 表里“加载器”一行（插件名和目录名不一致时这个插件不装、其余照常、发宿主提示）、§3.4“启动顺序”第 4、5 步（第 5 步的 `INVALID` 处理、`failed` 交给故障边界、`inactive` 等依赖）、§5.2“配置驱动”第 2 步“启动”、§4.1 第 2、6 条、§4.2 `plugin_kv` 一行、§4.3 表里“`core` 的事务”和“插件存储”两行和“M4 要实现的动作”的 `transaction(fn)`、§5.1、§5.2 表里“加载器”“宿主契约模块”两行和“工厂收到的东西”、§5.6 的 `core` 一行、§2“宿主契约模块”。
- plan M4 第 2 条第 2 点（`transaction`、插件存储）、第 3 条第 1、6 点。
- 决策票 02（核心是宿主代码、经 `core` 绑成内核服务）、04（工厂的形状）、06（示例插件是夹具）。
- 原型甲（M4 宿主原型实测之一，规格 §3.4 起这样称呼）Q1（服务门面对同步方法同步穿透、`transaction` 套三层能回滚）、Q5（一批新装里一个失败不连累没依赖它的）。内核规格 §3.8（宿主能力插件的写法）。
- 可以参照：内核测试的夹具宿主（`packages/kernel/test/fixture.ts` 的 `host`、`mk`，以及内核测试目录下 `hosts/` 里的几个例子）。

## 在哪里测

brief 的两处接缝：

- **核心**：真的 SQLite 放临时目录。`transaction(fn)`：两次插件存储写入和一次核心表写入在 `fn` 里一起提交；`fn` 抛错全部回滚；`fn` 返回 Promise 被拒绝且什么都没写；经内核服务调用时同步返回、同步抛错（包成 `KernelError`，原错误在 `cause`）。插件存储：读写删列、命名空间隔离、值按 JSON 往返。
- **宿主**：从“启动桥接程序”入口测，插件根目录指到夹具目录，用 `status` 观察。测：示例插件被加载、激活，工厂收到的 `config` 只含它声明的段、`store` 读写的是它自己那份、`log` 写出的 JSON 行带它的名字、`clock` 是传进来的那个；名字和目录名不一致的插件不被装上；`plugins.<名>: false` 的不装；`setup()` 抛错的记 `failed`，没依赖它的照常激活、依赖它的停在 `inactive`；一个形状错的插件让 `use()` 以 `INVALID` 拒绝时，它被去掉、其余重新提交后起来。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 启动后 `explain()` 里有 `core`，`status` 的插件列表里看得到它；`core` 不在插件根目录下。
- [x] 插件经 `ctx.use` 拿到 `core` 的 `transaction`：`fn` 里的插件存储写入和核心表写入一起提交；`fn` 抛错时两者都回滚；`fn` 返回 Promise 时被拒绝、什么都没写。（还没有核心动作：核心表写入在核心接缝上由测试自己的表代替，宿主接缝只验插件存储，见 Comments）
- [x] 示例插件（测试目录里的夹具）启动时被加载并激活，`status` 显示它在跑。
- [x] 工厂收到的 `config` 只有它在 `sections` 里声明的段，形状统一（只读一个段也是以段名为键的对象）；`store` 读写只碰自己插件名下的数据，另一个插件写的同名键读不到；`log` 写出的日志行带插件名；`clock` 是传给“启动桥接程序”的那个。
- [x] 插件名和目录名不一致的插件不被装上，其余插件照常启动，`status` 和日志写明原因并有一条宿主提示（规格 §5.2 表里“加载器”一行）。
- [x] 配置里 `plugins.<名>: false` 的插件启动时不装。
- [x] 一个插件 `setup()` 抛错：它在 `status` 里是 `failed` 并带理由、有一条宿主提示，没依赖它的照常在跑，依赖它的是 `inactive`。
- [x] 一个形状错的插件让 `use()` 以 `INVALID` 拒绝：它不被装上、有一条宿主提示写明原因，其余插件重新提交后照常在跑。
- [x] 每个装上的插件记下了它拿到的配置段内容（测试能读到，供票 29 用）。
- [x] `npm run check` 通过。

## 不在这张票里

- `core` 的其余服务（`sessions`、`bindings`、`takeover`、`inbound`、`delivery`、`spawn`）：票 33 起；`sync`、`questions`、`cards`、`config`：票 39。
- 运行中改配置时装上、换代、停用，旧一代 `store` 句柄作废：票 29。
- 启动时激活失败的插件 60 秒后重试：票 31（本票只记 `failed` 并发提示）。
- 加载后自查（抢键）：票 29。
- 观察钩子的完整清单和分发队列：票 30；核心接上扩展点：票 40。

## Comments

- 2026-12-09，票 26：停工状态（状态库比代码新或打不开）现在只能看出“没建内核”（`Bridge.kernel` 为 `undefined`），因为那时还没有加载器。本票装上加载器后，请在宿主接缝补一条：停工时插件根目录里的插件一个都没装（规格 §3.4“停工状态”）。状态库的迁移列表是 `src/core/migrations.ts` 的 `MIGRATIONS`，`plugin_kv` 作为第一个迁移加进去：写成具名顶层函数，列表只引用它；`test/bridge.test.ts` 里“库比代码新”的夹具按 `MIGRATIONS.length + 1000` 写版本，加迁移不用改它。
- 2026-12-09，票 26、27 合并：启动顺序第 4 步起在 `src/host/bridge.ts` 的 `Bridge.goOn` 里：配置第一次校验通过时调（启动时同步读那一次，或停工后改对），状态库停工时不建任何东西；加载器接在那里。配置造成的停工里状态库已经开着。
- 2026-12-09，票 28（实现，工作树 feishu-cc-m4-lane2）：
  - 代码：`src/core/migrations.ts`（第一个迁移 `createPluginKv`，最新版本 1）、`src/core/plugin-store.ts`（`PluginStore`：`get` 返回 `unknown`，插件自己校验；`set` 收 `Json`；`list` 按键排好的全部）、`src/core/transaction.ts`（`transaction`：最外层 `BEGIN IMMEDIATE`，嵌套是保存点；返回 thenable 就回滚并抛 `TypeError`）、`src/core/core.ts`（`Core`：`transaction`、`store`，后面的核心动作加在这里）、`src/host/contract.ts`（宿主契约模块：`host`、`transaction` 令牌、`PluginModule`、`FactoryInput`、`Section`、`PluginLog`，并转出 `Store`、`Json`、`Clock` 的类型）、`src/host/core-plugin.ts`（`corePlugin`：`core` 插件，把 `Core` 对象本身绑成 `core/transaction`）、`src/host/loader.ts`（`pluginDirs`、`loadPlugin`、`buildPlugin`、`sliceConfig`）、`src/host/driver.ts`（`Driver.start`：启动一步，`builtWith`）、`bridge.ts`（`goOn` 同步建内核、`install` 异步装 `core` 和插件，`installed()`、`builtWith()`；收尾在 `root.close()` 后等安装收场）、`server.ts`（`AdminStatus.plugins`）、`cli.ts`（`status` 列“插件：”）。
  - 夹具插件在 `test/fixtures/plugins/`（15 个目录，一个插件根目录，各测试用 `plugins.<名>: false` 关掉不看的）：`example`（示例插件，读 `takeover`）、`neighbor`、`transacting`、`failing`、`dependent`、`misnamed`、`malformed`、`unbound`（绑定缺方法，激活时 `INVALID` → `failed`），以及装不上的七种 `core`、`unloadable`、`throwing-module`、`bad-sections`、`no-factory`、`broken-factory`、`nameless`；另一个插件根目录 `test/fixtures/slow-plugins/` 里的 `slow` 的 `setup()` 等假时钟走到点，用来看什么在等安装。测试：`test/core.test.ts`（核心接缝 9 个）、`test/loader.test.ts`（宿主接缝 17 个）；`bridge.test.ts`、`cli.test.ts` 改了状态的期望（多了 `plugins`）。
  - **验收第 2 条只能部分照字面做**：票 33 之前没有任何核心动作，插件经 `ctx.use` 时写不到核心的表。核心接缝上用测试自己的表、经核心的同一个连接写入，代替“一次核心表写入”（两次插件存储写入和它一起提交、一起回滚，返回 Promise 时什么都没留下；经内核服务调用时同步返回、同步抛 `HANDLER` 的 `KernelError`、原错误在 `cause`）。宿主接缝上夹具 `transacting` 经 `ctx.use` 只验到插件存储的写入一起提交、一起回滚、返回 Promise 被拒（它 `await` 之前写的也回滚了）。票 33 加了第一个核心写动作后，请在 `transacting` 里补一次核心表写入。
  - 自己定的，写进规格（§3.4 第 4、5 步的实现、§4.2、§4.3、§5.2“加载器的实现”、§16.1、§18、§3.5）：
    - `use()` 在校验阶段整批拒绝的不只 `INVALID`：同名、钩子或服务撞车是 `CONFLICT`，排序成环是 `CYCLE`；三种一样处理（去掉点名的、提示、重新提交）。规格和本票原来只写 `INVALID`，这是补全，不和已定的决定冲突。点名的插件不在批里（混批之类的宿主毛病）就不再提交，按宿主故障以 1 退出。
    - 插件目录 `core` 不装：否则这一批混进在跑的 `core`，内核以混批拒绝、点名的是别的插件，“去掉点名的再提交”会把无辜的插件一个个去掉，最后升级宿主的 `core`。
    - `plugins.<名>: false` 的连导入都不做，不为它发提示；运行中打开时（票 29）再导入。
    - 插件根目录不在就是没有插件（`feishu-cc run` 传的 `src/plugins/` 现在不存在）；别的读不了算宿主故障：日志 `bridge.install-failed`、以 1 退出。
    - 嵌套 `transaction` 用保存点：里层失败、外层接住时只回滚里层。
    - `inactive` 的启动时也发宿主提示（`plugin.inactive`，写明在等谁），和规格里重载第 2 步的写法一致；`failed` 的提示 `plugin.failed` 现在只写失败原因，“60 秒后重试”由票 31 加。
    - `status` 的 `plugins` 每项 `reason` 没有时是 `null`（不省略这个键），命令行按字段校验。
    - `bridge.resumed` 改在插件装完之后写；“启动桥接程序”等 `core` 和插件装完才写管理令牌、开 socket。
  - 验证：门槛外 `nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2`，全部桥接程序测试通过。手动变异 10 处（被拒后不重新提交、去掉名字检查、不看 `plugins.<名>`、不发 `failed`/`inactive` 提示、不拒 Promise、不用保存点、不挡 `core` 目录；后续提交里又加：`startBridge` 不等安装、收尾不等安装、`bridge.resumed` 提前写），每处都有测试失败，之后恢复原样。复看时发现第一个提交里“令牌和 socket 等安装”“`bridge.resumed` 在装完之后”标了 [已测试] 却没有测试钉住（夹具模块缓存后安装比开 socket 还快），后续提交加了 `slow` 插件根目录和三个测试。
  - 没测的：校验阶段的 `CONFLICT`、`CYCLE`（只构造了 `INVALID`，三者走同一条路）；点名的插件不在批里时退出（要混批或别的宿主毛病，没有构造）；`SCOPE_CLOSED`，即内核已关之后才 `use()` 的时序（测到的是 `use()` 进行中收尾，那时 `use()` 照常返回）；`isThenable` 里 `then` 不是函数的分支（lint 的 `unicorn/no-thenable` 不让在测试里写带 `then` 的对象字面量）。规格里这几句标 [设计]。
  - 留给后面的票：
    - 票 29：重载并进 `Driver`（`start` 就是“启动”那一步，`builtWith` 已记）；旧一代 `store` 句柄作废（现在 `Core.store` 每次给新句柄，没有作废）；`plugins` 下拼错、没有对应目录的插件名还不提示（票 27 留下的）；关掉的插件运行中打开时才导入。
    - 票 30：`loader.rejected`、`plugin.refused`、`plugin.failed`、`plugin.inactive` 这几种宿主提示要补发 `host.notice`。
    - 票 31：`failed` 的插件进 60 秒重试，提示文字加上“60 秒后重试”；宿主自己的故障现在在 `Bridge.install` 里记日志、以 1 退出，故障边界接上后看是否并过去。
    - 票 33：见上面验收第 2 条。
    - `core` 读配置（`security`、`takeover`）时取当前生效的那一份：本票的 `core` 还不读配置，`Core` 没拿配置；第一个要读的核心动作（票 33 起）再接上 `ConfigFile.current`。
  - 基线：新建 `packages/bridge/quality/unmeasured-baseline.json` 一条：契约模块里 `transaction` 令牌那一行的 `true -> false`（顶层常量，crapper 不打分；`service()` 只读方法表的键，这个变异等价，理由写在条目里）。没有用 `npm run baselines` 改写任何基线；桥接程序没有 `mutation-baseline.json`，内核一个文件没动，所以变异基线条目原文改到 0 条。
