# 35: M5 收尾

Status: resolved
Blocked by: 25, 34

## 做成什么

M5（飞书收发这个里程碑）收尾：在 M5 的集成分支上，逐条对上计划 M5 的退出标准和各条交付；把规格里已经有测试或实测证明的 [设计] 改成 [已测试]；各工作区的变异基线跟上 M5 的代码，跑完整检查并留下记录；写计划 M5 的“状态”段、把推迟的事写全；交一次独立评审。

`docs/` 不在完整检查的记录覆盖范围内，所以顺序是：先把代码和非 `docs/` 的改动全部提交，跑 `npm run check:full`（M4 退出时约五小时，门槛自己降优先级、控制并发），它在干净的工作树上通过后给 HEAD 加记录；再改规格的标签和计划的状态（只动 `docs/`），提交后 `npm run check:recorded` 仍返回 0。完整检查之后若又改了 `docs/` 以外的任何文件，记录就失效，要重跑。

本票挡在票 25、34 后面：票 25（唤醒立即重建）和它前面的票 15 不在票 34 的依赖链上，所以单列；票 36（2026-12-16 从票 24 拆出）在票 34 的链上（经票 30、31）。开工前仍逐张确认票 15–34 和 36 都已 `resolved`。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“The quality gate”“A passed full check is recorded”“Baselines”）。
- 计划 M5 第 1–8 条（第 8 条是退出标准）和“分界”（推迟到 M7、M10、M11、M12、M13 的各项）；§3 第 17、19 项（退出时照实写状态）；M4 一节的“状态”段（照它的写法）。
- `CLAUDE.md` 的工作规矩：里程碑说做完之前 `npm run check:full` 通过、`npm run check:recorded` 返回 0；说清楚测了什么、没测什么、要不要用户帮忙；“Subagents and reviews”：每个最终交付由一个新开的 Opus 子代理做一次独立评审（2026-12-17 起不用 Fable，需求 §7），它引出的修改由 Opus 复看。
- 规格的证据标签约定：每条说法打 [已测试]、[文档] 或 [设计]，和行为同一次工作里改。
- 票 34 的验收记录（`docs/research/` 下）。

## 在哪里测

不新写功能测试；本票只核对、跑完整检查、改文档。逐条退出标准对上已有的测试或票 34 的实测记录（写下测试名或研究文件的节），对不上的回到对应的票补，不在本票里临时补。变异基线：内核（票 15 改了 `Runtime.soft`）和桥接程序（`src/plugins/feishu/` 等）的 mutator 结果按 CONTRIBUTING“Baselines”处理（补测试杀掉存活者，或照规则记进基线并写理由）；mod 没有改动。完整检查用 `npm run check:full`；本票里单独跑的任何测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

计划 M5 第 8 条，逐条：

- [x] 配对把用户的 open_id 写进白名单：写下票 34 记录里的出处和门槛里证明它的测试。
- [x] 话题里收到消息后回复“收到：<原文>”：同上。
- [x] 点按钮弹出提示并改卡片：同上。
- [x] 移出白名单后点按钮被拒：同上。
- [x] 流式卡片：同上。
- [x] 拉历史：同上。
- [x] V11 和开发包调研留下的各项有实测结果，规格 §8.1、§8.7、§16.3、§21 已照实改。

另外：

- [x] 计划 M5 第 1–7 条各点对上证明它的测试（写下测试文件或测试名）。
- [x] 票 15–34 和 36 的 `Status:` 都是 `resolved`、验收已勾。
- [x] 规格里 M5 实现过、有测试或实测证明的说法从 [设计] 改成 [已测试]，写上测试或研究文件；没有证明的保持 [设计]。至少逐节过一遍 brief“实现什么”列的那些节。
- [x] 各工作区的变异基线跟上 M5 的代码；`npm run check:full` 在干净的工作树上通过并留下记录，`npm run check:recorded` 返回 0。
- [x] 计划 M5 加一段“状态”（带日期）：做完了什么、完整检查的结果和用时、和设计不一致的地方、没测的和需要用户帮忙的（§3 第 17 项告诉过没有、第 19 项用户有没有否决）；“分界”里推迟到 M7、M10、M11、M12、M13 的各项在那些里程碑里都写着。
- [x] 交付经一次新开的 Opus 子代理的独立评审（2026-12-17 起不用 Fable）（`CLAUDE.md`“Subagents and reviews”）；评审引出的修改由 Opus 子代理复看；修改动了 `docs/` 以外的文件时重跑完整检查。
- [x] `npm run check` 通过。

## 不在这张票里

- 补任何功能或测试：回到对应的票。
- 推送：等用户的话（`CLAUDE.md`）。
- M6 及以后的任何东西。

## Comments

