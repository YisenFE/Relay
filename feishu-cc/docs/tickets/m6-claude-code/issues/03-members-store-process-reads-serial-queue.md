# 03: 成员、持有者、配置目录在插件存储里什么形状；成员逻辑怎么放进核心的事务；读进程表怎么不阻塞请求；按实例串行的队列；装过 mod 的配置目录从哪来

Type: grilling
Status: resolved
Blocked by: 01

## Question

1. **存储的形状**：规则 18 要存的是成员（进程、配置目录、最新实例和它的 `loadSeq`、`usedAt`、已采纳的 `useSeq`、是否已离开）、注册时报过的配置目录、持有者。插件存储是按键的 `get`、`set`、`delete`、`list`（`docs/spec.md` §5.2“工厂收到的东西”的 `store`）。按会话一个键、按进程一个键、整份一个键，还是别的；`members.ts` 的 `MembersStore`（`places`、`newest`、`configDirs`）照搬不照搬。
2. **事务**：每个端点的处理在一个 `transaction(fn)` 里同时改插件存储和核心（`delivery.confirm`、`reconcile`、`lost`、`sessions.upsert`、`setLiveness`……），提交之后才回答 mod。哪些处理不用事务；放手信号、`listableChanged` 唤醒挂着的长轮询时读的是提交后的状态。
3. **读进程表不阻塞**：规则 17 要读每个成员进程的启动时刻，注册时读一次（读不到回 `unverified`），持有者和选中的成员每 2 秒（`LIVENESS_CHECK_MS`），换人之前读候选。`transaction(fn)` 是同步的，读进程是子进程或系统调用。(a) 先异步读、再进事务；(b) 后台每 2 秒批量读一次（一个 `ps` 带全部进程号）、成员逻辑同步读缓存，注册时对新进程号单独读；(c) 别的。“读失败就维持上次的判断”放在哪一层。
4. **读进程启动时刻的函数**：macOS 用 `ps -o lstart=` 加 `TZ=UTC`、`LC_ALL=C` 按文本比，还是 `kern.proc.pid`（Node 没有现成的接口 [推断]）；僵尸进程算已结束（参考桥接程序的 `processStart` 读 `stat=` 判断）；`kill(pid, 0)` 得 `EPERM` 算在跑。参考桥接程序的那份要不要就是这一份（票 01 第 4 项）。
5. **按实例串行的队列**：第 3 项选了“先异步读、再处理”时，同一实例的请求会乱序（`docs/research/host-prototype-routes-faults.md` R3：约 90/200），规则 14 要按到达顺序处理。队列按什么分（请求体里的 `instanceId`；注册之前还没有实例的怎么算）；所有端点都进队列，还是只有第一步是异步的那几个。**换代时**：旧一代队列里还没处理的请求和新一代收到的同一实例的后一个请求，谁先；放手信号只答挂着的长轮询，不管排着的注册和 `start`。
6. **装过 mod 的配置目录从哪来**：规则 1、18 要扫“安装时装过 mod 的”和“注册时报过的”两类配置目录的 `sessions/*.json`，前者在安装配置 `install.json` 里、不进状态库（`docs/spec.md` §3.3、§7.2“在场”）。适配插件怎么拿到它。
7. **每 2 秒查一次的范围**：规则 1“while messages are queued, check every LIVENESS_CHECK_MS”：适配插件怎么知道哪些会话有话在排（读核心的 `delivery.queue`，还是核心告诉它），定时器在 `root` 上一个还是每个会话一个。

需要用户定：否。成员和持有者的产品规则用户 2026-12-06 定过（需求 §7 同日“同一个会话被两个终端打开时桥接程序的四条策略”），这里只定怎么存、怎么读。

## 为什么还没定

- `docs/plan.md` M6 第 1 条“从 M4 接过来、在这里定的”：成员、注册时报过的配置目录、谁持有会话存在 `claude-code` 的插件存储里，“形状在这里定”；成员逻辑跑在核心的 `transaction(fn)` 里，读进程不阻塞请求（规则 17）；读进程启动时刻的函数“整个在这里做”；按实例串行的请求队列归适配插件。`docs/spec.md` §4.2“不在核心表里的”、§7.2“状态库”同。
- 规则 17（`packages/mod/src/protocol.ts`）：“a real bridge reads them without blocking its requests”；`packages/mod/e2e/members.ts` 的 `MembersPorts.startOf` 是同步的，参考桥接程序的 `processStart`（`packages/mod/e2e/bridge.ts`）用 `spawnSync`。`docs/plan.md` M6 状态里“mod 合并后再议”的一条就是“不阻塞地读进程表”。
- `docs/spec.md` §5.2“本机接口”的“规则 14 的顺序”：宿主按请求体读完的先后调处理函数，中间不插异步步骤 [已测试]；处理函数自己第一步是异步的时会乱序，按实例串行能降到 0、中位延迟多约 5 毫秒 [已测试]（原型乙 R3，用随机延时模拟，没有真读进程表）。
- `docs/spec.md` §5.2“本机接口”的“放手信号什么时候触发”：换代提交后挂着的轮询由旧版立刻作答，之后的请求进新版。没说旧版还在异步步骤里的请求。
- `packages/bridge/src/host/install-file.ts` 的 `InstallFile.token`：宿主只从 `install.json` 读令牌；`packages/bridge/src/host/contract.ts` 的 `FactoryInput` 里没有安装配置。
- `docs/spec.md` §7.2“谁持有会话”：macOS 用 `kern.proc.pid` 或 `ps -o lstart=`；§3.4“只有一个”：单实例锁不再用读进程启动时刻，它整个归 M6。

