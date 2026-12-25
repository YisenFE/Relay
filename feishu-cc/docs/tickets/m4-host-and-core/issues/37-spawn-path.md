# 37: 开会话路径：新开会话、凭启动凭据认出它、两步建话题，2 分钟上限和重启后恢复

Status: resolved
Blocked by: 35

## 做成什么

新建会话、监听群这两条路径上，一张表单提交出一句要送进新会话的话。核心登记它、经适配插件新开一个后台会话、等会话登记上来、建话题、写绑定，然后按正常流程送达。做完之后能看到：

- **登记**（`inbound.claimSpawn(form)`）：键从会话选择器转来的沿用原消息 ID（这就是 `awaiting_pick` 那一行点“新建会话”、提交表单之后的去向），其他情况取 `spawn:<表单卡片消息 ID>`；路径记 `new`（或 `watch`），按 `live` 处理。同一张表单再次提交时，这一行不是 `failed` 就返回“已经提交过”；是 `failed` 就尝试号加一、重新来。第一句话先过 `inbound.rewrite`、`inbound.veto`（被否决 → `rejected`）。
- **新开**（`spawn.newSession({agent, cwd})`，真实现）：核心经 `agent.adapter` 分派给适配插件，不带第一句话；适配插件返回启动凭据（对 Claude Code 是后台会话的短 ID 和会话名），核心记进这一行的 `spawn` 字段（实例、工作目录、会话名、启动时间，启动后补上短 ID），这一行记为 `queued`，开始计 2 分钟。
- **两步**，因为建话题是网络调用，不能放进同步的事务：
  1. 适配插件登记会话（`sessions.upsert`）时带上凭据，核心据此认出是这一行在等的会话，在登记的同一个事务里把这一行的 `spawn` 进度记为“会话已到、待建话题”，并打开接管；
  2. 事务外经端口建话题（`bindings.ensure`），建成后在一个事务里写绑定，这句话按“排不排队”重新判断，转为可以交给持有者（`sent`），之后按正常流程送达。
- **第一句话的判断**：绑定写下之前，不做“排不排队”里“没有绑定”那一行的检查（去向由 `spawn` 进度决定）；“没接管”的检查照做。
- **失败**：启动立即失败、建话题失败、或 2 分钟内没走完 → `failed`，原因写明。
- **迟到的注册**：这一行已经是 `failed` 时会话才注册上，照样建绑定、打开接管（之后“在新话题里说明情况、附‘发送第一句话’”由 M7 的插件订阅状态去做）。对这一行点“重新发送”时，如果按短 ID 已经找到了会话，就送进那个会话，不再新开。
- **重启后**：按 `spawn` 进度接着做：还在等登记的，按落库的启动时间接着计 2 分钟；进度停在“会话已到、待建话题”的，接着建话题。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.4“开会话路径（新建会话、监听群）”全文、“排不排队”表的“新建会话、监听群开会话的第一句话”一行、“状态与转换”表 `awaiting_pick` 行的“点新建会话”和 `queued` 行里建话题的格子；§4.3 表里 `spawn`、`inbound` 的 `claimSpawn`、`sessions` 的 `upsert`、`bindings` 的 `ensure`，“M4 要实现的动作”里 `sessions.upsert`、`inbound.claimSpawn`、`spawn`；§6.2（`spawn` 返回启动凭据；新开的成败以会话登记上来为准）；§2“启动凭据”“幂等键”；§7.8（Claude Code 一侧怎么新开，M6）。
- plan M4 第 2 条第 2 点（`spawn` 真实现）、第 6 点（开会话路径的两步、落库与恢复，含建话题失败）。
- 决策票 09（`spawn` 返回启动凭据）、10（`bindings.ensure` 经端口，M5 接真的）。

## 在哪里测

brief 的核心接缝：真的 SQLite 放临时目录，假时钟，假的适配插件（经 `agent.adapter` 收新开、返回凭据或立即失败；经 `sessions.upsert` 带凭据登记），假的建话题端口（可设成成功、失败、挂住）。

brief 核心测试清单里开会话路径那一串逐条一个测试：凭启动凭据认出会话；登记时记“会话已到、待建话题”并打开接管；事务外建话题后写绑定；绑定写下之前不做“没有绑定”的检查而“没接管”照查；建话题失败；2 分钟上限；迟到的注册；重启后按 `spawn` 进度接着做（两种进度各一个）。

本票管的“状态与转换”表格子（每格一个测试；全表归属见票 34）：
- `awaiting_pick`：点“新建会话”，提交后转入开会话路径（键沿用原消息 ID）；
- `queued`：新开的会话登记并建好话题 → `sent`；建话题失败 → `failed`；新开会话失败 → `failed`。

