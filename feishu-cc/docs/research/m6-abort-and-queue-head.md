# M6 实测：中断之后，扣着的下一句和“回合以中断结束”谁先到桥接程序

> 日期：2026-12-18 晚（本机时间）。回答 `docs/tickets/m6-claude-code/issues/02-measure-abort-and-queue-head.md` 的四问；结论供票 05（中断的入口、存放和撤回时机）用。
>
> **环境**：Claude Code 2.1.353，模型 haiku（`--model haiku`），默认配置目录 `~/.claude`，用户平时的设置（bypass 模式、用户级 Stop 钩子 `sound.py`、公司托管设置）原样生效。测时 1 分钟负载约 12–15（同一台机器上别的会话在跑），所有驱动进程都在 `nice -n 15` 下跑。
>
> **做法**：端到端运行（`packages/mod/e2e/run.ts`）里“a busy session holds a submit; aborts hit only the named turn; idle runs the held submit”那一步的一次性变体，放在会话临时目录，不进仓库：
> - 驱动 `drive.ts` 直接用仓库里的参考桥接程序（`packages/mod/e2e/bridge.ts` 的 `ReferenceBridge`，开着接管，所以 `text` 事件照常发）和 mod 的安装函数（`packages/mod/src/install.ts`），没改它们；mod 拷进会话临时目录，用 `--plugin-dir` 载入一个 `claude --bg` 一次性后台会话。会话的工作目录是已信任的 `simples` 目录下临时建的空子目录 `m6-02-probe`（信任随父目录继承，没有新信任任何目录），测完删掉；每个后台会话测完都 `claude stop`、`claude rm`。
> - 每一轮：桥接程序发一句长任务（“从 1 数到 3000”），等到 `turn.start` 和第一段 `text`，再随机等 0–2 秒，发第二句（“Reply with exactly the word: after”）；等 mod 的长轮询在 `held` 里报出它（mod 扣着它，会话忙），然后桥接程序排一条 `abort`（带这个回合的 `turnId`），记下这一刻为 0。之后从桥接程序的请求日志里读三样东西被处理的先后和时刻：`abort` 的 `done`（记作 D）、带这个回合 `turn.complete` 的事件请求（T）、为扣着那句发来的 `start`（S）；另记 `abort` 的 `start` 被回 `execute` 的时刻（X）。先后按日志里的位置判定（同一毫秒的也分得出先后），间隔按毫秒时间戳算。参考桥接程序在同一个进程里顺序处理请求，所以“日志里的先后”就是“到达并被处理的先后”。
> - 跑法有五种：`observe`（只看，不撤回，扣着那句照常执行）；`rule8`（桥接程序变体照规则 8 撤回：D 说 `aborted` 或 T 到达，哪个先到就在那一刻调 `withdraw`）；`early`（在回 `abort` 的 `start` 为 `execute` 的那一刻撤回）；`tool`（长任务换成让模型跑 `sleep 40` 的 Bash 命令，在命令执行中中断）；`esc`/`esc2`（不发 `abort`，而是用一个 Python 伪终端 `claude attach` 到这个后台会话，像人一样按 Esc；`esc2` 扣着两句。Esc 之后 Claude Code 在有人在终端输入之前拒收插件提交，所以每轮之后在伪终端里打一句话、回车，再进下一轮）。
> - 出错的结束原因另用一个一次性后台会话测：`--model claude-nonexistent-model-0`（只是启动参数，不写设置；测后确认 `~/.claude/settings.json` 的 `model` 仍是 `opus`），发 5 句。
>
> **证据**：会话临时目录 `/private/tmp/claude-501/s/175387758218/scratchpad/m6-02/`，不进仓库，重启或清理后会消失。`trial/`、`run1/`–`run4/`、`err1/` 各是一次运行（`rows.jsonl` 每轮一行，`bridge-log.json` 是参考桥接程序的完整请求日志，`driver.log`，`session.json` 是 mod 的注册）；`abort-rows.json` 是飞书中断 103 轮的汇总；`drive.ts`、`err.ts`、`attach.py`、`order.py` 是脚本。各次的后台会话：trial `4814140e`、run1 `75b12bec`、run2 `4e9af38b`、run3 `aff1d98a`、run4 `276b9485`、err1 `009982fc`，都已停止并清除；转录留在 `~/.claude/projects/-Users-bytedance-Developer-personal-simples-m6-02-probe/` 下。

