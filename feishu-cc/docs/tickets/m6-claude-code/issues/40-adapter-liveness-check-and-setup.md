# 40: 适配插件：每 2 秒的检查、三种 `liveness`、`setup()` 里报什么

Status: resolved
Blocked by: 25

## 做成什么

“谁持有会话”这一层里按进程判会话的部分（决策票 03、04）。票 25 建了骨架、注册、离开和存储；本票加定时的检查和启动时报什么。做完之后：

- 每 2 秒（`LIVENESS_CHECK_MS`）一个定时器，放在插件对象里，`setup()` 起、`dispose()` 停：查全部成员、扫 `installed()` 和注册时报过的配置目录的进程记录，按会话重算 `liveness`、变了才报；查到进程没了的成员去掉并调 `delivery.lost`（规格 §7.2“多久查一次”“在场”“会话的三种情况”）。检查写成一个函数、包在一个 `transaction(fn)` 里，续接之前（票 30）也调它。
- `setup()` 里只给存储里有合格成员的会话报 `attached`；工厂给的 `current` 兑现后等 mod 退避上限（票 13 导出的常量）加 1 秒，第一次检查把已知的会话（存储里的，加核心 `sessions.list()` 里属于这个 agent 的）各报一次，之后只报变了的（规格 §7.2“`setup()` 里报什么”）。对存着的持有者报 `handover` 是票 26 的。
- 宿主接缝：从“启动桥接程序”的入口带着存储起，真的适配插件在 `setup()` 里报出存储里有合格成员的 `attached`，其余会话 6 秒后才报（规格 §19“M6 的接缝”第 5 点；`docs/plan.md` M6 第 6 条“宿主接缝”的“真的适配插件补一条”）。

## 依据

- 规格 §7.2“谁持有会话”里“多久查一次”“在场”“会话的三种情况”“`setup()` 里报什么”；§5.2“工厂收到的东西”（`installed()`、`current`）；§3.4 socket 最后开那段的 6 秒；§4.3“票 36 的实现”的“没报上”。
- 协议规则 1、17、18（`packages/mod/src/protocol.ts`）。
- `docs/plan.md` M6 第 1 条第 5 点；第 6 条“宿主接缝”的“真的适配插件补一条”。
- 决策票 03、04。实测 `docs/research/m6-adapter-endpoint.md`。

## 在哪里测

- 适配插件的逻辑（brief 第 1 处），假端口、假时钟、真核心：每 2 秒查到进程结束、僵尸、读不了（维持上次的判断）、记录的 `procStart` 对不上；`attached`、`blocked`（关了 mod 的进程在场、没装 mod 的进程在记录里）、`detached` 各一条；值没变不报；`dispose()` 之后不再查。`setup()` 里只报有合格成员的 `attached`，`current` 兑现后 6 秒第一次检查把其余已知会话各报一次。
- 宿主接缝（brief 第 5 处）：从“启动桥接程序”的入口，带着存储起：`setup()` 里报出存储里有合格成员的 `attached`，其余会话 6 秒后才报；6 秒内没报的会话的话照“没报上”等着。

## 验收

- [x] 每 2 秒的检查和三种 `liveness`、值变了才报、查到进程没了调 `delivery.lost`，各有测试。
- [x] `setup()` 里报什么、6 秒后报其余，有测试；宿主接缝那一条过。
- [x] 规格 §7.2 本票做的几段写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 骨架、注册、离开、存储、`agent.adapter` 的分派：票 25。
- `silent`（10 秒没有轮询，由这个检查报）、`setup()` 对存着的持有者报 `handover`：票 26，用本票的检查。
- 续接前查一次进程、查到有进程时怎么答：票 30，用本票的检查。

## 碰同一批文件

票 25 建的 `plugin.ts`（`setup()`、`dispose()`）、测试世界；`test/wiring.test.ts` 和 `test/fixtures/wiring-plugins/`（票 16 也加用例）。票 26、30 在后，调本票的检查。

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

2026-12-18，实现（分支 `worktree-agent-a5376dc0c27341331`）：

