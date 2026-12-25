# M6 读转录：实测记录（票 10）

2026-12-18，Claude Code 2.1.353，模型 haiku。为 M6 决策票 10（`docs/tickets/m6-claude-code/issues/10-transcript-follow-parse-updates.md`）补 §7.4 里还没记下、或和 V8（`docs/research/local-experiments.md` §9.4 第 5 条）时的版本不一样的事实。只读了自己开的一次性会话的转录，没读用户自己的会话记录。

## 1. 怎么测的

- **会话**：
  - 甲：`claude -p` 在会话临时目录里，一句话里让它建任务、读文件、并行跑 `exit 3` 和 `echo hi`；再 `--resume` 两次，一次数数，一次 `/compact`。
  - 乙：交互式会话（经 `script` 给伪终端），在已信任的 `simples` 目录下临时建的子目录里，终端打两句话，第二句跑 `exit 2`。
  - 丙：交互式会话，`--plugin-dir` 加载一个只有十行的探针 mod，`session.start` 后 5 秒调 `$.prompt.submit({text, asUser: true})`；之后终端打 `/clear`、再打一句话。
  - 测完删了临时子目录。三个会话的转录留在默认配置目录的 `projects/` 下（Claude Code 自己写的，没有改动），没有后台会话。
- **写入方式**：一个 Node 脚本每 2 毫秒 `stat` 一次甲的转录，大小变了就整份读出，看结尾是不是换行、旧内容有没有被改；同时对这个文件挂 `fs.watch` 计事件数。
- **监听**：另一个脚本对一个新文件挂 `fs.watch` 后立即开始追加，1000 行、每行约 220 字节、间隔 0–20 毫秒随机，看每次追加之后 1 秒内有没有事件；跑 3 次，再在 6 个 `nice -n 19` 的空转进程下跑 2 次（机器 18 核，这不算重负载）。写和监听在同一个进程里。
- **解析开销**：把甲的转录（554 KB）首尾相接 100 遍成 55 MB，Node 读入、按行 `JSON.parse`，跑 3 次。

## 2. 写入：只追加、整行写

1. 甲的转录 3 次运行里大小变了 41 次，每次变化后文件都以换行结尾，没有一次看到半行；之前的字节从没被改过、文件从没变小，`/compact` 也一样 [已测试]。2 毫秒的轮询可能错过很短的半行状态，所以这只说明半行少见，不说明没有。
2. 一次追加可以是好几行：会话开始时一次写了约 109 KB，紧接着又是约 90 KB（技能清单、提示快照等附件）[已测试]。
3. `fs.watch` 挂在文件上：甲的 41 次变化，监听收到 56 个事件 [已测试]。
4. 新文件上的监听：5 次各 1000 次追加，每次都比追加少 1 个事件（999），但每次追加之后 21 毫秒内都有事件，最后一次追加之后也有 [已测试]。没有复现 M4 配置监听“负载下漏事件”（`docs/plan.md` M4“和设计不一致的地方”，票 46）：那里是另一个进程改名替换文件、负载更重，这里没测同样的条件。
5. 解析：55 MB、17300 行，读入约 5 毫秒，逐行解析 82–92 毫秒 [已测试]。

## 3. 体积：大部分不是对话

- 甲：3 次短运行 554 KB、173 行，其中带 `uuid` 的 66 行；乙：两句话 319 KB；丙：一句话 156 KB [已测试]。
- 大头是附件和请求记录：`skill_listing` 附件每次约 54 KB，`prompt_snapshot` 约 37 KB，`api-request-shape` 约 48 KB [已测试]。附件条目带 `uuid`、在 `parentUuid` 链上。
- 2.1.353 比 V8 多出许多不带 `uuid` 的条目种类：`api-request-route`、`api-request-blob`、`api-request-shape`、`data-flow-records`、`session-owner`、`atis-latch`、`tools-used`、`call-started`、`cost-state`、`file-history-snapshot` 等 [已测试]。§7.4 第 2 条“只显示 `user`、`assistant`”的取法不受影响。
- `call-started`：工具开始执行时写一条，带 `toolUseId`、`name`、`input`、`promptUuid`，不带 `uuid` [已测试]。

## 4. 回合从哪条开始：`origin` 只剩 mod 提交的那种

和 §7.4 第 3、4 条（V8 时“带 `origin` 的用户条目开启回合”“`origin.kind` 为 `human` 是终端输入”）不一样 [已测试]：

| 开启回合的用户条目 | `origin` | `turnOrigin` | `promptSource` |
|---|---|---|---|
| 终端里打的（乙、丙） | 没有 | `human` | `typed` |
| mod 用 `$.prompt.submit({asUser: true})` 提交（丙） | `{"kind":"plugin","name":<mod 名>,"asUser":true}` | `system` | `system` |
| `claude -p` 的提示（甲） | 没有 | `sdk` | `sdk` |

