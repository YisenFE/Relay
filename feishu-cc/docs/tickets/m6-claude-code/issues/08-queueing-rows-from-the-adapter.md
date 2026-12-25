# 08: “排不排队”里 M6 加的四行：交接中、终端没有响应、终端还没执行完上一条、排在飞书发的 `/clear` 或 `/branch` 后面；核心多认哪些事实、适配插件怎么报

Type: grilling
Status: resolved
Blocked by: 03, 04, 07

## Question

1. **报事实的形状**：四行的事实都只有适配插件知道（谁持有、轮询来没来、`running` 里有什么、进程注册了哪个新会话）。(a) 一个新的核心动作，适配插件报“这个会话眼下交不出去的原因”（交接中、没有响应、正常），判断函数按它多两行；(b) 扩 `liveness` 的取值；(c) 每行一个动作。和已有的 `liveness`、“没报上”的关系：交接中、没有响应的会话仍是 `attached`（有合格成员）。
2. **交接中**：从选中的成员改变、到它的注册被接受为止（规则 1）。表上写“排队，30 秒，过了 → `failed`”。交接期间已经 `sent` 的话仍是 `sent`（适配插件不列），还是转回 `queued`；30 秒从交接开始算还是从这句话到来算；问错了人转回的那种（票 04 第 4 项）和它是不是同一个计时。
3. **终端没有响应**：规则 1 只说“its process runs, its polls stopped coming”，没给多久算没来。持有者的长轮询最多挂 25 秒（`POLL_HOLD_MS`）、答了立刻再来，mod 自己 35 秒放弃（`POLL_TIMEOUT_MS`）。定一个门限（比如上一个轮询答完之后若干秒没有下一个）；判定之后排着的话再等 30 秒，新来的话直接 `failed`，直到它恢复（需求 §7，用户 2026-12-06 定的第三条）。`docs/plan.md` M6 状态里“用 `sessions/<pid>.json` 识别没有响应的持有者”那一条（`leave` 丢了、终端关着 mod 换到了别的对话，`packages/mod/docs/limits.md` 第 1 条）这次做不做。
4. **终端还没执行完上一条**（规则 15）：按轮询的 `running` 判断；送达超过一分钟、斜杠命令超过“几分钟”要在话题里说明。“几分钟”定成几；这期间话照常像回合进行中一样等着（不计 30 秒、可以撤回），核心的判断是不是根本不用多一行、只要一个给 M7 发说明用的事件；这个事件由核心广播还是适配插件自己发布。
5. **屏障**：票 07 定了怎么认出“换会话”的那句之后，核心一侧：它后面到来的话保持 `queued`（`waiting_for` 多一种取值）、不列给持有者；30 秒从 mod 回报它“已执行”（`ran`）算起；它以别的方式了结（撤回、`unsupported`、`failed`、`dropped`、转 `unknown`）时屏障当场解除、后面的话重新判断（§4.4、§9.7 第 1 步，已定）。“落定”是“那个进程在新会话上登记”：核心不认进程，适配插件用哪个动作告诉核心“会话 X 的屏障落到了会话 Y”。落定之后后面的话去哪见票 09。
6. **行序和测试**：判断函数的行序现在是“离线、已遗忘、没接管、没绑定、没报上、`blocked`、`detached`、在等人操作、正忙、前面还有”（§4.3“票 36 的实现”的“没报上”）。新的几行插在哪；每行一个测试，含“飞书发的 `/clear` 以‘已执行’以外的方式了结时屏障解除”（`docs/plan.md` M6 第 1 条从 M4 挪来的那一项）。

需要用户定：否。四行的处置（排队、30 秒、过了 `failed`、新来的直接 `failed`）用户 2026-12-06 逐条定过（需求 §7 同日两段；`docs/spec.md` §4.4“排不排队”），这里只定核心怎么知道。

## 为什么还没定

