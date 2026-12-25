# 35: mod 的端到端：`catcher/` 经 Claude Code 自己的解析核对名单，`run.ts` 导出共用的函数

Status: resolved
Blocked by: 13, 15

## 做成什么

mod 一侧端到端运行的两处改动（决策票 11 第 4 项、01 第 6 项），改完连参考桥接程序跑一遍。做完之后：

- `packages/mod/e2e/` 加第三个插件 `catcher/`：挂 `command.run`，交换目录里有标记文件时拦下、回 `{ text: 'resolved:' + e.command }`、不调 `next`，没有标记时放行（`docs/plan.md` M6 第 2 条“M6 改 mod 的测试设施”第一点）。
- `run.ts` 删掉 `resumeAliases`（从二进制里读别名，2.1.349 起读不到）；那一步改成写标记、经驱动插件的 `typed` 逐个跑名字、在 `finally` 里删标记，断言：`resume` 和 `RESUME_ALIASES` 的每个名字都解析成 `resume`，`SESSION_MOVING` 的每个解析成 `clear` 或 `branch`，`DIALOG_WITHOUT_ARGUMENTS` 的每个解析成它自己；再跑一份猜的名字（如 `restore`、`switch`、`open`、`load`、`fresh`、`fork`），凡是解析成 `resume`、`clear`、`branch` 的都必须已在名单上。`NOT_AVAILABLE` 那一步不改。
- 从 `run.ts` 导出 `install`、`installDriver`、`claude`、`typed`，给验收运行器共用（票 42）。导入方不能因此跑起 `main`：用 `import.meta.main` 守住，或把这几个函数挪进 `e2e/` 下一个模块、`run.ts` 再导出，实现者选。
- `packages/mod/package.json` 的 `exports` 为这几个函数所在的模块加一个子路径（和票 15 给 `e2e/bridge.ts` 加的那个并排），桥接程序的 `dev/acceptance.ts` 经它导入（规格 §7.2“参考桥接程序”说的子路径同一种做法）；mod 的 `quality/gate.json` 里 `outside` 对 `e2e/` 的说明若因新模块要改，一起改。
- “记录里的 `procStart`”那一步用的已是票 14 搬进桥接程序的 `sysctl` 读法（导入在票 14 改了），这次真跑一遍确认相等。

## 依据

- 规格 §7.5“怎么核对名单”；§7.2“适配插件的结构和测试”的“端到端”；§19“M6 的验收运行器”（共用的函数）。
- `docs/plan.md` M6 第 2 条“M6 改 mod 的测试设施”；第 7 条“`packages/mod/e2e/run.ts` 连参考桥接程序再跑一遍全部通过”。
- 决策票 11 第 4 项、01 第 6 项；实测 `docs/research/m6-slash-commands.md`。

## 在哪里测

`packages/mod/e2e/` 在门槛外（mod 的 `quality/gate.json` 的 `outside`），没有覆盖率要求，照常过类型检查和 lint。验收就是改完后连参考桥接程序把 `run.ts` 全部步骤跑一遍（`npm run e2e -w @feishu-cc/mod`，加 `nice -n 15`），全过，步骤和结果（Claude Code 版本、每步通过与否、猜的名字各解析成什么）写进本票 `## Comments`。

**猜的名字里有解析成 `resume`、`clear`、`branch` 而不在名单上的**：这是推翻上游决定的发现。不改名单（名单是协议常量，只在票 13 改），停下，把那一行原始输出写进 `## Comments` 交主会话。

## 验收

- [x] `catcher/` 在，标记文件控制它拦不拦；`run.ts` 没有 `resumeAliases`。
- [x] 四个函数导出了，导入 `run.ts`（或新模块）不会跑起运行；`packages/mod/package.json` 的 `exports` 有它的子路径，从桥接程序一侧经子路径导入过了类型检查。
- [x] `run.ts` 连参考桥接程序全部步骤通过，名单核对那一步的断言都过，结果记在 `## Comments`。
- [x] 实验卫生的收尾做完（下面），写进 `## Comments`。
- [x] `npm run check` 通过。

## 不在这张票里

- 验收运行器的 `claude` 跑法：票 42（部件在票 36）。
- 改名单：只在票 13（发现要改时交主会话）。

