# 01: `claude-code` 适配插件分几层、构造函数收哪些端口；会话端点的处理函数挂在哪；`members.ts` 和参考桥接程序怎么处置；契约测试怎么改成驱动真的桥接程序

Type: grilling
Status: resolved
Blocked by: None

## Question

1. **端口**：适配插件碰外界的有这几样：读进程启动时刻（规则 17）、读 Claude Code 自己的记录 `<配置目录>/sessions/<进程号>.json`（规则 1）、跟随转录文件（§7.4）、执行 `claude`（新开、续接、`claude agents --json`，§7.7、§7.8）、读后台任务的 `<配置目录>/jobs/<短 ID>/state.json`（§7.7）、时钟。各包成什么接口；薄壳以外的逻辑（成员、持有者、命令、事件、对账）都能不碰真进程、真文件测到。照 M5 票 04 的做法（模块导出收端口的构造函数，`index.ts` 的工厂用真端口调它，测试用假端口调、经夹具装上），还是别的。
2. **薄壳怎么过门槛**：真端口（跑 `ps`、执行 `claude`、读真文件）在门槛里怎么调到、它们的变异体靠什么杀；哪些只能靠门槛外的端到端运行，要不要在 `quality/coverage-baseline.json` 里带理由豁免。
3. **处理函数挂在哪**：规则 1–18 的端点（`/hello`、`/sessions`、`/sessions/{id}/poll`、`…/start`、`…/done`、`…/events`、`…/leave`、`/terminal-command`）都在 `root` 上按路径模板挂 `local.endpoint`，还是有的放进会话作用域；跟随转录、每 2 秒查进程的定时器放在 `root` 还是会话作用域里的片段。
4. **`members.ts` 搬不搬**：`packages/mod/e2e/members.ts` 的 `Members` 是协议规则 1、2、10、11、16、17 的一份写好、测过的实现。(a) 搬进适配插件，参考桥接程序改为从桥接程序导入它；(b) 适配插件从 `@feishu-cc/mod` 导入它（`packages/mod/package.json` 的 `exports` 要多一项）；(c) 适配插件另写一份，参考桥接程序保留自己的。
5. **契约测试怎么驱动真的桥接程序**：`packages/mod/test/bridge.test.ts` 约 56 个测试，每个点名一条规则，经 `ReferenceBridge` 的测试接口（排一句话、设接管、注入 `startOf` 和 `recordedOn`、`faults`、`violations`）驱动。真的桥接程序要从飞书一侧排话（假的 `feishu` 服务、`inbound.claim`）、经核心设接管。是抽一层“被测的桥接程序”接口、两边各实现一次，还是把测试改写到 `packages/bridge/test/` 下只测真的；参考桥接程序之后还留不留（mod 的单元测试和端到端运行在用它）；`violations`（判 mod 发了不该发的）归谁。
6. **端到端运行**：`packages/mod/e2e/run.ts` 连的是参考桥接程序。退出标准要的“测试会话注册 → 送进一句话 → 转录产生中性更新 → 中断有效”是另写一个连真桥接程序的运行，还是让 `run.ts` 能换桥接程序。

需要用户定：否。全是分层和测试的技术选择（项目 `CLAUDE.md` 的 “What goes to the user”）。

## 为什么还没定

