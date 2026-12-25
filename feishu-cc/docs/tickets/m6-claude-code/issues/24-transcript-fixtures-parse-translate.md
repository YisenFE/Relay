# 24: 转录：现造夹具、脱敏，解析和翻译成中性更新（纯函数）

Status: resolved
Blocked by: None

## 做成什么

读转录里不碰文件、不碰插件的那一半（决策票 10）：把一份转录的行变成 §6.1 的中性更新。跟随文件、开跟停跟、起点是票 31。做完之后：

- 夹具：在一次性会话里用 haiku 现造，按字段白名单脱敏，造夹具的脚本和脱敏脚本进仓库、不在门槛里跑，产物进测试夹具目录；`/rewind` 的分叉用现造的转录改 `parentUuid` 做出来，夹具旁写明是改出来的（规格 §7.4“夹具”）。要覆盖的：回合划分（终端输入的 `turnOrigin: human`、mod 提交的 `origin.kind: plugin`、`claude -p` 的 `sdk`）、工具结果、`isMeta`、并行调用和钩子附件的分叉、压缩的 `compact_boundary`、`/clear` 的 `derived-from`（`via: clear`）和 `via: subprocess`、不带 `uuid` 的条目（规格 §19“分层”的“转录”一行）。脚本放 `packages/bridge/dev/`，`packages/bridge/quality/gate.json` 的 `outside` 里 `dev/` 的说明跟着改；夹具放 `packages/bridge/test/fixtures/` 下一个新目录。
- 解析和翻译（`packages/bridge/src/plugins/claude-code/` 下，文件名自定）：过滤、分回合、来源、按条目翻成 §6.1 的种类，`content` 照规格 §6.1“M6 交出的那一层”；从头读一遍建索引（`uuid` → 位置和回合），给票 31 按同步进度找起点用；只认 `via: clear` 的 `derived-from`（规格 §7.4 第 2–4、7、8 条）。不做分支判断（§7.4 第 6 条，M7）。

## 依据

- 规格 §7.4 第 2–9 条、“夹具”；§6.1 的表和“M6 交出的那一层”；§10.5。
- 实测：`docs/research/m6-transcript.md`（第 1 节是当时怎么造会话的，第 3–8 节是字段事实）。
- `docs/plan.md` M6 第 4 条第 3、5 点。
- 决策票 10。

## 在哪里测

规格 §19“M6 的接缝”第 1 点里“转录的解析和翻译”：纯函数对夹具测，每种条目一条：开启回合的两种来源和其余原样给 `turnOrigin`；助手文字块、`tool_use`、工具结果（`is_error` → `failed`）、`compact_boundary` → `notice`；不交的条目（无 `uuid`、`attachment`、`isMeta`、`isCompactSummary`、斜杠命令记录、`thinking`、`isSidechain`）；助手条目的 `promptId` 取文件里在它之前最近的回合；`parentUuid`、`logicalParentUuid`、`toolUseResult` 原样带着；`derived-from` 只认 `via: clear`；建索引后按某个 `uuid` 取它之后的条目，找不到时说找不到。夹具里没有本机路径、真会话 ID、用户名（脱敏的白名单有测试：多出的字段被删掉）。

## 验收

- [x] 造夹具和脱敏的脚本在 `packages/bridge/dev/`，`outside` 的说明改了；夹具在测试夹具目录，`/rewind` 那份旁边写明是改出来的。
- [x] 夹具覆盖上面列的形状；脱敏按白名单，有测试。
- [x] 解析和翻译的每种条目有测试，全过。
- [x] 夹具和代码里没有本机路径、内部域名、真会话 ID（`git grep` 查过，写进 `## Comments`）。
- [x] 规格 §7.4“夹具”、§6.1“M6 交出的那一层”写上测试名；造夹具时的 Claude Code 版本写进夹具旁的说明。
- [x] 实验卫生的收尾做完（下面），写进 `## Comments`。
- [x] `npm run check` 通过。

## 不在这张票里

