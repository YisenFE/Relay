# 10: 转录：跟随哪些会话、怎么读到新内容、重启后从哪里接着读；夹具从哪来、怎么脱敏；M6 交出哪一层中性更新；mod 的 `text` 事件；按转录把 `unknown` 改成 `delivered`

Type: grilling
Status: resolved
Blocked by: 01, 04

## Question

1. **跟哪些会话**：全部登记了的、接管中的、还是会话作用域开着的；没接管的会话也跟的话，读的和交出的都白费 [推断]。转录路径换了（`/clear` 之后是另一个会话、另一份文件，§7.4 第 7 条）怎么接上。
2. **怎么读到新内容**：§7.4 写“文件监听加按偏移读取”。M4 实测文件监听在负载下会漏、会晚（配置监听因此另加每 2 秒读一次比对，`docs/plan.md` M4“和设计不一致的地方”）。(a) 监听加定时兜底；(b) 拿 mod 的事件当“有新内容了”的信号（§7.4 末段），再加定时兜底；(c) 只定时读。半行（写到一半的 JSONL 行）怎么处理。
3. **重启后从哪里接着读**：同步进度（`sync`，最后同步到飞书的 `uuid`）归 M7 的 `render` 写（§10.5）。适配插件重启后是从文件头重放、从自己记的偏移接着、还是从同步进度那条之后；重放出来的更新怎么让 M7 认出是旧的（`committed`、`uuid` 都在更新里，`packages/bridge/src/core/model.ts` 的 `SessionUpdate`）。
4. **M6 交出到哪一层**：§7.4 的过滤、分回合、来源、分支（`parentUuid` 链、`logicalParentUuid` 接回压缩、`/rewind` 的分叉）、翻成 §6.1 的中性更新，在 M6 全做，还是 M6 只做到“按条目交出、带 `uuid`、`promptId`、`committed`”，分支判断和工具摘要等 M7 的 `render` 用到时再做。`SessionUpdate.content` 的形状“由用到的里程碑定”。经 `sessions.update` 广播时一条条目一次，还是攒一批。
5. **mod 的 `text` 事件**（打字机显示用，只在接管时发）：翻成 `committed: false` 的 `message_chunk` 经 `sessions.update` 交出，还是另走一条；它带 `turnId`，要按票 04 第 5 项记下的对应换成 `promptId`。
6. **夹具**：§7.4 的结构要用真实转录做夹具（回合划分、工具结果、`isMeta`、分支、压缩、`/clear`、Bash 退出码从 `Error: Exit code N` 里取）。(a) 从用户机器上已有的转录截取再脱敏；(b) 在一次性会话里用 haiku 现造，脚本留在会话临时目录或仓库；仓库以后可能公开，夹具里不能有本机路径、用户名、内部域名。
7. **按转录对账**（§7.2 先确认后执行第 11 条）：`unknown` 的送达命令，转录里出现 `origin` 是 feishu-cc、正文相同、时间在这次 `start` 之后、还没对应过别的命令的用户条目，就改成 `delivered`。M6 做不做（`docs/plan.md` M6 第 1 条把它列为只在桥接程序一侧的契约测试之一）；改成 `delivered` 是适配插件对它调 `delivery.report(…, accepted)`（`report` 收还没回报的 `unknown`，§4.3“票 34 的实现”的 `report`），还是核心加动作；“正文相同”在 M7 的 `inbound.rewrite` 往话里加了附件路径之后拿哪一份比；“`start` 之后”的时刻核心存没存。

需要用户定：否。第 6 项选 (a) 时读的是用户自己的会话记录：只在本机处理，脱敏后才进仓库；§7.4 的结构当初就是读本机转录测的（§7.4 第 2、3 条的“[已测试：本机转录]”）。

## 为什么还没定

- `docs/plan.md` M6 第 4 条：跟随并解析转录文件；夹具取自真实转录并脱敏，覆盖回合划分、工具结果、`isMeta`、分支、压缩、`/clear`；翻译成中性更新。M6 第 7 条（退出）：“测试会话注册 → 桥接程序送进一句话 → 转录产生中性更新 → 中断有效”。
- `docs/spec.md` §7.4 第 1–8 条和末段；§6.1“会话更新”；§10.1“正式内容只来自转录”、§10.5“同步进度与重画”（M7）。
- `packages/bridge/src/core/model.ts` 的 `SessionUpdate`：`kind`、`uuid`、`promptId`、`committed`、`content`（“its shape is the kind's, set by the milestone that uses it”）；`sessions.update` 不落库（§5.4“核心接上扩展点的实现”的 “`sessions.update`”）。
- `docs/spec.md` §7.2“先确认、后执行”第 11 条 [设计]：“这是桥接程序自己加的，协议不要求”；§4.3“票 34 的实现”的 `report`：只认当前尝试、这一行在等结果（`submitting`，或还没回报的 `unknown`）；`accepted` → `delivered`。
- `docs/spec.md` §11.3：附件路径在 `inbound.rewrite` 里写进那句话（M7），送进会话的正文和飞书里的原文不同。
- `docs/plan.md` M4“和设计不一致的地方”：配置监听之外每 2 秒还读一次文件比对，“只靠监听的话，刚挂上监听时的保存会漏掉，负载下事件也会晚到”（票 46）。

