# 49: 桥接程序那 12 个没归类的幸存者：能杀的写测试杀掉，杀不了的写进迁移

Status: resolved
Blocked by: 47

## 做成什么

票 43 第一次完整改写里，桥接程序有 12 个幸存者既不在合并后的迁移里，也不在预检列的那 28 个里。43b 的运行把它们各记成杀死过一次，而那两次运行的杀死数只是上限。这次的 worker 里它们都存活；在主工作树原地逐个打上变异、单跑 `test/feishu-cc.test.ts` 也都存活。不处理的话，下次改写会把它们不带标签地收进桥接程序的基线。

逐个处理：

- 能写测试杀掉的写测试。其中 `default_new` 的 false→true、`SessionScopes.turn` 的 `===`→`!==`、`SessionEndpoints.close` 的 true→false 看起来都不是等价的。原地打上变异确认测试失败，再还原。
- 确实杀不了的，往 `/private/tmp/claude-501/s/796444270905/scratchpad/t43/migration.json` 加一条 `new`：写明 class（不能是 `gap`），note 写清为什么没有测试能杀死它。改之前先备份这个文件。用 `parseMigration` 校验，并确认每条 `line` 在当前源码里恰好出现一次。
- 若写的测试改动了迁移里已有 `new` 所在的行，或杀死了某条已有 `new` 的变异，同步改迁移：被杀死的那条要删掉，否则改写必失败。

## 依据

- 先读 `brief.md`、`CONTRIBUTING.md`（“One survivor”）。
- 票 43 的 Comments：2026-12-10 晚的长跑一条，里面列了这 12 个。它的重放结果在 `/private/tmp/claude-501/s/796444270905/scratchpad/t43d/rehearse-bridge.txt`，快照在 `t43d/bridge-mutate-snapshot/`，原地检查的日志是 `t43d/e2e-check.log`。
- 43b 的台账 `/private/tmp/claude-501/s/796444270905/scratchpad/t43b/ledger.txt` 里同类幸存者的写法。

## 在哪里测

桥接程序自己的测试；每个变异原地打上，跑对应的测试文件。一律 `nice -n 15`、`--test-concurrency=2`。不跑 mutator、完整检查、catalog 或全量基线改写。

## 验收

- [x] 12 个逐个有结论：被哪条测试杀死（附原地确认），或在迁移里加了带 class 和 note 的 `new`。
- [x] 迁移校验通过，每条 `line` 恰好出现一次，被新测试杀死的 `new` 已删除。
- [x] `npm run check` 通过。

## 不在这张票里

- 门槛的复查和重试：票 48。
- 完整改写：票 43。

## Comments

