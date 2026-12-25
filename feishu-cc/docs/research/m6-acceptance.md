# M6 验收：连真 Claude Code 跑一遍

> 日期：2026-12-19（UTC 08:05–08:20）。回答 `docs/tickets/m6-claude-code/issues/37-m6-acceptance-run.md`：计划 M6 第 7 条第 2 点逐项、`packages/mod/e2e/run.ts` 连参考桥接程序再跑一遍、规格 §21 V23 和 V24 第一项，以及 §7.8“对上号”和 §19“M6 的验收运行器”里留给这次真跑的两处推断。
>
> **版本**：Claude Code 2.1.353（`claude --version`），Node v26.13.0，macOS。模型 haiku（转录里 `message.model` 是 `claude-haiku-5-5`，见第 4 节）。
>
> **做了什么**：
> - 验收运行器的 `claude` 跑法（`packages/bridge/dev/acceptance.ts claude`，票 42 写的，这是第一次连真 Claude Code）跑了两次：第一次（`run1`）全过，读证据时看出运行器自己的三处毛病（第 6 节），改了、过了门槛、提交（c1d441f），再跑第二次（`run2`），也全过。下文的数取两次，一样的只写一次。
> - 运行器不做的“可选：`~/.claude-ng2` 新开、续接一轮”：这个实例已登录、也信任 `<simples>`，用会话临时目录里的一次性脚本（`ng2.ts`，导入工作树里运行器同一批模块）手动做了一轮（第 5 节）。
> - `packages/mod/e2e/run.ts` 连参考桥接程序跑了一次（第 7 节）。
> - 命令（都在 `packages/bridge` 下，`nice -n 15`）：`dev/acceptance.ts claude <home> <simples>/fcc-m6-a <simples>/fcc-m6-b <证据目录>`；`<home>` 是会话临时目录下的 `h37`、`h37b`（52、53 字节），跑完删了。
>
> **证据在哪**：会话临时目录 `m6-acceptance/` 下，不进仓库：`run1/`、`run2/`（各有 `steps.json`、`mitm.jsonl`、`events.jsonl`、`bridge.log`、`state.db`、`transcripts/`），`run1.log`、`run2.log`（运行器的输出），`ng2/`、`ng2.log`、`ng2.ts`，`e2e/`、`e2e.log`，跑前跑后的 `agents-*.json`、`projects-*.txt`、`jobs-*.txt`。转录只在那里。
>
> **机器负载**：跑完时 1 分钟负载 7.30（同一台机器上别的会话在跑）。

## 0. 结论速览

| 项目 | 结论 | 标签 |
|---|---|---|
| 计划 M6 第 7 条第 2 点逐项 | 两次全过（17 步加 5 项收尾，`run1` 83.2 秒、`run2` 81.1 秒），逐项和状态库、日志、转录对过（第 2 节） | [已测试，2026-12-19] |
| V23：持有者的轮询被答之后到下一个轮询到达的最长间隔 | 793 毫秒（`run1`）、824 毫秒（`run2`），都是桥接程序重启那一刻；其余 16 个间隔最长 12 毫秒，中位 7 毫秒。不超过 5 秒，10 秒的门限不动（第 3 节） | [已测试，2026-12-19] |
| V24 第一项：mod 注册那一刻 `state.json` 里已有 `name` | 是：新开的会话在 `claude --bg --name` 返回之前 0.24、0.17 秒就被核心按名字认出、建了话题（第 4 节） | [已测试，2026-12-19] |
| §19 目录乙 `.claude/settings.json` 的 `"model": "haiku"` | 新开、续接的会话转录里 `message.model` 是 `claude-haiku-5-5`；续接的标准错误写着 `with its saved options (--name, --model)`（第 4 节） | [已测试，2026-12-19] |
| 非默认实例 `~/.claude-ng2` 的新开、续接 | 一轮通过：注册报 `configDirEnv` 是这个实例，`claude-code.ran` 的 `configDir` 两次都是它，续接的那句进同一份转录（第 5 节） | [已测试，2026-12-19] |
| `run.ts` 连参考桥接程序 | 25/25 步通过（第 7 节） | [已测试，2026-12-19] |
| 推翻上游决定的发现 | 没有 | — |

