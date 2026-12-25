# 04: 长轮询怎么挂、放手时答什么；启动后的 5 秒从哪一刻数；`setup()` 里报哪些会话的 `liveness`；“该问的人”和问错了人时的 30 秒；mod 上报的事件翻成哪个核心动作

Type: grilling
Status: resolved
Blocked by: 03

## Question

1. **挂着的长轮询**：按会话和实例记在适配插件的内存里；核心经 `agent.adapter` 发 `{ op: 'listableChanged', sessionId }`、接管变了、选中的成员变了、持有者换了时，哪些挂着的要立刻答（规则 4 列了三种情形）。放手信号触发时答的“没有新东西”对持有者、待命、选中未注册的各是什么（规则 4：立刻答“没有新东西”的轮询，mod 隔一秒再来）。
2. **5 秒从哪一刻数**：`docs/spec.md` §3.4、§7.2 已定从“会话端点可用（适配插件的处理函数挂上）”算、由适配插件执行，这里只定认哪个信号：工厂收到的 `current` 兑现（`docs/spec.md` §5.2“工厂收到的东西”），还是 `setup()` 开始。同一插件换代（成员表在插件存储里跨代延续）、故障边界 60 秒后重试（`current` 已兑现过）各要不要重新等 5 秒。
3. **`setup()` 里报 `liveness`**：票 54 要适配插件在 `setup()` 里按规则 17 查过成员就报各会话的 `liveness`（§4.3“票 36 的实现”的“没报上”）。规则 18 又说启动后至少等 5 秒才下“没有合格成员”“没有进程在场”的结论。所以 `setup()` 里能报的只有 `attached`（存着的成员里有进程在跑的合格成员）？`detached`、`blocked` 等 5 秒后再报？状态库丢了、插件存储是空的时报什么。核心里有 `liveness`、适配插件存储里却没有它的成员的会话（比如上次所知是 `detached`）怎么处置。
4. **“该问的人”**：`delivery.confirm(commandId, instance, isRightAsker)` 的 `isRightAsker` 由适配插件判，`docs/spec.md` §4.3 已写明判据（问的是持有者的最新实例、会话不在交接中）。剩下的是 `docs/plan.md` M4“以后再议”的那条：`sent` 被问错了人而转回 `queued`、重新判断时，等报上的 30 秒计时从头开始。要不要沿用原来的 `waiting_since`，像票 36“`queued` 的当前尝试被问 `start`”那样原样带过去。
5. **事件翻成核心动作**（规则 3）：`activity` → `sessions.setState`；`turn.start` → 写 `prompt_id`，并记下 `turnId` 和 `promptId` 的对应（§7.4 第 5 条，供中断用）；`turn.complete` → 带 `ended` 的 `setState`（`interrupted` 的判法等票 02）；`session.end` → 只当提示（规则 11）；`used` → 规则 2。持有者在交接中、注册带来的快照和随后重复的事件怎么合（规则 3：“apply each so that applying it twice changes nothing”）。`text` 事件归票 10。
6. **票 54 没测的几种**：`docs/plan.md` M4“以后再议”列了：宿主接缝上故障边界 60 秒后重试成功、删掉插件目录、一直停用、因依赖变 `inactive`；升级被内核拒绝时新一代 `setup()` 里的报到算作旧一代的；`setup()` 里报了、随后启动失败的适配插件，报到留着、重试成功时一起算数。真的适配插件接上之后，哪几种补宿主接缝的测试，用真的还是继续用夹具 `test/fixtures/wiring-plugins/` 里的假适配插件。

需要用户定：否。第 4 项的计时只差几秒钟的等待上限，属于技术细节。

## 为什么还没定

- `docs/plan.md` M6 第 1 条“从 M4 接过来、在这里定的”：会话端点是 `local.endpoint` 的处理函数，挂着的长轮询在放手信号触发时立刻按“没有新东西”作答；规则 18 的“至少等 5 秒”从处理函数挂上那一刻算；`delivery.confirm` 的“该问的人”由适配插件判；适配插件在 `setup()` 里查过成员就报 `liveness`。
- `docs/spec.md` §4.3“票 36 的实现”的“没报上”：报到属于报它的适配插件，`setup()` 里报的从宿主说它在运行那一刻起算数（票 54）。规则 18（`packages/mod/src/protocol.ts`）：“Wait at least as long as the mod's longest backoff after starting before saying a session has no eligible or no present member”。两处合起来，`setup()` 里报 `detached`、`blocked` 和规则 18 冲突，报 `attached` 不冲突 [推断]。
- `docs/spec.md` §4.3“票 34 的实现”的“`confirm` 回 `void` 的各格”：`sent` 而 `isRightAsker` 为假 → 重新排队，重新排队一律按 §4.4“要点”重新判断去向。`docs/plan.md` M4“以后再议”：“`delivery.confirm` 把问错了人的 `sent` 行转回 `queued` 时，等报上的 30 秒计时从头开始。M6 由适配插件判‘该问的人’时一起看。”
- `docs/spec.md` §4.3“票 36 的实现”的“`queued` 的当前尝试被问 `start`”：那一格不经判断，`waiting_since`、`waiting_for` 原样带过去，理由是“重判会从此刻重新计时”。
- `packages/bridge/src/core/model.ts` 的 `SessionRequest` 现在只有 `listableChanged`、`resume` 两种 `op`；`ActivityUpdate`、`TurnEnd`。
- `docs/spec.md` §5.2“工厂收到的东西”的 `current`：对象第一次成为插件当前的那一个时兑现，升级被拒的永不兑现；重试时已兑现过，新的 `setup()` 一开始就算当前的。
- `docs/plan.md` M4“以后再议”的“票 54 没测的”：“上面几种都等 M6 的适配插件接上时，在宿主接缝上补测试。”

