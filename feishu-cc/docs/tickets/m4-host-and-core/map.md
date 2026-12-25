# M4 宿主层与核心：决策图

## Destination

M4（宿主层与核心这个里程碑）的设计定稿：`docs/spec.md` 相关各节改到可以直接实现、证据标签如实；`docs/plan.md` 的 M4 一节按定下来的分界和顺序更新；`docs/tickets/m4-host-and-core/brief.md`（交给实现者的任务说明）发布；实现票拆好。

## Notes

- **术语**：一律用 `docs/spec.md` §2 的词；内核的词（代、片段、作用域、门面、收养、排空等）用 `docs/research/kernel-ub-review.md` §4 的中文名。代码里的英文名以 `packages/mod/src/protocol.ts` 和 `packages/kernel/docs/kernel-spec.md` 为准（`docs/agents/domain.md`）。
- **一轮定完**：本图的决策票在一个会话里一轮定完，不按 wayfinder 技能“每个会话只定一张”的默认做法。用户已知情。
- **决定写到哪里**：按 `docs/agents/issue-tracker.md` 的 “Where a settled thing is written”：产品决定写进 `docs/requirements.md`（带日期和用户原话），设计决定写进 `docs/spec.md` 对应一节并打标签，两边都要守的规则写进 `packages/mod/src/protocol.ts`，调研和实测的事实写进 `docs/research/`，推迟的事写进 `docs/plan.md`。票里只留一行指向去处。
- **票号**：一条序列。决策票从 01 起；之后拆出的实现票接着往下编，不重排。
- **实验**：调研或原型的一次性代码放会话临时目录，不进仓库；跑测试一律 `nice -n 15` 并加 `--test-concurrency=2`。
- **本图只产出 `docs/` 下的改动**：改 `packages/` 下任何文件（包括 `packages/kernel/docs/kernel-spec.md` 和 `packages/mod/src/protocol.ts`）都属于实现，写成实现票，不在决策时改。
- **该找用户的**：票里标“需要用户定：是”的，是用户在产品里看得到差别、又没有已记录的决定管着的；其余由主会话按文档、代码和实测定，并写明理由（`CLAUDE.md` 的 “What goes to the user”）。
- **内核的来源是用户的私有仓库**：内核代码和文档不发给任何外部服务；移植 `fault.ts` 时只读上游。

## Decisions so far

<!-- 每定一张票加一行：票的标题（链接）和一句话要点 -->

