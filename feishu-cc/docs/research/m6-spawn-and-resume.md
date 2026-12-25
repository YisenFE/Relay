# M6 新开与续接的实测（票 06）

2026-12-18（本机时间；Claude Code 记录里是 UTC 2026-12-19），Claude Code 2.1.353，默认实例（不设 `CLAUDE_CONFIG_DIR`）。为 `docs/tickets/m6-claude-code/issues/06-spawn-and-resume.md` 做的一次性实验。证据在会话临时目录 `/private/tmp/claude-501/s/175387758218/scratchpad/m6-06/`，可能被清理，结论以本节为准。

做法：一律经模拟 launchd 的干净环境调用，`env -i HOME USER LOGNAME PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL=/bin/zsh /bin/zsh -i -l -c 'claude "$@"' claude <参数> </dev/null`，外面套 `nice -n 15`；标准输出、标准错误分开收。后台会话开在已信任的 `simples` 目录下新建的子目录 `m6-06-probe`（信任随父目录继承），没放 mod（这些测量不需要 mod），没发任何提示词，所以没跑模型。测完两个任务都 `claude stop`、`claude rm`，子目录已删；`~/.claude.json` 里前后都没有这两个目录的信任记录，`~/.claude/projects/` 下没有留下转录目录。同一时间别的票的实验也在 `simples` 下开后台会话（`m6-02-probe`、`m6-07-probe`），没有碰。

## 1. 经登录 shell 调用 [已测试]

1. 干净环境下 `zsh -i -l -c 'claude "$@"' claude --version`：三次耗时 3.63 秒、0.14 秒、0.13 秒，第一次是冷启动。标准输出只有版本号一行；标准错误每次多一行 `(eval):1: can't change option: zle`（标准输入是 `/dev/null` 的交互式 zsh 的抱怨），不进标准输出。
2. 没有 `SHELL` 时取用户的登录 shell：`env -i` 下 `node -e 'require("os").userInfo().shell'` 得 `/bin/zsh`（读的是账户记录，不看环境变量），和 `dscl . -read /Users/<用户> UserShell` 一致；这时 `process.env.SHELL` 是空的。
3. `claude agents --json` 经同样的调用：1.41 秒、0.51 秒、0.26 秒。

## 2. 新开：`claude --bg --name <名字>` [已测试]

1. 退出码 0，耗时 1.34 秒（这次默认实例的后台服务没在运行，是它拉起的：标准错误 `Starting background service…`）。
2. 标准输出第一行 `backgrounded · 254be3e5 · feishu-m606a001 (idle — send a prompt to start)`：带名字时短 ID 后面多一段 ` · <名字>`；后面四行是 `claude agents`、`attach`、`logs`、`stop` 的用法提示。
3. `claude agents --json` 是一个数组，这一条是 `{ pid, id: 短 ID, cwd, kind: "background", startedAt, sessionId: 完整 ID, name: "feishu-m606a001", status: "idle", state: "blocked" }`。
4. `<配置目录>/jobs/<短 ID>/state.json` 在命令返回时已经写好，顶层键：`state, detail, tempo, needs, output, children, linkScanOffset, template, respawnFlags, providerEnv, intent, name, nameSource, sessionId, resumeSessionId, daemonShort, cwd, createdAt, updatedAt, firstTerminalAt, backend`。其中 `name` 是 `feishu-m606a001`，`nameSource` 是 `user`，`sessionId` 是完整会话 ID；`respawnFlags` 是 `["--name","feishu-m606a001","--model","opus"]`（`--model` 不是这次传的，来自用户设置）。所以从 mod 报的 `launch.background.jobId` 和配置目录就能读到会话名。
5. 没发提示词时这个会话的 `state.json` 是 `state: working`、`tempo: blocked`，列表里是 `status: idle`、`state: blocked`。

## 3. 目录没被信任 [已测试]

在会话临时目录下的新目录（没有信任记录）执行同样的新开：退出码 1，0.70 秒；标准输出为空；标准错误 ``Workspace not trusted. Run `claude` in <目录> once and accept the trust prompt, then retry.``。前后 `~/.claude.json` 都没有这个目录的记录：失败的 `--bg` 不会顺手信任目录。

## 4. 续接：成功、失败、失败之后 [已测试]

1. **停止后不清除，再不带参数续接**（第 2 节那个会话）：退出码 0，0.93 秒。标准输出第一行 `backgrounded · 254be3e5 · feishu-m606a001 (idle — …)`；`note: woke session 254be3e5 with its saved options (--name, --model).` 在**标准错误**，不在标准输出。名字随续接保留（`--name` 在保存的参数里），1 秒后列表里是新进程号、`status: idle`，`state.json` 是 `running`。
2. **续接一个不存在的会话**（随机的小写完整 UUID，没有任务记录）：退出码 0，0.77 秒，照样打印 `backgrounded · <UUID 前 8 位> (idle — …)`（没有名字段）。`state.json` 先是 `working`，从发起算 10.6 到 11.7 秒之间变成 `failed`，`detail` 是 `source session <完整 ID> not found`，`updatedAt`、`lastTerminalAt` 是变成 `failed` 的时刻；`claude agents --json` 不再列它，`--all` 里是 `state: "failed"`、没有 `pid`。`state.json` 没有 `name` 键，`--all` 列表里没有 `name`。
3. **失败的任务记录留着、再续接同一个 ID**：输出 `backgrounded · …` 加标准错误 `note: woke session <短 ID> with its saved options (--model).`，`state.json` 在命令返回时（1.36 秒）已改成 `running`、`updatedAt` 晚于发起时刻；之后 86 秒一直是 `running`、`tempo: idle`，从没变成 `failed`。列表里有了进程（`claude bg-spare`），`name` 显示成短 ID，`~/.claude/sessions/<进程号>.json` 记着这个会话 ID，没有转录目录。也就是说：唤醒一条失败的记录不会再失败，而是起一个同 ID、没有对话内容的进程；装了 mod 的话它会注册上来，看起来就是续接成功了 [推断：没装 mod 测注册]。
4. **`claude rm` 掉失败的记录再续接**：照第 2 项再次失败，从发起算 12.1 到 13.2 秒之间变成 `failed`。
5. 判断“这次的 `failed`”要看时间：任务记录按短 ID 复用，`state.json` 可能是上一次留下的；第 3 项里命令返回时 `updatedAt` 已经刷新，晚于发起时刻 [已测试]，所以 `updatedAt` 不早于发起时刻的 `failed` 才算这次的。

## 5. 没测的

- mod 注册时 `jobs/<短 ID>/state.json` 里已经有 `name`：命令返回时（1.34 秒）已有，mod 注册更晚 [推断]，没放 mod 测。
- 新开会不会像续接那样退出码 0、稍后才 `failed`：没找到能触发的办法。
- 非默认实例（设了 `CLAUDE_CONFIG_DIR`）下的同样流程；launchd 真环境（这里用 `env -i` 模拟）。
- 用户在会话里改名（`/rename` 之类）之后 `state.json` 的 `name` 变不变。
