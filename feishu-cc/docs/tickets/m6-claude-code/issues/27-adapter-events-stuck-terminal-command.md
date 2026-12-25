# 27: 适配插件：事件翻成核心动作、`used`、卡住的命令、`/terminal-command`

Status: resolved
Blocked by: 23, 26

## 做成什么

mod 上报的事情怎么到核心（决策票 04、02、08、11）。做完之后：

- 事件（`POST /sessions/{id}/events`）照规格 §7.2“事件翻成核心动作”的表：内存里按会话记当前回合（`turnId`、`promptId`），注册带来的快照给初值、快照本身调一次 `setState`；`turn.complete` 的 `reason` 为 `aborted` 才翻成 `interrupted: true`；交接中不应用任何事件；`used` 走 `Members.used`、回答带采纳的值；`session.end` 不做。
- `text` 事件翻成 `committed: false` 的 `message_chunk`，`content` 为 `{ role: 'assistant', text, turnId }`、`uuid` 空串，`promptId` 按记着的 `turnId → promptId` 换、查不到就丢（规格 §6.1“M6 交出的那一层”最后一点）。
- 卡住的命令：按轮询的 `running` 计时（从答 `execute` 起），送达满 1 分钟、斜杠命令满 5 分钟仍在 `running` 里就调 `delivery.stuck`，每条一次；重启后从第一次在 `running` 里看到它重算（规格 §4.4“M6 加的行”的“终端还没执行完上一条”，§7.2 先确认后执行第 10 条）。
- `/terminal-command`：请求到达那一刻同步地把 `{ sessionId, args }` 原样交给 `inbound.terminalCommand`，不进事务；处理了原样回，没有处理时在 `root` 上现取 `command.terminal` 的键列出（M6 一个都没有，回“飞书：这一版桥接程序还没有 /feishu 的子命令”），出错时回“原因记在桥接程序的日志里”；处理函数一兑现就答，8 秒还没兑现先回“还在处理”（兜底，不是时限）。等待不在事务里、不挡同一实例后到的请求：规则 14 的顺序只约束处理之前的异步步骤，这里交出就是处理；规则 14 的“当场答”由 `command.terminal` 的处理函数当场回一行来守，M7 写子命令时照此（规格 §4.3“票 38 的实现”的“终端里的 `/feishu`”、§7.2“状态库”的“事务”、§9.5）。

## 依据

- 规格 §7.2“事件翻成核心动作”及表下两段；§6.1“M6 交出的那一层”；§4.4“M6 加的行”的“终端还没执行完上一条”；§7.2 先确认后执行第 10 条；§4.3“票 38 的实现”的“终端里的 `/feishu`”；§9.5。
- 协议规则 1、3、6、13、14、15。
- `docs/plan.md` M6 第 1 条第 7、9、12 点，第 4 条第 4 点。
- 决策票 02（`reason` 的取值）、04 第 5 项、08 第 4 项、11 第 1 项。

## 在哪里测

适配插件的逻辑（brief 第 1 处）：

- 事件表逐行一条（`activity`、`turn.start`、`turn.complete` 是不是当前回合、`aborted`/`answer`/`error` 三种 `reason`、`session.end`、`used`、`text`）；快照给初值并调一次 `setState`；交接中的事件不应用；同一事件来两次不多发事件。
- `text`：换得到 `promptId` 时交出 `committed: false` 的更新，换不到时丢掉。
- 卡住：假时钟走过 1 分钟（送达）、5 分钟（斜杠命令）各调一次 `stuck`、不重复；不到时不调；重启后从第一次看到重算。
- `/terminal-command`：处理了、没有处理（没有键、参数为空、第一个词不在键里）、出错、8 秒还没回，各一条；回的那一行都以“飞书：”开头；处理函数挂着（8 秒没兑现）时，同一实例随后的 `start` 照常当场答、不等它。

## 验收

- [x] 事件表每行、快照、交接中不应用，各有测试。
- [x] `text` 翻成 `committed: false` 的更新，有测试。
- [x] 1 分钟、5 分钟的 `stuck` 各有测试，每条命令一次。
- [x] `/terminal-command` 的四种回答各有测试。
- [x] `/terminal-command` 的等待不在事务里、不挡同一实例后到的请求，有测试。
- [x] 规格 §7.2 事件表、§4.3“终端里的 `/feishu`”写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `abort` 在 `done`、`unfinished` 里的处理，回合结束后丢掉 abort：票 28（它用本票记的当前回合）。
- 转录的跟随和交出：票 31。
- `/feishu` 的子命令本身：M7 的 `takeover`。