- 做了什么：新文件 `packages/bridge/src/plugins/claude-code/liveness.ts`：`reportStored`（`setup()` 里给存储里有合格成员的会话报 `attached`）、`checkLiveness(generation, every)`（检查，一个 `transaction`：读全部成员的进程、去掉结束的并经 `delivery.lost` 告诉核心，一次读完 `installed()` 和注册时报过的配置目录的记录，按会话重算、变了才报，回各会话这次判出的 `liveness`，票 30 续接之前调它）、`LivenessTimer`（`current` 兑现后 `BACKOFF_CAP_MS` 加 1 秒第一次检查、全报，之后每 `LIVENESS_CHECK_MS`；这一代的 `dispose()` 停）。共享文件只动了几行：`plugin.ts` 的 `start()` 调 `reportStored`、起定时器、片段加 `dispose`；`generation.ts` 的 `GenerationParts` 加 `installed`；`index.ts` 接新的读记录薄壳。测试 `packages/bridge/test/claude-code-liveness.test.ts` 9 个，`claude-code-records.test.ts` 加 1 个；测试名写进规格 §7.2“多久查一次”“会话的三种情况”“`setup()` 里报什么”“适配插件的结构和测试”和 §19“M6 的接缝”。
- 本票替票里没定的事定了（都写进规格 §7.2，标 [设计]）：
  1. 读记录的端口从票 25 的 `Records.on(配置目录们, 会话 ID, startOf)` 改成 `Records.shown(配置目录们, startOf)`，回记录里有进程在跑的会话的集合；真薄壳是 `records.ts` 新的 `recordedSessions`，`recordedOn` 改成取它的结果（参考桥接程序照用，签名不变）。理由：规格说每 2 秒“所有配置目录的记录扫一遍，一次够全部会话用”，按会话问要每个会话把全部记录读一遍。
  2. 查的是存储里全部成员（核心遗忘了的会话上的也查，结束了的照样去掉）；报的只是核心 `sessions.list()` 里属于 `claude-code` 的会话：遗忘了的不报，别的 agent 的不碰。
  3. “变了才报”比的是核心里存着的 `Session.liveness`，不另记一份；注册报的 `attached` 自然算在内。
  4. 检查抛错：事务回滚，记日志 `claude-code.check-failed`（warn），2 秒后照常再查；抛错的是要全报的第一次时，下一次接着全报。不抛到定时器外面（那会让进程崩掉）。
- 测试世界 `test/claude-code-world.ts` 的 `Settings` 加了 `installed`（写 `install.json` 的 `configDirs`）和 `off`（关掉插件）；假机器 `test/fixtures/machine.ts` 加 `starts`（进程号被别的进程占了）和 `shown`。
- 给后面的票：世界的 `reload` 经 `polled` 断言假时钟上只有一个 2000 毫秒的定时器（配置文件的轮询）；检查的间隔也是 2000 毫秒，所以第一次检查（6 秒）之后再 `reload` 会断言失败。本票的测试都在 6 秒之前 `reload`；以后要在那之后改配置的测试得先改 `polled`。另外检查报 `detached` 时核心当场续接，现在 `resume` 还没有处理函数，话转 `failed`（`resume-failed`）：本票测试里有两处照这个写，票 30 接上续接后要跟着改。
- 证明：`npm run check` 通过。先写的测试，在不起检查、不报 `attached` 时按预期失败（7 个）；另在门槛外手动做了 13 个变异（不停定时器、去掉第一次全报、抛错后不再全报、不查遗忘会话的成员、不滤 agent、`blocked` 只看成员或只看记录、只扫安装的或只扫注册的配置目录、`setup()` 不报、不再排下一次、6 秒改 5 秒、`stop` 不取消），全被杀掉。mutator 没跑（主会话在集成分支上跑）。
- 没测的：“值没变不报”从核心外看不出差别（核心对没变、又不是第一次的报到什么都不做），没有能失败的测试，`every ||` 那半边的变异体应是等价的；升级被拒的那一代（`current` 永不兑现）不构造（`docs/plan.md` M4“以后再议”已定）；没跑真的 Claude Code（本票不需要）；Linux 上读记录不比 `procStart`，真端口那条测试在 Linux 上按“当作现行”断言，没在 Linux 上跑过。
