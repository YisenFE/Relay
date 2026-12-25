# 18: 宿主：`topic.create` 接到核心的建话题端口

Status: resolved
Blocked by: None

## 做成什么

核心建话题（`bindings.ensure`）经一个端口，M4 里这个端口在桥接程序里没有接，一律以 `NO_THREADS` 失败。做完之后：

- 宿主契约模块多一个分派钩子 `topic.create`：`first`、不按键、在根作用域上；参数是会话 ID，回答它的插件建好话题、返回 `Thread`（`chatId`、`rootMessageId`、`threadId`）。
- `Bridge` 把核心的建话题端口接到这个钩子：经根作用域调它、等结果，和核心调 `agent.adapter` 同一种写法。
- 没有插件回答（没人挂它，或挂了的返回 `undefined`）时，建话题以“没有插件能建话题”失败，取代 `NO_THREADS`；回答它的插件抛错时，以那个错误失败。两种失败都走核心已有的路：`bindings.ensure` 不写绑定、以这个错误拒绝；开会话路径上那句话转 `failed`，原因 `topic-failed`（规格 §4.3“票 37 的实现”的“第二步”）。
- 回答它的插件被停用、换代，由内核管：停用期间没有人回答，就是“没有插件能建话题”。

回答它的是管话题头长相的插件：M7 是 `takeover`，M5 是验收夹具（票 33）；`feishu` 插件不回答它。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.3 表里 `bindings` 一行、“M4 要实现的动作”之后的“`bindings.ensure`”一条（`NO_THREADS` 被取代）、“票 37 的实现”的“第二步”（建话题失败怎样）、“M5 的改动”的最后一条；§5.4“分派”表的 `topic.create` 一行，以及观察表之后那段“M5 加分派钩子 `topic.create` 后是 19 个”；§8.4“谁来建”。
- 计划 M5 第 7 条第 1 点。
- 决策票 12 第 1、2、5 条。
- 现有代码：`packages/bridge/src/core/core.ts` 的 `CorePorts.threads`、`NO_THREADS` 和它的 `noThreads`；`src/core/parts.ts` 的 `Threads`、`HookCaller`；`src/core/bindings.ts` 里调端口的地方；`src/core/spawn.ts` 里经 `parts.hooks.call` 调 `agent.adapter` 的写法；`src/host/contract.ts` 的 `defineHost`；`src/host/bridge.ts` 的 `Bridge.goOn`（建 `Core` 的地方）。

## 在哪里测

brief 的第 3 处接缝：从“启动桥接程序”这一个入口测，和 M4 的 `packages/bridge/test/wiring.test.ts` 一样（真的状态库，假时钟，假的适配插件经内核拿到核心服务交给测试调）。新加一个夹具插件挂 `topic.create`，测试能让它返回一个 `Thread`、抛错、返回 `undefined` 或挂住；另一个没有它的插件根目录（或配置关掉它）用来测没人回答。

要有的测试：

- `bindings.ensure`：夹具回答 → 绑定写下，`bindings.get` 读得出那个话题，夹具收到的参数是那个会话 ID；没人回答 → 以“没有插件能建话题”拒绝、没有绑定；夹具抛错 → 以它的错误拒绝、没有绑定。
- 开会话路径：经假的适配插件走 `claimSpawn` → 会话带启动凭据登记 → 夹具建话题 → 那句话 `sent`；没人回答时那句话 `failed`、原因 `topic-failed`。
- 宿主契约的成员：M4 那条断言“宿主的成员恰是 18 个钩子加 `local.endpoint`、`session`”改成 19 个钩子。
- 运行中把夹具插件关掉再调 `ensure`：“没有插件能建话题”。