## 已知的选项

- **跟哪些**：(a) 只跟接管中的：省；接管打开时要从哪一条开始交，和第 3 项同一个问题；(b) 全部跟：接管一打开就有现成的进度，读得多。
- **读法**：(a) 监听加 2 秒兜底，和配置监听一样；(b) mod 事件当信号加兜底：mod 只在持有时发事件，没有 mod 的会话（`--safe-mode`）读不到 [推断]；(c) 只定时读：最简单，最多晚一个周期。
- **交到哪一层**：(a) M6 全做：M7 只管画；分支、压缩的判断在 M6 测；(b) M6 只交条目：退出标准照样过，M7 再定 `content` 的形状，少做一遍可能要改的东西。
- **对账**：(a) 适配插件调 `report(accepted)`：核心不改；(b) 核心加动作：能写下“按转录对上”的原因，提示里说得清 [推断]；(c) 推到 M7：`unknown` 的提示也在 M7。

## 建议（待主会话定）

调研人：票 10 的子代理，2026-12-18。实测都记在 `docs/research/m6-transcript.md`（下称“实测”），Claude Code 2.1.353、haiku、只读了自己开的一次性会话。

**对票 01、04 的假设**：票 01 定为“构造函数收端口”（像 M5 票 04）：读转录是一个薄端口（按路径读某偏移之后的字节、挂监听、取大小），解析、分回合、翻译、对账都是不碰真文件的纯逻辑，测试用假端口喂夹具；跟随的定时器挂在会话作用域里。票 04 第 5 项定为 `turn.start` 时适配插件在内存里记 `turnId → promptId`。两张票定得不同，下面第 1、5 项跟着改，结论不变。

**先说一个推翻 §7.4 的发现**：2.1.353 里终端打的话已经不带 `origin`，改带 `turnOrigin: "human"`；只有 mod 提交的那条还带 `origin: {kind: "plugin", name, asUser: true}`（另有 `turnOrigin: "system"`）；`claude -p` 是 `turnOrigin: "sdk"`（实测第 4 节）。§7.4 第 3 条“带 `origin` 的用户条目开启回合”照写会把终端输入全都漏掉。另有两条：并行工具调用和钩子附件在没有 `/rewind` 时也让 `parentUuid` 链分叉，§7.4 第 6 条的“不在当前分支上就是回退”会误报（实测第 6 节）；`derived-from` 也写给 `via: "subprocess"`，不只 `/clear`（实测第 7 节）。

1. **跟哪些会话**：只跟接管中的会话（核心 `takeover` 为开）。`setup()` 里按 `takeover.list` 开跟，之后按 `takeover.changed` 开、停；文件路径取会话记录的 `transcript_path`（注册带来的 `transcriptPath`）。`/clear`、`/branch` 之后是另一个会话、另一份文件（实测第 7 节：旧文件里不为它多写任何东西），新会话被接管（§9.7 改绑）时照常开跟，不做接续。
   - 理由：mod 的 `text` 事件本来就只在接管时发（`packages/mod/src/protocol.ts` 的 `sessionEvent`）；没接管的会话没有消费者；第 7 项的 `unknown` 只出在接管中的会话里 [推断]。接管打开时从哪里读起归第 3 项，不必为它预先跟着。
   - 代价：接管刚打开时要从头扫一遍文件找起点；55 MB 约 90 毫秒（实测第 2 节第 5 条），不算代价。
   - 写到哪：§7.4 第 1 条改写（“对每个接管中的会话”），标 [设计]。
2. **怎么读到新内容**：选 (a)，文件监听加每 2 秒取一次大小比对，和配置监听一样（§16.1，M4 票 46）。读到的字节只处理到最后一个换行，余下的半行留到下次；文件变小（没见过，防着）就从头重读；一行解析不了，记日志跳过。
   - 理由：转录只追加、整行写，41 次变化没见过半行、没见过改写或变小，`/compact` 也一样；新文件上的监听每次追加之后 21 毫秒内都有事件，但每轮都比追加少 1 个事件（实测第 2 节）。监听漏不漏没在真负载下复现，M4 在配置上见过漏，2 秒兜底只是一次 `stat`。不选 (b)：mod 的事件只在接管、且持有者是 mod 时有，没装 mod 的会话、mod 重载中都没有；它多给的只是早几毫秒 [推断]。
   - 代价：监听漏掉时最多晚 2 秒；M7 的流式刷新本来就合并 0.4 秒（§10.4）。
   - 写到哪：§7.4 第 1 条，标 [设计]；半行和只追加两点引实测，标 [已测试]。