## 1. 准备和卫生

- 目录甲 `<simples>/fcc-m6-a`、目录乙 `<simples>/fcc-m6-b`，运行器建、运行器删；信任随 `<simples>` 继承，没撞上信任提示，没登录。“目录没被信任”用 `<home>/untrusted`。
- mod：目录甲的一次性会话经 `--plugin-dir` 从 `<home>/plugins/` 加载；目录乙放在它的项目级 `.claude/skills/feishu-cc/`。没往 `~/.claude`、`~/.claude-ng2` 装任何东西，没写 `settings.json`、`~/.claude.json`。
- 跑前跑后：`claude agents --json --all` 都是 12 条、ID 集合相同，本次起的 8 个短 ID（两次运行各 3 个、`run.ts` 1 个、`ng2` 1 个）一个都不在；`~/.claude/projects/` 的目录列表、`~/.claude/jobs/` 的列表跑前跑后逐行相同；`~/.claude-ng2/projects/` 相同、它的 `agents` 4 条相同；两个信任文件里没有本次任何目录（`fcc-m6-*`、`fcc-e2e-37`、`h37*`）。运行器自己的收尾五项两次都通过（短 ID 停了删了、`projects/` 下只删了按目录甲、乙算出的两个文件夹、信任文件没变、桥接程序两次退出码都是 0、用户 §3.3 的四个目录和 `git status --porcelain` 没变）。
- 续接失败那一项的随机 ID，收尾时 `claude stop`、`claude rm` 回 `No session matching`：适配插件当场已经 `claude rm` 了它（第 2 节），收尾只是照记下的每个短 ID 再做一遍。

## 2. 逐项

每项先写运行器的断言（通过），再写对过的证据（走的哪条路）。键 `om_m6_N` 是运行器发的第 N 句。

