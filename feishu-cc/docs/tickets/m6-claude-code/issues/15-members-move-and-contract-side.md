# 15: `members.ts` 搬进适配插件目录；契约测试搬到桥接程序、改写到 `Side` 上（先只有参考桥接程序一边）

Status: resolved
Blocked by: 14

## 做成什么

`members.ts` 搬家的第二半，加契约测试搬家（决策票 01 第 4、5 项）。真的桥接程序那一边在票 34、41 加，本票把 `Side` 的形状定好、让全部共用用例对参考桥接程序跑通。做完之后：

- `Members`（`packages/mod/e2e/members.ts`）搬进 `packages/bridge/src/plugins/claude-code/`，参考桥接程序经桥接程序 `exports` 的子路径导入；`Members.store` 去掉没有成员、也没有持有者的会话，和不再是任何会话成员的进程（规格 §7.2“状态库”的“形状”）。成员记录留着实例标识串是票 33 的事，本票不加。
- mod 的 `package.json` 的 `exports` 加一个子路径，桥接程序的测试经它导入 `e2e/bridge.ts`（规格 §7.2“参考桥接程序”）。
- `packages/mod/test/bridge.test.ts` 里按规则驱动参考桥接程序的用例（约 45 个）搬到 `packages/bridge/test/`，改写到一个 `Side` 上，照 M5 的 `packages/bridge/test/feishu-contract.test.ts`。`Side` 的面照规格 §7.2“适配插件的结构和测试”的“契约测试一组用例跑两遍”那一列：从飞书一侧排一句话、按中性的词读一句话的状态、谁是持有者（看轮询的回答）、`liveness`、带着存储重启和丢了存储重启、撤回、设接管、假进程表和假进程记录。只对真的跑的用例（计划 M6 第 6 条那份清单）在 `Side` 上要能标出；本票只写参考的一边，那几条留给票 34。规则 9 那条写成经 `Side` 的“从飞书一侧排一句话”进来，真的一边由票 34 接到 `inbound.claim`。
- `packages/mod/test/bridge.test.ts` 只剩判 mod 的（`violations`）和模拟出错的桥接程序的（`faults`）；mod 的 `quality/gate.json` 里 `outside` 对 `e2e/` 的说明跟着改（决策票 01 第 4 项）。`packages/mod/test/` 里别的用参考桥接程序的测试（`link`、`order`、`attempts`、`withdraw`、探索器）是 mod 的测试，留在 mod。

## 依据

- 规格 §7.2“参考桥接程序”“适配插件的结构和测试”“状态库”；§19“本机接口”一行和“M6 的接缝”第 3 点。
- `docs/plan.md` M6 第 1 条第 3 点、第 2 条“M6 改 mod 的测试设施”第 2、3 点、第 6 条第 2 点。
- 决策票 01 第 4、5 项。

## 在哪里测

契约测试本身（规格 §19“M6 的接缝”第 3 点），本票只对参考桥接程序跑；mod 的测试照常通过。`Members.store` 的修剪加用例：成员都去掉之后存储里没有这个会话、这个进程。

已知的局限，写进测试文件开头：参考一边经包名导入 `members.ts`，在 mutator 的工作区里碰到的是没变异的那份（`CONTRIBUTING.md`“Importing another workspace”），所以 `members.ts` 的变异体要靠经相对路径导入它的测试杀，即票 25 起的适配插件测试和票 34、41 的真的一边。

## 验收

- [x] `members.ts` 在 `packages/bridge/src/plugins/claude-code/` 下，`packages/mod/e2e/` 里没有它；参考桥接程序经子路径导入。
- [x] `Members.store` 去掉空的会话和进程，有测试。
- [x] 原来的约 45 个契约用例都在 `packages/bridge/test/`，经 `Side` 对参考桥接程序跑，全过；`Side` 能标“只对真的跑”。
- [x] `packages/mod/test/bridge.test.ts` 只剩 `violations`、`faults` 两类；mod 的全部测试照常通过；`outside` 的说明改了。
- [x] `npm run check` 通过（两个工作区的 `measured`、`coverage`、`dryer` 都过）。

## 不在这张票里

- 契约测试的真的一边、`claude-code` 夹具插件：票 34；只对真的跑的那几条：票 41。
- 给参考桥接程序加 30 秒上限、中断时撤回：不加（规格 §7.2“参考桥接程序”，决策票 11 第 2 项）。
- 成员记录留实例标识串：票 33。

## 碰同一批文件

`packages/mod/e2e/bridge.ts`、`packages/mod/test/bridge.test.ts`、`packages/mod/test/fakes.ts`、`packages/bridge/package.json`（票 14，在前）；`members.ts`（票 26、33 之后还会改）；`packages/mod/package.json`（票 35 再加 `e2e/run.ts` 那边的子路径）、mod 的 `quality/gate.json`（票 35 若加新模块也改 `outside`）；契约测试文件和 `Side`（票 34、41 在后）、桥接程序的 `quality/gate.json`（票 34、41 若调 mutator）。

## 规矩

