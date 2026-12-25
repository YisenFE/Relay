# 13: 桥接程序本身怎么运行：用哪个入口启动、怎么保证只有一个、残留的 socket 怎么处理、运行时怎么找到内核源码

Type: grilling
Blocked by: 02
Status: resolved

## Question

1. 桥接程序这个常驻进程由什么命令启动：`feishu-cc` 的一个子命令（叫什么），还是一个单独的入口脚本；LaunchAgent 执行的是哪一个；开发和测试时手动在前台跑用哪一个。
2. 同时只能有一个桥接程序：第二个启动时怎么发现并退出（pid 锁文件、试连 socket、`listen` 失败）；上一次异常退出留下的 socket 文件怎么处理。
3. 收到 SIGTERM 时按什么顺序收尾（停收新请求、关会话作用域、关内核、关状态库），有没有总时限。
4. 运行时怎么解析到内核的源码：内核的 `exports` 只在 `dreamux-source` 条件下指向 `src/*.ts`，否则指向没有构建的 `dist/`。启动入口和 LaunchAgent 怎么带上 `--conditions=dreamux-source`，还是借此给内核改包名和 `exports`。

## 为什么还没定

- `docs/spec.md` §3.5 的子命令表只有 `install`、`pair`、`uninstall`、`status`、`doctor`、`logs`，没有运行桥接程序本身的子命令；§3.4 只写“桥接程序 | launchd，用户级 LaunchAgent，`KeepAlive` | 以非 0 退出后由 launchd 拉起”。
- `docs/plan.md` M4 退出标准：“`feishu-cc status` 能经管理端点拿到状态”，前提是有一个在跑的桥接程序；M7 第 6 条：“桥接程序在前台运行，测试会话用 `--plugin-dir` 加载 mod”。
- `docs/spec.md` §3.3：socket 在 `~/.local/state/feishu-cc/run/bridge.sock`，目录 0700。没有写锁文件和残留 socket。参考桥接程序 `packages/mod/e2e/bridge.ts` 的 `ReferenceBridge.listen` 直接 `rmSync(this.socketPath, { force: true })` 再监听：真桥接程序照做的话，第二个实例会把第一个的 socket 删掉、抢走所有 mod。
- `docs/research/dreamux-next.md` §2.6：dreamux 的 admin.sock “用 `wx` 建 pid 锁”。
- `packages/kernel/docs/kernel-spec.md` §3.5、§3.6：`root.close()` 关闭内核，`settled()` “Use it in tests and at shutdown”。
- `docs/spec.md` §3.4：桥接程序重启时它拉起的后台会话照常运行，“LaunchAgent 不用设 `AbandonProcessGroup`”。
- `packages/kernel/package.json`：包名仍是 `@excitedjs/dreamux-kernel`，`exports["."]` 的 `dreamux-source` 条件指向 `./src/index.ts`，`import`、`default` 指向 `./dist/index.js`（只在打包测试时构建）。`CONTRIBUTING.md` “Importing another workspace” 只写了门槛里怎么带这个条件（`quality/gate.json` 的 `node`、tsconfig 的 `customConditions`），没写真正运行时。

## 已知的选项

- **入口**：`feishu-cc run`（或 `serve`、`daemon`）子命令，LaunchAgent 和手动都用它；或单独的 `bridge` 入口，`feishu-cc` 只做客户端命令。前者用户只记一个命令；后者命令行进程永远不建内核（dreamux 的做法，`docs/research/dreamux-next.md` §5.2 第 9 条）。
- **单实例**：启动时用独占方式建 pid 锁文件，锁里的进程还活着就退出；或先试连 socket，连得上就退出，连不上再删残留文件后监听。前者可靠但要处理陈旧锁；后者有竞态窗口。
- **导入条件**：入口脚本的 shebang 或 LaunchAgent 的 `ProgramArguments` 写上 `--conditions=dreamux-source`，命令行同理；或把内核的 `exports` 改成默认指向 `src/index.ts`（顺带换成 feishu-cc 自己的包名），所有地方都不用再带条件，门槛的配置也随之简化，代价是动内核包的元数据。
- **收尾**：停止 socket 接新连接、回答挂着的轮询，再 `root.close()`、`settled()`，最后关状态库，整体限时（比如 10 秒）后强退；或交给 launchd 的退出时限。

## Answer

定（2026-12-09，主会话）。实测依据：`docs/research/host-prototype-routes-faults.md` R5；导入条件一项在本会话实测。去处：`docs/spec.md` §3.3、§3.4、§3.5；`docs/plan.md` M4 第 5 条、M4 的“以后再议”。

1. **入口是 `feishu-cc run`**：在前台运行桥接程序，LaunchAgent 执行的也是它，开发和测试时手动跑也是它。命令行只在这个子命令里才导入桥接程序，`status`、`logs` 等不建内核。
2. **单实例锁是 `run/lock.db` 上一直持有的独占事务**：启动时对这个小库执行 `BEGIN EXCLUSIVE` 并持有到退出；拿不到（database is locked）就说明已经有一个在运行，以 0 退出；拿到之后才删残留的 socket 文件。另写一个 `run/bridge.pid`，只供 `status` 显示。持有者无论怎么退出，连同被 SIGKILL，锁都自动释放，没有“陈旧的锁”要判断，也不比进程号和启动时刻；原来的锁文件做法没有原子的“陈旧则接管”，两个进程可能同时接管，还可能读到写到一半的锁文件。评审时实测过两点：第二个进程得到 database is locked；持有者被 SIGKILL 后锁自动释放（2026-12-09 评审时实测，脚本未入库）。只有持锁的进程碰 socket，第二个实例不会像参考桥接程序那样把第一个的 socket 删掉。读进程启动时刻的函数从 M4 拿掉，整个归 M6（2026-12-09 评审后改）。
3. **收尾**（SIGTERM、SIGINT）：停止接新连接 → 中止放手信号、让挂着的长轮询作答 → `root.close()` → `settled()` → 关状态库 → 删锁、socket 和管理令牌 → 以 0 退出。实测先答完挂着的请求再关，整个过程 3 毫秒；不答就要等排空。总时限 10 秒，过了以非 0 强退。
4. **运行时怎么找到内核源码**：启动器带上 `--conditions=dreamux-source`（实测不带时从桥接程序导入内核报 `ERR_MODULE_NOT_FOUND`，带上就通）：`feishu-cc` 的入口脚本把它写在首行，LaunchAgent 执行的是这个入口脚本；桥接程序的门槛配置和 tsconfig 照 `CONTRIBUTING.md` 的 “Importing another workspace” 加上。不在 M4 改内核包的 `exports`：那要连带改打包测试和手写变异目录里对 `package.json` 的变异，还牵涉“内核还要不要能打成包”这个问题，是单独一件事，记进 `docs/plan.md` 的“以后再议”，不并进本事项的任何一张票。

## Comments

- 2026-12-09 独立评审之后：第 3 点的“删锁、socket 和管理令牌”和“整个过程 3 毫秒”已被改掉，现在的写法在 `docs/spec.md` §3.4“收尾”，以规格为准。