## 已知的选项

- **5 秒的起点**：(a) `current` 兑现：正好是处理函数开始接请求的时刻，重试时就是 `setup()`；(b) `setup()` 开始：早于挂上，升级被拒的那一代也数，可能提前下结论 [推断]。换代：成员都在、mod 的轮询照常转到新一代，不必再等 [推断]；重试：故障期间 mod 一直得 404、在退避，要等。
- **`setup()` 里报什么**：(a) 只报查到合格成员的 `attached`，其余 5 秒后再报：没报上的会话的话按“没报上”最多等 30 秒，5 秒内报上就不受影响；(b) 照票 54 的字面全部在 `setup()` 里报：会在 mod 重新注册之前把会话判成 `detached`、发起续接，与规则 18 相抵。
- **问错了人的计时**：(a) 带过去：改核心，判断之外多一处特例；(b) 照旧从头算：一句话最多等 60 秒左右，只在交接、换代这类几秒钟的窗口里发生 [推断]。
- **票 54 的补测**：(a) 用真的适配插件在宿主接缝上各测一次（真的插件要配假的进程表等端口，票 01）；(b) 继续用夹具：它们走的是同一条 `committed` 和 `Adapters.changed`，真的插件只多 `setup()` 里报什么。

## 建议（待主会话定）

建在票 03 的建议上：读进程同步，成员整份存在一个键里，每一代在 `setup()` 里从存储重建，持有者先当“选中”。

1. **挂着的轮询：放在内存里，按会话记。**
   - 什么时候重查：三种都对那个会话里挂着的轮询重查一遍规则 4 的三个条件（同参考桥接程序的 `ReferenceBridge.pollReady`），成立的当场答：
     - 核心经 `agent.adapter` 发 `listableChanged`，处理函数回 `true`；
     - `root` 上挂的 `takeover.changed` 到了；
     - 改了成员的事务提交了：注册、离开、`used`、每 2 秒的检查去掉了一个结束的进程。
   - 放手信号到时：答“挂到 25 秒到点时会答的那个”，也就是参考桥接程序的 `pollAnswer` 当场算一次：持有者得 `holder`，带接管状态和此刻可列的命令；待命得 `standby`，带持有者的进程号和接管状态。选中未注册的、不认识的、被取代的，进来那一下就当场答了，不会挂着。
   - 不能答空的 `commands`：mod 会把手上没列出的命令扔掉（规则 8 末句）。
   - 可选，不在本票定：`held` 里有一条已经不可列（被撤回）时也当场答，可以了结 plan M6“mod 合并后再议”第一条（最多晚约 51 秒才知道）。代价是规则 4 加一种情形（只改桥接程序一侧），还要多挂一个 `inbound.state` 来触发。交给票 05 一并看。

2. **等待从 `current` 兑现那一刻数，等 6 秒（mod 的退避上限 5 秒，加 1 秒余量），不是 5 秒。**
   - 实测：启动时 `current` 比端点真正能接请求早约 6 ms，中间是 `Core.recover` 和开始监听 socket，排着的消息多时更久。换代时，新对象在 `current` 兑现后 0.4 ms 接到第一个请求（`docs/research/m6-adapter-endpoint.md` §4）。
   - 余量还要盖住什么：退避到顶的 mod 等满 5 秒之后，还要先 `/hello`、再注册（研究 §5）。所以从挂上算正好 5 秒就下结论，会赶在最后一批注册前面。
   - 前提要改：“`current` 正好是开始接请求的时刻”不准，启动时它早一点。这份差别由余量盖住。
   - 重试和换代：重试时 `current` 早已兑现，在 `setup()` 里挂的 `then` 会紧接着跑，比 `enable` 提交早几毫秒，也由余量盖住。每一代、每次重试都重新等，统一一条：换代时上一代报的留着（§4.3“升级成新一代”），重新等看不出差别。
   - 写到：spec §7.2“会话的三种情况”末段和 §3.4 里“从端点可用算”改成“从 `current` 兑现算，等 mod 的退避上限加 1 秒”。实现票：`protocol.ts` 导出 mod 的退避上限，`packages/mod/src/backoff.ts` 的 `CAP_MS` 改用它，桥接程序也从那里读。