- 跟随文件、监听加 2 秒兜底、按接管开停、起点取同步进度、交给 `sessions.update`：票 31。
- mod 的 `text` 事件翻成 `committed: false`：票 27。
- 按转录对账 `unknown`：票 32。
- 分支和回退、工具种类和摘要、计划、折叠：M7 第 2 条。

## 碰同一批文件

`packages/bridge/quality/gate.json`（票 42 也改 `outside` 的 `dev/` 说明，票 34、36、41 可能改）。插件目录下的转录文件只有本票和票 31、32 碰。

## 实验卫生（本票要起真的 Claude Code）

照决策票 12 第 4 节、规格 §19“M6 的验收运行器”的“卫生”和本目录 `map.md` 的 Notes“实验”：

- 只用一次性会话；模型 haiku；话只用 “Reply with exactly the word: …”、数数、读一个测试目录里自己放的小文件、跑 `exit 3`、`echo hi` 这类，不给要读仓库、跑 `claude`、起会话的话。
- 交互式会话的工作目录建在已信任的 `simples` 目录下（信任随父目录继承），固定名字、不放进 `feishu-cc` 仓库；`claude -p` 的放会话临时目录。不新信任任何目录；跑前跑后只读查 `~/.claude.json` 里这几个路径没有 `hasTrustDialogAccepted`。
- 绝不碰用户的配置：不往 `~/.claude`（或 `~/.claude-ng2`）装 mod，不改 `settings.json`、`~/.claude.json`；mod 只经 `--plugin-dir` 加载。不读用户自己的会话记录。
- 起了后台会话的，收尾时（`finally` 里）对自己记下的每个短 ID `claude stop`、`claude rm`，之后 `claude agents --json --all` 里查不到。
- 删掉这些会话在 `~/.claude/projects/` 下建出的目录（按测试目录路径算出的那几个，夹具已脱敏复制进仓库之后），绝不删 `simples` 本身对应的那个；`rm` 的目标写字面的绝对路径，或用 `"${X:?}"` 守住每个变量，不拿裸变量拼。删测试目录。
- 不递归：探针绝不在它起的会话里触发任何会再起会话的东西（`/fork`、`claude --bg`、让模型跑 `claude`）。先例：一次 `/fork` 探针在它起的会话里连环触发，起出 65 个会话。驱动的会话不以测试目录为工作目录，也不在其中起 `claude`。
- 撞上信任提示、Claude Code 登录过期：停在那一步，记“没测”，写进 `## Comments` 留给用户，其余照做；不点、不登录。
- 原始转录放会话临时目录，只有脱敏后的夹具进仓库。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试、脚本或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码和夹具里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时（比如这一版 Claude Code 的转录和 `docs/research/m6-transcript.md` 不一样），按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-18，实现（worktree 分支，本地提交）：