- `docs/plan.md` M6 第 1 条“从 M4 接过来、在这里定的”：`members.ts` 搬不搬进适配插件、契约测试怎么改成驱动真的桥接程序，“这两件在这里设计”；`docs/spec.md` §7.2“参考桥接程序”同。M4 票 07 第 3 点只留了两条约束：成员逻辑跑在核心的事务里、读进程不阻塞请求。
- `packages/mod/e2e/members.ts` 的 `MembersPorts`：`now()`、`startOf(pid)`、`sessionOf(configDir, pid)` 都是同步的；参考桥接程序的 `processStart`（`packages/mod/e2e/bridge.ts`）用 `spawnSync` 跑 `ps`，会阻塞。规则 17 要“a real bridge reads them without blocking its requests”。原样搬过去，同步的端口就得读缓存（票 03）。
- `packages/mod/test/bridge.test.ts` 开头：“what a real bridge is checked against”；它从 `../e2e/bridge.ts` 导入 `ReferenceBridge`、`processStart`、`recordedOn` 等，测试里直接调参考桥接程序的方法。
- `docs/spec.md` §19“分层”的“本机接口”：“用一个假 mod 客户端做契约测试，覆盖实例更替、`start` 回应丢失、重复命令、断线重连、桥接程序重启”。现有的契约测试正是从 mod 一侧经协议发请求，被测的是参考桥接程序。
- `packages/mod/package.json` 的 `exports` 只有 `./protocol`、`./install`；`packages/bridge/package.json` 不依赖 `@feishu-cc/mod`，桥接程序经 npm 工作区的链接导入它（`CONTRIBUTING.md` 的 “Importing another workspace”）。mod 本身只能导入自己文件夹里的文件（`packages/mod/src/protocol.ts` 开头），但 `e2e/` 不随 mod 安装（`packages/mod/src/install.ts` 的 `MOD_FILES`）。
- `packages/bridge/src/host/contract.ts` 的 `FactoryInput`：`config`、`store`、`log`、`clock`、`report`、`current`、`cacheDir`，没有放进程表、文件、子进程的位置。
- `packages/bridge/src/host/endpoints.ts` 的 `localEndpoint`：按键的 `first` 钩子，参数是 `{ path, params, body }` 和放手信号；`docs/spec.md` §5.2“本机接口”：适配插件挂处理函数。
- 先例：M5 票 04（`docs/tickets/m5-feishu-io/issues/04-feishu-plugin-test-seam.md`）定了“构造函数收端口”和“真端口对本机假服务测”；`docs/spec.md` §8.9。

## 已知的选项

- **端口**：(a) 构造函数收端口，和 `feishu` 插件一致，宿主不改；真端口是几行薄壳，读进程启动时刻可以对测试进程自己的子进程读一次，执行 `claude` 的薄壳在门槛里只能对一个假的可执行文件调 [推断]；(b) 给工厂加宿主端口：宿主为一个插件多一样东西，别的插件也拿得到。
- **`members.ts`**：(a) 搬进 `packages/bridge/src/plugins/claude-code/`，一份实现两边用，mod 的测试和端到端运行改从桥接程序导入，mod 包从此依赖桥接程序包（只在测试里），工作区之间多一条依赖；(b) 从 mod 导入：依赖方向和现在 `protocol.ts` 一样，但桥接程序的产品代码会导入 mod 包里不随 mod 安装的 `e2e/` 文件，门槛的覆盖率和变异只算各自工作区的 `src/`，这份代码在桥接程序一侧不被计 [推断]；(c) 另写：真桥接程序按插件存储、事务、异步读进程重写，参考桥接程序留着当参照，两份要靠契约测试对齐。
- **契约测试**：(a) 抽“被测的桥接程序”接口，同一组测试跑参考的和真的，像 M5 的契约测试跑假的和真的 `feishu` 服务（`docs/spec.md` §8.9）：改动大，参考桥接程序的测试接口要收窄成两边都给得出的；(b) 在 `packages/bridge/test/` 下照规则逐条重写，只测真的，参考桥接程序退为 mod 自己的测试替身：两份规则测试会走样；(c) 只靠端到端运行连真桥接程序：慢、要 Claude Code、不进门槛。
- **端到端运行**：`run.ts` 收一个“起桥接程序”的参数，参考的和真的都能跑；或者 M6 另写一个验收运行器，照 M5 的 `dev/` 验收运行器的样子（M5 票 14）。

## 建议（待主会话定）

前提先改一处：票 03 实测读进程启动时刻可以同步做（`sysctl` 的 `kern.proc.pid` 经 Node 26 的 `node:ffi`，一次 0.013 ms，`docs/research/m6-adapter-endpoint.md` §1）。下面的分层都建在“成员逻辑整个同步”上；票 03 不采纳它时，第 1、4 项要改。

