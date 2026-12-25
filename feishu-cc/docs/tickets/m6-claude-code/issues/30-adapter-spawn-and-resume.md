# 30: 适配插件：调 `claude`、新开（`spawn`）和续接（`resume`）

Status: resolved
Blocked by: 16, 22, 25, 40

## 做成什么

后台会话的新开和续接在适配插件的那一半（决策票 06）。做完之后：

- 执行 `claude` 的真薄壳和读任务状态（`<配置目录>/jobs/<短 ID>/state.json`）的真薄壳，接进 `index.ts`。`claude.command` 是 argv 数组，参数接在后面、不经字符串拆分；没配时按账户的登录 shell 拼默认（`<登录 shell> -i -l -c 'claude "$@"' claude …`）；标准输入接 `/dev/null`，15 秒超时；只读标准输出、按行匹配 `^backgrounded · ([0-9a-f]{8})( · .*)? \(`，标准错误整段记日志、不解析；按实例设 `CLAUDE_CONFIG_DIR`（规格 §3.4、§7.7、§16.2）。
- `op: 'spawn'`：`claude --bg --name <会话名>`，在选定目录、按 `claude.config_dirs` 的第一个设好实例，回 `{ ticket: 短 ID }`；失败回三种中文原因之一（目录没被信任、15 秒没结束、其余带退出码和标准错误首行），原话进日志 `claude-code.spawn-failed`（规格 §7.8）。
- 注册时：后台会话（`launch.background`）的注册读 `jobs/<jobId>/state.json` 的 `name` 填 `Registration.name`（票 22；规格 §7.8“对上号”）。
- `op: 'resume'`：续接前同步查一次进程，用的就是票 40 那个检查（同一个函数、同一个事务，变了的 `liveness` 照常报）；查过之后会话上还有进程（成员，或关着 mod、没装 mod 的进程）→ 不执行 `claude`、不碰 `state.json`，直接回 `true`，话的去处交给刚报的 `liveness`（`attached` 落定、`blocked` 撤回；规格 §7.7“续接”里 2026-12-18 定的一句）；没有进程才往下：`state.json` 是 `failed` 就先 `claude rm`；`claude --bg --resume <完整会话 ID>`、不带别的参数，在会话原来的工作目录；`CLAUDE_CONFIG_DIR` 照搬存着的原值（`null` 即删掉），没有就按核心 `sessions.config_dir` 推、记日志 `claude-code.config-dir-guessed`；发起后每秒读一次 `state.json` 最多 20 秒：这次的 `failed` → `claude rm`、回 `{ failed: "Claude Code 没能续接这个会话：<detail>" }`；有成员注册上来 → `true`；20 秒到 → `true`；处理函数被中止时回 `true`、不抛。立即失败的原因和新开的同一套（规格 §7.7）。

## 依据

- 规格 §3.4 经登录 shell 调 `claude`、`CLAUDE_CONFIG_DIR` 的原值；§7.7 全部；§7.8 全部；§16.2 `claude.command`；§4.3“票 35 的实现”的“续接”、“票 37 的实现”；§6.2 `spawn`、`resume`。
- 协议规则 1、17（有在场进程的会话不在后台续接，续接之前再查一次进程）。
- `docs/plan.md` M6 第 5 条第 3–5 点。
- 决策票 06；实测 `docs/research/m6-spawn-and-resume.md`。

## 在哪里测

