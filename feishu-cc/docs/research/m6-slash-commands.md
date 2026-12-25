# M6 斜杠命令实测：别名怎么解析、`/fork` 换不换会话、能不能从二进制读别名

M6 决策票 07（`docs/tickets/m6-claude-code/issues/07-slash-command-classes.md`）要的事实。2026-12-18 测，Claude Code 2.1.353，模型 haiku。

## 做法

- 两个一次性探针插件，用 `--plugin-dir` 从会话临时目录加载：`runner` 在 `session.start` 之后用 `$.command.run({ command, args: '' })` 逐个跑候选名字；`catcher` 挂 `command.run` 钩子，记下钩子收到的 `e.command`，不调 `next`，直接回 `{ text }`，所以命令本身不执行（类型声明 `CommandRunResult` 的注释：“A hook's own answer without `next` runs no command”）。一个插件自己的 `$.command.run` 到不了它自己的 `command.run` 钩子（`packages/mod/e2e/driver/hooks/register.ts` 开头的注释），所以分成两个插件。
- 先在 `claude -p` 里用 `reset` 验证拦截有效（钩子收到 `clear`，没有执行），再在一个后台会话（`claude --bg`，工作目录是已信任的 `simples` 下新建的测试目录）里跑全部候选。测完 `claude stop`、`claude rm`，测试目录已删。

## 结果 [已测试]

1. **别名在 `command.run` 钩子之前就解析好了**：`reset`、`new` → `clear`；`continue` → `resume`；`checkpoint` → `rewind`；`cost` → `usage`。`branch`、`fork` 各是各的命令，`fork` 不是 `branch` 的别名。不存在的名字被拒：“`$.command.run: no command named /m607-nonexistent in this session`”。`/branch` 有没有别的别名，只能逐个试名字，查不全：`$.command.list()` 每条只有 `name`、`description`、`source`、`plugin`，没有别名（类型声明的 `CommandInfo`）。
2. **`/fork` 不换会话**：它的说明是 “Copy this conversation into a new background session and keep working here”。跑 `/fork` 前后 `$.session.id()` 不变（5 秒后再读也不变），返回值只有 `context`（“The fork runs as its own separate session …”）。对话还空着时回 “Nothing to fork yet. Send a message first.”。分出来的后台会话和原会话同一个工作目录，**带着原会话的 `--plugin-dir` 参数，同样加载了这两个探针插件**。
3. **从 Claude Code 的二进制里读不到命令定义了**：端到端运行的 `resumeAliases`（`packages/mod/e2e/run.ts`）按 `name:"resume",…aliases:[…]` 找别名。2.1.349、2.1.351、2.1.353 三个二进制里 `name:"resume"`、`name:"branch"`、`name:"clear"`、`Resume a previous conversation` 都是 0 处，函数返回空表，所以那一步 “the aliases of /resume in the Claude Code run here are the ones the bridge refuses” 在这几个版本上会失败（没跑端到端，按函数和二进制推出来的）。M6 状态里写的是 2.1.337 时测的。
4. **后台会话的内置命令表**（`$.command.list()`，`source: builtin`）里有 `resume`、`branch`、`fork`、`clear`、`rewind`、`model`、`background`、`stop`、`exit`、`cd`、`teleport`、`subtask`、`btw` 等。说明原文：`clear` “Start a new session with empty context; loops carry over, and the old one stays in /resume”；`branch` “Create a branch of the current conversation at this point”；`background` “Send this session to the background and free the terminal”；`stop` “Stop this background session; transcript and worktree are kept”；`exit` “Detach (this session keeps running, /stop ends it)”；`cd` “Move this session to a new working directory”；`teleport` “Resume a cloud session here”。`claude -p` 里的表短得多，没有 `resume`、`branch`；回合结束后再调 `$.command.run` 报 “not available in this mode: no session is bound in this process”。

5. **`$.command.run` 区分大小写、不去掉空格** [已测试]（票 11 的子代理补测，2.1.353，探针和结果在会话临时目录 `m6-11/work/`）：`$.command.run` 对 `Continue`、`RESUME`、`Clear`、`Branch` 和前后带空格的 ` resume ` 都抛错 `$.command.run: no command named /Clear in this session`。所以从飞书发 `/Clear` 一定不会执行；票 07 的 `classify` 据此直接拒绝大小写不对的名字（票 11 的 Answer）。
6. **端到端运行经 Claude Code 自己的解析核对名单** [已测试]（M6 票 35，2026-12-18，2.1.353，`packages/mod/e2e/run.ts` 的 `checkLists`，后台会话里由 `catcher` 插件拦下、命令都没执行）：`resume`、`continue` → `resume`；`clear`、`reset`、`new` → `clear`；`branch` → `branch`；`model` → `model`。猜的 30 个名字（`restore`、`switch`、`open`、`load`、`fresh`、`fork`、`reopen`、`recover`、`return`、`back`、`history`、`sessions`、`session`、`conversation`、`conversations`、`start`、`restart`、`reload`、`wipe`、`empty`、`blank`、`split`、`copy`、`duplicate`、`checkout`、`clone`、`newsession`、`new-session`、`continue-session`、`resume-session`）里只有 `fork` → `fork`、`copy` → `copy`，其余都报没有这个命令；没有一个解析成 `resume`、`clear`、`branch`。

## 没测的

- `/background`、`/stop`、`/exit`、`/cd`、`/teleport` 从程序里跑会不会换会话或换进程：只有上面的说明文字。
- `/fork` 在一个已有回合、mod 装在用户级 `skills/` 时，分出来的会话会不会加载 mod（这次是 `--plugin-dir` 带过去的）。

## 事故：`/fork` 连锁

第三次探针在 `session.start` 里跑 `/fork`，分出来的会话带着同样的插件参数，一启动又跑 `/fork`，约 50 秒里连锁开出 65 个后台会话（都停在空闲，没有跑模型回合）。发现后先把 `runner` 换成空插件截断连锁，再逐个 `claude stop`、`claude rm`，`claude agents --json --all` 里已查不到；测试目录已删。留下的是转录：`~/.claude/projects/-Users-bytedance-Developer-personal-simples-m6-07-probe/` 下 67 个文件，当时按规矩没有动用户的配置目录；主会话核对过那两个目录里只有这次探针的会话之后删了（2026-12-18）。教训：探针里调 `/fork` 一类会开新会话的命令，要先确认新会话不会再加载同一个探针。

证据（可能被清理）：`/private/tmp/claude-501/s/175387758218/scratchpad/m6-07/`（探针插件、`work/runner.json`、`work/caught.log`）。