## 0. 结论速览

| 问题 | 结论 | 标签 |
|---|---|---|
| 飞书中断（`abort`）之后三样的先后 | 103 轮：D→T→S 67 轮，D→S→T 35 轮，S→D→T 1 轮。T 和 S 几乎同时到（S−T 中位 5 ms，36 轮 S 在 T 之前或同一毫秒先被处理）；D 一般比两者早 0–3.3 秒，但回合一中断就立刻结束的那些轮里 D 和 S 只差几毫秒，有 1 轮 S 比 D 早 1 ms | [已测试] |
| 照规则 8 撤回挡不挡得住 | 不能保证。只靠 T：35% 的轮挡不住。D、T 先到为准：`rule8` 跑法 30/30 挡住，但同样条件下 `observe` 跑法里有 1/103 轮 S 先于 D 到，那一轮照规则 8 也挡不住 | [已测试] |
| 提前到哪一刻才挡得住 | 回 `abort` 的 `start` 为 `execute` 那一刻（X）：S 比 X 晚 14 ms 到 6.7 s（103 轮，最小 14 ms），`early` 跑法 5/5 挡住；这一刻之后 mod 才会去中断，扣着的那句只会在会话空闲之后才问 `start`，所以先后有因果保证 [推断：因果部分]。发出 `abort` 那一刻更早，自然也挡得住 | [已测试] + [推断] |
| `turn.complete` 的 `reason` | 飞书中断 `aborted`（103/103，含工具执行中 6 轮）；终端按 Esc `aborted`（11/11）；正常结束 `answer`（90/90）；出错（模型不存在，API 回 `model_not_found`）`error`（5/5）；`refusal` 没触发到 | [已测试]；`refusal` [文档：类型声明] |
| Esc 之后扣着的那句 | 11/11 被 Claude Code 拒收：桥接程序回了 `execute`，mod 报 `dropped`，原因 “the session was stopped and nobody has sent input since”；扣着两句时两句都被拒收（5/5）。S 一律先于 T 到（11/11），早 0–2576 ms | [已测试] |
| 意外 1 | 中断落在 Bash 命令执行中时，命令没有被杀，转成后台 shell；它跑完后 Claude Code 自己开一个回合（转录里用户条目的 `origin` 是 `{kind:'task-notification'}`），扣着的话排在这个回合后面（6 轮里 2 轮，晚了 5.0 s、6.7 s） | [已测试] |
| 意外 2 | 飞书中断时 `abort` 的 `done` 在执行后 3–40 ms 就到，而 `turn.complete` 和会话变空闲要再等 0–3.3 秒（中位 1.1 s）；这段时间会话一直报 `busy` | [已测试] |

## 1. 飞书中断：三样东西的先后

### 1.1 汇总（103 轮）

`observe` 62 轮（trial 2、run1 20、run2 15、run3 25）、`rule8` 30 轮（run1 15、run3 15）、`tool` 6 轮（run2）、`early` 5 轮（run1）。时刻都从桥接程序排上 `abort` 那一刻算，单位 ms。

| 量 | 最小 | 中位 | 90% | 最大 |
|---|---|---|---|---|
| X：`abort` 的 `start` 回 `execute` | 10 | 16 | 33 | 148 |
| D − X：`abort` 的 `done`（`aborted`）晚于 X | 3 | 5 | 14 | 40 |
| T − D：`turn.complete` 晚于 D | 0 | 1086 | 2408 | 3329 |
| S − D：扣着那句的 `start` 晚于 D | −1 | 1154 | 2513 | 6678 |
| S − T：扣着那句的 `start` 晚于 T | −1 | 5 | 22 | 6678 |
| S − X：扣着那句的 `start` 晚于 X | 14 | 1158 | 2522 | 6693 |