- `docs/spec.md` §4.4“以后加的行”：“会话正从一个终端交给另一个、排在飞书发的 `/clear` 或 `/branch` 后面（哪条斜杠命令算‘换会话’由适配插件告诉核心，所以归 M6）、终端没有响应、终端还没执行完上一条命令（M6）……核心多认一种事实，判断函数多一行”；`docs/plan.md` M6 第 1 条同。
- `docs/spec.md` §4.4“排不排队”表的四行和表后“‘终端没有响应’怎么知道”：“进程还在而下一个轮询没来，就是没有响应……会话正忙或在等人操作时轮询照常在来，不算”。没有门限。
- 规则 1、4、15（`packages/mod/src/protocol.ts`）；`POLL_HOLD_MS`、`POLL_TIMEOUT_MS`。规则 15：“Past a minute for a submit, or a few for a slash command, tell the person in Feishu”。
- `packages/bridge/src/core/model.ts`：`Liveness` 只有 `attached`、`blocked`、`detached`；`waiting_for` 现在的取值是 `resume`、`spawn`、`report`（§4.3“票 35 的实现”的“等待和上限”）。
- `docs/spec.md` §9.7 第 1 步：屏障、30 秒的起点、以“已执行”以外的方式了结时当场解除。
- `packages/mod/docs/limits.md` 第 1 条：持有者没有响应要有人动手；`leave` 丢了而终端关着 mod 换了对话时，桥接程序仍算它在这个会话上。规则 1 只对已离开的成员读 `sessions/<pid>.json`。

## 已知的选项

- **形状**：(a) 一个“交不出去的原因”的动作：核心多一列、判断多两行（交接中、没有响应），适配插件每次变化报一次；(b) 扩 `liveness`：`liveness` 的含义（有没有进程开着）被搅浑，§9.6 的遗忘、续接都按它判断 [推断]；(c) 分开的动作：各自简单，动作变多。
- **没有响应的门限**：(a) 上一个轮询答完后 `LIVENESS_CHECK_MS` 的几倍：判得快，机器忙时误判 [推断]；(b) 超过 mod 自己的放弃时限（35 秒）再加一点：一个挂着的轮询在桥接程序这边本来就最多 25 秒，过了 35 秒还没下一个才算，判得慢、不误判 [推断]。
- **还没执行完**：(a) 核心不加判断行，只加一个事件给 M7 发说明：表上本来就写“和回合进行中一样”；(b) 加一行：和别的行一致，但处置和“正忙”完全相同。
- **用 `sessions/<pid>.json` 认没有响应的持有者**：(a) 这次做：持有者的记录显示它在别的会话上，就当它离开了这个会话，换人；记录是 Claude Code 内部的、没有文档（规则 1）；(b) 不做，留在 `limits.md`。

## 建议（待主会话定）

前提：票 03、04、07 的定案（读进程同步、每 2 秒查全部成员、`classify` 在路由时回 `movesSession`、核心存一个中性列）。没写原型，判断都标 [推断]。本票的建议不重开需求里用户的任何决定：四行的处置照 §4.4 表，只定核心怎么知道。

### 1. 报事实的形状：选 (a)，一个动作 `sessions.setHolding(sessionId, holding)`，取 `answering`、`handover`、`silent`；屏障另走第 5 项
- 做法：`sessions` 加一列 `holding`（迁移），和 `state` 一样在建核心时清空（§3.4 启动顺序第 4 步），`livenessReported` 转 `detached`、`blocked` 时同一事务里清空；只在 `attached` 时有意义。适配插件在注册被接受时报 `answering`，选中的成员变了、还没注册时报 `handover`，第 3 项的门限到了报 `silent`，值变了才报。`Facts` 多一个 `holding`，`WAIT_FOR`（`packages/bridge/src/core/model.ts`）加 `handover`、`silent`，`WAITS` 各 30 秒 → `failed`。
- 和“没报上”同一规矩：`setup()` 里报的推到宿主说它在运行时再处置（`changes.ts` 的 `adapterChanged`，票 54）。重启后存着的持有者都是“选中、未注册”（票 03 第 1 项），所以 `setup()` 里对它们报 `handover`；不报的话这几秒里到来的话是 `sent` 却不会列出，持有者一直不回来就永远挂着。
- 不选 (b)：`liveness` 是“有没有进程开着”，§9.6 的遗忘、续接、`changes.ts` 的 `livenessReported` 都按它分支，交接中、没有响应的会话仍有合格成员。不选 (c)：两者是“持有者答不答”的互斥取值，分两个动作还得守“不同时为真”。
- 代价：一个迁移、一个动作、两行及测试。
- 写到：spec §4.2 `sessions` 加列，§4.3 `sessions` 一行加 `setHolding`，§4.4“以后加的行”改为指向新写的“M6 加的行”；核心实现票。