2026-12-17，只动文档的那部分（分支 `m5-t35`，起点 f5b69bd，M5 的代码已定稿）：核对退出标准、票的状态、证据标签，写计划 M5 的“状态”段草稿。变异基线和完整检查由主会话另做，所以本票仍是 `claimed`，验收也还没勾。下面的测试都在 `packages/bridge/test/` 下（内核的另注），测试名用开头一段加 “…”；逐个 grep 过，都在。

**计划 M5 第 8 条（退出标准）**

| 项 | 验收记录 `docs/research/m5-acceptance.md` | 门槛里证明它的测试 |
|---|---|---|
| 配对，open_id 写进白名单 | 第 2.1 节 | `acceptance.test.ts` 的 “the self-test of the acceptance run, on the local fake Feishu: …”（配对那一步）；`feishu-receive.test.ts` 的 “a pairing code in the main chat pairs, and the plugin replies to that message in its chat: …”；`core-pairing.test.ts` 的 “a stranger sends the code: …”；`pair.test.ts` 的 “the code from a stranger pairs: …”；`cli-pair.test.ts` 的 “pair prints the code, where to send it and until when, …”；子进程：`feishu-cc-pair.test.ts` 的 “feishu-cc pair prints the code, …” |
| 话题里回复“收到：<原文>” | 第 2.2 节 | 自测的回声那一步；`feishu-receive.test.ts` 的 “one-to-one messages go to claim, in the main chat and in a topic: …”；真插件：`feishu-receive-real.test.ts` 的 “a message from the user in the main chat, pushed by the fake Feishu as an event frame: …” |
| 点按钮弹出提示并改卡片 | 第 2.3 节 | 自测的卡片和按钮那一步；`feishu-clicks.test.ts` 的 “a click goes to inbound.click with the operator, …”、“the real plugin, its shells against the local fake Feishu: …”；`wiring.test.ts` 的 “a click through the bridge’s entry: …” |
| 移出白名单后点按钮被拒 | 第 2.4 节 | 自测里点击被拒的那一步；`feishu-clicks.test.ts` 的 “the entry’s outcomes: off the allowlist, refused; …”；`core-entry.test.ts` 的 “a card click by an operator not on the allowlist answers unauthorized and does not call card.action” |
| 流式卡片 | 第 2.5 节、第 4 节 | 自测的流式和长流式两步；`feishu-stream.test.ts` 全文件；`feishu-contract.test.ts` 的 “stream makes a card entity in streaming mode and sends the message that shows it, …”（两边各一遍）；`feishu-plugin.test.ts` 的 “a plugin that lists the feishu service in deps streams a card through the kernel: …” |
| 拉历史 | 第 2.6 节 | 自测的历史那一步；`feishu-actions.test.ts` 的 “history of the main chat asks for its messages …”、“history of a topic asks for its messages newest first, by no time”、“a page has a cursor only when …” |
| V11 和调研留下的各项，规格照实改 | 第 3、4、5 节 | 规格 §8.1（`pingTimeout` 30 秒、握手 15 秒：`feishu-long-connection.test.ts` 的 “the limits on Feishu: …”、“a connection whose peer stops answering its pings …”、“a handshake that hangs …”）、§8.7（3 秒：`feishu-clicks.test.ts` 的 “a handler that has not answered within 3 s: …”）、§16.3（1000040345：`feishu-receive-real.test.ts` 的 “the real plugin, its endpoint answering 1000040345 …”）、§21 V11 一行都已改，对过 |

**计划 M5 第 1–7 条**

