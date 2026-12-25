# 31: 适配插件：跟随转录、从同步进度接着读、交出中性更新

Status: resolved
Blocked by: 24, 25

## 做成什么

读转录里碰文件、按接管开停的那一半（决策票 10），用票 24 的解析和翻译。做完之后：

- 跟随转录的真薄壳，接进 `index.ts`：只读、不加锁；文件监听加每 2 秒取一次大小比对；读到的只处理到最后一个换行，半行留到下次；文件变小从头重读；一行解析不了记日志跳过（规格 §7.4 第 1 条）。
- 只跟接管中的会话：`setup()` 里按 `takeover.list` 开跟，之后按 `root` 上挂的 `takeover.changed` 开、停；路径取 `sessions.transcript_path`；跟随表放在插件对象上，`dispose()` 全停（规格 §7.4 第 1 条，§7.2“处理函数挂在哪”）。
- 起点：以同步进度为唯一的起点，开跟时从头建索引，有同步进度且找得到就交出它之后的条目，否则从此刻末尾开始（文件还不在算 0），不另记偏移（规格 §7.4 第 9 条、§10.5）。
- 每条条目一次 `sessions.update`（`committed: true`），不攒批（规格 §6.1“M6 交出的那一层”、§7.4 第 8 条）。
- 落定改绑到新会话后，新会话被接管时照常对它的新文件开跟（规格 §7.4 第 7 条）。

## 依据

- 规格 §7.4 第 1、7–9 条；§6.1“M6 交出的那一层”；§10.5；§7.2“适配插件的结构和测试”的“处理函数挂在哪”。
- `docs/plan.md` M6 第 4 条第 1、2 点。
- 决策票 10；实测 `docs/research/m6-transcript.md` 第 2 节。

## 在哪里测

- 真薄壳（brief 第 2 处）对临时目录里的文件：追加整行、追加半行再补完、监听没触发时 2 秒兜底读到（假时钟或可注入的间隔）、文件变小、坏行、文件后来才出现。测试起的监听在测试结束前关掉。
- 适配插件的逻辑（brief 第 1 处），假的跟随端口、票 24 的夹具：接管开时开跟、关时停；`setup()` 按 `takeover.list` 开跟；有同步进度时只交它之后的、没有时从末尾开始；每条一次 `sessions.update`；`dispose()` 后不再交。

## 验收

- [x] 真薄壳的几种情形有测试，不加覆盖率豁免。
- [x] 按接管开停、起点、每条一次更新，各有测试。
- [x] 规格 §7.4 第 1、9 条写上测试名（监听在真负载下漏不漏仍是 [设计]）。
- [x] `npm run check` 通过。

## 不在这张票里

- 按转录对账 `unknown`：票 32。
- 同步进度前进、重画、分支判断：M7（M6 里同步进度从不前进，规格 §7.4 第 9 条“代价”）。

## 碰同一批文件

`index.ts`（真端口接入，票 30 也接）、`plugin.ts` 的 `setup()`、`dispose()` 和 `takeover.changed` 挂载、测试世界。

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

2026-12-18，实现（分支 `worktree-agent-afa37018fb187b314`，本地提交）：