## 已知的选项

- **形状**：(a) 按会话一个键（成员列表和持有者），按进程一个键（最新实例和 `loadSeq`），配置目录一个键：一次注册只改两三个键；(b) 整份一个键：读写最简单，每次改都重写整份，会话多了变大 [推断]。
- **读进程**：(a) 先读再进事务，每个注册多一次子进程，规则 14 靠第 5 项的队列；(b) 缓存加批量读：请求的处理同步、不必排队（注册的新进程号仍要先读），缓存最多旧 2 秒，进程刚退出的那 2 秒里判断落后 [推断]；`ps` 一次读多个进程号的开销没量过。
- **换代时的顺序**：(a) 队列做成跨代的资源（M5 的 `feishu` 插件去掉了收养，见 M5 票 06 的更正）；(b) 新一代处理某实例的请求之前等旧一代把这个实例排着的处理完；(c) 接受，写进已知限制，靠 mod 的重试和规则 5 兜底：越过去的 `start` 只是先回 `void` [推断，要对着规则 5、7 核一遍]。
- **装过的配置目录**：(a) 宿主读 `install.json` 时一并交出（工厂多一个端口或 `InstallFile` 多一个读法）；(b) 适配插件自己读这个文件：要知道桥接程序的配置目录（§3.3），和宿主各读一份；(c) 放进配置 `claude.config_dirs`：那是“装 mod 的和新开会话用的”，和 `install.json` 不一致时 doctor 会指出（§3.5），两者本来就可能不同。

## 建议（待主会话定）

第 3、5 项的前提是读进程表要异步，这个前提不成立。macOS 上 `sysctl` 的 `kern.proc.pid` 经 Node 26 自带的 `node:ffi` 同步可读，一次 0.013 ms；异步 `ps` 读一个进程要 2.6 ms，一次读 20 个进程号中位 22 ms、最大 217 ms（`docs/research/m6-adapter-endpoint.md` §1）。读记录同步整遍 0.25 ms（研究 §2）。所以成员逻辑可以整个同步地跑在事务里，不需要队列。

1. **形状：整份一个键 `members`，存 `MembersStore`（`places`、`newest`、`configDirs`）。**
   - 去掉什么：没有成员、也没有持有者的会话去掉；不再是任何会话成员的进程也去掉（`members.ts` 的 `Members.store` 现在两样都不去）。
   - 内存里：每一代在 `setup()` 里用 `Members.restored` 建一份。每个改了成员的事务在结尾 `store.set('members', members.store())`；事务抛错就从存储重建。
   - 不进存储的：每个实例取到的最大事件序号、当前回合、挂着的轮询、`replaced` 集合。它们随重新注册补回来：每一代都把存储里的持有者当“选中”（规则 18 重启的语义），持有者下一次轮询得 `register`。
   - 为什么：整份读、改、写、提交，7.6 KB 中位 0.041 ms，53 KB 中位 0.107 ms（研究 §3），按会话分键省不出看得见的东西。一份进出，和 `Members.restored`、`Members.store` 一一对应。
   - 代价：插件每换一代，持有者要重新注册一次。规则 4 说 mod 隔约 1 秒再轮询，所以这段时间话不列出 [推断]。正式运行里只有改 `claude` 段才换代（`src/host/driver.ts` 的 `Driver.moves`）。

2. **事务：每个端点处理函数的同步部分整个包在一个 `transaction(fn)` 里，提交之后才回答、才唤醒挂着的轮询。**
   - 轮询也要包：它进来那一下要判身份，挂着时每次重查也要判；判身份会顺带重定持有者，查到进程没了的成员要去掉，并调 `delivery.lost`（`members.ts` 的 `settle`、`dropEnded`），这是写。
   - 不用事务的：`/hello`；`/terminal-command`，它只调核心的 `inbound.terminalCommand`。
   - 放手信号到时：用内存里这一代的成员答，不读存储。
   - 写到：spec §7.2“状态库”一段末尾。