1. **端口：构造函数收端口，照 M5 票 04。**
   - 做法：`src/plugins/claude-code/` 导出 `createClaudeCode(input, ports)`，`input` 就是工厂收到的那一份（同 `src/plugins/feishu/plugin.ts` 的 `createFeishu`），`index.ts` 的工厂用真端口调它。端口五样：读进程启动时刻 `startOf(pid)`（同步，回启动时刻的文本、没有、或读不了，即 `packages/mod/e2e/members.ts` 的 `ProcessStart`）；读一个配置目录下 Claude Code 的进程记录（同步，整遍 0.25 ms，研究 §2）；执行 `claude`（异步子进程，票 06 定参数）；读后台任务的 `state.json`（票 06）；跟随转录（票 10 定形）。时钟、日志、存储用工厂给的。
   - 为什么：成员、持有者、命令、事件、对账、等待全在构造函数里，读进程和读记录都是同步端口，假端口下全能测，不碰真进程。宿主不为测试加东西（§8.9“不为了换假端口改宿主”）。唯一的宿主改动是“装过 mod 的配置目录”，它是正式运行要的东西，见票 03 第 6 项。
   - 代价：无新代价。
   - 写到：spec §7.2 新增一段“适配插件的结构和测试”（照 §8.9 的样子），plan M6 第 1 条。

2. **薄壳过门槛：把“外界在哪”做成参数，在门槛里对真东西测，不加覆盖率豁免** [推断：要等实现时数]。
   - 做法：读进程的薄壳对这些真进程测：测试进程自己；一个退出了的子进程；一个僵尸（研究 §1 的做法：`sh -c '/usr/bin/true & exec /bin/sleep 3'`）；进程号 1；不存在的进程号；缓冲区长度做成参数，给小了走出错分支（研究 §1：回 -1）。Linux 一支把 `/proc` 的根做成参数，对临时目录里写的假 `stat` 文件测。读记录对临时目录测。执行 `claude` 的薄壳把命令路径做成参数，对一个假的可执行脚本测，同 M5 `readKeychain(appId, command, limitMs)`（§16.3）。
   - 为什么：这样每个薄壳的变异体都能在门槛里杀。只有“真 Claude Code 会不会这样写、这样答”留给门槛外的验收（第 6 项）。
   - 写到：同第 1 项那一段。

3. **处理函数挂在哪：全挂在 `root` 上。**
   - 端点：宿主在 `root` 上找键、调钩子（`packages/bridge/src/host/endpoints.ts` 的 `SessionEndpoints.route` 读 `root.keys(localEndpoint)`，`SessionEndpoints.call` 用 `root.call`）。内核规定一次调用只看得见自己作用域和祖先上的挂载（`packages/kernel/docs/kernel-spec.md` 的 scope 定义），所以挂在会话作用域里的端点永远是 404。
   - `agent.adapter`：宿主只认 `root` 上的这个钩子（`src/host/adapters.ts` 的 `adaptersOf`；plan M6 第 1 条），所以也挂在 `root`。
   - `takeover.changed`：它在会话作用域里发，`root` 上的挂载照样收得到。
   - 定时器和转录跟随：每 2 秒的检查（票 03 第 7 项）放在插件对象里，`setup()` 起、`dispose()` 停。转录跟随也放在插件对象里，按会话记一张表。不用会话作用域里的片段：核心在会话 `detached` 且没事可做时关掉它的作用域，只在要发事件时才开（§5.3）；跟随挂在作用域上，就要等别的事先把作用域打开才开始跟 [推断]。
   - 代价：每个会话的跟随什么时候起、什么时候停，插件自己管。

