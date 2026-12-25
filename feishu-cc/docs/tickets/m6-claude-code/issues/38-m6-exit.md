# 38: M6 收尾

Status: resolved
Blocked by: 37

## 做成什么

M6（Claude Code 适配与 mod 这个里程碑）收尾：在 M6 的集成分支上逐条对上计划 M6 的退出标准和各条交付；把规格里有测试或实测证明的 [设计] 改成 [已测试]；跑只对改过的文件做变异的完整检查并留下记录；写计划 M6 的“状态”段；交一次独立评审。照 M5 票 35 的做法，差别是收尾检查用 `--changed`（项目 `CLAUDE.md` 工作规矩，需求 §7 2026-12-17“按照推荐乙”）。

`docs/` 不在检查记录的覆盖范围内，所以顺序是：先把代码和非 `docs/` 的改动全部提交，在干净的工作树上跑 `npm run check:changed`，通过后它给 HEAD 加记录；再改规格的标签和计划的状态（只动 `docs/`），提交后 `npm run check:recorded -- --changed` 仍返回 0。之后又改了 `docs/` 以外的任何文件，记录就失效，要重跑。整仓的 `npm run check:full` 留到 M7 第 8 条之前（M7 的日常试用之前），不在本票。

开工前逐张确认票 13–42（和之后接着编号开的票）都已 `resolved`、验收已勾。

## 依据

- `brief.md`；`CONTRIBUTING.md`“The quality gate”“Only what changed: `--changed`”“A passed full check is recorded”“Baselines”。
- `docs/plan.md` M6 第 1–7 条（第 7 条是退出标准）、“分界”（挪到 M7 的各项）；§3 第 22 项（会话替用户定的几项，用户知悉并可否决）；M5 一节的“状态”段（照它的写法）。
- 项目 `CLAUDE.md`：工作规矩（里程碑说做完之前改过的部分跑过变异；说清楚测了什么、没测什么、要不要用户帮忙）、“Subagents and reviews”（每个最终交付由一个新开的 Opus 子代理做一次独立评审，它引出的修改由另一个 Opus 子代理复看；不用 Fable）。
- 票 34、41 `## Comments` 里契约测试名和退出标准的对应；票 37 的 `docs/research/m6-acceptance.md`。

## 在哪里测

不新写功能测试；本票只核对、跑检查、改文档。逐条退出标准对上已有的测试或票 37 的记录（写下测试名或记录的节），对不上的回到对应的票补，不在本票里临时补。变异：`check:changed` 只变异自上次记录以来改过的 `src/` 文件；新存活的变异体按 `CONTRIBUTING.md`“Baselines”处理（补测试杀掉，或照“One survivor”经迁移记进基线、写理由；`gap` 不许记，是要补的测试）。`members.ts` 和两个读法在 `packages/mod/e2e/` 时不受门槛量，搬进桥接程序算新代码，没有旧基线条目可配。本票里单独跑的任何测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

计划 M6 第 7 条，逐条：

- [ ] 会话端点的契约测试全绿，含只在桥接程序一侧的各项：写下测试名（票 34 的共用用例、票 41 的只对真的跑的）。
- [ ] “排不排队”的新行、行序、屏障解除；`setup()` 只报 `attached`、6 秒后报其余；读进程、读记录、执行 `claude` 的薄壳；转录解析成中性更新：写下测试名。
- [ ] 验收运行器的各项：写下 `docs/research/m6-acceptance.md` 的节；V23 的数和结论（超过 5 秒时决策票 08 重定了没有）。
- [ ] `packages/mod/e2e/run.ts` 连参考桥接程序全部通过：写下出处。
- [ ] `npm run check:changed` 在干净的工作树上通过；`npm run check:recorded -- --changed` 返回 0。

另外：