1. **注册**：`claude --bg` 打印的短 ID 等于注册的 `launch.jobId`；`sessions/<pid>.json` 的 `sessionId` 对得上；记录里的 `procStart`（`Sat Dec 19 08:05:40 2026`）等于 `sysctl` 读出的；夹具接管、建了话题（日志 `topic.created`）。
2. **话题里一句话**：`om_m6_1` 是 `delivered`；`events.jsonl` 里有 `source: feishu` 的已提交用户块、`committed: false` 的助手块 1 段、`turn.completed`（`interrupted: false`）；转录里 mod 提交的那条（`origin.name` 是 `feishu-cc`）恰一条。
3. **`/feishu xyz`**：驱动插件打出来，回 `飞书：这一版桥接程序还没有 /feishu 的子命令`。
4. **`/resume`、`/Clear`**：`om_m6_2`、`om_m6_3` 都 `rejected`，原因 `agent-refused`，文字分别是“/resume 会让终端换到另一个会话，飞书里不支持……”和“Claude Code 的命令区分大小写，请发 /clear”；两句都不在转录里。
5. **中断**：数到 3000 的长回合在打字时排一句（`om_m6_5`，`sent`），夹具调 `delivery.cancel` 回 `sent`，`om_m6_5` 当场 `rejected`（`interrupted`）；长回合的 `turn.completed` 带 `interrupted: true`；`om_m6_5` 不在转录里。**中断的 `done` 到回合结束 6 毫秒**（两次一样）。
6. **`unknown` 按转录改 `delivered`**：中间人扣下 `om_m6_6~1` 的 `done`，重载 mod，新实例注册，`events.jsonl` 里 `om_m6_6` 先 `unknown` 再 `delivered`。放开扣着的 `done` 之后，桥接程序日志一行 `delivery.report-ignored`（`commandId: om_m6_6~1`、`state: delivered`）：这条迟到的回报到时已经按转录对过账，照规格不再改它。
7. **执行中重载**：`/e2e-slow` 跑 20 秒时排一句（`sent`），重载 mod；`/e2e-slow` 的文件只一行，那句转录里只一条，中间人记下 `om_m6_7~1` 的 `start` 回 `execute` 只一次。对证据时看到：`om_m6_7`（`/e2e-slow` 这一句）最后停在 `unknown`，中间人从没收到它的 `done`（没有 `held` 记录）。这是规格写明的：mod 重载时 Claude Code 停掉旧实例还在等的东西，命令的结果也在内（协议规则 11 引的实测；`run.ts` 同一步的注释“the old load's done may never come”）；按转录对账只管送达的话（§7.2 第 11 条），斜杠命令不对，所以它如实是“不知道执行了没有”。不是缺陷。
8. **飞书发 `/clear` 加一句**：`session.moved` 的 `followed` 为真；那句（`om_m6_10`）的行改到新会话、在新会话的转录里、不在旧的；绑定换到新会话。**票 42 问的 `sessions/<pid>.json` 会不会随 `/clear` 改成新会话：会**。这一步从发 `/clear` 到核对完 286 毫秒，等的就是这份记录写着新会话（`own`）；mod 发出 `session.end`（`clear`）之后 25 毫秒、回报 `/clear` 的 `done` 之后 7 毫秒注册新会话，同一进程、同一实例。
9. **桥接程序重启**：同一实例起来后 827、863 毫秒重新注册；`run2` 用改过的判法（第 6 节）：起来之后、任何请求转到新的桥接程序之前，状态库里这个会话已是 `liveness: attached`、`reported: 1`，即 `setup()` 从存储报了 `attached`；之后一句照常 `delivered`。重启那一刻正挂着的轮询被停下的桥接程序答空（`holder`、`commands: []`），mod 0.8 秒后再来，新的桥接程序回 `register`，于是重新注册。
10. **新开**：`claimSpawn` 到目录乙，日志 `claude-code.ran` 的参数以 `--bg --name feishu-825ad2a3` 结尾、退出码 0；核心里的会话名等于 `jobs/<短 ID>/state.json` 的 `name`；短 ID 就是会话 ID 的前 8 位；第一句 `delivered`、在新会话的转录里。V24 第一项见第 4 节。
11. **目录没被信任**：`spawn-failed`，文字“这个目录还没被 Claude Code 信任：先在电脑终端里进入 <home>/untrusted 运行一次 claude、接受信任提示，再新开”；Claude Code 的原话（日志 `claude-code.spawn-failed`）退出码 1，标准错误 ``Workspace not trusted. Run `claude` in <home>/untrusted once and accept the trust prompt, then retry.``（前面是两行 zsh 的 `(eval):1: can't change option: zle`，§7.7 记过）。信任文件里没有这个目录。
12. **续接被 `claude stop` 的会话**：等它 `detached` 再发一句；`claude-code.ran` 的参数恰是默认命令（`/bin/zsh -i -l -c 'claude "$@"' claude`）加 `--bg --resume <完整会话 ID>`，`configDir` 是 `null`（默认实例不带 `CLAUDE_CONFIG_DIR`）；标准错误 `note: woke session <短 ID> with its saved options (--name, --model).`；那句进同一份转录。
13. **续接失败**：夹具登记一个随机 ID 的会话，一句话 **12.52、12.63 秒后 `failed`**（`resume-failed`，“Claude Code 没能续接这个会话：source session <ID> not found”）；日志依次是 `claude-code.config-dir-guessed`（`configDir` 是默认实例、`configDirEnv: null`）、`claude --bg --resume` 退出码 0、约 11.8 秒后 `claude rm <前 8 位>`；再发一句又走一遍、仍 `failed`；中间人没见到这个会话的注册，没唤醒出空进程。
14. **V23**：第 3 节。
15. **`~/.claude-ng2`**：运行器只读查到已登录、这一步按设计记“没测”；手动那一轮见第 5 节。
16. **全程没有一条命令执行两遍**：中间人记下的 `start` 回 `execute`，11 条命令各一次。
17. **记录里的 `procStart` 等于 `sysctl` 读出的**：每次注册都核对（第 1 项那一行之外，重载、`/clear`、续接之后的注册也核对过）。

状态库里最后不是 `delivered` 的，两次都恰是：`spawn:om_m6_untrusted`（`failed`）、`om_m6_2`、`om_m6_3`、`om_m6_5`（`rejected`）、`om_m6_7`（`unknown`，上面第 7 项）、`om_m6_13`、`om_m6_14`（`failed`，续接失败）。

