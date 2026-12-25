# 07: 斜杠命令归类：哪些不许从飞书发、在哪里拒；哪些算“换会话”、适配插件怎么告诉核心

Type: grilling
Status: resolved
Blocked by: 01

## Question

1. **拒绝放在哪**：规则 9 要桥接程序不发出 `/resume`（含别名 `RESUME_ALIASES`）和“不带参数会弹框”的命令（`DIALOG_WITHOUT_ARGUMENTS`），判断函数已经写在协议里（`refusedFromFeishu`）。真的桥接程序里谁调它：(a) 适配插件挂拦截钩子 `inbound.veto`，按这句话所在会话的 agent 种类只管自己的；(b) 核心在路由时经 `agent.adapter` 问一次；(c) 适配插件在列给持有者时才发现、当场按某种结局了结。拒绝时话题里那句说明（§7.5 写好的两句）由谁写进原因。
2. **M6 还是 M7**：`docs/spec.md` §4.4 说规则 9 的拒绝“由适配插件拒，M6”；`docs/plan.md` M7 第 1 条把“飞书发来的 `/resume` 一律拒绝”列在 `takeover` 插件下。契约测试里有 “rule 9: /resume in any form, and a dialog command without arguments, are refused; /clear, /branch are queued”（`packages/mod/test/bridge.test.ts`）。定一处，改掉另一处。
3. **哪些算换会话**：规则 9 列了 `/clear`（别名 `reset`、`new`）和 `/branch`。核心要在这句话登记、排队时就知道它是屏障（§9.7 第 1 步：在它之后到来的话保持 `queued`），而“哪条斜杠命令算换会话由适配插件告诉核心”（§4.4“以后加的行”）。(a) 适配插件在拦截钩子里给这句话打一个中性的标记（比如 `inbound.rewrite` 改写时带上“这是一道屏障”），核心存进这一行；(b) 核心经 `agent.adapter` 问“这条命令会不会换会话”；(c) 适配插件把命令名单交给核心（配置或注册时声明）。`/branch` 有没有别名、别名表要不要像 `RESUME_ALIASES` 那样由端到端运行从 Claude Code 里读出来核对。
4. **名单的家**：`DIALOG_WITHOUT_ARGUMENTS`、`RESUME_ALIASES` 和换会话的名单都放 `protocol.ts`（mod 和桥接程序共用），还是换会话的那份放适配插件（mod 不需要它）。

需要用户定：否。哪些命令拒绝、`/clear` 和 `/branch` 照常送进会话并自动跟，用户 2026-12-06 定过（需求 §7 同日“飞书里发换会话的斜杠命令”一段）；这里只定在哪里做。

## 为什么还没定

- 规则 9（`packages/mod/src/protocol.ts`）和它的 `refusedFromFeishu`、`RESUME_ALIASES`、`DIALOG_WITHOUT_ARGUMENTS`；参考桥接程序在排话时调它（`packages/mod/e2e/bridge.ts` 的 `ReferenceBridge`，`faults.sendRefused` 可以关掉）。
- `docs/spec.md` §4.4“路由（消息）”表后一段：“哪些斜杠命令不许从飞书发（协议规则 9）由适配插件拒，M6”；`docs/plan.md` M7 第 1 条：“飞书发来的 `/resume` 一律拒绝（§7.5）”。两处说的里程碑不同。
- `docs/spec.md` §7.5“会在终端弹出选择框的斜杠命令”：`claude-code` 适配插件带一份名单，命中时不送进会话，在话题里回一句；名单在 M7 逐个实测后填。
- `docs/spec.md` §4.4“以后加的行”和 §9.7 第 1 步：屏障“哪条斜杠命令算‘换会话’由适配插件告诉核心，所以归 M6”。
- `docs/spec.md` §11.3：入口按文本判一句话是不是斜杠命令（`inbound.kind`），普通的话和斜杠命令都先过 `inbound.rewrite`、`inbound.veto`；§5.4“核心接上扩展点的实现”的“拦截”：两个钩子都在 `root` 上调，开会话的第一句话问拦截时会话还不存在。
- 端到端运行有一步从 Claude Code 里读出 `/resume` 的别名、和 `RESUME_ALIASES` 核对（`packages/mod/e2e/run.ts` 的 “the aliases of /resume in the Claude Code run here are the ones the bridge refuses”）。

## 已知的选项

