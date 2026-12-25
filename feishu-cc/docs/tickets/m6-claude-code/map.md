# M6 Claude Code 适配与 mod：决策图

## Destination

M6（Claude Code 适配与 mod 这个里程碑）的设计定稿：`docs/spec.md` 相关各节改到可以直接实现、证据标签如实，主要是 §7.2–§7.8（会话端点、谁持有会话、读转录、送达和中断、续接、新开），连带被牵动的 §4.3（`delivery`、`sessions`、`spawn` 和 `agent.adapter` 多出的动作）、§4.4（“排不排队”里事实在 M6 才有的几行、“以后加的行”）、§3.4（读进程启动时刻、`claude.command`）、§5.2“本机接口”（按实例串行的队列）、§6.2（`cancel` 的签名）、§9.7（飞书发的 `/clear`、`/branch` 之后的屏障）、§16.2（`claude` 段）、§20、§21；`packages/mod/src/protocol.ts` 里要跟着改的规则写成实现票；`docs/plan.md` 的 M6 一节按定下来的分界和顺序更新，M4 一节“以后再议”里指向 M6 的几条（`resumeOnce`、`delivery.confirm` 的 30 秒计时、票 54 没测的）各有去处；`docs/tickets/m6-claude-code/brief.md`（交给实现者的任务说明，指向 spec）发布；实现票拆好。

## Notes

- **术语**：一律用 `docs/spec.md` §2 的词；本机接口的词（会话、进程、实例、成员、持有者、使用、命令）以 `packages/mod/src/protocol.ts` 开头的定义为准，代码里的英文名照它写（`docs/agents/domain.md`）。“规则 N”指 `protocol.ts` 开头那十八条的编号。“适配插件”指要新写的 `claude-code` 插件；“参考桥接程序”指 `packages/mod/e2e/bridge.ts`；“契约测试”指 `packages/mod/test/bridge.test.ts` 那组按规则驱动参考桥接程序的测试；“端到端运行”指 `packages/mod/e2e/run.ts`。内核的词（代、片段、作用域、门面、排空等）用 `docs/research/kernel-ub-review.md` §4 的中文名。
- **一轮定完**：本图的决策票在一个会话里由主会话一轮定完，和 M4、M5 一样，不按 wayfinder 技能“每个会话只定一张”的默认做法。
- **决定写到哪里**：按 `docs/agents/issue-tracker.md` 的 “Where a settled thing is written”：产品决定写进 `docs/requirements.md`（带日期和用户原话），设计决定写进 `docs/spec.md` 对应一节并打标签，两边都要守的规则写进 `packages/mod/src/protocol.ts`（本图不改它，写成实现票），调研和实测的事实写进 `docs/research/`，推迟的事写进 `docs/plan.md`。票里只留一行指向去处。
- **票号**：一条序列。决策票从 01 起；之后拆出的实现票接着往下编，不重排。
- **和主会话初稿的出入**（初稿 9 张，这里 12 张）：
  - 初稿第 4 张（中断）拆成两张：实测“飞书点中断之后队头那句会不会照样执行”（02）不依赖任何设计，可以先做，它的结论决定撤回的时机（05）。
  - 初稿第 6 张（“排不排队”的新行）拆成三张：斜杠命令的归类（07）同时管“哪些在飞书拒绝”（规则 9）和“哪些算换会话”，两件事都是适配插件认命令；屏障落定之后话和话题去哪（09）牵涉 §9.7 第 2 步该不该从 M7 挪到 M6，单独问；其余几行（08）是“核心多认一种事实”的同一类问题。
  - 初稿第 3 张（长轮询）的“规则 18 从处理函数挂上时算 5 秒”已由 `docs/spec.md` §3.4、§7.2 定了，只剩“挂上”认哪个信号，并进 04；mod 上报的事件翻成哪个核心动作也放在 04，因为它和长轮询同是端点的处理，只有 `text` 事件归转录那张（10）。
  - 初稿第 8 张里的 `claude plugin validate` 和按 Claude Code 完整声明做类型检查已经做完（端到端运行的 “claude plugin validate passes on the installed copy” 一步；M4 完整检查的记录写明没有跳过任何类型检查工程，`docs/plan.md` M4“完整检查”），不再问。
