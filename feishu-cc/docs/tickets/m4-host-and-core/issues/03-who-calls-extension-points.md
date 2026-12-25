# 03: §5.4 的扩展点由谁调用、在哪个作用域上调用，观察钩子的超时和保序怎么定

Type: prototype
Blocked by: 02
Status: resolved

## Question

§5.4 列的每个扩展点（观察、拦截、分派三类），定下：

1. 它是宿主钩子（`defineHost` 里声明、只有宿主能经 `Scope.call` 调用），还是某个插件发布的钩子（写在那个插件的 `publishes` 里、只有它能经 `ctx.call` 调用）；
2. 实际由谁在什么时候调用它，在哪个作用域上调用（`root` 还是那个会话的 `session` 作用域）；
3. 观察类钩子“设超时、不阻塞主流程”的超时是多少，同一个会话的事件（如连续的 `session.update`）要不要按顺序交给处理函数；
4. 钩子句柄、服务令牌、作用域种类写在哪个模块里，插件从哪里导入它们（内核文档 §14.2 说插件不直接导入内核、而是导入一个 kit，feishu-cc 没有这个 kit）。

要写一小段一次性的内核代码才能判断哪种做法真的走得通：插件在 `root` 上收到事件后，能不能、用什么办法让挂在某个会话 `session` 作用域上的处理函数收到它。

## 为什么还没定

- `docs/spec.md` §5.4 的标题是“扩展点（宿主钩子）”，表里的钩子大多由插件触发：`feishu.connection`、`feishu.inbound` 来自 `feishu` 插件；`power.event` 来自 `power` 插件；`session.registered`、`session.liveness`、`session.state`、`session.update`、`turn.completed` 的事实来自 `claude-code` 适配插件（§6.2：“状态、更新、请求都由适配插件调核心服务写入，再经观察钩子广播”）；`render.card` 在 `render` 插件发卡片前调用；`idle-reminder.card`、`watch.card` 同理；`card.action`、`menu.click` 要在 `feishu` 插件收到回调、过了 §4.4 的入口之后调用；`command.terminal` 来自 mod 经会话端点转来的 `/feishu`；`watch.source` 由 `watch` 插件分派。
- `packages/kernel/docs/kernel-spec.md` §1：宿主“is the only caller of its own hooks”；§3.6 `Scope.call`：“Calls a **host** hook at this scope (`NOT_OWNER` for a plugin hook)”；§4.4 `ctx.call`：只能调本插件 `publishes` 里的钩子，并且是“at the same scope, as a child of the current call”；§9.2 `NOT_OWNER`：“a plugin called a host hook”。§3.8：宿主想给插件更多能力，就由宿主装的插件以服务提供，或把作用域上的操作放进 scope data。§15.2 Q7：插件不能调宿主钩子，“K2 is unchanged”（K2：只有拥有者能调用钩子）。
- 所以“插件触发、宿主钩子”这种组合在内核里写不出来；而 `ctx.call` 只在当前作用域上调用，一个在 `root` 上运行的处理函数（比如 `feishu` 插件收到一条入站消息）调不到挂在某个会话 `session` 作用域上的处理函数。§5.4 的表把 `session.liveness`、`session.update`、`inbound.state` 等标成 `session` 作用域。
- `packages/kernel/docs/kernel-spec.md` §4.5：服务的每次方法调用“resolves the nearest binding visible from the consumer's scope”；§6：一次调用看得见的是本作用域和祖先上的挂载和绑定。在 `root` 上运行的代码看不见某个 `session` 作用域里的片段绑定的服务。
- `docs/research/kernel-ub-review.md` §2.9 只验证了“三类扩展点分别落在 parallel、waterfall、按键的 first 上”和“否决用改写之后单独的 first 钩子”。它的插件草图（`docs/research/kernel-review-artifacts/ub-experiments/sketch.ts`）里，宿主钩子 `sessionEvent`、`inbound`、`agentSubmit` 都是宿主自己经 `kernel.root.open(...)` 拿到的作用域句柄调用的，没有演示插件产生的事件怎么到达宿主钩子。
- `docs/spec.md` §5.2 “调用约定”：“观察类钩子用 `parallel` 并设超时，不阻塞主流程”，没有给超时值，也没有说不等待（不 await）时同一会话的连续事件会不会被处理函数并发、乱序处理。`docs/research/dreamux-next.md` §2.1：dreamux 的 L1（宿主层）给观察钩子 `agent.event` 设了 10 秒上限、不等待。
- `packages/kernel/docs/kernel-spec.md` §14.2 写“plugins never import it. They import the plugin API kit (`@excitedjs/dreamux-plugin-api`)”。feishu-cc 没有这个 kit，`docs/spec.md` §5 也没写插件从哪里导入宿主契约。

## 已知的选项