- [ ] 计划 M6 第 1–6 条各点、第 2 条列的协议改动，对上证明它的测试或提交。
- [ ] 票 13–42 的 `Status:` 都是 `resolved`、验收已勾。
- [ ] 规格里 M6 实现过、有证明的说法从 [设计] 改成 [已测试]，写上测试或记录；没有证明的保持 [设计]。至少逐节过一遍 `brief.md`“实现什么”列的那些节。
- [ ] 计划 M6 加一段“状态”（带日期）：做完了什么、检查的结果和用时、和设计不一致的地方、没测的（被后台服务回收之后的续接、Linux、`~/.claude-ng2` 若没测）、需要用户帮忙的；§3 第 22 项用户有没有否决；“分界”里挪到 M7 的各项在 M7 里都写着。
- [ ] 交付经一次新开的 Opus 子代理的独立评审；评审引出的修改由另一个 Opus 子代理复看；修改动了 `docs/` 以外的文件时重跑 `npm run check:changed`、`check:recorded -- --changed`。
- [ ] `npm run check` 通过。

## 不在这张票里

- 补任何功能或测试：回到对应的票。
- 整仓 `npm run check:full`：M7 第 8 条之前。
- 推送、合并：等用户的话（项目 `CLAUDE.md`）。
- M7 及以后的任何东西。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 每次提交前 `npm run check` 通过；本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 规格的证据标签如实；和规格不符的，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

- 2026-12-19，M6 最终评审和核心评审的发现，修在分支 `worktree-agent-a780a5e93a864b8ca`（从 `feishu-cc-m6` cb19cd3 起），每条先写失败的测试再改，各一个提交，每个提交前 `npm run check` 通过（前两条的提交共用一次检查，跑的是两者合起来的工作区）：
  1. 按转录对账错配（`delivered.ts`）：条目先归欠着条目的行（自己回报 `accepted` 而 `delivered` 的），有同正文的 `submitting` 行就先留着、它回报 `accepted` 时归它，否则才对 `unknown` 的行；按 `uuid` 只算一次。另定：`done` 先于条目到的那种次序也算（评审说的“later-confirmed”），用“欠着条目”的行来认；欠着的行条目一直不来时一直欠着，偏向留在 `unknown`（规格 §7.2 第 11 条）。测试：`claude-code-delivered.test.ts` 末尾两条。
  2. 放手时判身份只读（`Members.standingNow`、`holderPidNow`，`poll.ts` 的 `AsTheyStand`）。测试：`claude-code-poll.test.ts` 的 “released, a held poll is judged from the members as they stand, changing nothing …”。
  3. 转录听的一方抛错：记 `transcript.listener-failed`，照常跟；`transcriptFollower` 多收工厂的日志。测试：`claude-code-transcript-file.test.ts` 末尾一条。
  4. 续接时 `claude rm` 之后再查一次进程（`resume.ts` 的 `occupied`）。测试：`claude-code-spawn.test.ts` 末尾一条。
  5. 只增不减的内存：`Events.gone`、`Members` 在进程结束时丢掉它的全部加载、`Stuck` 最后时限忘掉、`Stuck.gone`、`commandId` 换掉手写的键、`Transcript.letGoIndex`。没做的：`Delivered` 看过的 `uuid` 随这个会话从飞书发的话变多，停跟才清（写进规格 §7.2 第 11 条的实现）。测试：events、members、stuck、transcript 四个测试文件末尾各一条。
  6. 拒绝、出错的路由写重算后的会话（`routing.ts` 的 `sessionNow`）。测试：`core-landing.test.ts` 末尾两条。
  7. 撤回那一刻还在路由的话也撤回（`src/core/withdrawals.ts`，`decideRoute`、`settleAs`）。按次数不按时刻比，免得同一毫秒里撤回之后才开始路由的被误撤。测试：`core-cancel.test.ts` 末尾三条。
  8. 规格 §20 第 36、37 条，`docs/plan.md` M7 第 1 项补一句。
  没测的：都只在假端口、假时钟上测过，没有在真 Claude Code 上重跑验收；没跑 `check:changed`（主会话跑）。