“排不排队”表里本票管的行：新建会话、监听群开会话的第一句话（排队，2 分钟，过了 → `failed`）。

**崩溃一致性**：在“会话已到、待建话题”写下之后、建话题之前丢掉核心对象，重新打开同一个库，重启后的恢复接着建话题，只建一次绑定。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] `claimSpawn` 登记出一行，键为 `spawn:<表单卡片消息 ID>`（从选择器转来的沿用原消息 ID）；假的适配插件收到新开（不带第一句话），返回的凭据记进这一行，状态 `queued`。
- [x] 同一张表单再提交：不是 `failed` 时返回“已经提交过”，不新开第二个会话；是 `failed` 时尝试号加一、重新新开。
- [x] 第一句话被 `inbound.veto` 否决 → `rejected`，不新开会话。
- [x] 假的适配插件带凭据调 `sessions.upsert`：同一个事务里这一行的进度变成“会话已到、待建话题”、会话打开了接管；之后假端口建话题成功、绑定写下，这一行变成 `sent` 并被 `listable` 列出。
- [x] 绑定写下之前，这一行不会因为“没有绑定”被判 `rejected`；会话在此期间被停止接管时 → `rejected`。
- [x] 建话题失败 → `failed`，原因写明；会话已登记，没有绑定被写下。
- [x] 新开立即失败 → `failed`，原因是适配插件给的。
- [x] 假时钟走过 2 分钟会话还没登记 → `failed`。
- [x] 这一行已 `failed` 之后会话才带凭据登记：照样建绑定、打开接管；之后对这一行点“重新发送”，送进这个已找到的会话，不再新开。
- [x] 重启后：还在等登记的行按落库的启动时间接着计时；停在“待建话题”的行接着建话题，只写一次绑定。
- [x] 本票新增的每种状态变化，在核心的事件出口上用收集器断言收到了对应的事件（`inbound.state` 带新状态，或规格 §5.4 写的那个事件）。
- [x] `npm run check` 通过。

## 不在这张票里

- 表单本身、表单卡片上的提示、新话题里的说明和“发送第一句话”：M7 的插件（新建会话、监听群、单聊主界面）订阅 `inbound.state` 去做。
- `bindings.ensure` 建话题的真实现：M5。
- 适配插件怎么启动后台会话、按会话名在 `claude agents --json` 里找、目录没被信任时的提示：M6。
- 拦截钩子出错、超时或被中止时转 `rejected`：票 40。
- “`queued` 的事落定 → 重新判断 → `sent` 或按那一行处置”这一步本身：票 35，本票在绑定写下后调它。
- 观察事件接到分发队列、夹具插件真的收到：票 40。本票的事件只在核心的事件出口上用收集器断言（出口由票 33 立起），不碰分发队列。

## Comments

### 2026-12-09，票 37（实现）