- 这几条都带 `promptId`、`turnPromptId`（两者相同）、`turnPosition`（`{promptIndex, turnIndex}`）。mod 提交的那条另有 `queuePriority: "later"`、`sentAtMs`，`promptIndex` 是 0；`message.content` 是字符串，和提交的原文逐字相同；之前照旧先记一条 `queue-operation`（enqueue），内容是原文 [已测试]。
- 不开回合的用户条目都没有 `turnOrigin`：工具结果、`isMeta` 的说明、斜杠命令的记录（`<command-name>`、`<local-command-stdout>`）、压缩摘要（`isCompactSummary`；它带 `turnPosition`，`turnIndex` 和上一个回合相同）[已测试]。
- 助手条目不带 `promptId`；工具结果带，并带 `sourceToolAssistantUUID` 指向发起这次调用的助手条目 [已测试]。

## 5. 内容块

- 每条助手条目恰好一个内容块，同一次回复的几条共用 `message.id` [已测试]。
- `thinking` 块的 `thinking` 文字是空串，只有 `signature`（haiku，4 次都是）[已测试]。§10.2 的“思考摘要”在这个版本、这个模型上没有文字可显示。
- 工具结果块：失败的 Bash `is_error: true`，`toolUseResult` 是字符串 `Error: Exit code 3`，块内容是 `Exit code 3`；成功的 `is_error: false`；别的工具多数不带 `is_error` [已测试]。§10.3 取退出码的办法仍然成立。
- 这次会话里没有 `TodoWrite`：haiku 按提示找它，`ToolSearch` 回 `TaskCreate`、`TaskUpdate`，建计划用的是这两个 [已测试]。是不是所有会话都这样（和设置、模型的关系）没测；§6.1 “`plan` ← TodoWrite”到 M7 要按实际的工具名对。

## 6. `parentUuid` 链：没有 `/rewind` 也有分叉

- 工具的钩子附件（`hook_success`）和工具结果都以发起调用的助手条目为父，钩子附件成了一片叶子，不在“以最新条目结尾的那条链”上 [已测试]（乙：2 次工具调用 2 片这样的叶子）。
- 并行的两个工具调用：第二个 `tool_use` 的父是第一个 `tool_use`，第一个调用的结果也以第一个 `tool_use` 为父。之后的条目接在第二个结果后面，所以第一个调用的结果（`exit 3` 那条）不在最新条目所在的链上 [已测试]（甲：66 条带 `uuid` 的条目，4 片叶子，5 条不在最新链上，其中 1 条是工具结果）。
- 由此，§7.4 第 6 条“同步进度不在当前分支上 → 终端里回退了”的判法会误报：同步进度正好停在并行调用的前一个结果、或一个钩子附件上时，它就“不在当前分支上” [推断]。要另找判法，比如只看开启回合的条目的父有没有接在上一回合的末尾。`last-prompt` 条目的 `leafUuid` 是 Claude Code 自己记的当前叶子，可以参考，没细看。
- 压缩：`compact_boundary`（`type` 为 `system`）的 `parentUuid` 为空、`logicalParentUuid` 指向压缩前最后一条，和 V8 相同；压缩后的命令记录、摘要依次接在它后面 [已测试]。

## 7. `derived-from` 不只来自 `/clear`

- `/clear`：新文件开头一条 `derived-from`，`sessions: [{type: "claude_code_session", id: <旧会话>, via: "clear"}]`；接着是 `isMeta` 的说明、`<command-name>/clear` 两条用户条目（不带 `promptId`）和一条 `system`（`local_command`）。旧文件里不为 `/clear` 多写任何东西 [已测试]。
- 从另一个 Claude Code 会话里启动的会话，每次启动或续接都写一条 `derived-from`，`via: "subprocess"`，`id` 是外层会话，另带 `started`；用户条目带 `nestedSession: true` [已测试]（三个测试会话都是从做这次调研的 Claude Code 会话里启动的）。用户自己在终端开的会话不会有这种 [推断]。所以认 `/clear` 要看 `via`。

## 8. 转录里的本机信息（夹具脱敏要处理的）

带 `uuid` 的条目普遍带 `cwd`、`gitBranch`、`sessionId`、`version`、`userType`、`entrypoint`；另有条目带 `accountUuid`、`organizationUuid`、`credential`、`requestId`；附件里有工作目录、技能和代理清单（含用户装的内部工具名）、`CLAUDE.md` 的内容、日期；工具结果里有绝对路径（`toolUseResult.file.filePath`）[已测试]。按字段白名单留下解析要读的、其余删掉，比逐项替换稳。

## 9. 没测的

- `/rewind` 的分叉（V8 测过；交互式选择界面不好用按键驱动，这次没做）、子代理（`isSidechain` 为真的条目）、很长的会话、后台会话（`--bg`）里的转录。
- 另一个进程写、桥接程序监听，在真负载下监听会不会漏。
- mod 的 `turn.start` 报的 `promptId` 和转录里的 `promptId` 是否相同：V8 和 mod 的端到端运行已在用，这次没单独核对。