3. **重启后从哪里接着读**：以同步进度为唯一的起点，适配插件不另记偏移。开跟时从头读一遍文件建索引（`uuid` → 所在位置和回合），有同步进度、且在文件里找得到，就交出它之后的条目；没有同步进度，或找不到，就从此刻的文件末尾开始（文件还不在算 0）。交出的都在同步进度之后，不需要让 M7 认“旧的”。
   - 理由：§9.2 第 3 步已定“同步进度设为当前转录末尾，从此开始实时同步”；§7.4 末段“同步进度只按转录的 `uuid` 记”。另记偏移就有两个真相。从头读而不是从偏移读，是因为同步进度之后第一条助手条目归哪个回合，要看它之前的条目（助手条目不带 `promptId`，实测第 4 节）。
   - 代价：M6 没有 `render`，同步进度从不前进，桥接程序重启之间写下的条目在 M6 里丢掉；M6 没人看，不影响。重画最后一张卡片要那个回合的全部条目，这不靠重放，靠 M7 定签名的 `details`（§6.2）。
   - 写到哪：§7.4 加一条“起点”，§10.5 加一句“交给 `render` 的都在同步进度之后”，标 [设计]。
4. **M6 交到哪一层**：选 (b) 再多走半步：M6 做过滤、分回合、来源，按条目翻成 §6.1 的种类，`content` 尽量保留原样，不做分支判断、工具种类和摘要、计划、折叠。一条条目一次 `sessions.update`，不攒批。M6 定的 `content`：
   - 开启回合的用户条目 → `message_chunk` `{ role: 'user', text, source, parentUuid }`；`source` 是 `feishu`（`origin.kind` 为 `plugin` 且 `name` 是 mod 名）、`terminal`（`turnOrigin` 或旧版 `origin.kind` 为 `human`），其余原样给 `turnOrigin` 的值。开启回合认“有 `turnOrigin`，或有 `origin`”，旧版也认得。
   - 助手的文字块 → `message_chunk` `{ role: 'assistant', text, messageId, parentUuid }`；`tool_use` 块 → `tool_call` `{ toolUseId, name, input, parentUuid }`；工具结果 → `tool_call_update` `{ toolUseId, status: is_error 为真则 'failed' 否则 'completed', result: toolUseResult 原样, parentUuid }`；`compact_boundary` → `notice` `{ notice: 'compact', logicalParentUuid }`。
   - 不交：不带 `uuid` 的、`attachment`、`isMeta`、`isCompactSummary`、斜杠命令的记录、`thinking`（文字是空串，实测第 5 节）、`isSidechain` 为真的。`promptId`：用户条目用自己的，其余用文件里在它之前最近的那个。
   - 理由：退出标准只要“转录产生中性更新”（`docs/plan.md` M6 第 7 条）；分支怎么判本身就要重想（上面的发现），回合卡片（§10.2）没画清楚前，工具摘要要哪些字段问不准；`parentUuid`、`logicalParentUuid`、`toolUseResult` 原样带着，M7 要什么都在。每条助手条目恰好一个内容块（实测第 5 节），一条条目一次更新不必再拆。不攒批：`sessions.update` 不落库，M7 按 0.4 秒合并刷新。
   - 代价：M7 的 `render` 要做分支判断、工具分类和摘要（§10.3）、计划（`TaskCreate`/`TaskUpdate`，实测第 5 节）；`content` 到 M7 可能还要加字段，改的是适配插件里一处翻译。
   - 写到哪：§7.4 第 2、3、4、8 条按实测改写，第 6 条（分支）整条标“M7 定”，并引实测第 6 节；§6.1 表后写 M6 的 `content` 形状；`docs/plan.md` M6 第 4 条去掉“分支”，M7 第 2 条加“分支判断（并行调用、钩子附件的叶子不算回退）、工具分类、计划按实际工具名”。
5. **mod 的 `text` 事件**：翻成 `message_chunk`，`committed: false`，`content` 为 `{ role: 'assistant', text, turnId }`，经 `sessions.update` 交出，不另走一条。`promptId` 按票 04 记的 `turnId → promptId` 换；查不到（`turn.start` 没带 `promptId`，或桥接程序重启后没记下）就丢掉这段。`uuid` 给空串。
   - 理由：§6.1 已把它定为 `committed` 为假的同一种更新；`text` 是增量（`protocol.ts` 的 `sessionEvent`），`render` 自己拼。打字机文字丢一段只少看几个字，转录到了就整体重画（§10.1）。
   - 代价：`SessionUpdate.uuid` 的注释写的是“出自哪条转录条目”（`packages/bridge/src/core/model.ts` 的 `SessionUpdate`），要改成“`committed` 为假时是空串”，写成实现票。
   - 写到哪：§6.1、§7.4 末段，标 [设计]；实现票改 `model.ts` 的注释。