1. 收发接口和测试接缝：七个动作、`FeishuError`、令牌和两个钩子是 `feishu-plugin.test.ts` 的 “the contract: the feishu service with its actions, …”；构造函数收三个端口、`index.ts` 用真端口是 “index.ts makes the plugin on its real ports, without activating it: …”；缓存目录是 `reports.test.ts` 的 “a plugin's cacheDir is <cache root>/<its name>, its own, …” 和 `cli.test.ts` 的 “the directories of spec §3.3 are under the home directory”；本机假飞书、假服务和契约是 `feishu-contract.test.ts` 的两个 `describe` 和 “the local fake Feishu holds CardKit’s requests to its rules, …”；开发包 1.78.0 和编码帧的开发依赖是 `dependencies.test.ts` 的 “two runtime dependencies, each pinned at an exact version: …”、“three dev dependencies, …”；`feishu.app_id` 必填是 `config-schema.test.ts` 的 “feishu.app_id is required with the plugin turned off as well” 和 `config.test.ts` 的 “without feishu.app_id at start the bridge stalls, …”（`VALID_CONFIG` 是 `test/helpers.ts` 的夹具，没有测试）。
2. 长连接管理：内核 `optional` 是 `packages/kernel/test/order-and-blame.test.ts` 的 “X5-opt-hook-hides-wrong-kind, …”、“X5-opt-hook-not-inactive: …”、“X5-opt-name-excuses-missing: …”，信号是 `packages/kernel/test/fragments-calls.test.ts` 的 “F-signal-aborted-after-dispose …”、“F-signal-abort-deferred …”；读密钥是 `feishu-keychain.test.ts` 全文件和 `feishu-plugin.test.ts` 的 “a keychain without the secret fails feishu's setup: …”、“each generation reads the secret once, in its setup(): …”；凭据被拒是 `feishu-connection.test.ts` 的 “Feishu refusing the credentials: …”；每一代自己建、自己关是同一文件的 “at start …”、“plugins.feishu turned off: …”、“a new App ID: …”、“a new App ID whose generation cannot be built …”；第一次 `await` 之前交给核心是 `feishu-receive.test.ts` 的 “claim is called before the handler awaits anything, …” 和 `feishu-clicks.test.ts` 的 “a click and a menu event go to the entry before anything is awaited: …”；先建后关、按实例记连上的时刻、60 秒重建、`feishu.connection` 和报状态是 `feishu-connection.test.ts` 的 “a fatal error: …”、“the SDK reconnecting by itself: …”、“a generation whose connection comes up while staged …”；唤醒、时钟跳变是 `feishu-wake.test.ts` 的 “the contract: power/event, …”、“feishu taps power/event, …”、“a full wake builds the connection anew …”、“a clock jump builds the connection anew …”；日志适配器是 `feishu-sdk-log.test.ts` 全文件。
3. 发送队列：`feishu-queue.test.ts` 的 “a bucket sends at most 5 a second: …”、“patch goes in its message's bucket: …”、“a bucket has one request out at a time: …”、“a rate limit stops its bucket alone, …”、“patches of a message merge by its merge key: …”、“in a bucket, P0 goes before P1 …”、“send and reply carry a uuid: …”、“a queued request that fails for now is retried 1, 2 and 4 s apart, …”、“a request answered 99991663 goes again with a new token …”、“stopped, the queue gives up what it has not sent: …”；CardKit 的桶是 `feishu-stream.test.ts` 的 “a card entity's bucket sends at most 10 a second: …”；10 秒超时是 `feishu-open-api.test.ts` 的 “a request with no full answer within the limit …”、“by default the port goes to Feishu's open API, each request given 10 s”。“不落库”“不拆消息”是设计，没有可测的行为。
4. 消息形态和收消息：`feishu-queue.test.ts` 的 “send posts a message …”、“reply posts to the message's reply endpoint: …”、“patch puts a card in place …”；`feishu-actions.test.ts` 的 “upload sends a picture …”、“upload sends a file …”、“download asks for a picture as type image …”、“each download first sweeps the cache: …”、“a download is kept 7 days …”，`feishu-plugin.test.ts` 的 “each generation's setup() sweeps the attachment cache …”；流式模式到期后重开在测试应用上确认了（记录第 4.1 节），门槛里是 `feishu-stream.test.ts` 的 “a write that finds the streaming closed, …”；只交单聊、`claim` 之后应答、群消息、机器人和系统消息是 `feishu-receive.test.ts` 的 “one-to-one messages go to claim, …”、“claim is called before the handler awaits anything, …”、“a group's message goes to feishu.inbound's subscribers …”、“a bot's message and a system message …”；附件列表进 `claim` 是 `core-attachments.test.ts` 的 “a message with a picture and a named file is registered with both: …”；富文本是 `feishu-normalize.test.ts` 的 17 个 “ticket 29's sample <夹具>: …”；不为撤回、表情回复注册处理函数是 `feishu-receive.test.ts` 的 “of the events Feishu sends, the plugin has handlers for messages and menu clicks alone …”。
5. 卡片回调：`core-card-answer.test.ts` 的三条（提示加卡片、`{}`、`undefined`）和 `core-wiring.test.ts` 的 “inbound.click past the entry: …”；五种结果是 `feishu-clicks.test.ts` 的 “the entry’s outcomes: …”，3 秒是 “a handler that has not answered within 3 s: …”，流式卡片只回提示是 “a click on a card that streams is answered with the toast its handler gave alone, …”。
6. 配对：`core-pairing.test.ts` 的 “a code is six digits, valid for 10 minutes; …”、“a stranger sends the code: …”、“an allowlisted sender’s six digits are no try: …”、“a stranger’s five or seven digits, …”、“the fifth wrong try voids the code: …”、“the write-back refuses a stranger’s code: …”；管理端点是 `pair.test.ts` 的 “POST /admin/pair issues a code: …”、“a bridge stalled by a configuration that does not validate issues no code: …”；回复那条消息是 `feishu-receive.test.ts` 的 “a pairing code in the main chat pairs, …”；`pair` 每秒问一次和各个结局是 `cli-pair.test.ts` 的 “pair prints the code, …”、“five wrong tries use the code up: …”、“the code expires unsent: …”、“config.yaml broken as the code comes: …”，子进程是 `feishu-cc-pair.test.ts` 对应的几条。
7. 从 M4 接过来的：`topic.create` 是 `wiring.test.ts` 的 “bindings.ensure through the bridge: …” 和后面七条；建话题失败不当场重试是设计，失败那条路是 “no plugin answers topic.create for a form’s session: …”；连上的时刻随消息交给 `claim` 是 `core-entry.test.ts` 的 “a message created 2 s after its connection came up is live; …” 和 `feishu-receive.test.ts` 的 “one-to-one messages go to claim, …”；菜单点击去重是 `feishu-clicks.test.ts` 的 “a menu event goes to inbound.menu …”、“the ID of a menu event is kept for a day: …”；报状态端口是 `reports.test.ts` 的 “the factory gets a report port bound to its plugin: …”；收养在 2026-12-16 设计评审后去掉了，旧一代的监听随它的连接关掉是 `feishu-connection.test.ts` 的 “a new App ID: …”。