- **拒绝**：(a) `inbound.veto`：拒绝走已有的 `rejected` 和提示，原因文字随否决给出；开会话的第一句话（会话还不存在）也过它；适配插件要从上下文的会话查 agent 种类；(b) 问 `agent.adapter`：核心多一种 `op`，入口多一次分派；(c) 列出时才拒：那时这句话已经 `sent`，要另找一种结局，和“不送进会话”的字面相合但多绕一圈 [推断]。
- **屏障的标记**：(a) 拦截里打标记：核心存一个中性的列（“换会话”），不认识命令名；(b) 问 `agent.adapter`：每句斜杠命令多一次分派；(c) 名单交给核心：核心里出现 Claude Code 的命令名，和需求 §11 相反 [推断]。

## 建议（待主会话定）

前提：票 01 定成“适配插件里有一层不碰 I/O 的纯判断，`agent.adapter` 的处理函数只分派到它”[假设]；票 03、04 和本票不相交，只假设成员存储认得出“发出换会话命令的那个进程注册了新会话”（屏障落定，归票 09）。实测见 `docs/research/m6-slash-commands.md`（Claude Code 2.1.353）。

### 1. 拒绝放在哪：推荐 (b)，核心在路由时经 `agent.adapter` 问一次“这条斜杠命令怎么归类”，和第 3 问合成同一个 op

- 做法：`kind` 为 `slash` 的话，核心在 `inbound.rewrite`、`inbound.veto` 之后、写下去向的那个事务之前（`packages/bridge/src/core/routing.ts` 的拦截那一段），按会话的 `agent`（开会话路径按要开的 agent）调 `{ op: 'classify', sessionId, text }`，回 `{ refuse: 原因 }` 或 `{ movesSession: boolean }`。`refuse` → `rejected`，新增原因 `{ code: 'agent-refused', text }`，文字就是 §7.5 写好的两句，由适配插件给（纯函数里调 `refusedFromFeishu`）。
- 不选 (a) `inbound.veto` 的理由：
  - veto 不按 agent 分派（`packages/bridge/src/host/contract.ts` 的 `inboundVeto`，不按键的 `first`），适配插件得自己查会话是哪种 agent、开会话路径上还没有会话；`agent.adapter` 本来就按 agent 种类分派（§5.4“分派”表）。
  - 适配插件不在（停用、被故障边界停了、被替换）时 veto 没有处理函数，静默放行：这句 `/resume <ID>` 照常排队（§4.4“适配插件不在或还没报上会话时”等 30 秒），适配插件回来就列给 mod，终端真的换到别的对话。§5.5 第 12 条定过“放过去等于绕过否决”。经 `agent.adapter` 问，核心看得到没人回答（`Dispatch` 的 `unhandled`），可以照同一原则转 `rejected`、附“重新发送”。
- 不选 (c)：那时已是 `sent`，状态机没有 `sent` → `rejected` 的边，要另造结局 [推断]。
- 代价：`AdapterRequest` 多一种 op；斜杠命令路由时多一次 10 秒上限的调用（普通的话不问），出错、超时、中止按 `intercept-failed` 同样处理；适配插件不在的那段时间斜杠命令直接 `rejected`，而普通的话照旧等 30 秒；多一种原因 code，M7 的 `inbound` 据此不附“重新发送”（重发注定被拒）。
- 写到哪：spec §4.4“路由（消息）”表后那段改写、§5.4 `agent.adapter` 一行和 §6.2 草图加 `classify`、§7.5 写明原因文字由适配插件给；实现票两张：核心一侧（op、调用、原因 code，测试含“适配插件不在时斜杠命令转 `rejected`”），适配插件一侧（归类的纯函数）。

### 2. M6 还是 M7：推荐 M6、由适配插件做（§4.4 为准），改 plan M7 第 1 条

- 理由：认命令名是 Claude Code 专有的事，需求 §11 要核心和其他插件只认中性概念，`takeover` 是中性插件，不该认得 `/resume`。而 plan M6 第 1 条要把契约测试改成驱动真的桥接程序，`packages/mod/test/bridge.test.ts` 的 “rule 9: /resume in any form, and a dialog command without arguments, are refused; /clear, /branch are queued” 在 M6 就需要真桥接程序会拒。
- 代价：M6 多一个 op 和两侧测试；M7 只剩提示的样子。
- 写到哪：plan M7 第 1 条删“飞书发来的 `/resume` 一律拒绝（§7.5）”；§11.4 `rejected` 一行加“适配插件拒绝的斜杠命令：说原因，不附重新发送”（M7 `inbound` 照做）；plan M6 第 5 条“送达、斜杠命令”下加归类；实现票写明契约测试的 rule 9 那条从入口（`inbound.claim`）驱动，不再直接往队列里塞。

### 3. 哪些算换会话：推荐 `/clear`（别名 `reset`、`new`）和 `/branch`，由第 1 问同一次 `classify` 的 `movesSession` 告诉核心，核心存进这一行的一个中性列

