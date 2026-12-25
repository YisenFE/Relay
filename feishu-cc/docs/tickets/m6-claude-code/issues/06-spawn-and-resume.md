# 06: 新开和续接：`claude` 怎么调、输出怎么读；凭据落库之前崩溃的那一次怎么补回；续接静默失败怎么尽早知道；实例和 `CLAUDE_CONFIG_DIR` 的原值记在哪

Type: grilling
Status: resolved
Blocked by: 01, 03

## Question

1. **调用 `claude`**：经配置 `claude.command` 调（§3.4：默认经用户的交互式登录 shell，标准输入接 `/dev/null`，15 秒超时），按实例处理 `CLAUDE_CONFIG_DIR`（默认实例删掉，其他实例设成对应目录）。`claude.command` 现在不在配置的校验里：没写时的默认值是写死 `/bin/zsh`（§16.2 的样子）还是运行时取 `$SHELL`；它是数组还是一条命令行。输出 `backgrounded · <短 ID> (…)` 怎么解析，前面多一行 `note: woke session …` 时（§7.7）也认得。
2. **新开**（`{ op: 'spawn', cwd, name }`）：在 `claude.config_dirs` 的第一个实例、选定目录执行 `claude --bg --name <会话名>`，回 `{ ticket: 短 ID }`；目录没被信任（退出码 1、`Workspace not trusted …`）、超时、解析不出短 ID 时回 `{ failed: 原因 }`。原因写中文给人看，还是回一个代码、由 M7 发提示的插件写中文（`docs/plan.md` M7 第 0 条：`spawn-failed` 的原因文字现在是英文原话）。
3. **凭据落库之前崩溃**：核心先落库、后问适配插件；问了、凭据还没记下时崩溃，重启后这一行只能等 2 分钟到点 `failed`。`claude --bg` 的输出读到之前 mod 已经带凭据注册、核心记在内存里的那一种（`Parts.tickets`）重启后也一样。§4.4“落库”和 §7.8 说“按会话名在 `claude agents --json` 里找”，可核心没有让适配插件报“找到了”的动作。(a) 核心在 `recover` 时对还停在 `launching` 的行经 `agent.adapter` 发一个“按名字找”的请求；(b) 适配插件在 `setup()` 里自己扫 `feishu-` 开头的会话名，经一个新的核心动作报上（它要读核心的行才知道哪些在等）；(c) 接受 2 分钟到点 `failed`，留在 §20。
4. **续接**（`{ op: 'resume', sessionId }`）：在会话原来的工作目录执行 `claude --bg --resume <完整会话 ID>`，不带别的参数，`CLAUDE_CONFIG_DIR` 照搬注册时报的原值（§3.4）。原值（协议 `Registration.configDirEnv`）核心的 `sessions` 不存（`packages/bridge/src/core/model.ts` 的 `Registration`），记在适配插件的存储里还是核心多存一列；状态库丢了、没有原值时怎么续接。
5. **续接静默失败**：退出码不可信，约 10 秒后 `<配置目录>/jobs/<短 ID>/state.json` 变成 `failed`（§7.7：“看到 `failed` 就立即按失败处理，不等 2 分钟”）。核心的 `resume` 只收“已发起”或立即失败，回过“已发起”之后没有动作能说“失败了”。(a) 适配插件晚些回答：盯着 `state.json` 直到注册上来、`failed` 或十几秒，再回 `true` 或 `{ failed }`；(b) 核心加一个“续接失败了”的动作；(c) 不管，等 2 分钟。
6. **`resumeOnce` 的窗口**：`docs/plan.md` M4“以后再议”：续接静默失败时，那次续接的 2 分钟里后到的话不再发起新的续接，各自等满自己的 2 分钟才 `failed`（`packages/bridge/src/core/spawn.ts` 的 `resumeOnce`）。第 5 项定了之后还剩哪些情形（退出码 0、`state.json` 也没变 `failed`、就是不注册），改不改。
7. **实例记不记**：§4.4“落库”写 `spawn` 字段里有“实例”；票 37 定了实例不在核心、“要记就记在它自己的存储里（M6）”（§4.3“票 37 的实现”的“`spawn` 字段”）。第 3 项按名字找时要知道在哪个实例里找；`claude.config_dirs` 在问了之后改过时找错地方。记不记、记在哪。

需要用户定：否。“新开只能选信任过的目录”“退出码不可信、以注册为准”都已定（§20 第 10 条、§7.7）。

## 为什么还没定

