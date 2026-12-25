# 05: 中断：飞书的“中断”经哪个核心动作到适配插件；`abort` 命令怎么列、怎么确认、存不存、活不活过重启；中断时排着的话在哪一刻撤回

Type: grilling
Status: resolved
Blocked by: 02, 04

## Question

1. **入口**：回合卡片上的“中断”按钮由 M7 的 `render` 插件挂 `card.action` 处理。插件调不了宿主钩子 `agent.adapter`（`docs/spec.md` §5.4“谁的钩子”），核心现在也没有“中断”这个动作。(a) 核心加一个动作（比如 `sessions.cancel(sessionId, promptId)`），查这个回合仍是会话当前的回合（`sessions.prompt_id`），再经 `agent.adapter` 发 `{ op: 'cancel', … }`；(b) 适配插件自己发布一个服务给 `render` 用；(c) 别的。M6 的退出标准“中断有效”在没有 `render` 时由谁触发（测试直接调这个动作）。
2. **签名**：§6.2 的草图是 `cancel(sessionId, { key, promptId })`，`key` 是什么没写；回答给按钮那一侧什么（已发出、回合已经结束、没有持有者可交）。
3. **`abort` 命令在适配插件里**：命令 ID 怎么取（跨会话唯一，规则 8）；和送达类命令一起列在持有者的长轮询里（规则 4、6：“Aborts are not held up”，会话在等人操作时照发，只有关着 mod 的终端时不发）；`start` 回 `execute` 的条件同规则 5；`done` 的 `aborted`、`stale` 记在哪；交接中、持有者没有响应时这个中断怎么办（等、丢、告诉按的人）。
4. **存不存、活不活过重启**：`abort` 不进核心的队列，归适配插件（§4.2“不在核心表里的”），要不要活过重启在这里定。存进插件存储，重启后持有者重新注册时再列；或只在内存，重启丢了就让人再按一次。重启后 `prompt_id` 已清空、`turnId` 和 `promptId` 的对应也要等注册带来的 `turn` 才有（规则 18、§7.4 第 5 条）。
5. **撤回的时机**：按票 02 量到的先后定。照规则 8 和 §4.2 的写法，适配插件收到 `aborted` 就调 `sessions.setState` 带 `ended: { interrupted: true }`，或者事件 `turn.complete` 说以中断结束时这么调，先到的为准、后到的什么都不做（`setState` 的 `ended` 每次都发 `turn.completed`，`packages/bridge/src/core/sessions.ts` 的 `setState` 注释）。挡不住时提前到哪一刻，规则 8 那半句怎么改。
6. **终端按 Esc**：`turn.complete` 的原因翻成 `interrupted` 的取值表等票 02；Esc 之后 Claude Code 拒收扣着的那句（`dropped`），撤回照样做。确认两条路的处置不打架：同一句话先被撤回（`start` 回 `void`）就不会再有 `dropped`。

需要用户定：否。“回合被中断时排着的话全部不执行”是用户 2026-12-06 定的（`docs/spec.md` §4.4“排不排队”的“回合被中断”一行），这里只定怎么做到。

## 为什么还没定

- `docs/plan.md` M6 第 1 条：中断命令（`abort`）不进核心的队列，归适配插件，“它要不要活过重启在这里定”；最后一项的实测见票 02。M6 第 5 条：“中断，按 `promptId` 对到 `turnId`”。
- `docs/spec.md` §7.5“中断”：卡片上的“中断” → 核心经 `agent.adapter` 调 `cancel`（带 `promptId`）→ mod 的 `abort`；只有这张卡片的回合正是会话当前的回合时才发出，否则回“这个回合已经结束”。§6.2 草图有 `cancel`；`packages/bridge/src/core/model.ts` 的 `AdapterRequest` 注释：“Cancel joins it later as a further op”，现在没有。
- `docs/spec.md` §5.4“谁的钩子”：插件要触发宿主钩子，就调核心的对应动作，核心写完或查完再调钩子；没有替插件调任意宿主钩子的口子。核心的服务里没有中断（§4.3 的表）。
- `docs/spec.md` §4.2“不在核心表里的”：`abort`、`aborted`、`stale` 归适配插件；适配插件把 `aborted` 翻成 `sessions.setState`（回合以中断结束），§4.4“回合被中断”的撤回才会触发。
- 规则 6、8（`packages/mod/src/protocol.ts`）；契约测试 “rule 6: while the session waits on the person an abort is still sent; with only a terminal whose mod is off, not”（`packages/mod/test/bridge.test.ts`）。
- `docs/spec.md` §4.3“票 36 的实现”的“`setState` 的回合结束”：`ended` 不落库，带 `ended` 的更新发 `turn.completed`；回合以中断结束时撤回这个会话里没人确认的话，原因 `interrupted`。

