# 25: 适配插件：骨架和端口、成员存储、注册和离开、`agent.adapter` 的分派

Status: resolved
Blocked by: 13, 15, 16

## 做成什么

`claude-code` 适配插件的骨架，和“谁持有会话”这一层里注册、离开、存储的部分（决策票 01、03）。每 2 秒的检查、`setup()` 里报什么、宿主接缝那一条是票 40；命令、长轮询是票 26；事件是票 27。做完之后：

- `packages/bridge/src/plugins/claude-code/` 导出 `createClaudeCode(input, ports)`，`index.ts` 的工厂用真端口调它（规格 §7.2“适配插件的结构和测试”）。`index.ts` 导出的 `plugin` 声明 `sections: ['claude']`（读 `claude` 段：`config_dirs`、票 16 加的 `command`；规格 §5.2“加载器”、§16.2）。五个端口的类型都在这里定好（读进程启动时刻、读进程记录、执行 `claude`、读任务状态、跟随转录）；前两个接票 14 的真薄壳，后三个的真薄壳由票 30、31 接进 `index.ts`，本票不写空的真端口。时钟、日志、存储用工厂给的。
- 定下插件目录的分法，让后面的票各加自己的文件、只在挂载处加几行：比如端点各一个文件、`plugin.ts` 只管 `setup()`、`dispose()` 和挂载。分法写在 `plugin.ts` 开头。测试的“世界”（照 `test/feishu-world.ts`：假端口、假时钟、真核心、工厂给的存储）也在本票建好，后面的票往里加。
- 处理函数全挂在 `root` 上（规格 §7.2“处理函数挂在哪”）。本票的端点：`/hello`（不进事务）、注册（`POST /sessions`）、离开；注册在一个 `transaction(fn)` 里走 `Members`、`sessions.upsert`、`setLiveness`、存成员，提交之后才回答；查不到进程回 `unverified`（规格 §7.2“状态库”的“事务”、§7.2“进程在不在”）。注册里的 `unfinished` 对账、快照是票 26、27 的事。
- `agent.adapter` 的处理函数挂在 `root` 上、键是 `claude-code`（宿主只认 `root` 上的，`src/host/adapters.ts`），按请求的 `op` 分派到各自的函数：本票建好分派处和它的测试，各 `op` 由后面的票加（`listableChanged` 票 26、`cancel` 票 28、`classify` 票 29、`spawn`、`resume` 票 30）；还没有函数的 `op` 当没有回答（规格 §5.4 `agent.adapter` 一行、§6.2；核心对“没有处理函数回答”各有处置）。
- 存储：整份一个键 `members`（`MembersStore`），每一代在 `setup()` 里用 `Members.restored` 重建，事务抛错就从存储重建；`CLAUDE_CONFIG_DIR` 的原值和工作目录按会话一个键，会话被遗忘（`session.forgotten`）时一起删（规格 §7.2“状态库”的“形状”）。

## 依据

- 规格 §7.2“谁持有会话”里注册、离开、存储的部分、“顺序”、“状态库”、“适配插件的结构和测试”；§5.2“加载器”“工厂收到的东西”、“规则 14 的顺序”；§5.4 `agent.adapter`；§6.2；§16.2 `claude` 段；§9.6（遗忘）。
- 协议规则 1、2、10、11、12、16、17（`packages/mod/src/protocol.ts`）。
- `docs/plan.md` M6 第 1 条第 1–4 点。
- 决策票 01、03。实测 `docs/research/m6-adapter-endpoint.md`。

## 在哪里测

适配插件的逻辑（brief 第 1 处）：构造函数换上假的读进程、读记录，假时钟，工厂给的存储。成员的各种：注册被接受、`unverified`、被更新的实例取代、离开；存储修剪；事务抛错后从存储重建；遗忘删按会话的键；换代时重建。`agent.adapter`：分派到已加的 `op`，还没加的当没有回答；挂在 `root`、键是 `claude-code`，从“启动桥接程序”的入口装上时宿主认得它（`plugin` 的 `sections` 是 `['claude']`，配置的 `claude` 段交到工厂）。

## 验收

- [x] `createClaudeCode(input, ports)` 和工厂在，`sections: ['claude']`；读进程、读记录接真薄壳；插件目录的分法写在 `plugin.ts` 开头。
- [x] 注册、离开、`/hello` 的处理函数挂在 `root`，同步部分包在一个事务里，提交后才回答，有测试。
- [x] `agent.adapter` 的分派处在、有测试。
- [x] 成员存一个键、按会话的键、遗忘时删、换代重建、事务抛错重建，各有测试。
- [x] 规格 §7.2 本票做的几段写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 每 2 秒的检查、三种 `liveness`、`setup()` 里报什么、6 秒后报其余、宿主接缝那一条：票 40。
- 长轮询、`start`、`done`、对账、持有者答不答：票 26。事件、`/terminal-command`：票 27。
- 执行 `claude`、读任务状态、跟随转录的真薄壳：票 30、31。
- 换会话时调 `sessions.moved`：票 33。