- 2026-12-10，主会话开这张票：票 43 长跑报出。挡票 43。
- 2026-12-10 晚，本票的实现（分支 m4-t49，第二工作树）：12 个里 7 个写测试杀掉，5 个往迁移加了 `new`。只改了测试、一个夹具和规格，`src/` 一行没动，所以迁移里已有的 `new` 引的行都没变；`packages/*/quality/mutation-baseline.json` 里作为条目原文出现的行，本票改到 0 条。脚本和日志在 scratchpad `t49/`（不入库）。
  - **先确认它们现在都活着**：12 个逐个原地打上，跑相关的测试文件（`nice -n 15`，`--test-concurrency=2`，`--conditions=dreamux-source`），12 个都是全过、存活；每次从备份还原，`git diff --quiet -- packages/bridge/src` 通过。例外一次：第一版脚本在 `set -u` 下因空数组中途退出、没走到还原，留下 5 个 `src` 文件带着变异；当即 `git checkout -- packages/bridge/src` 还原（那时 `src` 没有有意的改动），之后的脚本用 `trap` 保证还原，再全部重跑。
  - **逐个的结论**（杀死的：原地打上变异，下表的测试失败，且失败的就是这一条、断言如所写；没改动时这 7 个文件连跑 3 遍，133 个测试全过）：

    | # | 变异 | 结论 |
    | - | ---- | ---- |
    | 1 | `config-schema.ts defaults` `false`→`true`（`default_new`） | 杀死：`config-schema.test.ts` “what is not written takes its default…” 加了一句：没写 `takeover` 时 `default_new` 是 `false`（规格 §16.2）。原来的断言只拿 `defaults()` 和自己比 |
    | 2 | `config-schema.ts syntaxProblem` 删 `linePos?.[0]` 的 `?.` | `new`，defensive：给了 `LineCounter` 时 yaml 给每个位置不从 -1 开始的错误设 `linePos`，而 `parseDocument` 的错误位置都来自记号偏移或文本长度，不会是 -1（读 yaml 2.9.1 的 `errors.js`、`composer.js`、`public-api.js`；随机拼 30 万段坏 YAML，每个错误都有 `linePos`） |
    | 3 | `config-schema.ts lineOf` 删 `node.range?.[0]` 的 `?.` | `new`，defensive：`lineOf` 只拿到 `parseDocument` 组出来的节点，这种节点都有 `range`；类型里可选是给代码里新建的节点用的（随机拼 20 万段，每个节点都有） |
    | 4 | `notices.ts replayNotices` `??`→`\|\|`（`row['key'] ?? null`） | 杀死：`core-notices.test.ts` 那条读不出的行的测试多插一行键为空串的坏行，日志要写 `key: ''`，变异写成 `null`。走到这里的行本来就是绕过核心写进去的，空键和坏列一样可能 |
    | 5 | `waits.ts waits` `??`→`\|\|`（同上） | 杀死：`core-restart.test.ts` “a wait with one of its two columns…” 同样多插一行空键、只有 `waiting_since` 的行 |
    | 6 | `session-scopes.ts SessionScopes.turn` `===`→`!==` | 杀死：`dispatch.test.ts` 新测试 “an open asked while the one before it still builds…”：同步排一次关（没开着，立刻做完）和一次开，开在建片段时再来一次开。变异在关那次结束时删掉了开那次的记录，第三次就不排队，直接撞 `CONFLICT`。夹具 `sessioner` 加了会话 `slow-build`，建片段要等假时钟走过 `SLOW_BUILD_MS` |
    | 7 | `spawn.ts ask` `??`→`\|\|` | `new`，equivalent：`agent.adapter` 是 `first` 钩子，给第一个既不是 null 也不是 undefined 的回答，或者 undefined；`AdapterAnswer` 是 `true` 或一个对象，不会是别的假值 |
    | 8 | `spawn.ts resume` 删 `.get(sessionId)?.['agent']` 的 `?.` | 杀死：`core-spawn.test.ts` “the spawn service starts a session…” 加了一句：续接一个没登记的会话，得到 `failed`、`session s1 is not registered`；变异抛 TypeError |
    | 9 | `questions.ts Questions.list` `??`→`\|\|` 第 1 处 | `new`，equivalent：`status` 是 undefined 或 `open`、`answered`、`expired` 之一，不会是别的假值 |
    | 10 | 同上第 2 处 | `new`（`nth: 2`），同上 |
    | 11 | `waits.ts selectorKept` `&&`→`\|\|` | 杀死：`core-waits.test.ts` 新测试 “a resume wait that times out keeps no card…”：在等续接的消息上记下提示卡片（`setNotice` 不看状态），续接超时后 `originCard` 要是 null；变异把那张卡片记成了 `originCard` |
    | 12 | `endpoints.ts SessionEndpoints.close` `true`→`false` | 杀死：`endpoint.test.ts` 新测试 “once the session endpoints are closed…”：经 `bridge.endpoints` 只关本机接口（不关内核），再换代，之后带 `wait` 的轮询要立刻作答；变异给了新信号，轮询被挂住。实际关停时紧接着就是 `root.close()`，之后内核不接宿主的调用，所以产品里看不出这个差别；测的是 `close()` 自己说的“之后的调用都拿到已中止的信号”。没选删掉这个标志：它让 `SessionEndpoints` 不依赖 `Bridge.stop` 里两行的先后 |

  - **迁移**（`t43/migration.json`，改之前备份为 `t43/migration.pre49.json`）：加 5 条 `new`（上表 2、3、7、9、10），各放在同一文件已有条目的后面。`?.` 删掉的两条写 `"to": ""`（快照里就是这样记的；已有那条 `syntaxProblem` 写 `"."` 的是后一个 `?.`）。前后计数：指令 101 → 106，`entry` 13 不变，`new` 88 → 93（equivalent 68 → 71，defensive 18 → 20，unspecified 2）。被删的 `new` 0 条。
  - **校验**：`t43c/validate.ts`（门槛的 `parseMigration`，加每条 `new`/`now` 的 `line` 在本工作树源码里恰好出现一次、每条 `entry` 逐字节在内核基线里）：OK。再用 `t43c/rehearse.ts` 拿 t43d 的快照离线重放：`new` 对上 90（原来 85，加这 5 条），adopted 7，正好是上面 7 个被新测试杀死的；worse 还是原来那 3 条（`fault.ts` 的两条假杀死，`self-check.ts` 没有快照），只是下标变成 `survivors[90]`、`[93]`、`[103]`。
  - **新测试有没有杀死已有的 `new`**：把我碰过的文件里已有的 12 条 `new`（`questions.ts Questions.known`，`spawn.ts launchAnswered`、`topicMade`，`waits.ts expire`，`config-schema.ts parseConfig` 四条、`readSwitches`、`syntaxProblem` 两条，`endpoints.ts matchTemplate`）逐个原地打上，跑改过的 7 个测试文件（全文件，比只跑新测试范围大）：12 个都是 133 个测试全过，没有被杀死的。本票加的 5 条也对着现在的测试（这 7 个文件加 `config.test.ts`、`core-services.test.ts`）再跑一遍，都存活。
  - **没测的**：没跑 mutator、完整检查、catalog 或基线改写；上面的“存活”只对跑过的那几个文件成立，完整的 `run` 加 `confirm` 要等票 43 的改写。`npm run check`（`FEISHU_CC_GATE_PROCESSES=4`）通过。
