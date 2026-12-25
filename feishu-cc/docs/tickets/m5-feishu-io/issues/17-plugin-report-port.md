# 17: 宿主：给插件的报状态端口和缓存目录

Status: resolved
Blocked by: None

## 做成什么

宿主调插件工厂时多交两样按插件名备好的东西：报状态端口 `report(detail)`（规格 §2“报状态端口”），插件用它告诉宿主自己此刻的状态；缓存目录 `cacheDir`，这个插件私有的目录 `<缓存根>/<插件名>/`（规格 §3.3、§5.2）。做完之后能看到：

**报状态端口**：

- 宿主按插件名只记最新报的一份；`POST /admin/status` 的回答带上它；`feishu-cc status` 把它印在“插件：”下面那个插件那一行的下面。
- 插件停下时清掉：配置把它关掉、被故障边界暂停或一直停用（包括启动失败交给故障边界那种）、加载后自查因为抢键停用它。之后 `status` 里那个插件下面不再有这一行。
- 换代（升级被接受）不清：新一代没报之前，显示的仍是上一代报的那一份；新一代一报就换成新的。
- 宿主只记当前这一代的报告（2026-12-16 主会话定，M5 设计评审）：升级被接受、新一代提交之后，被换掉的那一代再调 `report`，宿主不记。理由：App ID 变了时，新一代在 `setup()` 里连上、报了“连着”；旧一代随后被处理掉，在 `dispose()` 里关连接、报“断开”，不加这条 `status` 会停在“断开”上。和上一条一起：新一代没报之前上一代还是当前一代，它的报告照记。
- 插件已经停下之后才调到的 `report`（比如它留下的定时器）不记，免得清掉的状态又回来。

M5 的 `feishu` 插件用它报飞书连接（票 24）；以后别的插件也可以用。`detail` 的形状实现时定，至少带一句给 `status` 印的话；它放进 `plugins` 的每一项里还是另起一个键，也在实现时定，定了写进规格 §18。

**缓存目录**：

- “启动桥接程序”像收状态目录、配置目录、日志目录一样，多收一个缓存根目录参数；命令行的入口脚本从 home 目录算出 `~/Library/Caches/feishu-cc/` 传进去（规格 §3.3 表后一段）。
- 工厂收到的 `cacheDir` 是 `<缓存根>/<插件名>/`。宿主只给路径，不预先建这个目录，也不建缓存根；插件要用时自己建。
- 换代时 `cacheDir` 不变。

M5 的 `feishu` 插件把附件缓存放在 `<cacheDir>/attachments/<消息 ID>/`（票 26）。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §5.2“工厂收到的东西”的 `report(detail)`、`cacheDir` 两条（为什么是宿主给的端口、清掉的时机、停下之后到的报告不记；缓存目录是什么、谁建）和表里“加载器”一行；§3.3 路径表的“插件的缓存目录”“附件缓存”两行和表后一段（入口脚本从 home 目录算出各目录）；§18 状态汇总表的“插件报的状态”一行；§3.5 `status` 一行末尾“M5 加”一句；§2“报状态端口”；§8.9“测试”第 1 点（报状态端口和缓存目录不算“为换假端口给工厂加参数”）。
- 计划 M5 第 7 条“状态汇总的‘飞书连接’”；“分界”里宿主和核心的改动。
- 决策票 07 第 5 条。缓存目录是 2026-12-16 主会话定的（规格 §3.3、§5.2）。
- 现有代码：`packages/bridge/src/host/contract.ts` 的 `FactoryInput`；`src/host/loader.ts` 的 `buildPlugin`；`src/host/driver.ts` 的 `Driver`（关掉、暂停、自查停用都经它）；`src/host/server.ts` 的 `AdminStatus`、`PluginView`；`src/cli/cli.ts` 的 `statusLines`、`pluginLine`、`parseStatus`（命令行按字段校验管理端点的回答）；`src/host/paths.ts` 的 `BridgeDirs`、`homeDirs`（入口脚本给的几个目录）；`src/cli/feishu-cc.ts`（入口脚本）。

## 在哪里测

brief 的第 3 处接缝：从“启动桥接程序”这一个入口测。

