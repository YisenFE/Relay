# 39: 其余核心服务：`sync`、`questions`、`cards`、`config`

Status: resolved
Blocked by: 27, 29, 33

## 做成什么

状态库加一个迁移，建 `sync_cursor`、`questions`、`cards` 三张表（规格 §4.2 各行）；规格 §4.3“M4 要实现的动作”里剩下的四个核心服务，经能力插件 `core` 绑成内核服务，插件写进 `deps`、用 `ctx.use` 调。M4 里还没有用它们的插件（输出渲染、选择题、空闲提醒、设置等在 M7 起），做完之后插件能经它们读写，约束在动作里成立：

- **`sync`**（`sync_cursor` 表）：`advance(sessionId, uuid, cardId)` 把同步进度推进到这条转录的 `uuid`、记下当前开着的卡片；`rebase(sessionId, uuid)` 把进度移到分叉点（终端里 `/rewind` 或分叉之后）；`get` 读出进度。
- **`questions`**（`questions` 表）：`open`、`answer`、`expire`、`get`、`list`；约束“一个工具调用最多一个打开的问题”在 `open` 里保证；`status` 在 open/answered/expired 之间按动作转换，已经 answered 或 expired 的不能再 answer。
- **`cards`**（`cards` 表）：`record`（记下一张卡片的消息 ID、会话、回合、角色、状态）、`setState`、`setOpen`、`get`、`list`。
- **`config`**：`get` 读当前生效的配置（只读）；`update(patch)`：文件当前校验不过就拒绝（返回“配置文件当前有错，先在电脑上改对”，不覆盖用户没改完的内容）；否则校验、原子写入并保留注释，把写入的内容记为“最后读入的”，自己排一次重载（票 29 的生命周期队列），然后返回，不等插件换代；换代的结果另行通知（经 `config.changed` 或 `host.notice`）；改动后不合格的 patch 被拒、文件不变。写回用票 27 立起的写回函数；监听读到自己写的内容时按“最后读入的”哈希忽略，所以重载靠 `update` 自己排，不靠监听。

每个写动作能放进 `core` 的 `transaction(fn)`，和插件存储的写入一起提交或回滚。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.2 `sync_cursor`、`questions`、`cards` 三行；§4.3 表里 `sync`、`questions`、`cards`、`config` 四行和“M4 要实现的动作”的“`sync`、`questions`、`cards`：表里的动作照写”“`config`：`get`、`update`”；§7.4 第 6 条（分支规则：`rebase` 用在哪里）；§16.1“写回”；§5.6 的 `core` 一行（配置服务的读取、校验、写回也绑在 `core` 上）。
- plan M4 第 1 条第 4 点（`config.update`）、第 2 条第 2 点。规格 §16.1“写回”（`config.update` 自己排一次重载；文件当前有错时拒绝）、§4.3 表里 `config` 一行。
- 决策票 02（配置服务经 `core` 绑成内核服务）、04（核心动作、配置服务走内核服务，不放进工厂收到的东西）。

## 在哪里测

brief 的核心接缝：真的 SQLite 放临时目录，经内核服务调（夹具插件写进 `deps` 用 `ctx.use`）。`config.update` 的测试要真的配置文件放临时目录，经宿主接缝起桥接程序（它要监听和重载），用 `status` 或夹具插件观察。