- **实验**：调研和原型的一次性代码、证据放会话临时目录，不进仓库。碰 Claude Code 的实验只用一次性会话：在会话临时目录里用 `--plugin-dir` 加载 mod；要后台会话（续接必须不带参数，`docs/spec.md` §7.7）的，照 `docs/plan.md` M6 第 6 条，把 mod 放进一个已信任、但不在会话临时目录里的测试目录（先例是已信任的 `simples` 目录下的子目录，信任随父目录继承，`docs/research/local-experiments.md` §9.2 第 12 条）的项目级 `.claude/skills/`，测完删掉。绝不装进用户的 `~/.claude`、不改用户的设置文件、不新信任目录；测完 `claude stop`、`claude rm` 掉开出来的后台会话。跑模型用 haiku。
- **跑测试**：一律 `nice -n 15` 并加 `--test-concurrency=2`，机器正被用户使用；门槛自己会降优先级。
- **本图只产出 `docs/` 下的改动**：改 `packages/` 下任何文件（包括 `packages/mod/src/protocol.ts`、`packages/mod/test/`、`packages/mod/e2e/`）都属于实现，写成实现票，不在决策时改。
- **该找用户的**：票里标“需要用户定：是”的才找用户，限于要用户动手或看一眼的事（扫码、在本机点允许、看手机），或重开用户已做的决定；其余由主会话按文档、代码和实测定，并写明理由（项目 `CLAUDE.md` 的 “What goes to the user”）。本图的票都是“否”；某个实验真要新信任一个目录、重新登录 Claude Code 或改用户的配置目录时，停在那一步，留给用户。
- **内核的来源是用户的私有仓库**：内核代码和文档不发给任何外部服务，不拿去做网页搜索。查 Claude Code 的公开文档可以，不带本项目的代码和路径。
- **门槛**：M6 第 0 条（只对改过的文件跑变异测试）不在本图，2026-12-18 已做（b629e92 起，`CONTRIBUTING.md`“Only what changed”）。M6 收尾跑 `npm run check:changed`，再用 `npm run check:recorded -- --changed` 核对（项目 `CLAUDE.md` 的工作规矩）。

## Decisions so far

<!-- 每定一张票加一行：票的标题（链接）和一句话要点 -->