**对不上的**（都是实测没做成，不是缺测试；都写进了计划 M5 的“状态”段，前两项挪到了 M7）：
- 手机端发来的富文本带不带语言层：要用户拿手机（记录第 3.7 节），计划 M7 第 7 条。
- 用户发来的附件下载时的响应头：只测了机器人发的（记录第 3.6 节），计划 M7 第 3 条。
- 令牌接口限流时回什么：没撞到（记录第 3.8 节），两种回法都按限流等。
- 200810：真飞书上没撞到（记录第 4.3 节），句柄的重试只在门槛里测过（`feishu-stream.test.ts` 的 “a call Feishu refuses while a card callback's interaction holds the card (200810) …”）。
- 插件停下时内核排空 5 秒后作废发送：只在本机手测过一次（票 27 的 Comments）。

**票的状态**：票 15–34 和 36 逐张看过，`Status:` 都是 `resolved`，验收框都勾了（各 6 到 14 个，没有空框）；分支上都有各票的提交。

**证据标签**（规格）：
- [设计] 改成 [已测试]，11 处：§3.5 `status` 里 `feishu` 报的那句；§8.1 启动时连不上 `status` 也有“正在连接”；§8.2 响应头不是正数时等 1 秒、没有错误码的回答算长期失败；§8.7 菜单事件 ID 有新的来时才清（“不设定时器”仍是 [设计]）；§8.8 一帧里某次调用失败后剩下的不发、`write` 跟着帧落定，一帧只重新打开一次，服务的 id 是 `feishu`；§8.9 两个假飞书对超过 30 KB 的卡片回 200860（怎么量仍是 [设计]）、本机假飞书守 CardKit 的规矩；§19“M5 的接缝”的插件逻辑那一条。
- 反方向：规格里 543 处英文引文逐个对过测试名，510 处找得到；找不到的 33 处都不是测试名（协议原文、飞书和开发包的错误文字、日志里的话），不用改。改对 1 处路径（§8.9 的 `test/fixtures/feishu-real.ts` → `real-feishu.ts`）。删掉 §3.3“附件缓存”末尾过时的一句（“没在真飞书上看过，M5 验收拉附件时看”[设计]）：同一格前面已经写了票 34 的实测。没有要降级的。
- 其余 M5 各节的 [设计] 都是理由、取舍或代价，或者确实没有测试（比如“不落库”“桥接程序退出时不等直接调的请求”“读不懂的菜单值也删”“没有 `event_id` 读成空串”），照留。

**计划**：M5 一节末尾加了“状态（2026-12-17）”段，完整检查那一条留成占位 `【完整检查：主会话填】`。推迟到 M7、M10、M11、M12、M13 的各项逐项对过，都在。验收留下的三件补进了 M7 第 3 条（用户发来的附件的响应头）、第 7 条（手机端的富文本）和 M10 第 5 条（合盖睡眠时探针的记录）；第 3 节第 17 项写明已告知。

**给主会话的**：`CONTRIBUTING.md`“The quality gate”里完整检查的用时仍是 M4 81253d8 那次的 5 小时 12 分（M4“以后再议”最后一条说下次改 `docs/` 以外的文件时一起改，M5 没改）。它在 `docs/` 以外，要改就得在完整检查之前改；状态段里写成“留到以后”，改了就把那一条删掉。

2026-12-17，本票的变异基线部分（分支 `m5-mut-gaps`，起点 9f1b51c；只补测试和规格，没改 `src/`）：为最后那一次 `npm run baselines -- mutator --migrate=<文件>`（约 6 小时）一次过，先把要处理的幸存者都处理掉，写好迁移文件并离线重放。没跑 `npm run baselines`、`check:full`、catalog，没手改任何基线文件。

