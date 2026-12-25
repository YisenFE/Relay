# 26: 状态库：开库、迁移、持久性设置；库比代码新或打不开进停工状态；库损坏改名重建

Status: resolved
Blocked by: 25

## 做成什么

桥接程序启动时第 2 步开状态库（`state.db`，Node 自带的 `node:sqlite`），并处理库的每一种情况：

- **库不在**：新建，补上全部迁移，照常启动，不提示。
- **结构版本落后**：结构版本记在 `PRAGMA user_version`；迁移是一串按版本号排好的函数，缺的逐个补上，每个迁移和它的版本号加一在同一个事务里，中途崩溃下次接着补。
- **库比代码新**（装回了旧版本）：不打开、不改它，进入停工状态，`feishu-cc status` 和日志写明“状态库是更新的版本写的”。
- **打不开而又不是损坏**（比如权限不对）：进入停工状态，`status` 和日志写明原因。
- **库损坏**（SQLite 报不是数据库或已损坏，或启动时 `PRAGMA quick_check` 不是 ok）：把坏库改名成同目录的 `state.db.corrupt-<时间>` 留着，新建空库照常启动，发一条宿主提示（进日志和状态汇总的“最近的问题”）：话题绑定、接管状态、排着的消息都没了，旧库在哪里。
- 打开之后：WAL 模式、`synchronous=FULL`、`PRAGMA fullfsync=ON`。

本票第一次立起**停工状态**：进程留着不退出，只开 socket 和 `POST /admin/status`，不装插件；`status` 说明处在停工状态和原因。收尾时关状态库（规格 §3.4“收尾”里的那一步）。

本票只立迁移的机制，不建 §4.2 的业务表：每张表随第一个用它的票作为一个新的迁移加进来（`plugin_kv` 在票 28；`sessions`、`bindings`、`takeover`、`inbound` 在票 33；`sync_cursor`、`questions`、`cards` 在票 39）。本票的测试用测试自己的迁移序列。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §3.3（状态库、坏库的路径）、§3.4“启动顺序”第 2 步、“启动走不下去时”、“停工状态”、“收尾”、§4.2 全文（表、“结构版本、迁移与损坏”）、§18（宿主提示里的“状态库被重建”）。
- plan M4 第 2 条第 1 点、第 5 条（停工状态的三种原因）。
- 决策票 16（结构版本、迁移、库比代码新、损坏）。
- **用户 2026-12-09 定**：plan §3 第 13 项（状态库损坏时怎么办）：改名留下、新建空库照常启动并发宿主提示，不停工（需求 §7 同日“都按推荐”一段；规格 §4.2“库损坏”）。

## 在哪里测

brief 的两处接缝：

- **核心**（结构版本那一组）：真的 SQLite，库放临时目录，迁移序列用测试自己的几个迁移（不依赖业务表）。测：迁移逐个补上（从空库、从中间版本开始）；某个迁移中途抛错时它和版本号一起回滚、下次接着补；库比代码新时不打开不改动（文件内容和 `user_version` 不变）；库损坏（写一个不是 SQLite 的文件；或者构造 `quick_check` 不是 ok 的库）时改名并新建；库不在时新建；打开后三项 PRAGMA 的值。
- **宿主**：从“启动桥接程序”入口测停工状态：库比代码新、库打不开（改权限）两种原因下，进程不退出、`POST /admin/status` 答得出停工状态和原因、没有装任何插件；收尾时关库。
- **命令行**（薄薄一层）：库比代码新时 `feishu-cc status` 显示停工和原因。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 第一次运行（库不在）建出新库，补上全部迁移，`user_version` 等于最新版本，不发任何提示。
- [x] 从旧版本的库启动，缺的迁移逐个补上；一个迁移中途抛错，它的改动和版本号一起回滚，下次启动从这个迁移接着来。
- [x] 打开后 `journal_mode` 是 wal、`synchronous` 是 FULL、`fullfsync` 开着。
- [x] 库的 `user_version` 大于代码认识的最新版本：库文件不被改动，桥接程序进入停工状态，`status` 和日志写“状态库是更新的版本写的”。
- [x] 库因为权限打不开：进入停工状态，`status` 和日志写明原因。
- [x] 库损坏：旧文件改名为 `state.db.corrupt-<时间>` 留在同目录，新建空库照常启动，状态汇总的“最近的问题”和日志里有一条宿主提示，写明数据没了和旧库的位置。
- [x] 停工状态下进程不退出，不装插件，只回答 `POST /admin/status`。
- [x] 收尾时状态库被关闭（之后再收尾或重启不报库被占用）。
- [x] `npm run check` 通过。

## 不在这张票里

- 配置无效这第三种停工原因、改对后接着启动：票 27。
- 停工时 mod 的请求得到 404（照常读 `install.json` 校验令牌）：票 32。
- §4.2 的各张表和它们的读写动作：票 28（`plugin_kv`、插件存储）、票 33（`sessions`、`bindings`、`takeover`、`inbound`）、票 39（`sync_cursor`、`questions`、`cards`），每张表随那张票加一个迁移。
- 宿主提示经 `host.notice` 广播、启动期间的提示在插件装好后补发：票 30；本票只进日志和状态汇总。
- 完整的状态汇总：票 41。

## Comments

