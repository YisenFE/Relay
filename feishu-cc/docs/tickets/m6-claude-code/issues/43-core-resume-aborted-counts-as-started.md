# 43: 核心：续接的调用被内核中止（`ABORTED`）当作已发起

Status: resolved
Blocked by: 30

## 做成什么

票 30 的实现者发现（票 30 的 `## Comments`，规格 §7.7“实现”第 6 条）：内核在调用被中止时当场以 `ABORTED` 拒绝调用方，处理函数之后回 `true` 也不算；换代、关插件、桥接程序收尾都是先排空 5 秒、到点才中止调用。所以续接盯任务的那 20 秒里桥接程序重载或重启，核心的 `spawn.resume` 收到的是被拒、当作立即失败，把等续接的话全转 `failed`（`resume-failed`），尽管续接很可能已经发起了。

主会话（产品 owner）2026-12-19 定：`agent.adapter` 对 `{ op: 'resume' }` 的调用因被中止而被拒（内核的 `ABORTED`，不是别的错误）时，核心当作已发起：等续接的话照常等会话回来，上限是现有的续接上限（规格 §4.4，2 分钟），和回 `true` 之后完全一样。其余的拒绝照旧当作立即失败。

做完之后：

- `src/core/spawn.ts` 的 `resume`（`spawn.resume` 服务和 `resumeOnce` 发起的续接都走它）认出内核的 `ABORTED`，回 `{ outcome: 'started' }`；在途的续接照旧记在 `Parts.resumes`，上限内后到的话不再发起。
- 处理函数自己抛的错（内核包成 `HANDLER`，原错误即使是 `ABORTED` 也在 `cause` 里）、没有处理函数回答等，照旧是立即失败。

## 依据

- 规格 §4.3“票 35 的实现”的“续接”；§7.7“退出码不可信”一段和“实现”第 6 条；§4.4“等待的上限”。
- 票 30 的 `## Comments`“交主会话：和内核不符的一处”。
- 内核：`packages/kernel/src/runtime.ts` 的 `retire`（排空到点后以 `ABORTED` 中止调用）、`aborted`。

## 在哪里测

核心接缝（brief 第 4 处），`core-waits.test.ts`、`core-restart.test.ts` 的写法：

- 重载：另一种代理的假适配插件，续接一直不答；内核排空期设 0、停用它，调用被中止：话还在 `queued` 等续接、没有转 `failed`；会话变 `attached` 时转 `sent`；会话不回来时到 2 分钟按 `timed-out` 转 `failed`，其间后到的话不再发起续接。
- 重启：续接一直不答，排空期很短，关掉内核的 `root`（桥接程序收尾的那一步），调用被中止：库里的话仍是 `queued`；重开核心、`recover` 之后会话报 `attached`，话转 `sent`。
- `spawn.resume` 服务本身：被中止回 `started`。
- 别的拒绝照旧：处理函数抛出一个 `code` 为 `ABORTED` 的 `KernelError`（内核包成 `HANDLER`）时，等续接的话转 `failed`（`resume-failed`）。

## 验收

- [x] 重载、重启各有测试，先看到它们因旧行为失败。
- [x] 别的拒绝照旧立即失败，有测试。
- [x] 规格 §4.3“续接”、§7.7 写上这条规则和测试名，标签如实；§7.7“实现”第 6 条的“交主会话”改成已解决。
- [x] `npm run check` 通过。

## 不在这张票里

- 适配插件一侧（`ResumeWatch` 被中止时回 `true`）：票 30 已做，不改。
- 新开（`spawn`）、中断（`cancel`）的调用被中止：不改，照旧立即失败。

## 碰同一批文件

`src/core/spawn.ts`（票 22 在前）；`test/core-waits.test.ts`、`test/core-restart.test.ts`。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 规格和行为同一次工作里改，写上测试名。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

2026-12-19，实现（分支 `worktree-agent-ae33bab50eee44c9a`）：

- 做了什么：`packages/bridge/src/core/spawn.ts` 的 `resume` 改经新函数 `askResume` 问适配插件：调用以内核的 `KernelError`、`code` 为 `ABORTED` 被拒（`abortedResume`）时回 `true`、记一行 warn 的 `spawn.resume-aborted`；其余照 `ask` 的老样子（`ask` 里拆出的 `unanswered`、`thrown` 两处共用）。`spawn.resume` 服务和 `resumeOnce` 发起的续接都走 `resume`，所以 `Parts.resumes` 的在途照记、2 分钟上限照旧，不另写。测试先写，四条先因旧行为失败（话转了 `failed`、服务回 `failed`），“别的拒绝”那条改之前就过（它守的是不变的行为）：`test/core-waits.test.ts` 的 “a resume whose call the kernel aborts, as a reload retires its adapter past the drain, counts as started: …”“a resume aborted so stays in flight for its limit: …”“the spawn service answers a resume whose call is aborted as started”“a resume rejected otherwise fails at once, though the handler threw an ABORTED of its own: …”，`test/core-restart.test.ts` 的 “a resume whose call is aborted as the bridge stops (its kernel closed past the drain) counts as started: …”。规格 §4.3“票 35 的实现”的“续接”、§7.7“退出码不可信”和“实现”第 6 条写上，标 [已测试]，代价一句标 [设计]。
- 票里没定、我定的（写进规格 §4.3）：
  1. 只认调用本身的 `ABORTED`（`error.code`）：处理函数自己抛出的 `ABORTED` 被内核包成 `HANDLER`，照旧立即失败；`SCOPE_CLOSED`、`TIMEOUT` 等别的代码也照旧。
  2. 被中止时记一行 warn 的 `spawn.resume-aborted`（`session`、内核的错误），好在日志里看出这类续接。
  3. 新开（`spawn`）、中断（`cancel`）被中止不改，照旧立即失败。
- 证明：`npm run check` 通过。门槛外手动变异一个：`abortedResume` 改成凡是 `KernelError` 都算，“别的拒绝”那条和原有的 “a resume no adapter answers, or whose adapter throws, …” 失败。mutator 没跑（主会话在集成分支上跑）。
- 没测的：真桥接程序的重载和收尾（经 `Driver`、`Bridge.stop`）没从入口构造，只在核心接缝上用内核的 `disable`（排空期 0）和 `root.close()`（排空期 10 毫秒）造了中止；真 Claude Code 没起（本票不需要）。重启后核心不重发续接（规格原有），话等新起的适配插件报上会话；报 `detached` 时这句话等满 2 分钟才 `failed`，这一段是原有行为，本票没另测。