3. **读进程：注册时、换人前、定时检查时，都在事务里当场同步读。**
   - “读失败维持上次的判断”：留在 `Members.dropEnded`，读不了就是 `UNREADABLE`。
   - 代价：`node:ffi` 是实验性的。进程第一次用时 stderr 打一行 `ExperimentalWarning`；以后的 Node 版本可能改它的接口，门槛里那条读自己进程号的测试会在升级 Node 时先失败。
   - 退路：真不能用了，换成每 2 秒异步 `ps -A` 一次填缓存（25 ms），端口照样是同步的，成员代码不动，但第 5 项的问题会回来。
   - 写到：spec §7.2“谁持有会话”“进程在不在”，标 [已测试] 并指向研究 §1；§20 加一条已知限制：依赖实验性的 `node:ffi`。

4. **读进程启动时刻的函数：macOS 用 `sysctl`。**
   - 读法：把 `p_starttime` 的秒按 `ps -o lstart=` 的样子写成 UTC 文本。本机 1160 个进程和 `ps` 逐个比，全部相同（研究 §1）。这样它就能直接和 Claude Code 记录里的 `procStart` 比。
   - 判断：`p_stat` 为 5 是僵尸，算已结束；返回长度为 0 是没有这个进程；返回 -1 是读不了。
   - Linux：照旧同步读 `/proc/<pid>/stat`（现在的 `linuxStart`）。
   - `kill(pid, 0)` 的 `EPERM`：这条路用不上，`sysctl` 读得到别的用户的进程（进程号 1 实测）。不改协议，规则 17 本来就允许 `kern.proc.pid`。
   - 参考桥接程序的那份就用这一份（票 01 第 4 项），它的 `spawnSync` 一并去掉。

5. **按实例串行的队列：不要。**
   - 为什么：原型乙 R3 的乱序来自处理函数第一步是异步的，而那是用随机延时模拟的（`docs/research/host-prototype-routes-faults.md` R3）。处理函数全同步时，宿主按正文读完的顺序调，中间不让出（§5.2“规则 14 的顺序”[已测试]）。
   - 换代时：旧一代的处理函数同步跑完，下一个请求才可能进新一代，所以“旧一代队列里排着的”不存在。
   - 守法：实现上定一条规矩，处理函数在回答之前除了挂轮询不做任何异步的事；再加一条测试，同一实例的注册加 `start` 照 R3 流水线发 200 对。
   - 写到：spec §5.2“规则 14 的顺序”和 §7.2“顺序”里“这条队列归适配插件，M6 做”改成“不需要：读进程是同步的”；plan M6 第 1 条那一行，以及“mod 合并后再议”里“不阻塞地读进程表”一并了结。

6. **装过 mod 的配置目录：选 (a)，宿主交出来。**
   - 做法：`src/host/install-file.ts` 的 `InstallFile` 多读一个 `configDirs`（字符串数组），和 `token` 一样每次现读。`FactoryInput` 多一项，比如 `installed(): readonly string[]`。
   - 键名现在就定成 `configDirs`，不等 M7：M4 的测试已经往 `install.json` 里写这个键（`packages/bridge/test/endpoint.test.ts` 的 “install.json gives the mod token: …”）。
   - 为什么不选 (b)、(c)：(b) 要插件知道桥接程序的配置目录，`FactoryInput` 没有；(c) 规则 1 说的就是“装过 mod 的”，不是配置里列的。
   - 代价：宿主为一个插件多给一样东西，别的插件也拿得到。它和 `cacheDir` 同属“正式运行也要”的宿主给的东西，不违背 §8.9。
   - 写到：spec §3.3 `install.json` 一行（键名在 M6 定），§5.2“工厂收到的东西”。

7. **每 2 秒的检查：`root` 上一个定时器，每次查所有成员，按会话重算 `liveness`，变了才报。**
   - 做法：重算时，所有配置目录的记录扫一遍，一次就够全部会话用。
   - 不必知道哪些会话有话在排：全查的成本每次约是成员数乘 0.013 ms，加 0.25 ms（研究 §1、§2）。查的范围是规则 17 最低要求的超集，满足规则 1“有话在排时每 2 秒复查”。
   - 续接之前再查一次：在处理 `resume` 时同步查，归票 06。
   - 代价：一个一直在跑的定时器，每 2 秒不到 1 ms 的 CPU（就一般规模推断，没在门槛里测）。
   - 写到：spec §7.2“多久查一次”。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳，没有改动。理由就是建议里写的，主会话核对过证据（`docs/research/` 里对应的实测文件）。写进规格、计划和协议的去处按建议各条的“写到”，在 M6 的 to-spec 一步统一写，写完在这里补一行指向。

写到（2026-12-18，to-spec）：`docs/spec.md` §3.3 `install.json`、§4.2“不在核心表里的”、§5.2“工厂收到的东西”的 `installed()` 和“规则 14 的顺序”、§7.2“进程在不在”“多久查一次”“在场”“顺序”“状态库”（形状、事务）、§20 第 26 条；`docs/plan.md` M6 第 1、2（规则 17）、3 条和“状态”段。
