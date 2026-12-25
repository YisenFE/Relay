# 22: 命令行 `feishu-cc pair`

Status: resolved
Blocked by: 21

## 做成什么

`feishu-cc pair` 让用户在终端里拿到配对码，在飞书单聊里发给机器人，白名单就换成自己（规格 §16.3“配对”）。做完之后：

- 读 `run/admin.token`，经管理端点 `POST /admin/pair` 要一个码，打印码和有效期，告诉用户把它发给机器人。
- 不立刻结束：每秒问一次管理端点，直到配对成功、试满、过期，或配对那一刻写不进配置，打印结果后结束，各自有退出码。成功时打印配对上的 open_id。写不进配置时，打印管理端点给的原因（和核心记进日志的是同一个），以非 0 退出（2026-12-16 M5 设计评审第 5 条；这时单聊里回的是“配对没成功：写配置出错，详情记在日志里。请在电脑上重新运行 feishu-cc pair。”，票 30）。
- 中途按 Ctrl-C（SIGINT）退出，码仍在有效期内，之后在飞书里发它照样配对。
- 桥接程序停工时，或配置文件此刻校验不过时，不发码，直接打印管理端点给的原因（“桥接程序停工了：……”“先修好配置文件”）并退出。
- 桥接程序没在运行（令牌文件不在、socket 连不上）时，照 `status` 的做法说“桥接程序没在运行”。
- 等待期间桥接程序重启了，问到的码已不在：打印这件事并退出。
- 和 `status` 一样不导入桥接程序、不建内核（规格 §3.5 末尾：只有 `run` 导入桥接程序）。

退出码在实现时定，定了写进规格 §3.5 的 `pair` 一行；参照 `status` 的约定（0、1、3 的含义）。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“Coverage”里命令行入口的豁免写法）。
- 规格 §3.5 表里 `pair` 一行和表后“`status`、`pair` 经本机接口的管理端点和桥接程序通信”；§16.3“配对”的“成功之后”（每秒问一次、Ctrl-C 后码仍有效）和“写白名单”（停工、配置坏时说明原因）；§7.2“`POST /admin/pair`”。
- 计划 M5 第 6 条。
- 决策票 11 第 4、6 条。
- 现有代码：`packages/bridge/src/cli/cli.ts` 的 `runCli`、`statusCommand`、`readToken`、`askStatus`（读令牌、连 socket、“没在运行”的判断和退出码 3 照这个写）；`src/cli/feishu-cc.ts`（入口脚本）；`src/cli/follow.ts`（`logs` 怎么处理信号）。

## 在哪里测

brief 的第 6 处接缝：把 `feishu-cc pair` 当子进程跑，子进程的 `HOME` 指到临时目录（`packages/bridge/test/feishu-cc.test.ts` 的做法）。对面的桥接程序由测试在进程里从“启动桥接程序”入口起，目录取同一个 `HOME` 下规格 §3.3 的路径，用假时钟（过期靠它走过 10 分钟）；插件根目录指到一个夹具目录，里面一个假的适配插件把经内核拿到的核心服务交给测试，测试读子进程打印的码，再经 `inbound.claim` 发一条文本等于码的消息，造出成功。逐个结局各一个测试：

- 成功：打印码，测试发码后子进程打印成功和 open_id、以成功的退出码结束；
- 试满：测试以白名单外的人发 5 次 6 位数字；
- 过期：假时钟走过 10 分钟；
- 写不进配置：配对那一刻把配置文件改成校验不过；
- 停工：三种停工里至少配置无效、库比代码新各一个；
- 配置此刻校验不过：桥接程序在跑而文件改坏了；
- 没在运行；
- Ctrl-C：子进程打印码后发 SIGINT，它退出，之后测试发码仍配对成功；
- 等待期间桥接程序重启：码不在了。

另测 `pair` 不导入内核（照 `logs` 那条测试的写法：不带 `dreamux-source` 条件也能跑）。只能作为独立进程运行的函数按 CONTRIBUTING“Coverage”处理：门槛报它已被子进程测试覆盖时就不写豁免（票 25 的经验）。子进程测试要在 `packages/bridge/quality/gate.json` 的 `mutator.run.exclude` 里的话照 `test/feishu-cc.test.ts` 那条写理由。socket 路径在 macOS 上最多 103 字节，临时目录的辅助函数会先断言。若票 23 已经合并，测试配置要带 `feishu.app_id`（照 `VALID_CONFIG` 里的假值写：规格 §16.1 要求它是 `cli_` 加 16 位十六进制）。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 桥接程序在跑、配置正常时，`feishu-cc pair` 打印 6 位配对码和有效期，之后每秒问一次管理端点。
- [x] 码被发来、配对成功：打印成功和配对上的 open_id，以成功的退出码结束；配置文件里的白名单只剩这个 open_id。
- [x] 试满、过期、写不进配置各自打印对应的结果和原因，以各自的退出码结束；写不进配置时打印的原因和核心日志里那一行的一样，退出码不为 0。
- [x] 停工时打印“桥接程序停工了：”加原因；配置文件此刻校验不过时打印“先修好配置文件”；两种都不打印码，退出码表明没发码。
- [x] 桥接程序没在运行时说“桥接程序没在运行”，退出码 3（和 `status` 一致）。
- [x] 打印码之后收到 SIGINT 就退出；之后在有效期内发码照样配对成功。
- [x] 等待期间桥接程序重启了，打印码已不在并退出。
- [x] `pair` 不导入内核：不带 `dreamux-source` 条件也能跑。
- [x] 规格 §3.5 的 `pair` 一行由 [设计] 改为 [已测试]，写上测试名和定下的退出码。
- [x] `npm run check` 通过。