## 碰同一批文件

票 25 建的注册处理函数（快照）、`plugin.ts` 挂载、测试世界；票 26 的轮询（`running`）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试、契约测试的参考一边照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-19，实现（分支 `worktree-agent-a1beb7b3967f7ac7f`）：

- 做了什么：`packages/bridge/src/plugins/claude-code/` 加 `events.ts`（处理函数 `events`，这一代的 `Events`：按实例记已取的最大 `seq`，按会话记当前回合和活动；注册的快照、事件表、`used`、`text`）、`stuck.ts`（`Stuck`：从答 `execute` 或第一次在 `running` 里看到起计时，1 分钟、5 分钟各判一次，每个轮询到来时也判）、`terminal.ts`（处理函数 `terminalCommand`，`STILL_WORKING_MS` 为 8000）。共享文件只动了几行：`generation.ts`（`DEPS` 加 `inbound`，字段 `events`、`stuck`）、`plugin.ts`（挂 `/sessions/{id}/events`、`/terminal-command`，`dispose` 停 `stuck`，开头的目录说明）、`register.ts`（`join` 之后一行 `generation.events.registered(read, joined.holds)`）、`start.ts`（答 `execute` 后一行）、`poll.ts`（`poll` 里一行 `stuck.polled`）。测试 `test/claude-code-events.test.ts` 8 个、`claude-code-stuck.test.ts` 5 个、`claude-code-terminal.test.ts` 6 个；另一个插件根目录 `test/fixtures/claude-code-heard-plugins/`（夹具 `heard`：记 `session.state`、`turn.completed`、`inbound.stuck`，在 `command.terminal` 上挂 `on`、`off`），记录在 `test/fixtures/session-heard.ts`，只有本票的测试装它。测试名写进规格 §7.2“事件翻成核心动作”、§4.3“终端里的 `/feishu`”、§4.4“终端还没执行完上一条”、§6.1“M6 交出的那一层”。
- 本票替票里没定的事定了（都写进规格，标 [设计]）：
  1. 已取的最大 `seq` 按实例记在内存，每次被接受的注册（`holder`、`standby`）都抬到注册的 `seq`；快照只在注册被答 `holder` 时应用。
  2. “交接中不应用”不另判：事件只在 `Members.holderOf(会话)` 正是发来的实例时应用，交接中和重启后重新注册之前它为空。
  3. `text` 只换当前回合的 `promptId`，不另记 `turnId → promptId` 的表（事件按 `seq` 顺序应用）。
  4. 卡住的命令：种类和还在不在等终端从核心的 `delivery.queue` 读（命令 ID 照规则 8 拼成 `<键>~<尝试号>` 比对）；调过 `stuck` 就忘掉，之后的轮询还列着它就重新计时、到点再调，核心按命令只广播一次。
  5. `/feishu` 的子命令列表用“、”隔开；8 秒之后才兑现的那一行记 info 日志 `claude-code.terminal-command-late`（会话、子命令、那一行）。
- 给票 28：当前回合在 `Events` 的私有 `live`（按会话，`{ instanceId, activity, turn: { turnId, promptId } }`）。本票没加读它的方法：没有调用方，覆盖率门槛不过（实测：`coverage: src/plugins/claude-code/events.ts Events.running: never called by the tests`），票 28 加。
- 改了已有测试：`claude-code-plugin.test.ts` 的依赖清单加 `inbound`（测试名跟着改）、挂载清单多两个端点。
- 证明：`npm run check` 通过。先写的测试，接上之前按预期失败（端点 404、快照没有 `setState`、`stuck` 没调）。门槛外手动做了 45 个变异，活下来 6 个，都处理了：`row.state === 'submitting'`、`judge` 里查不到条目就返回两处是等价的，删掉或改写；`args.trim()`、`stop()` 里的取消、`forget` 里的取消和删除补了断言（前导空格、挂着的定时器数），再跑都被杀掉。另有 `waitingFor` 的条件、`?? adopted` 两处读代码看出是等价的，先改写了。mutator 没跑（主会话在集成分支上跑）。
- 没测的：`inbound.terminalCommand` 经内核门面被拒（内核故障）时，处理函数抛错、宿主回 500，没构造；按实例记的 `seq` 和最近一次 `running` 不随实例消失清掉（每个实例一个数、一个集合，只占内存）；没跑真的 Claude Code（本票不需要）。
