# 12: M6 怎么验收：退出标准各项在哪种会话里跑、谁驱动、怎么判过、证据记在哪；有没有要用户动手的

Type: grilling
Status: resolved
Blocked by: 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11

## Question

1. **契约测试全绿**：票 01 定了契约测试的形状之后，它们在门槛里跑（`npm run check`），还是一部分（要真 Claude Code 的）在门槛外。`docs/plan.md` M6 第 1 条列的只在桥接程序一侧的几项（`start` 回应丢失、长轮询回应丢失、重复命令、断线重连、桥接程序重启后对账、状态库丢失、会话忙时命令停在 `sent`、`unknown` 按转录改成 `delivered`、`blocked` 的会话不续接）各落在哪一层测。
2. **“测试会话注册 → 送进一句话 → 转录产生中性更新 → 中断有效”**：M6 没有飞书里的发话入口和 `render`。真的桥接程序怎么起（照 M5 的验收运行器 `packages/bridge/dev/acceptance.ts` 在进程里起，还是 `feishu-cc run`）；那句话从哪进来（假的 `feishu` 服务、验收夹具直接调核心）；谁接管会话、谁看中性更新（夹具订阅 `session.update`）；中断经票 05 定的那个动作触发。mod 的安装配置（socket 路径、令牌）和桥接程序的 `install.json` 由运行器写在会话临时目录里。
3. **会话从哪来**：一次性会话（会话临时目录里 `--plugin-dir` 加载 mod）够用的项和要后台会话的项各是哪些。续接必须不带参数（§7.7），新开由桥接程序执行 `claude --bg --name`、也不带 `--plugin-dir`，这两项的 mod 只能从项目级 `.claude/skills/` 加载：照 `docs/plan.md` M6 第 6 条，放进已信任的测试目录、测完删掉。“目录没被信任时给提示”那一项要一个没被信任的目录：新建的空目录本来就没被信任，跑一次 `claude --bg` 会不会往用户的配置里写东西，先确认。
4. **“命令执行到一半时让 mod 重载，这条命令不会执行两遍”**：端到端运行对参考桥接程序已经有这一步（`packages/mod/e2e/run.ts` 的 “a reload while a command runs: it runs once, and what was held runs once”），连真桥接程序再跑一遍就算，还是要更多情形（重载撞上 `/clear`、§7.5 没测的那几种）。
5. **新开和续接的端到端**：经 `claude.command`（用户 shell 里的 `claude` 函数，带代理）实跑；续接一个被 `claude stop` 停掉的会话、一个被后台服务回收的会话（§7.7）；续接失败（`state.json` 变 `failed`）怎么造出来。
6. **判过和证据**：看什么判过（运行器的断言、桥接程序的日志、状态库、转录）；结果写进 `docs/research/m6-acceptance.md`（照 M5 的 `docs/research/m5-acceptance.md`）还是只留在票里；运行器的脚本放仓库（门槛外，像 `dev/acceptance.ts`）还是会话临时目录。
7. **要用户动手的**：信任新目录、重新登录 Claude Code、改用户配置目录里的东西，按图的 Notes 都不做；有没有哪一项绕不开它们。M6 收尾前照项目 `CLAUDE.md` 的规矩跑的检查（门槛只跑改过的文件那一条做完之前，是完整检查）算不算在验收里。

需要用户定：否。照计划，M6 的验收全在一次性会话和临时的后台会话里做，不碰用户的配置目录、不用飞书测试应用（`docs/plan.md` M6 第 6 条）；第 7 项要是查出绕不开的，那一步留给用户，其余照做。

## 为什么还没定

- `docs/plan.md` M6 第 6、7 条：测试方式和退出标准；`docs/plan.md` §1 的里程碑表 M6 一行。
- `docs/spec.md` §19“真实应用闭环”的“M5 的验收运行器”：门槛外的开发脚本 `packages/bridge/dev/acceptance.ts`，在进程里起桥接程序，插件根目录带上验收夹具；它不给 mod 令牌，没有 mod 连它。
- `packages/mod/e2e/run.ts` 开头：装 mod 的做法、`claude plugin validate`、参考桥接程序起在 Unix socket 上、一次性后台会话加载 mod（`claude --bg --plugin-dir`，在 Claude Code 已信任的目录）、跑真模型（haiku）、跑完停掉删掉会话。
- `docs/research/local-experiments.md` §9.2 第 4、12 条：工作目录要被信任，信任按实例分开、子目录继承；测试目录放在已信任的 `simples` 下、mod 放项目级 skills，后台会话照常加载。
- `docs/spec.md` §7.7：续接失败时退出码照样是 0，约 10 秒后任务状态才变 `failed`；空闲会被回收、回收后照常续接 [已测试]。
- 项目 `CLAUDE.md` 的 “Working rules”：里程碑收尾前，变异步骤要跑过上次完整检查以来改过的代码；门槛做到之前，完整检查代替。
- 先例：M5 票 14（`docs/tickets/m5-feishu-io/issues/14-exit-run-echo-loop-and-v11.md`）定的验收运行器、夹具和判过的办法。