- **报状态端口**：新建一个夹具插件，它经 `report` 报状态（测试能叫它报什么、什么时候报，比如经它提供的服务或它在假时钟上的定时器），经 `POST /admin/status` 看汇总；命令行一侧用 `packages/bridge/test/cli.test.ts` 的写法看 `status` 印出的行。要有的测试：报一次、再报一次只留最新的；配置关掉它后没有了；故障边界暂停它后没有了、60 秒后重试起来不报就没有；抢键停用后没有了；升级被接受后在新一代报之前仍是旧的；停下之后它的定时器再报不记；两个插件各报各的，互不覆盖；`status` 的排版里报的那句在那个插件一行的下面；管理端点的回答缺字段或类型不对时命令行照旧报错。
- **缓存目录**：缓存根指到测试的临时目录。夹具插件把收到的 `cacheDir` 写进自己的存储或日志，测试读到它是 `<缓存根>/<插件名>/`；两个插件拿到的各是各的；启动之后宿主没有建这些目录（缓存根下是空的）；换代后新一代拿到的相同。命令行一侧：`packages/bridge/test/cli.test.ts` 里 “the directories of spec §3.3 are under the home directory” 那条加上缓存根（`HOME` 下的 `Library/Caches/feishu-cc`）。

若票 23 已经合并，新写的测试配置要带 `feishu.app_id`（照 `VALID_CONFIG` 里的假值写：规格 §16.1 要求它是 `cli_` 加 16 位十六进制）。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 插件工厂收到 `report`，按插件名绑好；夹具插件报了状态后，`POST /admin/status` 的回答里有它最新的那一份，再报一次只留新的。
- [x] `feishu-cc status` 在“插件：”下面、那个插件一行的下一行印出报的那句话；没报过的插件下面没有这一行。
- [x] 配置把它关掉、故障边界暂停或一直停用它、加载后自查因抢键停用它，这几种之后回答里都没有它报的状态。
- [x] 升级被接受后、新一代还没报之前，回答里仍是上一代报的那一份；新一代报了就换成新的。
- [x] 新一代在 `setup()` 里报 A、旧一代在 `dispose()` 里报 B，回答里是 A：被换掉的那一代在新一代提交之后报的不记。
- [x] 插件停下之后它的定时器再调 `report`，回答里不出现。
- [x] 两个插件各自报的状态互不覆盖。
- [x] “启动桥接程序”收缓存根目录参数，入口脚本从 home 目录算出 `~/Library/Caches/feishu-cc/` 传进去；夹具插件拿到的 `cacheDir` 是 `<缓存根>/<插件名>/`，测试指到临时目录；宿主不预先建它；换代后不变。
- [x] 规格 §5.2 `report`、`cacheDir` 两条，§3.3“插件的缓存目录”一行和表后关于缓存根的那句，§18“插件报的状态”一行，§3.5 `status` 的“M5 加”一句由 [设计] 改为 [已测试]，写上测试名；`detail` 的形状和它在回答里的位置写进 §18。
- [x] `npm run check` 通过。

## 不在这张票里

- `feishu` 插件报飞书连接：票 24。
- `feishu` 插件在 `cacheDir` 下放附件缓存、建目录、7 天清理：票 26。
- 插件根目录的列表：票 16，两张票都改加载器和配置驱动，合并时留意。
- 停工状态下没有插件，自然没有报的状态，也没有谁拿缓存目录，不另做什么。

## Comments

**2026-12-16，实现（票 17）**。代码：`packages/bridge/src/host/reports.ts`（新，`Reports`、`ReportPort`、`PluginReport`）；`src/host/driver.ts` 的 `Driver`（每个对象一个端口，按去留拨：`tryBuild`、`setAside`、`kept`、`commit`、`disableOff`、`hold`、`again`、`retried`、`retryFailed`，`reported` 给汇总读）；`src/host/contract.ts` 的 `FactoryInput` 加 `report`、`cacheDir`，转出 `PluginReport`；`src/host/paths.ts` 的 `BridgeDirs.cache`、`homeDirs`；`src/host/server.ts` 的 `PluginView.report`；`src/host/bridge.ts` 的 `Bridge.pluginViews`；`src/cli/cli.ts` 的 `parseStatus`、`pluginLines`。测试：`packages/bridge/test/reports.test.ts`（13 条，夹具在 `test/fixtures/report-plugins/` 和 `test/fixtures/reports.ts`），`cli.test.ts` 补了 `report` 的排版和校验、§3.3 的目录加了缓存根；别的十二个测试文件的 `dirs` 各加一个 `cache`。

实现时定的（都写进了规格）：