## 已知的选项

- **入口**：(a) 核心动作：`render` 只认中性的会话和 `promptId`，换一家 agent 不用改；核心多一个动作和一种 `op`，测试在核心接缝上就能测“回合已经结束”；(b) 适配插件的服务：核心不改，`render` 要知道是哪家 agent 的哪个插件，和“核心之外不出现 Claude 专有词”（需求 §11）的方向相反 [推断]。
- **存放**：(a) 插件存储，和成员一起在事务里改：重启之后照样中断，但重启要几秒，回合可能早已结束，结果多半是 `stale` [推断]；(b) 内存：重启丢掉，按的人看不到结果，再按一次；适配插件少一种要存的东西。
- **撤回的时机**：(a) 照规则 8，`aborted` 或 `turn.complete` 先到的那个；(b) 提前到 `abort` 的 `start` 回 `execute` 时：挡得住更多先后，`stale` 时会多撤回 [推断]，规则 8 要改；(c) 提前到发出 `abort` 时：最早，回合可能根本没被中断（`stale`、持有者没有响应），撤回的面更大。

## 建议（待主会话定）

前提：票 02 的定案（在核心接受中断的那一刻撤回）、票 03（成员逻辑同步、跑在事务里）、票 04（当前回合 `turnId`↔`promptId` 记在适配插件内存里，每一代靠重新注册补回）、票 08（`holding` 取 `answering`、`handover`、`silent`）、票 11 第 3 项（只改桥接程序一侧的义务不升 `PROTOCOL_VERSION`）。没写原型，判断都标 [推断]。不重开 `docs/requirements.md` 里用户的任何决定，理由见第 5 项末。

### 1. 入口：选 (a)，核心加动作 `delivery.cancel(sessionId, promptId)`，再经 `agent.adapter` 发 `{ op: 'cancel', sessionId, promptId }`
- 放 `delivery`：它本来就有面向按钮的动作（`pick`、`resend`、`discard`、`takeoverAndSend`），而这个动作要动队列（第 5 项的撤回）；`sessions` 的写动作只给适配插件（§4.3 表）。
- 做法，分两段：
  - 事务里（同步）：会话没登记 → `ended`；`takenBack(facts)`（`packages/bridge/src/core/decide.ts`）不为空 → `refused`，带它的原因，中断和送话一样只进绑定、接管着的会话（§17 第 1 条，需求 §10 理由第 1 条）；`sessions.state` 为空（重启后、交接中、`detached`，没人报过活动）→ `unreachable`；`prompt_id` 不等于卡片的 `promptId` → `ended`；会话所属 agent 不在 `parts.running` → `unreachable`。以上都不撤回任何话。都过了：`withdrawAll(…, 'rejected', { code: 'interrupted' })`（`packages/bridge/src/core/changes.ts`），并在内存里记 `parts.cancelled.set(sessionId, promptId)`（同 `parts.resumes` 的做法），提交。
  - 提交之后（异步）：`parts.hooks.call(agentAdapter, agent, { op: 'cancel', … })`，同 `packages/bridge/src/core/spawn.ts` 的 `ask`。回 `true` → `sent`；回 `{ failed }`、没有处理函数、抛错 → `unreachable`，带原因。
- 为什么：`render` 只认中性的会话和 `promptId`；“这个回合已经结束”的判断和撤回都在核心接缝上能测；符合 §5.4“谁的钩子”。(b) 要 `render` 知道 `claude-code` 插件，和需求 §11 相反 [推断]。
- M6 没有 `render`：退出标准“中断有效”由验收运行器（票 01 第 6 项）直接调 `delivery.cancel`，传会话当前的 `prompt_id`；断言排着的那句 `rejected`（`interrupted`）、随后 `turn.completed` 带 `interrupted: true`、那句不在转录里。核心接缝和契约测试（只对真桥接程序跑的 `Side`，票 11）各补用例。
- 代价：核心多一个动作、`AdapterRequest` 多一种 `op`（`packages/bridge/src/core/model.ts` 的 `SessionRequest` 加 `'cancel'` 和 `promptId`），`Parts` 多一份内存表。
- 写到：spec §4.3 表 `delivery` 一行加 `cancel`，下面加“M6 的实现”一段写上面的判断顺序；§5.4 `agent.adapter` 一行加 `cancel`；§6.2 草图改成实际的 `op`；核心实现票。