## 不在这张票里

- 配对码、入口第 0 步、管理端点本身：票 21。
- `feishu` 插件在单聊里回复配对成没成：票 30。
- `install` 最后调 `pair`：M7。

## Comments

2026-12-16，实现（分支 `m5-t22`）。

**实现时定的**（理由都写进了规格 §3.5 表后“`pair` 打印什么、以什么退出”）：

1. 退出码：0 配对成功；1 管理端点回了 200 以外的（同 `status`）；2 用法不对（所有子命令共用）；3 桥接程序没在运行（同 `status`）；4 停工、没发码；5 配置文件此刻校验不过、没发码；6 试满；7 过期；8 配对那一刻写不进配置；9 码已不在（重启过、别处又要了码，或者等着时问不到桥接程序）；130 等着时按了 Ctrl-C。每种结局一个数，`install`（M7）和脚本不用读中文就分得清。
2. 终端里印的每一句。照规格原样的是“桥接程序停工了：…”“先修好配置文件：…”（两句都是管理端点给的）和“桥接程序没在运行”；其余是本票定的：
   - 拿到码：“配对码：<6 位数字>”“在飞书里和机器人的单聊里发这 6 位数字，10 分钟内有效（到 <时:分:秒>）。配对成功后，白名单只留发码的这个人。”“正在等你发码……按 Ctrl-C 可以不等，码在有效期内照样能用。”
   - 成功：“配对成功：白名单现在只有 <open_id>。以后这个飞书账号发给机器人的消息，会交给这台电脑上的 feishu-cc。”
   - 试满：“配对码作废了：有人发来 5 次不对的 6 位数字。”“重新运行 feishu-cc pair 拿一个新码。”
   - 过期：“配对码过期了：10 分钟内没有收到它。”“重新运行 feishu-cc pair 拿一个新码。”
   - 写不进配置：“配对没成功：写配置出错：<原因>”“配置文件在 <路径>，处理好之后重新运行 feishu-cc pair。”
   - 码已不在：“配对码已不在了：桥接程序重启过，或者另一个 feishu-cc pair 换了新码。”“重新运行 feishu-cc pair 拿一个新码。”
   - 等着时桥接程序停了：“配对码已不在了：桥接程序停了，码随它作废。”“等桥接程序运行起来，再运行 feishu-cc pair 拿一个新码。”
   - 停工时第二行：“没有发码。处理好上面的问题之后，重新运行 feishu-cc pair。”
   - 配置文件此刻校验不过时第二行：“没有发码。配置文件在 <路径>，改好之后重新运行 feishu-cc pair。”
   - 没在运行时第二行：“先启动桥接程序（feishu-cc run），再运行 feishu-cc pair。”（M7 装好 LaunchAgent 之后要改，记进了计划 M7 第 5 条）
   - Ctrl-C：“不等了。配对码 <码> 在 <时:分:秒> 之前仍然有效：在飞书里发它照样能配对，机器人会在单聊里回复配对成没成。”
   - 回了 200 以外的：同 `status`，“桥接程序回答了 <状态码>：<正文>”。
3. 每次问都重读 `run/admin.token`。桥接程序每次启动换一个管理令牌，不重读的话重启之后问到的是 401（以 1 退出），而不是“码已不在”。
4. 等着时问不到桥接程序（令牌文件不在、socket 连不上），当作码已不在，以 9 退出，不等它回来：码只在那个桥接程序的内存里；等的话，它不再起来时 `pair` 一声不响地等满 10 分钟。
5. Ctrl-C 只接 SIGINT：当场结束这一秒的等待，正在问的请求当场放弃（`AbortController`），不再问；SIGTERM、SIGHUP 照 Node 的默认结束进程。`pair` 不起子进程。
6. 有效期的“时:分:秒”按电脑所在时区印，24 小时制；“10 分钟”“5 次”取自 `PAIR_CODE_MS`、`PAIR_TRIES`。
7. 代码的结构：`src/cli/pair.ts`（新）是这个命令；`src/cli/admin.ts`（新）是 `status` 和 `pair` 共用的一半：`askAdmin` 读令牌、经 socket POST，`readToken` 从 `cli.ts` 挪来，`askStatus` 挪来改名 `postToSocket`，多了中止信号和响应的 `error`；`record`、`text`、`NOT_RUNNING`、`NOT_RUNNING_STATUS` 也挪到这里。`CliPorts` 多了 `clock`：入口脚本给系统时钟，`run` 改用它（原来直接用 `systemClock`），`pair` 用它定每秒一问，测试给假时钟。`CONFIG_FILE` 从 `src/host/config-file.ts` 挪到 `src/host/paths.ts`（规格 §3.3 的路径都在那里），命令行印配置文件的路径时不必加载 `yaml`。