- `sync`：`advance` 后 `get` 得到新进度；`rebase` 把进度移回；不同会话互不影响。
- `questions`：同一个工具调用第二次 `open` 被拒；`answer` 一个 open 的问题变成 answered；再 `answer` 或 `expire` 一个已 answered 的被拒或不改；`list` 按会话和状态取。
- `cards`：`record` 后 `get`、`list` 读得到；`setState`、`setOpen` 改得到。
- `config`：`update` 返回时文件已改、注释还在，生命周期队列里多了一次重载，返回时生效的配置还没变、那次重载做完之后才变；文件当前有错时 `update` 被拒且文件没动；不合格的 patch 被拒且文件没动；监听读到 `update` 写的内容不再排第二次重载；`get` 返回当前生效的那份，文件刚写入、还没重载完时仍是旧的。
- 在 `transaction(fn)` 里调这些写动作再让 `fn` 抛错，全部回滚。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 插件经 `ctx.use` 拿到 `sync`、`questions`、`cards`、`config` 四个服务。
- [x] `sync.advance` 之后 `sync.get` 返回新的 `uuid` 和卡片；`sync.rebase` 把进度移到给定的 `uuid`。
- [x] 同一个工具调用已有一个打开的问题时，再 `questions.open` 被拒；`answer` 让问题变成 answered，已 answered 或 expired 的问题不会再变。
- [x] `cards.record`、`setState`、`setOpen` 之后 `get`、`list` 读得到对应的值。
- [x] `config.update` 校验通过时原子写入、保留注释和顺序，自己排一次重载，返回时不等插件换代；那次重载做完后 `config.get` 读到新值、读这一段的插件换了代；监听读到这次写入不排第二次重载。
- [x] 配置文件当前校验不过时，`config.update` 返回“配置文件当前有错，先在电脑上改对”，文件内容不变。
- [x] `config.update` 收到不合格的 patch：返回校验错误，文件内容不变。
- [x] `config.get` 返回当前生效的配置，不是文件里刚写下、还没生效的那份。
- [x] 这些写动作在 `transaction(fn)` 里、`fn` 抛错时全部回滚。
- [x] `npm run check` 通过。

## 不在这张票里

- 配置文件的解析、校验、监听、写回函数本身：票 27。重载和生命周期队列本身：票 29。
- `config.changed`、`host.notice` 经观察钩子广播：票 30。
- 用这些服务的插件（输出渲染、选择题、空闲提醒、设置）：M7 起。

## Comments

- 2026-12-09（实现，第二工作树 feishu-cc-m4-lane2）：做法和测到的写在规格 §4.2 三行和 §4.3“票 39 的实现”，§16.1“写回”补了一句。取舍：
  - 迁移 `createOutputTables`（在本分支上是版本 4；票 36 在主分支上已经占了版本 4，cherry-pick 时它排在 `addForgottenReported` 之后、成为版本 5）发布后不再改，所以只在封闭的取值上加 CHECK（`questions.kind`、`questions.status`、`cards.open`）；`cards.role`、`cards.state` 不加。`questions.tool_use_id`、`card_message_id`，`cards.session_id`、`prompt_id` 可空，免得以后为放宽 NOT NULL 重建表。规格的表没列而本票加的列：`questions.answer`、`questions.opened_at`，`cards.open`（`setOpen` 要有地方写）、`cards.recorded_at`。
  - `questions.answer`/`expire` 对不是 open 的问题返回 `not-open`、不抛：两边先答的生效，后到的是常态。`sync.rebase` 对从没推进过的会话抛 `Refused`，开着的卡片不动。
  - `config.update` 在 `transaction(fn)` 里一律拒绝（文件写入回滚不了），所以验收“这些写动作在事务里回滚”只对 `sync`、`questions`、`cards` 的七个写动作成立，`config.update` 的那一面是“被拒、文件不动”，两样都测了。
  - `ConfigFile.write` 原来遇到做不出来的改动（往标量下面写、删一个上一级不在的键）会让 `yaml` 抛错，现在前者拒绝（算改动后不合格）、后者什么都不做；键的路径为空也拒绝。
  - 写一个配置里没有定义的键不拒绝，照规格 §16.1“未知的键”忽略并提示；写文件本身出错照票 27 抛出。都没有构造。
  - 这四个服务不发事件（§5.4 观察表里没有）；三张表的行不清理、遗忘会话也不删，记进 plan M4“以后再议”。