- `docs/plan.md` M6 第 5 条：新开 `claude --bg --name <会话名>`，按输出里的短 ID 对号；续接不带别的参数，退出码不可信，以注册为准，任务状态变成 `failed` 时立即按失败处理，目录没被信任时给提示；经 `claude.command` 调用。M6 第 1 条“开会话路径”：崩溃那一次“适配插件按会话名在 `claude agents --json` 里找到短 ID 后怎么告诉核心（核心现在没有这个动作），在这里定；‘实例’（用哪个配置目录启动）记不记、记在哪里，也在这里定”。
- `docs/spec.md` §4.3“票 37 的实现”的“新开”：“代价是问了适配插件、凭据还没落下时崩溃的那一次，重启后只能等 2 分钟到点 `failed`（按会话名在 `claude agents --json` 里找是 M6 适配插件的事，§7.8）[设计]”；“第一步”：早登记的凭据记在 `Parts.tickets`，“内存里的只活到桥接程序停”。
- `docs/spec.md` §4.3“票 35 的实现”的“续接”：处理函数回 `true`（已发起）或 `{ failed: 原因 }`（立即失败）；在途记在内存；过了上限还没登记上，下一句话再发起一次。`packages/bridge/src/core/model.ts` 的 `AdapterAnswer`、`SessionRequest`、`LaunchRequest`。
- `docs/spec.md` §7.7、§7.8 的实测：短 ID 是会话 ID 的前 8 位；`--name` 出现在 `claude agents --json` 里；`--bg --session-id` 被忽略；续接失败时退出码照样是 0，约 10 秒后 `state.json` 变 `failed` [已测试]。
- `packages/bridge/src/host/config-schema.ts` 的 `Config.claude` 只有 `config_dirs`；`docs/spec.md` §16.2 的默认配置里有 `command: [/bin/zsh, -i, -l, -c, 'claude "$@"', claude]`，§3.4 写的是 `$SHELL -i -l -c …`。
- `docs/spec.md` §3.4“launchd 环境”：从登录 shell 取环境也拿不到用户 `claude` 函数里加的代理变量，所以要经交互式登录 shell 调用；干净环境下 shell 启动约 2 秒 [已测试]。

## 已知的选项

- **`claude.command` 的默认**：(a) 运行时按 `$SHELL` 拼：换了 shell 的用户也对；launchd 下 `SHELL` 可能没有（LaunchAgent 只给 `HOME`、`PATH`，§3.4）[推断]；(b) 写死 `/bin/zsh`：macOS 默认 shell，`install` 再按检测结果写进配置（M7）。
- **崩溃的窗口**：(a) `recover` 时发“按名字找”：核心多一种 `op`、多一段恢复逻辑，凭据还是走原来的“记下凭据”那一步，两种窗口（崩溃、早登记）一起补上；(b) 适配插件扫：核心多一个由适配插件调的动作，适配插件要读核心的 `inbound` 行；(c) 不补：用户看到的是 2 分钟后那句话 `failed`，点“重新发送”会再新开一个，后台多一个没有话题的会话 [推断]。
- **续接失败**：(a) 晚回答：不改核心，回答时刻对核心本来就不确定（`resumeOnce` 的在途从发起算），十几秒里会话注册上来时 `setLiveness` 已经让话落定；(b) 新动作：适配插件回过“已发起”之后还能改口，核心多一种转换；(c) 不管：最多多等 110 秒。
- **原值存放**：(a) 适配插件存储，按会话一个键，和成员一起改；(b) 核心 `sessions` 多一列：核心表多一个 Claude Code 专有的字段，和需求 §11 的方向相反 [推断]。

## 建议（待主会话定）

实测见 `docs/research/m6-spawn-and-resume.md`（Claude Code 2.1.353，下称“实测”加节号）。对未定的票的假设：票 01 给适配插件一个读 Claude Code 文件（`jobs/<短 ID>/state.json`、`sessions/*.json`）和执行 `claude.command` 的端口，测试里可换成假的；票 03 的成员存储能回答“这个会话有没有成员注册上来”，持久的那部分放在适配插件的存储（`plugin_kv`）里。

1. **调用 `claude`**
   - 建议：`claude.command` 是字符串数组（argv），桥接程序把参数接在后面，不经任何字符串拆分；没配置时默认值在运行时拼成 `[<登录 shell>, -i, -l, -c, 'claude "$@"', claude]`，登录 shell 取 Node 的 `os.userInfo().shell`（账户记录），取不到才用 `/bin/zsh`。不取 `$SHELL`。输出只读标准输出，逐行找 `^backgrounded · ([0-9a-f]{8})( · .*)? \(`；标准错误整段记日志、不解析。
   - 理由：`env -i` 下 `SHELL` 为空，`os.userInfo().shell` 仍得 `/bin/zsh`，和 `dscl` 一致（实测 §1.2）；换过 shell 的用户也对，不用等 M7 的 `install`。带名字时输出多一段 ` · <名字>`（实测 §2.2），`note: woke session …` 在标准错误、不在标准输出（实测 §4.1），交互式 zsh 的 `can't change option: zle` 也只在标准错误（实测 §1.1），所以只读标准输出、按行匹配就够。耗时：冷启动 3.63 秒，之后 0.13 秒；新开 1.34 秒（含拉起后台服务），续接 0.93 秒，15 秒超时宽裕（实测 §1、§2、§4）。
   - 代价：`-i -l -c` 和 `"$@"` 是 bash、zsh 的写法，fish 用户要自己配 [推断]；默认值不在配置文件里显示（`feishu-cc doctor` 可以打印实际用的那条）。
   - 写到哪：§3.4“所以”第二条改成上面的默认和取法、补上实测数字；§16.2 的 `command` 注释改为“不写时按账户的登录 shell 拼”；§7.7、§7.8 改正“先输出 `note:`”为“标准错误里”、补 ` · <名字>`；`packages/bridge/src/host/config-schema.ts` 的 `Config.claude` 加 `command`（至少一项的字符串数组，可缺省）写成实现票。