- **每个钩子归触发它的插件发布**：`feishu` 发布 `feishu.inbound`，`render` 发布 `render.card`，依此类推（kernel-spec §4.7 的写法，id 写成 `<插件>/<钩子>`）。符合 K2；代价是跨作用域调用要另想办法，挂钩方要把发布者写进 `optional`。跨作用域的办法：发布者在 `session` 作用域的片段里绑一个服务（`root` 上的代码看不见它，按 kernel-spec §4.5 可能走不通，要原型确认）；或宿主把“在这个会话上调用”的操作放进 `session` 作用域的 scope data（kernel-spec §3.8），发布者经宿主能力拿到某个会话的作用域再调。
- **核心（或宿主能力插件）统一发布会话相关的钩子**：`session.*`、`inbound.*`、`takeover.changed`、`binding.changed` 由写这些数据的一方在写入后触发，正好和“只有核心一个写入者”（§4.1）一致；其余事件仍归各自插件。代价是核心要知道每种事件的形状。
- **保留宿主钩子，宿主能力插件提供一个“在某作用域上调用宿主钩子”的服务**：插件经服务请宿主代调。表面上 §5.4 不用改；实际上绕开了 K2 的本意（谁都能触发任何宿主钩子），内核文档 §15.2 Q7 否过放宽 K2。
- **契约放哪里**：bridge 里一个专门的契约模块（宿主钩子、作用域、核心服务令牌），插件只导入它和内核的 `hook`、`service` 等；或每个插件导出自己发布的钩子，别的插件直接导入那个插件的模块。
- **观察钩子的超时和保序**：照 dreamux 每次调用 10 秒上限、不等待，接受乱序，让处理函数自己按转录 `uuid` 或序号去重排序；或宿主按会话串行地调用观察钩子（一个会话的上一批处理完再发下一批），代价是一个慢的处理函数会拖住这个会话后面的事件。

## Answer

定（2026-12-09，主会话）。原型已做：`docs/research/host-prototype-services-events.md`（原型甲）。去处：`docs/spec.md` §3.1（宿主契约模块）、§5.2“调用约定”、§5.4、§5.5。

1. **谁的钩子**：事实或分派出自核心的，是宿主钩子，由核心（宿主代码）调用；插件自己的产出，是那个插件发布的钩子。
   - 宿主钩子：`session.registered`、`session.forgotten`、`session.liveness`、`session.state`、`session.update`、`turn.completed`、`takeover.changed`、`binding.changed`、`inbound.state`、`config.changed`、`host.notice`；`inbound.rewrite`、`inbound.veto`；`command.chat`、`command.terminal`、`card.action`、`menu.click`、`agent.adapter`。插件要触发其中哪个，就调核心的对应动作（适配插件写入会话更新，`feishu` 插件把卡片点击交给入口），核心写完或查完再调钩子。没有“替插件调任意宿主钩子”的通用口子，内核的“只有拥有者能调”不放宽。
   - 插件发布的钩子：`feishu.connection`、`feishu.inbound`（`feishu`）；`power.event`（`power`）；`catchup.completed`（`catchup`）；`render.card`（`render`）、`idle-reminder.card`（`idle-reminder`）、`watch.card`、`watch.source`（`watch`）。挂它的插件把发布者写进 `optional`。
2. **在哪个作用域上调**：会话相关的观察钩子在那个会话的 `session` 作用域上调，核心手里有作用域句柄；其余在 `root`。实测从插件在 `root` 上的处理函数里调核心动作、核心再在另一个作用域上调宿主钩子，调得通，没有 `NOT_OWNER` 或 `REENTRANT`，调用方超时或中止不会掐掉已经发出的广播（原型甲 Q2）。原票里“要原型才能判断”的跨作用域问题因此不存在。
3. **观察钩子的分发**：核心提交之后把事件放进队列，由宿主在自己的 `AsyncResource` 里发出，每个会话一条串行队列，`root` 上的事件另一条。必须用 `AsyncResource`：实测 `setImmediate` 脱离不了发起方的调用上下文（原型甲 Q3）。每次调用上限 10 秒（和上游一致），到点队列继续发下一个；实测此时超时的那个处理函数可能还在跑，所以同一个插件可能同时在处理两个事件：处理函数要看 `ctx.signal`，写进 §5.5。分发一律接住结果：插件换代排空时挂着的调用会以 `ABORTED` 结束，没人接就是进程级的未处理 reject（原型甲 Q3、Q4）。
4. **换代时的事件**：升级提交前发的到旧版，提交后发的到新版；旧版正在处理的那个事件会在排空上限后被中止（原型甲 Q4）。所以挂在会话上的插件状态必须能从核心的数据重建，写进 §5.5。
5. **分派和拦截要结果，不进队列**：`card.action` 等按键分派、`inbound.rewrite` → `inbound.veto`，由核心在处理那次点击或那句话时直接调用并等结果。
6. **契约放哪里**：宿主钩子、作用域种类、核心服务的令牌在桥接程序的一个宿主契约模块里，插件从那里导入；插件自己发布的钩子和提供的服务，由那个插件在自己目录里的契约文件导出。不做上游那样的独立 kit 包：插件都在一个包里（需求 §1.6 第 3 条）。