**输入：全仓的变异探测**（主会话在工作树 `simples-m5-mut`、e6c7ea3 上跑的 `npm run check -- mutator catalog`，比最终代码早）。快照先整份拷了出来再动那个工作树。用 `scripts/src` 的 `identify` + `judgeMutations` 离线重放这次的快照（脚本在 scratchpad `m5-gaps/replay.ts`）：
- 内核、mod、`scripts`：和基线对得上。内核重放出的 2 条 worse 是复看在完整副本里杀掉的 `Runtime.build` 第一行两个 `&&`→`||`（M4 票 43 记过，杀它们的是 `types.test.ts`，mutator 的工作进程不跑），日志里这一步也是“2 of 25 survivors killed in a full copy”；mod 8 对 8，`scripts` 26 对 26。这三个工作区在 e6c7ea3 之后没有改动（`git diff --stat e6c7ea3 9f1b51c -- packages/kernel packages/mod scripts` 为空），所以它们的探测快照就是最终代码的。
- 桥接程序：1403 个变异，幸存 101，复看 0 个被杀。拿 e6c7ea3 的源码重放，得出的 11 条 `survived` 和 4 条 `gone` 和日志逐字一样。

**探测的 12 项，逐条**：
1–3. `src/cli/admin.ts` `postToSocket` 的三个（`statusCode ?? 0` 的 `??`→`||` 和 `0`→`1`，`codeOf(error) ?? ''` 的 `??`→`||`）：就是基线里 `src/cli/cli.ts` `askStatus` 的三条，票 22 把这段搬进了 `admin.ts`。迁移：`cli.ts#askStatus` → `admin.ts#postToSocket` 一个移动，三条各用 `entry`（从基线文件逐字取）+ `now` 钉住（两条 `??`→`||` 只差原文，不钉的话配对不分先后，标签可能跟错），标签照旧。
4. `src/core/core.ts` `Core.constructor` 的 `threads: ports.threads ?? { create: noThreads },`：票 18（f57db51）把 `threads` 改成必给的端口，这一行没了，现在是 `threads: ports.threads,`。代码本该去掉，改写时作为 `gone` 丢掉，不用迁移。
5–6. `Driver.setAside` 的 `?.`→`.`（defensive：这一批是 `upgrade()` 从 `running()` 里挑的，`running()` 只数驱动装的插件，`installed` 只在生命周期队列的项里变，这次重载就是正在跑的那一项）和 `??`→`||`（equivalent：端口是对象）。票 17 预计到的。
7–8. `Bridge.pluginViews` 的 `report: this.driver?.reported(name) ?? null,` 的 `?.`→`.`（defensive，理由同旁边 `held` 那一行已有的条目）和 `??`→`||`（equivalent：`reported()` 给对象或 `undefined`）。票 17 预计到的。
9. `Driver.retryFailed` 的 `?.`→`.`（defensive：`report()` 只对刚提交的这一批和 `newly()` 认出装着的插件调它）。票 17 预计到的。
10. `connection.ts` `Instance.constructor` 的 `this.up = false` 改 `true`：equivalent。`up` 只读留着的那个实例的（`lost`），实例只在 `up()` 里成为留着的那个，`up()` 先把它设成 `true`，初值从来没人读。
11. `attachments.ts` `header` 的 `headers[name] ?? ''` 的 `??`→`||`：equivalent，头的值是字符串或没有，空串两边都给空串。
12. `connection.ts` `reasonOf` 的 `===`→`!==`：**缺测试**。变异后 `reasonOf` 总是 `undefined`，`same()` 只比状态，断开着换原因（断网之后开发包放弃、重建的又被拒了凭据）一声不吭，`status` 一直印“网络断了”。补了 `feishu-connection.test.ts` 的 “disconnected for one reason, then another: …”（9045bb4），手工打上变异时失败（`status` 那一句仍是“网络断了”），下面的部分运行里它也被杀。规格 §8.1 加了一句并标上测试。