6. **夹具**：选 (b)。在一次性会话里用 haiku 现造，脱敏按字段白名单：只留解析要读的字段（`type`、`subtype`、`uuid`、`parentUuid`、`logicalParentUuid`、`promptId`、`turnOrigin`、`origin`、`isMeta`、`isCompactSummary`、`isSidechain`、`message`、`toolUseResult`、`sourceToolAssistantUUID`、`timestamp`、`sentAtMs`），其余删掉；不带 `uuid` 的条目只留 `type`；附件只留 `type` 和链字段；路径换成 `/work/…`，会话 ID 换成固定值。造夹具的脚本和脱敏脚本进仓库（不在门槛里跑），产物进测试夹具目录。`/rewind` 的分叉用现造的转录改 `parentUuid` 做出来，夹具旁写明是改出来的。
   - 理由：甲、乙、丙三个会话已经造出了回合、工具结果、Bash 退出码、并行调用的分叉、钩子附件的叶子、`isMeta`、压缩、`/clear` 的 `derived-from`（实测第 4–7 节），用不着读用户的会话记录；白名单比逐项替换稳：带本机信息的字段多而且版本间会加（实测第 8 节）。
   - 代价：只有短会话的形状；子代理、很长的会话、后台会话没有（实测第 9 节）。在 Claude Code 会话里造的转录带 `via: "subprocess"` 的 `derived-from`，正好用来测“只认 `via: clear`”。
   - 写到哪：`docs/plan.md` M6 第 4 条改为“夹具在一次性会话里现造并按白名单脱敏”；§19 测试策略加一句。
7. **按转录对账**：M6 做，选 (a)，适配插件对它调 `delivery.report(命令 ID, { outcome: 'accepted' })`，核心只多一个读：取一个会话里 `unknown` 的行（现在的 `delivery.queue` 只给 `queued`、`sent`、`submitting`，`packages/bridge/src/core/delivery.ts` 的 `Delivery.queue`）。判法：跟着的转录里出现开启回合的条目，`origin` 是 mod 名，`message.content` 和那一行列出的正文（`sendText ?? text`，`delivery.ts` 的 `listed`）逐字相同，`sentAtMs` 不早于那一行的 `createTime`；同一条目只对一行，按排队顺序取最早的那行。
   - 理由：`report` 已经收还没回报的 `unknown`、`accepted` → `delivered`（§4.3“票 34 的实现”的 `report`），不用加核心动作；mod 提交的正文和转录里的逐字相同（实测第 4 节）。比 `sendText ?? text` 而不是飞书原文，正是 M7 `inbound.rewrite` 加附件路径之后送进去的那份。“时间在这次 `start` 之后”核心没存（`inbound` 表没有确认时刻的列），换成已存的 `createTime`：同一句话的提交不可能早于消息本身 [设计]。“更新话题里的提示”随 `inbound.state` 的事件由 M7 发。
   - 代价：核心加一个读和它的测试；两句正文相同、都 `unknown`、只执行了一句时，可能对到较早那句 [推断，少见]；停止接管之后才出现的条目不对账，那一行留在 `unknown`，这正是它如实的状态。
   - 写到哪：§7.2 第 11 条改成上面的判法，§4.3 `delivery` 的读加一项，标 [设计]；`docs/plan.md` M6 第 1 条的“`unknown` 按转录改成 `delivered`”不变。

**M6 留给 M7 的**：分支和回退的判断（含并行调用、钩子附件不算回退）、`sync.rebase` 的调用、工具种类和摘要、计划、折叠、思考摘要（这个版本没有文字）、`details`（重画、完整记录）、接管打开时把同步进度设到末尾（§9.2 第 3 步）、话题里对账后的提示。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳。跟随转录放在插件对象上（票 01 第 3 项），不放会话作用域，建议说结论不变。三条推翻 §7.4 的实测（`turnOrigin`、并行调用和钩子附件的分叉、`derived-from` 的 `via`）在 to-spec 一步改进 §7.4。写到哪按建议各条，写完在这里补一行指向。

写到（2026-12-18，to-spec）：`docs/spec.md` §6.1“M6 交出的那一层”、§7.2 先确认后执行第 11 条、§7.4（重写，含“起点”“夹具”）、§10.5、§19“转录”、§21 V8；`docs/plan.md` M6 第 4 条，M7 第 2 条。
