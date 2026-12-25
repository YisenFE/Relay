# 29: 适配插件：斜杠命令的归类（`op: 'classify'`）

Status: resolved
Blocked by: 13, 18, 25

## 做成什么

核心路由斜杠命令时问的那一下，在适配插件里回答（决策票 07、11）。做完之后：

- 一个纯函数，读 `packages/mod/src/protocol.ts` 的 `refusedFromFeishu`、`RESUME_ALIASES`、`DIALOG_WITHOUT_ARGUMENTS`、`SESSION_MOVING`（票 13）：拒绝的回 `{ refuse: 原因 }`，换会话的（`clear`、`reset`、`new`、`branch`）回 `{ movesSession: true }`，其余 `{ movesSession: false }`；转小写后在三份名单上、原样却不在的（`/Clear`、`/RESUME`），一律 `refuse`，原因写“Claude Code 的命令区分大小写，请发 /<实际的命令名>”（规格 §7.5“谁认这些命令”“大小写不对的命令名一律拒绝”）。`/fork` 放行、不算换会话。
- 原因文字由适配插件给，用规格 §7.5 的原话：`/resume` 那句、“不带参数会弹框”那句、大小写那句。
- `root` 上 `agent.adapter` 的处理函数认 `op: 'classify'`，调这个纯函数。

## 依据

- 规格 §7.5“会让终端换会话的斜杠命令”全部、“会在终端弹出选择框的斜杠命令”第一道；§4.4“路由（消息）”表后一段；§6.2 `classify`。
- 协议规则 9。
- `docs/plan.md` M6 第 5 条第 1 点。
- 决策票 07、11 第 4 项；实测 `docs/research/m6-slash-commands.md`。

## 在哪里测

适配插件的逻辑（brief 第 1 处）：纯函数逐条，`/resume`（带、不带参数）、`/continue`、`/model`（不带参数拒、带参数放）、`/clear`、`/reset`、`/new`、`/branch`（换会话）、`/fork`、`/compact`、自定义的带大写的命令名（不在名单上，放行）、`/Clear`、`/RESUME`、`/Model`（拒，原因写对的名字）、两头带空格的；原因文字和规格一致。再经核心的路由走一次（真核心、真 `agent.adapter`）：`/resume` → `rejected`（`agent-refused`）、`/clear` → `move = 'pending'`。

## 验收

- [x] 纯函数的每种情形有测试，原因文字逐字对上规格 §7.5。
- [x] `classify` 经真核心路由的两条有测试。
- [x] 规格 §7.5“谁认这些命令”“大小写不对的命令名一律拒绝”写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 名单本身和判断函数：票 13。别名经 Claude Code 自己的解析核对：票 35。
- “不带参数会弹框”的名单逐个实测后填：M7。

## 碰同一批文件

`plugin.ts` 里 `agent.adapter` 的分派处（票 26、28、30 也在这里加 `op`）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：`packages/mod/test/` 里用它的测试照常通过。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-18，实现（Opus 实现者，分支 `worktree-agent-a27c7b9c78ae40ccb`）：

- 做了什么：新文件 `packages/bridge/src/plugins/claude-code/classify.ts`：`slashCommand`（从 `text` 取命令名和参数）、纯函数 `classified`（先判大小写，再按协议的 `refusedFromFeishu` 拒，其余按 `movesSession`）、三句原因 `RESUME_REFUSAL`、`DIALOG_REFUSAL`、`caseRefusal(name)`，和 `op` 的函数 `classify`；`adapter.ts` 的 `OPS` 加 `classify`（改两行）。测试 `packages/bridge/test/claude-code-classify.test.ts` 10 条：纯函数逐条（票里点的每种情形）、原因逐字、经真核心路由一条（`/resume` → `rejected`、`agent-refused` 带原话；`/clear` → `sent`、`move = 'pending'`；`/fork` → `move` 为空）。测试世界 `test/claude-code-world.ts` 加 `moveOf(key)`（读核心表的 `inbound.move`）；`test/claude-code-plugin.test.ts` 的 “an op with no function yet answers nothing” 去掉 `classify` 那一行（它现在有函数了）。
- 本票替票里没定的事定了（写进规格 §7.5“谁认这些命令”的“票 29 定的几处”，标 [设计]）：
  1. 命令名和参数的取法：去掉两头空格和开头一个 `/`，到第一个空白为止是名字，其余去两头空格是参数。票 26 列 `slash` 命令时该用同一个 `slashCommand`，否则归类的名字和送去执行的名字可能不同。
  2. 原因文字去掉规格里的反引号，写成纯文字；飞书里怎么显示归 M7。
  3. 原先照规格的例子让 `/RESUME` 回大小写那句（人要被拒两次）；交主会话后改：先按规则 9 拒、再判大小写，`/RESUME`、`/Continue` 回 `/resume` 那句，不带参数的 `/Model` 回弹框那句，`/Clear`、`/Model sonnet` 仍回大小写那句（主会话 2026-12-18 定，写进需求 §7 同日一段第二项和规格 §7.5）。
  4. “三份名单”取 `resume` 本身加三份名单（`resume` 不在 `RESUME_ALIASES` 里）。
- 证明：`npm run check` 通过。门槛外手动做了 13 个变异（大小写判断两半、`KNOWN` 的三段、参数和整句的 `trim`、去 `/` 的条件两向、找空白的条件两向等），全被杀掉；一个等价变异（`\S*` 换 `\S+`）让我把取名字改成 `search`，不再有死分支。mutator 没跑。
- 没测的：没跑真的 Claude Code（本票不需要）；`/RESUME` 两步拒绝在飞书里的样子（M7 显示）。