- 开工前读 `CONTRIBUTING.md` 和本目录的 `brief.md`；领票时把 `Status:` 改成 `claimed`。
- 先写失败的测试，再写实现（规格 §19“原则”）；测行为，不测实现。
- 每次提交前 `npm run check` 通过；一张票一次或几次本地提交，不推送。
- 在门槛之外自己跑测试或变异：`nice -n 15`，`node --test` 加 `--test-concurrency=2`。
- 代码里不写内部域名、本机路径、App ID、密钥。
- 协议只照 `docs/plan.md` M6 第 2 条改，只在票 13 改；不改消息。本票发现非改协议不可：停下，写进 `## Comments` 交主会话。
- 参考桥接程序一直要能用：搬家的每一步之后，`packages/mod/test/` 里用它的测试照常通过；mod 的端到端运行（`packages/mod/e2e/run.ts`）还导入得了它（真跑在票 35、37）。
- 规格和行为同一次工作里改：做完、有测试证明的说法从 [设计] 改成 [已测试]，写上测试名。做法和规格不符或走不通时，按 `docs/agents/domain.md`“Flag conflicts”写进 `## Comments` 交主会话，不自己改设计。
- 结票：勾验收、`Status: resolved`，和完成的那次提交一起。

## Comments

- 2026-12-18 实现（提交 012b875、1c7be2e）：
  - `packages/mod/e2e/members.ts` 原样搬到 `packages/bridge/src/plugins/claude-code/members.ts`（只改了导入：`@feishu-cc/mod/protocol`、`./process-start.ts`），桥接程序 `exports` 加 `./claude-code/members`，参考桥接程序经它导入。mod 的 `exports` 加 `./reference-bridge` 指向 `e2e/bridge.ts`。
  - `Members.store` 去掉没有成员也没有持有者的会话、不再是任何留下的会话成员的进程，注册时报过的配置目录照留（规则 1 还要读）。测试在 `packages/bridge/test/claude-code-members.test.ts`，经相对路径导入，三条先失败后通过：“once its members are gone, the store keeps neither the session nor their processes; the config dirs stay”“a process that moves to another session leaves no empty session in the store; one that left stays a member”“what the store keeps restores the same members, and stores the same again”。
  - 契约测试 `packages/bridge/test/claude-code-contract.test.ts`：原 `bridge.test.ts` 53 个里搬来 48 个，加 1 个（“rule 4: a takeover set from Feishu answers the holder’s held poll at once”），共 49 个对参考桥接程序全过。手动把 `Members.before` 的 `>` 改成 `>=` 试过，三条失败。`Side.real` 标只对真的跑，参考的一边是 `false`；票 41 的用例放在 `if (side.real)` 里。
  - `packages/mod/test/bridge.test.ts` 剩 6 个：判 mod 的 5 个原样留下（含“rule 2: an instance that moves to another session and back …”，它整条只判 `violations`；“a bridge restarted without its store …”，它只断言 `violations` 为空），加 1 个从规则 9 那条拆出来的 `faults.sendRefused`。mod 的 `quality/gate.json` 里 `outside` 对 `e2e/` 的说明改了。
- 本票定的（写进规格 §7.2“适配插件的结构和测试”契约测试那一条，[设计]）：
  - 中性词：`listed`、`confirmed`、`unknown`、`done`、`requeued`、`rejected`、`withdrawn`；规则 9 拒收的也读作 `rejected`（参考桥接程序原来对它 `stateOf` 是 `undefined`）。
  - 尝试的 ID 由 `Side.attempt(key, n)` 给，用例不写死 `c-1~2`；真的一边 ID 怎么来由票 34 定。
  - 谁是持有者：候选实例各发一个按持有者身份、接管值和桥接程序相反的轮询（规则 4 要当场答），答 `holder` 的就是。
  - 参考桥接程序独有的读法改成它们引起的事：`hasEligible`、`hasPresent` 改成“有终端在上面时一句话被拒还是排上”或轮询的回答；`gaps`、日志里 `refuse`、`leave` 的 `taken` 不再断言（规则 3 不要求数缺口）。`Side` 比票里列的多三样读法：`sessionOf`（一句话排在哪个会话）、`resultOf`、`taken`（接过的事件），都是用例要的、按中性的词。
  - 假进程记录是一张表（配置目录、进程号 → 会话），`sessionOf` 和 `recordedOn` 都读它；`recordedOn` 只认进程还在的记录（规则 1 的“记录过期”）。
  - “hello”那条只断言协议版本和 `bridgeVersion` 是字符串，“读不了的请求”那条只断言 4xx/5xx：真的宿主对非 JSON 回 400，参考的回 500。
- 交主会话：`packages/mod/src/protocol.ts` 开头的注释还写着默认策略在 `e2e/members.ts`（“the reference bridge keeps the defaults, in one place: e2e/members.ts”），现在在 `packages/bridge/src/plugins/claude-code/members.ts`。只是注释里的路径，不改规则；但票里规定协议只在票 13 改，所以本票没动，请主会话决定在哪张票顺手改。
- 没测的：变异测试没跑（照说明留给主会话在集成分支上跑）；`members.ts` 的变异体只有 `claude-code-members.test.ts` 的三条和票 25 起的测试能杀，契约测试的参考一边杀不了（文件开头写了）。mod 的端到端运行（`npm run e2e`）没真跑，只确认 `e2e/run.ts` 的导入都解析得了。