**部分 mutator**：在 `simples-m5-mut` 里切到 9045bb4，只变异 e6c7ea3 之后改过的 17 个桥接程序源文件（`cli/pair.ts`，`host/` 的 `bridge`、`clock`、`contract`、`driver`、`reports`、`server`，`plugins/feishu/` 的 `api`、`cardkit`、`clicks`、`connection`、`index`、`long-connection`、`plugin`、`queue`、`sdk-log`、`stream`）。驱动是重写的（scratchpad `m5-gaps/ws-mutator.ts`，票 54 的旧驱动已不在）：调门槛自己的 `runCheck(['mutator'])`，`test` 和 `mutator` 两步只看桥接程序（`measured` 照看全部工作区，不然它报别的包不是工作区而失败），把 mutator 命令行末尾的 `src` 换成这 17 个文件，`quality/` 下的写入一律拦下；`caffeinate -is nice -n 15`，`FEISHU_CC_GATE_PROCESSES=4`（每个变异体的测试并发被预算压到 1）。第一次因为 zsh 不拆分未加引号的变量，17 个文件成了一个参数，mutator 回 “No source files to mutate.”，作废重跑。
- 19:26–22:37，mutator 步骤 11403.6 s（约 3 小时 10 分），机器同时有别的负载（load 8–25）。522 个变异（`contract.ts`、`index.ts`、`plugin.ts` 没有变异点），幸存 35，4 个金丝雀全绿，复看 0 of 35 被杀。15 个不在基线里：
  - 上面第 5–10 项的 6 个（`reasonOf` 被新测试杀了）；
  - `api.ts` `Api.attempt` 的 `this.held?.token` 的 `?.`→`.`：**缺测试**。两个请求拿同一个令牌、同时回 99991663，前一个清了令牌、新的还没取到，后一个就读到 `undefined`；变异后这次调用抛 `TypeError`。原来那条两个请求的测试是新令牌取到之后后一个才回来。补了 `feishu-api.test.ts` 的 “two requests out with the same token, both answered 99991663 at once: …”（3148b69，两条测试共用 `twoOut`），手工打上变异时失败（`Cannot read properties of undefined (reading 'token')`），规格 §8.2 加了一句；
  - `bridge.ts` `feishuDown` 的 `driver.held(FEISHU)?.message` 的 `?.`→`.`：**缺测试**。故障边界一分钟后重试时先结束停用，等内核处理完上次的停用（插件的 `dispose()` 跑完）才启用，这段时间插件是 `disabled`、没有内核给的原因、宿主也不再停用它；变异后这时要码就抛错。补了 `pair.test.ts` 的 “a code asked for while the feishu plugin, paused by the fault boundary, is being enabled again a minute later: …”（59343aa；配对的替身插件的 `dispose()` 等测试放行，`broken` 可以不等空闲），手工打上变异时失败（`TypeError … reading 'message'`；变异下这个测试要 15 秒才结束，替身的 `dispose()` 一直没放行，等内核的时限），规格 §16.3 写了这时答什么；
  - `sdk-log.ts` `formsOf` 的 `[0, 1, 2]` 的 `0`→`1`：**缺测试**。长度不是 3 的倍数的密钥、在 base64 一组的开头、后面还有字节时，整段编码的末尾带着后面的字节，对不上，靠偏移 0 那一份抹；原来那条测试的密钥 24 字节，偏移 0 的那一份就是整段编码。补了 `feishu-sdk-log.test.ts` 的 “given an App Secret whose length is no multiple of three, …”（8192953，22 字节的密钥，前面 6 和 9 个字节），手工打上变异时失败（base64 原样留着），规格 §17 加了一句；
  - 其余 6 个，作 `new`：`pair.ts` `pausedAsk` 的 `codeOf(error) ?? ''`（equivalent，同 `postToSocket` 那条）；`bridge.ts` `feishuDown` 的 `plugin.reason ?? …` 的 `??`→`||`（equivalent，内核给的原因从不是空串）；`Bridge.feishuDown` 的 `driver === undefined || engine === undefined` 的 `||`→`&&`（equivalent：`goOn` 在同一段同步代码里一起设这两个，之后谁也不清，要么都有要么都没有）；`Bridge.feishuLine` 的 `this.driver?.reported(FEISHU)` 的 `?.`→`.`（defensive：只在 `feishuDown` 认定插件在运行之后调，那时一定有驱动）；`connection.ts` `Link.constructor` 的 `this.rebuilds = 0` 的 `0`→`1`（equivalent：`rebuilds` 只在“开发包放弃了重连”那一句里读，进这个状态只能经 `become()`，它先把 `rebuilds` 清零）；`Link.close` 的 `this.cancelMidnight?.()` 去掉 `?.`（defensive：`close()` 只关内核留下的 `Link`，`start()` 和 `ctx.resource()` 在同一段同步代码里，设置的信号中止后 `ctx.resource()` 就拒绝，所以 `start()` 时信号没中止，`tell()` 跑了 `show()`，`cancelMidnight` 一定有了）。
  - 其余 20 个都是基线已有的条目，原文没变（`Bridge.stalled`、`Bridge.status`、`Bridge.pluginViews` 的 `reason`/`held`、`Bridge.goOn`、`sessionScopes`、`Driver.again`、`Driver.retried` 四条、`Driver.submit`、`Driver.use`、`Driver.report`、`inSession`、`server.ts` 两条）。部分运行判失败只因为没变异的文件的基线条目报 `gone`。
- **确认运行**：补完测试之后，在 8192953 上用同一个驱动只变异 `host/bridge.ts`、`plugins/feishu/api.ts`、`plugins/feishu/sdk-log.ts`（三个新测试针对的文件；`connection.ts` 的测试已在上一次运行里）。22:38–23:36，mutator 步骤 3454.6 s。152 个变异，幸存 14，4 个金丝雀全绿，复看 0 of 14 被杀。三个缺测试的变异都被 mutator 杀了；`api.ts`、`sdk-log.ts` 没有幸存者；`bridge.ts` 的 14 个是上一次的 15 个去掉 `feishuDown` 的 `?.`，其余一个不差。