- 2026-12-19，复看之后重做按转录对账（`delivered.ts`），分支 `worktree-agent-a05012283b3d40ac2`（合进 `feishu-cc-m6` 5617c13 之后起）。复看的发现：上一版靠 `inbound.state` 得知哪一行自己回报执行了，事件经按会话的派发队列晚到，B 的条目仍会被对到同正文、没执行的 A；重启后再交出的条目让行一直欠着；`ours`、`owed` 只增不减。按主会话定的规则改：看条目那一刻读核心（新读 `delivery.mayHaveRun`），可能是它的行（`submitting`、`unknown`、`settled_at` 不早于条目 `sentAtMs` 减 1 分钟的 `delivered`）恰好一行、是没回报的 `unknown` 才报 `accepted`。去掉了 `ours`、`owed`、按 `inbound.state` 再对、`Followers.stateChanged`，也去掉了看过的 `uuid` 集合。我定的、主会话的话里没写的三处：一、窗口从条目的 `sentAtMs` 往前算 1 分钟，不从现在、也不从开跟算：主人回报 `accepted` 在提示进会话之后，晚于 `sentAtMs`，按条目算才挡得住重启后再交出的旧条目。二、匹配过的 `uuid` 集合不要：对上过的行留在 `delivered`、`settled_at` 晚于条目的 `sentAtMs`，再交出时自然在“可能是它的”里（“an entry counts once …”在没有这个集合时通过）。三、留着“恰好一行、还在 `submitting`”的条目，在有实例没了时（新加 `Generation.lost`，三处 `delivery.lost` 都经它）和每交出一条条目时再判：不靠事件，只读核心；不留的话“条目先到、行后转 `unknown`”这种（规格说是主要的那种 [推断]）就再也对不上，和主会话写的代价（只有同一句话发两次时不对）不符。测试（`claude-code-delivered.test.ts`）：新加事件晚到、重启后再交出两条，旧代码上都失败；“同正文两句”“已执行的一句 + unknown 一句”两条按新规则改了期望（都留在 `unknown`，后者加了 1 分钟窗口外的条目照样对上）；“counts once”改成第二句之后才转 `unknown`、钟走 10 分钟再重交；`core-stuck.test.ts` 加 `mayHaveRun` 一条。scratchpad 的复现照样通过（om_1 `unknown`、om_2 `delivered`）。规格 §4.2、§4.3、§7.2 第 11 条、§20 第 27 条改，§20 加第 38 条（`withdrawals.ts` 只在内存里的两处）、第 39 条（对账的代价）。没测：真 Claude Code 上没重跑；`sentAtMs` 早于 `done` 的说法是从 mod 的代码推的，没实测。
- 2026-12-19，再次复看之后（同一分支）：`delivery.mayHaveRun` 只看当前尝试，同正文的 X 执行了、转 `unknown` 后按“不发了”或“重新发送”就不算了，X 的条目再交出时没执行的 A 被报成 `delivered`。按主会话定的改：之前的尝试可能执行过的行（尝试号大于 1，或 `discarded` 而 `confirmed_by` 不空）再列一次、状态 `earlier`，只挡、不被报。我定的：尝试号大于 1 的一律算（状态库只留当前尝试的 `confirmed_by`，之前那次确认过没有看不出来），所以按过“重新发送”的行自己也不再对账。测试：`claude-code-delivered.test.ts` 末尾两条（复看的 `RECHECK`、`RECHECK2`，改了名字），上一版上都失败；`core-stuck.test.ts` 的 `mayHaveRun` 一条加了 `earlier`。规格 §4.3、§7.2 第 11 条、§20 第 39 条改。
- 2026-12-19，第三次复看之后（同一分支）：`earlier` 不再按会话过滤（新读 `inbound-rows.ts` 的 `rowsWithText`）：话题改绑到 s2 之后按“重新发送”的 X 进了 s2，X 的条目在 s1 再交出时照样挡住；当前尝试仍只看问的会话。测试：`claude-code-delivered.test.ts` 末尾 “a message sent again into another session, …”，`bc1b60d` 上失败；`core-stuck.test.ts` 的 `mayHaveRun` 一条加了按 s2 问时列出 s1 的 `earlier`。规格 §7.2 第 11 条、§20 第 39 条改，第 39 条加 7 天清除之后的重放（原有的，接受）。

2026-12-23：结票。变异检查那几条验收按用户 2026-12-21 的决定推迟到功能稳定以后（需求 §7），不再是退出条件；底层验收在 2.1.357 上全过（`docs/research/m7-acceptance.md`）。
