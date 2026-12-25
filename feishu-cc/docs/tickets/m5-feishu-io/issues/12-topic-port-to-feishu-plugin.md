# 12: 建话题：核心的建话题端口怎么接到 `feishu` 插件、话题头卡片在 M5 由谁画、两步之间崩溃怎么办、失败要不要当场重试

Type: grilling
Status: resolved
Blocked by: 02, 03, 11

## Question

1. **接法**：核心在 `Bridge.goOn` 里、任何插件装上之前就建好，构造时没有传建话题端口 `CorePorts.threads`，所以现在每次建话题都以 `NO_THREADS` 失败。宿主不能 `ctx.use` 插件的服务。端口在运行时怎么找到 `feishu` 插件，`feishu` 插件停用、换代时怎样。
2. **话题头卡片**：§8.4 写了内容（会话名、会话 ID、工作目录、接管状态，带“停止接管”“状态”两个按钮）；§5.6 说话题头卡片归 `takeover` 插件（M7）。M5 建话题时卡片由谁画：`feishu` 插件画一个固定样子、M7 换掉；还是现在就经一个钩子向 `takeover` 要卡片，没人回答时用默认的。接管状态变了以后改这张卡片归谁。
3. **第一条回复**：§8.4 要“对它用 `reply_in_thread: true` 回复，拿到 `thread_id`”。回复什么（M7 的接管说明 §9.2，还是一句固定的字），由谁定。
4. **两步之间崩溃**：话题头卡片已发、回复还没发（`thread_id` 还没拿到）时崩溃，重启后再建会多出一张话题头卡片。要不要记下发了一半的话题头、下次接着回复它。
5. **失败当场重试吗**：票 37 定了“当场不重试”；`docs/plan.md` M5 第 7 条要 M5 接上真端口后，“看飞书侧的失败多是暂时的（限流、断网）还是长期的，再定要不要当场重试几次”。票 02 把限流吸收进发送队列之后，剩下的失败是哪几类；能不能现在就定，还是照 plan 的字面等实现后再看（那样这一项回到图的 Not yet specified）。
6. **建话题的两步走发送队列的哪一档**。

需要用户定：是（只第 5 项）。用户会看到：飞书一时出错（比如断网几秒）时，新开的会话是过一会儿自动出现话题，还是那句话变成“失败”、要点“重新发送”才建。

## 为什么还没定

- `packages/bridge/src/core/core.ts` 的 `CorePorts`：`threads?: Threads`，注释 “The port that makes topics; until Feishu comes (M5), every topic it is asked for fails”；没有端口时 `noThreads` 以 `NO_THREADS` 拒绝。`packages/bridge/src/host/bridge.ts` 的 `Bridge.goOn` 构造 `Core` 时只传 `clock`、`config`、`log`、`hooks`、`events`、`scopes`、`writeConfig`。
- `packages/bridge/src/core/parts.ts` 的 `Threads`：`create(sessionId: string): Promise<Thread>`；`src/core/bindings.ts` 的 `makeTopic` 调它，再在一个事务里 `bind`；同一会话正在建的共用一次。
- `packages/kernel/docs/kernel-spec.md` §3.6：宿主的 `Scope` 只有 `kind`、`name`、`path`、`open`、`call`、`keys`、`close`，没有 `use`；§3.8：宿主的能力做成宿主装的插件。先例：`packages/bridge/src/host/adapters.ts` 的 `Adapters` 经 `explain().taps` 认出挂 `agent.adapter` 的插件。
- `docs/spec.md` §8.4（怎么建）；§5.6 的插件表：`takeover` 负责“话题头卡片”；§9.2 接管说明。
- `docs/spec.md` §4.3“票 37 的实现”：建话题失败时“仍在等的转 `failed`（`topic-failed`），进度留在 `arrived`，下次启动、或点‘重新发送’时再建；当场不重试”。M4 票 37 的回报把“建话题失败后当场不重试，只在重启、‘重新发送’时再建”列为“产品里看得到、我自己定的”，没有问过用户。
- `docs/plan.md` M5 第 7 条：“`bindings.ensure` 的真实现：M4 定了签名，建话题经一个端口，M4 只有测试里的假实现；这里由飞书收发接上真的”。