### 2. 交接中：已 `sent` 的仍是 `sent`，各句从开始等交接算 30 秒
- 进入 `handover` 时，同一事务里给会话的 `sent` 写 `waiting_for: 'handover'`、`waiting_since` 为此刻，状态不变、不发事件，提交后挂定时器：就是 `changes.ts` 的 `countSent` 给 `report` 计时的做法。回到 `answering` 时清掉（同 `stopCounting`），等 `handover` 的 `queued` 按“到来”重新判断（`settleWaits`）。交接中到来的 → `queued` 等 `handover`，从到来算。
- 不转回 `queued`：交接通常一两秒，转回去再转回来多两次状态变化和 `inbound.state`，适配插件交接中本来就不列（规则 1），用户看不出差别 [推断]。
- 问错了人转回的（票 04 第 4 项）：同一对列。重新排队时交接中就 `queued` 等 `handover`、从此刻重算，即票 04 的“照旧从头算”，上限仍约 60 秒。
- 交接中变成 `detached`、`blocked`：`livenessReported` 照旧，并把等 `handover`、`silent` 的 `queued` 一起重新判断（现在只重判 `report`）。
- 用户看到（M7 起）：话等一两秒照常执行；30 秒没交接完，话题里“没有执行：会话正在交给另一个终端，30 秒没有完成”，附“重新发送”。

### 3. 终端没有响应：门限 10 秒
- 判法：持有者的最新实例，桥接程序答完它上一个轮询后 10 秒内没有新的轮询或注册、手上也没有挂着的轮询 → `silent`；它下一个轮询或注册一到就回 `answering`。由票 03 第 7 项的 2 秒定时器判。
- 为什么 10 秒：正常的 mod 答完立刻再来，答空的隔 1 秒（`packages/mod/src/instance.ts` 的 `MIN_EMPTY_ROUND_MS`，规则 4），请求失败最多退避 5 秒再注册（`packages/mod/src/backoff.ts` 的 `CAP_MS`，票 04 第 2 项要导出到 `protocol.ts`）；10 秒是退避上限的两倍 [推断]。不选“35 秒以上”：卡住的进程常挂着一个轮询，新的一句话到来时桥接程序当场答它（规则 4，票 04 第 1 项），之后下一个不来，10 秒就判出；按 35 秒算加上 30 秒，一句话要 65 秒才有结果。
- 判定之后：已交出的 `sent` 照第 2 项写 `waiting_for: 'silent'` 计 30 秒；新到来的直接 `failed`，原因新加 `{ code: 'not-answering' }`；“重新排队”时（判定之前交出过的）给 `queued` 等 `silent`。恢复时停表，等 `silent` 的重新判断。
- 用户看到（M7 起）：给卡住的终端发话，约 10 秒后判定，再 30 秒话题里“终端没有响应，这句话没有执行”，附“重新发送”；判定之后再发的当场得到同样的提示，直到终端恢复。
- 代价：没测过 Claude Code 的事件循环最长停多久，停过 10 秒的那一下里新来的话会当场失败 [推断]；睡眠刚醒、挂着的轮询到点被答而下一个还没到的那一瞬也可能误判 [推断]。实现票：验收运行记下持有者相邻两次轮询的最大间隔，量了再调。
- 用 `sessions/<pid>.json` 认没有响应的持有者：这次不做，留在 `packages/mod/docs/limits.md` 第 1 条和 plan M6“mod 合并后再议”。情形少（`leave` 丢了且终端关着 mod 换了对话）；要改规则 1“只有确凿证据改变谁合格”的边界，契约测试两边都加；不做时那句话 30 秒后显示“终端没有响应”，在另一个终端打一句就接回。M7 试用里碰到再做。

### 4. 终端还没执行完上一条：不加判断行，核心加一个只广播的动作
- 这期间排着的话本来就是 `sent`、由 mod 的队列压着，处置和“正忙”相同（规则 15 “wait as behind a running turn”；§4.4 表注“排队”即 `sent`），加一行只会得出同样的 `sent`。
- 说明：适配插件按轮询的 `running` 计时（从它答 `execute` 起，规则 15），送达满 1 分钟、斜杠命令满 5 分钟仍在 `running` 里，调新动作 `delivery.stuck(commandId)`；核心核对是某行当前尝试、处在 `submitting`，广播 `inbound.stuck`（键、会话、尝试号、已过多久），不落库、不改状态，每条命令一次。重启后执行时刻丢了，从第一次在 `running` 里看到它重算。
- 由核心广播：M7 的 `inbound` 是中性插件，不该订阅 `claude-code` 自己的事件（需求 §11）。5 分钟给 `/compact` 这类留余地 [推断]；两个数是 Claude Code 的知识，放适配插件。
- 代价：一个动作、一种事件；M6 没有订阅者，只在核心接缝和适配插件的假端口上测。
- 用户看到（M7 起）：话题里“终端还没执行完上一条（已 1 分钟）”，后面的话照常等，可以撤回。