**迁移文件**（不入库）：scratchpad `m5-gaps/migration.json`。一个移动（`cli.ts#askStatus` → `admin.ts#postToSocket`），三条 `entry` + `now`，13 条 `new`（equivalent 8、defensive 5，各带一句理由；没有 gap）。`parseMigration` 校验通过；每条 `entry` 和基线逐字节一致（从基线文件取的），每条 `new` 和 `now` 的原文在所在函数里恰好出现一次（`this.rebuilds = 0` 和 `this.cancelMidnight?.()` 在 `connection.ts` 里各出现两次，另一次在 `become()`、`show()` 里，门槛按函数加原文认，不冲突）。

迁移文件的内容（scratchpad 可能被清，以这里为准）：

```json
{"moves": [{"from": "packages/bridge/src/cli/cli.ts#askStatus", "to": ["packages/bridge/src/cli/admin.ts#postToSocket"]}], "survivors": [
  {"entry": {"in": "packages/bridge/src/cli/cli.ts#askStatus", "from": "0", "to": "1", "line": "resolve({ status: response.statusCode ?? 0, body })"}, "now": {"in": "packages/bridge/src/cli/admin.ts#postToSocket", "line": "resolve({ status: response.statusCode ?? 0, body })"}},
  {"entry": {"in": "packages/bridge/src/cli/cli.ts#askStatus", "from": "??", "to": "||", "line": "if (['ENOENT', 'ECONNREFUSED'].includes(codeOf(error) ?? '')) resolve('unreachable')"}, "now": {"in": "packages/bridge/src/cli/admin.ts#postToSocket", "line": "if (['ENOENT', 'ECONNREFUSED'].includes(codeOf(error) ?? '')) resolve('unreachable')"}},
  {"entry": {"in": "packages/bridge/src/cli/cli.ts#askStatus", "from": "??", "to": "||", "line": "resolve({ status: response.statusCode ?? 0, body })"}, "now": {"in": "packages/bridge/src/cli/admin.ts#postToSocket", "line": "resolve({ status: response.statusCode ?? 0, body })"}},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.setAside", "from": "?.", "to": ".", "line": "const replaced = batch.flatMap((plugin) => this.installed.get(plugin.name)?.port ?? [])"}, "class": "defensive", "note": "the batch is upgrade()'s plugins that running() found, which counts only plugins the driver installed, and the installed map changes only in the lifecycle queue's items, of which this reload is the one running; the ?. is for get()'s type"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.setAside", "from": "??", "to": "||", "line": "const replaced = batch.flatMap((plugin) => this.installed.get(plugin.name)?.port ?? [])"}, "class": "equivalent", "note": "an installed plugin's port is a ReportPort object, never falsy, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.pluginViews", "from": "?.", "to": ".", "line": "report: this.driver?.reported(name) ?? null,"}, "class": "defensive", "note": "pluginViews runs only with an explain(), that is with an engine, which goOn sets together with the driver; the ?. is for the type"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.pluginViews", "from": "??", "to": "||", "line": "report: this.driver?.reported(name) ?? null,"}, "class": "equivalent", "note": "reported() gives a PluginReport object or undefined, never another falsy value"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.retryFailed", "from": "?.", "to": ".", "line": "this.installed.get(name)?.port.stop()"}, "class": "defensive", "note": "report() calls it only for a plugin of the batch just committed or one newly() finds installed, so the record is always there; the ?. is for get()'s type"},
  {"new": {"in": "packages/bridge/src/plugins/feishu/connection.ts#Instance.constructor", "from": "false", "to": "true", "line": "this.up = false"}, "class": "equivalent", "note": "up is read only of the kept instance (lost), and an instance becomes the kept one only in up(), which sets up = true first, so its first value is never read"},
  {"new": {"in": "packages/bridge/src/plugins/feishu/attachments.ts#header", "from": "??", "to": "||", "line": "return headers[name] ?? ''"}, "class": "equivalent", "note": "a header's value is a string or absent; an empty one gives '' either way"},
  {"new": {"in": "packages/bridge/src/cli/pair.ts#pausedAsk", "from": "??", "to": "||", "line": "if (CUT.includes(codeOf(error) ?? '')) return 'unreachable'"}, "class": "equivalent", "note": "codeOf gives a string or undefined; '' and undefined are both not in CUT"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#feishuDown", "from": "??", "to": "||", "line": "if (!running(plugin.state)) return inactive(plugin.state, plugin.reason ?? driver.held(FEISHU)?.message)"}, "class": "equivalent", "note": "a reason the kernel gives is never empty (activation of <plugin> failed…, the unmet dependencies, kernel closed, activating), so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.feishuDown", "from": "||", "to": "&&", "line": "return driver === undefined || engine === undefined ? UNBUILT : feishuDown(driver, engine.explain())"}, "class": "equivalent", "note": "goOn sets the driver and the engine in one synchronous run and nothing clears them, so both are undefined or neither, and || and && agree"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.feishuLine", "from": "?.", "to": ".", "line": "const report = this.driver?.reported(FEISHU)"}, "class": "defensive", "note": "feishuLine runs only after feishuDown found the feishu plugin running, which it cannot without the driver (UNBUILT then); the ?. is for the type"},
  {"new": {"in": "packages/bridge/src/plugins/feishu/connection.ts#Link.constructor", "from": "0", "to": "1", "line": "this.rebuilds = 0"}, "class": "equivalent", "note": "rebuilds is read only in the line of a connection the SDK gave up on, and the state becomes that only through become(), which sets rebuilds to 0 first, so its first value is never read"},
  {"new": {"in": "packages/bridge/src/plugins/feishu/connection.ts#Link.close", "from": "?.", "to": "", "line": "this.cancelMidnight?.()"}, "class": "defensive", "note": "close() runs only for a Link the kernel kept, which start() has shown: start() runs in the same synchronous step as ctx.resource(), which refuses once the setup signal has aborted, so tell() runs show() and cancelMidnight is set; the ?. is for the field's type"}
]}
```