### 2. 签名：`cancel(sessionId, promptId): Promise<Cancelled>`，去掉草图里的 `key`
- `Cancelled` 取 `sent`、`ended`、`refused`（带 `Reason`）、`unreachable`（带原因文字）。
- 不等 mod 的 `done`：回答只说“中断已交给终端”。回合以中断结束由 `turn.completed` 告诉 `render`，最晚约 3.3 s（票 02 第 1 项）。等 `done` 要在钩子调用里挂异步等待，§5.4 的注意事项第 2 条不让这么写；票 02 量到 `done` 在 3–40 ms 到，给按的人的区别很小 [推断]。
- `key` 不要：重复点击由 `inbound.click` 挡掉 10 秒内的；再按一次也无害，见第 3 项“同一个回合只发一个”。
- 写到：spec §6.2；`render` 按结果回提示，写进 plan M7 第 2 条。

### 3. `abort` 在适配插件里
- **ID**：`abort:<randomUUID>`。跨会话唯一（规则 8），重启之后也不会撞上。不含 `~`，所以核心的 `parseCommandId`（`packages/bridge/src/core/inbound-rows.ts`）永远认不成入站命令。适配插件在 `start`、`done`、`unfinished` 的处理里先按前缀分流，`abort:` 开头的自己处理，从不交给 `delivery`：`Result` 本来就不含 `aborted`、`stale`（§4.3 `report`）。
- **`op: 'cancel'` 的处理函数**：在内存里按会话查当前回合（票 04 第 5 项）。
  - 它的 `promptId` 不是请求里的，或会话正在交接、没有已注册的持有者 → `{ failed }`。
  - 否则记一条 `{ id, sessionId, turnId, holder, at, confirmed: false }`，重查这个会话挂着的轮询（票 04 第 1 项的“重查”），回 `true`。
  - 同一个 `turnId` 已有一条没了结的 → 不另记，照样回 `true`。
- **列出**：和 `delivery.listable` 一起列给持有者，放在最前面（mod 按 `laneOf` 把它放进 `immediate` 道，位置不影响执行，`packages/mod/src/ledger.ts`）。会话在等人操作时照列（规则 6 “Aborts are not held up”）；交接中什么都不列（规则 1）。挂着的轮询看到 `held` 里没有它，当场答（规则 4）。
  - 停止列出：`at` 起过了 30 秒就不再列，在列的那一刻判，不挂定时器。30 秒同规则 1 的默认上限：没响应的持有者几分钟后才回来，不该去打断那时还在跑的同一个回合 [推断]。
- **`start`**：回 `execute` 的条件同规则 5：问的是持有者的最新实例、不在交接中、这条还没人确认。回之前把 `confirmed` 记下。其余一律 `void`，不带 `again`，这一条就此作废，不重排：`turnId` 是那个进程里的回合，换了持有者，新持有者那里没有这个回合 [推断]。
- **`done`、`unfinished`**：`aborted` 时什么都不调，回合的结束由随后的 `turn.complete` 走票 04 的 `setState`；`stale` 时只记日志。两种都去掉这一条，并一律回 200（规则 6）。
  - 不认识的 `abort:` ID 也回 200，比如重启之前发出的。
  - 注册对账时（规则 7），这个实例确认过、`unfinished` 里却没列的 abort 也去掉，不重排。
- **什么时候丢掉**：除了上面几种，这个会话的当前回合不再是这个 `turnId` 时也丢掉（`turn.start`、`turn.complete`、注册带来的快照）；另一个成员成了持有者时也丢掉。
- 代价：适配插件多一张内存表和按前缀的分流；“作废不重排”和“30 秒不再列”是写给 abort 的例外，要写进规则 8。
- 写到：spec §7.5“中断”一条展开；§4.2“不在核心表里的”改成“`abort` 只在适配插件内存里”；协议规则 8 改写，见第 5 项（实现票）。