- 真薄壳（brief 第 2 处）：执行 `claude` 的薄壳把命令做成参数，对一个假的可执行脚本测（照 `feishu` 插件 `readKeychain` 的测法）：参数原样、带空格不拆、只读标准输出、标准错误进日志、标准输入是 `/dev/null`（脚本读标准输入立刻读到结尾、不挂住）、超时、退出码非 0。读 `state.json` 对临时目录测：有、没有、不是 JSON。默认命令的拼法：给定登录 shell 时拼出的 argv。
- 适配插件的逻辑（brief 第 1 处），假的执行 `claude`、读任务状态端口，假时钟：新开的成功和三种失败；续接的成功（argv 只有 `--bg --resume <完整 ID>`、`CLAUDE_CONFIG_DIR` 原值和 `null`）、推出配置目录并记日志、续接前 `failed` 先 `rm`、20 秒内看到这次的 `failed` → `rm` 加 `{ failed }`、看到旧的 `failed`（`updatedAt` 早于发起）不算、有成员注册 → `true`、20 秒到 → `true`、被中止 → `true`；续接前查到会话上有进程：合格成员在 → 不执行 `claude`、回 `true`、核心收到 `attached`、等续接的话转 `sent`；只有关着 mod 或没装 mod 的进程在 → 不执行 `claude`、回 `true`、核心收到 `blocked`、等续接的话被撤回；注册时按 `state.json` 填 `name`。
- 经真核心：`spawn.newSession` 走到适配插件、凭据记下；`blocked` 的会话不续接（核心本来就不调，确认一下）。

## 验收

- [x] 两个真薄壳对假可执行脚本、临时目录有测试，不加覆盖率豁免。
- [x] 新开的成功和三种失败、日志 `claude-code.spawn-failed`，有测试。
- [x] 续接的各条有测试，含 `claude rm` 的两个时机、日志 `claude-code.config-dir-guessed`、续接前查到进程时不执行 `claude` 的两种。
- [x] 执行 `claude` 时标准输入是 `/dev/null`，有测试。
- [x] 注册填 `Registration.name`，有测试。
- [x] 规格 §7.7、§7.8、§3.4 本票做的写上测试名；真 Claude Code 上的（`state.json` 在注册那一刻是否已写好）留给票 37。
- [x] `npm run check` 通过。

## 不在这张票里

- 核心的 `Registration.name`、按会话名认：票 22。`resumeOnce` 不改（规格 §7.7）。
- 被后台服务回收之后的续接：不在 M6 跑。
- 表单卡片上的提示：M7。

## 碰同一批文件

`index.ts`（真端口接入，票 31 也接）、注册处理函数（填 `name`；票 26、27、33 也改）、票 25 的 `agent.adapter` 分派处（加 `spawn`、`resume`）；票 40 的检查（只调，不改）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。本票不起真的 Claude Code。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥（假可执行脚本写在临时目录）。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-19，实现（分支 `worktree-agent-a66ae4d687b0ff9b8`）：

