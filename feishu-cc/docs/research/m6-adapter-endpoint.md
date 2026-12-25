# M6 适配插件的会话端点：读进程、读记录、存储、挂上时刻的实测

2026-12-18，为 M6 决策票 01、03、04（`docs/tickets/m6-claude-code/issues/`）量的。本机 macOS（Darwin 27.2.0，Apple 芯片），Node v26.13.0，机器正被使用，全部在 `nice -n 15` 下跑；数字随负载变，只看量级。原型是一次性的，放在会话临时目录，不进仓库。没有跑 Claude Code 会话。

## 1. 读进程启动时刻的三种办法

规则 17（`packages/mod/src/protocol.ts`）允许 macOS 用 `kern.proc.pid` 或 `ps -o lstart=`。参考桥接程序用 `spawnSync` 跑 `ps`（`packages/mod/e2e/bridge.ts` 的 `processStart`）。

**`kern.proc.pid` 经 `node:ffi`**：Node 26 带实验性的 `node:ffi`（`@types/node` 的 `ffi.d.ts` 标 `@since v26.1.0`），不加命令行开关就能 `import`，第一次用时在 stderr 打一行 `ExperimentalWarning`。`dlopen(null, { sysctl: … })` 取进程映像里的 `sysctl`，名字 `[CTL_KERN=1, KERN_PROC=14, KERN_PROC_PID=1, pid]`，缓冲区 648 字节（`struct kinfo_proc`）。读法：偏移 0 的 `int64` 是启动时刻的秒（`p_starttime.tv_sec`），偏移 36 的一个字节是 `p_stat`，偏移 40 的 `int32` 是进程号。

| 量的 | 结果 |
|---|---|
| 读一个进程 | 中位 0.013 ms，p95 0.030 ms，最大 0.315 ms（2000 次） |
| 读 20 个进程 | 中位 0.25 ms，p95 0.37 ms（500 轮） |
| 秒数按 `ps -o lstart=` 的样子（UTC、C 区域设置，`%a %b %e %T %Y`，日不足两位前面补空格）写成文本，和 `TZ=UTC LC_ALL=C ps -A -o pid=,stat=,lstart=` 逐个比 | 1160 个进程 1160 个相同，0 个不同（另 1 个在两次读之间退出） |
| 单数日的补位 | 自写的格式和 `date -u '+%a %b %e %T %Y'`（C 区域设置）都是 `Sat Dec  5 08:00:00 2026` |
| 没有这个进程号（-5、2147483647） | 返回 0，`len` 为 0 |
| 僵尸进程（`sh -c '/usr/bin/true & exec /bin/sleep 3'` 留下的子进程，`ps` 的 `stat` 是 `ZN`） | `p_stat` 为 5（`SZOMB`）；同一个进程 `kill(pid, 0)` 不报错 |
| 别的用户的进程（进程号 1） | `sysctl` 照常读到；`kill(1, 0)` 是 `EPERM` |
| 缓冲区给小了（100 字节） | 返回 -1：出错的分支在测试里调得到 |

Claude Code 自己的记录 `<配置目录>/sessions/<进程号>.json` 的 `procStart` 正是这种文本：本机一份记录是 `Fri Dec 18 07:25:44 2026`，对同一进程号跑 `TZ=UTC LC_ALL=C ps -o lstart=` 得到同样的文本。

**`ps` 子进程**（`TZ=UTC`、`LC_ALL=C`）：

| 量的 | 结果 |
|---|---|
| `spawnSync` 读一个进程（这段时间整个事件循环停着） | 中位 3.3 ms，p95 4.4 ms，最大 21 ms |
| 异步 `execFile` 读一个进程 | 中位 2.6 ms，p95 3.1 ms；事件循环最长多停约 1.3 ms |
| 异步一次读 20 个进程号（`-p a,b,…`） | 中位 22 ms，p95 92 ms，最大 217 ms |
| 异步读全部（`-A`，约 1150 个进程） | 中位 25 ms，p95 28 ms |
| 一次读的进程号里有一个不存在 | 退出码 0，只少一行：批量读时不能靠退出码判断，要按进程号列对 |

所以：`sysctl` 比异步 `ps` 快约 200 倍，而且是同步的，不需要“先异步读、再进事务”。

## 2. 读 Claude Code 的进程记录

同步地 `readdirSync` 两个配置目录的 `sessions/`、`readFileSync` 加 `JSON.parse` 每个 `<进程号>.json`（本机共 7 份）：整遍中位 0.25 ms，p95 0.44 ms，最大 1.7 ms（500 遍）。

## 3. 成员整份存一个键的代价

照 `packages/bridge/src/core/plugin-store.ts` 的 `PluginStore` 的 SQL（每次调用都 `prepare`），在 WAL 的 `node:sqlite` 上一个事务里读出整份、改一处、写回、提交：

| 整份的大小 | 中位 | p95 | 最大 |
|---|---|---|---|
| 10 个会话 × 2 个成员，7.6 KB | 0.041 ms | 0.063 ms | 0.69 ms |
| 50 个会话 × 3 个成员，53 KB | 0.107 ms | 0.150 ms | 0.92 ms |

## 4. 处理函数什么时候挂上，`current` 什么时候兑现

经“启动桥接程序”（`packages/bridge/src/host/bridge.ts` 的 `startBridge`）起真的宿主和核心，插件根目录指到临时目录里的一个探针插件：读 `claude` 段、挂 `/sessions/{id}/poll`（当场回答自己是第几个对象）、`setup()` 里等 50 ms、记下工厂、`setup()` 开始和结束、`current` 兑现、处理函数第一次被调的时刻。客户端从调 `startBridge` 起不停地经 socket 发轮询（共 150297 个，第一个 200 之后没有一个不是 200）；500 ms 后改 `claude.config_dirs` 触发换代。从调 `startBridge` 算起：

| 时刻 | 启动（第 1 个对象） | 换代（第 2 个对象） |
|---|---|---|
| 工厂 | 44.3 ms | 810.5 ms |
| `setup()` 开始 | 44.8 ms | 810.7 ms |
| `setup()` 结束 | 94.0 ms | 860.0 ms |
| `current` 兑现 | 94.7 ms | 860.5 ms |
| 处理函数第一次被调 | 100.5 ms | 860.9 ms |

- 启动时 `current` 比端点真正能用早约 6 ms：宿主装完插件之后还要做核心的恢复（`Core.recover`）、写管理令牌，才开始监听 socket（`startBridge` 的顺序）。这次状态库是空的；排着的消息多时恢复更久。
- 换代时 `current` 兑现后 0.4 ms 新对象就接到请求，提交之后到的请求都进了新对象。
- `setup()` 开始比处理函数挂上早整个 `setup()` 的时长（这里 50 ms）。

没量的：故障边界 60 秒后重试（同一个对象再 `enable`，`current` 早已兑现）；停工状态转正常。

## 5. mod 的退避

读代码（`packages/mod/src/backoff.ts` 的 `backoffDelay`、`packages/mod/src/link.ts` 的 `Link.failed` 和 `registerOnce`）：失败一轮后等 1、2、4、5 秒，封顶 5 秒（`CAP_MS`，没有从 `protocol.ts` 导出）；等完先 `POST /hello`，再 `POST /sessions`。所以端点挂上之后，退避到顶的 mod 最晚在 5 秒加两次往返之后注册到。