M4 宿主接缝里“绑定由测试直接写进状态库”的测试可以留着，不必改。若票 23 已经合并，新写的测试配置要带 `feishu.app_id`（照 `VALID_CONFIG` 里的假值写：规格 §16.1 要求它是 `cli_` 加 16 位十六进制）。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 宿主契约模块有 `topic.create`：`first`、不按键，参数是会话 ID，返回 `Thread`；`explain()` 里看得到它。
- [x] 挂了 `topic.create` 的夹具插件回答时，`bindings.ensure(sessionId)` 写下它给的话题，夹具收到的参数正是那个会话 ID。
- [x] 开会话路径上，会话带启动凭据登记之后，经 `topic.create` 建好话题，那句话转 `sent`。
- [x] 没有插件回答（没人挂、或返回 `undefined`、或回答的插件被配置关掉）时，`bindings.ensure` 以“没有插件能建话题”拒绝，没有绑定被写下；开会话路径上那句话转 `failed`、原因 `topic-failed`。
- [x] 回答的插件抛错时，`bindings.ensure` 以那个错误拒绝，没有绑定被写下。
- [x] `NO_THREADS` 和它的文字从代码里去掉；桥接程序总把建话题的端口接到 `topic.create`。
- [x] 断言宿主成员的测试改成 19 个钩子加 `local.endpoint`、`session`。
- [x] 规格 §4.3“`bindings.ensure`”一条和“M5 的改动”最后一条、§5.4 `topic.create` 一行由 [设计] 改为 [已测试]，写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 验收夹具回答 `topic.create`、画最简单的话题头卡片：票 33。
- `takeover` 回答 `topic.create`、真的话题头卡片：M7。
- 建话题失败后当场重试：不做（决策票 12 第 5 条），发送队列已经重试暂时失败（票 27）。
- `card.action` 的返回值：票 19，同样改宿主契约模块，合并时留意。

## Comments

- 2026-12-16，实现（工作树 simples-m5-t18，分支 m5-t18）。手动变异的脚本在会话临时目录的 `t18/` 下，不入库。
- **做了什么**：
  - 宿主契约模块 `src/host/contract.ts` 加 `topicCreate = hook.first<[sessionId: string], Thread>('topic.create')`，放进 `defineHost`。
  - 新文件 `src/host/topics.ts`：`topicPort(root)` 返回核心的建话题端口，`create(sessionId)` 在 `root` 上 `call(topicCreate, sessionId)`、等结果；结果是 `undefined`（没人挂、挂了的返回 `undefined`，内核的 `first` 把 `null` 也算没回答）时抛 `NO_TOPIC_MAKER`（“没有插件能建话题”）；插件抛错时原样让内核的 `HANDLER` 错误出去。
  - `src/host/bridge.ts` 的 `Bridge.goOn` 建 `Core` 时传 `threads: topicPort(kernel.root)`。
  - `src/core/core.ts`：`CorePorts.threads` 改成必给，`NO_THREADS` 和 `noThreads` 去掉。
- **自己定的**（写进规格 §4.3“M5 的改动”的“建话题的端口接到宿主钩子 `topic.create`”一条）：
  - `CorePorts.threads` 改成必给，不留“没给就失败”的默认：票要“桥接程序总把端口接到 `topic.create`”，必给之后忘了接的桥接程序过不了类型检查；桥接程序之外只有测试建核心，三处没给端口的（`core.test.ts`、`core-wiring.test.ts` 各一个裸核心，`core-tables.test.ts` 那条 “without a topic port, as before Feishu, bindings.ensure rejects and binds nothing”）里，前两处补上 `fakeThreads`，第三条删掉：它测的“没有端口”已经不存在，“没人回答”改由宿主接缝的测试管。
  - 端口的实现放在宿主（`src/host/topics.ts`），不放进核心：它是宿主交给核心的东西，和 `src/host/core-events.ts` 的事件出口、作用域端口一样；核心照旧只认 `Threads`，核心接缝的测试照旧用假端口。没塞进 `core-events.ts`：那个文件讲事件和作用域。
  - 失败的文字用中文原文“没有插件能建话题”：规格和票引的是这句话，和 `NO_CONFIG_FILE`、`CURRENT_INVALID` 的写法一样；它就是开会话路径上 `topic-failed` 的 `text`。
  - 回答的插件抛错时不拆开内核的错误，和 `agent.adapter` 一样（票里“写法同 `agent.adapter`”）：`bindings.ensure` 的调用方拿到服务门面包的 `KernelError`，它的 `cause` 是 `topic.create` 的 `HANDLER` 错误，再往里是插件的原错误；开会话路径上 `topic-failed` 的 `text` 是内核那句英文（`maker failed in topic.create @ root: the maker broke`），和 `spawn-failed` 取内核那句一样。
  - 夹具 `maker` 的“挂住”用在开会话路径的测试里：话题建着的时候看到这句话仍是 `queued`、等 `spawn`、进度 `arrived`、会话已接管、没有绑定，放行之后才 `sent`，证明是“登记之后经 `topic.create` 建话题”这个顺序。