## 碰同一批文件

`packages/mod/e2e/run.ts`（票 14 只改了它的一行导入，在前）、`e2e/driver/`；票 42 导入它们。`packages/mod/package.json`、`packages/mod/quality/gate.json`：票 15 也改（`e2e/bridge.ts` 的子路径、`outside` 的说明，在前）；桥接程序的 `package.json`、`quality/gate.json`：票 15、34 改过或会改。

## 实验卫生（本票要起真的 Claude Code）

照决策票 12 第 4 节、规格 §19“M6 的验收运行器”的“卫生”和本目录 `map.md` 的 Notes“实验”：

- 只用一次性会话；模型 haiku；话只用 “Reply with exactly the word: …”、数数和 `/e2e-slow` 这类，不给要读仓库、跑 `claude`、起会话的话。
- `run.ts` 要的已信任目录建在已信任的 `simples` 目录下（信任随父目录继承），固定名字、不放进 `feishu-cc` 仓库；不新信任任何目录。跑前跑后只读查 `~/.claude.json` 里这几个路径没有 `hasTrustDialogAccepted`。
- 绝不碰用户的配置：不往 `~/.claude`（或 `~/.claude-ng2`）装 mod，不改 `settings.json`、`~/.claude.json`；mod 只经 `--plugin-dir` 或测试目录的项目级 `.claude/skills/` 加载，测完删。
- 起出来的每个后台会话，收尾时（`finally` 里）对自己记下的每个短 ID `claude stop`、`claude rm`，之后 `claude agents --json --all` 里查不到；只对自己记下的短 ID 动手。
- 删掉这次运行在 `~/.claude/projects/` 下建出的目录（按测试目录路径算出的那几个），绝不删 `simples` 本身对应的那个；`rm` 的目标写字面的绝对路径，或用 `"${X:?}"` 守住每个变量，不拿裸变量拼。删测试目录（含项目 skills 里带令牌的 mod）。
- 不递归：探针绝不在它起的会话里触发任何会再起会话的东西（`/fork`、`claude --bg`、让模型跑 `claude`）。先例：一次 `/fork` 探针在它起的会话里连环触发，起出 65 个会话。核对名单时 `catcher/` 必须在场、标记文件必须在，`fork` 这类名字才不会真的执行；先确认标记生效再跑猜的名字。驱动运行的会话不以测试目录为工作目录，也不在其中起 `claude`。
- 撞上信任提示、Claude Code 登录过期：停在那一步，记“没测”，写进 `## Comments` 留给用户，其余照做；不点、不登录。
- 原始证据放会话临时目录，转录不进仓库。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试（这里是端到端的断言），再写实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试、端到端或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥（测试目录的路径从参数或环境来，不写死）。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有证据的说法从 [设计] 改成 [已测试]，写上出处。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-18，实现者（M6 票 35）：