- 宿主接缝：`config.update` 自己排的那次重载测到了（票 29 只测了监听那一边）：假时钟没走、防抖没到点，`bridge.idle()` 后生效；之后监听读到回声被哈希挡掉，不排第二次。在 `setup()` 里调 `update` 也测了。
- 顺带修的测试隐患（票 32 发现的）：`test/helpers.ts` 的 `post` 加了整段回答的客户端时限（`ANSWER_LIMIT_MS` 15 秒，第 7 个参数可放宽），到点销毁请求、以写明方法和路径的断言失败。验证：把 `src/host/endpoints.ts` 的 `local.endpoint` 改成不按键（票 32 那次的变异）跑 `test/endpoint.test.ts`：只加时限时各个测试 15 秒就失败，但文件跑完 18 个测试后仍挂着（5 分钟后手动杀掉）；逐个单跑找到是“a poll whose client went away”里那条裸连接在断言失败前没销毁，挡住了桥接程序收尾。`raw()` 改成收 `t`、自己登记收尾时销毁之后，同样的变异下整个文件 151 秒失败退出，`pgrep` 没有残留；变异已恢复。另用一个永不作答的 Unix socket 服务器验了 `post` 300 毫秒到点抛 “POST /sessions/x/poll got no whole answer within 300 ms”、文件立即退出。
- 改到的行在 `packages/*/quality/mutation-baseline.json` 里作为条目原文出现的：0 条（桥接程序还没有变异基线，本票没动内核和 mod）。
- 没测的：真实飞书卡片和插件怎样用这三张表（M7 起）；写文件失败时 `config.update` 的表现。
- 2026-12-09 后续：
  - 看到但没定的（留给主会话）：`ConfigFile.write`（票 27 的写回）经 `yaml` 重新输出整份文件，行内列表的写法不保留：`allowlist: ["ou_old"]` 写回后成了 `allowlist: [ "ou_old" ]`，哪怕这次改的是别的键。用户会看到：在飞书里改一项设置，电脑上的配置文件里没改的列表也换了样子（注释和顺序还在）。而且文字变了，连什么都没改的 `update` 也会重写文件、排一次重载（没有插件换代）。可选：照现在这样，规格里写明；或写回时把没碰的节点按原文保留（要在 `yaml` 的文档接口之外处理，代价未估）；或在 `update` 里先比较改动前后的值、没变就不写。我倾向第三种的一半：值没变时不写不重载，便宜；写法保留另议。不定的话，行为照现在，规格 §4.3“票 39 的实现”已写明。测试改用块状列表，没有留断言。
  - 宿主接缝的 `config.unchanged` 断言改成和写回之前比（原来断言为 0，监听挂上之前写的文件要是来了迟到的目录事件，会在 `clock.advance(1000)` 时触发一次读，测试会无端失败）。
  - 卡片的 `session_id` 是卡片属于的会话，不论发在哪里（§12.2：没接管的会话的空闲提醒发在单聊主界面），为空是不属于某一个会话的（监听提醒、汇总卡片）；`list(null)` 取这些。原先注释和规格说成“单聊主界面里的卡片”，改了。读过 §10.2、§10.5、§12.2、§13.4，和 `createOutputTables` 的列不冲突。
  - 补一个变异：去掉 `ConfigFile.write` 里的 `this.take(text, parsed)`（写回后自己记入、排重载的那一步）：`test/config-update.test.ts` 六个测试里三个失败（自己排的重载、删键后生效、`setup()` 里的写回），杀死，已恢复。

- 2026-12-09 与票 36 接上（提交“feishu-cc: ticket 39 joined to ticket 36: createOutputTables is version 5, after addForgottenReported”；两个提交 cherry-pick 到 feishu-cc-m4-lane2，冲突解在第一个里）：迁移 `createOutputTables` 排在票 36 的 `addForgottenReported`（版本 4）之后，成为版本 5，上面“在本分支上是版本 4”指 cherry-pick 之前；`test/core.test.ts` 断言版本 5 和两票的列，票 36 的“version 4”那条改读 `MIGRATIONS.length`；`core.ts` 两票的 import 和文件头都留；规格 §4.3 票 36、票 39 两段都留，§4.2 的迁移列表那一句、`sessions` 一行和“保留 7 天”里的“最新版本”跟着改。`unmeasured-baseline.json` 的 `nth` 不用改（`npm run check -- measured` 合并后直接通过：票 36 加的 `forget: true,` 原文唯一，新令牌在它之后），`loader.test.ts` 里 `core` 提供的十个服务顺序也没变（票 36 没加令牌）。
- 2026-12-09 主会话定了上面“看到但没定的”那一条（写回改写行内列表）：(a) `ConfigFile.write` 先比较改动前后的值（`doc.toJS()`，`isDeepStrictEqual`），都一样就返回成功、不写文件、不记入、不排重载；(b) 整份写出时用 `doc.toString({ flowCollectionPadding: false })`，行内集合括号内不加空格。理由：便宜，消掉无谓的重写和重载，也不改用户写的样子。做法和测到的写在规格 §16.1“写回”，§4.3“票 39 的实现”的 `config` 一条改成指向那里。
  - 测试（`packages/bridge/test/config.test.ts`）：“a write-back that leaves every value as it was writes nothing and takes nothing in”（文件里放了整份写出时会被改的两样：括号内带空格的 `[ "ou_old" ]`、用空格对齐的行尾注释；设回原值、删一个不在的键之后逐字节不变、inode 不变、没有 `config.written`、`config.loaded` 只有启动一次）；“a write-back of one key leaves an inline list it did not touch as written”（`allowlist: ["ou_old"]`，改 `takeover.default_new`，整份逐字节比较）。
  - 手动变异两处，`nice -n 15`、`--test-concurrency=2` 跑 `test/config.test.ts`：去掉值的比较 → 第一条失败；去掉 `flowCollectionPadding: false` → 第二条失败；都已恢复。
  - 实测这个选项做不到的（yaml 2.9.1 单独试过，没有留断言）：它不是“保留原样”，而是“一律不加空格”。括号内带空格的 `[ "a" ]`、`{ a: 1 }` 写回后成了 `["a"]`、`{a: 1}`；跨行的行内列表并成一行；行尾 `#` 前对齐用的几个空格并成一个（规格 §16.2 默认配置的例子就是这样对齐的，写回后不再对齐；这是票 27 起就有的，不归这条决定）。规格和需求里的例子都写成不加空格的 `["…"]`，所以选了 `false`。要逐个节点保留原文得绕开 `yaml` 的文档接口，没做。
  - 值没变时不写，也就不会把用户刚存、监听还没读到的内容当作读入；那一份由监听照常读到。
