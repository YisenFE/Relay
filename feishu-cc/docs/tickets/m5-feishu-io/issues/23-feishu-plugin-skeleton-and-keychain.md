# 23: `feishu` 插件骨架和读密钥

Status: resolved
Blocked by: None

## 做成什么

`feishu` 能力插件第一次出现在 `src/plugins/feishu/`，能被装上、读到钥匙串里的密钥、读不到时激活失败并按故障边界重试；它还不连飞书、不发消息。后面票 24–31 和 36 往这个骨架里加端口和动作。做完之后能看到：

- **契约**（`src/plugins/feishu/contract.ts`）：`feishu` 服务的令牌；`FeishuError`，带 `kind` 和飞书的错误码，`kind` 有五种：`transient`、`permanent`、`streaming`、`too-large`、`stopped`；插件发布的两个钩子对象 `feishu.inbound`、`feishu.connection`，id 是 `feishu/inbound`、`feishu/connection`（规格 §5.4“谁的钩子”“钩子的 id”：插件发布的钩子 id 写成 `<插件>/<钩子>`，表里写点分的名字只为好读），参数的类型照 §5.4 观察表那两行；群消息的形状本票先占位，票 30 定。服务令牌的方法表随票 26、27、28 实现的动作逐个加，插件从票 26 起提供这个服务；本票不提供。
- **插件模块导出一个构造函数**，收端口和时钟；`index.ts` 的工厂用真端口调它。本票的构造函数只收读密钥端口：长连接端口是票 24 的，它的真薄壳和在 `index.ts` 里的接线是票 36 的；开放接口端口和工厂收到的 `cacheDir`（票 17）交给构造函数是票 26 的。
- **配置**：配置的类型、默认值和校验里加 `feishu` 段，`feishu.app_id` 必填，`plugins.feishu: false` 时也必填。缺了就是校验不过，问题带路径和行号（启动时缺 → 停工 `config-invalid`，运行中改缺 → 不生效、照旧用上一份）。它要是 `cli_` 加 16 位十六进制（`^cli_[0-9a-fA-F]{16}$`），不是的同样校验不过，问题指出 `feishu.app_id` 这个键：开发包遇到格式不对的 App ID 不连接，也没有任何回调（规格 §8.1、§16.1）。必填项没有默认值：`defaults()` 只给有默认值的键，不给 `feishu.app_id`，测试的配置自己写它（规格 §16.1）。
- **开发包**（飞书官方 Node 开发包 `@larksuiteoapi/node-sdk`）1.78.0 精确固定进 `packages/bridge/package.json`，从公共 registry 装，和 `yaml` 一样；门槛的 `lockfile` 步骤照常通过。
- **读密钥**：读密钥端口的真薄壳跑 `<命令路径> find-generic-password -s feishu-cc -a <App ID> -w` 子进程，命令路径是参数、默认 `/usr/bin/security`，5 秒超时；不用原生模块。每一代插件在 `setup()` 里读一次。读不到（没有这一项、钥匙串锁着、授权框被拒、超时）时 `setup()` 失败：错误信息写明“钥匙串里没有 feishu-cc / <App ID>”或没读到的原因，宿主照故障边界的做法发 `plugin.failed`、60 秒后重试。密钥不进日志、不进错误信息。
- **跑真入口的测试**：`packages/bridge/test/helpers.ts` 的 `VALID_CONFIG` 加 `feishu.app_id`（假值，照上面的格式，比如 `cli_` 加 16 个 0）和 `plugins.feishu: false`；`feishu-cc run`（插件根目录 `src/plugins/`）的命令行和子进程测试照常通过，`feishu` 插件在那里不启动。真入口不加任何只为测试的参数。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“What the tools must see”：工厂是具名顶层函数；“Coverage”；“Baselines”）。
- 规格 §8.9“分层”“测试”的第 1、2、5 点；§8.8“错误”和开头一段（令牌和两个钩子对象在 `contract.ts`）；§5.4“钩子的 id”；§8.1“App ID 的格式”；§16.3“密钥”“读法”“读不到”；§16.1“读取”（`feishu.app_id` 随 `feishu` 段在 M5 加，关掉插件时仍必填，没有默认值，格式是 `cli_` 加 16 位十六进制）；§16.2（`feishu` 段的样子）；§3.2“依赖”（开发包 1.78.0）；§3.1（`src/plugins/<名字>/`、契约文件）；§5.2“工厂收到的东西”“故障边界的实现”的“激活失败”。
- 计划 M5 第 1 条第 1、2、4、5 点，第 2 条第 2 点。
- 决策票 01（版本）、03 第 5、6 条、04 第 1、2、4 条、05 第 1、2、6 条。
- 现有代码：`packages/bridge/src/host/config-schema.ts` 的 `Config`、`defaults`、`parseConfig`；`src/host/contract.ts` 的 `FactoryInput`、`PluginModule`；`src/host/loader.ts` 的 `buildPlugin`；`test/helpers.ts` 的 `VALID_CONFIG`；`packages/bridge/quality/unmeasured-baseline.json`（M4 票 33 把服务令牌方法表里的每个 `true` 记在这里，理由写在那里）。