先后（按日志位置）：

| 先后 | 轮数 |
|---|---|
| D → T → S | 67 |
| D → S → T | 35 |
| S → D → T | 1（run2 `observe-1`） |

- S 在 T 之前被处理的 36 轮，两者都在同一毫秒或只差 1 ms：T 和 S 是 mod 在回合结束时几乎同时发出的两个请求（`turn.complete` 钩子交给发件箱，紧接着 `session.state` 变空闲触发 `pump` 问 `start`，`packages/mod/src/instance.ts`、`packages/mod/src/commands.ts` 的 `activityChanged`），走两条连接，谁先到不定。
- 回合一中断就立刻结束（T − D ≤ 10 ms）的 20 轮里，有 13 轮 S − D ≤ 10 ms；S 比 D 早到的那 1 轮就在其中。
- 回合迟迟不结束的那些轮（T − D 达 1–3.3 s），D 远早于 S。为什么回合中断后还要拖 1–3 秒才结束没查。不是用户的 Stop 钩子（约 2 秒的 `sound.py`）：run1 转录里 27 条 `stop_hook_summary` 恰好对应 27 个正常结束的回合，中断的回合不跑 Stop 钩子。

### 1.2 S 先于 D 的那一轮（run2 `observe-1`，原始日志）

```
216     0 enqueue a-observe-1
217    13 start   a-observe-1 → execute
219    29 start   q-observe-1 → execute
220    30 done    a-observe-1 {outcome: aborted}
222    30 events  [turn.complete aborted]
223    49 events  [activity idle, activity busy]
```

`$.turn.abort` 返回（mod 据此报 `done`）和回合结束、会话空闲（mod 据此问 `start`）几乎同时发生，两者之间没有先后保证。规则 8 的“`abort` 回报 `aborted` 之后撤回”在这一轮就晚了 1 ms，扣着的那句执行了。

### 1.3 照规则 8 的撤回（`rule8`，30 轮）

30 轮都在 D 到达时撤回（D 每轮都先于 S 和 T），扣着那句的 `start` 都被回 `void`，转录里没有它。所以这 30 轮挡住了；但它和 `observe` 是同一个分布，`observe` 的 62 轮里出现过 1 次 S 先于 D，`rule8` 碰上那种轮也挡不住。

### 1.4 在 `abort` 的 `start` 回 `execute` 时撤回（`early`，5 轮）

5/5 扣着的那句被回 `void`。S − X 在全部 103 轮里最小 14 ms。为什么有保证 [推断]：桥接程序回 `execute` 之前 mod 没有调 `$.turn.abort`；只要回合还在跑，会话就不空闲，mod 只在空闲后才为扣着的那句问 `start`（`packages/mod/src/commands.ts` 的 `drainedOne` 只在 `claimNext` 读到空闲时取下一条），那是同一实例更晚发出的请求，规则 14 要求按到达顺序处理，所以它一定在撤回之后。例外只有回合自己先结束了、中断落空（`abort` 回 `stale`）：这时扣着的话照样被撤回，虽然没有回合被中断。这次实验没碰上 `stale`，这一条没测。

### 1.5 工具执行中中断（`tool`，6 轮）

6 轮的 `reason` 都是 `aborted`，D 都先于 S（S − D 5–6678 ms），其中 2 轮 S 先于 T（同一毫秒）。中断时正在跑的 `sleep 40` 没有被杀：转录里那条 Bash 的工具结果变成 “Command running in background with ID: …”，和 `docs/research/local-experiments.md` §7 第 3 条一致。新看到的是：这个后台命令跑完时，Claude Code 往会话里排一条 `<task-notification>`，会话空闲时自己开一个回合处理它（用户条目的 `origin` 是 `{kind:'task-notification', producer:'session-task', …}`），mod 照常报 `turn.start`、`text`、`turn.complete`（`answer`）。tool-3、tool-5 两轮里，上一轮留下的后台命令恰好在中断后跑完，这个自动回合在中断后 108 ms 开始，扣着的那句等它结束才问 `start`（晚了 5.0 s、6.7 s）。