- [内核还没做完的几项，哪些必须排在 M4 的哪一部分之前](issues/01-kernel-remainders-before-m4.md)：tsconfig 那一半最先做，U9 余项紧随其后；CRAP 和超时变异并行；拆文件和统一格式排最后
- [配置加载、状态库、核心服务是插件还是宿主的一部分，桥接程序按什么顺序启动](issues/02-core-config-store-plugin-or-host.md)：都是宿主代码，由宿主装的能力插件 `core` 绑成内核服务；socket 最后开
- [§5.4 的扩展点由谁调用、在哪个作用域上调用，观察钩子的超时和保序怎么定](issues/03-who-calls-extension-points.md)：出自核心的是宿主钩子、由核心调；插件自己的产出由它发布；观察事件按会话串行、在独立的异步上下文里发
- [插件工厂长什么样：配置段、插件存储、时钟、日志怎么交给插件](issues/04-plugin-factory-shape.md)：工厂收 `config`、`store`、`log`、`clock`；核心走内核服务；“谁写”是约定
- [故障边界：什么算一次出错、认不出是谁怎么办、激活失败重不重试、一直停用的插件怎么恢复](issues/05-fault-boundary-rules.md)：只数未捕获异常，按栈顶的插件目录认人，认不出就退出；启动时和运行中新开的插件激活失败都进 60 秒重试，配置照常生效（2026-12-09 复看后改）；每次停用都发宿主提示；一直停用后靠重启或改它的配置恢复，不加命令（用户 2026-12-09 定）
- [M4 退出标准里的“示例插件”是什么，“能装、能热重载”各指什么](issues/06-example-plugin-and-hot-reload.md)：示例插件是测试夹具；“热重载”只指改配置
- [M4 和 M6 的分界：成员表、持有者、实例更替的转换落在哪边，参考桥接程序搬进来、共用还是只当参照，§4.2、§4.4 和协议对不上的几处怎么改](issues/07-m4-m6-boundary-members-and-reference-bridge.md)：成员和持有者归适配插件、在 M6；核心提供事务；按协议列出全部未确认的命令；飞书发的斜杠命令打开选择框后，排在后面、已列出的话不撤回，关掉后照常执行（用户 2026-12-09 定）
- [§4.4 在 M4 和 M7 之间怎么分：入口、路由表、“排不排队”、开会话路径，核心和 `inbound` 插件各做哪些](issues/08-m4-m7-split-of-inbound-section.md)：入口、路由骨架、“排不排队”的判断都在核心；M4 做机制和事实已在手的行
- [agent 适配接口（§6.2）改成什么样，才和协议的先确认后执行、新开会话的对号流程一致](issues/09-adapter-interface-vs-protocol.md)：核心下发、适配插件回写；`spawn` 返回启动凭据；中断收 `promptId`
- [`feishu`、`spawn`、`bindings.ensure` 在 M4 没有真实现：M4 的替身和接口定到什么程度，核心自己发提示还是只广播状态](issues/10-feishu-spawn-bindings-in-m4.md)：核心不发飞书，只广播；建话题经端口，M5 接真的；宿主提示走 `host.notice`
- [会话端点怎么挂到宿主的 socket 服务器上：路由注册的形式、规则 14 的处理顺序、挂着的长轮询遇到插件重载](issues/11-session-endpoints-on-host-socket.md)：端点是按键的宿主钩子，长轮询靠宿主的放手信号结束；按实例串行归适配插件
- [两种令牌和“安装配置”在桥接程序一侧放在哪里、谁生成，管理端点有哪些](issues/12-tokens-install-config-admin-endpoints.md)：`install.json` 记令牌和装过的目录；管理令牌每次启动生成；按路径前缀分开校验
- [桥接程序本身怎么运行：用哪个入口启动、怎么保证只有一个、残留的 socket 怎么处理、运行时怎么找到内核源码](issues/13-running-the-bridge.md)：`feishu-cc run`，`run/lock.db` 上一直持有的独占事务保单实例（2026-12-09 评审后改），收尾 10 秒上限，启动器带导入条件
- [配置各段的类型由谁定义和校验，未知键、还没实现的段、重载失败怎么处理](issues/14-config-schema-and-validation.md)：宿主集中定义并校验；重载先升级在跑的、再启动不在跑的、最后停用，整体成败只指在跑的插件（2026-12-09 复看后改）；监听目录加 200 毫秒防抖；未知键一律忽略并发宿主提示（2026-12-09 评审后改，同日复看后再改，用户同日定）
- [实测 macOS 上监听 `config.yaml`：编辑器的改名写入、读到半截的文件、自己写回的回声](issues/15-measure-config-file-watching.md)：监听目录不监听文件；200 毫秒防抖；回声靠内容哈希
- [状态库的结构版本怎么记、怎么迁移，库比代码新、损坏或丢失时桥接程序怎么办](issues/16-state-store-versioning-and-loss.md)：`user_version` 加顺序迁移；库比代码新则停工；库损坏时改名留下、新建空库照常启动并提示（用户 2026-12-09 定）
- [会话作用域什么时候开、什么时候关，作用域里的处理函数能不能发起生命周期操作](issues/17-session-scope-lifetime.md)：按需开，没有进程开着且无事时关；插件状态必须能重建
- [按会话作用域的实际节奏，内核 G10 的边界和 G7 剩下的有界等待要不要改](issues/18-kernel-g10-g7-under-host-rhythm.md)：两处都保持，内核不改

## 实现票

按 `docs/plan.md` M4 拆成的实现票，接着决策票编号，一张票一个全新会话领走（2026-12-09 拆，同日重排）。每行：编号、标题、挡它的票。

