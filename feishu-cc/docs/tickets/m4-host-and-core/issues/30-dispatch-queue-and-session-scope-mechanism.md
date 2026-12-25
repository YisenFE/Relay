# 30: 分发队列和会话作用域的机制

Status: resolved
Blocked by: 29

## 做成什么

宿主这一侧把观察事件发给插件的通道，以及开关会话作用域的机制，先于核心接上它们立起来。做完之后能看到：

- **宿主契约模块里的观察钩子写全**：规格 §5.4 观察表里归属为“宿主”的全部钩子：`session.registered`、`session.forgotten`、`session.liveness`、`session.state`、`session.update`、`turn.completed`、`takeover.changed`、`binding.changed`、`config.changed`、`inbound.state`、`host.notice`；作用域种类 `root` 和 `session`。
- **分发队列**：把一个观察事件交给它，它负责发出。只发宿主钩子；每个会话一条串行队列，`root` 上的事件另一条；在启动时建好的 `AsyncResource` 里发；每次调用上限 10 秒，到点队列接着发下一个；结果一律接住，被拒的（超时、中止）由分发队列自己记进状态汇总的“最近的问题”；换代时，升级提交前发的事件到旧版，提交后发的到新版。
- **会话作用域的开和关**：做成一个端口，核心以后经它开、关某个会话的作用域（什么时候开关由核心决定，在票 40）。同一个会话的开和关都经“打开中”的那一次排队：并发开同一个会话两次只开一次，不出 `CONFLICT`；关了再开照常工作。插件不能开关作用域。
- **宿主自己发的事件经它发出**：配置重载生效后发 `config.changed`（变化的段）；宿主提示（配置没生效、不认识的键、因为抢键停用了插件、状态库被重建）发 `host.notice`，订阅它们的夹具插件收得到，同时照旧进日志和状态汇总。
- **启动期间的宿主提示补发**：插件装上之前产生的宿主提示（状态库被重建、配置里不认识的键等），在插件装好、加载后自查之后补发一次 `host.notice`；启动时配置无效进了停工状态的，停工期间记下的提示在改对配置、接着启动、插件装好自查之后同样补发（规格 §16.1“启动时就无效”）；运行中才装上的插件不补。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §5.2 表里“调用约定”“宿主契约模块”两行和“调用约定”全文；§5.3（会话作用域：同一个会话并发开两次得到 `CONFLICT`，所以记住“打开中”的那一次）；§5.4 的“在哪个作用域上调”和观察表（`host.notice` 一行写了启动期间的提示怎么补发）；§5.5 第 9 条；§2“分发队列”“宿主提示”；§18 状态汇总的“最近的问题”“会话”（开着几个会话作用域）两行；§3.4“启动顺序”第 5、6 步；§16.1“启动时就无效”（停工期间的提示同样补发）。
- plan M4 第 3 条第 4、5 点（分发队列；会话作用域由核心开关、经“打开中”排队）。
- 决策票 03（谁调扩展点、在哪个作用域、观察钩子的超时和保序）、17（会话作用域的开关）。
- 原型甲（M4 宿主原型实测之一，规格 §3.4 起这样称呼）Q3（必须在 `AsyncResource` 里发，否则收到事件的处理函数请求生命周期操作得 `REENTRANT`；10 秒上限后同一插件可能同时处理两个事件）、Q4（换代时事件到旧版还是新版；排空时挂着的调用以 `ABORTED` 结束，没人接就是未处理的 reject）、Q7（作用域关了再开、片段重建）。

## 在哪里测

brief 的宿主接缝：从“启动桥接程序”入口测，用夹具插件订阅观察钩子、用 `status` 观察，改配置文件去驱动 `config.changed` 和宿主提示。测试里直接经分发队列和作用域端口投事件、开关作用域（核心还没接上，票 40 接）。brief 宿主测试清单里这几条逐条一个测试：