## 在哪里测

- **读密钥的真薄壳**（brief 第 2 处接缝）：命令路径换成测试在临时目录里写的假可执行脚本，它记下收到的参数、按测试的要求打印、以某个码退出或挂住。测：参数恰是 `find-generic-password -s feishu-cc -a <App ID> -w`；读到时去掉结尾换行交回；`security` 找不到这一项时的退出码（44）给出“钥匙串里没有 feishu-cc / <App ID>”；别的失败给出原因；挂住时到超时杀掉子进程、给出原因（超时可以作为参数传短一些来测，默认 5 秒）。这些测试要杀掉薄壳里的变异体，不加覆盖率豁免。
- **插件的逻辑**（brief 第 1 处接缝）：经构造函数换上假的读密钥端口和假时钟，由一个名叫 `feishu` 的夹具插件装上（放在 `packages/bridge/test/fixtures/` 下一个新的插件根目录里，从 `src/plugins/feishu/` 导入构造函数），从“启动桥接程序”入口测：读不到时 `status` 里 `feishu` 是失败、被故障边界暂停，“最近的问题”有 `plugin.failed` 且带原因；假时钟走过 60 秒、读得到了，`feishu` 变 `active`；改 `feishu` 段触发换代，读密钥端口被调第二次。
- **配置**：缺 `feishu.app_id`、`plugins.feishu: false` 而缺它、有它，各一条校验的测试；格式不对的几种（不以 `cli_` 开头、十六进制位数不是 16、含非十六进制的字符）各校验不过，问题指出 `feishu.app_id`；启动时缺它进 `config-invalid` 停工；`defaults()` 里没有 `feishu.app_id`。
- **真入口**：`index.ts` 的工厂要被测试调到（比如测试直接调工厂，检查交回的插件对象，不激活它），不加覆盖率豁免。