- 为什么在路由时：屏障要让“在它之后到来的话”保持 `queued` 不列（§9.7 第 1 步），后来的话路由时就得知道前面有屏障，所以标记要和这条命令写成 `sent` 在同一个事务里落库，只有路由时来得及。(a) 给 `Draft` 加字段也行，但 `inbound.rewrite` 是瀑布，M7 的 `inbound` 插件改附件时写 `{ text }` 会把字段丢掉 [推断]；(c) 把名单交给核心，违背需求 §11。
- 实测（2.1.353）：`reset`、`new` 在 `command.run` 钩子之前就解析成 `clear`，`continue` 解析成 `resume`。`fork` 是独立命令，不是 `branch` 的别名；`/fork` 前后 `$.session.id()` 不变，它把对话复制进一个新的后台会话、原会话照旧，不算换会话。`/branch` 的别名查不全：`$.command.list()` 不列别名（`.claude-plugin/types/claude-code/index.d.ts` 的 `CommandInfo`）。
- 核对：端到端运行从二进制读别名的那一步（`packages/mod/e2e/run.ts` 的 `resumeAliases`）从 2.1.349 起读不到命令定义，返回空表，那一步会失败（推出来的，没跑端到端）。推荐改成经 Claude Code 自己的解析核对：驱动插件挂 `command.run`、不调 `next`（命令不执行），逐个跑名单里的名字，断言钩子收到的 `e.command` 是期望的（`resume`、`clear`、`branch`），换会话名单和 `RESUME_ALIASES` 一起核对。代价：只能核对已知别名，发现不了新加的；新的 resume 别名会被当普通命令送进去，弹框时 mod 回报 `dialog`，带参数时终端换走、按规则 10 当离开处理，不丢话但违背规则 9 [推断]。
- 写到哪：spec §9.7 第 1 步、§4.4“以后加的行”写明“适配插件经 `classify` 告诉核心”；实现票：核心存列、判断函数多一行；端到端那一步的改法并进票 11（mod 的遗留）。

### 4. 名单的家：推荐三份都放 `packages/mod/src/protocol.ts`

- 理由：规则 9 的正文已经点名 `/clear`、`reset`、`new`、`/branch`，名单和规则放一处；核对名单的端到端运行在 `packages/mod/e2e/`，mod 只能引自己目录里的文件（`protocol.ts` 开头），放进适配插件就得让 mod 的测试反过来引桥接程序。加一个 `SESSION_MOVING`（`clear`、`reset`、`new`、`branch`）和它的判断函数，`refusedFromFeishu` 不动；只加常量、不改消息，不升 `PROTOCOL_VERSION` [推断]。
- 代价：`protocol.ts` 多一份 mod 自己不用的常量；M7 往 `DIALOG_WITHOUT_ARGUMENTS` 加名字也是改 mod 包。
- 写到哪：实现票改 `protocol.ts`（常量，规则 9 加一句名单在哪）；spec §7.5 写“名单在 `protocol.ts`，适配插件读”。

### 顺带（不在本票范围）

- 从飞书发 `/fork`：会在同一目录开一个后台会话，没有话题跟它，原会话照常；需求里没有对它的决定，不违背“一个话题对应一个会话”，照常放行 [推断]。
- `/background`、`/stop`、`/exit`、`/cd` 没测，说明文字在研究文档里；`/stop` 会结束持有者的进程，按规则 1 处理。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳，没有改动。理由就是建议里写的，主会话核对过证据（`docs/research/` 里对应的实测文件）。写进规格、计划和协议的去处按建议各条的“写到”，在 M6 的 to-spec 一步统一写，写完在这里补一行指向。

写到（2026-12-18，to-spec）：`docs/spec.md` §4.2 `inbound.move`、§4.4“路由（消息）”表后一段和状态表 `rejected` 一行、§5.4 `agent.adapter` 一行、§6.2、§7.5“谁认这些命令”“名单”“别名的事实”、§9.7 第 1 步、§11.4、§20 第 32、33 条；`docs/plan.md` M6 分界、第 2（规则 9）、3、5 条，M7 第 1 条删了 `/resume` 的拒绝。

**更正（2026-12-18，M6 设计评审第 5 条，主会话定）**：`classify` 是异步的，一条斜杠命令等它回答时还在 `received`，判断的“前面还有”不数 `received`，后来的一句普通的话会先被判成 `sent`、在旧对话里执行，越过本该是屏障的 `/clear`。补定：同一话题里排在一行还在 `received` 的斜杠命令后面的话，照排在屏障后面等（`move`），那一行写下路由结果时在 `moveTo` 收口重新判断（规格 §4.4“M6 加的行”的“屏障”）。