- 做了什么：`packages/mod/e2e/catcher/`（第三个插件：交换目录里有 `catch` 标记时对任何斜杠命令回 `resolved:<名字>`、不调 `next`，没有时 `next(e)` 放行）；`run.ts` 删掉 `resumeAliases`，改成 `checkLists`：写标记 → 先跑 `reset`（拦不住也只是清空对话、不开会话不弹框）确认拦得住 → 名单 → 猜的 30 个名字，每个名字没被拦下就当场抛错、不再跑下一个，`finally` 里删标记；紧接一步确认删了标记后 `/feishu again` 照常执行（标记控制拦不拦的另一半）。共用的函数挪进新模块 `packages/mod/e2e/launch.ts`（`install`、`installDriver`、`installCatcher`、`claude`、`typed`、`until`、`CATCH_MARKER`、`RESOLVED_PREFIX`），模块顶层只有常量，导入它不跑任何东西；`run.ts` 从它导入。`packages/mod/package.json` 的 `exports` 加 `./e2e-launch`，mod `quality/gate.json` 的 `outside` 里 `e2e/` 的说明加上 `catcher/` 和 `launch.ts`。
- 我定的（票没定的）：选“挪进 `e2e/` 下的模块”而不是 `import.meta.main`；签名改成不靠 `run.ts` 的命令行参数：`install(target, InstallConfig)`（原来读模块级的 `configDir`）、`claude(cwd, args)`（原来读模块级的 `trusted`）；子路径名 `./e2e-launch`；多导出 `installCatcher`、`until`。为了让 catcher 不带匹配器挂 `command.run`，手写的类型子集 `packages/mod/types/claude-code.d.ts` 的 `Hooks` 加了 `'command.run'`，`tsconfig.claude-code.json` 把 `e2e/catcher/` 也对完整声明查一遍（过了）。写进规格 §7.2“端到端”、§7.5“怎么核对名单”、§19“M6 的验收运行器”，实测补进 `docs/research/m6-slash-commands.md` 第 6 条。
- 桥接程序一侧经子路径的类型检查：在 `packages/bridge/dev/` 临时放一个文件 `import { claude, install, installDriver, typed } from '@feishu-cc/mod/e2e-launch'`，`tsc -p packages/bridge` 通过；再加一行故意的类型错（把 `claude(...)` 的结果赋给 `number`）报 TS2322，说明这个文件确实被查、类型经子路径解析到了；临时文件已删，`dev/acceptance.ts` 留给票 42 去导入。`node --conditions=dreamux-source` 动态导入子路径，只列出导出，没有副作用。
- 端到端运行：`nice -n 15 npm run e2e -w @feishu-cc/mod -- <simples 下的 fcc-e2e-35> <会话临时目录>`，Claude Code 2.1.353，模型 haiku，**25/25 步通过**。名单核对那一步：`reset`→`clear`、`resume`/`continue`→`resume`、`clear`/`reset`/`new`→`clear`、`branch`→`branch`、`model`→`model`，全部断言通过；猜的名字的原始输出：`restore→(none) switch→(none) open→(none) load→(none) fresh→(none) fork→fork reopen→(none) recover→(none) return→(none) back→(none) history→(none) sessions→(none) session→(none) conversation→(none) conversations→(none) start→(none) restart→(none) reload→(none) wipe→(none) empty→(none) blank→(none) split→(none) copy→copy duplicate→(none) checkout→(none) clone→(none) newsession→(none) new-session→(none) continue-session→(none) resume-session→(none)`（`(none)` 是 Claude Code 报没有这个命令）。没有猜中的名字解析成 `resume`、`clear`、`branch`，名单不用改。“记录里的 `procStart`”一步用票 14 的 `sysctl` 读法，和 Claude Code 记录相等（`Sat Dec 19 04:04:50 2026`）。其余步骤（送话、忙时扣住、中断、慢命令、终端 `/clear`、`/resume`、桥接程序发 `/branch`、`/clear`、状态栏、桥接程序重启和出错、执行中重载、事件不缺、弹框、停止、协议违规为空）全过。原始件在会话临时目录 `e2e-35/`（`steps.json`、`bridge-log.json`、`out.log`）。
- 实验卫生：只起了一个后台会话（短 ID `15360783`），`run.ts` 的 `finally` 里 `claude stop`、`claude rm` 都过了；跑后 `claude agents --json --all` 里查不到它，条目数和跑前相同（14），`fork` 被拦下、没有开出会话。`~/.claude.json` 跑前跑后都没有 `fcc-e2e-35` 的条目（自然也没有 `hasTrustDialogAccepted`），没撞上信任提示或登录。mod 只经 `--plugin-dir` 从临时目录加载，临时目录由 `run.ts` 删了（已核对不在）；没碰 `~/.claude` 的设置。删了 `~/.claude/projects/` 下按测试目录算出的那个目录（删前核对里面只有这次的 4 个会话：`15360783`、`ff511437`、`c7a18932`、`04d0ab4b`）和测试目录本身，`simples` 对应的那个没动。
- 没测的：标记不在时 catcher 放行，只经 `/feishu` 一条命令直接确认（其余步骤里的 `/clear`、`/resume`、`/e2e-slow`、`/branch` 也都照常执行，算旁证）；交互式会话里没跑；改之前先跑一遍旧的 `resumeAliases` 看它在 2.1.353 上失败这一步没跑（研究记录第 3 条已按函数和二进制推出）。