- 2026-12-09，票 26（实现）：
  - 代码：`src/core/store.ts`（`openStore` 回答开库看到了什么：开好了，可能带“坏库改名到哪、看出损坏的那句”；比代码新；打不开，带错误。不写日志不发提示，由宿主翻成停工或提示），`src/core/migrations.ts`（`MIGRATIONS`，本票是空列表，最新版本 0），`src/host/problems.ts`（`Problems.notice`：日志一行 warn 加“最近的问题”一条），`src/host/bridge.ts`（`startBridge` 第 2 步开库；`takeStore` 把结果翻成库或停工；`Bridge` 多了 `store`、`stalled`，`kernel` 停工时为 `undefined`；`stop` 在 `settled()` 之后关库），`src/host/server.ts`（`AdminStatus` 加 `bridge.stalled`、`problems`），`src/cli/cli.ts`（`status` 按字段校验回答：`parseStatus`、`statusLines`；停工两行、最近的问题；`run` 停工时多打一行）。`lock.ts` 的 `isBusy` 换成和状态库共用的 `sqliteCode`（门槛的 dryer 会把两个几乎一样的错误码读取算重复）。
  - 开库的顺序：文件不在 → 新建；在 → 只读连接读 `user_version`（只读是为了不让关连接时的检查点改主文件）→ 比代码新就停工 → 查文件可读可写（`access`）→ 读写打开 → `quick_check` → 三项 PRAGMA → 迁移。读写和检查这几步里抛的错一起分类：SQLite 26/11 或 `quick_check` 不是 ok 算损坏，别的都算打不开。
  - 自己定的（写进规格 §3.4、§4.2、§3.5）：迁移抛错时这次启动停工，原因算“打不开”，不退出（`KeepAlive` 下退出就是反复被拉起又失败）；0444 的库要先查可写，因为 SQLite 会不声不响地只读打开、到第一次写才失败；坏库的 `-wal`、`-shm` 一起改名（不然新库建起来时 SQLite 删掉旧 WAL）；同一时刻再坏一次加 `-2`；停工时 `status` 退出码 0（票 41 可改）。
  - 实测到的、写进规格的：只读连接读 WAL 库会在旁边留下空的 `-wal`、`-shm`（主文件逐字节不变）；SQLite 读带 `-wal` 的坏库时会重写 `-shm`，所以改名后的 `-shm` 内容不保留，`-wal` 原样保留；`fullfsync` 只管设它的连接；`synchronous` 不设也读到 2（FULL）。
  - 测试：`test/store.test.ts`（核心接缝，测试自己的迁移序列，14 个）；`test/bridge.test.ts` 新增 4 个（第一次启动、比代码新停工、权限 000 和 0444 停工、损坏改名重建并有提示），并在票 25 的收尾顺序测试里加了“插件 dispose 时库开着、退出时已关、`-wal` 已删”；`test/cli.test.ts` 新增 3 个（停工时 `run`、`status` 的输出，最近的问题的排版，回答的逐字段校验）；`test/feishu-cc.test.ts` 新增 1 个子进程测试（库比代码新时 `feishu-cc status` 说停工和原因）。全部只在临时目录里开库。
  - 没测的、留给后面的：
    - “没装插件”现在只能看出“没建内核”，加载器在票 28，那时从插件一侧再看一次停工时什么都没装。
    - `synchronous=FULL` 的断言分不出代码设没设它（不设也读到 2），票 43 的 mutator 若在那条 `PRAGMA` 上出幸存者，就是这个原因。
    - `userVersion` 里 `user_version` 不是数字时的 `TypeError` 走不到（SQLite 总回整数），没有测试。
    - 停工后改对接着启动（配置那一种）在票 27：现在 `Bridge` 的 `kernel`、`store`、`stalled` 在构造时定下，票 27 要让停工的桥接程序原地往下走，得把它们改成可变的或另起一步。
    - 复看时发现第一个提交里“打不开”的那句用了日志的 `errorText`，带出整段栈，`status`、`run` 的输出和管理端点都是多行的栈；后续提交改成只引错误的消息，栈放进日志那一行的 `error`，测试改成整句相等并断言日志有栈。
    - 宿主提示只进日志和 `problems`，广播 `host.notice` 和启动期间补发在票 30；`problems` 不设上限，票 41 加。
  - 变异基线：桥接程序没有 `mutation-baseline.json`，本票没有改到任何工作区基线里作为条目原文出现的行（0 条）。没有写或改任何基线文件。
- 2026-12-09，与票 27 合并于提交“feishu-cc: tickets 26 and 27 merged: one stall with its reason, one list of problems, a configuration stall shown by status”（在票 27 的两个提交之后，工作树 feishu-cc-m4-lane2）：停工合成一份，`StallReason` 加 `config-invalid`，`Bridge.stalled` 是状态库的停工、否则配置的（还没有一次读取校验通过时，原因随最近一次读到的内容），`Bridge.goOn` 在状态库停工时什么都不建；两种同时成立时 `bridge.stalled` 给状态库的那一种（规格 §3.4“停工状态”），测试证明两种互不解除（`test/config.test.ts` 末尾两个）。宿主提示合成本票的 `src/host/problems.ts` 的 `Problems`（`notices.ts` 删掉），加上票 27 的 20 条上限，`list` 换成 `recent()` 返回副本。启动结束时日志只写一行：`bridge.started` 或 `bridge.stalled`（error，三种原因同一形状）。本票的测试已在票 27 的 `setup`/`running` 里先写配置、挂 `stopAtEnd`/`atEnd`。