## 已知的选项

- **起桥接程序**：(a) 扩 M5 的验收运行器，多一种跑法（带 mod 令牌、写 `install.json`、插件根目录加 `src/plugins/claude-code`），夹具负责接管和看更新：和 M5 一套，门槛外；(b) 让 `packages/mod/e2e/run.ts` 能换成真桥接程序（票 01 第 6 项）：一个脚本两种桥接程序，对照最直接。
- **发话入口**：(a) 假的 `feishu` 服务模拟一条话题里的消息：走真的入口和路由；(b) 夹具直接调核心：少一层，测不到入口。
- **证据**：(a) `docs/research/m6-acceptance.md` 记每一步和结果：以后回归有对照；(b) 只在票里记结论：省事，细节丢在会话临时目录。

## 建议（待主会话定）

前提：票 01–11 的定案。M6 不需要飞书测试应用（确认）：M6 不改 `src/plugins/feishu`，没有 `takeover`、`render`、`inbound` 这些飞书里看得见的插件，新加的原因码（`agent-refused`、`moved-to-bound`、`not-answering`）、`spawn-failed` 的文字、`inbound.stuck` 都要到 M7 才有人显示；飞书一侧 M5 已在测试应用上验收过。所以 M6 的验收运行用 M5 自测那套本机假飞书服务（`test/fixtures/feishu-real-plugins/` 的同名夹具），话从假飞书的话题消息进来，走真的入口和路由（选项 (a)），不走夹具直调核心。若 M6 实现真改了 `src/plugins/feishu`，门槛里 M5 运行器的自测（`packages/bridge/test/acceptance.test.ts`）照旧兜住。飞书里看得见的部分全归 M7 第 6 条 S1–S10，这里不抢。

### 1. 各项怎么验
“门槛”= `npm run check` 里的测试；“运行”= 扩出来的验收运行器（第 3 节），门槛外，由主会话或领 M6 验收票的 Opus 实现者手动跑一次；目录甲 = 已信任的 `simples` 下的空测试目录，只放一次性会话（`--plugin-dir` 加载 mod 和驱动插件）；目录乙 = 同级另一个测试目录，项目级 `.claude/skills/feishu-cc/` 放 mod（新开、续接用）。两个目录分开，因为同一会话既从 `--plugin-dir` 又从项目 skills 加载 mod 会注册两份。