### 5. 屏障：列、事实、等待、落定的动作
- 列：票 07 的中性列定为 `inbound.move`，取 `pending`（路由时 `classify` 说 `movesSession`）或 `landed`，普通的话为空；“重新发送”重路由时重问 `classify`、重写。
- 事实 `behindMove`：同一会话按队列顺序在它前面有 `move = 'pending'` 的一行，且那行 (i) 还在 `queued`、`sent`、`submitting` → `unrun`；(ii) `delivered`、结果是 `ran` 或 `accepted`、`settled_at` 起不到 30 秒 → `landing`。“回报已执行”的时刻就用 `settled_at`（`inbound-rows.ts` 的 `moveTo` 转 `delivered` 时写），不另加列。
- 等待：`WaitFor` 加 `move`（`unrun`，没有上限，`armWait` 不挂定时器）和 `landing`（30 秒 → `failed`）。`delivery.report`、`reconcile` 收下屏障的 `ran` 时，同一事务里把它后面等 `move` 的改等 `landing`、从此刻算；`ran` 之后才到的等 `landing`、起点取屏障的 `settled_at`，同一时刻到点。
- 以“已执行”以外的方式了结（撤回、`unsupported`、`failed`、`dropped`、`lost`、`rejected`、`discarded`、遗忘）：同一事务里把等 `move` 的按“到来”重新判断，在 `moveTo` 一处收口，不散在各动作里 [设计]。
- 落定：适配插件在注册的处理函数里认出“这个进程原在会话 A，这次注册 B”（规则 10），在同一个事务里 `upsert(B)`、`setLiveness(B)` 之后调新动作 `sessions.moved({ from: A, to: B, instance })`。适配插件不必知道屏障：核心找 A 上 `move = 'pending'`、`confirmed_by` 是这个实例、处在 `submitting` 或已 `ran` 未过 30 秒的那行，有就落定（之后做什么见票 09）；没有（手打的换会话）只广播 `session.moved`，M7 的“跟不跟”卡片要的正是它。注册先于 `ran` 到（`done` 丢了重发，规则 10 “may still send that session's done's”）也落定。
- 代价：按实例对，mod 恰在 `/clear` 执行和新会话注册之间重载时对不上，后面的话 30 秒后 `failed` [推断，少见]。进程在 `ran` 之后死了不另认，等 30 秒到点（§9.7 第 3 步的结果）。
- 写到：spec §4.4 表后加“M6 加的行”一段写屏障的实现，§4.2 `inbound` 加 `move`，§4.3 `sessions` 加 `moved`、`delivery` 加 `stuck`；核心、适配插件各一张实现票。

### 6. 行序和测试
- 行序：离线、已遗忘、没接管、没绑定、没报上、`blocked`、**排在换会话后面**、`detached`、**交接中**、**没有响应**、在等人操作、正忙、前面还有。
- 理由：屏障在 `detached` 前，A `detached` 时由屏障那行自己等续接，后面的话等屏障；在“在等人操作”前，因为后面的话是发给新对话的。交接中、没有响应只在 `attached` 时有值，排在 `detached` 后、“在等人操作”“正忙”前，交接中不按旧的活动判（票 04 第 5 项）。
- 测试：`packages/bridge/test/core-decide.test.ts` 每行一条、行序一条；核心接缝每种了结方式一条“屏障当场解除、后面的话重新判断”（撤回、`unsupported`、`failed`、`dropped`、`lost`：plan M6 第 1 条从 M4 挪来的那项），再加 `ran` 起 30 秒、注册先于 `ran`、实例对不上；交接和没有响应的进入、恢复、30 秒、重启后 `setup()` 报 `handover` 各一条。
- 写到：plan M6 第 1 条“排不排队”那一项改为指向 spec 新段。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳。“终端没有响应”的 10 秒是判断，验收运行记下持有者相邻两次轮询的最大间隔，量了再调（建议第 3 项的实现票）。写到哪按建议各条，在 to-spec 一步统一写。