3. **`setup()` 里只报 `attached`，选 (a)。**
   - `setup()` 里：存储里有合格成员的会话报 `attached`。合格成员是：进程同步查过在跑、没离开、按注册还在这个会话上。
   - 等满 6 秒后：第一次检查把已知的会话各报一次。已知的会话是存储里的会话，加上核心 `sessions.list()` 里属于这个 agent 的。之后只报变了的。
   - 这样报不会乱续接：已知会话很多时，报 `detached` 只把它 `sent` 的话转回去等续接，没有话的会话不续接（`packages/bridge/src/core/changes.ts` 的 `livenessReported`）。
   - 状态库丢了、存储是空的：`setup()` 里什么都不报，6 秒后按记录全部报 `blocked` 或 `detached`。
   - 核心里有 `liveness`、存储里却没有它的成员的会话：同上，6 秒后按记录判。
   - 前提要改：票 54 的字面不是“全部在 `setup()` 里报”。它只说 `setup()` 里报的从运行起就算数（§4.3“没报上”）。plan M6 第 1 条那句要改成“只报查到合格成员的 `attached`”。

4. **问错了人的 30 秒：照旧从头算，选 (b)。**
   - 为什么：mod 只对列给它的命令问 `start`（规则 14）；ID 不再列出（规则 8）；交接中什么都不列（规则 1）。所以一句话在一次交接、或一次换代里最多被问错一次，最多被重算一次，等的总时长有界，约 60 秒 [推断]。
   - 写到：spec §4.3“票 34 的实现”的“`confirm` 回 `void` 的各格”加这个上限；plan M4“以后再议”那条了结。
   - 交接中的话等多久、排在哪一行，归票 08。

5. **事件翻成核心动作。**
   - 当前回合：适配插件在内存里按会话记当前回合（`turnId`、`promptId`），注册带来的快照给它初值。注册的快照本身调一次 `setState`。
   - 逐种：

     | 事件 | 做什么 |
     |---|---|
     | `activity` | `setState`：活动、在等什么，和当前回合的 `promptId` |
     | `turn.start` | 换掉当前回合，再 `setState` 带上新的 `promptId` |
     | `turn.complete`，`turnId` 是当前回合 | `setState` 带这个回合的 `promptId` 和 `ended`（`interrupted` 怎么判等票 02），清掉当前回合 |
     | `turn.complete`，`turnId` 不是当前回合 | 不做（重复的、或快照里已经结束的） |
     | `session.end` | 不做：规则 11 说它只是提示，进程真退出了由每 2 秒的检查看到 |
     | `used` | `Members.used`，回答里带上采纳的值 |
     | `text` | 归票 10 |

   - 交接中：不应用任何事件（规则 1）。
   - 应用两次不变：`setState` 只在值变了时发事件（`packages/bridge/src/core/sessions.ts` 的 `activityChanged`），同一个 `turn.start` 再来一次写的是同样的值。
   - 代价：一个回合以中断结束，而它的结束事件序号不高于某次注册的 `seq`，这个事件永远不会来（规则 3），就不会触发“中断时撤回”。只在中断正好碰上重新注册时发生 [推断]，告诉票 02、05。
   - 规则 1 “交接中活动当作未知”：核心没有清空活动的动作，也不必加。由票 08 把“交接中”一行排在“在等人操作”“正忙”之前，交接中到的话就不会按旧的活动判。

6. **票 54 没测的几种：照旧用夹具，选 (b)；真的适配插件只补一条。**
   - 照旧用夹具的：60 秒后重试成功、删掉目录、一直停用、因依赖变 `inactive`。它们走的是宿主的同一条 `committed` 和 `Adapters.changed`，和插件是谁无关。
   - 真的适配插件补的一条：宿主接缝上，启动时 `setup()` 从存储报出 `attached`，其余会话 6 秒后再报。
   - 升级被拒的那一代在 `setup()` 里报的：真的插件只报存储推得出的 `attached`，和旧一代知道的一样，报了也无害，留作 [设计]，不构造。
   - 写到：plan M4“以后再议”的“票 54 没测的”一条，plan M6 第 7 条。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳，没有改动。理由就是建议里写的，主会话核对过证据（`docs/research/` 里对应的实测文件）。写进规格、计划和协议的去处按建议各条的“写到”，在 M6 的 to-spec 一步统一写，写完在这里补一行指向。

写到（2026-12-18，to-spec）：`docs/spec.md` §3.4 socket 最后开那段、§4.3“`confirm` 回 `void` 的各格”、§7.2“会话的三种情况”（6 秒、`setup()` 里报什么）“长轮询和放手”“事件翻成核心动作”、§19“M6 的接缝”；`docs/plan.md` M6 第 1、2（退避上限）、6 条，M4“以后再议”的 30 秒和票 54 没测的两条。