- 做了什么：`packages/bridge/src/plugins/claude-code/transcript.ts`（`parseLine`、`opensTurn`、`sourceOf`、`userText`、`translate`、`clearedFrom`、`Transcript` 类：`addLine`/`add`/`find`/`after`/`clearedFrom`/`size`）；造夹具 `packages/bridge/dev/transcript-fixtures.ts`（`[redact] <work> <test dir>`）、脱敏 `packages/bridge/dev/transcript-redact.ts`；夹具 `packages/bridge/test/fixtures/transcripts/`（`sdk.jsonl`、`terminal.jsonl`、`cleared.jsonl`、`rewind.jsonl` 和 `README.md`，Claude Code 2.1.353，`rewind.jsonl` 写明是改出来的）；测试 `test/claude-code-transcript.test.ts`（18 条）、`test/transcript-redact.test.ts`（8 条）；`quality/gate.json` 的 `outside` 里 `dev/` 的说明；规格 §6.1“M6 交出的那一层”、§7.4 第 7–9 条和“夹具”、§19“转录”写上实现和测试名。
- 票里没定、我定的（都写进了规格，标 [设计]）：文件里还没有回合时助手条目的 `promptId` 是空串；开启回合的条目没有 `turnOrigin`、只有 `origin` 时 `source` 给 `origin.kind`；一个内容块一次更新（2.1.353 每条恰好一块，等于一条一次）；只有开启回合的条目移动“当前回合”，`/compact` 写的那些不开回合、却带自己 `promptId` 的用户条目不移动；`Transcript` 留读过的更新、不留原文。脱敏白名单加三处（规格“夹具”）：`derived-from` 留 `sessions` 的 `type`/`id`/`via`，附件留 `attachment.type`，`projects/` 下按路径起的目录名换成 `-work`（压缩摘要里写着转录的完整路径）。mod 名是常量 `MOD_NAME = 'feishu-cc'`，和 `packages/mod/.claude-plugin/plugin.json` 的 `name` 一致，没有测试把两者连起来（跨工作区读文件在变异副本里会失败）。
- 实测里新见的事实（和规格不冲突，交主会话看要不要进 `docs/research/m6-transcript.md`）：`/compact` 之后写一条 `derived-from`，`sessions` 另有 `{id: 自己, via: "compact"}`（已写进 §7.4 第 7 条）；`/compact` 的命令记录和压缩摘要带一个没有开启条目的 `promptId`；从子进程会话里 `/clear` 出的新文件，`derived-from` 只有 `via: clear` 一项，没有 `subprocess`；`system` 条目另有 `stop_hook_summary`、`turn_duration`、`local_command`（都不交）。
- 顺序：实现先于测试写成（等夹具生成时写的），测试之后对实现手改 9 处（`is_error` 取反、`via` 不看、回合只由开启条目移动、用户条目用自己的 `promptId`、`after` 的边界、`isSidechain`、`terminal` 改名等）逐一确认有测试失败，补了 2 条测试。
- `git grep` 查过：`git grep -i -E "fa37e66e|888a864b|38d422d5|95e9ff44|41493fff|/Users/|bytedance|byted\.org|larkoffice|feishu\.cn|scratchpad|/private/tmp"` 对新文件（`dev/transcript-*.ts`、`src/plugins/claude-code/`、两个测试、`test/fixtures/transcripts/`）无结果；前五个是这次几个真会话的 ID 前缀。测试“the fixtures hold only the listed fields, and no local path or real session ID”在门槛里守着。
- 实验卫生：两次运行，都只用 `claude -p`（会话临时目录下）和一个前台交互式会话（`/Users/bytedance/Developer/personal/simples/probe-feishu-cc-24`，经 Python `pty`），模型 haiku，`--plugin-dir` 加载探针 mod，`--settings` 只给本会话一个 `PostToolUse` 钩子（`true`），没碰 `~/.claude` 的设置和 `~/.claude.json`。第一次 `script` 在非终端的标准输入上失败（`tcgetattr/ioctl: Operation not supported on socket`），交互式那半没跑；脚本的 `finally` 照样删了它建的 `projects/` 目录和测试目录。第二次全成。没起后台会话（没用 `--bg`），所以没有要 `claude stop`/`claude rm` 的；跑后 `claude agents --json --all` 里没有工作目录在测试目录或会话临时目录下的；没有残留的 `claude` 进程。删掉的 `projects/` 目录：`-private-tmp-claude-501-s-175387758218-scratchpad-t24-sdk`、`-private-tmp-claude-501-s-175387758218-scratchpad-t24b-sdk`、`-Users-bytedance-Developer-personal-simples-probe-feishu-cc-24`；`simples` 自己的那个没动；测试目录已删。跑前跑后 `~/.claude.json` 的 `projects` 里只有 `simples` 带 `hasTrustDialogAccepted`，测试目录和会话临时目录没有条目。没撞上信任提示或登录。原始转录留在会话临时目录（`t24/raw`、`t24b/raw`）。探针没有在它起的会话里触发任何会再起会话的东西。
- 没测的：子代理（`isSidechain` 为真的条目由测试从夹具条目改出来）、很长的会话、后台会话、真 `/rewind` 的交互界面（`rewind.jsonl` 是改出来的）、`task-notification` 回合的真实条目（测试手写）。`npm run check` 通过；没跑 `check:full`、`check:changed` 和变异。
