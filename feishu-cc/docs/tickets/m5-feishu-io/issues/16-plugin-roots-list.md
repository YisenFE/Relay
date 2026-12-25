# 16: 宿主：插件根目录是一个列表

Status: resolved
Blocked by: None

## 做成什么

“启动桥接程序”这个入口现在收一个插件根目录。做完之后它收一个插件根目录的列表，各根目录下的插件一起装、一起受配置驱动和故障边界管：

- 加载器、配置驱动、故障边界都按列表工作：插件是任一根目录下带 `index.ts` 的子目录；`plugins` 下没有对应目录的名字，是在所有根目录里都找不到的名字（宿主提示 `config.unknown-plugin` 照旧）；故障边界认人时，对列表里每个根各取一份（`packages/bridge/src/host/fault.ts` 的 `pluginRoots` 本来就为一个根给出多个前缀）。
- 两个根目录里有同名的插件目录时，用列表里靠前的那个，靠后的不装，发一条宿主提示，写明是哪两个目录（进日志、`feishu-cc status` 的“最近的问题”，经 `host.notice` 广播）。
- 命令行（`feishu-cc run`）只传 `src/plugins/` 一个，行为不变。

这是 M5 验收运行器（门槛外的开发脚本，规格 §2）的前提：它的插件根目录是 `src/plugins/` 加测试夹具里的验收夹具目录（票 33）。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §5.2 表里“加载器”一行（M5 起是列表、同名用靠前的、故障边界对每个根各取一份）和表后“加载器的实现”；§3.1 第 2 条（只有 `src/plugins/`，验收运行器另加一个目录）；§5.2“配置驱动的实现”的“`plugins` 下没有对应目录的名字”；§5.2“故障边界的实现”的“认人”。
- 计划 M5 分界里“插件根目录的列表”。
- 决策票 14 第 1 条。
- 现有代码：`packages/bridge/src/host/bridge.ts` 的 `BridgeOptions.pluginRoot`、`startBridge`；`src/host/driver.ts` 的 `Driver`（`DriverParts.pluginRoot`、读目录和装插件的地方）；`src/host/loader.ts` 的 `pluginDirs`、`loadPlugin`；`src/host/fault.ts` 的 `FaultBoundary`、`pluginRoots`、`culprit`；`src/cli/cli.ts` 的 `runCommand`（传 `src/plugins/` 的地方）。

## 在哪里测

brief 的第 3 处接缝：从“启动桥接程序”这一个入口测，和 M4 的宿主接缝一样（目录放临时目录，假时钟，假的进程事件来源和假的退出，经 `POST /admin/status` 和日志观察）。新建两个夹具根目录（放在 `packages/bridge/test/fixtures/` 下，照现有夹具目录的组织）：

- 两个根目录里各有不同名的插件：两边都装上、都 `active`，`status` 的插件列表里都有。
- 两个根目录里都有同名的插件目录：只装第一个根里的（用它写进存储或日志的东西区分是哪一个），有一条宿主提示写明两个目录；第二个根里那个的工厂没被调。
- 配置里 `plugins.<名>` 只在第二个根里有目录：不发 `config.unknown-plugin`；两个根里都没有：照旧发。
- 第二个根里的插件在自己的定时器里抛错，经假的进程事件来源交给桥接程序：故障边界认出是它、暂停它、60 秒后重试（假时钟走过）。
- 运行中改配置开、关第二个根里的插件：照常装上、停用。
- 命令行的测试照旧通过，`run` 用的仍是 `src/plugins/` 一个根。

现有测试里传单个根的地方改成传只有一个元素的列表。若票 23 已经合并，新写的测试配置要带 `feishu.app_id`（规格 §16.1，M5 起必填；照 `VALID_CONFIG` 里的假值写，格式是 `cli_` 加 16 位十六进制）。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] “启动桥接程序”收插件根目录的列表；两个根目录下不同名的插件都装上，`status` 的插件列表里都有。
- [x] 两个根目录里有同名的插件目录时，只装列表里靠前的那个，靠后那个的工厂没被调；日志和 `status` 的“最近的问题”里有一条宿主提示，写明是哪两个目录，订阅 `host.notice` 的插件收到它。
- [x] `plugins` 下的名字只要在任一根目录里有插件目录，就不发 `config.unknown-plugin`；所有根目录里都没有时照旧发。
- [x] 第二个根目录里的插件在自己的定时器里抛错时，故障边界认出它、暂停它，60 秒后重试；故障边界的直接测试（`culprit`）多一条两个根目录的情形。
- [x] 运行中改配置开、关第二个根目录里的插件，它照常被装上、停用。
- [x] `feishu-cc run` 传的仍只有 `src/plugins/` 一个根目录，命令行和子进程的测试不改断言就通过。
- [x] 规格 §5.2“加载器”一行里 M5 的两句由 [设计] 改为 [已测试]，写上测试名；同名时宿主提示的事件名写进规格。
- [x] `npm run check` 通过。