**牵连的现有测试**：`feishu.app_id` 必填之后，自己写 `config.yaml` 的现有测试（`test/config.test.ts`、`reload.test.ts`、`wiring.test.ts`、`status.test.ts`、`fault.test.ts`、`dispatch.test.ts`、`endpoint.test.ts` 等）和核心接缝里由 `defaults()` 拼的配置都要带上它；`VALID_CONFIG` 加了 `plugins.feishu: false` 之后，插件根目录指到夹具目录的测试会多一条宿主提示 `config.unknown-plugin`（“plugins 下的 feishu 没有对应的插件目录，已忽略”），断言“最近的问题”或提示条数的测试要照实处理。和本票并行的票 16–22 新写的测试配置，合并时一并补上 `feishu.app_id`（照 `VALID_CONFIG` 的假值）。测试和夹具里的假 App ID 一律照上面的格式，否则校验不过（规格 §16.1）。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] `packages/bridge/package.json` 里开发包精确是 `1.78.0`，锁文件从公共 registry 下载，`lockfile` 步骤通过。
- [x] `src/plugins/feishu/contract.ts` 导出 `feishu` 服务令牌、`FeishuError`（`kind` 五种、带飞书错误码）、`feishu.inbound` 和 `feishu.connection` 两个钩子对象，id 是 `feishu/inbound`、`feishu/connection`；`feishu.connection` 的参数类型是规格 §5.4 写的连上和断开两种、断开的 `reason` 四种。
- [x] 配置缺 `feishu.app_id` 时校验不过，问题写明路径和行号；`plugins.feishu: false` 时缺它同样不过；它不是 `cli_` 加 16 位十六进制时校验不过、问题指出这个键；启动时缺它，桥接程序停工、原因 `config-invalid`；`defaults()` 不给它。
- [x] 读密钥的真薄壳对假脚本：参数恰是 `find-generic-password -s feishu-cc -a <App ID> -w`；读到时交回去掉结尾换行的密钥；找不到时错误信息是“钥匙串里没有 feishu-cc / <App ID>”；别的失败和超时都给出原因；超时后子进程不留下。
- [x] 夹具装上的 `feishu` 插件读不到密钥时激活失败，`plugin.failed` 带上那个原因，`status` 显示被故障边界暂停；假时钟走过 60 秒且读得到时，它变 `active`，此时没有任何连接。
- [x] 每一代 `setup()` 读一次密钥：改 `feishu` 段换代后读密钥端口被调第二次。
- [x] 日志和错误信息里不出现密钥原文（测试用一个可识别的假密钥查日志文件）。
- [x] `VALID_CONFIG` 带照格式写的假 `feishu.app_id` 和 `plugins.feishu: false`；命令行和子进程的测试通过，`feishu` 插件在 `feishu-cc run` 里不启动。
- [x] `index.ts` 的工厂被测试调到；没有新的覆盖率豁免。
- [x] 规格 §16.3“读法”“读不到”、§16.1 关于 `feishu.app_id` 的几句（必填、关掉插件时仍必填、没有默认值、格式）、§3.2 开发包那句里“精确固定”的部分、§8.9 第 5 点由 [设计] 改为 [已测试]，写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 长连接端口、连接管理、开发包的日志适配器、`feishu.connection` 的发布和报状态：票 24；长连接的真薄壳和它在 `index.ts` 里的接线：票 36。
- 开放接口端口、访问令牌、`cacheDir` 交给构造函数、`upload`、`download`、`history`：票 26；`send`、`reply`、`patch` 和发送队列：票 27；`stream`：票 28。
- 运行中换了钥匙串里的密钥、新一代读到不同的密钥时用新密钥重建连接：票 24。
- LaunchAgent 下读钥匙串：M7。

## Comments

**做了什么、怎么做的**（2026-12-16，实现者）：