## 已知的选项

- **接法**：(a) 新加一个宿主钩子（`first`，比如 `topic.create`），`feishu` 插件挂它，核心的端口调它：和 `agent.adapter` 同一种形状，宿主钩子表多一项，没人挂时得到“没有处理”，换代由内核管；(b) 宿主装的 `core` 插件在 `optional` 里声明 `feishu` 服务，端口在用到时经 `core` 插件的 `ctx` 现调 `ctx.use`：不加钩子，`core` 插件要认识 `feishu` 的令牌，宿主依赖了一个插件的契约；(c) `feishu` 插件在 `setup()` 里经一个核心动作登记建话题的函数、`dispose` 时撤掉：新旧两代的先后登记要处理。
- **卡片**：(a) M5 由 `feishu` 插件画最小的固定卡片，M7 改成向 `takeover` 要：M7 要改 M5 的代码；(b) M5 就加钩子，没人回答时用默认卡片：多一个现在只有默认实现的钩子。
- **崩溃在两步之间**：接受，多一张孤立的话题头卡片；或把“已发话题头、待回复”记进 `bindings` 或插件存储，重启后接着回复。
- **失败**：(a) 照票 37 不重试；(b) 暂时失败在端口里重试几次（次数、间隔），长期失败照转 `failed`；(c) 照 plan 的字面，接上真端口、观察后再定。

## Answer

定（2026-12-16，主会话）。去处：`docs/spec.md` §4.3（`bindings.ensure`、“票 37 的实现”、“M5 的改动”）、§5.4（宿主钩子表加 `topic.create`）、§5.6（`takeover` 一行）、§8.4、§2（话题头卡片）、§20；`docs/plan.md` M5 第 7 条、M7（`takeover` 回答 `topic.create`）。

第 5 项不用找用户：票 02 第 7 条让发送队列在当场重试暂时失败，票 37“核心不另外重试”的决定照旧。两条合起来，用户看到的是：几秒钟的小故障，话题稍等一下就出来；断网更久，那句话变成“失败”，点“重新发送”再建。这和别的发送失败一个样。

1. **新加一个宿主钩子 `topic.create`**，形状是 `first`，在根作用域上：
   - 核心的建话题端口（`CorePorts.threads`）在 `Bridge` 里接到它，经分派调用，和 `agent.adapter` 同一种写法；
   - 回答它的插件返回 `Thread`（`chatId`、`rootMessageId`、`threadId`）；
   - 没人回答时，以“没有插件能建话题”失败，取代现在的 `NO_THREADS`；
   - 换代、停用由内核管。
2. **回答 `topic.create` 的是管话题头长相的插件，不是 `feishu` 插件**：
   - M7 由 `takeover` 插件回答，§5.6 本来就把话题头卡片归给它。它画话题头卡片，经 `feishu.send` 发到单聊主界面，再经 `feishu.reply(…, { inThread: true })` 回复，拿到话题 ID；接管状态变了，也由它改这张卡片（用 `rootMessageId`）。
   - M5 由验收用的夹具插件回答，画一个最简单的卡片（票 14）。
   - `feishu` 插件只管收发，不画任何产品卡片。这样 M7 不用改 M5 的代码。
3. **第一条回复写什么**，由回答 `topic.create` 的插件定：M7 写接管说明（§9.2），M5 的夹具写一句固定的话。
4. **两步之间崩溃**（话题头卡片已经发出、回复还没发）：接受。单聊里多一张没有话题的话题头卡片，下次建话题再发一张。这种情况很少，为它记“发了一半的话题头”不值得。
5. **失败要不要当场重试**：见上文。图里 Not yet specified 的这一项就此清掉。
6. **建话题的两步走 P1**，和要等这个话题的那句话、那个回合同一档。