## 不在这张票里

- 验收运行器和验收夹具目录：票 33。
- 报状态端口（工厂多收的 `report`）：票 17，两张票都改加载器和配置驱动，合并时留意。
- `src/plugins/power/` 只有契约、没有 `index.ts` 时加载器不把它当插件：M4 已测过这条规则，`power` 目录本身在票 25。

## Comments

- 2026-12-16，票 16（实现，工作树 simples-m5-t16，分支 m5-t16）：
  - 代码：`src/host/loader.ts` 的 `pluginDirs(roots)` 收列表，返回 `{ dirs, shadowed }`：`dirs` 是每个名字一个 `PluginDir`（`{ name, dir }`），取最靠前的根目录里的；`shadowed` 是靠后的同名目录（`{ name, used, ignored }`）。原来读一个根目录的那段改名 `namesIn`，不导出；`loadPlugin` 改收 `PluginDir`。`src/host/driver.ts`：`DriverParts.pluginRoots`，重载的各步传 `PluginDir`，`Driver.noticeShadowed` 发 `loader.shadowed`，`noticeStrangers` 对照所有根目录。`src/host/fault.ts`：`FaultParts.pluginRoots`，构造时 `pluginRoots` 逐个根目录展开（`pluginRoots` 本身仍收一个根目录）。`src/host/bridge.ts` 的 `BridgeOptions.pluginRoots`；`src/cli/cli.ts` 的 `runCommand` 传 `[src/plugins/]`。工厂收到的东西（`FactoryInput`）没动，留给票 17。
  - 测试：新文件 `test/roots.test.ts`（7 条，夹具根目录 `test/fixtures/first-plugins/`：`alpha`、`listener`、`twin`；`test/fixtures/second-plugins/`：`beta`、`stray`、`twin`；两个 `twin` 共用 `test/fixtures/twins.ts`）；`test/loader.test.ts` 多一条 `pluginDirs` 的直接测试（几个根目录、中间一个不在、三个根目录同名）；`test/fault.test.ts` 多一条 `culprit` 两个根目录的直接测试；其余测试传单个根目录的地方改成一个元素的列表，断言都没改。
  - 自己定的，写进规格（§2“插件根目录”一行、§5.2“加载器”一行和“加载器的实现”“配置驱动的实现”“故障边界的实现”、§18）：
    - 排序按列表的先后、同一根目录里按目录名，不把所有名字合起来再排：一批里前面根目录的插件在前，和“同名用靠前的”是同一个先后，也省一次排序。
    - 同名时每个靠后的目录一条提示（三个根目录同名就两条），事件 `loader.shadowed`，`detail` 是 `plugin`、`used`、`ignored`；像 `config.unknown-plugin` 一样在出现时提示一次（按靠后的目录记），不是每次重载都提示。配置里关着这个插件也提示：这是根目录的事，不用导入 `index.ts` 就看得出；正式运行只有一个根目录，不会出现。
    - 靠后的同名目录连 `index.ts` 都不导入（测了），不只是不调工厂。
  - 验收第 7 条的落法：“加载器”一行里列表本身、故障边界每个根各取一份、同名用靠前的，改成 [已测试]；同一句里“命令行只传 `src/plugins/` 一个”标 [文档]（读 `runCommand`；没有测试看得到 `run` 传了哪些根目录，命令行和子进程的测试没改断言照样通过）；“验收运行器传 `src/plugins/` 加验收夹具目录”留 [设计]，归票 33。
  - 没测的：读不了的根目录（比如是个文件）只测了一个根目录的情形；三个根目录同名只在 `pluginDirs` 的直接测试里，没从入口测；一个根目录套在另一个里面时故障边界可能认错目录名（规格 §5.2 认人一条写了，不处理）。
  - 手动变异（都已还原）：故障边界只给第一个根目录、同名时靠后的胜出、提示的记录累加不替换、不记已提示的、不发同名提示、陌生名字只对照第一个根目录、`loader.rejected` 的路径按第一个根目录拼，各有测试失败。
  - 合并时留意：票 17 改 `Driver.tryBuild`（本票改了它的参数：收 `PluginDir`、`const { name } = plugin`、`loadPlugin(plugin)`），两边都留。票 23 合并后 `feishu.app_id` 必填：`test/roots.test.ts` 的 `yaml` 要加上 `feishu.app_id`（照 `VALID_CONFIG` 的假值）。
  - 变异基线：本票改到的行没有一行是 `packages/bridge/quality/mutation-baseline.json` 里条目的原文，0 条要迁移。