4. **`members.ts`：选 (a)，搬进 `packages/bridge/src/plugins/claude-code/`，读进程、读记录的函数一起搬；参考桥接程序改从桥接程序导入。**
   - 能原样用：读进程同步之后，`members.ts` 的 `MembersPorts` 本来就是同步的，代码能原样用。要补两处：`Members.store` 去掉没有成员的会话和进程，否则存储只增不减；每一代在 `setup()` 里用 `Members.restored` 从存储重建，见票 03 第 1 项。
   - 搬的范围：`processStart` 换成 `sysctl` 的读法；`recordedOn`、`recordedSession` 原样搬过去。
   - 不选 (b)：桥接程序的产品代码会去导入一份没有门槛量的代码。`packages/mod/quality/gate.json` 的 `outside` 写明 `e2e/` “no gate measures them until the real bridge in packages/bridge takes their place”；CONTRIBUTING 的覆盖率只算本工作区的 `src/`。
   - 不选 (c)：规则 1、2、10、11、16、17 最难的部分会有两份。
   - 代价：桥接程序的 `package.json` 的 `exports` 多一个子路径。mod 的测试和端到端运行从此依赖桥接程序包，工作区之间成了环：桥接程序要 mod 的 `protocol`，mod 的测试要桥接程序的 `members`。改 `members.ts` 会连带改参考桥接程序。
   - 写到：spec §7.2“参考桥接程序”，plan M6 第 1 条，mod 的 `gate.json` 里 `outside` 的说明（实现票）。

5. **契约测试：选 (a)，一组用例跑两遍，放 `packages/bridge/test/`。**
   - 为什么放桥接程序：变异测试只跑本工作区的测试，规则测试放在 mod 里杀不了桥接程序的变异体（CONTRIBUTING 的 mutator；`quality/gate.json` 决定变异体跑哪些测试）。
   - 两遍：一遍对参考桥接程序，经 mod 的 `exports` 新加的子路径导入 `e2e/bridge.ts`；一遍对真的，夹具插件根目录里放一个 `claude-code` 夹具，照 M5 `feishu-plugins` 夹具的样子，用假端口调构造函数，配假的 `feishu` 服务和真核心。
   - 两边的差别收进一个 `Side`，照 M5 的 `feishu-contract.test.ts`：从飞书一侧排一句话；按中性的词读一句话的状态（列给持有者、已确认、`unknown`、有结果、重新排队、拒绝、撤回）；谁是持有者，用轮询的回答看；`liveness`；带着存储重启、丢了存储重启；撤回；设接管；假进程表和假进程记录。
   - 留在 `packages/mod/test/bridge.test.ts` 的：判 mod 的（`violations`）、模拟出错的桥接程序的（`faults`），它们是 mod 的事。`psStart` 等读法的测试随代码搬走。
   - 代价：大约 45 个用例要改写到 `Side` 上 [推断：按测试用到的 `ReferenceBridge` 接口数的，`enqueue` 62 处、`stateOf` 29 处]。真的一边每个用例起一次桥接程序（研究 §4：起到第一个请求约 100 ms），桥接程序的变异时长跟着涨。
   - 写到：spec §19“分层”的“本机接口”一行，plan M6 第 1、7 条。

6. **端到端：`run.ts` 留给 mod，照旧连参考桥接程序；M6 的退出标准扩 M5 的验收运行器。**
   - 做法：M5 的验收运行器是 `packages/bridge/test/acceptance-run.ts` 和 `dev/` 下的入口。把它的假适配插件夹具 `test/fixtures/acceptance-plugins/acceptance/` 换成真的 `src/plugins/claude-code`，再开一个一次性的 Claude Code 带 mod。安装 mod、调 `claude` 的那几个函数（`packages/mod/e2e/run.ts` 的 `install`、`claude`）导出来，两边共用。
   - 为什么：`run.ts` 的检查都围着 mod 转，要用参考桥接程序的 `violations`。退出标准要的是“注册 → 送进一句话 → 转录产生中性更新 → 中断有效”，要真核心和假飞书。
   - 代价：两个运行器，共用一个启动 Claude Code 的函数。
   - 写到：plan M6 第 6、7 条，spec §19。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳，没有改动。理由就是建议里写的，主会话核对过证据（`docs/research/` 里对应的实测文件）。写进规格、计划和协议的去处按建议各条的“写到”，在 M6 的 to-spec 一步统一写，写完在这里补一行指向。

写到（2026-12-18，to-spec）：`docs/spec.md` §7.2“参考桥接程序”“适配插件的结构和测试”、§19“本机接口”“M6 的接缝”“M6 的验收运行器”；`docs/plan.md` M6 第 1、2、6、7 条。