## 3. V23：持有者的轮询被答之后到下一个轮询到达的最长间隔

中间人从把 `holder` 的回答交给 mod 起、到这个实例的下一个轮询到达止，两次各量到 17 个间隔：

- `run1`：最长 793 毫秒，原始一行 `{"at": 1797667580670, "kind": "gap", "sessionId": "82e9ae1e-b4a4-4238-8929-f14b75dc6267", "instanceId": "17987c99-3cc0-44a7-a5c9-6d39c932a346", "answeredAt": 1797667579876, "arrivedAt": 1797667580669, "ms": 793}`；`run2`：最长 824 毫秒。都是桥接程序重启那一刻（`bridge.stopping` 之后约 30 毫秒）：停下的桥接程序把挂着的轮询答空，mod 隔一会儿再来。
- 其余 16 个最长 12、11 毫秒，中位 7 毫秒：正常的 mod 答完立刻再来。
- 不超过 5 秒，没有推翻决策票 08 的 10 秒，门限不动。没量到的：Claude Code 的事件循环被长工具调用、大转录压住，和睡眠刚醒（§20 第 31 条）；这两次运行里最重的是数到 3000 的回合（被中断）和 20 秒的 `/e2e-slow`，`/e2e-slow` 跑着的时候 mod 照常轮询。样本少（每次 17 个），因为挂着的轮询一挂约 25 秒，只有被答了才有一个间隔。

## 4. V24 第一项、§7.8“对上号”、§19 的 `"model": "haiku"`

- **注册那一刻 `state.json` 里已有 `name`**：两次都是新开的会话先被核心认出（日志 `topic.created` 08:06:28.001、08:16:16.380），适配插件拿到 `claude --bg --name` 的回答在后（`claude-code.ran` 08:06:28.240、08:16:16.547）。回答到之前核心还没有启动凭据（短 ID），能认出只能是按会话名，而会话名是适配插件在注册时读 `jobs/<短 ID>/state.json` 填的，所以那一刻 `name` 已经写好。`ng2` 那一轮同样认出（第 5 节）。只看了这三次，没试图制造“还没写好”的时序。
- **新开会不会像续接那样退出码 0、稍后才 `failed`**（V24 第二项）：没测到。这几次新开要么成功、要么是没信任的目录（退出码 1，当场失败）。
- **`"model": "haiku"`**：目录乙里新开、续接的会话没有 `--model`，转录里助手条目的 `message.model` 是 `claude-haiku-5-5`；续接的标准错误 `with its saved options (--name, --model)`，说明 Claude Code 把设置里的模型记成了任务的选项。目录甲的一次性会话带 `--model haiku`，也是 `claude-haiku-5-5`。
- 顺带看到：`claude stop` 落在新开会话第一回合答出之前时，续接后的转录在用户条目前多一条助手条目，`message.model` 是 `<synthetic>`、正文 `No response requested.`，是 Claude Code 自己补的。M6 交出的中性更新照条目翻，M7 的 `render` 画卡片时可能要认它；记在这里，没改设计。

## 5. 非默认实例 `~/.claude-ng2`

只读查过：`claude auth status` 说已登录，`~/.claude-ng2/.claude.json` 里 `<simples>` 是 `hasTrustDialogAccepted: true`。一次性脚本起一个桥接程序（`claude.config_dirs` 只有 `~/.claude-ng2`，`install.json` 的 `configDirs` 同），mod 装进 `<simples>/fcc-m6-n/.claude/skills/feishu-cc/`、安装配置的 `configDir` 是这个实例，经同一个中间人：

```
registration: … launch {"kind":"background","jobId":"87e09b29"} configDir ~/.claude-ng2 configDirEnv ~/.claude-ng2
spawn ran: argv tail ["--bg","--name","feishu-0c1a9395"] configDir ~/.claude-ng2 code 0
name in core feishu-0c1a9395, in <ng2>/jobs/87e09b29/state.json feishu-0c1a9395
transcript under <ng2>/projects: true; first message there once: 1
claude stop 87e09b29 (CLAUDE_CONFIG_DIR=<ng2>): exit 0
resume ran: argv tail ["--bg","--resume","87e09b29-…"] configDir ~/.claude-ng2 code 0 stderr "note: woke session 87e09b29 with its saved options (--name, --model).\n"
resumed message in the same transcript: 1
```