- 只发宿主钩子（插件发布的观察钩子宿主不调）；
- 每会话串行：同一会话的事件按投入顺序到达，前一个挂住时后一个等它或等到上限；不同会话、`root` 互不阻塞；
- 10 秒上限（假时钟或可控的上限）到点后接着发，超时和中止记进“最近的问题”，没有进程级的未处理 reject；
- 换代时提交前投入的事件到旧版、提交后的到新版；
- 会话作用域并发开同一个会话不撞 `CONFLICT`、关了再开、`status` 里开着的作用域数随之变化；
- `config.changed` 和 `host.notice` 到达订阅它们的夹具插件；
- 启动时状态库被重建、配置有不认识的键：插件装好、自查之后订阅 `host.notice` 的夹具插件各收到一次；运行中新装上的插件收不到这些旧提示。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 宿主契约模块导出规格 §5.4 观察表里归属为宿主的全部钩子，和 `root`、`session` 两种作用域。（`session` 是声明给内核的作用域种类；`root` 是内核自带的根作用域，不声明，契约模块导出 `ScopeKindName` 和 `OBSERVED_AT` 代替，理由见 Comments）
- [x] 同一会话投入的事件按顺序到达订阅的夹具插件；一个处理函数挂住时，同一会话的下一个事件等到 10 秒上限后才发，另一个会话的事件不受影响。
- [x] 观察钩子的处理函数超时或被中止：队列接着发下一个，“最近的问题”里多一条记录，没有进程级的未处理 reject。
- [x] 插件发布的观察钩子不经分发队列（宿主调它会得 `NOT_OWNER`，队列不接受）。
- [x] 换代时，提交前投入的事件由旧版处理，提交后的由新版处理。（按“队列真正发出的时刻”算：提交前排在一个挂住的事件后面、提交后才轮到的，到新版；内核在调用开始时取处理函数，见 Comments）
- [x] 经作用域端口同时开同一个会话两次，只开一次、不出 `CONFLICT`；关了再开，挂在会话上的片段重建；`status` 里开着的会话作用域数和事实一致。
- [x] 改配置让某个插件换代后，订阅 `config.changed` 的夹具插件收到变化的段。
- [x] 一次没生效的重载、一个不认识的键、一次抢键停用，各让订阅 `host.notice` 的夹具插件收到一条提示。
- [x] 启动期间产生的宿主提示（状态库被重建、不认识的键）在插件装好、自查之后补发一次；运行中才装上的插件收不到。
- [x] 启动时配置无效进停工、停工期间产生了宿主提示，改对配置接着启动后，插件装好自查之后补发一次。
- [x] `npm run check` 通过。

## 不在这张票里

- 故障边界停用插件时的 `host.notice`：票 31（经本票的分发队列发）。
- 核心的事件出口接到分发队列、核心决定会话作用域什么时候开关、拦截和分派：票 40。
- `local.endpoint`：票 32。
- 改内核的 G7、G10（内核规格 §8.4 的“不会自锁”和“升级期间开关的作用域”两条保证）：不做（plan M4 第 6 条）。

## Comments

