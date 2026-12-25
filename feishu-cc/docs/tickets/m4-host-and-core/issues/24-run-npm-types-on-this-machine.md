# 24: 在本机真跑一次 `npm run types`

Status: resolved
Blocked by: None

## 做成什么

mod 的完整类型检查要用本机 Claude Code 写出的 mods 接口完整声明。写声明的脚本（`npm run types`，代码在 `packages/mod/dev/types.ts` 的 `main`）在 M3 合并后的修复轮里改过，还没真跑过。这张票由用户在自己的电脑上跑一次，确认它能写出声明，mod 的完整类型检查不再被跳过并且通过。

为什么要人来做：这个脚本会在用户的机器上用 `claude --bg` 启动一个 Claude Code 后台会话（装一个空的 mod，不发任何提示），等 Claude Code 写出声明后把这个后台会话停掉、删掉。它动的是用户本机的 Claude Code 实例和它的后台服务，属于 `CLAUDE.md` 说的“作用在用户机器上”的事，agent 不自己做。

### 用户要做的

1. 在仓库的 `feishu-cc` 目录下，用平时开 Claude Code 的那个终端（要能直接运行 `claude`，并且是你想用来写声明的那个配置目录对应的实例）。
2. 运行 `npm run types -w @feishu-cc/mod -- <一个信任过的目录>`。`claude --bg` 需要一个这个 Claude Code 实例信任过的目录；不带目录时脚本用当前目录，而 `npm run -w` 把当前目录换成了 `packages/mod`，那里通常没被信任过（2026-12-09 用户实跑：报 “Workspace not trusted”，见 Comments）。信任是按 Claude Code 的配置目录记的：终端里的 `CLAUDE_CONFIG_DIR` 要和你平时开 Claude Code 时一样。
3. 最多等一分钟左右。成功时最后一行打印声明是哪个 Claude Code 版本写的，以及写到了哪里；失败时打印原因（例如“一分钟内没写出声明”“`claude --bg` 没打印会话 ID”）。
4. 跑完后运行 `claude agents`（或你平时看后台会话的方式），确认没有留下这次启动的后台会话（脚本最后会停掉并删掉它；跑之前先看一眼列表，跑完对比，多出来的就是它）。
5. 运行 `npm run check`，或者只跑类型检查 `npm run check -- typecheck`。

### 做完看什么算成功

- mod 目录下出现了声明文件，就是 mod 门槛配置里 `typecheck` 那一项的 `needs` 指的那个文件，也是 `packages/mod/dev/types.ts` 的 `API` 指的那个（mod 目录下的 `.claude-plugin/types/claude-code/index.d.ts`）。这些文件不进 git。
- `npm run check -- typecheck` 的输出里，mod 的那个“需要本机文件”的类型检查工程不再显示被跳过，并且通过。
- 没有留下多余的后台会话。

把结果（成功，或失败时终端里的输出）贴回给 agent；失败的话由 agent 修脚本，再请你跑一次。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- plan §3 第 11 项（“在本机跑一次 `npm run types`（会启动后台会话），确认改过的 `packages/mod/dev/types.ts` 能写出 Claude Code 的完整声明”，M4 期间随时）。
- plan M3“状态（2026-12-08）”最后一段、“状态（2026-12-09）”倒数第二条，M4 第 0 条第 5 项。
- 决策票 01。
- 现有代码：`packages/mod/dev/types.ts` 的 `main`、`waitFor`、`DECLARATIONS`、`API`；mod 门槛配置里的 `typecheck` 项。

## 在哪里测

不属于 brief 的三处接缝：在用户本机真跑。agent 一侧在用户报告结果之后：成功就把 plan §3 第 11 项和 M3 状态里这一条标为已做；失败就按输出修脚本（修脚本是 agent 的事，修完 `npm run check` 要过），再请用户跑。

## 验收

- [x] 用户在本机运行 `npm run types -w @feishu-cc/mod` 成功，打印出写声明的 Claude Code 版本和写到的位置。
- [x] `needs` 指的声明文件存在，且没有被 git 跟踪。
- [x] 跑完之后本机没有留下这次启动的后台会话。
- [x] `npm run check -- typecheck` 里 mod 的完整类型检查工程不再被跳过，并且通过；有类型错误的话由 agent 修 mod 的代码。
- [x] plan §3 第 11 项和 M3 状态里这一条标为已做。
- [x] `npm run check` 通过。

## 不在这张票里

- 让完整检查的记录写下被跳过的类型检查工程：票 23。
- 把声明提交进仓库：不做（它们没有许可证，属于本机的 Claude Code）。

## Comments

- 2026-12-09 用户第一次跑：在 `feishu-cc` 目录下执行 `npm run types -w @feishu-cc/mod`，`claude --bg` 报 “Workspace not trusted. Run `claude` in …/feishu-cc/packages/mod once and accept the trust prompt, then retry.”，脚本以一段未处理的异常堆栈退出，没有写出声明。原因：不带目录时 `packages/mod/dev/types.ts` 的 `main` 用 `process.cwd()`，而 `npm run -w` 的当前目录是 `packages/mod`。只读查到的事实：配置目录 `~/.claude-ng2` 里记为信任过的是仓库根目录（`simples`），没有 `feishu-cc` 和 `packages/mod`；默认配置 `~/.claude.json` 里没有这个仓库的任何目录。信任会不会从上级目录继承没有测。已请用户带上仓库根目录重跑。脚本要改的两处留给实现（动 `packages/`）：`claude` 失败时打印一行可照做的提示（带上 `-- <信任过的目录>`），不抛堆栈；文件头的用法说明写清 `-w` 下的当前目录。
- 2026-12-09 用户第二次跑：在 `feishu-cc` 目录下执行 `CLAUDE_CONFIG_DIR=~/.claude-ng2 npm run types -w @feishu-cc/mod -- ~/Developer/personal/simples`，用户回报成功。主会话随后核对：`packages/mod/.claude-plugin/types/claude-code/index.d.ts` 存在（首行 “Written by Claude Code 2.1.340.”），被 `packages/mod/.gitignore` 忽略；在 `packages/mod` 下 `nice -n 15 npx tsc -p tsconfig.claude-code.json --noEmit` 退出码 0，`--listFiles` 里有这份声明（tsc 7.0.2）；`npm run check` 通过。两点照实说明：后台会话没有另行列出来核对，依据是脚本成功退出，而它在 `finally` 里调的 `claude stop`、`claude rm` 任何一个非 0 都会让脚本失败；门槛的输出看不出这个工程是跑了还是被跳过了（那是票 23 要补的），“不再被跳过”是按直接跑 tsc 的结果和声明文件已在来判断的。脚本要改的那两处并进票 23 的验收。