- 代码（`packages/bridge/src/core/`）：`spawn.ts`（`newSession`、和 `resume` 共用的 `ask`、`Spawner` 服务对象；开会话路径的 `startSpawn`、`launch`/`launchAnswered`、第一步 `ticketRegistered`/`arrive`、第二步 `bindNew`/`topicMade`、`resumeTopics`、`sessionName`、`pendingSpawn`、`renewSpawn`）；`inbound.ts`（`claimSpawn`）；`routing.ts`（`route` 分出开会话的行：没记下会话的走 `routeNew` 新开，记下了的按 `sessionOf` 送进那个会话；拦截抽成 `intercept`；`decideRoute` 对“已到、话题没建成”的行把“没有绑定”改成等 `spawn`；`queueFor` 等 `spawn` 时去建话题）；`sessions.ts`（`upsert` 带凭据时调 `ticketRegistered`）；`bindings.ts`（`ensure` 抽成顶层 `ensureBinding`，正在建的记在 `Parts.topics`）；`takeover.ts`（`set` 抽成顶层 `setTakeover`）；`delivery.ts`（`resend` 对没记下会话的开会话行把 `spawn` 退回 `pending`）；`core.ts`（`Core.spawn`，`recover` 调 `resumeTopics`）；`waits.ts`（`WAITS.spawn`，2 分钟）；`inbound-rows.ts`（读 `spawn` 列、两个新原因）；`model.ts`（`SPAWN_PATHS`、`Spawn`、`SpawnForm`、`SpawnClaimed`、`Registration.ticket`、`Inbound.spawn`、`WAIT_FOR` 加 `spawn`、`Reason` 加 `spawn-failed`/`topic-failed`、`AdapterRequest` 拆成 `SessionRequest | LaunchRequest`、`AdapterAnswer` 加 `{ ticket }`、`SpawnRequest`、`Launched`、`Started`、`Failed`、`InboundContext.sessionId` 可空）；`parts.ts`（`topics`、`tickets`）；`decide.ts` 只改了开头的注释。设计写进规格 §4.3 新的“票 37 的实现”一段；§4.3 表里 `spawn` 一行、票 34/35 两段里指向本票的句子、§4.4“开会话路径”末尾、§5.4 `agent.adapter` 一行、§6.2 草图跟着改了。
- **改到的共用文件**（给并行的票 39 合并看）：`src/host/contract.ts`（`inbound` 令牌加 `claimSpawn`，被 oxfmt 折成多行；新令牌 `spawn`；转出 `SpawnService`）；`src/host/core-plugin.ts`（多绑 `core/spawn`）；`test/core-world.ts`（假适配插件收 `spawn`，`World.launches` 记新开请求，`asked` 的类型改成 `SessionRequest[]`，`Via` 多 `spawn`，选项 `spawn`，默认值抽成 `answering`）；`test/loader.test.ts`（`core` 提供的服务列表多 `core/spawn`）；`test/core-entry.test.ts`（一行：`context.sessionId` 可空后模板里包 `String`）；`quality/unmeasured-baseline.json`（手写：`inbound` 令牌原来那一行的四条去掉，折行后的 `claim`、`claimSpawn`、`click`、`get` 第 3 个、`list` 第 2 个和 `spawn` 令牌的两条加上，理由照抄同类条目、测试文件多列 `test/core-spawn.test.ts`）。没碰 `test/helpers.ts`、`src/host/` 别的文件、`packages/kernel`、`scripts`；没加迁移（票 39 会加版本 5）。票 39 往令牌里加 `get: true,`、`list: true,` 的行时，`nth` 会跟着位置变，合并时要按 `npm run check -- measured` 的输出重排这几条。
- 自己定的（理由都在规格“票 37 的实现”里）：
  - 先落库、后问适配插件：否决通过后一个事务写下 `queued`、等 `spawn`、`spawn` 进度 `launching`，提交后才发 `{ op: 'spawn' }`，停在 `received` 的开会话行一定没问过，重启时重新路由不会开出第二个会话。代价：问了、凭据没落下时崩溃的那一次只能等 2 分钟到点 `failed`（按名字找归 M6，记进了 plan M6）。
  - 会话名由核心定，按尝试取：`feishu-` 加命令 ID 的 SHA-256 前 8 位；`newSession` 的签名因此是 `{ agent, cwd, name }`（规格原文 `{agent, cwd}`、“键的短码”）。
  - “实例”不在核心的 `spawn` 字段里，归适配插件（M6）。
  - 每次新开只认一次：已记下会话的行不再认，停止接管后再次注册不会把接管打开（有测试）。
  - 会话先于适配插件的回答登记：凭据记在内存 `Parts.tickets`，回答到时当场认出（有测试）；不为此加 `sessions` 的列和迁移。
  - 迟到的注册对不在等的行（`failed`、`discarded`）一律照样建绑定、开接管、状态不变；回答迟到（过了 2 分钟）也照记凭据。
  - 建话题失败：仍在等的转 `failed`（`topic-failed`），进度留在 `arrived`，下次启动、或点“重新发送”时再建；当场不重试（记进 plan M5）。
  - “重新发送”：已记下会话的送进那个会话（话题没建成的先等 `spawn` 再建一次话题），没记下会话的新开、旧凭据作废；同一张表单 `failed` 后再提交一律新开。
  - 从选择器来的表单：那一行须是 `awaiting_pick`，否则回 `changed`（`SpawnClaimed` 的第三种回答，票里只写了“已经提交过”）；`origin_card` 记表单卡片。
  - 第一句话的 `kind`：以 `/` 开头是 `slash`，否则 `prompt`（主界面的 `chat_command` 不适用）。