收尾：`CLAUDE_CONFIG_DIR=~/.claude-ng2 claude stop`、`rm` 都退出 0，它的 `agents` 里没有了；删了 `~/.claude-ng2/projects/` 下按 `fcc-m6-n` 算出的文件夹和目录本身；信任文件里这个目录跑前跑后都没有条目；桥接程序退出码 0。没测：非默认实例的续接失败、`claude-code.config-dir-guessed` 在非默认实例上的那一支（状态库丢了时按 `sessions.config_dir` 推）。

## 6. 运行器改了的三处（c1d441f）

1. **重启那一步的探法探不出东西**。原来起来后马上调一次 `delivery.cancel`，核心回的不是“还没报”就算 `setup()` 报了 `attached`。`run1` 的原话：`{"outcome":"unreachable","reason":"nobody said yet what session 82e9ae1e-… is doing"}`：核心起来时把每个会话的 `state` 清空，`cancel` 先判“还没人说这个会话在做什么”，到不了“还没报”那一判，所以这个断言不论报没报都过。改成：起来之后马上读状态库里这个会话的行，要 `attached`、`reported: 1`，且中间人在桥接程序停下之后还没把任何请求转给新的桥接程序（都是 `cut`），否则判不出、没通过。验证：把适配插件 `setup()` 里报 `attached` 那一句去掉，门槛里的自测这一步没通过；旧探法照样通过（`run1` 已经说明）。
2. **运行器自己的 `claude` 改成异步**。e2e-launch 的 `claude` 是 `execFileSync`，跑 `claude --bg`、`claude stop` 时同一进程里的桥接程序和中间人都停着；停的那段会被算进 V23 的间隔（`claude stop` 那时目录甲的会话正在轮询）。改成子进程、不等它（`dev/acceptance.ts` 的 `claudeAsync`），`ClaudeSide.claude` 返回 Promise，假的跟着改。`run1` 是改之前跑的，最长间隔也只 793 毫秒，没被它撑大；`run2` 是改之后。
3. **读 `claude-code.ran` 之前没等**。这一行在 `claude` 退出时才写，而会话在那之前就注册了（第 4 节），新开、续接、`rm` 三处读日志前都改成等它出现。门槛里的自测在负载下就因此没通过过一次（新开那一步读到空的参数）。

## 7. `run.ts` 连参考桥接程序

`nice -n 15 npm run e2e -w @feishu-cc/mod -- <simples>/fcc-e2e-37 <证据目录>`：**25/25 步通过**，包括 `claude plugin validate`、名单经 Claude Code 自己的解析核对（猜的 30 个名字只有 `fork`、`copy` 解析成别的命令，和票 35 那次逐字相同）、送话、忙时扣住、中断、慢命令、终端 `/clear` 和 `/resume`、桥接程序发 `/branch`、`/clear`、状态栏、桥接程序重启（102 毫秒后重新注册）和出错、执行中重载、事件不缺（57 个）、弹框、停止、协议违规为空（170 条请求和回答）。后台会话 `c27b4d2e` 由它自己停了删了；之后手动删了 `~/.claude/projects/` 下按 `fcc-e2e-37` 算出的文件夹（删前核对里面只有这次的 4 个会话）和目录本身。

## 8. 没测的

- 被后台服务回收之后的续接（要空闲约 74 分钟）：M7 试用时看。
- V23 在事件循环被压住、睡眠刚醒时的间隔（第 3 节）。
- V24 第二项（新开退出码 0、稍后才 `failed`）；真 launchd 环境下的新开、续接（M7 第 8 条）。
- 非默认实例上的续接失败和 `config-dir-guessed`（第 5 节）。
- 飞书里看得见的部分（M7 第 6 条）；这次飞书一侧是本机的假飞书。