- **`detail` 的形状**：一个 JSON 对象，`message` 是给人读的一句，其余键是给程序读的事实（`PluginReport`，`message: string` 加 `Json` 值的键）。宿主记调用那一刻的 JSON 拷贝；形状不对、或 JSON 写不出来（环、BigInt）时 `report` 当场抛 `TypeError`，记下的不变：汇总整个要写成 JSON，一份写不出来的报告会让 `POST /admin/status` 对谁都答不了（§18“插件报的状态”）。
- **位置**：`plugins` 每一项的 `report`，没有是 `null`，跟票 29 的 `held` 一样。`feishu-cc status` 把 `message` 印在插件那一行下面、多缩进两格。
- **“只记当前这一代的”怎么做**：宿主看不到内核提交的那一刻，`use()` 在提交之后才返回，内核可能在那之前就处理完了旧一代（规格 §5.2 `store` 一条早就实测过；这次去掉“放一边”时 “an upgrade taken: until the new object reports, …” 失败，又测到一次）。所以每个对象一个端口，三种状态：记、放一边（只留最新一份）、丢。新对象的端口先放一边，批次被接受才记；升级进行中被换的那一代的端口也放一边，被接受就丢、被拒就记下放一边的那份。代价：升级被接受时，旧一代在暂存期间报的也丢了，汇总停在升级开始前它报的那一份，直到新一代报（规格 §5.2 写了这条代价和没选的做法）。
- **停下时清掉**：配置关掉（`disableOff`）、故障边界暂停或一直停用和抢键（`hold`）、启动失败（`retryFailed`）都清记录、把端口关掉；故障边界的重试 `enable` 的是同一个对象，端口先放一边，起来了才拨开，重试又失败就一直放一边（不会再被拨开，放一边的永远不记）。
- **缓存目录**：`join(<缓存根>, <插件名>)`，不带末尾的斜杠（规格写 `<缓存根>/<插件名>/` 是在说目录）。宿主一个目录都不建，测试把缓存根指到一个没建的目录，启动和换代之后它都不在，比“缓存根下是空的”更严。

没测的、留给后面的：

- 提交时把被换的端口关掉（`commit` 里的 `replaced.port.off()`）、被拒时把新对象的端口关掉（`kept` 里的 `plugin.port.off()`）测不出来：那些端口不会再被拨开，放一边的本来就永远不记。只有一个还在 `inactive` 的插件在工厂里起了会报状态的定时器、又被换了对象时看得出差别，没构造。两步都没有变异点。
- 清掉发生在宿主知道它停下的那一刻（`disable()` 返回之后）。内核在那之前就处理掉它的话，`dispose()` 里报的先记下、随即清掉，这中间正好来的 `status` 会看到它一下；只测了清掉之后的结果。
- 入口脚本本身没有改，它照旧把 `homeDirs(homedir())` 交给命令行，缓存根随之而来；`feishu-cc.test.ts` 的子进程测试没有加断言（`cli.test.ts` 测了 `homeDirs`，进程内的 `run` 原样把 `dirs` 交给“启动桥接程序”）。
- 给票 24：升级进行中旧一代报的会被丢掉，`feishu` 的新一代收养连接后，最好在 `setup()` 里把收养来的连接此刻的状态报一次，不要靠旧一代在暂存期间报的。升级被拒时新一代放一边的也丢掉，attached 栈退回旧一代之后，如果暂存期间连接状态变过，要由旧一代再报一次，汇总才对得上。
- 变异基线：改到的行里没有 `packages/bridge/quality/mutation-baseline.json` 里的条目原文（逐条对过：`Driver.retried`、`Bridge.pluginViews`、`statusLines` 等的条目原文都没动），0 条。预计 mutator 会多出这几个活下来的变异体，留给票 35：`Driver.setAside` 的 `const replaced = batch.flatMap((plugin) => this.installed.get(plugin.name)?.port ?? [])` 上 `??`→`||`（等价：端口是对象）和 `?.`→`.`（防御：升级批次里的插件都有记录，`running()` 只数驱动装的）；`Driver.retryFailed` 的 `this.installed.get(name)?.port.stop()` 上 `?.`→`.`（防御：`report()` 只对刚提交的这一批和 `newly` 认出有记录的插件调它）；`Bridge.pluginViews` 的 `report: this.driver?.reported(name) ?? null,` 上 `?.`→`.`、`??`→`||`（同旁边 `held` 那一行的两条）。新代码里别的变异点手动变异过，都被测试杀掉（规格 §5.2 `report` 一条的“手动变异过”）。

**2026-12-16，注记**：上面“给票 24”那条已被设计评审第 4 条（去掉收养）取代，见票 24。