- 做了什么：`packages/bridge/src/plugins/claude-code/transcript-file.ts`（真薄壳：`transcriptFollower(clock, watch?)`、`TranscriptFile`、`watchFile`、`FOLLOW_POLL_MS`）；`follow.ts`（`Followers`：按会话的跟随表，`setup()` 按 `takeover.list` 开跟，`takeover.changed` 开停，`dispose()` 全停；`SessionTranscript`：开跟时建索引、从同步进度起交、之后每读到一条交一条，坏行记 `transcript.line-skipped`）。共用文件只改了几行：`plugin.ts`（`follow` 端口改成必给，`TranscriptListener` 的注释写明“每读一次告诉一次、第一次在 `follow` 返回前”，`start()` 建 `Followers`，`mount` 多挂 `takeover.changed` 和 `dispose`）、`generation.ts`（`DEPS` 加 `sync`）、`index.ts`（接 `transcriptFollower(input.clock)`）、测试世界（`claude-code-world.ts` 每个世界重置假转录）、夹具 `claude-code-plugins/claude-code/index.ts`（接假端口）。新夹具：`test/fixtures/transcript-files.ts`（假的跟随端口，照真薄壳的说法告诉；外加听到的 `session.update` 和 `sync` 服务）、`test/fixtures/claude-code-plugins/updates/`（在 `root` 上听 `session.update`，`setup()` 里把 `sync` 交给测试）。测试：`test/claude-code-transcript-file.test.ts`（真薄壳 9 条，对临时目录里的真文件）、`test/claude-code-follow.test.ts`（插件逻辑 12 条）。`test/claude-code-plugin.test.ts` 两条期望跟着改（依赖多了 `sync`，`root` 上多了 `takeover.changed`）。规格 §7.4 第 1、7、8、9 条，§7.2“构造函数收端口”“处理函数挂在哪”，§10.5 写上实现、测试名和标签。
- 本票替票里没定的事定了（都写进规格 §7.4 第 1、9 条，标 [设计]）：
  1. 只跟 `agent` 是 `claude-code` 的会话。第一次跑门槛时 M5 的验收自测失败（`ConfigFile's poll, and no other timer of POLL_MS, is set`，`2 !== 1`）：验收运行器的假适配插件的会话被接管，`claude-code` 也去跟它（路径不存在，每 2 秒兜底一次），多出一个 2000 毫秒的计时器。别的适配插件的会话本来就不归它，加了这条判断和测试。
  2. 接管了、却从没注册过的会话没有转录路径，不跟（注册之后才接管的那条路由核心保证；注册时接管已开、之后才注册的情形不开跟，没有实际路径会走到）。
  3. 端口的约定：每读一次告诉一次 `lines`（没有新行就是空表），开跟时的第一次在 `follow` 返回之前，它就是“此刻的文件”；文件变小时先 `reset` 再给新内容的全部整行。插件据此不必另问“读到哪了”。
  4. 文件变小后按开跟同样的起点规则重来（重新建索引，新内容里找得到同步进度就交它之后的，否则从新内容的末尾）。
  5. 真薄壳的读法：监听挂在文件上（文件还不在时不挂，每次兜底再试；出错就关、下次兜底再挂；变小时重挂），按字节切到最后一个换行再解码，空行不交，一次 `readSync`，读少了下次接着读。
- 实测里新见的事实（已写进规格 §7.4 第 1 条，[已测试]）：macOS 上挂上文件监听后、同一轮事件循环里紧接着的那次追加，监听不报，之后的照常报（node 探针：同步追加不报，300 毫秒后的追加 4 毫秒内报到），和 M4 票 46 在配置上见的一样；开跟那一刻的追加靠 2 秒兜底。真薄壳的监听测试因此每 50 毫秒追加一行，直到监听报到。
- 交给票 40 看的：`test/helpers.ts` 的 `polled` 要求假时钟上只有一个 2000 毫秒的计时器。真插件跟着一个 `claude-code` 会话时就多一个；票 40 每 2 秒的检查也是 2000 毫秒，在装了真 `claude-code` 插件、又调 `polled` 的测试里会撞上同一条断言。
- 证明：`npm run check` 通过。门槛外手动变异：`follow.ts` 7 个（去掉“已在跟就不再开”、`enabled` 恒真、只看会话在不在不看 `agent`、开跟时不按同步进度交、`reset` 不清“已开始”、`reset` 不换新索引、坏行不记日志），先活下来两个：“已在跟就不再开”（补了直接调 `Followers` 的测试 “a session followed already is not followed twice, …”）和“`reset` 不换新索引”（变小测试原来缩成旧内容的前缀，旧索引照样对；改成缩成另一个夹具的内容），补后全被杀；`transcript-file.ts` 7 个（不认变小、不告诉 `reset`、停了照读、`shrank` 空转、出错不关监听、不留半行、停了不取消兜底）全被杀。mutator 没跑（主会话在集成分支上跑）。
- 没测的：监听在真负载下漏不漏（仍是 [设计]，只有 2 秒兜底的测试）；真 Claude Code 写的转录没有跟过（夹具是票 24 现造的，跟随测试用它们的行，没起会话）；同一会话在配置重载的新旧两代之间，新一代 `setup()` 开跟和旧一代 `dispose()` 停之间若有追加，可能交两次（没测，M6 没人消费 `session.update`）；跟随期间 `Transcript` 一直留着读过的每条更新，很长的会话内存随之涨（写进规格第 9 条的代价，[推断]）；文件被换成新文件而且不比原来小的情形（没见过，按大小比对认不出）。
