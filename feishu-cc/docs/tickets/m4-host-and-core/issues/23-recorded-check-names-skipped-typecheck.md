# 23: `check:recorded` 的记录写下被跳过的类型检查工程

Status: resolved
Blocked by: None

## 做成什么

门槛的 `typecheck` 步骤允许一个工程写“需要某个本机文件才跑”（`quality/gate.json` 里 `typecheck` 项的 `needs`）：mod 的完整类型检查要用本机 Claude Code 写出的完整声明，没有那个文件的机器上这个工程被跳过。现在完整检查通过后留下的记录（git note）里看不出跳过了什么，`npm run check:recorded` 返回 0 时，读的人以为 mod 的完整类型检查也过了。

做完之后：完整检查的记录写下这次被跳过的类型检查工程（工作区、工程、缺的文件）；`npm run check:recorded` 找到记录时把这些工程一并打印出来。没有跳过任何工程时记录和输出写明“没有跳过”。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“A passed full check is recorded”，以及 `typecheck` 步骤的说明）。
- plan M3“状态（2026-12-08）”最后一段（“没有声明的机器上 mod 的完整类型检查被跳过，`check:recorded` 的记录看不出来”），“状态（2026-12-09）”倒数第二条，M4 第 0 条第 5 项。
- 决策票 01。
- 现有代码：`scripts/src/record.ts` 的 `recordFullCheck`、`recordedFullCheck`、`noteSummary`；`scripts/src/check.ts` 的 `summaryLine`；`scripts/src/gate-config.ts` 里 `typecheck` 项的 `needs` 读法；mod 门槛配置里的 `typecheck` 项。

## 在哪里测

不属于 brief 的三处接缝：门槛（`scripts`）自己的测试，照它现有测试的写法（假的副作用、夹具工作区）。

- 记录的内容：有被跳过的工程、没有被跳过的工程两种。
- `check:recorded` 的输出：读到新格式的记录时打印跳过的工程；读到这次改动之前写的旧记录（没有这一项）时照常返回 0，并说明“这条记录没有写跳过了什么”，不当作格式错误。
- 在门槛外跑 `scripts` 的测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 完整检查通过、mod 的完整类型检查因缺声明被跳过时，git note 里写下被跳过的工程：工作区、工程、缺的文件。
- [x] `npm run check:recorded` 找到这样的记录时返回 0，并打印被跳过的工程；没有跳过时打印“没有跳过”。
- [x] 读到旧格式的记录照常返回 0，并说明旧记录没写跳过了什么。
- [x] CONTRIBUTING“A passed full check is recorded”一节写明记录里多了这一项。
- [x] plan M3 状态里这一条标为已做。
- [x] `npm run types -w @feishu-cc/mod` 在 `claude` 调用失败时（比如目录没被信任过）打印一行可照做的提示（带上 `-- <信任过的目录>`，`CLAUDE_CONFIG_DIR` 要和平时开 Claude Code 时一致），以非 0 退出，不抛未处理的异常堆栈；`packages/mod/dev/types.ts` 文件头的用法说明写清 `npm run -w` 下当前目录是 `packages/mod`。来由在票 24 的 Comments（用户 2026-12-09 实跑遇到）。这个脚本不由 agent 实跑（它会在用户的机器上起后台会话），失败的分支用一个假的 `claude` 可执行文件来测。
- [x] `npm run check` 通过。

## 不在这张票里

- 在本机写出 Claude Code 的完整声明（`npm run types`）：票 24，要用户本人做。
- 改 `needs` 的语义（比如没有文件就失败）：不做。

## Comments

- 2026-12-09 实现（分支 feishu-cc-m4-t23）。取舍：
  - 跳过的工程在类型检查那一刻记下（`scripts/src/context.ts` 的 `Context.skipped`，由 `scripts/src/steps.ts` 的 `typecheckProject` 写入），不在写记录时按 `needs` 重新判断：声明文件被 gitignore，两小时的完整检查中途它出现或消失都不会弄脏工作树，重算会写错。
  - note 多一个 `skipped` 数组（工作区、工程、缺的文件）；空数组即“没有跳过”。读回时（`scripts/src/record.ts` 的 `readNote`、`skippedIn`）没有这个键、或这个键的形状不对，都当成“这条记录没写跳过了什么”，照常算记录、返回 0，不当格式错误。`check:recorded` 第一行和以前一样，跳过的工程另起行（`skippedLines`）。完整检查写记录时的那行日志没改：类型检查步骤当时已经打印了跳过的工程。
  - `packages/mod/dev/types.ts`：`claude` 失败时抛 `Refused`，入口的 `run` 只接它，打印 `npm run types: ` 开头的一行后以 1 退出；其他异常照旧带堆栈抛出（那是脚本自己的毛病）。`claude --bg` 失败的提示带上试过的目录、`-- <trusted directory>` 和 `CLAUDE_CONFIG_DIR`；`claude` 不在 PATH、`--bg` 没打印会话 ID、等声明超时、`stop`/`rm` 失败各有一句。`claude` 打到标准输出的内容失败时转到标准错误（它的标准错误本来就直通终端）。
- 测了什么：`scripts` 的单元测试（记录有跳过、没跳过、旧格式、形状不对；`check:recorded` 三种输出；类型检查步骤记下或不记下跳过）。`packages/mod/test/types.test.ts` 用假的 `claude` 跑脚本，PATH 里只有假文件所在的临时目录（不拼原 PATH，免得落到真的 `claude`）：`--bg` 拒绝（指定目录、不指定目录时用 `packages/mod`）、`claude` 不在 PATH、`--bg` 没打印会话 ID，断言退出码 1、最后一行的提示、没有堆栈帧、假 `claude` 只被调一次。拿改动前的脚本对着同一个假 `claude` 跑过：以未处理异常的堆栈退出，新测试的“没有堆栈”会挡住它。前后核对过 `packages/mod/.claude-plugin` 的内容哈希不变。
- 没测的：脚本的成功分支和 `stop`/`rm` 失败的提示（要假 `claude` 先成功，脚本就会替换 `.claude-plugin/types`；成功分支用户 2026-12-09 实跑过，见票 24）；没有真跑 `npm run types`；在真实仓库里只读地跑过 `npm run check:recorded -- deecc70`（M3 留下的旧格式记录）：返回 0，第二行说这条记录没写跳过了什么；没跑 `check:full`，所以新格式的 note 只在假 git 上测过，真实仓库里的 `check:recorded` 输出等 M4 的完整检查（票 43）时看。
- 给票 43：`packages/mod/test/types.test.ts` 起子进程，三个测试约 1.2 秒，会算进 mod 的 mutator 每个变异的测试时长；`dev/` 在 `outside` 里，没有变异落在它测的代码上，若拖慢 mod 的 mutator 可以在 `mutator.run.exclude` 里带理由排除。没在 mutator 下跑过。mutator 的副本放在系统临时目录下（`scripts/src/workbench.ts`、`scripts/src/mutator-run.ts` 用 `tmpdir()`），本机那是经符号链接的路径（`/var/folders` → `/private/var/folders`），所以“不指定目录”那个测试按 `realpathSync` 后的路径比（脚本打印的 `process.cwd()` 是真实路径），免得副本里未变异的基准就是红的。
- 变异基线：改到的行里没有一条是 `scripts/quality/mutation-baseline.json` 或 `packages/mod/quality/mutation-baseline.json` 的条目原文（`recordedFullCheck` 里 `annotated` 那一行保持原样），0 条。