- [适配插件分几层、端口、处理函数挂在哪、`members.ts` 和契约测试](issues/01-adapter-layering-and-test-seam.md)：构造函数收五个端口，薄壳在门槛里对真东西测、不加豁免；端点和定时器全在 `root` / 插件对象上；`members.ts` 搬进适配插件、参考桥接程序反过来导入；契约测试一组用例对参考的和真的各跑一遍，放 `packages/bridge/test/`；验收扩 M5 的运行器
- [实测：飞书中断之后扣着的那句会不会抢在撤回之前问 `start`](issues/02-measure-abort-and-queue-head.md)：会，只靠 `turn.complete` 撤回 103 轮里 35 轮挡不住，1 轮连 `done` 都赶不上；`reason` 只有 `aborted` 算中断；Esc 一路靠 Claude Code 拒收兜住；中断落在 Bash 里会留下一个自动回合（`docs/research/m6-abort-and-queue-head.md`）
- [成员存储、事务、读进程、按实例串行的队列、装过 mod 的配置目录](issues/03-members-store-process-reads-serial-queue.md)：`sysctl` 经 `node:ffi` 同步读进程（0.013 毫秒），成员整份存一个键、整个跑在事务里，不要队列；`install.json` 的 `configDirs` 经工厂的 `installed()` 给；`root` 上一个 2 秒定时器查全部
- [长轮询、放手、5 秒从哪算、`setup()` 里报什么、问错了人的 30 秒、事件翻成核心动作](issues/04-poll-release-liveness-and-events.md)：放手时照 `pollAnswer` 答、不答空的；从 `current` 兑现算 6 秒；`setup()` 里只报 `attached`，6 秒后报其余；问错了人照旧从头算；事件逐种的表；票 54 没测的照旧用夹具补
- [中断：入口、`abort` 怎么列和存、撤回的时机](issues/05-abort-path-storage-and-withdrawal.md)：核心加 `delivery.cancel`，事务里判过就撤回排着的话、再经 `agent.adapter` 发 `cancel`；`abort` 只在适配插件内存里、不重排、30 秒不再列；回合以中断结束只撤回不是核心中断的（Esc）；规则 8 改写（2026-12-18 设计评审更正：交接中、终端没有响应、适配插件没报上时事务里就回 `unreachable`、不撤回，只剩提交之后适配插件恰好换代这一种撤回了却没中断；同日复看再改：提交之后的空隙写成一类，回合恰好结束回 `ended`，连不上的撤回了、回 `unreachable`）
- [新开和续接](issues/06-spawn-and-resume.md)：`claude.command` 是 argv、默认按账户的登录 shell 拼；只读标准输出；失败原因由适配插件写中文；注册时按 `state.json` 的会话名认出新开的会话，删 `Parts.tickets`、实例不记；续接盯 `state.json` 20 秒，失败就 `claude rm`；`resumeOnce` 不改
- [斜杠命令归类](issues/07-slash-command-classes.md)：路由时经新 `op` `classify` 问适配插件，拒绝的转 `rejected`（`agent-refused`），换会话的记成屏障；M6 做、`takeover` 不认命令名；三份名单都在 `protocol.ts`，加 `SESSION_MOVING`（2026-12-18 设计评审更正：还在等 `classify` 的斜杠命令后面的话也等它归类完）
- [“排不排队”里 M6 加的四行](issues/08-queueing-rows-from-the-adapter.md)：`sessions.setHolding`（`answering`、`handover`、`silent`），没有响应的门限 10 秒（验收时量了再调）；还没执行完不加行、只加 `delivery.stuck` 广播（1 分钟、5 分钟）；屏障的 `inbound.move`、`behindMove`、`sessions.moved`；行序（2026-12-18 设计评审更正：判定没有响应之后 30 秒内到来的也等、和之前交出的同一时刻到点，回到用户 2026-12-06 的决定；屏障转 `unknown` 当落定中，`sessions.moved` 按进程对；撤回屏障时不先重判这批要撤的；同日复看再改：变回 `answering` 时等 `handover`、`silent` 的一起重判，进入交接一律从此刻算；还没归类完的斜杠命令后面最多等 30 秒；转 `unknown` 的不认落定、等 30 秒后不执行；归类时适配插件不在用 `agent-absent`、附“重新发送”）
- [屏障落定之后话和话题去哪](issues/09-barrier-landing-follow.md)：§9.7 第 2 步从 M7 挪进 M6，核心在 `sessions.moved` 的事务里改绑、带过接管、挪话；新会话已有话题时后面的话 `failed`（`moved-to-bound`）；不给插件单独的“挪话”动作（2026-12-18 设计评审更正：先挪话、再改绑、再带过接管，免得关掉旧会话的接管先撤掉它们；还在路由的话写结果前按话题重算会话；同日复看再改：重算用 `sessionOf`，选会话、开会话表单来的不随话题走）
- [转录：跟哪些、怎么读、从哪接着读、交出哪一层、`text` 事件、夹具、按转录对账](issues/10-transcript-follow-parse-updates.md)：只跟接管中的；监听加 2 秒兜底；以同步进度为唯一起点；M6 只到按条目翻成中性更新，分支判断等交给 M7；`text` 翻成 `committed: false`；夹具现造、白名单脱敏；对账经 `report(accepted)`；按 2.1.353 实测改正 §7.4 三处（`docs/research/m6-transcript.md`）
- [mod 一侧剩下的：`/feishu` 回哪一行、“mod 合并后再议”的几条、协议版本](issues/11-mod-leftovers-and-terminal-command.md)：没有处理时现取可用的子命令列出，8 秒先回“还在处理”；51 秒、时钟、`Uses.used` 不做，参考桥接程序不加 30 秒和撤回；M6 不改消息、版本仍是 3；别名改经 Claude Code 自己的解析核对；大小写不对的命令名一律拒绝
- [M6 怎么验收](issues/12-m6-acceptance.md)：不用飞书测试应用，扩 M5 的验收运行器连本机假飞书服务和真 Claude Code；两个测试目录建在已信任的 `simples` 下；本机 socket 中间人扣 `done`、量轮询间隔；证据写进 `docs/research/m6-acceptance.md`；不需要用户动手

## 实现票

按 `docs/plan.md` M6 第 1–7 条和 `brief.md` 拆成的实现票，接着决策票编号，一张票一个全新会话领走、各在自己的 git 工作树里做、做完合进集成分支（2026-12-18 拆）。每行：编号、标题、挡它的票。按依赖排；后来拆出的票照 Notes 的“票号”接着往下编（从 39 起）、不重排，插在它依赖的位置。每张票的“碰同一批文件”写着它和哪些票改同一批文件，合并时留意。