| 退出标准 | 怎么跑 | 怎么判过 | 证据 |
|---|---|---|---|
| 契约测试全绿，含计划 M6 第 1 条只在桥接一侧的：`start` 回应丢失、长轮询回应丢失、重复命令、断线重连、重启后对账、状态库丢失、忙时停在 `sent` | 门槛：`packages/bridge/test/` 的 `Side` 两遍（票 01 第 5 项）；只对真桥接程序的在 `Side` 上标出 | 测试通过 | 测试名逐条对到退出标准，写进收尾票的 Comments（照 M5 票 35） |
| `blocked` 不续接；交接中、没有响应、还没执行完、屏障各行和行序；屏障以“已执行”以外了结即解除；`setup()` 只报 `attached`、6 秒后报其余 | 门槛：`core-decide`、核心接缝、宿主接缝（票 04 第 6 项、票 08 第 6 项） | 同上 | 同上 |
| 读进程（`sysctl`）、读记录、执行 `claude` 的薄壳 | 门槛：对真进程、临时目录、假可执行脚本（票 01 第 2 项） | 同上 | 同上 |
| 转录解析成中性更新 | 门槛：夹具由实现者在一次性会话里现造、按白名单脱敏（票 10 第 6 项）；运行再端到端验一次（下一行） | 同上 | 同上 |
| 注册 → 送进一句话 → 中性更新 | 运行，目录甲：假飞书话题里一句话 | 那一行 `delivered`；夹具记下的 `session.update` 有 `source: feishu` 的用户块、助手块（含 `committed: false` 的 `text`）、回合结束；转录里恰一条 mod 提交的条目 | `docs/research/m6-acceptance.md`；原始件在会话临时目录 |
| 中断有效 | 运行，目录甲：长回合中排一句，夹具调 `delivery.cancel(会话, 当前 prompt_id)` | 回 `sent`；排着的那句当场 `rejected`（`interrupted`）；`turn.completed` 带 `interrupted: true`；那句不在转录里；记 D、T 的间隔 | 同上 |
| `unknown` 按转录改成 `delivered`（票 10 第 7 项） | 门槛（适配插件假端口、核心读 `unknown` 行）＋运行：中间人扣下一条 submit 的 `done`，再让 mod 重载 | 新实例注册后那行先 `unknown`，转录条目一到变 `delivered` | 同上 |
| 执行中让 mod 重载，命令不执行两遍 | 运行，目录甲：照 `packages/mod/e2e/run.ts` 的 “a reload while a command runs”，扣 `done` 改由中间人做；重载撞上 `/clear` 只在门槛（票 08 的“实例对不上”） | `/e2e-slow` 只跑一次；扣着的那句转录里只一条；行状态对得上 | 同上 |
| 飞书 `/clear` 后的话进新会话、话题跟过去（票 09） | 门槛（核心接缝、只对真的一边的契约用例）＋运行：话题里连发 `/clear` 和一句话 | 那句的行改到新会话、出现在新会话转录、不在旧的；绑定换到新会话；有 `session.moved` | 同上 |
| 斜杠命令归类（票 07、11） | 门槛（规则 9 从 `inbound.claim` 驱动；适配插件不在时转 `rejected`）＋运行：发 `/resume`、`/Clear` 各一次；别名核对在 mod 的端到端（`catcher/`） | 两句 `rejected`（`agent-refused`），转录里没有 | 同上 |
| 新开（票 06） | 运行，目录乙：夹具调 `inbound.claimSpawn`，走默认 `claude.command`（登录 shell） | 读出短 ID；注册带 `jobId`、名字从 `state.json` 认出；行到 `arrived`，第一句话进新会话转录；补测票 06“没测的”第 1 条 | 同上 |
| 目录没被信任 | 运行：会话临时目录里的新空目录当 cwd 新开 | 回票 06 第 2 项那句中文；之后 `~/.claude.json` 里没有这个目录（只读查） | 同上 |
| 续接被 `claude stop` 的会话 | 运行，目录乙：停掉新开的会话，再从话题发一句 | 续接的 argv 只有 `--bg --resume <完整 ID>`；默认实例不带 `CLAUDE_CONFIG_DIR`；mod 从项目 skills 注册；那句进同一份转录 | 同上 |
| 续接失败 | 运行：夹具登记一个随机 UUID 的会话（绑定、接管、`detached`），发一句 | 约 11–13 秒后那句 `failed`、带票 06 第 5 项的原因；适配插件 `claude rm` 了；再发一句仍失败，没唤醒出空进程（研究 §4.3）；顺带走到 `claude-code.config-dir-guessed` | 同上 |
| 被后台服务回收后续接 | 不在 M6 跑：要空闲约 74 分钟才回收；研究 9.7 第 4 项已 [已测试]，M7 试用时看 | — | 计划 M6 状态写一句 |
| 桥接程序重启 | 运行，目录甲：在进程里停、起桥接程序 | 同一实例 6 秒内重新注册；没有命令执行两遍；`setup()` 从存储报 `attached` | 同上 |
| `/feishu` 没有子命令（票 11 第 1 项） | 门槛＋运行：驱动插件打 `/feishu xyz` | 回“飞书：这一版桥接程序还没有 /feishu 的子命令” | 同上 |
| 记录里的 `procStart` 等于 `sysctl` 读出的 | 运行，目录甲（照 `run.ts` 那一步，换成搬进桥接程序的读法） | 相等 | 同上 |
| “没有响应”的 10 秒（票 08 第 3 项） | 运行：中间人记持有者的轮询被答之后到它下一个轮询到达的最长间隔（从上一个轮询被答起，到下一个到达止；不量两次轮询开始之间） | 记下数；超过 5 秒就按“发现推翻上游决定”回到票 08 | 同上 |
| 非默认实例（票 06“没测的”） | 可选：先只读跑 `CLAUDE_CONFIG_DIR=~/.claude-ng2 claude auth status`，已登录才在目录乙用它新开、续接一轮；没登录就不登录，记“没测” | 续接时 `CLAUDE_CONFIG_DIR` 照原值 | 同上 |
| 收尾检查 | 门槛：`npm run check:changed` 通过、`npm run check:recorded -- --changed` 回 0；整仓完整检查留到 M7 第 8 条之前（项目 `CLAUDE.md`） | 两个命令的结果 | git notes 的记录；计划 M6 状态 |
| mod 自己的端到端 | `packages/mod/e2e/run.ts` 连参考桥接程序再跑一遍：`members.ts` 搬走、`catcher/` 加了，它变了 | 全部步骤通过 | 同上 |