## 2. 终端按 Esc

| 跑法 | 轮数 | Esc 后 T 到达 | Esc 后会话空闲 | 扣着的第一句 S | 结果 |
|---|---|---|---|---|---|
| `esc`（扣一句） | 6 | 390–2637 ms | 59–69 ms | 61–73 ms，6/6 先于 T | 6/6 `execute` 后 `dropped` |
| `esc2`（扣两句） | 5 | 79–153 ms | 67–105 ms | 67–105 ms，5/5 先于 T（或同一毫秒先处理） | 第一句 5/5 `dropped`；第二句 S 在 85–153 ms，3 轮先于 T（其中 1 轮同一毫秒）、2 轮晚于 T，5/5 `dropped` |

- 时刻从驱动向伪终端写 Esc 那一刻算。`reason` 11/11 是 `aborted`，和飞书中断一样，适配插件分不出是哪一路，也不用分。
- 拒收的原文：`{"outcome":"dropped","reason":"the session was stopped and nobody has sent input since"}`，和 `docs/research/local-experiments.md` §7 第 5 条一致：`docs/plan.md` M6 第 1 条说的“终端按 Esc 的路径由 Claude Code 自己拒收兜住”复核成立。
- 但兜住的方式是“确认后被拒”，不是“撤回”：会话一按 Esc 就变空闲，mod 立刻为扣着的话问 `start`，比 `turn.complete` 早到（11/11）。照规则 8 靠事件撤回，扣着的第一句总是来不及，后面的几句看先后，有的被撤回、有的被拒收。两种都没执行。
- 每轮之后在终端打一句话，下一轮插件提交照常执行：拒收在有人输入之后解除，复核了 `docs/plan.md` 验收表 S4 的前提。
- 为什么 `esc` 那 6 轮的 T 晚了 0.4–2.6 s、`esc2` 那 5 轮只晚 0.1 s，没查。

## 3. `turn.complete` 的 `reason` 取值表

| 结束方式 | `reason` | 次数 |
|---|---|---|
| 飞书中断（mod 调 `$.turn.abort`），模型在输出时 | `aborted` | 97 |
| 飞书中断，Bash 命令执行时 | `aborted` | 6 |
| 终端按 Esc | `aborted` | 11 |
| 正常结束（含后台命令跑完后 Claude Code 自己开的回合） | `answer` | 90 |
| 出错：`--model claude-nonexistent-model-0`，转录里 5 条 `isApiErrorMessage: true`、`error: "model_not_found"`；mod 的提交仍是 `accepted` | `error` | 5 |
| 模型拒答 | `refusal`：没触发到，只有类型声明（`packages/mod/types/claude-code.d.ts` 的 `TurnCompleteReason`：`'answer' \| 'aborted' \| 'refusal' \| 'error'`） | 0 |

适配插件据此译 `TurnEnd.interrupted`（`packages/bridge/src/core/model.ts` 的 `TurnEnd`）：只有 `aborted` 是 `true`，其余 `false`，原文放 `reason` [已测试：取值；设计归票 05、08]。

## 4. 没测的

- `abort` 回 `stale`（回合在中断送到前自己结束）时提前撤回的后果；这次 103 轮都是 `aborted`。
- `done` 的回答丢了、mod 过退避再报（1 s 起）时的先后：照代码 S 必然先于重报的 D [推断]。
- 真桥接程序：它按实例串行处理请求（`docs/spec.md` §5.2“本机接口”），先后同参考桥接程序；但它的 `done` 处理要经适配插件、再调核心的 `sessions.setState` 才撤回，这段异步若不在同一个按实例串行的队列里做完，S 可能在撤回之前被回答 [推断]。
- 负载更低或更高时的分布；Linux。
- 会话在等人操作（权限框、选择题）时的中断。
