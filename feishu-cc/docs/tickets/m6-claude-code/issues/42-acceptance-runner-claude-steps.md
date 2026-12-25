# 42: 验收运行器的 `claude` 跑法：步骤、断言、收尾，对假的自测

Status: resolved
Blocked by: 30, 32, 34, 35, 36

## 做成什么

扩 M5 的验收运行器，加连真桥接程序、本机假飞书服务和真 Claude Code 的跑法（决策票 12 第 3 节）。本票把运行器写好，并像 M5 票 33 那样在门槛里对假的自测一遍；连真 Claude Code 的那一遍是票 37。做完之后，照规格 §19“M6 的验收运行器”：

- `packages/bridge/dev/acceptance.ts` 加 `claude <home> <目录甲> <目录乙> <证据目录>` 跑法，命令和要先准备什么写在文件开头和规格 §19。插件根目录是 `test/fixtures/feishu-real-plugins/`、`src/plugins/`、票 36 的 M6 夹具根目录，不装 M5 的 `acceptance` 夹具；`config.yaml` 预置白名单（一个假 open_id，不配对）和 `claude.config_dirs`；`install.json` 写 `token` 和 `configDirs`；mod 的安装配置指向票 36 的中间人。
- 运行器的步骤照 `docs/plan.md` M6 第 7 条第 2 点逐项写成断言（每步通过或没通过，全过以 0 退出），用票 35 导出的 `install`、`installDriver`、`claude`、`typed`（经 `packages/mod/package.json` 的子路径导入），这几样做成运行器的参数，好在自测里换掉。可选的 `~/.claude-ng2` 那一步先只读查 `claude auth status`，没登录就记“没测”、不登录。
- 收尾和卫生照下面“实验卫生”写进运行器的 `finally`；`<home>` 超过 64 字节、是用户自己的 home 时拒绝起来。
- 自测（照 M5 票 33 的“自测”，进门槛，放在 `test/acceptance.test.ts` 或旁边）：同一套步骤，把真 Claude Code 那一侧换成假的（比如在进程里用 mod 自己的代码配 mod 测试里的假宿主说协议，加一个假的 `claude` 可执行脚本应答新开、续接、`stop`、`rm`，假的转录文件），经票 36 的中间人连真桥接程序和真的适配插件，每一步跑通一次；`finally` 的收尾对假的 `claude` 可执行脚本核对只对记下的短 ID 动手、删的是按目录算出的那几个目录。假的做到多细由实现者定，写在自测文件开头；做不到的步骤写明是哪一步、为什么，留给票 37 的真跑。

## 依据

- 规格 §19“M6 的验收运行器”全部、“M5 的验收运行器”“运行器的自测”（现有的写法）；§7.2“端到端”。
- `docs/plan.md` M6 第 7 条。
- 决策票 12 第 1、3、4 节；M5 票 33（运行器和自测的写法）。

## 在哪里测

门槛里：上面的自测，和运行器拒绝不合格 `<home>` 的那一条。M5 的自测照常通过。本票不起真的 Claude Code；连真的那一遍、记证据是票 37。

## 验收

- [x] `dev/acceptance.ts` 有 `claude` 跑法，文件开头写明命令和准备；`packages/bridge/quality/gate.json` 的 `outside` 说明跟着改。
- [x] 计划 M6 第 7 条第 2 点的每一项在运行器里有一步和断言。
- [x] 自测在门槛里跑通每一步（做不到的写明），M5 的自测照常通过。
- [x] 运行器的 `finally` 做全下面的收尾；`<home>` 超过 64 字节、是用户自己的 home 时拒绝起来，有测试。
- [x] 规格 §19“M6 的验收运行器”里本票做的写上测试名，跑法写进去。
- [x] `npm run check` 通过。

## 不在这张票里

- 中间人、M6 夹具插件、共享模块：票 36。
- 连真 Claude Code 正式跑、记证据、照实测改规格：票 37。
- 连飞书测试应用：M6 不用（决策票 12）。

## 碰同一批文件

`packages/bridge/dev/acceptance.ts`、`test/acceptance-run.ts`（M5 的，自测要照常过；票 36 在前）；`packages/bridge/quality/gate.json`（票 24、34、36、41 也改）。

## 实验卫生（运行器的代码要照这些写；本票不起真的 Claude Code，真跑在票 37）

照决策票 12 第 4 节、规格 §19“M6 的验收运行器”的“卫生”和本目录 `map.md` 的 Notes“实验”：