2. **新开的失败原因**
   - 建议：适配插件回 `{ failed: 中文句子 }`，给人看，原话（标准错误首行、退出码）只进日志 `claude-code.spawn-failed`。三种：目录没被信任（退出码 1 且标准错误以 `Workspace not trusted` 开头）→“这个目录还没被 Claude Code 信任：先在电脑终端里进入 <目录> 运行一次 claude、接受信任提示，再新开”；15 秒没结束 →“启动 Claude Code 超过 15 秒没有结果”；其余（退出码非 0、标准输出里找不到短 ID）→“启动 Claude Code 失败（退出码 N）：<标准错误首行>”。M7 的插件原样显示 `spawn-failed` 的 `text`，不再翻译。
   - 理由：不信任时退出码 1、标准输出为空、提示在标准错误，0.70 秒，且不会顺手信任目录（实测 §3）。“该怎么补救”是 Claude Code 的知识，只有适配插件知道；中性的 M7 插件拿到代码也得再问适配插件才能写出“运行一次 claude” [推断]。
   - 代价：给人看的文字散在适配插件里，不和 M7 的提示文字放一处；`docs/plan.md` M7 第 0 条“原因文字现在是英文原话”那句要改。
   - 写到哪：§7.8“目录必须已被信任”补这三种原因和文字的归属；`docs/plan.md` M7 第 0 条改一句。续接的立即失败（第 4、5 项）用同一套文字。

3. **凭据落库之前崩溃**：选新的 (d) **注册时按会话名认**，不选 (a)(b)(c)。
   - 建议：适配插件收到 `launch.background` 的注册时，读 `<configDir>/jobs/<jobId>/state.json` 的 `name`，填进核心已有的 `Registration.name`（`packages/bridge/src/core/model.ts` 的 `Registration`，现在适配插件没有来源）。核心 `src/core/spawn.ts` 的 `ticketRegistered` 改成按凭据**或**会话名找还没记下会话的开会话行。既然按名字就认得出，`Parts.tickets`（早登记的内存表）可以删掉；`launchAnswered` 要改成只在进度还是 `launching` 时写 `launched`，免得把已经 `arrived` 的退回去。
   - 理由：`state.json` 里有 `name`（`nameSource: user`），命令返回时已写好（实测 §2.4）；续接后名字仍在（实测 §4.1）。每一行在问适配插件之前就落了会话名（§4.3“票 37 的实现”的“新开”），mod 在桥接程序回来 5 秒内会重新注册（协议规则 18），每次注册都带 jobId，所以“问了、凭据没落下就崩溃”和“早登记、内存丢了”两种窗口都由重启后的那次注册补上，不用 `claude agents --json`（经 shell 0.26–1.41 秒，实测 §1.3）、不用新 `op`、不用恢复逻辑、不用记实例。名字按尝试取，“重新发送”新开尝试后旧名字不认，和凭据一样（`sessionName`）。
   - 代价：核心改两个函数加测试（崩溃窗口那一半现在没构造，§4.3 写着“下面的代价那一半没构造”，改完要补）；适配插件每次后台会话注册多读一个文件；用户手动起名恰好是 `feishu-` 加 8 位十六进制、又恰好有行在等，会被误认 [推断：可以不计]。名字在注册时已在 `state.json` 是推断，实现票里用端到端运行确认。
   - 写到哪：§4.3“票 37 的实现”的“新开”删掉“代价是……只能等 2 分钟”、“第一步”改成按凭据或会话名找、删 `Parts.tickets`；§4.4“落库”删“实例”和“按会话名在 `claude agents --json` 里找”；§7.8“对上号”改成按注册时读到的会话名；§20 不加条目。