**离线重放**（`replay.ts`：没改的文件用探测的快照，改过的 17 个用部分运行的快照，其中 `bridge.ts`、`api.ts`、`sdk-log.ts` 用确认运行的，源码是本分支 HEAD，`src/` 和 9f1b51c 相同；快照里每个变异的字节位置都和现在的源码对得上，problems 0）：桥接程序 1468 个变异、幸存 106，problems 0，**worse 0**，**stale 1**（就是第 4 项那条 `gone`，改写时丢掉），uncovered 0，13 条 `new` 都对上，3 条 `entry` → `now` 照钉的配对；重写后的桥接程序基线 94 → 106 条。不带迁移重放是 19 条 worse（16 条没列的加 3 条被杀的）和 4 条 stale，和上面一一对得上。

**注意**：
- 最后那一次的复看会对迁移里每条 `new` 被 mutator 记成杀死的再跑一遍全部测试，只有再失败才算杀死；但只要有一条 `new` 真被杀了（不是负载造成的），整个改写就失败。本次部分运行的复看 0 of 35 被杀。
- 没测：最后那一次真正的改写；完整检查。桥接程序之外的工作区只靠探测的快照（代码没变）。
- 证据在 scratchpad `m5-gaps/`：探测的快照（`discovery-snapshots/`）、两次部分运行的快照和日志（`partial2-*`、`partial3-*`）、驱动 `ws-mutator.ts`、重放 `replay.ts`、校验 `validate.ts`、重放输出 `replay-final.txt`。

2026-12-18，主会话收尾：
- 合并变异部分（5ef7e83），`npm run check` 通过。
- 基线改写：`npm run baselines -- mutator --migrate=<上面的迁移文件>`，在 5ef7e83 上，2026-12-17 23:42 到 12-18 06:58，一次通过。mutator 26 085 秒；复看内核 2/25、桥接程序 0/106、mod 0/8、`scripts` 0/26，复查的杀死各 0/0。打印的变化和离线重放一致：3 条 `migrated`（`askStatus` → `postToSocket`），13 条 `new` 各带类别和理由，1 条 dropped（`Core.constructor` 的 `threads ??`）。桥接程序变异基线从 94 条变成 106 条；`unmeasured-baseline.json` 还是那 66 条，只换了顺序（逐条比过）；内核、mod、`scripts` 的基线没变。同一提交改了 `CONTRIBUTING.md`“The quality gate”的用时：e9048ea。
- 完整检查：`npm run check:full` 在 e9048ea、干净的工作树上通过，2026-12-18 07:00:46 到 15:31:10，mutator 29 276.6 秒、catalog 1 258.9 秒，机器同时有别的负载（load 一度 20–30），记录写进 `refs/notes/full-check`。`npm run check:recorded` 返回 0。
- 独立评审：M5 的交付由新开的 Opus 子代理评审过一次，引出的修改由 Opus 子代理复看两轮（97f0f3f、ff21bdc、f5b69bd，见计划 M5“状态”段）。之后加的四条补测试（变异部分）只加测试和规格句子、没改 `src/`，没有单独再评审；它们在基线改写和完整检查里都跑过。
- 计划 M5“状态”段填上完整检查的结果，删掉“留到以后的”那条 `CONTRIBUTING.md` 用时；本票验收全部勾上，关票。