一开始就能并行领的：13、14、16、17、18、22、23、24。其中 17、18 都加迁移（`MIGRATIONS` 现有五项，17 是版本 6、18 是版本 7，合并时照这个顺序排），都改 `src/core/model.ts`；核心的票（17–23、39）大多改 `model.ts`、往 `test/core-world.ts` 里加东西，屏障一串（17、18 → 20 → 39 → 21）改 `decide.ts`、`changes.ts`、`waits.ts`、`routing.ts`、`inbound-rows.ts`，排成链。适配插件的票（25–33、40）共用票 25 建的 `plugin.ts`、`index.ts`、注册处理函数、`agent.adapter` 的分派处和测试世界；票 25 之后 40、29、31 可以并行，26、30 还要等 40（`silent` 和续接前查进程都用它的检查），各加自己的文件。契约测试：34（共用用例的真的一边）→ 41（只对真的跑的）。验收：36（中间人、夹具）→ 42（运行器的步骤和自测）→ 37（真跑）。

2026-12-18 覆盖检查之后，主会话把 20、25、34、36 各拆成两张（新号 39–42），并补了各票漏掉的几项（`inbound.requeued` 归 17、续接前查到进程时怎么答归 30、`moved` 先于 `lost` 归 33 等，写在各票和规格里）。

- 13 [协议：mod 的退避上限、`SESSION_MOVING`，规则 4、8、9、17、18 的写法](issues/13-protocol-constants-and-rule-wording.md)：挡它的 无
- 14 [读进程（`sysctl` 经 `node:ffi`）、读记录两个薄壳搬进适配插件目录，参考桥接程序改用它们](issues/14-process-and-record-readers.md)：挡它的 无
- 15 [`members.ts` 搬进适配插件目录；契约测试搬到桥接程序、改写到 `Side` 上（先只有参考桥接程序一边）](issues/15-members-move-and-contract-side.md)：挡它的 14
- 16 [宿主：工厂的 `installed()`、配置 `claude.command`；票 54 没测的几种补测](issues/16-host-installed-and-claude-command.md)：挡它的 无
- 17 [核心：持有者答不答（`sessions.setHolding`），“交接中”“终端没有响应”两行，重新排队的 `inbound.requeued`](issues/17-core-holding-handover-silent.md)：挡它的 无
- 18 [核心：路由时经 `classify` 归类斜杠命令，`inbound.move` 列](issues/18-core-classify-slash-commands.md)：挡它的 无
- 19 [核心：中断 `delivery.cancel`，回合以中断结束时只撤回不是核心中断的](issues/19-core-delivery-cancel.md)：挡它的 17
- 20 [核心：排在换会话后面的屏障（`behindMove` 的三种屏障取值，确定没执行时在 `moveTo` 一处收口）](issues/20-core-barrier-behind-move.md)：挡它的 17、18
- 39 [核心：排在还没归类完的斜杠命令后面（`classifying`、等 `classify` 和它的 30 秒）](issues/39-core-behind-classifying-slash.md)：挡它的 18、20
- 21 [核心：落定 `sessions.moved`（§9.7 第 2、3 步），写路由结果前按话题重算会话](issues/21-core-sessions-moved-landing.md)：挡它的 20、39
- 22 [核心：开会话路径按凭据或会话名认（`Registration.name`），删 `Parts.tickets`](issues/22-core-spawn-registration-name.md)：挡它的 无
- 23 [核心：`delivery.stuck` 和事件 `inbound.stuck`，读还没回报的 `unknown` 行](issues/23-core-stuck-and-unreported-unknown.md)：挡它的 无
- 24 [转录：现造夹具、脱敏，解析和翻译成中性更新（纯函数）](issues/24-transcript-fixtures-parse-translate.md)：挡它的 无
- 25 [适配插件：骨架和端口、成员存储、注册和离开、`agent.adapter` 的分派](issues/25-adapter-skeleton-members-registration.md)：挡它的 13、15、16
- 40 [适配插件：每 2 秒的检查、三种 `liveness`、`setup()` 里报什么](issues/40-adapter-liveness-check-and-setup.md)：挡它的 25
- 26 [适配插件：长轮询和放手、先确认后执行、对账、持有者答不答](issues/26-adapter-poll-confirm-reconcile-holding.md)：挡它的 17、25、40
- 27 [适配插件：事件翻成核心动作、`used`、卡住的命令、`/terminal-command`](issues/27-adapter-events-stuck-terminal-command.md)：挡它的 23、26
- 28 [适配插件：中断（`op: 'cancel'` 和 mod 的 `abort`）](issues/28-adapter-abort.md)：挡它的 19、27
- 29 [适配插件：斜杠命令的归类（`op: 'classify'`）](issues/29-adapter-classify.md)：挡它的 13、18、25
- 30 [适配插件：调 `claude`、新开（`spawn`）和续接（`resume`）](issues/30-adapter-spawn-and-resume.md)：挡它的 16、22、25、40
- 43 [核心：续接的调用被内核中止（`ABORTED`）当作已发起](issues/43-core-resume-aborted-counts-as-started.md)：挡它的 30
- 31 [适配插件：跟随转录、从同步进度接着读、交出中性更新](issues/31-adapter-transcript-follow.md)：挡它的 24、25
- 32 [适配插件：按转录把 `unknown` 改成 `delivered`](issues/32-adapter-unknown-by-transcript.md)：挡它的 23、26、31
- 33 [适配插件：进程换会话时调 `sessions.moved`（成员留实例标识串）](issues/33-adapter-sessions-moved.md)：挡它的 21、26、29
- 34 [契约测试的真的一边：`claude-code` 夹具插件，共用用例对两边都过](issues/34-contract-tests-real-side.md)：挡它的 15、26、27、28、29、33、40
- 41 [契约测试只对真的跑的用例：只在桥接程序一侧的十条、参考桥接程序没做的三件事](issues/41-contract-tests-real-only-cases.md)：挡它的 30、32、34
- 35 [mod 的端到端：`catcher/` 经 Claude Code 自己的解析核对名单，`run.ts` 导出共用的函数](issues/35-mod-e2e-alias-check-and-shared-launch.md)：挡它的 13、15
- 36 [验收用的本机 socket 中间人、M6 夹具插件和共享模块](issues/36-acceptance-mitm-and-fixtures.md)：挡它的 19、25
- 42 [验收运行器的 `claude` 跑法：步骤、断言、收尾，对假的自测](issues/42-acceptance-runner-claude-steps.md)：挡它的 30、32、34、35、36
- 37 [M6 验收：连真 Claude Code 跑一遍，记证据，照实测改规格](issues/37-m6-acceptance-run.md)：挡它的 41、42
- 38 [M6 收尾](issues/38-m6-exit.md)：挡它的 37

