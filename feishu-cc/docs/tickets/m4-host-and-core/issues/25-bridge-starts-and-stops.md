# 25: 起得来的桥接程序：单实例锁、socket、管理端点、`status`、收尾

Status: resolved
Blocked by: 20

## 做成什么

桥接程序第一次能作为一个进程跑起来、被问到、被停下，后面各票往这个骨架里填东西。

- `feishu-cc run` 在前台运行桥接程序：建好状态目录和 `run/` 目录（权限 0700），在 `run/lock.db` 上取单实例锁（`BEGIN EXCLUSIVE`，一直持有到退出），写 `run/bridge.pid`，删残留的 socket 文件，建内核，生成本次的管理令牌写进 `run/admin.token`（0600），最后开 socket（0600），回答 `POST /admin/status`。
- 已经有一个在运行时，第二个 `feishu-cc run` 拿不到锁（SQLite 报 database is locked），以 0 退出，并说明已经有一个在运行；它不碰第一个的 socket。持锁的进程无论怎么退出（包括被 SIGKILL），锁都随之释放，下一个 `run` 拿得到。
- `feishu-cc status` 读 `run/admin.token`，经管理端点取状态并显示“在运行”（版本、进程号、启动时间）；令牌文件不在或连不上，就说“桥接程序没在运行”。
- 收到 SIGTERM 或 SIGINT：停止接新连接 → `root.close()` → `settled()` → 删 socket、管理令牌和 `bridge.pid` → 释放单实例锁 → 以 0 退出；总时限 10 秒，过了以非 0 强退。
- `/admin/` 下的请求只认管理令牌，认不上回 401。

这一切经“启动桥接程序”这一个入口：它收目录（状态目录、配置目录、日志目录）、插件根目录、时钟（规格 §5.2 的 `clock` 接口）、两种令牌（mod 令牌、管理令牌的来源）、进程事件的来源（未捕获异常、未处理的 reject、信号）和退出，测试全部传假的。命令行只在 `run` 子命令里才导入桥接程序；`status` 不建内核。

同时立起 `packages/bridge` 这个工作区的工程和门槛配置：导入内核要带 `dreamux-source` 条件，tsc 一侧和 node 一侧都要（CONTRIBUTING“Importing another workspace”）；`feishu-cc` 的入口脚本在首行带 `--conditions=dreamux-source`，这种写法之前只测过 `node -e`，本票验证它。日志先做最小版：写 §18 的 JSON 行到日志目录，轮转在票 41。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“Importing another workspace”“Onboarding a workspace”“Coverage”里命令行入口的豁免写法）。
- 规格 §3.1（代码位置：`src/host`、`src/cli`）、§3.3（各路径和权限）、§3.4“桥接程序怎么运行”的“入口”“找到内核源码”“只有一个”“启动顺序”第 1、4、8 步、“收尾”、§3.5 的 `run` 和 `status`、§5.2“本机接口”里“管理端点是宿主代码”、§7.2“鉴权”里 `/admin/` 一条、§18“日志”。
- plan M4 第 4 条（管理令牌、按路径前缀分开校验、`POST /admin/status`）、第 5 条（单实例锁、锁被占以 0 退出、收尾 10 秒、入口脚本首行带条件）。
- 决策票 12（令牌和管理端点）、13（怎么运行、单实例锁、入口脚本）。
- 可以参照、不搬不导入：`packages/mod/e2e/bridge.ts` 的 `ReferenceBridge.listen`（它会删掉别人的 socket，这里不能这样）；内核测试的夹具宿主（`packages/kernel/test/fixture.ts` 的 `host`、`mk`）。

## 在哪里测

brief 的两处接缝：

- **宿主**：从“启动桥接程序”入口测，目录放临时目录，传假时钟、假的进程事件来源和假的退出。经 Unix socket 发 `POST /admin/status`。测：拿到锁并写 `bridge.pid`、残留的 socket 文件被删、两个实例同时启动只有一个拿到锁、管理令牌每次启动不同且文件权限 0600、目录权限 0700、socket 权限 0600、`/admin/` 认不上令牌回 401、假的信号来了按顺序收尾并调假的退出（码 0）、收尾超过 10 秒（用假时钟走过）以非 0 退出、收尾后 socket、令牌文件、`bridge.pid` 都不在。
- **命令行**：把 `feishu-cc` 当子进程跑：`run` 起得来；第二个 `run` 以 0 退出并说明已经有一个在运行；持有者被 SIGKILL 后再 `run` 拿得到锁；`status` 在“在运行”和“没运行”两种情况下各说什么（停工那种在票 26、27 补，三种合起来的验收在票 41）。命令行的测试要把路径指到临时目录，不碰 §3.3 的真实路径。

命令行入口只能作为独立进程运行的函数，按 CONTRIBUTING“Coverage”写进覆盖豁免并附理由，由上面的子进程测试覆盖。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 桥接程序的 tsconfig 带 `dreamux-source` 条件（票 19 已加上，沿用），门槛配置给 node 带上同一条件；桥接程序的源码和测试从内核导入、类型检查和测试都过。
- [x] `feishu-cc` 的入口脚本首行带 `--conditions=dreamux-source`，直接执行它能导入内核；在规格 §3.4“找到内核源码”把这条从“没测过”改成实测结果并打 [已测试]。
- [x] `feishu-cc run` 起来后 `run/bridge.sock`、`run/admin.token`、`run/bridge.pid` 都在，`run/` 目录 0700、令牌文件 0600、socket 0600。
- [x] 第二个 `feishu-cc run` 以 0 退出，输出说明已经有一个在运行；第一个的 socket 仍可用。
- [x] 持锁的桥接程序被 SIGKILL 后，新的 `feishu-cc run` 拿得到锁、照常起来（残留的 socket 被删掉重建）。
- [x] `feishu-cc status` 在运行时显示版本、进程号、启动时间；没在运行（令牌文件不在，或 socket 连不上）时说“桥接程序没在运行”。
- [x] 带错的令牌或不带令牌请求 `/admin/status` 得到 401。
- [x] 进程事件来源发出 SIGTERM 或 SIGINT 后按规格 §3.4“收尾”的顺序收尾，以 0 退出，socket、管理令牌、`bridge.pid` 都被删，锁被释放；收尾超过 10 秒时以非 0 退出。
- [x] 日志目录里出现 JSON 行日志，字段含时间、级别、插件（宿主写的为空或标为宿主）、事件。
- [x] 命令行只在 `run` 时导入桥接程序：`status` 不建内核（测试能看出来，比如 `status` 在没有可导入的内核时也能跑，或用别的可观察的办法）。
- [x] `npm run check` 通过。