**测试**：`test/cli-pair.test.ts`（15 个）在进程里调 `runCli(['pair'])`，命令和桥接程序各一个假时钟，mutator 的工作区跑得了；`test/feishu-cc-pair.test.ts`（10 个）把入口脚本当子进程跑，票面“在哪里测”列的九种各一个（停工两种），每个要等真实的一秒，跑不了 mutator 的工作区，`packages/bridge/quality/gate.json` 的 `mutator.run.exclude` 写了理由，confirm 照跑；`test/feishu-cc.test.ts` 不带 `dreamux-source` 条件的那条加了 `pair`。两处都把时区定为巴黎（进程内是 `process.env.TZ`），12 月是 UTC+1，印出的时刻是 09:10:00，机器在哪个时区都一样，印成 UTC 的错也测得出。共用的：`test/entry.ts`（从 `feishu-cc.test.ts` 挪出来的子进程辅助）、`test/pair-world.ts`（从 `pair.test.ts` 挪出来的配置、消息、`inbound()`、`notCode`，加上起配对夹具的桥接程序 `pairBridge` 和预期打印的每一句 `PRINTED`）；`pair.test.ts` 改为引用它们，测试本身没动。门槛外手动做了 56 个变异（`src/cli/pair.ts`、`src/cli/admin.ts`，和 `cli.ts` 里 `pair` 的分派、`run` 的时钟），`nice -n 15`、`--test-concurrency=2`，全部让测试失败：条件反过来或去掉、各结局和两种不发码的退出码互换、SIGINT 不中止或接成 SIGTERM、中止时不取消计时、问的时候不带中止信号、问别的码、令牌从别的文件读、时刻印成 UTC、不补零、分钟数算错、配置文件名写错、解析时放过缺字段或类型不对的回答。第一遍 53 个被进程内的测试杀掉；另外 3 个：把 `ECONNREFUSED` 从“问不到”里去掉的，由 `feishu-cc.test.ts` 里 SIGKILL 之后问 `status` 那条杀掉（进程内造不出没人接的 socket 文件）；`askAdmin` 里“没有令牌文件就是没在运行”那一句、`run` 用端口给的时钟那一句，原来的测试杀不掉，各补了测试：“no bridge running: …”多了“桥接程序在跑、令牌文件不在”的一段，`cli.test.ts` 的 `run` 那条改用假时钟、断言启动时间就是它的时刻（原来只查和真实时间差不到 60 秒，票 52 记过那个上限）。

**没测的**：

- 真终端里按 Ctrl-C。测试是给子进程发 SIGINT；终端把 SIGINT 发给前台进程组，入口脚本由 `env -S` 换成 node 执行，组里只有这一个进程，应当一样。
- 子进程测试里，重启那一下落在两次问之间、还是正好被问到，由真实时间定，那条测试两种说法都认（退出码都是 9）；进程内的测试用假时钟各测了一种。
- Ctrl-C 那一秒里桥接程序恰好停了：那句“仍然有效”就不对了。有意不在 Ctrl-C 时再问一次（规格写了理由），这个情形有测试钉住现在的行为。
- 机器人在单聊里的回复（票 30）。

**留给后面的**：`install` 调 `pair` 时按退出码分辨结局，没运行时那句提示改成指向 LaunchAgent（计划 M7 第 5 条）。

**变异基线**：本票改到的 `packages/bridge/quality/mutation-baseline.json` 条目原文共 3 条，都是 `src/cli/cli.ts` 的 `askStatus` 整个挪到 `src/cli/admin.ts`、改名 `postToSocket`，这几行的原文一字没变。票 35 的迁移写 `{ "from": "packages/bridge/src/cli/cli.ts#askStatus", "to": ["packages/bridge/src/cli/admin.ts#postToSocket"] }`：

1. `src/cli/cli.ts` 的 `askStatus`，`0` → `1`：`resolve({ status: response.statusCode ?? 0, body })` → `src/cli/admin.ts` 的 `postToSocket`，原文同；
2. `src/cli/cli.ts` 的 `askStatus`，`??` → `||`：`if (['ENOENT', 'ECONNREFUSED'].includes(codeOf(error) ?? '')) resolve('unreachable')` → `src/cli/admin.ts` 的 `postToSocket`，原文同；
3. `src/cli/cli.ts` 的 `askStatus`，`??` → `||`：`resolve({ status: response.statusCode ?? 0, body })` → `src/cli/admin.ts` 的 `postToSocket`，原文同。