- 只用一次性会话；模型 haiku；话只用 “Reply with exactly the word: …”、数数和 `/e2e-slow`，不给要读仓库、跑 `claude`、起会话的话。
- 目录甲、乙建在已信任的 `simples` 目录下（信任随父目录继承），固定名字、不放进 `feishu-cc` 仓库：目录甲只放一次性会话（`--plugin-dir` 加载 mod 和驱动插件），目录乙的项目级 `.claude/skills/feishu-cc/` 放 mod、`.claude/settings.json` 写 `"model": "haiku"`。“目录没被信任”那一步用会话临时目录里的新空目录。不新信任任何目录；跑前跑后只读查 `~/.claude.json` 里这几个路径没有 `hasTrustDialogAccepted`。
- 绝不碰用户的配置：不往 `~/.claude`（或 `~/.claude-ng2`）装 mod，不改 `settings.json`、`~/.claude.json`；`<home>` 在会话临时目录、不超过 64 字节，用户自己规格 §3.3 的四个目录跑前跑后比对（M5 运行器已有）。
- 收尾在 `finally` 里：对运行自己记下的每个短 ID（新开、续接、失败续接出来的都算）`claude stop`、`claude rm`，之后 `claude agents --json --all` 里查不到它们；删目录甲、乙（含项目 skills 里带令牌的 mod）；删 `~/.claude/projects/` 下按目录甲、乙、没信任目录的路径算出的那几个目录，绝不删 `simples` 本身对应的那个；`rm` 的目标写字面的绝对路径，或用 `"${X:?}"` 守住每个变量，不拿裸变量拼；`git status` 里不多出东西。
- 只对自己起的会话动手：停、删、续接都按记下的 ID；每次注册核对进程号属于它起的会话（`sessions/<pid>.json` 的会话对得上）。桥接程序读用户其他会话的记录只读。
- 不递归：运行和探针绝不在它起的会话里触发任何会再起会话的东西（`/fork`、`claude --bg`、让模型跑 `claude`）。先例：一次 `/fork` 探针在它起的会话里连环触发，起出 65 个会话。驱动运行的会话不以目录甲、乙为工作目录，也不在其中起 `claude`；起出来的会话不再起会话。
- 撞上信任提示、Claude Code 登录过期、非默认实例没登录：停在那一步，记“没测”，写进 `## Comments` 留给用户，其余照跑；不点、不登录。
- 一律 `nice -n 15`；原始件放会话临时目录，转录不进仓库。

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

2026-12-19，实现（分支 `worktree-agent-ab03f1ff0b5075362`）：

- 做了什么：
  - `packages/bridge/test/acceptance-claude.ts` 的 `claudeRun`：`claude` 跑法的准备、17 步、5 项收尾（`finally`），Claude Code 一侧是参数 `ClaudeSide`（票 35 的 `install`、`installDriver`、`claude`、`typed`，加 `reload`、`loggedIn`、`command`）。`dev/acceptance.ts` 加 `claude <home> <目录甲> <目录乙> <证据目录>`，接上真的那一侧（`reload` 往 `hooks/register.ts` 追加一行，`loggedIn` 只读跑 `claude auth status`，`git status --porcelain` 比对），文件开头写了命令和准备。
  - 自测 `packages/bridge/test/acceptance-claude.test.ts`（5 条：插件根目录、拒绝 `<home>`、拒绝目录甲乙、中止后照样收尾、整套自测），假的 Claude Code 在 `test/fake-claude.ts`、假的 `claude` 命令在 `test/fixtures/fake-claude-command.ts`；假的做到多细写在 `fake-claude.ts` 开头和规格 §19。17 步全在门槛里跑通，没有跳过的步骤，约 20 秒。
  - M6 夹具多写一种事件 `turn.completed`（中断和回合结束要看它；`acceptance-m6.test.ts` 那条测试改名、加断言）。mod 的 `exports` 加 `./instance`、`./host`、`./client`，假的在进程里用 mod 自己的 `Instance`。`<home>` 的判断和用户目录的比对挪进 `test/acceptance-run.ts`（`unfitHome`、`userDirs`、`snapshot`），M5 的两种跑法也用它。`quality/gate.json`：`outside` 的 `dev/` 说明加上 `claude` 跑法；这个自测不进变异测试（`mutator.run.exclude`、`confirm.exclude`，理由写在里面）。
  - 另一次提交（`0e6eb7f`）修了宿主的一个缺陷：`Bridge.stop` 从不调 `Core.close`，收尾后核心的等待计时还挂在真实时钟上；同一进程里停了再起（运行器的重启那一步）时旧核心的计时对着已关的库到点，自测因此多挂了 100 多秒。改成关库前取消（`Bridge.closeStore`），测试 `claude-code-liveness.test.ts` 的 “a stopped bridge cancels its core’s timers: …”（去掉改动时失败），规格 §3.4“收尾”跟着改。
- 我定的（票没定的，都写进规格 §19“运行器的 `claude` 跑法”，标 [设计]）：运行器某步没通过照样往下跑（要前面做出的东西的步骤当场没通过），门槛里第一步没通过就停；目录甲、乙必须事先不存在（运行器建、运行器删），没信任的目录是 `<home>/untrusted`，mod 副本在 `<home>/plugins/`；所有路径按 `realpath`；“`setup()` 从存储报 `attached`”用重启后马上调一次 `delivery.cancel` 探：核心回的不是“还没报”就算；“没有命令执行两遍”数中间人记下的 `start` 回 `execute`；V23 超过 5 秒判没通过；`~/.claude-ng2` 一步只读查登录、总算通过、一律记“没测”（已登录也不在它上面新开、续接，留给票 37 手动）；Ctrl-C 跳过没开始的步骤、照样收尾；运行器自己的 `claude` 在目录甲的上一级跑；`projects/` 下的文件夹先拷进证据目录再删。
- 没测的（要票 37 的真跑）：一切真 Claude Code 的行为，包括转录的真实格式、信任判断、重载的时机、`state.json` 的 `name` 是否早于注册、`claude auth status` 的输出格式（`loggedIn` 先试 JSON 的 `loggedIn`，再认 “not logged in”/“logged in”，认不出算“查不出”）。票 37 要留意：e2e-launch 的 `claude` 是同步的（`execFileSync`），跑 `claude --bg`、`stop`、`rm` 时运行器进程里的桥接程序和中间人都停着，mod 的请求等它（10 秒的调用时限内应当没事）；`/clear` 之后核对注册时要等 `sessions/<pid>.json` 写上新会话，真的 Claude Code 会不会改写这份记录没测过，不改的话那一步会等满 2 分钟没通过。没起任何真的 Claude Code 会话。