## 不在这张票里

- 状态库、停工状态：票 26。配置：票 27。能力插件 `core`、加载器、`status` 里的插件列表：票 28。
- mod 令牌、会话端点、`local.endpoint`、放手信号、读 `install.json`：票 32（本票只管 `/admin/`）。
- 收尾里的“触发放手信号”在票 32 加；“关状态库”在票 26 加。
- 完整的状态汇总、日志按天轮转、`feishu-cc logs`：票 41。
- LaunchAgent 和它的标准输出去哪：M7。

## Comments

- 2026-12-09，票 19：桥接程序的 tsconfig 已带 `customConditions: ["dreamux-source"]`；`packages/bridge/test/kernel-types.ts` 只从内核导入类型，让门槛的 `typecheck` 把内核源码放进桥接程序的工程里检查。本票的源码真正导入内核之后可以删掉它（删之前用 `tsc -p packages/bridge --listFiles` 看内核 `src/` 仍在工程里）。
- 2026-12-09，票 25（实现）：
  - 代码：`src/host/bridge.ts`（`startBridge`、`Bridge.stop`）、`lock.ts`、`server.ts`、`log.ts`、`clock.ts`、`paths.ts`；`src/cli/cli.ts`（`runCli`）和入口脚本 `src/cli/feishu-cc.ts`（可执行，首行 `#!/usr/bin/env -S node --conditions=dreamux-source`）。入口脚本从 `os.homedir()`（即 `HOME`）算出三个目录交给 `runCli`，子进程测试把 `HOME` 指到临时目录，进程内测试直接传短目录；没加别的环境变量或参数来改路径。
  - 收尾比规格原来的写法多一步“等已经收下的请求答完”（写进规格 §3.4“收尾”）：`server.close()` 本来就要等它们，这样 10 秒时限也能用真实的挂起来测（一个发了 `Expect: 100-continue` 却不发正文的请求），不用给源码加测试专用的钩子。
  - `status` 没在运行时退出码 3（LSB 的“程序没在运行”），回了 200 以外的答复时 1；写进规格 §3.5。票 41 合三种情况验收时可以改。
  - 进程事件的来源只订阅 SIGTERM、SIGINT。未捕获异常和未处理的 reject 留给票 31 的故障边界；在那之前由 Node 默认处理（打印、以非 0 退出），和故障边界“认不出就退出”的结果一样，锁随进程释放，留下的 socket 和令牌文件下次启动时处理。
  - 内核的 `onError` 写进日志（`kernel.error`）。宿主的内核暂用 `defineHost({})`，宿主契约模块在票 28/30。
  - 票 19 的 `test/kernel-types.ts` 删了：删之前和删之后 `tsc -p packages/bridge --listFiles` 都列出内核 `src/` 的 6 个文件，tsc 0 错。
  - 门槛：`packages/bridge/quality/gate.json` 给 node 带 `--conditions=dreamux-source`。子进程测试 `test/feishu-cc.test.ts` 在 mutator 的工作区里跑的是没变异的真文件（子进程按真实路径导入），所以从 `mutator.run` 排除、`confirm` 里照跑；这份 mutator 配置没跑过（按共同规则不跑 mutator），第一次在票 43 的完整检查里跑，桥接程序也是那时第一次有变异结果，要补测试或 adopt 首个 `mutation-baseline.json`。lint、crapper、coverage、dryer 都没有发现，不需要 adopt 任何基线。入口脚本起先按 CONTRIBUTING 写了覆盖豁免，门槛报它已经被覆盖（node 的覆盖收集经 `NODE_V8_COVERAGE` 传到子进程），于是删了，没有 `coverage-baseline.json`。
  - 变异基线：桥接程序没有 `mutation-baseline.json`，本票没有改到任何工作区基线里作为条目原文出现的行（0 条）。
  - 没测的：Linux 上首行的 `env -S`；LaunchAgent 下的运行（M7）；真实 10 秒时钟下的强退（时限只用假时钟走过；`systemClock` 在命令行的进程内测试里用到，取消计时那条路径走到了）。socket 路径在 macOS 上的 103 字节上限：测试的临时目录辅助函数先断言。mutator 给自己的 `TMPDIR` 多套一层（`feishu-cc-run-XXXXXX`），第一次提交时 `test/cli.test.ts` 用 `HOME` 下的路径，在这样的 `TMPDIR` 下 6 个测试全被这条断言拦下（照 mutator 的做法建一层 `TMPDIR` 跑出来的）；后续提交让 `runCli` 收目录、进程内测试用短目录，同样的 `TMPDIR` 下 `bridge.test.ts`、`cli.test.ts` 全过。子进程测试仍用 `HOME`（约 99 字节），它不在 `mutator.run` 里；复看的副本建在系统临时目录下（`scripts/src/workbench.ts` 的 `NodeWorkbench`，不套 mutator 的 `TMPDIR`）。