- 配置：`Config` 加 `feishu: { app_id }`。`feishu` 段只有这一个键而它必填，所以 `defaults()` 的返回类型改成 `Defaults`（`Omit<Config, 'feishu'>`），整个没有 `feishu` 段。原先加载器查插件的 `sections`、配置驱动算 `config.changed` 都拿 `Object.keys(defaults())` 当段名，没有默认值的段会被漏掉，所以段名改由 `src/host/config-schema.ts` 的 `SECTIONS` 列出（`loader.ts` 的 `sectionNames()` 去掉，`driver.ts` 的 `tellChanged` 直接用它），测试 “the sections are the keys of a parsed configuration, feishu among them” 让它和解析出的配置的键对得上。加载器报 `sections` 不对时列的段名多了 `feishu`（`loader.test.ts` 跟着改）。
- 缺 `feishu.app_id` 的问题（“没有写，这一项必填”）指到 `feishu` 这个键所在的行；整段都没写时没有行可指，只写路径。验收里“问题写明路径和行号”在后一种情形做不到，这是有意的：没有一行可指。`feishu: <标量>` 时报两条（不是映射；缺 `app_id`），两条都是真的，没有为它加分支压掉一条。格式不对的问题是“应是 cli_ 加 16 位十六进制”，指到值所在的行。
- 契约（`src/plugins/feishu/contract.ts`）：服务令牌 `feishu` 的 id 也是 `feishu`（插件只提供这一个服务，就用插件名，写进规格 §8.8）；方法表此刻是空的，`FeishuService` 先写成 `object`，因为 `Record<never, never>` 犯 lint 的 `no-generated-empty-object-type`、空接口犯 `no-empty-object-type`，票 26 起换成真正的接口。`FeishuError(kind, message, code?)`，`name` 是 `FeishuError`，`code` 没有时是 `undefined`；五种 `kind` 列在 `FEISHU_ERROR_KINDS`。两个钩子对象叫 `feishuConnection`、`feishuInbound`（照宿主钩子取驼峰的写法，也免得和核心的 `inbound` 服务令牌重名），都是 `parallel`、不按键；`feishu` 插件从本票起就在 `publishes` 里写它们（只是声明，还不发）。`feishu.connection` 的参数 `ConnectionChange`，断开的原因列在 `DISCONNECT_REASONS`；群消息是占位的 `GroupMessage`（`messageId`、`chatId`），票 30 定形状。
- 构造函数是 `src/plugins/feishu/plugin.ts` 的 `createFeishu(input, ports)`：`input` 就是工厂收到的整份 `FactoryInput<'feishu'>`，票里说的时钟就是其中的 `clock`（测试里是桥接程序的假时钟），`ports` 此刻只有 `readSecret`。票 17 给工厂加的 `report`、`cacheDir` 会自己随 `input` 进来，票 24、26 只往 `FeishuPorts` 里加端口，不用改签名。插件版本同桥接程序（和 `core` 一样）。`setup()` 只读一次密钥、不留它（`noUnusedLocals`），票 24、26 用它时再接住。
- `index.ts` 的工厂 `feishuPlugin` 把 `readKeychain` 本身当端口交给构造函数，没有包一层箭头函数：包一层的话那个匿名函数只有激活时才被调到，测试不激活它（不读真钥匙串），就要一条覆盖率豁免。
- 真薄壳 `src/plugins/feishu/keychain.ts` 的 `readKeychain(appId, command = '/usr/bin/security', limitMs = 5000)` 用 `execFile`，超时用它的 `timeout` 和 `killSignal: 'SIGKILL'`（`security` 正等授权框时也一定结束）。原因的写法：退出码 44 →“钥匙串里没有 feishu-cc / <App ID>”；别的退出码 →“读钥匙串里的 feishu-cc / <App ID> 失败：security 以 N 退出”，stderr 有话就接在后面；被信号结束 →“……security 被 SIGTERM 结束”；起不来 → node 的原话（“spawn <路径> ENOENT”）；超时 →“读钥匙串里的 feishu-cc / <App ID> 超过 5 秒没有结果，已结束 security”。只在成功时读 stdout，所以失败的原因里不会有密钥。
- 读不到发生在运行中的换代（改了 `feishu.app_id`，钥匙串里没有新应用的那一项）时，不是激活失败，是升级被拒：这次重载不生效，旧一代照旧跑，`status` 和 `config.rejected` 写“配置没有生效”和原因，不进 60 秒重试，下次改配置再试。这是宿主现有的规矩（规格 §16.1“校验通过、升级被拒”），票里没提，测了（“a new App ID the keychain has no secret for is refused as an upgrade: …”）并写进规格 §16.3“读不到”。
- 规格 §16.3“换了钥匙串里的密钥”照设计评审的意思改成：新密钥只有重启桥接程序、或者把 `plugins.feishu` 关了再开才会用上（`feishu` 段里只有 `app_id`，改它是换应用）；关了再开时新一代重读钥匙串由 “each generation reads the secret once, …” 测到。“读到的和资源里那条连接用的不同就重建”那半句是票 24 的，没动，仍是 [设计]；改文档的代理去掉收养之后，合并时照两边的意图解。
- 开发包：`npm install --registry https://registry.npmjs.org --save-exact --ignore-scripts -w @feishu-cc/bridge @larksuiteoapi/node-sdk@1.78.0`，新增 49 个包；protobufjs 依赖的 `@types/node` 被 npm 合到仓库已有的 26.6.11（锁文件里只有这一份），它和 `undici-types` 因此不再标 `dev`。锁文件里 121 个地址全在 `https://registry.npmjs.org/`，`lockfile` 步骤通过。`--ignore-scripts` 是因为 protobufjs 的 postinstall 只打警告（调研 `docs/research/feishu-node-sdk.md` 第 10 节）。`packages/bridge/test/dependencies.test.ts` 钉住 `package.json` 里恰是两个依赖、都不带范围、装上的开发包是 1.78.0。