### 4. 存不存：选 (b)，只放内存，重启丢掉
- 为什么：
  - 重启后核心的 `prompt_id` 已清空，适配插件的 `turnId`↔`promptId` 也要等持有者重新注册才回来（规则 18，§4.2，票 04）。存下来的 abort 在这几秒里列不出去。
  - 回合以中断结束这件事本来就在 3.3 s 之内（票 02），存下来的 abort 多半变成 `stale` [推断]。
  - 撤回已经在核心的事务里落了库（第 5 项），重启不会让排着的话复活。
  - 已经确认的 abort：mod 照样执行，`done` 一直重试到被确认收到。重启后的桥接程序按“不认识的 `abort:` ID”回 200。
- 插件换代同理：内存跟着这一代走，新一代要等持有者重新注册（票 03 第 1 项），这段时间按的中断由第 1 项的 `unreachable` 接住。
- 代价：重启或换代那几秒里还没被确认的 abort 丢了，回合接着跑。卡片上“中断”还在，要再按一次。
- 写到：spec §4.2“不在核心表里的”那条的“要不要活过重启在 M6 定”改为本结论；§20 加一条已知限制；plan M6 第 1 条那一项改为指向 spec。

### 5. 撤回的时机：选 (c)，在 `delivery.cancel` 的事务里、调 `agent.adapter` 之前撤回；`turn.complete` 只撤回不是核心中断的那些
- 为什么：撤回先于 abort 存在就已提交。mod 之后为那句扣着的话问 `start`，只会得到 `void`，和请求谁先到无关：票 02 量到 35/103 轮 `start` 先于 `turn.complete`，1/103 轮先于 `done`，这种先后在这里都不起作用 [推断：因果保证，票 02 研究的 X 时刻 5/5 是它的弱化版]。
- 回合以中断结束（`setState` 带 `ended.interrupted`）：只在 `parts.cancelled.get(sessionId) !== promptId` 时撤回（`packages/bridge/src/core/sessions.ts` 的 `turnEnded`）。`setState` 写进别的 `promptId` 时清掉这条记录。
  - 理由：飞书中断之后 0–3.3 s 才来 `turn.complete`（票 02）。它若照样撤回，会把按“中断”之后这几秒里新发的话也撤掉 [推断]。
  - Esc 的那一路照旧靠它（第 6 项）。
- 规则 8 那半句改成（实现票，只是桥接程序的义务，不升版本，票 11 第 3 项）：“…or the turn was interrupted: every message queued on the session when the bridge accepts the person's interrupt is withdrawn before the abort is listed, and every one queued when the events say a turn ended aborted that the bridge did not abort itself (Esc pressed in the terminal). An abort is never queued again: answered `void`, or found stale, it is dropped.” 去掉 “after an `abort` was reported `aborted`”。
- 代价：
  - 回合恰好在按下前自己结束、abort 回 `stale` 时，排着的话照样被撤回，原因仍写“回合已被中断”。核心只在 `prompt_id` 仍是卡片那个时接受，窗口很窄 [推断]。
  - `delivery.cancel` 的回答是 `unreachable`、但已经过了事务（适配插件那一刻在交接、没有回合对应）时，话已撤回，回合却没被中断。
  - 重启丢了 `parts.cancelled`，之后才到的中断结束事件会多撤回按下之后新发的话：要重启正好落在那 3 秒里 [推断]。
- 不重开需求：用户 2026-12-06 定的是“中断之后这个会话里排着的话全部转成没有执行”（`docs/requirements.md`，§4.4“回合被中断”一行）。按下“中断”就是“打算变了”，用户给的理由同样成立。按下之后新发的话不在“排着的”之内。第 1 项不接受的几种（`ended`、`refused`、`unreachable` 在事务里判出的）一句都不撤回。
- 写到：spec §4.4“事实变化时”的“回合被中断”一条，写明两个触发点；§4.3 `setState` 一条和“票 36 的实现”的撤回清单加 `cancel`；plan M6 第 1 条最后一项改为“已测（票 02），撤回提前到核心接受中断”。

