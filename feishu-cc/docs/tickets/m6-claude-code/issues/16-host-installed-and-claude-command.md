# 16: 宿主：工厂的 `installed()`、配置 `claude.command`；票 54 没测的几种补测

Status: resolved
Blocked by: None

## 做成什么

宿主为适配插件补的两样东西，和 M4 留下的宿主接缝测试。做完之后：

- 工厂收到的东西多一个 `installed()`：装过 mod 的配置目录，即 `install.json` 的 `configDirs`，和令牌一样每次现读；没有这个键、文件不在或读不了时是空数组（规格 §5.2“工厂收到的东西”、§3.3 安装配置一行）。
- 配置 `claude.command` 加进 `src/host/config-schema.ts` 的 `Config.claude`：至少一项的字符串数组，可缺省（规格 §16.2、§3.4）。缺省时按登录 shell 拼的默认值不在宿主，在适配插件（票 30）。
- 票 54 没测的四种在宿主接缝上补测试，用 `test/fixtures/wiring-plugins/` 的假适配插件：故障边界 60 秒后重试成功、删掉插件目录、一直停用、因依赖变 `inactive`（`docs/plan.md` M4“以后再议”的“票 54 没测的”，决策票 04 第 6 项）。

## 依据

- 规格 §5.2“工厂收到的东西”的 `installed()`；§3.3；§16.2 `claude.command`；§3.4 经登录 shell 调 `claude`；§4.3“票 36 的实现”的“没报上”；§19“M6 的接缝”第 5 点。
- `docs/plan.md` M6 第 3 条第 1 点、第 6 条“宿主接缝”；M4“以后再议”的“票 54 没测的”。
- 决策票 03 第 6 项、04 第 6 项、06（`claude.command`）。

## 在哪里测

宿主接缝（brief 第 5 处），从“启动桥接程序”的入口测：

- `installed()`：一个夹具插件在 `setup()` 和之后各读一次；`install.json` 有 `configDirs`、没有这个键、文件不在、不是 JSON、改了文件之后再读，各一条。
- `claude.command`：配置校验接受一项和多项的字符串数组、缺省；拒绝空数组、非字符串项（照 `config-schema.test.ts` 的写法）。
- 票 54 的四种：每种断言的是“适配插件在 `setup()` 里报的会话，从宿主说它在运行那一刻起算数；它停了才过时”在这条路上成立，和测过的那几种同一写法（`Adapters.changed`、`committed`）。“升级被拒的那一代在 `setup()` 里报的”留作 [设计]，不构造。

## 验收

- [x] `installed()` 每次现读 `install.json` 的 `configDirs`，几种情形各有测试；其他插件也拿得到。
- [x] `claude.command` 的校验有测试；缺省时配置里没有它。
- [x] 故障边界 60 秒后重试成功、删掉插件目录、一直停用、因依赖变 `inactive`，四种各有宿主接缝测试。
- [x] 规格 §5.2 `installed()`、§16.2 `claude.command` 写上测试名；`docs/plan.md` M4“票 54 没测的”那一点注明补在哪个测试。
- [x] `npm run check` 通过。

## 不在这张票里

- `claude.command` 缺省值的拼法、调 `claude`：票 30。
- 真的适配插件“启动时 `setup()` 从存储报出 `attached`，其余 6 秒后再报”那一条：票 40。
- `feishu-cc doctor` 打印实际用的命令：M7。

## 碰同一批文件

`src/host/` 下工厂收到的东西（契约模块、驱动）只有本票改。`test/wiring.test.ts` 和 `test/fixtures/wiring-plugins/` 票 40 也加用例。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

- 2026-12-18，实现（三次本地提交：`claude.command`、`installed()`、票 54 没测的几种）。
  - **`claude.command`**：`src/host/config-schema.ts` 的 `Config.claude.command`（可选）和 `readCommand`，复用 `readStrings`、至少 1 项；没写时 `Config.claude` 里没有这个键，`defaults()` 也没有。测试：`config-schema.test.ts` 的 “claude.command is a list of at least one string, …” 和 “a type error names the path and the line” 里新加的四行。原来 “unknown keys are picked out …” 拿 `claude.command` 当未知键的例子，改成 `claude.binary`。
  - **`installed()`**：`src/host/install-file.ts` 的 `installedDirs`，`FactoryInput.installed`，`Driver.tryBuild` 交给每个工厂，`Bridge` 给的读法是按 `dirs.config` 现读。测试在 `wiring.test.ts`，四条 “installed() is …”，夹具 `adapter` 和新夹具 `reader`（不是适配插件）在 `setup()` 和之后各读。`feishu-contract.test.ts`、`feishu-plugin.test.ts` 手搭的工厂输入补了 `installed`。
  - **票 54 没测的四种**：`wiring.test.ts` 五条（“an adapter the fault boundary paused: …”“… stops for good: …”“an adapter whose plugin directory is deleted …”“an adapter whose dependency is turned off while it runs is degraded, not inactive: …”“an adapter inactive for a dependency that is not there: …”）。夹具 `adapter` 加了从自己定时器抛错（`test/fixtures/faults.ts` 的 `breakers`）；新夹具 `leaner`（依赖 `prop` 的第二个假适配插件）、`prop`（只提供一个服务）。删目录那条用测试自己的插件根目录、放指向夹具目录的链接，删的是链接。手动变异：去掉 `Driver.again` 里的 `committed([name])`，两条故障边界的测试失败。
  - **本票定的**（都写进规格，标 [设计]）：`configDirs` 不是字符串数组时整份给空数组、不记日志（§5.2）；`claude.command` 的项不能是空字符串，和配置里别的字符串列表同一条规矩（§16.2）。
  - **实测和规格原来写的不同**（不改行为，改了规格 §4.3“没报上”、“宿主内部的调用”，§5.4 `Adapters` 一段，§19，`docs/plan.md` M4 那一点，`src/host/adapters.ts` 的头注释）：运行中删掉插件目录，在跑的那一代照跑到重启，宿主什么都不说，下次启动才装不上、报到在建核心时已清零；运行中关掉适配插件依赖的插件，内核不连带停它（内核规格 §8.1 “No cascades”），它成为 `degraded`、`agent.adapter` 挂载还在，宿主不说它停了，报到留着，话照常交出。适配插件因依赖而 `inactive` 只在依赖从没到过的时候，依赖来了内核连带激活它，`setup()` 里报的从那时起算数。两处都不碰飞书里看得到的东西，也不推翻记录过的决定；只是 `degraded` 的适配插件调那个依赖的服务会得 `INACTIVE`，由它自己处理，交主会话知悉。
  - **没测的**：`setup()` 里报了、随后启动失败、重试成功的适配插件（`docs/plan.md` M4 那一点的第三条，本票没要求）；升级被拒的那一代在 `setup()` 里报的，照决策票 04 留作 [设计]、不构造。