4. **续接与 `CLAUDE_CONFIG_DIR` 原值**
   - 建议：原值存适配插件的存储，按会话一个键（`configDirEnv` 和 cwd 一起），注册时值变了才写；随票 03 的成员存储一起放更好。续接时：有原值照搬（`null` 即删掉变量）；没有（状态库丢了）时按核心 `sessions.config_dir` 推：等于 `$HOME/.claude` 就删掉变量，否则设成它，并记日志 `claude-code.config-dir-guessed`。续接之前先看 `jobs/<短 ID>/state.json`：是 `failed` 就先 `claude rm <短 ID>`（见第 5 项）。
   - 理由：核心 `sessions` 加一列 Claude Code 专有字段，和需求 §11 的方向相反（票里已列）；推导只在一种情形错：显式设成 `~/.claude` 的实例（§3.4 第 1 条，没登录，实际不会有人用）[推断]。
   - 代价：适配插件多一种持久键，遗忘会话时（§9.6）要一起删。
   - 写到哪：§3.4“在这个底子上”补“原值存在适配插件存储、丢了按 `config_dir` 推”；§7.7“续接”补同样一句。

5. **续接静默失败**：选 (a) 晚回答。
   - 建议：`claude --bg --resume` 退出码 0、读到短 ID 之后，适配插件每秒读一次 `jobs/<短 ID>/state.json`，最多 20 秒：`state` 是 `failed` 且 `updatedAt` 不早于发起时刻 → `claude rm <短 ID>`，回 `{ failed: "Claude Code 没能续接这个会话：<detail>" }`；会话有成员注册上来 → 回 `true`；20 秒到 → 回 `true`，剩下交给 2 分钟。处理函数被中止（适配插件停用、重载）时回 `true`，不抛。
   - 理由：失败在发起后 10.6–13.2 秒才写进 `state.json`（实测 §4.2、§4.4），20 秒盖得住。**新发现**：失败的任务记录不清掉，下一次续接会“唤醒”它，起一个同 ID、没有对话内容的进程，86 秒都不变 `failed`（实测 §4.3）；装了 mod 它会注册上来 [推断]，桥接程序会把话送进一个空会话。所以看到 `failed` 必须 `claude rm`，续接前也先查。核心不改：`resume` 的回答时刻本来就不定，`resumeOnce` 的在途从发起算，会话注册上来时 `setLiveness` 已经让话落定（`packages/bridge/src/core/spawn.ts` 的 `startResume`）。
   - 代价：一次续接占一个处理函数最多 20 秒；处理函数被中止时抛错会被核心当立即失败、把等续接的话全转 `failed`，所以“中止回 `true`”必须写进实现票并测。
   - 写到哪：§7.7“退出码不可信”一条补 20 秒、`updatedAt`、`claude rm` 和“唤醒失败记录”的实测；§4.3“票 35 的实现”的“续接”补一句“适配插件可以晚回答”；不改协议。

6. **`resumeOnce` 的窗口**：不改。
   - 理由：第 5 项之后剩下的是“退出码 0、没 `failed`、进程在跑、就是不注册”（这个实例没装 mod、版本不符、连不上桥接程序）。这时再发一次续接只会唤醒同一个在跑的任务，帮不上忙 [推断]；各自等满 2 分钟再 `failed` 是对的。
   - 写到哪：`docs/plan.md` M4“以后再议”的 `resumeOnce` 一条标“M6 票 06 定：不改”，指向 §7.7。

7. **实例记不记**：不记。
   - 理由：第 3 项按注册时的会话名认，不用知道去哪个实例找；新开用问的那一刻的 `claude.config_dirs[0]`，之后改配置不影响已发起的；续接用注册报的原值（第 4 项）。
   - 写到哪：§4.4“落库”删“实例”；§4.3“票 37 的实现”的“`spawn` 字段”删“要记就记在它自己的存储里（M6）”，改成“不记，见 §7.8”。

没测、要在实现时补的：mod 注册那一刻 `state.json` 是否已有 `name`；新开会不会稍后才 `failed`；非默认实例和真 launchd 环境下的同一流程（实测 §5）。都不需要用户动手。

## Answer

定（2026-12-18，主会话）：照上面“建议”一节逐条采纳，没有改动。理由就是建议里写的，主会话核对过证据（`docs/research/` 里对应的实测文件）。写进规格、计划和协议的去处按建议各条的“写到”，在 M6 的 to-spec 一步统一写，写完在这里补一行指向。

写到（2026-12-18，to-spec）：`docs/spec.md` §3.4（`claude.command`、`CLAUDE_CONFIG_DIR` 原值）、§4.3“票 35 的实现”的“续接”和“票 37 的实现”的“`spawn` 字段”“新开”“第一步”、§4.4“落库”、§7.7、§7.8、§16.2、§21 V24；`docs/plan.md` M6 第 3、5 条，M7 第 0、5 条，M4“以后再议”的 `resumeOnce`；`docs/requirements.md` §7 2026-12-18 一段第一项。