- 2026-12-09，票 20：带键钩子的键 `String()` 会抛时，内核只拒绝这次调用（`INVALID`，原错误在 `cause` 上），和其他调用方错误一样不进 `onError`（主会话同日定），所以本票的队列把被拒的调用记进“最近的问题”时只记一次。插件经 `ctx.call` 调、处理函数没接住而钩子是 `report` 策略时，`onError` 照常收到包在外面的 `HANDLER`，和任何嵌套失败一样（内核规格 §9.3、§18.17）。
- 2026-12-09，票 30（实现，工作树 feishu-cc-m4-lane2）：
  - 代码：`src/host/hooks.ts`（新：11 个宿主观察钩子，都是 `parallel`、`report`；`session` 作用域种类，数据 `{ id }`；参数类型；`OBSERVED_AT` 每个钩子在哪个作用域上调；`members`）、`src/host/contract.ts`（`defineHost(members)`，转出钩子的类型、`session`、`OBSERVED_AT`）、`src/host/dispatch.ts`（新：`Dispatch`，`emit(钩子, 'root' | { session }, ...参数)`、`idle()`、`close()`，`DISPATCH_LIMIT_MS`）、`src/host/session-scopes.ts`（新：`SessionScopes`，`open(id)`、`close(id)`，每个会话一串）、`src/host/problems.ts`（`Problems.record`：只记不广播；`notice` 记下后广播 `host.notice`，`release` 之前先攒着）、`src/host/driver.ts`（记下生效的配置，重载生效后经 `DriverParts.changed` 发 `config.changed`）、`src/host/loader.ts`（`sectionNames`）、`src/host/bridge.ts`（建内核时建 `SessionScopes`、`Dispatch`，`AsyncResource` 在构造时建；`Bridge.dispatch`、`Bridge.scopes`；`install` 装完自查后 `problems.release`；`status` 多 `sessions.scopes`；收尾时 `quiet()` 先关队列；`idle()` 也等队列）、`src/host/server.ts`（`AdminStatus.sessions`）。
  - 夹具：插件根目录 `test/fixtures/dispatch-plugins/`（`listener`、`latecomer` 挂根上的观察钩子；`sessioner` 有会话处理函数、按内容等假时钟；`shifter` 新版 `setup()` 可挂住；`fragile` 工厂按配置抛错；`hub` 发布带键钩子和自己的观察钩子，`tap-a`、`tap-b` 抢它的同一个键；`prober` 在 `setup()` 里跑测试的探针），共用的 `test/fixtures/heard.ts`、`listening.ts`；`test/helpers.ts` 的 `FakeClock` 加了 `pending()`。测试 `test/dispatch.test.ts` 15 个；`bridge.test.ts` 的状态期望多了 `sessions`。
  - 验收逐条对应的测试（都在 `dispatch.test.ts`）：契约模块的 11 个钩子和 `session`（同时看内核 `explain().hooks` 里都是 `#host` 的 `parallel`、`report`）；同一会话按序、前一个没完后一个等、别的会话和 `root` 不等；10 秒上限（差 1 毫秒不发、到点发下一个、一条 `dispatch.refused`、没有未处理的 reject）；换代排空中止（内核的 5 秒，真时间）：记一条、后面的到新版、没有未处理的 reject；插件发布的观察钩子队列当场拒绝、宿主直接调得 `NOT_OWNER`、作用域不对也拒绝；`inbound.state` 两种作用域都行；换代时提交前发的到旧版、提交后的到新版；同时开两次只开一次、关了再开片段重建、`status` 的作用域数跟着变；队列发会话事件前开作用域、关了之后再发会重开；`config.changed`（换代后收到变了的段；启动、没生效的、只改注释的不发）；没生效的重载、不认识的键、抢键各一条 `host.notice`，内容和 `status` 的 `problems` 一样；启动时状态库重建、不认识的键、抢键补发各一次、运行中才打开的插件收不到；配置停工改对后补发；另加两条：`setup()` 里投的事件，处理函数请求的生命周期操作等那次 `use()` 结束后执行（不是 `REENTRANT`）；收尾时在跑的调用当场中止、不记、排着的不再发。
  - 自己定的，写进规格（§3.1、§3.4 第 6 步、§5.2“调用约定的实现”、§5.3“会话作用域的开关的实现”、§5.4 观察表的实现、§16.1“启动时就无效”、§18）：
    - 分发队列和作用域端口放在 `src/host/`（主会话的分工），规格 §3.1 原来把分发队列写在 `src/core/`，改了；brief 本来就说“队列和作用域开关的机制属于宿主”。
    - `root` 不声明成作用域种类：实测声明了的话插件对象上的 `root` 键成了永远不跑的作用域处理函数，宿主还能在根下再开一个 `root`。契约模块导出 `ScopeKindName`（`root`、`session`）和 `OBSERVED_AT` 代替，算是“作用域种类 root 和 session”这一条的做法。
    - 会话上的事件由队列先经端口开作用域再发（规格 §5.3“第一次要在某个会话上分发事件时开”），不要求调用方先开：核心的动作是同步的，提交后同步投事件，开作用域是异步的，只能在队列里做。送达时开、什么时候关仍是票 40 的。
    - 10 秒上限用宿主的时钟、以内核的 `TIMEOUT` 错误中止调用的信号（内核的 `timeout` 选项用 Node 定时器，假时钟管不到）；结果码、记在谁头上和内核自己的超时一样。
    - 被拒的调用记 `Problems.record`（事件 `dispatch.refused`），不是宿主提示、不广播，免得挂住的 `host.notice` 订阅者一直引出新提示。拒绝的不是内核的错误（宿主的毛病）时交给 `Bridge` 的故障出口（和生命周期队列共用一个，记 `bridge.install-failed`、以 1 退出），队列照常往下走；不重新抛出：抛出会让那一串断掉、`idle()` 和收尾跟着失败，而票 31 之后未处理的 reject 只记日志、不会退出。
    - 10 秒的计时从会话作用域开好之后才开始，开作用域慢不算在处理函数头上。
    - 宿主提示一律经 `Problems.notice` 广播，不逐种挑：票 20、28、29 点名的 `loader.rejected`、`plugin.refused`、`plugin.failed`、`plugin.inactive`、`config.rejected`、`config.unknown-plugin`、`plugin.key-clash`、`plugin.batch-refused`，加上 `store.rebuilt`、`config.unknown-key`，都广播了；票 31 的故障边界提示走同一条路自然也会。补发的界线是“启动那次重载第 4 步走完”，所以启动重载自己产生的提示也在补发里。
    - `config.changed` 的参数是变了的段连新内容（`Partial<Config>`），在重载四步走完后发；启动、没生效、没有段变的重载不发。
    - 收尾时队列在 `root.close()` 之前关：在跑的调用当场中止，不用等内核排空的 5 秒，不记问题。
  - 验证：门槛外 `nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2`，桥接程序全部测试通过；`FEISHU_CC_GATE_PROCESSES=4 npm run check` 全过。手动变异四轮：第一轮 28 处（去掉 `AsyncResource`、所有事件一条队列、会话不串行、没有上限、不记被拒、接住后又抛、不查钩子、不查作用域、`either` 只认一种、收尾不中止、`idle` 不等、作用域端口不排队、不复用已开的、关时不删记录、关成空操作、从不 `release`、`release` 早于装插件、提示不攒、`release` 不补发、启动也发 `config.changed`、发全部段、不记生效的配置、作用域数恒为 0、收尾不关队列等）杀掉 24 处；留下的 4 处都处理了：关队列后再单独挡发送是多余的（`root` 紧接着在关，内核以 `SCOPE_CLOSED` 拒绝、不记），删掉了；上限计时不取消，`FakeClock.pending()` 补了断言；补发后不清空攒着的列表，改了写法（广播函数一开始就是“往攒着的列表里放”，`release` 换掉它）；没有段变也发 `config.changed`，补了只改注释的重载。之后在最终的代码上又跑了 14 处（`Problems` 的三处、被拒那句话和细节的四处、超时原因不是 `KernelError`、`send` 改写后的取消计时、上限、记不记、收尾时记、收尾不中止、去掉 `AsyncResource`、吞掉内核以外的错误），杀掉 13 处；留下的是“内核以外的错误不交给故障出口”，那一支没有测试能构造（第二轮另有两处打在后来又改掉的 `Problems` 写法上，不计）。全部已恢复。顺序那条测试（带 `FakeClock.pending()` 断言）单独连跑 20 次都过。
  - 没测的：超时的处理函数不看 `ctx.signal`、照跑时同一插件同时处理两个事件（原型甲 Q3 测过，这里的夹具都看信号）；`root` 上的被拒调用的那句话（测到的都是会话上的，`scopeText` 的 `root` 分支没走到）；一个挂住的 `host.notice` 订阅者（按构造不广播，没构造）；会话作用域打开失败（只在收尾时 `SCOPE_CLOSED`，那时队列已关）；内核以外的错误让进程退出那一支。`SessionScopes.turn` 和 `Dispatch.emit` 里“排空后丢掉这一串”的判断：去掉它只是不释放内存，结果看不出来，票 43 跑 mutator 时这两处多半各留一个等价的幸存者；`Dispatch.send` 里“内核以外的错误交给故障出口”同样杀不掉。`dispatch.test.ts` 里换代排空那条测试要等内核真实的 5 秒，每次 mutator 跑桥接程序都多这几秒。
  - 留给后面的票：
    - 票 40：核心经 `Bridge.dispatch` 投事件（提交后同步 `emit`），经 `Bridge.scopes` 开关会话作用域；“分发队列空了才关”要的“这个会话的队列空没空”队列现在不给，到时加（队列里按会话的那串在排空时已经丢掉，加一个“有没有这个会话的那串”的读法就够）；`hooks.ts` 里核心喂的几个钩子的参数类型（`RegisteredSession`、`SessionState`、`SessionUpdate`、`CompletedTurn`、`Binding`、`InboundChange`）照规格 §5.4 写的最少字段，接上核心时和票 33 起核心的记录对齐。
    - 票 41：`status` 的 `sessions` 现在只有 `scopes`，`feishu-cc status` 还不印；内核 `onError` 进“最近的问题”。
  - 订阅者实际收到过的 `host.notice` 种类：`store.rebuilt`、`config.unknown-key`、`config.rejected`、`plugin.key-clash`；其余（`config.unknown-plugin`、`loader.rejected`、`plugin.refused`、`plugin.failed`、`plugin.inactive`、`plugin.batch-refused`）走的是同一个 `Problems.notice`，没有逐种测。
  - 合并时要留意：`AdminStatus.sessions` 是新的必有键，主分支上比对整份状态的测试要加 `sessions: { scopes: 0 }`；`DriverParts.changed` 是必填的；`Bridge.goOn`、`Bridge.install`、`Bridge` 构造函数（`faulted`）都改了，票 33 多半也在这几处。
  - 共用文件（主工作树票 33 也可能改）：`src/host/bridge.ts`、`src/host/contract.ts`（只改了 `defineHost` 一行和转出，钩子都在新文件 `hooks.ts`）、`src/host/server.ts`、`test/helpers.ts`（`FakeClock.pending`）、`test/bridge.test.ts`（状态期望两处）。
  - 基线：没有改写任何基线，没有新增手写条目。桥接程序没有 `mutation-baseline.json`，内核一个文件没动，变异基线条目原文改到 0 条。