- **测试**：`packages/bridge/test/wiring.test.ts` 加 8 个（规格里列了名字）；夹具目录 `test/fixtures/wiring-plugins/maker/`；`test/fixtures/wired.ts` 加 `launches`、`making`、`asked` 和 `topicOf`；假的适配插件 `adapter` 对新开回 `{ ticket: 'job-<会话名>' }` 并记进 `wired.launches`（原来一律回 `true`，开会话会立即失败），其余请求照旧回 `true`；`test/dispatch.test.ts` 的成员断言加上 `topic.create`（19 个钩子加 `local.endpoint`、`session`），并断言它在 `explain().hooks` 里是 `first`、不按键、`throw`；宿主接缝里由测试直接写绑定的旧测试没动。
- **验证**：
  - `FEISHU_CC_GATE_PROCESSES=4 npm run check` 通过（合并集成分支前后各一次，见提交说明）。新测试在改动前的 `src` 上加载不了（契约里没有 `topicCreate`、没有 `src/host/topics.ts`）。
  - 手动变异（门槛外，`nice -n 15`、`--test-concurrency=2`，跑 `test/wiring.test.ts` 和 `test/dispatch.test.ts`）：10 个全部被杀：`topicOf` 的 `=== undefined` 取反、换成 `false`、换成 `true`；错误文字清空；调钩子时会话 ID 换成空串；端口给 `topicOf` 的会话 ID 改掉；返回的话题换一个 `threadId`；`Bridge.goOn` 不传 `threads`；`defineHost` 里去掉 `topic.create`；钩子的错误策略改成 `report`。
- **没测的**：
  - 调用途中回答的插件被换代或关掉：内核排空期过后以 `ABORTED` 中止，端口原样以它失败（内核规格 §8.4 G2、§8.5；规格里标了 [文档]，没构造：桥接程序的排空期是真时钟的 5 秒）。
  - 故障边界停用回答的插件：和配置关掉一样是“不挂任何东西”，没单独测。
  - 两个插件同时挂 `topic.create`：按内核排的先后第一个回了话题的算，加载后自查查不出来（规格 §5.4 那一行写了，没构造）。
  - 重启后接着建话题（`Core.recover` 的 `resumeTopics`）经真端口：核心接缝用假端口测过，宿主接缝没测。
  - 处理函数返回 `null`：内核的 `first` 当没回答，没单独测。
- **留给后面的**：用户在飞书里看到的 `topic-failed`、`spawn-failed` 提示，`text` 在插件抛错时是内核的英文原话（`intercept-failed`、`command-failed` 经 `failureText` 是中文）；提示里怎么说归 M7 发提示的插件定，本票没改 `bindNew` 取 `text` 的写法。
- **合并时留意**：票 19 也改 `src/host/contract.ts`（`cardAction` 的返回类型、`CardAnswer`），可能也动 `test/wiring.test.ts` 里 `clicker` 那条，两边都留；票 17 改 `bridge.ts`、`contract.ts` 的 `FactoryInput`；票 23 合并后 `feishu.app_id` 必填，`test/wiring.test.ts` 的 `yaml` 要照 `VALID_CONFIG` 的假值补上（它先合并的话由它补）。
- **变异基线**：改到的行里有 1 条是 `packages/bridge/quality/mutation-baseline.json` 的条目原文：`src/core/core.ts`、`Core.constructor`、`??` → `||`（`equivalent`）：旧原文 `threads: ports.threads ?? { create: noThreads },` → 新原文 `threads: ports.threads,`。新行没有 `??`，这条没有后继，票 35 把它删掉即可（重写时会报 `gone`）。新代码（`src/host/topics.ts`）没有预期的新幸存者：上面的手动变异都被杀了，mutator 没跑。