- 做了什么：新文件 `packages/bridge/src/plugins/claude-code/claude-run.ts`（执行 `claude` 的真薄壳 `runClaude`：标准输入 `/dev/null`、自己的进程组、到时整组杀掉当场作答；读任务状态的真薄壳 `readJob`；默认命令 `defaultCommand`、登录 shell `loginShell`）、`launch.ts`（命令的拼法、实例的 `CLAUDE_CONFIG_DIR`、从标准输出取短 ID、三种失败的中文原因、`spawn` 的 `spawnSession`）、`resume.ts`（`resume` 的 `resumeSession`：先调票 40 的 `checkLiveness`，有进程就回 `true`；之后 `failed` 先 `rm`、执行续接、`ResumeWatch` 每秒读一次最多 20 次）。共享文件只动了几行：`adapter.ts`（`OPS` 加 `spawn`、`resume`，`adapt` 把调用的中止信号交给 `op`）、`plugin.ts`（两个端口改成必给，加 `home`、`defaultCommand`；挂载时传 `ctx.signal`）、`generation.ts`（`GenerationParts.claude`）、`register.ts`（后台会话的凭据和名字）、`index.ts`（接真薄壳）。测试：`test/claude-code-run.test.ts` 8 个（真薄壳），`test/claude-code-spawn.test.ts` 24 个（适配插件的逻辑，经真核心）；测试世界 `claude-code-world.ts` 加 `Settings.command` 和 `adapter` 的中止信号，假机器 `fixtures/machine.ts` 加假 `claude` 和任务状态；`claude-code-liveness.test.ts` 两处照票 40 的说明改成续接后的行为，`claude-code-plugin.test.ts` 的分派测试跟着 `adapt` 的新参数改、去掉“`spawn` 没有处理函数”一行。测试名写进规格 §3.4、§7.2“构造函数收端口”、§7.7“续接”的“实现”、§7.8。
- 本票替票里没定的事定了（都写进规格，标 [设计]）：
  1. 失败原因里的“标准错误首行”改成“最后一个非空行”：经默认的交互式登录 zsh 调用时，标准错误第一行总是 `(eval):1: can't change option: zle`（`docs/research/m6-spawn-and-resume.md` §1.1），首行就永远是它。“目录没被信任”按标准错误任一行以 `Workspace not trusted` 开头判。起不来的写“没有退出码”，标准错误为空时不带冒号。这改的是飞书里失败提示的那半句原文，不改提示的种类和时机（规格 §7.8）。
  2. 只有退出码 0 且标准输出有 `backgrounded · …` 那一行才算起来；退出码非 0 而有短 ID 的算失败。
  3. `home`、`defaultCommand` 作为构造函数的输入，真的由 `index.ts` 取 `os.homedir()`、`defaultCommand(loginShell())`；`claude.config_dirs` 里的 `~` 用它展开，`<home>/.claude` 是默认实例（删掉变量）。
  4. 续接前看的 `state.json` 是 `<核心 sessions.config_dir>/jobs/<会话 ID 前 8 位>/`；“有成员注册上来”按核心里 `liveness` 变成 `attached` 判；“20 秒”是读 20 次；`updatedAt` 认 ISO 文本或毫秒数；核心里没有这个会话时回 `{ failed }`、什么都不执行。
  5. 注册填 `name` 时不看 `nameSource`（`auto` 的也填）；后台会话的启动凭据是 `launch.background.jobId`（票 25 留给本票的）。
  6. 每次执行 `claude` 记一行 info 的 `claude-code.ran`（argv、目录、`CLAUDE_CONFIG_DIR`、退出码或超时、整段标准错误）；失败另记 warn 的 `claude-code.spawn-failed`。
- **交主会话：和内核不符的一处**（规格 §7.7“实现”第 6 条）：票里要“处理函数被中止时回 `true`、不抛”，我照做了，`ResumeWatch` 在中止时回 `true`、不再读、不再 `rm`，有测试。但内核在调用被中止时当场以 `ABORTED` 拒绝调用方，处理函数后来回什么都不算；换代、关插件、桥接程序收尾都是排空 5 秒后才中止调用、之后才 `dispose`，排空期间适配插件收不到任何信号。所以续接盯任务的 20 秒里重载或重启，核心的 `ask` 拿到被拒，把等续接的话全转 `failed`（`resume-failed`）。适配插件这边改不了；要避免得改核心（例如 `spawn.resume` 被 `ABORTED` 拒绝时当作已发起），本票没改、没构造这个时序。
- 证明：`npm run check` 通过。测试先写；另在门槛外手动做了 20 个变异（标准输入改成管道、只杀进程本身不杀组、不开新进程组、失败原因取首行、不看退出码 1 判信任、`>=` 改 `>`、不看成员注册、失败后不 `rm`、续接前不 `rm`、`blocked` 或 `attached` 不拦、不用存储里的原值、不听中止、已中止仍开始、注册不带凭据、注册不带名字、默认实例不删变量、退出码非 0 也取短 ID、20 次改 21 次、结束时不撤定时器），全被杀掉。mutator 没跑（主会话在集成分支上跑）。
- 没测的：没起真的 Claude Code（本票不需要；真 `claude` 的端到端、`state.json` 在 mod 注册那一刻是否已有 `name`，留给票 37 和 M6 验收）；`loginShell()` 在没有账户记录的机器上的样子只用注入的函数测了；Linux 上的进程组和 `/dev/null` 没跑过；上面那条内核中止的时序没构造。