## Not yet specified

- **中性更新给 M7 的 `render` 交到多细**：§6.1 只列了更新的种类，`SessionUpdate.content` 的形状“由用到的里程碑定”（`packages/bridge/src/core/model.ts` 的 `SessionUpdate`）。M6 的退出标准只要“转录产生中性更新”；工具摘要、折叠、计划列表要什么字段，要等 M7 把回合卡片（§10.2、§10.3）画清楚才问得准。票 10 只定 M6 交出的那一层和重启后从哪里接着读。
- **`details`（M7）、`answer`（M8）的签名**：§6.2 写明“这次不定签名”。
- **“不带参数会弹框”的命令名单**：规则 9 现在只有 `model`（`packages/mod/src/protocol.ts` 的 `DIALOG_WITHOUT_ARGUMENTS`），§7.5 写明名单在 M7 逐个实测后填。票 07 只定名单放在哪、由谁读。

## Out of scope

<!-- 已有的票被判定超出本图终点时，关掉它并在这里留一行原因 -->

- M6 第 0 条，门槛只对改过的文件跑变异测试：是门槛自己的改动，另起一件事做，工作区里已经在做（`scripts/src/scope.ts` 等未提交的改动），不是 Claude Code 适配的设计。
- mod 一侧已完成的（`docs/plan.md` M6 状态，2026-12-08）：注册、长轮询循环、先确认后执行、换会话、`/feishu` 命令、状态栏、版本握手、`claude plugin validate`、按 Claude Code 完整声明的类型检查。
- `takeover` 插件（`/feishu` 各子命令的处理函数、手打换会话后的“跟不跟”卡片、接管状态变了改话题头卡片）、`render` 插件（回合卡片、“中断”按钮的样子）、`inbound`、`main-chat` 插件发的提示和小卡片、“撤回即取消”：M7（`docs/plan.md` M7 第 0–4 条）。M6 只做核心认得的事实和适配插件一侧。
- 选择题、授权和计划审批（`answer` 命令、审批钩子）：M8。
- 正式安装时重写 mod 文件会不会让正在运行的会话重载 mod：要动用户的配置目录，需用户同意，随 M7 的 `feishu-cc install`（第 5、8 条）做。
- Linux：没有 Linux 机器可测，`docs/plan.md` M4“没测的”同列；读进程启动时刻在 Linux 上的那一支（`/proc/<pid>/stat` 第 22 项）照规则 17 写、标 [设计]。