### 2. 门槛里的和手动的
门槛：上表“门槛”各项，加运行器新增的共用代码（夹具插件、中间人）的单元测试；整个 `claude` 跑法没有门槛自测（要真 Claude Code）。手动：运行器的 `claude` 跑法一次（全部步骤一次跑完，预计 10 分钟内）、`run.ts` 一次、收尾检查；造转录夹具属于实现，不算验收。判过两边都看：运行器的断言（每步 通过/没通过，全过以 0 退出），再和状态库、桥接程序日志、转录对一遍，前者说结果，后者说走的哪条路（照 M5）。证据选 (a)：步骤、版本（Claude Code、Node）、耗时、每项结果和“没测的”写进 `docs/research/m6-acceptance.md`；`steps.json`、日志、`events.jsonl`、中间人记录、状态库副本留在会话临时目录，转录不进仓库。spec 里被验到的 [设计] 改 [已测试]。

### 3. 验收运行器要长的
- `dev/acceptance.ts` 加 `claude <home> <目录甲> <目录乙> <证据目录>` 跑法：插件根目录 = `test/fixtures/feishu-real-plugins/`、`src/plugins/`、新的 M6 夹具根目录；不装 M5 的 `acceptance` 夹具（它是假适配插件）。`config.yaml` 预置白名单（一个假 open_id，不配对）、`claude.config_dirs`；`install.json` 写 `token` 和 `configDirs`（票 03 第 6 项）。
- M6 夹具插件：回答 `topic.create`（最简话题头）；目录甲、乙里的会话注册上来就 `bindings.ensure` 加设接管；把 `session.update`、`inbound.state`、`session.moved`、`binding.changed` 逐条写进 `<home>/events.jsonl`；经一个共享模块（照 `test/fixtures/real-feishu.ts` 的 `realFeishu`）把 `delivery.cancel`、`inbound.claimSpawn`、登记假会话交给运行器调。
- 本机 socket 中间人：mod 的安装配置指向它，它转给桥接程序，逐条记请求和回答，能按命令 ID 扣下 `done`（代替参考桥接程序的 `faults.stallDone`）。
- 从 `packages/mod/e2e/run.ts` 导出共用的 `install`、`installDriver`、`claude`、`typed`（票 01 第 6 项）。
- 目录乙的 `.claude/settings.json` 写 `"model": "haiku"`：新开、续接不能带 `--model`，靠项目设置让它们也跑 haiku [推断：第一次跑时看转录的 `message.model` 确认]。

### 4. 实验卫生
- 一律 `nice -n 15`；门槛外跑的测试加 `--test-concurrency=2`。模型 haiku，话只用“Reply with exactly the word: …”、数数和 `/e2e-slow`，不给要动工具读仓库、跑 `claude` 或运行器的话。
- 不碰用户配置：不往 `~/.claude`（或 `~/.claude-ng2`）装 mod、不改 `settings.json`、`~/.claude.json`；`<home>` 在会话临时目录、不超过 64 字节，用户自己 §3.3 的四个目录跑前跑后比对（M5 运行器已有）。
- 不新信任目录：目录甲、乙放在已信任的 `simples` 下（固定名字，不放进 `feishu-cc` 仓库里），没信任的那一步用会话临时目录；遇到信任提示、登录过期就停在那一步，不点、不登录。跑前跑后只读查 `~/.claude.json` 里这几个路径没有 `hasTrustDialogAccepted`。
- 收尾在 `finally` 里：对运行自己记下的每个短 ID `claude stop`、`claude rm`（含新开、续接、失败续接出来的），`claude agents --json --all` 里查不到它们；删目录甲、乙（含项目 skills 里带令牌的 mod）；删 `~/.claude/projects/` 下按目录甲、乙、没信任目录的路径算出的那几个目录，用字面的绝对路径或 `"${X:?}"` 守着，绝不删 `-Users-bytedance-Developer-personal-simples` 本身；`git status` 里不多出东西。
- 不递归、不误伤：运行器只对自己起的会话动手，停、删、续接都按它记下的 ID；每次注册核对进程号属于它起的会话（`sessions/<pid>.json` 的会话对得上）；桥接程序读用户其他会话的记录只读，它们没装 mod 不会注册。驱动运行的会话（主会话或实现者）不以目录甲、乙为工作目录，也不在其中起 `claude`；起出来的会话不再起会话。

### 5. 要不要用户
不要。没有扫码、看手机、本机点允许、信任目录、登录的步骤；不用飞书测试应用。只有两处条件性的：运行中撞上信任提示或 Claude Code 登录过期，或 `~/.claude-ng2` 没登录，就停在那一步、记“没测”，留给用户，其余照跑。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节采纳。两个测试目录都建在已信任的 `simples` 目录下（信任随父目录继承），不新信任任何目录；撞上信任提示、登录过期或非默认实例没登录时停在那一步留给用户。写到哪按建议各条，在 to-spec 一步统一写。

写到（2026-12-18，to-spec）：`docs/spec.md` §19“M6 的验收运行器”、§21 V23、V24；`docs/plan.md` M6 第 6、7 条；`docs/tickets/m6-claude-code/brief.md`“在哪里测”。