写到（2026-12-18，to-spec）：`docs/spec.md` §2（交接中、终端没有响应、屏障）、§4.2 `sessions.holding` 和 `inbound.move`、§4.4“排不排队”表的四行和“M6 加的行”、§5.4 `inbound.stuck`、§7.2“持有者没有响应”和第 10 条、§20 第 31、34 条、§21 V23；`docs/plan.md` M6 第 1、3、6、7 条，M7 第 0 条。

更正（2026-12-18，M6 设计评审第 4 条，主会话定）：第 3 项“判定之后新到来的直接 `failed`”和用户 2026-12-06 的决定相抵（`docs/requirements.md`“飞书发来的话什么时候排队”一段第三条：“终端没有响应时，先等 30 秒，期间恢复就照常执行；过了 30 秒，等着的话转成‘没有执行’”，用户原话“按照建议来”），那 30 秒里到来的也是等着的话。改成：判定之后到来的也排队，和判定之前交出的一起从判定时刻算 30 秒、同一时刻到点；只有过了这个点才到来的当场 `failed`（`not-answering`），直到它恢复。`sessions` 加 `holding_since` 记判定时刻（规格 §4.2、§4.4“M6 加的行”，需求 §7 2026-12-18 第三项）。

**更正（2026-12-18，M6 设计评审第 3、7、8 条，主会话定）**：
- 第 5 项把屏障转 `unknown` 当解除、落定按实例对：mod 恰在 `/clear` 执行和新会话注册之间重载时，命令转 `unknown`、屏障解除，后面的话回到 A 上重判，A 转 `detached` 被续接，话送进旧对话；新实例的注册又对不上落定。改成：`unknown` 当落定中，从转 `unknown` 算 30 秒；`sessions.moved` 收这个进程在 A 上用过的全部实例标识（`instances`），按进程对（规格 §4.4“屏障”“屏障落定”、§7.2“状态库”、§20 第 34 条）。核心只认不透明的实例标识，所以“按进程”落成适配插件交出一个进程的整串实例，不是交进程本身。
- 撤回一道屏障（`withdrawAll`）时，屏障解除先把它后面的话重判成 `sent`、发事件，同一个循环紧接着又撤回它们。改成：解除时跳过这次撤回整批要撤的行（规格 §4.3“撤回”、§4.4）。
- 第 6 项的测试补一条：交接中、没有响应时变成 `detached`、`blocked`，等 `handover`、`silent` 的话重新判断（`docs/plan.md` M6 第 6 条）。“四行”指“排不排队”表的行，判断函数只多三条，“终端还没执行完”不加判断行（第 4 项）。

**再更正（2026-12-18，设计评审更正的复看，主会话定）**：
- 第 4 条更正只在回到 `answering` 时重判等 `handover` 的：没有响应、重启（`setup()` 报 `handover`）、终端回来，那批等 `silent` 的会到点失败。改成 `holding` 变成 `answering`（不论之前是什么）时等 `handover`、`silent` 的一起重判；进入 `handover` 时 `sent` 和等 `silent`、`handover` 的 `queued` 一律改等 `handover`、从此刻算 30 秒（规格 §4.4“M6 加的行”的“持有者答不答”“交接中”）。
- 第 5 条更正让还在 `received` 的斜杠命令后面的话等 `move`、没有上限，`route` 抛错时那一行留到下次启动，它们跟着挂住。改成等新的 `classify`，30 秒 → `failed`（规格 §4.4“屏障”下一段）。
- 第 3 条更正把 `unknown` 当落定中，回报 `failed` 之后手打 `/resume C` 会被当成落定。改成 `unknown` 不认落定：后面的话等新的 `move-unknown`，从第一次转 `unknown` 起 30 秒（迟到的 `failed` 回报不重写 `settled_at`），话题不跟；落定只认 `submitting` 和回报 `ran`、`accepted` 30 秒内的，`behindMove` 用同一组（规格 §2、§4.4“屏障”“屏障落定”、§9.7 第 1 步、§20 第 34 条，需求 §7 2026-12-18 第六项）。
- 归类时适配插件不在原来混在 `agent-refused` 里（不附“重新发送”），改用自己的 `agent-absent`、附“重新发送”（规格 §4.3、§4.4 状态表 `rejected` 一行）。