- 19 [内核源码通过仓库的 tsconfig.base.json](issues/19-kernel-source-under-base-tsconfig.md)：挡它的 无
- 20 [内核 ctx 分成两种类型，删激活时的“提供方缺方法”检查，带键钩子的参数转不成字符串时按内核错误拒绝](issues/20-kernel-ctx-types-and-keyed-call.md)（2026-12-09 主会话更正：删的是调用时的“缺方法”检查，激活时的保留，见票 20）：挡它的 19
- 21 [内核剩下的函数离开 CRAP 基线](issues/21-kernel-crap-below-ten.md)：挡它的 20
- 22 [只靠超时判死的 5 条目录变异改成断言失败，目录变异的时限按未变异运行时长的倍数算](issues/22-catalog-timeout-mutants-and-limit.md)：挡它的 19
- 23 [`check:recorded` 的记录写下被跳过的类型检查工程](issues/23-recorded-check-names-skipped-typecheck.md)：挡它的 无
- 24 [在本机真跑一次 `npm run types`](issues/24-run-npm-types-on-this-machine.md)：挡它的 无（已做，2026-12-09）
- 25 [起得来的桥接程序：单实例锁、socket、管理端点、`status`、收尾](issues/25-bridge-starts-and-stops.md)：挡它的 20
- 26 [状态库：开库、迁移、持久性设置；库比代码新或打不开进停工状态；库损坏改名重建](issues/26-state-store-open-migrate-stall.md)：挡它的 25
- 27 [配置：读成带类型的配置、校验、监听、写回](issues/27-config-load-validate-watch-write.md)：挡它的 25
- 28 [能力插件 `core` 和加载器：启动时装上 `core`，加载并激活插件根目录下的插件](issues/28-core-plugin-and-loader.md)：挡它的 26, 27
- 29 [配置驱动：运行中改配置，插件被装上、按段换代、停用；整体成败；加载后自查](issues/29-config-driven-reload.md)：挡它的 28
- 30 [分发队列和会话作用域的机制](issues/30-dispatch-queue-and-session-scope-mechanism.md)：挡它的 29
- 31 [故障边界：出错的插件被停用、60 秒后重试、一小时内再犯一直停用，认不出是谁就退出](issues/31-fault-boundary.md)：挡它的 29, 30
- 32 [本机接口的会话端点一侧：`local.endpoint`、mod 令牌、404 和 500、放手信号、请求顺序](issues/32-local-endpoint-hook.md)：挡它的 29
- 33 [一句话走完全程：登记、交给持有者、确认开始、回报结果，崩溃在任意两步之间都至多执行一次](issues/33-one-message-end-to-end.md)：挡它的 28
- 34 [入站状态表的其余各格：实例没了、重新注册对账、重问 `start`、回报的各种结果，以及“重新发送”“不发了”](issues/34-inbound-state-table-instance-cells.md)：挡它的 33
- 35 [“排不排队”的判断和等待上限，桥接程序重启后接着计时、重新路由](issues/35-queue-decision-and-wait-limits.md)：挡它的 34
- 36 [事实变化时的处置：撤回、转回排队并续接、遗忘；适配插件不在或还没报上会话时的 30 秒](issues/36-fact-changes-withdraw-and-requeue.md)：挡它的 35
- 37 [开会话路径：新开会话、凭启动凭据认出它、两步建话题，2 分钟上限和重启后恢复](issues/37-spawn-path.md)：挡它的 35
- 38 [提示和按钮：`setNotice` 与重播，按钮先校验状态，单聊主界面的话和文字命令，菜单和终端里的 `/feishu`](issues/38-notices-and-buttons.md)：挡它的 34, 35
- 39 [其余核心服务：`sync`、`questions`、`cards`、`config`](issues/39-sync-questions-cards-config-services.md)：挡它的 27, 29, 33
- 40 [核心接上扩展点：事件出口接到分发队列，拦截和分派，会话作用域的开关时机，插件状态告诉核心](issues/40-core-wired-to-extension-points.md)：挡它的 30, 33, 36, 37
- 41 [可观测性：完整的状态汇总，日志按天轮转，`feishu-cc logs`](issues/41-status-summary-and-logs.md)：挡它的 31, 32, 40
- 42 [拆 `runtime.ts`、`explain.ts`，内核纳入统一格式](issues/42-kernel-split-files-and-format.md)：挡它的 20, 21, 22
- 43 [M4 退出：逐条走退出标准，证据标签改成实情，完整检查通过并留下记录](issues/43-m4-exit.md)：挡它的 19, 20, 21, 22, 23, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56
- 44 [内核测试也通过仓库的 tsconfig.base.json，门槛的工作区副本带上它](issues/44-kernel-tests-under-base-tsconfig.md)：挡它的 42（2026-12-09 实现时加，见票 44 的 Comments）
- 45 [目录变异 `LC-failed-retried` 改成以有界场景的断言失败被杀](issues/45-lc-failed-retried-bounded.md)：挡它的 22, 21（2026-12-09 实现时加，见票 45 的 Comments）
- 46 [负载下配置文件的改动照样被看到，挡完整检查的 cli 测试不再误报](issues/46-config-watch-under-load.md)：挡它的 41（2026-12-10 票 43 探测时加，见票 46 的 Comments）
- 47 [查清桥接程序 mutator 约 11 小时花在哪里，不降标准地缩短它](issues/47-bridge-mutator-time.md)：挡它的 46（2026-12-10 票 43 探测时加，见票 47 的 Comments）
- 48 [门槛的变异运行经得住偶发失败：失败的测试有名字，未变异的一遍可重试，`new` 名下的杀死也复查](issues/48-mutator-run-robust.md)：挡它的 47（2026-12-10 票 43 长跑停下后加，见票 48 的 Comments）
- 49 [桥接程序那 12 个没归类的幸存者：能杀的写测试杀掉，杀不了的写进迁移](issues/49-bridge-twelve-survivors.md)：挡它的 47（2026-12-10 票 43 长跑停下后加，见票 49 的 Comments）
- 50 [桥接程序的测试不再等真实的目录监听事件](issues/50-tests-off-the-watch.md)：挡它的 46（2026-12-11 票 43 完整检查停下后加，见票 50 的 Comments）
- 51 [scripts 的完整 mutator 不再留下进程组](issues/51-scripts-mutator-stray-group.md)：挡它的 48（2026-12-11 票 43 长跑报出，见票 51 的 Comments）
- 52 [停机不等排空，用不受负载影响的办法证明](issues/52-stopping-without-the-clock.md)：挡它的 50（2026-12-11 票 50 的负载复现报出，见票 52 的 Comments）
- 53 [启动时同一条消息不会被路由两次](issues/53-route-once-at-start.md)：挡它的 41（2026-12-12 M4 评审报出，见票 53）
- 54 [适配插件在 setup() 里的会话报到不会被抹掉](issues/54-setup-reports-kept.md)：挡它的 53（2026-12-12 M4 评审报出，见票 54）
- 55 [评审指出的测试和标签缺口：作废句柄、监听防抖、重试计时、配置标签、停机释放](issues/55-review-test-and-tag-gaps.md)：挡它的 52（2026-12-12 M4 评审的发现 3、4、5、6、9 报出，见票 55）
- 56 [内核换了方法检查后的错误归属写清楚；日志只给本人读写；两处过时的说法](issues/56-kernel-blame-log-modes-stale-notes.md)：挡它的 20, 41（2026-12-12 M4 评审的发现 7 和小毛病里 `LogSink` 一条报出，见票 56）

## Not yet specified

（原来的四项已定，分别写进 `docs/spec.md` §18、§4.3、§4.2 和 `docs/plan.md` M7 第 5 条。）

## Out of scope

<!-- 已有的票被判定超出本图终点时，关掉它并在这里留一行原因 -->

- `packages/mod/e2e/members.ts` 搬不搬进适配插件、契约测试怎么改成驱动真的桥接程序：是 M6 的设计，见 [M4 和 M6 的分界](issues/07-m4-m6-boundary-members-and-reference-bridge.md) 和 `docs/plan.md` M6 第 1 条。