**测试辅助的写法（票 17、18、19 和以后的票照这个补）**：

- `packages/bridge/test/helpers.ts`：`APP_ID`（`cli_` 加 16 个 0）、`FEISHU_SECTION`（`feishu:\n  app_id: <APP_ID>\n`）、`FIXTURE_CONFIG`（`takeover` 加 `FEISHU_SECTION`）、`VALID_CONFIG`（`FIXTURE_CONFIG` 加 `plugins:\n  feishu: false\n`）、`defaultConfig()`（`defaults()` 加 `feishu.app_id`，给不经文件的核心接缝用）。`writeConfig` 默认仍写 `VALID_CONFIG`：默认值关着 `feishu`，新写的跑真入口的测试忘了传配置也不会读钥匙串。
- 自己拼 YAML 的测试把 `feishu` 段接在末尾（数组写法加 `'feishu:', \`  app_id: ${APP_ID}\``，字符串写法接 `${FEISHU_SECTION}`），前面各行的行号不变。故意写坏的配置（`default_new: maybe` 之类）也接上它，这样唯一的问题还是原来那一条。
- 插件根目录指到夹具目录的测试不要写 `plugins.feishu: false`（那里没有 `feishu` 插件，会多一条 `config.unknown-plugin`），用 `FIXTURE_CONFIG` 或自己的 YAML 加 `FEISHU_SECTION`；跑 `src/plugins/` 的（`cli.test.ts`、`feishu-cc.test.ts`）一定要关着 `feishu`，`cli.test.ts` 里写坏的那份也关着。
- 核心接缝由 `defaults()` 拼的配置改用 `defaultConfig()`（`core-world.ts`、`core.test.ts`）。
- 票 17 给 `FactoryInput` 加 `report`、`cacheDir` 之后，`feishu-plugin.test.ts` 里直接调工厂的那条测试要补上这两样（它此刻按本票时的 `FactoryInput` 写）。

**没测的**：

- 真钥匙串一次也没读（用户在睡觉，读真钥匙串可能弹授权框）：钥匙串锁着、授权框被拒、没人点授权框时 `security` 的退出码和 stderr 原文都没见过。44 是票里给的、errSecItemNotFound 的低 8 位；别的码只照它写到 stderr 的话原样转述，没有按码写死中文原因。
- 授权框和 5 秒：钥匙串要是为这一项弹授权框，得在 5 秒内点，不然 `security` 被结束、60 秒后重试再弹。写进了 `docs/plan.md` M7 第 5 项：install 写密钥时要让 `/usr/bin/security` 读它不用授权，怎么写在那一步实测定。
- 门槛外没跑变异；按代码逐个想过新增的变异位置（`readAppId` 的三处比较和 `?.`、`isSection` 的比较、`keychain.ts` 的各个比较、`limitMs / 1000`、`slice(0, -1)`），测试都能杀掉，留给票 35 的全量检查确认。
- 假 `security` 脚本：macOS 第一次运行一个新写的可执行文件要检查，本机实测 70–300 毫秒（之后同一个文件 5 毫秒左右），所以脚本只写一次、行为放在旁边一个被 `.` 读进来的文件里，挂住的那条先让它正常跑一次，免得上限 1 秒到了它还没写下进程号。

**变异基线**：改到的源码行没有一行作为条目原文出现在 `packages/bridge/quality/mutation-baseline.json` 里（逐行对过 `git diff` 删掉的行），条目 0 个。
