# 14: 读进程（`sysctl` 经 `node:ffi`）、读记录两个薄壳搬进适配插件目录，参考桥接程序改用它们

Status: resolved
Blocked by: None

## 做成什么

`members.ts` 搬家（决策票 01 第 4 项）的第一半：把读进程启动时刻、读 Claude Code 进程记录这两个碰外界的读法搬进桥接程序，换成同步的 `sysctl` 读法，参考桥接程序反过来从桥接程序导入。`Members` 本身在票 15 搬。做完之后：

- `packages/bridge/src/plugins/claude-code/` 下有读进程启动时刻的薄壳（规格 §7.2“进程在不在”的读法：macOS `kern.proc.pid` 经 `node:ffi` 同步调，启动时刻写成 `ps -o lstart=` 样子的 UTC 文本，僵尸算已结束，长度 0 是没有，-1 是读不了；Linux 读 `/proc/<pid>/stat` 第 22 项、`/proc` 的根是参数，标 [设计]）。回 `ProcessStart`：`ProcessStart` 和 `UNREADABLE` 从 `packages/mod/e2e/members.ts` 挪到这个薄壳旁，`members.ts` 改从这里导入。
- 同一目录下有读记录的薄壳：现在参考桥接程序里的 `recordedOn`、`recordedSession` 原样搬过来（规格 §7.2“在场”）。
- 桥接程序的 `package.json` 的 `exports` 加子路径，参考桥接程序 `packages/mod/e2e/bridge.ts` 经它导入这两个薄壳；删掉 `spawnSync` 跑 `ps` 的 `processStart`、`psStart`。子路径指到的模块不经内核导入（否则 mod 要照 `CONTRIBUTING.md`“Importing another workspace”加 `dreamux-source` 条件；非加不可就加上，写进 `## Comments`）。
- `packages/mod/test/bridge.test.ts` 里测 `processStart`、`psStart`、`recordedOn`、`recordedSession` 的用例随代码搬到 `packages/bridge/test/`，改成对真东西测（下面）；`psStart` 的那些随它删掉。
- `packages/mod/e2e/run.ts` 从 `./bridge.ts` 导入的 `processStart`、`recordedOn`（“记录里的 `procStart`”那一步）改从新位置导入，过类型检查；真跑它在票 35。

## 依据

- 规格 §7.2“进程在不在”“在场”“参考桥接程序”“适配插件的结构和测试”的“薄壳过门槛”；§20 里 `node:ffi` 是实验性的那条。
- 实测：`docs/research/m6-adapter-endpoint.md` §1（读法、缓冲区 648 字节、和 `ps` 逐个比过）、§2（读记录）。
- `docs/plan.md` M6 第 1 条第 3 点、第 6 条；决策票 01 第 2、4 项，决策票 03。
- 协议规则 17（读法；末句的新写法在票 13）。

## 在哪里测

规格 §19“M6 的接缝”第 2 点，薄壳在门槛里对真东西测，不加覆盖率豁免：

- 读进程：测试进程自己（和 `ps -o lstart=` 读出的转成 UTC 后相同）；一个已退出、已回收的子进程（没有）；一个僵尸（`sh -c '/usr/bin/true & exec /bin/sleep 3'` 的那个 `true`，算已结束）；进程号 1（读得到）；不存在的进程号；缓冲区长度做成参数，给小了走出错分支（`UNREADABLE`）。Linux 一支对临时目录里写的假 `stat` 文件测。测试起的子进程照 `CONTRIBUTING.md`“Nothing left behind”自己在时限内结束。第一次用 `node:ffi` 时 stderr 那行 `ExperimentalWarning` 不让测试失败。
- 读记录：对临时目录里写的 `sessions/<pid>.json`：读得出、读不出、不是 JSON、没有 `sessionId`、`procStart` 对不上（旧记录）。
- mod 一侧：`packages/mod/test/` 里用参考桥接程序的测试全部照常通过（参考桥接程序改用新读法）。

## 验收

- [x] 读进程的薄壳对上面五种真进程和缓冲区过小各有测试，全过；Linux 一支对假 `stat` 文件有测试。
- [x] 读记录的薄壳对临时目录的几种情形有测试。
- [x] `packages/mod/e2e/bridge.ts` 不再有 `spawnSync`、`psStart`，改从桥接程序的 `exports` 子路径导入；`packages/mod/test/` 全过。
- [x] 没有覆盖率豁免；`npm run check` 的 `measured`、`coverage` 通过。
- [x] 规格 §7.2“进程在不在”的读法写上测试名；Linux 一支仍标 [设计]。
- [x] `npm run check` 通过。

## 不在这张票里

- `Members` 搬家、契约测试改写：票 15。
- 适配插件的构造函数和端口类型：票 25（本票的两个薄壳就是它的两个真端口）。
- 每 2 秒异步 `ps -A` 的退路：不做（规格 §7.2“进程在不在”末）。

## 碰同一批文件

`packages/mod/e2e/bridge.ts`、`packages/mod/e2e/members.ts`、`packages/mod/test/bridge.test.ts`、`packages/bridge/package.json`：票 15 也改，票 15 排在本票后面。`packages/mod/e2e/run.ts` 的导入一行：票 35 也改这个文件。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥（测试里的路径用临时目录）。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`members.ts` 搬家的每一步之后，`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

- 2026-12-18 实现：`packages/bridge/src/plugins/claude-code/process-start.ts`（`processStart`、`darwinStart(pid, size)`、`linuxStart(pid, root)`、`lstart`、`ProcessStart`、`UNREADABLE`）和 `records.ts`（`recordedSession`、`recordedOn`，原样搬来）。桥接程序 `package.json` 的 `exports` 改成对象，加子路径 `./claude-code/process-start`、`./claude-code/records`；这两个模块不导入内核，mod 不用加 `dreamux-source` 条件。参考桥接程序、`members.ts`、`run.ts`、mod 的 `test/fakes.ts`、`test/explore.ts`、`test/bridge.test.ts` 改从子路径导入；`processStart`（`spawnSync` 跑 `ps`）、`psStart` 和它们的测试删掉，`recordedOn`、`recordedSession` 的测试和读真进程的测试改写到 `packages/bridge/test/claude-code-process.test.ts`、`claude-code-records.test.ts`。测试名写进规格 §7.2“进程在不在”“在场”。
- 本票定的：
  - `node:ffi` 在加载时就打 `ExperimentalWarning`（实测：只 `import` 不调也打），不是调用时。改成 macOS 第一次读时经 `process.getBuiltinModule('node:ffi')` 才加载，免得每个导入参考桥接程序的 mod 测试进程、Linux 上的桥接程序都打这行。写进规格 §7.2“进程在不在”。
  - Linux 一支：`stat` 在第 22 项之前就结束算读不了（`UNREADABLE`），原来的代码会回 `undefined`（当成没有这个进程）。写进同一段，仍标 [设计]。
  - 僵尸用例的父进程睡 10 秒而不是 3 秒，测试结束时杀掉：机器忙时 3 秒可能不够读完；还是在时限内自己结束。
- 没测的：Linux 一支只对假 `stat` 文件测过，没在 Linux 上跑；`run.ts` 只过了类型检查，真跑在票 35。没跑 mutator（交主会话在集成分支跑）。