- 2026-12-09 与票 37 接上（提交“feishu-cc: ticket 39 joined to ticket 37: the migration's comment gives a card the session it belongs to, and the spec points at ticket 39's section”；本票四个提交 cherry-pick 到含票 37 的 feishu-cc-m4-lane2，冲突解在第一个里，第四个过门槛）：`core.ts`、`contract.ts`、`core-plugin.ts` 两票的 import、成员、令牌、绑定都留，顺序是票 37 的 `spawn` 在前、本票四个在后；`loader.test.ts` 里 `core` 提供的服务按绑定顺序是 `core/transaction`、`sessions`、`bindings`、`takeover`、`inbound`、`delivery`、`spawn`、`sync`、`questions`、`cards`、`config` 十一个。`unmeasured-baseline.json`：票 37 已把 `inbound` 令牌折成多行，本票原来那四条单行 `inbound` 条目不要了；`get: true,` 的本票两条从第 3、4 个变成第 4、5 个，`list: true,` 的从第 2、3 个变成第 3、4 个（票 37 的 `inbound` 各占了前一个），理由不变；合并后 `npm run check -- measured` 直接通过，和本票原来的改动一样是 98 行纯增加。票 37 没加迁移，版本 5 仍是 `createOutputTables`，`core.test.ts` 的版本 5 断言和规格 §4.2 迁移列表的说法不用改。规格 §4.3 两段“票 37 的实现”“票 39 的实现”都留（37 在前）；“M4 要实现的动作”里 `sync`、`questions`、`cards` 和 `config` 两条补了“实现见下面‘票 39 的实现’”，和 `spawn` 一条对齐。顺手改了本票自己报的不一致：`createOutputTables` 注释里 “A card in the main chat has no session” 改成卡片的会话是它属于的那个、不论发在哪里，和 `cards.ts` 一致。改到的行在变异基线里作为条目原文出现的：0 条。
- 2026-12-09，合并于 feishu-cc-m4：本票五个提交 cherry-pick 到含票 40 的主分支（77c3279“feishu-cc: ticket 39: the sync, questions, cards and config services, config.update's own reload measured, and a request nobody answers fails its test file in bounded time”起，到 726913c“feishu-cc: ticket 39 joined to ticket 37: the migration's comment gives a card the session it belongs to, and the spec points at ticket 39's section”），之后票 38 接在它后面，语义接合在提交“feishu-cc: tickets 38, 39 and 40 joined: text commands, the menu and /feishu go through the keyed dispatch, a text command that fails is failed, and the start's replay opens the scopes it needs”。冲突解在第一个提交里：`Bridge.goOn` 的 `new Core(...)` 本票的 `writeConfig` 和票 40 的 `events`、`scopes` 都留；`unmeasured-baseline.json` 本票的 `config` 令牌两条和票 40 的三个钩子都留；第三个提交里规格“桥接程序启动时”取票 40 的说法、“保留 7 天”取本票的。`loader.test.ts` 的服务列表没冲突（票 40 没加令牌）。改到的行在变异基线里作为条目原文出现的：0 条。