- 测试：新文件 `test/core-spawn.test.ts`（31 个，复看后 37 个）：验收逐条至少一个，状态表 `awaiting_pick` 的“点新建会话”和 `queued` 的三格（登记并建好话题 → `sent`、建话题失败 → `failed`、新开失败 → `failed`）各一个，“排不排队”里第一句话的 2 分钟一个；另有：从选择器来而那一行已不在等选择、`watch` 路径和斜杠命令、改写时上下文里会话为空、新开没人答/抛错/不给凭据、绑定写下之前报 `liveness` 的几种变化和解绑都不拒、停止接管之后再次注册不再打开接管、凭据谁都不认、会话先于回答登记、话题到 2 分钟之后才建好、回答在 2 分钟之后才到、回答在新尝试之后才到、旧话题在新尝试之后才建好、“重新发送”拦截期间旧会话登记、“重新发送”在话题失败之后、重启的四种（等登记、待建话题、绑定已写未标、停在 `received`）、`spawn` 令牌、回答落库失败只记日志。每种新状态变化都在事件出口上断言。改了的旧测试只有上面“共用文件”里那两处，断言的行为没变。
- 验证：`FEISHU_CC_GATE_PROCESSES=4 npm run check` 全过（test 约 70 秒）。门槛外 `nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2` 跑全部核心测试和 `loader.test.ts` 全过。手动变异 36 处（脚本 `/private/tmp/claude-501/s/796444270905/scratchpad/t37/mutate.py`，跑十个核心测试文件），起初 7 处没被杀：4 处是多余的条件（认凭据时“没记下会话”和“进度 `launched`”两者等价，回答时的“进度 `launching`”，建话题后的“进度 `arrived`”），删掉了多的那一半；`Parts.tickets` 认出后删条目只影响内存，删掉了这段代码（改成不清，规格写明）；回答时不比尝试号、建话题后不比会话两处补了测试（“回答在新尝试之后才到”“旧话题在新尝试之后才建好”）；剩下 1 处是我自己造的：`route` 里“没记下会话”换成“进度 `pending`”，两者对停在 `received` 的行等价，不是 mutator 会造的变异。第一个提交时的说法“留下的都被杀”不准：`mutate2.py` 那次建话题后的两处条件还有 2 处存活，之后才把那里改成只比会话。复看后补的提交里，对最终代码的三处条件（认凭据、回答、建话题后）各造“去掉一半”“`||`/`&&` 互换”两个变异，加上“记 `Parts.tickets` 不等提交”“建话题不等提交”两个，共 8 处重跑（`mutate3.py`），全被杀。都已恢复。收尾 `pgrep -fl "feishu-cc.ts run"` 为空。
- 没测的：真的适配插件和 `claude --bg`（M6）、真的建话题端口（M5）、真时钟；宿主接缝上没有开会话的测试（`core` 插件绑 `core/spawn` 只由 `loader.test.ts` 的服务列表看到，`claimSpawn` 经令牌只在核心接缝上调过）。
- 留给后面的票：M5 定建话题失败要不要当场重试（plan M5 第 7 条）；M6 处理 `spawn` 请求、注册时交凭据、问了还没落下凭据时崩溃的那一次怎么告诉核心、“实例”记在哪里（plan M6 第 1 条）；M7 的插件订阅 `inbound.state` 发表单卡片上的提示、新话题里的说明和“发送第一句话”；票 38 造 `awaiting_pick` 行（本票测试用 SQL 插）；票 40 接事件出口、拦截钩子出错时转 `rejected`（开会话的第一句话也走 `intercept`）。
- 变异基线条目原文改到 0 条：bridge 没有 `mutation-baseline.json`，内核、mod、`scripts` 一个文件没动。
- 复看后补（第二个提交）：规格那段标 [已测试] 而没有测试的几处补了测试：适配插件的事务回滚时不认、不建话题（另一个：早登记被回滚后回答到了也不认，证明 `Parts.tickets` 是提交之后才记的）、`discarded` 之后的迟到注册、绑定写下之前变成 `blocked` 和遗忘时的撤回、重启后会话照样凭库里的凭据认出、重启时端口挂住不卡 `recover`。规格 §2“启动凭据”、§4.4“做法”改成凭据只是短 ID、会话名由核心给；`Session` 不再继承 `Registration.ticket`；`Reason` 的注释补了两个新原因。
- 产品里看得到、我自己定的（文档没定、也没有用户的决定，主会话可据此决定要不要问用户）：（1）已点“不发了”的那一行，会话迟到登记时照样打开接管、建话题；（2）超时之后点“重新发送”或重新提交表单，旧会话再迟到登记就只是登记，成了没接管、没话题的后台会话；（3）建话题失败后当场不重试，只在重启、“重新发送”时再建；（4）从选择器来的表单，那一行已不在等选择时回 `changed`。
- 代码结构：`routing.ts` ⇄ `spawn.ts`（经 `spawn.ts` → `bindings.ts` → `changes.ts` → `routing.ts`）现在有循环导入，彼此只在函数调用时引用，模块顶层不用对方的东西，测试都过。
- 与规格原文不一致、已按这里的写法改了规格的两处（都是规格自己的 [设计]，不涉及用户的决定）：`newSession` 多一个 `name` 参数，会话名按尝试取而不是“键的短码”；“实例”不进核心的 `spawn` 字段。协议和规格之间没发现不一致。