### 6. 终端按 Esc：照旧，两条路不打架
- `turn.complete` 的 `reason` 为 `aborted` 才翻成 `interrupted: true`（票 02 第 3 项）。Esc 不经核心，`parts.cancelled` 里没有它的回合，所以照样撤回。
- 第一句已确认的会被 Claude Code 拒收，报 `dropped`（票 02：11/11）；撤回的那些问 `start` 得 `void`，不会再有 `dropped`。一句话只走其中一条：`withdrawAll` 只动 `queued`、`sent`，`report` 只认 `submitting`（`packages/bridge/src/core/delivery.ts`）。
- 两种都附“重新发送”（§4.4）。提示的文字在 M7 统一成“这句没有执行”加各自的原因（票 02“还要接住的”第 1 条）：写进 plan M7 第 0 条。

### 按的人在飞书看到什么（M7 由 `render`、`inbound` 显示）
| 情形 | 点按钮的回应 | 排着的话 | 回合卡片 |
|---|---|---|---|
| 中断被接受（`sent`），mod 回 `aborted` | “正在中断…” | 当场各自变成“回合已被中断，这句没有执行”，附“重新发送” | 0–3.3 s 后变成“已中断”，按钮去掉 |
| 同上，但回合已自己结束（mod 回 `stale`） | “正在中断…” | 同上（第 5 项的代价） | 照常结束 |
| 回合已经结束（`ended`） | “这个回合已经结束” | 不动 | 不动 |
| 没接管、没绑定（`refused`） | 按原因说，同送话被拒的说法 | 不动 | 不动 |
| 适配插件不在、刚重启没报上、交接中（`unreachable`，事务里判出） | “终端现在连不上，没能中断，稍后再按” | 不动 | 还在跑，按钮还在 |
| 事务之后适配插件没接（`unreachable`） | 同上 | 已撤回 | 还在跑，按钮还在 |
| 桥接程序在 abort 确认前重启 | 已回过“正在中断…” | 撤回已落库，不复活 | 回合接着跑；按钮还在，持有者重新注册后（约 5 s）再按有效 |
| 桥接程序在 abort 确认后重启 | 同上 | 同上 | mod 照样中断，重启后照常“已中断” |

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳。撤回时机符合用户 2026-12-06 的决定（`docs/requirements.md`“回合被中断之后排着的话”一段：中断说明打算变了，排着的话按原来的打算发，不再执行），只是把“排着的”算到核心接受中断那一刻，按下之后新发的话不算；不重开那个决定。三处代价（回合恰好自己结束、事务之后才发现发不出、重启落在那 3 秒）接受，写进 §20。写到哪按建议各条，在 to-spec 一步统一写。

写到（2026-12-18，to-spec）：`docs/spec.md` §4.2“不在核心表里的”、§4.3 表的 `delivery` 一行、“票 36 的实现”的“撤回”和“M6 的改动”、§4.4“回合被中断”、§5.4 `agent.adapter` 一行、§6.2、§7.5“中断”“适配插件里的 `abort`”“终端按 Esc”和按的人看到什么的表、§20 第 27、28 条；`docs/plan.md` M6 第 2（规则 8）、3、5 条，M7 第 0、2 条。

**更正（2026-12-18，M6 设计评审第 2 条，主会话定）**：第 5 项“事务里判过才撤回”漏了两种适配插件必回 `{ failed }` 的情形：交接中（交接不清空 `sessions.state`，协议规则 1 只说活动当作未知，所以“活动为空”判不出它）和终端没有响应，另有适配插件还没报上这个会话（`reported` 为 0）。照原写法这几种会先撤回排着的话、再发现发不出，和需求 §7 2026-12-18 第五项“终端连不上时不撤回”相抵。补定：事务里 `holding` 不是 `answering`、`reported` 为 0 都回 `unreachable`、不撤回；只剩提交之后适配插件恰好换代或被停用这一种撤回了却没中断，作为唯一的例外写明（规格 §4.3“M6 的改动”、§7.5 的表、§20 第 28 条，需求 §7 2026-12-18 第五项）。

**再更正（2026-12-18，设计评审更正的复看，主会话定）**：提交之后、钩子调用之前的空隙不止换代一种，写成一类：回合恰好自己结束时适配插件的 `cancel` 回新的 `{ ended: true }`、核心回 `ended`（话已撤回，同第五项“回合恰好自己结束也撤回”）；交接开始、判出没有响应、进程退出、适配插件换代或被停用时撤回了、回 `unreachable`。不再叫“唯一的例外”（规格 §4.3“M6 的改动”的“提交之后才变的”、§6.2、§7.5 的处理函数和表、§20 第 28 条，需求 §7 2026-12-18 第五项）。