## 碰同一批文件

本票建的 `plugin.ts`、`index.ts`、注册的处理函数、`agent.adapter` 的分派处、测试世界，票 26–33、40 都会加东西（票 40、26、27、33 排在后面；票 29、30、31 可能和票 40、26 并行，各加自己的文件，挂载处、分派处的几行合并时留意）。`members.ts`（票 15 在前，票 26、33 在后）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试、票 15 搬过来的契约测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-18，实现（分支 `worktree-agent-aacc0c180e0525da8`）：

- 做了什么：`packages/bridge/src/plugins/claude-code/` 加 `index.ts`（工厂，接 `processStart`、`recordedSession`、`recordedOn` 三个真薄壳，`sections: ['claude']`）、`plugin.ts`（`createClaudeCode`、端口类型、`setup()` 和挂载，开头写明目录的分法）、`generation.ts`（一代共用的 `Generation`：`Members.restored` 重建、`change(fn)` 在核心事务里改成员并存整份 `members`、抛错从存储重建；按会话的键）、`hello.ts`、`register.ts`、`leave.ts`、`adapter.ts`（`agent.adapter` 按 `op` 查 `OPS`，现在是空表）。测试世界 `packages/bridge/test/claude-code-world.ts`，夹具根目录 `test/fixtures/claude-code-plugins/`（`claude-code` 用 `test/fixtures/machine.ts` 的假进程表和假记录；`reach` 把核心的服务交给测试，`test/fixtures/reached.ts`）；测试 `test/claude-code-plugin.test.ts` 19 个，测试名写进规格 §7.2“适配插件的结构和测试”“处理函数挂在哪”“形状”“事务”和 §5.4 `agent.adapter` 一行。
- 本票替票里没定的事定了（都写进规格，标 [设计]）：
  1. 端口类型放在 `plugin.ts`，不另放 `ports.ts`：只有类型的文件不被测试加载，覆盖率门槛过不了（实测：`coverage: src/plugins/claude-code/ports.ts: not loaded by any test`）。
  2. 读记录的端口 `Records` 是 `sessionOf`、`on` 两个函数属性，`on` 多收 `startOf`，真薄壳原样传进去，没有只为接线、本票又调不到的函数。执行 `claude`、读任务状态、跟随转录三个端口的类型定在 `plugin.ts`，在 `ClaudeCodePorts` 里暂为可选，票 30、31 接上真薄壳时改成必给。
  3. 按会话的键是 `session:<会话 ID>`，存 `{ configDirEnv, cwd }`，值变了才写；`session.forgotten` 只删它，成员照旧随进程结束、换会话去掉。
  4. 注册里 `delivery.lost`（被取代的实例）放在 `setLiveness` 之后，票 33 在两者之间插 `sessions.moved` 即可。
  5. 核心收到的登记：`name` 为空、`capabilities` 为空列表、不带启动凭据，后台会话只报 `kind: 'bg'`；凭据和会话名归票 30。注册被接受就报 `attached`；离开后 `liveness` 怎么变归票 40。
- 因为 `src/plugins/claude-code/` 有了 `index.ts`，从 `src/plugins/` 起的桥接程序从此装上 `claude-code`：`test/acceptance-run.ts`（自测的插件清单）、`test/feishu-cc.test.ts`（`status` 的插件清单、多一行 `core.adapter-changed` 日志）、`test/feishu-wake.test.ts`（插件清单）改了期望，票里没点这三个文件。
- 证明：`npm run check` 通过。另在门槛外手动做了 14 个变异（去掉重建、存整份、删按会话的键、“值变了才写”的一半、`restored`、`ended` 调 `lost`、存储里的 `holder`、被取代时的 `lost`、`setLiveness`、`credit`、查进程、离开的 `lost`、`/hello` 的读、没有持有者的 `standby`），先有两个活下来（`ended` 调 `lost`、`credit`），补了两个测试后全被杀掉。mutator 没跑（主会话在集成分支上跑）。
- 没测的：读记录的两个真薄壳接进了 `index.ts`，但本票没有处理函数调到它们（`Members.hasPresent` 和每 2 秒的检查归票 40），行为由票 40 测；后台会话的启动凭据、会话名（票 30）；没跑真的 Claude Code（本票不需要）。