- 2026-12-09，与票 33 及其合并接上：`feishu-cc: ticket 30 joined to ticket 33 and its merge: the observation hooks share the host with the core's hooks and use the core's types for the same things`。票 30 的两个提交摘到主分支（票 33、票 29 并 33 之后）上，冲突在其中解：`src/host/contract.ts` 的 `defineHost` 收 `hooks.ts` 的 `members`（11 个观察钩子和 `session`）加票 33 的 `agent.adapter`、`card.action`、`inbound.rewrite`、`inbound.veto`；`src/host/driver.ts` 里票 30 记生效配置的字段和合并加的 `Driver.inEffect` 是同一样东西，只留合并的 `applied`，`config.changed` 拿它当“上一份”；规格 §16.1 两段都留（核心按上一份白名单、停工补发 [已测试]）；`dispatch.test.ts` 契约那条测试改成宿主成员是 15 个钩子加 `session`，其中 11 个观察钩子是 `parallel`、`report`（并进第二个摘过来的提交，它因此过门槛）。接上的提交：`hooks.ts` 的 `Liveness`、`Activity`、`Binding` 改用核心 `src/core/model.ts` 的，契约模块原来同时转出两个 `Binding`（核心的带 `sessionId`，票 30 的不带），显式转出的那个悄悄盖过 `export type *`，tsc 不报；`binding.changed` 用核心的 `Binding`，就是事件出口交出的那条。启动顺序不变：`Bridge.goOn` 先建内核，再建 `Core`（配置读 `Driver.inEffect`，启动那次重载之前读要用的那份），再建 `SessionScopes`、`Dispatch`、`Driver`；`Bridge.install` 在启动那次重载走完自查后 `problems.release`。核心的事件出口仍丢掉事件（票 40）。规格 §2、§4.3“事件出口”、§5.2“生效的配置”、§5.4“观察表的实现”对齐。变异基线条目原文改到 0 条（桥接程序没有 `mutation-baseline.json`）。
