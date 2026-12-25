# 36: 验收用的本机 socket 中间人、M6 夹具插件和共享模块

Status: resolved
Blocked by: 19, 25

## 做成什么

M6 验收运行器（规格 §19“M6 的验收运行器”）要用的几样部件，都在门槛里测（决策票 12 第 3 节）。运行器的 `claude` 跑法和它的步骤是票 42；连真 Claude Code 正式跑一遍是票 37。做完之后：

- 本机 socket 中间人：mod 的安装配置指向它，它转给桥接程序，逐条记请求和回答，能按命令 ID 扣下 `done`、再放（代替参考桥接程序的 `faults.stallDone`），记下持有者的轮询被答之后到它下一个轮询到达的最长间隔：从中间人把上一个轮询的回答交给 mod 起，到下一个轮询到达中间人止，不量两次轮询开始之间（挂着的轮询一挂约 25 秒；规格 §21 V23）。
- M6 夹具插件（放在新的 M6 夹具根目录里）：回答 `topic.create`（最简话题头）；指定目录（目录甲、乙）里的会话注册上来就 `bindings.ensure` 加设接管；把 `session.update`、`inbound.state`、`session.moved`、`binding.changed` 逐条写进 `<home>/events.jsonl`。
- 共享模块（照 `test/fixtures/real-feishu.ts` 的 `realFeishu`）：把 `delivery.cancel`、`inbound.claimSpawn`、登记假会话交给运行器调，目录甲、乙和 `<home>` 也经它交给夹具。
- 共用的部分放 `packages/bridge/test/acceptance-run.ts`（或它旁边的新模块），照 M5 的分法。

## 依据

- 规格 §19“M6 的验收运行器”的插件根目录、M6 夹具插件、中间人几条；“M5 的验收运行器”“运行器的自测”（现有的写法）；§21 V23。
- `docs/plan.md` M6 第 7 条第 2 点（中间人扣 `done`、记轮询间隔的两项）。
- 决策票 12 第 1、3 节；M5 票 33（夹具和共享模块的写法）。

## 在哪里测

门槛里的单元测试，都不起真 Claude Code：

- 中间人：原样转发请求和回答（含挂着的长轮询）、逐条记下、按命令 ID 扣下 `done` 再放、最长间隔按“上一个回答交出 → 下一个轮询到达”算（一个挂满 25 秒的轮询不算进间隔，一个答完 3 秒才来的下一个算 3 秒）。
- M6 夹具插件从“启动桥接程序”的入口加载：指定目录的会话注册上来就绑定加接管，别的目录的不动；四种事件逐条写进 `events.jsonl`；共享模块交出的三个动作调得通。
- M5 的自测（`test/acceptance.test.ts`）照常通过。

## 验收

- [x] 中间人、M6 夹具插件、共享模块在，门槛里有上面的测试、全过；M5 的自测照常通过。
- [x] 中间人量的间隔是“上一个轮询被答之后到下一个到达”，有测试钉住。
- [x] 规格 §19“M6 的验收运行器”里本票做的写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `dev/acceptance.ts` 的 `claude` 跑法、步骤和断言、`finally` 的收尾、运行器的自测：票 42。
- 连真 Claude Code 正式跑、记证据、照实测改规格：票 37。
- 连飞书测试应用：M6 不用（决策票 12）。

## 碰同一批文件

`test/acceptance-run.ts`（M5 的，自测要照常过；票 42 在后）；`packages/bridge/quality/gate.json`（若新文件要写进 `outside`；票 24、34、41 也改）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试、运行器或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥（目录甲、乙、`<home>` 都从参数来）。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-18，实现（分支 `worktree-agent-a9974d68b0bd2614d`）：

- 做了什么：
  - 中间人：`packages/bridge/test/acceptance-mitm.ts` 的 `SocketMitm`（`start({ listen, bridge, now?, file? })`、`records`、`hold`、`release`、`longestGap`、`close`）。测试 `test/acceptance-mitm.test.ts` 5 条，对一个假的桥接程序（本测试自己起的 Unix socket 上的 HTTP 服务）。
  - M6 夹具插件：`test/fixtures/acceptance-m6-plugins/acceptance-m6/index.ts`，根目录常量 `ACCEPTANCE_M6_ROOT` 加在 `test/acceptance-run.ts`（只加了这一个导出，M5 的东西没动）。共享模块 `test/fixtures/acceptance-m6.ts` 的 `acceptanceM6`（`home`、`dirs`、`actions`）。测试 `test/acceptance-m6.test.ts` 3 条，夹具从“启动桥接程序”的入口加载，配 `claude-code` 夹具（假进程表）、`reach` 和假的 `feishu` 服务，会话经适配插件真代码、走 socket 注册。
  - 规格 §19“M6 的验收运行器”两条写上实现、测试名和下面几项决定。
- 本票替票里没定的事定了（都写进规格 §19，标 [设计]）：
  1. “目录甲、乙里的会话”= 工作目录等于其一或在它下面，按路径段比（`/w/ab` 不在 `/w/a` 里）；每次注册都设接管（来源 `acceptance-m6`）、`bindings.ensure`，已有话题不另建。
  2. `events.jsonl` 一行 `{ at, event, …钩子参数 }`，`at` 是桥接程序时钟。
  3. 登记假会话：`agent: 'claude-code'`、`kind: 'terminal'`、报 `detached`，再接管、建话题，回绑定。
  4. 中间人 `release` 时 mod 已经不等了也照转，桥接程序照样收到这条 `done`；回 `holder` 但 mod 先断了（没交出去）的回答不算“被答”，下一个轮询不记间隔。
  5. 中间人连不上桥接程序时断开 mod 的连接（记 `cut`），和桥接程序不在时一样。
- 和票不一致、交出去的：宿主现在没有 `session.moved` 这个钩子（票 21 才加），夹具只挂了另三种事件；已在票 21 的 `## Comments` 写明要它顺手在夹具里挂上并补断言。票 37 的 `/clear` 一步要等票 21。
- 证明：`npm run check` 通过（新的 8 条和 M5 的自测都在 `test` 步里过了）。另在门槛外手动变异：间隔改成从轮询到达算（量出 28 秒）、不管交没交出去都记，两种都被间隔那条测试杀掉；夹具的目录判断改成前缀比、不设接管、不清 `actions`、不写 `binding.changed`，四种都被杀掉。
- 没测的：没起真的 Claude Code（本票不需要；真跑在票 37）；中间人对真 mod 的 `$.http.fetch` 连接方式（是否复用连接）没对过，测试用的是 node 的 HTTP 客户端，票 37 真跑时看；`release` 的那条测试里 mod 还在等，“mod 已不等时照转”只按代码写、没单测。
