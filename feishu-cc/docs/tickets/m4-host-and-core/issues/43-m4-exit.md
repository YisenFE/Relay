# 43: M4 退出：逐条走退出标准，证据标签改成实情，完整检查通过并留下记录

Status: resolved
Blocked by: 19, 20, 21, 22, 23, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56

## 做成什么

M4（宿主层与核心这个里程碑）收尾：在 M4 的集成分支上，逐条走 plan M4 第 7 条的退出标准，每条找到证明它的测试或命令输出；把规格里已经有测试证明的 [设计] 改成 [已测试]；跑完整检查并留下记录；更新 plan 的 M4 状态。U7、U8、U9 指 M3 的第 7、8、9 单元（内核降 CRAP 和改编译选项、拆文件和统一格式、对外接口收尾），它们剩下的部分在 M4 的票 19–22、42 里做。票 24（用户在本机跑 `npm run types`）不挡这张票，它的状态照实写进 plan。

`docs/` 不在完整检查的记录覆盖范围内，所以顺序是：先把代码和非 `docs/` 的改动全部提交，跑 `npm run check:full`（约两小时，门槛自己降优先级、控制并发），它在干净的工作树上通过后给 HEAD 加记录；再改规格的标签和 plan 的状态（只动 `docs/`），提交后 `npm run check:recorded` 仍返回 0。完整检查之后若又改了 `docs/` 以外的任何文件，记录就失效，要重跑。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`（“The quality gate”“A passed full check is recorded”）。
- plan M4 第 7 条（退出标准，逐条见下）、第 0 条（内核余项）、§3 第 11 项（等用户的事项，退出时照实写状态）；第 12–15 项用户 2026-12-09 已定，第 16 项同日已告知。
- `CLAUDE.md` 的工作规矩：里程碑说做完之前 `npm run check:full` 通过、`npm run check:recorded` 返回 0；说清楚测了什么、没测什么、要不要用户帮忙。
- 规格的证据标签约定：每条说法打 [已测试]、[文档] 或 [设计]，和行为同一次工作里改。
- 票 34 里“全表各格归哪张票”那张表：入站转换表测试全绿的核对清单。

## 在哪里测

不新写功能测试；本票只核对、跑完整检查、改文档。逐条退出标准对上已有的测试（写下测试名或测试文件），对不上的回到对应的票补测试，不在本票里临时补。完整检查用 `npm run check:full`（门槛自己 nice 15、按核数一半控制并发）；本票里单独跑的任何测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

plan M4 第 7 条，逐条：

- [x] 示例插件（桥接程序测试目录里的夹具，不进 `src/plugins/`、不进发布物）启动时被加载并激活；运行中把 `plugins.<名>` 从关改成开后被装上，改回关则停用。写下证明它的测试。
- [x] 改了它读的配置段后按段换代。写下证明它的测试。
- [x] 出错能停用后 60 秒重试，1 小时内再犯一直停用，每次停用都发宿主提示；启动时激活失败同样重试；运行中改配置新开、激活失败的，配置照常生效，它和启动时一样进 60 秒重试。写下证明各点的测试。
- [x] 入站转换表的测试全绿：按票 34 的归属表逐格对上测试（标明“不在 M4”的那一格除外，并写明理由）。
- [x] `feishu-cc status` 能经管理端点拿到状态汇总（规格 §18），停工状态下也能。写下命令行接缝里证明它的测试。
- [x] 第 0 条里挡宿主的内核余项做完（票 19、20），并行的几项在 M4 的完整检查之前做完（票 21、22、23、42）；`npm run check:full` 通过、`npm run check:recorded` 返回 0。

另外：

- [x] 规格里 M4 实现过、有测试证明的说法从 [设计] 改成 [已测试]，并写上是哪个测试（或测试文件）；没有测试证明的保持 [设计]，不改。至少逐节过一遍 brief 列的那些节（§3.1、§3.3–§3.5、§4.1–§4.4、§5.1–§5.6、§6.2、§7.2 宿主做的部分、§16.1、§16.2、§18）。
- [x] plan M4 加一段“状态”（带日期）：做完了什么、完整检查的结果和用时、和设计不一致的地方、没测的和需要用户帮忙的（票 24 的状态；§3 第 12–15 项用户 2026-12-09 已答复，照答复实现了没有）；M3 的 U7、U8、U9 和“合并后再议”各条标为完成。
- [x] `docs/tickets/m4-host-and-core/` 下 19–42 各票（24 除外，按它的实际状态）的 `Status:` 为 `resolved`、验收已勾。
- [x] 完成后交一次独立评审（`CLAUDE.md`“Subagents and reviews”），评审引出的修改若动了 `docs/` 以外的文件，重跑完整检查。
- [x] `npm run check` 通过。

## 不在这张票里

- 补任何功能或测试：回到对应的票。
- 推送：等用户的话（`CLAUDE.md`）。
- M5 及以后的任何东西。

## Comments

- 2026-12-09，票 20：变异基线里没有条目原文被改到；mutator 会在新方法 `Runtime.keyOf` 上生成新的变异，`Runtime.invokeService` 里调用时的缺方法检查删了、它的变异点随之消失，结果第一次在本票的完整检查里出现。手写目录 `X13-binding-missing-method` 照旧，改写了 `C-keyed-reaches-all-keys` 的原文，新增 `C-key-error-raw`、`C-key-error-reported`，各在门槛外原地跑过一次，都被杀。
- 2026-12-09，票 25：`packages/bridge` 第一次有源码，它的 `quality/gate.json` 里的 mutator 配置（`run` 排除子进程测试 `test/feishu-cc.test.ts`、`confirm` 照跑，并发 2）没跑过；本票的完整检查是桥接程序第一次进 mutator，幸存者要补测试，补不了的用 adopt 写首个 `packages/bridge/quality/mutation-baseline.json`（CONTRIBUTING“Onboarding a workspace”第 3、4 步）。读 `scripts/src/workbench.ts` 看过复看的副本：副本是 `<系统临时目录>/feishu-cc-mutants-*/<n>/packages/bridge`，旁边的 `node_modules` 链到仓库的，所以内核和 `@feishu-cc/mod/protocol` 按包名解析到真实的源码（它们不是被变异的工作区，没关系）；`cpSync` 保留入口脚本的可执行位（实测）；桥接程序没有跑 tsc 的测试，不缺仓库根的 `tsconfig.base.json`。这些是读代码和小实测得出的，mutator 没跑过。
- 2026-12-09，票 26：`src/core/store.ts` 的 `openCurrent` 里那条三项 PRAGMA：这个 SQLite 的 `synchronous` 不设也是 2（FULL），测试分不出设没设它，mutator 若在那一行上出幸存者就是这个原因（`journal_mode` 和 `fullfsync` 测得出）。桥接程序本票仍没有 `mutation-baseline.json`。
- 2026-12-09，本票的前置修复：第一次 `npm run check -- mutator` 里桥接程序 46 个文件全部 “Baseline failed”：启动器的 `TMPDIR`（macOS 上 69 字节）下，`scratch` 默认的 `$HOME/.local/state/feishu-cc/run/bridge.sock` 超过 socket 路径的 103 字节上限（实测按同样形状的 `TMPDIR` 复现，8 个测试失败，其中 mutator 跑的只有 `test/problems.test.ts`）。修法：`problems.test.ts` 不建 socket，改 `scratch(t, '')`；`scratch` 在系统临时目录下放不下 socket 路径时改在 `/tmp/feishu-cc-test-*` 下建（只有 mutator 不跑的端到端测试会走到，代价写在 CONTRIBUTING“Nothing left behind”）。修后同样形状的 `TMPDIR` 下桥接程序 532 个测试全过；mutator 步骤本身没重跑。
- 2026-12-09，票 43 的一部分（内核、mod、`scripts` 的变异发现；桥接程序由另一个代理处理，它的 `adopt` 由那边补进同一个迁移文件）：输入是主会话在 37aa50c 跑的 `npm run check -- mutator`。
  - **mod、`scripts`：没有发现。** mod 8 个幸存者对上基线 8 条，`scripts` 27 个对上 27 条；没有 `survived`、`gone`、`killed now`、`uncovered`，也没有“源码在 mutator 读过之后改了”的行。用 `scripts/src` 的 `identify` + `judgeMutations` 拿这次的 `.metrics/mutate/*.edn` 和现在的基线离线重放了一遍：两处 worse、stale 都是空的。票 19、20、42、44 在内核新写的代码（`Runtime.keyOf`、`first`、`o.onError?.bind(o)` 的 `?.`、`checkStaged` 的 `?.failure`）这次没有留下幸存者；`scripts` 的 `record.ts`（`recordedFullCheck`）、`workbench.ts`（`exec`）各有一个幸存者，都是基线已列的条目，没有基线之外的。
  - **内核：13 条 `gone` 对 13 个 `survived`，都是票 42 的 lint 改写和格式化换了原文的同一个变异**（和票 42“格式化”一节列的新原文逐条一致）。迁移里把这 10 个函数各自搬回自己，13 条都用 `entry`（从基线文件逐字取）+ `now`（这次运行算出的原文）配对；`Runtime.ctx` 的两条、`Runtime.keys` 的三条原来在同一行，`now` 按原来的 `nth` 对应格式化后从上到下的各行。指令不写 class/catalog/note，标签随条目留下。
  - **内核唯一的新幸存者 `src/order.ts` `withCycle` `+` → `-`**（`return { order, cycle: [n, ...path.slice(path.indexOf(n) + 1), n] }`）：已有的环测试全是两个插件的环、走法从环上开始，`slice(0 + 1)` 和 `slice(0 - 1)` 结果一样。补了测试 `order-and-blame.test.ts` “§7 (cycle errors name the loop): a loop of three is named whole, and a walk that enters a loop from outside it names only the loop”：三个插件的环要报 `x → y → z → x`，从环外的 `a` 走进 `x ↔ y` 的要报 `x → y → x`。原地确认：手工打上变异，该文件 11 个测试里只有它失败（报 `x → z → x`；第二种走法单独看报 `x → a → x → y → x`），还原后 `git status` 源码无残留。内核规格 §16 的测试数改成 371。
  - **second look 在完整副本里杀掉的两个**：`src/runtime.ts` `Runtime.build` 第一行 `g.phase.status === 'staging' && node.state !== 'opening' && g.rec.live ? …` 的两个 `&&` → `||`，基线本来没有，不用处理。它们只在复看里死，是因为杀它们的是 `test/types.test.ts`（`||` 让 `g.rec.live` 不再收窄，tsc 报错；原地打上第一个，`types.test.ts` 9 个里 7 个失败，未变异时 9 个全过），mutator 的工作进程不跑这个文件。
  - **重放迁移**：同一套离线重放，把这两个和 `withCycle` 那个算作被杀：worse 和 stale 都是空的，打印 13 对 `old -> new (… survivors[i])`，重写后的内核基线还是 23 条，每条的函数、变异和标签和现在一样。不带迁移重放时，得出的 14 条 worse 和 13 条 stale 和日志逐字一样，说明重放和这一步本身的判断一致。
  - 迁移文件（内核部分，不入库）：`/private/tmp/claude-501/s/796444270905/scratchpad/t43/migration-core.json`，内容如下：

```json
{
  "moves": [
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.attribute",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.attribute"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.constructor",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.constructor"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.ctx",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.ctx"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.facade",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.facade"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.keys",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.keys"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.node",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.node"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.open",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.open"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.publisherOf",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.publisherOf"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.statuses",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.statuses"
      ]
    },
    {
      "from": "packages/kernel/src/runtime.ts#Runtime.use",
      "to": [
        "packages/kernel/src/runtime.ts#Runtime.use"
      ]
    }
  ],
  "adopt": [],
  "survivors": [
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.attribute",
        "from": "??",
        "to": "||",
        "line": "return this.error('HANDLER', `${plugin} failed in ${hook ?? phase} @ ${node.info.path}: ${message(e)}`, { plugin, hook, scope: node.info.path, phase }, e)"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.attribute",
        "line": "`${plugin} failed in ${hook ?? phase} @ ${node.info.path}: ${message(e)}`,"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.constructor",
        "from": "??",
        "to": "||",
        "line": "this.sink = o.onError ?? ((e) => console.error(e))"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.constructor",
        "line": "o.onError?.bind(o) ??"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.ctx",
        "from": "?.",
        "to": ".",
        "line": "if (!isKind(this.host.members[kind?.id], 'scope')) throw this.error('INVALID', `${name}: ctx.data() of '${kind?.id}', which is not a scope kind of this host`, { plugin: name, scope: node.info.path, phase: 'call' })"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.ctx",
        "line": "if (!isKind(this.host.members[kind?.id], 'scope'))"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.ctx",
        "from": "?.",
        "to": ".",
        "line": "if (!isKind(this.host.members[kind?.id], 'scope')) throw this.error('INVALID', `${name}: ctx.data() of '${kind?.id}', which is not a scope kind of this host`, { plugin: name, scope: node.info.path, phase: 'call' })",
        "nth": 2
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.ctx",
        "line": "throw this.error('INVALID', `${name}: ctx.data() of '${kind?.id}', which is not a scope kind of this host`, {"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.facade",
        "from": "?.",
        "to": ".",
        "line": "if (!has(frag.gen.spec.deps) && !optional) throw this.error('UNDECLARED', `${name} uses service ${s?.id} without declaring it in deps or optional`, { plugin: name, scope: node.info.path, phase: 'call' })"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.facade",
        "line": "throw this.error('UNDECLARED', `${name} uses service ${s?.id} without declaring it in deps or optional`, {"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.keys",
        "from": "?.",
        "to": ".",
        "line": "if (!h?.keyed) throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, { hook: h?.id, scope: node.info.path, phase: 'call' })"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.keys",
        "line": "if (!h?.keyed)"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.keys",
        "from": "?.",
        "to": ".",
        "line": "if (!h?.keyed) throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, { hook: h?.id, scope: node.info.path, phase: 'call' })",
        "nth": 2
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.keys",
        "line": "throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, {"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.keys",
        "from": "?.",
        "to": ".",
        "line": "if (!h?.keyed) throw this.error('INVALID', `keys() of ${h?.id}, which is not a keyed hook`, { hook: h?.id, scope: node.info.path, phase: 'call' })",
        "nth": 3
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.keys",
        "line": "hook: h?.id,"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.node",
        "from": "0",
        "to": "1",
        "line": "kind, info: { kind: kind.id, name, path }, depth: parent ? parent.depth + 1 : 0, data, parent, children: new Set(),"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.node",
        "line": "depth: parent ? parent.depth + 1 : 0,"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.open",
        "from": "??",
        "to": "||",
        "line": "const node = this.node(kind, parent, `${kind.id}:${name ?? ++this.seq}`, data)"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.open",
        "line": "const node = this.node(kind, parent, `${kind.id}:${name ?? String(++this.seq)}`, data)"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.publisherOf",
        "from": "??",
        "to": "||",
        "line": "const hook = (prospective ? rec.staging?.spec ?? rec.spec : rec.spec).publishes.find((h) => h.id === id)"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.publisherOf",
        "line": "const hook = (prospective ? (rec.staging?.spec ?? rec.spec) : rec.spec).publishes.find((h) => h.id === id)"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.statuses",
        "from": "??",
        "to": "||",
        "line": "if (failed) throw this.error('ACTIVATION_FAILED', failed.reason ?? 'activation failed', { plugin: failed.name, phase: 'setup' })"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.statuses",
        "line": "throw this.error('ACTIVATION_FAILED', failed.reason ?? 'activation failed', {"
      }
    },
    {
      "entry": {
        "in": "packages/kernel/src/runtime.ts#Runtime.use",
        "from": "??",
        "to": "||",
        "line": "const err = this.error('UPGRADE_FAILED', `upgrade of ${versions} rolled back; old version(s) still active: ${message(e)}`, { plugin: (e as KernelError).plugin ?? upgrades[0].rec.name, scope: (e as KernelError).scope, phase: 'upgrade' }, e)"
      },
      "now": {
        "in": "packages/kernel/src/runtime.ts#Runtime.use",
        "line": "plugin: (e as KernelError).plugin ?? upgrades[0].rec.name,"
      }
    }
  ]
}
```
- 2026-12-10，本票的桥接程序部分（mutator 探测；另一个 agent 管内核、mod、scripts 的部分）：桥接程序第一次进 mutator，按门槛的参数（`quality/gate.json`：4 个 worker，`--test-concurrency=2`，`run` 排除 `test/feishu-cc.test.ts`）只跑 `packages/bridge` 的 mutator 步骤，没跑完整检查，也没跑 `npm run baselines`。驱动脚本在 scratchpad（`t43b/bridge-mutator.ts`：调 `runCheck(['mutator'])`，工作区只列桥接程序，可给文件清单）。
  - 三次运行。第 1 次 12-09 22:16–12-10 02:51，mutator 16488 s：只有 18 个文件变异成，另外 28 个文件 “Worker build failed”：mutator 的 worker 里，不 import 被变异文件的文件是符号链接，夹具插件目录也成了链接，`pluginDirs` 用 `Dirent.isDirectory()` 认不出链接，`test/reload.test.ts` 报 5 次 `config.unknown-plugin`。修在 857c660（插件根下带 `index.ts` 的链接也是插件目录，规格加了一句 [已测试]）。第 2 次 03:02–08:35，只跑那 28 个文件，mutator 19969 s，25 个变异成；dispatch、endpoints、log 三个文件的 worker 基线挂在 `test/cli.test.ts` 的 “status of a running bridge … then a newer file that does not validate”。第 3 次先跑这三个，dispatch 变异完（约 09:15–09:41）后我停了它（我要原地改源码确认杀死，不能和在跑的 worker 共用工作树），dispatch 的结果留用，但它没经过门槛的复看；接着 09:43–10:27 只跑 endpoints 和 log，2586 s。合计约 40600 s，门槛参数下桥接程序的 mutator 约 11 小时，比内核长得多，排完整检查的时间要算进去；第 1、2 次都在复看之前就 exit 2 了，复看（金丝雀加逐个确认）的时间不在里面。
  - 共 984 个变异点，记录的幸存 123 个。写了测试杀掉 37 个（提交 e285215、3f61d0b、0c554c4；其中 `loader.ts pluginDirs` 那一个随 857c660 的修法消失）；其余 36 个都在 lane2 原地改回变异跑过对应测试文件、看到失败、还原、`git status` 干净。留下 86 个，另加 2 个被记成杀死、其实存活的（见下一条），共 88 个：equivalent 67、defensive 19、unspecified 2，没有 gap。记录的 86 个都在开发副本里对 `test/feishu-cc.test.ts`（子进程测试，`run` 不跑、复看跑）单独跑过，全部存活。逐条的理由在下面迁移的 `note` 里。
  - 第 2、3 次运行的杀死数是上限：那个 cli 测试在 worker 里会挂（挂了 3 个 worker 基线），逐个变异时它挂了也记成杀死。已知的一对：`config-schema.ts parseConfig` 第 89 行的 `??`→`||` 和 `0`→`1` 的第 1 处，第 2 次运行记成杀死，10:45 在安静的机器上对 `run` 的测试集原地跑，两个都存活；它们的第 2 处记成幸存。这两个已作为 `new` 加进草稿。可能还有没发现的：最终运行会把它们当成本次探测没列出的幸存者，由 adopt 不带标签收进基线。
  - **挡完整检查的问题，没修**：上面那个 cli 测试在几份测试同时跑时常常失败。第 3 次的复看里 4 个金丝雀副本 4 次全挂在它上面，门槛判 “under this load a kill proves nothing”，mutator 步骤失败。我在一份副本里同时跑 4 遍桥接程序的测试（各 `--test-concurrency=2`，nice 15）三轮：前两轮 4 遍全挂在它上面（有一遍还挂了 `config.test.ts` 的 “deleted while running …”），第三轮它 4 遍都过、另有一遍挂了 `config-update.test.ts` 的 “config.update writes the file …”（也靠目录监听）；单独跑一遍 541 个全过。另起进程实测：每轮新建目录、挂上 `fs.watch`、20 ms 后写 `config.yaml`，安静时 20 次都在 2.2 s 内看到，4 遍测试同时跑时 40 次里有 3 次 3 s 内没看到。也就是负载下刚挂上的目录监听会漏掉或拖很久报告紧接着的写，测试 10 s 内就一直看不到；这解释了它会挂，解释不了前两轮 4 遍全挂。`npm run check` 在机器负载 6–9 时也偶尔挂在它上面（本次两回）。这个测试来自 37aa50c（票 41），lane2 没改 `config-file.ts` 也没改它的测试体；没在 e258b62 上做同样的 4 遍并跑，不能说它在 lane2 之前就挂。完整检查前要先修它（例如测试不依赖刚挂上的监听，或产品在挂监听后补读一次），不然桥接程序的 mutator 步骤过不了：要么 worker 基线挂（exit 2），要么复看拒判；而且它造成的假杀死会让草稿里的 `new` 对不上，整个改写失败。
  - 迁移草稿（`"adopt": ["packages/bridge"]`，每个留下的幸存者一条 `new`，带 class 和 note；用 `scripts/src/migration.ts` 的 `parseMigration` 校验过；每条的 `line` 在当前源码里恰好出现一次）。注意：任何一条 `new` 若在最终运行里不是幸存者（例如那个 cli 测试挂了、被记成杀死），整个改写就失败，要删掉那一条再跑；88 条里只要有一条假杀死就会这样，所以要先修那个测试再用这份草稿。没杀掉的 gap 没有；已知会由 adopt 不带标签收进基线的只有上面说的可能漏列的假杀死。草稿另存在 scratchpad `t43/migration-bridge.json`：

```json
{"moves": [], "adopt": ["packages/bridge"], "survivors": [
  {"new": {"in": "packages/bridge/src/cli/cli.ts#askStatus", "from": "??", "to": "||", "line": "if (['ENOENT', 'ECONNREFUSED'].includes(codeOf(error) ?? '')) resolve('unreachable')"}, "class": "equivalent", "note": "codeOf gives a string or undefined; '' and undefined are both not in the list"},
  {"new": {"in": "packages/bridge/src/cli/cli.ts#askStatus", "from": "0", "to": "1", "line": "resolve({ status: response.statusCode ?? 0, body })"}, "class": "defensive", "note": "node's types make statusCode optional, but a client response always carries the status line's code, so the fallback never runs"},
  {"new": {"in": "packages/bridge/src/cli/cli.ts#askStatus", "from": "??", "to": "||", "line": "resolve({ status: response.statusCode ?? 0, body })"}, "class": "equivalent", "note": "statusCode is a number on a client response; 0 is the one falsy number and gives 0 either way"},
  {"new": {"in": "packages/bridge/src/cli/cli.ts#statusLines", "from": "??", "to": "||", "line": "const counts = [view.sessions ?? [], view.queue ?? []].flat()"}, "class": "equivalent", "note": "sessions and queue are null or sessionsLine/queueLine's text, which starts with 会话：/入站消息：, never empty"},
  {"new": {"in": "packages/bridge/src/cli/cli.ts#statusLines", "from": "??", "to": "||", "line": "const counts = [view.sessions ?? [], view.queue ?? []].flat()", "nth": 2}, "class": "equivalent", "note": "sessions and queue are null or sessionsLine/queueLine's text, which starts with 会话：/入站消息：, never empty"},
  {"new": {"in": "packages/bridge/src/cli/cli.ts#statusLines", "from": "??", "to": "||", "line": "const head = [stall, pending, view.rejected ?? [], view.unstarted ?? []].flat()"}, "class": "equivalent", "note": "rejected and unstarted are null or a message the driver builds with a fixed prefix (Driver.fail, the unstarted notice), never empty, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/cli/cli.ts#statusLines", "from": "??", "to": "||", "line": "const head = [stall, pending, view.rejected ?? [], view.unstarted ?? []].flat()", "nth": 2}, "class": "equivalent", "note": "rejected and unstarted are null or a message the driver builds with a fixed prefix (Driver.fail, the unstarted notice), never empty, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/cli/follow.ts#Follower.lines", "from": "??", "to": "||", "line": "reading.partial = lines.pop() ?? ''"}, "class": "equivalent", "note": "split always gives at least one element, so pop() gives a string; '' either way when it is ''"},
  {"new": {"in": "packages/bridge/src/core/bindings.ts#ensureBinding", "from": "??", "to": "||", "line": "const making = parts.topics.get(sessionId) ?? makeTopic(parts, sessionId)"}, "class": "equivalent", "note": "the map holds Promises of the topic being made, never a falsy value"},
  {"new": {"in": "packages/bridge/src/core/cards.ts#Cards.known", "from": "??", "to": "||", "line": "return this.get(messageId) ?? refuse(`card ${messageId} is not recorded`)"}, "class": "equivalent", "note": "get() gives a Card object or undefined, never another falsy value"},
  {"new": {"in": "packages/bridge/src/core/core.ts#Core.constructor", "from": "??", "to": "||", "line": "decide: ports.decide ?? decide,"}, "class": "equivalent", "note": "each optional port of CorePorts is an object or a function when given, never falsy, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/core/core.ts#Core.constructor", "from": "??", "to": "||", "line": "publish(this.parts, ports.events ?? dropEvents, events)"}, "class": "equivalent", "note": "each optional port of CorePorts is an object or a function when given, never falsy, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/core/core.ts#Core.constructor", "from": "??", "to": "||", "line": "scopes: ports.scopes ?? NO_SCOPES,"}, "class": "equivalent", "note": "each optional port of CorePorts is an object or a function when given, never falsy, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/core/core.ts#Core.constructor", "from": "??", "to": "||", "line": "this.config = new ConfigActions({ ...this.parts, write: ports.writeConfig ?? noConfigFile })"}, "class": "equivalent", "note": "each optional port of CorePorts is an object or a function when given, never falsy, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/core/core.ts#Core.constructor", "from": "??", "to": "||", "line": "threads: ports.threads ?? { create: noThreads },"}, "class": "equivalent", "note": "each optional port of CorePorts is an object or a function when given, never falsy, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/core/delivery.ts#Delivery.take", "from": "??", "to": "||", "line": "this.parts.log.write('info', 'delivery.report-ignored', { detail: { commandId: id, state: row?.state ?? null } })"}, "class": "equivalent", "note": "a row's state is a non-empty word; undefined gives null either way"},
  {"new": {"in": "packages/bridge/src/core/delivery.ts#Delivery.withdraw", "from": "??", "to": "||", "line": "const row = inboundRow(this.parts, keyOrCommandId) ?? this.anyAttempt(keyOrCommandId)"}, "class": "equivalent", "note": "inboundRow gives an Inbound object or undefined, never another falsy value"},
  {"new": {"in": "packages/bridge/src/core/delivery.ts#resendable", "from": "?.", "to": ".", "line": "if (row.state === 'rejected') return row.reason?.code !== 'not-taken-over'"}, "class": "defensive", "note": "every move to rejected writes a reason (decide's refusals through withReason, withdrawAll, startSent, settleAs), so a rejected row's reason is never null; the ?. is for the column's type"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#factsAlone", "from": "false", "to": "true", "line": "const none = { liveness: null, forgotten: false, reported: false, takenOver: false, bound: false }"}, "class": "equivalent", "note": "factsAlone feeds only routing's beforeInterception for a message on no session, which acts only on a discarded decision; offline is decide's first row and reads path alone, so forgotten, reported, takenOver and bound change nothing there"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#factsAlone", "from": "false", "to": "true", "line": "const none = { liveness: null, forgotten: false, reported: false, takenOver: false, bound: false }", "nth": 2}, "class": "equivalent", "note": "factsAlone feeds only routing's beforeInterception for a message on no session, which acts only on a discarded decision; offline is decide's first row and reads path alone, so forgotten, reported, takenOver and bound change nothing there"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#factsAlone", "from": "false", "to": "true", "line": "const none = { liveness: null, forgotten: false, reported: false, takenOver: false, bound: false }", "nth": 3}, "class": "equivalent", "note": "factsAlone feeds only routing's beforeInterception for a message on no session, which acts only on a discarded decision; offline is decide's first row and reads path alone, so forgotten, reported, takenOver and bound change nothing there"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#factsAlone", "from": "false", "to": "true", "line": "const none = { liveness: null, forgotten: false, reported: false, takenOver: false, bound: false }", "nth": 4}, "class": "equivalent", "note": "factsAlone feeds only routing's beforeInterception for a message on no session, which acts only on a discarded decision; offline is decide's first row and reads path alone, so forgotten, reported, takenOver and bound change nothing there"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#factsAlone", "from": "false", "to": "true", "line": "return { ...none, activity: null, waitingFor: null, path: row.path, ahead: false }"}, "class": "equivalent", "note": "factsAlone feeds only routing's beforeInterception for a message on no session, which acts only on the offline row's discard; ahead is read by decide's last row alone"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#readReason", "from": "??", "to": "||", "line": "worded === undefined ? (waitReason(value, code) ?? interceptReason(value, code)) : textReason(value, worded)"}, "class": "equivalent", "note": "waitReason gives a reason object or undefined, never another falsy value"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#sessionFacts", "from": "??", "to": "||", "line": "const r: Read = { table: 'sessions', row: session ?? unregistered() }"}, "class": "equivalent", "note": "get() gives a row object or undefined"},
  {"new": {"in": "packages/bridge/src/core/inbound-rows.ts#unregistered", "from": "0", "to": "1", "line": "return { liveness: null, state: null, waiting_for: null, agent: null, forgotten_at: null, reported: 0 }"}, "class": "equivalent", "note": "reported also needs an agent, and an unregistered session's agent is null, so reported is false either way"},
  {"new": {"in": "packages/bridge/src/core/inbound.ts#InboundEntry.claimSpawn", "from": "??", "to": "||", "line": "const key = form.messageId ?? `spawn:${form.cardId}`"}, "class": "equivalent", "note": "messageId is the key of the message a session selector stood for, a Feishu message id the core holds, never empty; null gives spawn:<cardId> either way"},
  {"new": {"in": "packages/bridge/src/core/questions.ts#Questions.known", "from": "??", "to": "||", "line": "return this.get(questionId) ?? refuse(`question ${questionId} is not there`)"}, "class": "equivalent", "note": "get() gives a Question object or undefined, never another falsy value"},
  {"new": {"in": "packages/bridge/src/core/routing.ts#beforeInterception", "from": "??", "to": "||", "line": "if (gate.state === 'discarded') return settleAs(parts, row.key, gate, { session_id: sessionId ?? null })"}, "class": "equivalent", "note": "a session id is a non-empty string; undefined gives null either way"},
  {"new": {"in": "packages/bridge/src/core/routing.ts#commandWord", "from": "??", "to": "||", "line": "return text.trim().split(/\\s+/, 1)[0] ?? ''"}, "class": "equivalent", "note": "split always gives at least one element, a string; '' either way when it is ''"},
  {"new": {"in": "packages/bridge/src/core/routing.ts#decideRoute", "from": "?.", "to": ".", "line": "if (decision.rule === 'unbound' && inboundRow(parts, row.key)?.spawn?.progress === 'arrived')"}, "class": "defensive", "note": "decideRoute runs for the row being routed, which inboundRow always finds: rows are deleted only a week after they settle, and this one is being decided; the ?. is for its type"},
  {"new": {"in": "packages/bridge/src/core/routing.ts#failureText", "from": "??", "to": "||", "line": "return `${by}${hook} 时${outcomes[error.code] ?? '出错'}（${error.code}）：${error.message}`"}, "class": "equivalent", "note": "the outcomes are non-empty words; a code not in the map gives 出错 either way"},
  {"new": {"in": "packages/bridge/src/core/routing.ts#routeLoose", "from": "??", "to": "||", "line": "return ran ?? parts.commits.run(() => awaitPick(parts, row)).state"}, "class": "equivalent", "note": "ran is a state word, never empty, or undefined"},
  {"new": {"in": "packages/bridge/src/core/routing.ts#sessionOf", "from": "??", "to": "||", "line": "if (row.spawn !== null || row.path === 'pick') return row.sessionId ?? undefined"}, "class": "equivalent", "note": "a session id is a non-empty string or null"},
  {"new": {"in": "packages/bridge/src/core/sessions.ts#Sessions.reported", "from": "?.", "to": "", "line": "this.parts.db.prepare('SELECT reported FROM sessions WHERE session_id = ?').get(sessionId)?.['reported'] === 1"}, "class": "defensive", "note": "its one caller, setLiveness, has just checked the session is registered (known()), so the row is always there; the ?. is for get()'s type"},
  {"new": {"in": "packages/bridge/src/core/spawn.ts#launchAnswered", "from": "?.", "to": ".", "line": "if (row?.attempt !== attempt || row.spawn === null) return"}, "class": "defensive", "note": "the row is the form's message whose launch this answers, which inboundRow finds: rows are deleted only a week after they settle (KEEP_SETTLED_MS); the ?. is for its type"},
  {"new": {"in": "packages/bridge/src/core/spawn.ts#topicMade", "from": "?.", "to": ".", "line": "if (row?.sessionId !== sessionId || row.spawn === null) return"}, "class": "defensive", "note": "the row is the form's message whose topic this is, which inboundRow finds: rows are deleted only a week after they settle; the ?. is for its type"},
  {"new": {"in": "packages/bridge/src/core/store.ts#userVersion", "from": "?.", "to": "", "line": "const version = db.prepare('PRAGMA user_version').get()?.['user_version']"}, "class": "equivalent", "note": "PRAGMA user_version always answers one row, so get() never gives undefined; were it to, both forms throw a TypeError"},
  {"new": {"in": "packages/bridge/src/core/summary.ts#sessionCounts", "from": "??", "to": "||", "line": "liveness[orNull(r, 'liveness', (_, column) => oneOf(r, column, LIVENESSES)) ?? 'unknown'] += integer(r, 'n')"}, "class": "equivalent", "note": "orNull gives one of LIVENESSES (non-empty words) or null, so ?? and || pick the same"},
  {"new": {"in": "packages/bridge/src/core/sync.ts#Sync.known", "from": "??", "to": "||", "line": "return this.get(sessionId) ?? refuse(`session ${sessionId} has no sync progress`)"}, "class": "equivalent", "note": "get() gives a progress object or undefined, never another falsy value"},
  {"new": {"in": "packages/bridge/src/core/waits.ts#expire", "from": "?.", "to": ".", "line": "if (row?.waitingFor !== waitingFor || row.waitingSince !== waitingSince) return"}, "class": "defensive", "note": "a timer ends the wait of a row that waits, which is not settled and so not deleted (rows go only a week after they settle); the ?. is for inboundRow's type"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.goOn", "from": "?.", "to": ".", "line": "const inEffect = (): Config => this.driver?.inEffect ?? config"}, "class": "defensive", "note": "inEffect is first called once goOn has assigned this.driver a few lines below in the same synchronous call (no constructor before it reads the configuration or logs content), and the driver is never dropped; the ?. is for the type"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.goOn", "from": "??", "to": "||", "line": "const inEffect = (): Config => this.driver?.inEffect ?? config"}, "class": "equivalent", "note": "the driver's inEffect is a Config object or undefined, never another falsy value"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.pluginViews", "from": "?.", "to": ".", "line": "held: this.driver?.held(name) ?? null,"}, "class": "defensive", "note": "pluginViews runs only with an explain(), that is with an engine, which goOn sets together with the driver; the ?. is for the type"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.pluginViews", "from": "??", "to": "||", "line": "held: this.driver?.held(name) ?? null,"}, "class": "equivalent", "note": "held() gives a Hold object or undefined"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.pluginViews", "from": "??", "to": "||", "line": "reason: reason ?? null,"}, "class": "equivalent", "note": "a reason the kernel gives is never empty (activation of <plugin> failed…, the unmet dependencies, kernel closed, activating), and undefined gives null either way"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.stalled", "from": "?.", "to": ".", "line": "const problems = this.config.status().pending?.problems ?? []"}, "class": "defensive", "note": "stalled is read only after config.start(), which reads the file synchronously: with no configuration in effect, pending holds that read and is never null then; the ?. is for the type"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.stalled", "from": "??", "to": "||", "line": "const problems = this.config.status().pending?.problems ?? []"}, "class": "equivalent", "note": "problems is an array, never falsy"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#Bridge.status", "from": "??", "to": "||", "line": "queue: counts?.queue ?? null,"}, "class": "equivalent", "note": "counts.queue is an object, never falsy"},
  {"new": {"in": "packages/bridge/src/host/bridge.ts#sessionScopes", "from": "??", "to": "||", "line": "return explain?.scopes.children.filter((child) => child.kind === 'session').length ?? 0"}, "class": "equivalent", "note": "a length of 0 gives 0 either way"},
  {"new": {"in": "packages/bridge/src/host/config-file.ts#ConfigFile.stop", "from": "?.", "to": ".", "line": "this.watcher?.close()"}, "class": "defensive", "note": "stop() runs once, from Bridge.quiet behind the stopping flag, and startBridge calls start() synchronously right after making the bridge, so the watcher is always there; the ?. is for the field's type"},
  {"new": {"in": "packages/bridge/src/host/config-schema.ts#parseConfig", "from": "0", "to": "1", "line": "return { ok: true, config, unknown: walk.unknown.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0)) }"}, "class": "equivalent", "note": "an unknown key's line comes from a parsed pair's key, which always has a range, so the fallback is never used"},
  {"new": {"in": "packages/bridge/src/host/config-schema.ts#parseConfig", "from": "0", "to": "1", "line": "return { ok: true, config, unknown: walk.unknown.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0)) }", "nth": 2}, "class": "equivalent", "note": "an unknown key's line comes from a parsed pair's key, which always has a range, so the fallback is never used"},
  {"new": {"in": "packages/bridge/src/host/config-schema.ts#parseConfig", "from": "??", "to": "||", "line": "return { ok: true, config, unknown: walk.unknown.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0)) }"}, "class": "equivalent", "note": "an unknown key's line comes from a parsed pair's key, which always has a range, so it is a number from 1; ?? 0 and || 0 agree"},
  {"new": {"in": "packages/bridge/src/host/config-schema.ts#parseConfig", "from": "??", "to": "||", "line": "return { ok: true, config, unknown: walk.unknown.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0)) }", "nth": 2}, "class": "equivalent", "note": "an unknown key's line comes from a parsed pair's key, which always has a range, so it is a number from 1; ?? 0 and || 0 agree"},
  {"new": {"in": "packages/bridge/src/host/config-schema.ts#readSwitches", "from": "true", "to": "false", "line": "if (on !== undefined) switches[name] = booleanAt(walk, `plugins.${name}`, on, true)"}, "class": "equivalent", "note": "booleanAt gives the fallback only for a value that is not a boolean, after recording a problem that fails the whole parse, so the switches are never used then"},
  {"new": {"in": "packages/bridge/src/host/config-schema.ts#syntaxProblem", "from": "??", "to": "||", "line": "const first = error.message.split('\\n')[0] ?? ''"}, "class": "equivalent", "note": "split always gives at least one element, a string; '' either way when it is ''"},
  {"new": {"in": "packages/bridge/src/host/config-schema.ts#syntaxProblem", "from": "?.", "to": ".", "line": "return { path: '', line: error.linePos?.[0]?.line, message: `YAML 写法有误：${message}` }"}, "class": "equivalent", "note": "yaml's linePos is undefined or a tuple whose first position is always there ([start] or [start, end]), so [0] is never undefined"},
  {"new": {"in": "packages/bridge/src/host/dispatch.ts#Dispatch.enqueue", "from": "!==", "to": "===", "line": "if (where !== 'root' && this.tails.get(where.session) === item) this.tails.delete(where.session)"}, "class": "equivalent", "note": "only what the map keeps changes: each session's last, settled item stays instead of going; chaining behind a settled promise orders like Promise.resolve(), and whenDrained compares with its own item, which is that last one, so nothing a test can see differs"},
  {"new": {"in": "packages/bridge/src/host/dispatch.ts#Dispatch.enqueue", "from": "??", "to": "||", "line": "item = this.queued(this.tails.get(where.session) ?? Promise.resolve(), run)"}, "class": "equivalent", "note": "the map holds the promises queued, never a falsy value"},
  {"new": {"in": "packages/bridge/src/host/dispatch.ts#Dispatch.refused", "from": "??", "to": "||", "line": "plugin: plugin ?? null,"}, "class": "equivalent", "note": "a KernelError's plugin is a plugin name or undefined, never ''"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.again", "from": "||", "to": "&&", "line": "if (!(error instanceof KernelError) || error.code !== 'ACTIVATION_FAILED') throw error"}, "class": "defensive", "note": "enable() of an installed plugin rejects only with ACTIVATION_FAILED, or SCOPE_CLOSED once the kernel closes, which this.closed returns before; the rethrow of anything else is for a kernel that breaks that, and the real kernel gives no test a way to make it"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.report", "from": "??", "to": "||", "line": "const reason = plugin.reason ?? ''"}, "class": "equivalent", "note": "a reason the kernel gives is never empty, and undefined gives '' either way"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.retried", "from": "?.", "to": ".", "line": "const reason = plugin?.reason ?? ''"}, "class": "defensive", "note": "retried runs right after enable() of a plugin the driver installed, so explain() always lists it; the ?. is for find()'s type"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.retried", "from": "??", "to": "||", "line": "const reason = plugin?.reason ?? ''"}, "class": "equivalent", "note": "a reason the kernel gives is never empty, and undefined gives '' either way"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.retried", "from": "?.", "to": ".", "line": "if (plugin?.state === 'failed') {"}, "class": "defensive", "note": "retried runs right after enable() of a plugin the driver installed, so explain() always lists it; the ?. is for find()'s type"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.retried", "from": "?.", "to": ".", "line": "} else if (plugin?.state === 'inactive') this.noticeInactive(name, reason)"}, "class": "defensive", "note": "retried runs right after enable() of a plugin the driver installed, so explain() always lists it; the ?. is for find()'s type"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.submit", "from": ">", "to": ">=", "line": "while (left.length > 0) {"}, "class": "equivalent", "note": "with every plugin of the batch refused, the mutant goes round once more: use([]) validates nothing, evaluates a settled kernel and gives [], so 'taken', and committed([]) reads endpoints and adapters again and finds them as they were"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#Driver.use", "from": "||", "to": "&&", "line": "if (error.phase !== 'validate' || error.plugin === undefined) throw error"}, "class": "defensive", "note": "use() of plugins not running rejects with a validate refusal, which always names its plugin (spec.ts bad(), published(), Runtime.validate), or with ACTIVATION_FAILED or SCOPE_CLOSED, handled above; the rethrow is for a kernel that breaks that"},
  {"new": {"in": "packages/bridge/src/host/driver.ts#inSession", "from": "?.", "to": ".", "line": "if (at.scope?.startsWith(SESSION_SCOPE) === true)"}, "class": "defensive", "note": "every KernelError an upgrade's swap gives carries the scope it failed in (root or a session's); scope is optional only in the type"},
  {"new": {"in": "packages/bridge/src/host/endpoints.ts#matchTemplate", "from": "??", "to": "||", "line": "const value = given[index] ?? ''"}, "class": "equivalent", "note": "the two splits have the same length, so given[index] is always a string; '' either way when it is ''"},
  {"new": {"in": "packages/bridge/src/host/fault.ts#FaultBoundary.later", "from": "?.", "to": ".", "line": "void this.parts.driver()?.retry(plugin, () => episode.live)"}, "class": "defensive", "note": "a retry is set only for a plugin the driver paused, and once goOn made the driver the bridge never drops it; driver() is undefined only while stalled, when no plugin runs to fault"},
  {"new": {"in": "packages/bridge/src/host/fault.ts#firstLine", "from": "??", "to": "||", "line": "return text.split('\\n', 1)[0] ?? ''"}, "class": "equivalent", "note": "split always gives at least one element, a string; '' either way when it is ''"},
  {"new": {"in": "packages/bridge/src/host/fault.ts#nameAfter", "from": "0", "to": "1", "line": "if (at < 0) return undefined"}, "class": "equivalent", "note": "culprit passes only frame lines, which start with `at ` (after any spaces), so the prefix is never at index 0 and at < 0, at < 1 agree"},
  {"new": {"in": "packages/bridge/src/host/fault.ts#nameAfter", "from": "<", "to": "<=", "line": "if (at < 0) return undefined"}, "class": "equivalent", "note": "culprit passes only frame lines, which start with `at ` (after any spaces), so a root's prefix is never found at index 0"},
  {"new": {"in": "packages/bridge/src/host/fault.ts#stackOf", "from": "??", "to": "||", "line": "return error instanceof Error ? (error.stack ?? '') : ''"}, "class": "equivalent", "note": "stack is a string or undefined; '' either way when it is ''"},
  {"new": {"in": "packages/bridge/src/host/install-file.ts#readInstall", "from": "&&", "to": "||", "line": "const code = error instanceof Error && 'code' in error ? String(error.code) : String(error)"}, "class": "equivalent", "note": "readFileSync throws only node's errors, which are Errors with a code, so both forms take String(error.code)"},
  {"new": {"in": "packages/bridge/src/host/install-file.ts#readInstall", "from": "true", "to": "false", "line": "return code === 'ENOENT' ? { missing: true } : { problem: `读不了（${code}）` }"}, "class": "equivalent", "note": "the value of missing is never read: note() asks 'missing' in read, and sameRead compares two reads made the same way"},
  {"new": {"in": "packages/bridge/src/host/lifecycle.ts#LifecycleQueue.constructor", "from": "true", "to": "false", "line": "this.tail = Promise.resolve(true)"}, "class": "equivalent", "note": "the tail's value is never read: each run() chains on it with a callback that ignores it, and idle() only awaits it"},
  {"new": {"in": "packages/bridge/src/host/loader.ts#importPlugin", "from": "&&", "to": "||", "line": "const plugin = typeof module === 'object' && module !== null && 'plugin' in module ? module.plugin : undefined"}, "class": "equivalent", "note": "import() resolves to a module namespace object, never null, so the guards before 'plugin' in module are always true and module.plugin is read either way (undefined without the export)"},
  {"new": {"in": "packages/bridge/src/host/loader.ts#importPlugin", "from": "&&", "to": "||", "line": "const plugin = typeof module === 'object' && module !== null && 'plugin' in module ? module.plugin : undefined", "nth": 2}, "class": "equivalent", "note": "import() resolves to a module namespace object, never null, so the guards before 'plugin' in module are always true and module.plugin is read either way (undefined without the export)"},
  {"new": {"in": "packages/bridge/src/host/loader.ts#isNamed", "from": "||", "to": "&&", "line": "if (typeof value !== 'object' || value === null || !('name' in value) || !('version' in value)) return false", "nth": 3}, "class": "equivalent", "note": "an object without name or without version fails the typeof checks on the next line all the same"},
  {"new": {"in": "packages/bridge/src/host/log.ts#Log.write", "from": "??", "to": "||", "line": "session: extra.session ?? null,"}, "class": "unspecified", "note": "a session given as '' would be logged as '' or as null; session ids are never empty, and LogExtra.session says neither"},
  {"new": {"in": "packages/bridge/src/host/log.ts#errorText", "from": "??", "to": "||", "line": "if (error instanceof Error) return error.stack ?? error.message"}, "class": "unspecified", "note": "an Error whose stack is '' would be written as '' or as its message; node always fills stack, and no spec says which"},
  {"new": {"in": "packages/bridge/src/host/log.ts#prune", "from": "true", "to": "false", "line": "for (const name of old) rmSync(join(dir, name), { force: true })"}, "class": "defensive", "note": "the file was listed a moment before; it is gone only if something else deletes it in between, which the bridge's lock (one bridge per state directory) rules out"},
  {"new": {"in": "packages/bridge/src/host/self-check.ts#clashes", "from": "??", "to": "||", "line": "const entry = found.get(id) ?? { hook, key, plugins: new Set<string>() }"}, "class": "equivalent", "note": "the map holds entry objects or nothing, never a falsy value"},
  {"new": {"in": "packages/bridge/src/host/server.ts#answer", "from": "??", "to": "||", "line": "const path = request.url ?? ''"}, "class": "equivalent", "note": "a server request's url is a string that starts with /, never empty; undefined gives '' either way"},
  {"new": {"in": "packages/bridge/src/host/server.ts#served", "from": "??", "to": "||", "line": "const path = exchange.request.url ?? ''"}, "class": "equivalent", "note": "a server request's url is a string that starts with /, never empty; undefined gives '' either way"}
]}
```
- 2026-12-10，本票完整改写前的预检（不领票、不改状态）：目的是让接下来那次 `npm run baselines -- --migrate=<file>` 不会因为便宜就能查出的事失败。合并后的迁移文件在 scratchpad `t43/migration.json`（不入库）；驱动、快照和日志在 scratchpad `t43c/`。
  - **语义（读代码加 `t43c/semantics.ts`，直接调门槛的 `settle` + `judgeMutations`）**：没有 `mutation-baseline.json` 的工作区，`adopt` 和同一工作区的 `new` 可以一起用。`new` 列出的幸存者带着 class 和 note 进基线（打印 `new: …`），其余没被原谅的不带标签收进去（打印 `adopted: …`），没有拒绝，也没有歧义。`adopt` 只在基线文件不存在时生效（`settle` 里文件存在就关掉 adopt），所以门槛外的任何运行都不能在 `packages/bridge/quality/` 下留下半份基线；本预检的驱动拦下了 `quality/` 下所有写和删。`scripts` 基线里 `planSecondLook` 那条 `??` 现在是“gone”，改写只打印 `dropped from …: gone …` 并删掉它，不失败，迁移里不要写它（写 `entry` 反而会因为“它离开基线、没有可标的”而失败）。一条 `new` 对不上本次幸存者时，改写报 `survivors[i].new: no survivor of this run is …`，什么都不写。
  - **假杀死的风险**：复看只复查基线条目名下被杀的变异（`killedListed`）。桥接程序没有基线，`new` 名下的变异若在负载下被误记成杀死，就不会被复查，改写直接失败。失败会一次报全：`judgeMutations` 把全部 worse 收在一起报，`eachWorkspace` 先 `map` 完所有工作区再判。例外：某工作区在判之前就没有结论（mutator 退出码 2 或崩溃、金丝雀红、复看里两次超时、源码在 mutator 读过之后又改了），这个工作区就什么都不打印；`mutator` 失败后 `catalog` 也不跑。所以一次重跑能把这一轮报出的全部修掉，但重跑本身又要约 4 小时，而且又会碰一次负载。删掉那几条 `new` 后，那几个变异若存活，会不带标签被 adopt，要补标签还得再跑一次完整改写。
  - **两个挡改写的 `uncovered`，已修（提交 ac03b82）**：在全部 46 个文件的最新快照上做离线重放（`t43c/rehearse.ts`：门槛的 `identify` + `judgeMutations` 加合并后的迁移；43b 三次运行的快照，加本次部分运行的快照），报出 `uncovered: src/host/dispatch.ts defn/whenDrained` 和 `uncovered: src/host/config-file.ts defn-/replace`。这类发现 adopt 不收，任何迁移指令也原谅不了。43b 的几次运行都在判之前就退出了，所以这两条从没被打印过。当时的 lcov 里这两行确实是 0 次：`whenDrained` 里 `if (!(error instanceof KernelError)) …` 那一行，`replace` 里 `rmSync(temp, { force: true })` 那一行。补了两条测试：`dispatch.test.ts` 直接建一个 `Dispatch`，排空后跑的函数分别抛宿主错误（交给 `fault`）和 `KernelError`（丢掉）；`config.test.ts` 把配置目录改成只读，写回抛出 `EACCES` 本身，文件不变，不留临时文件。两个变异原地打上，对应测试都失败。同一次运行还报出写回临时文件名计数器（`this.temps`）上的两个幸存者：写回是同步的，每次都改名走或删掉，计数器只改临时文件名，没有测试分得出来，所以删掉了计数器，临时文件名改成 `.config.yaml.tmp-<进程号>`。规格 §4.3/§5.3 和 §16.1 相应补了 [已测试]。
  - **部分运行**（都用门槛的 `runCheck(['mutator', …])`，驱动 `t43c/ws-mutator.ts` 由 43b 的驱动改来，清单只列一个工作区，`nice -n 15`，门槛参数：4 个 worker，`--test-concurrency=2`；票 47 的新命令真跑通了：金丝雀全绿，没有超时，没有 worker 基线失败）：
    1. 桥接程序 `config-file.ts`、`cli.ts`、`feishu-cc.ts`、`loader.ts`，带 `--rewrite-baselines --migrate`（adopt 加这 4 个文件的 11 条 `new`）。15:03–15:33，mutator 步骤 1764 s，179 个变异：杀死 166，存活 13，复看 13 个里杀死 0。10 条 `new` 对上了；`ConfigFile.stop` 的 `this.watcher?.close()` `?.`→`.` 现在被杀死（票 46 的测试在停下后又停一次），已从合并文件删掉；另报出 `uncovered replace`，以及 3 个草稿外的幸存者，处理见上一条和下一条。
    2. `scripts` 的 5 个文件，带 `--rewrite-baselines`（写盘被拦下）。15:34–15:36，mutator 步骤 118 s，204 个变异：杀死 203，存活 1，就是基线已有的 `mutator-step.ts judge` `??`；`planSecondLook` 那条打印成 dropped gone。草稿外的幸存者 0 个，uncovered 0 个。
    3. 提交 ac03b82 之后，桥接程序 `config-file.ts`、`dispatch.ts`，带 adopt 和这两个文件的 4 条 `new`。15:39–16:02，mutator 步骤 1365 s，88 个变异：杀死 84，存活 4，4 条 `new` 全对上，没有 uncovered，步骤**通过**，改写本会写出 4 条带标签的基线条目（被驱动拦下）。这是 adopt 加 `new` 第一次真正走完一次改写。
  - **合并文件**：内核 10 条 move、13 条 `entry`+`now`（照搬 `migration-core.json`），桥接程序 `adopt` 加 88 条 `new`。和草稿比：删掉 `ConfigFile.stop` 那条（被杀死），加了 `config-file.ts readText` `&&`→`||`（equivalent：`readFileSync` 只抛 node 的错误，都是带 code 的 Error；第 1 次运行里它存活，43b 第 2 次运行记成杀死，应是当时那个 cli 测试造成的假杀死）。mod、`scripts` 不需要指令。用 `parseMigration` 校验过；每条 `new`/`now` 的 `line` 在当前文件里恰好出现一次；每条 `entry` 和当前内核基线逐字节相同（`t43c/validate.ts`）。
  - **离线重放（最新快照，不含复看）**：内核只剩 3 个 worse，都是已知会被杀死的：`withCycle` 由 b0c6d3a 的测试杀死，`Runtime.build` 的两个 `&&` 在复看的 `types.test.ts` 里被杀死（它仍在 `run` 的排除列表里、在 `confirm` 里，票 47 之后照样跑）。13 对 `entry`→`now` 全对上，基线还是 23 条。mod 8 对 8；`scripts` 26 条，只有 `planSecondLook` 那条 stale。桥接程序 984 个变异点：86 条 `new` 对上；对不上的 2 条是 `config-schema.ts parseConfig` 第 1 处的 `0`→`1` 和 `??`→`||`，43b 已在安静的机器上原地确认它们存活，旧快照把它们记成杀死；另有 28 个会被 adopt，逐个对过 43b 的记录，都是之后补的测试杀死的。uncovered：0。
  - **剩下的风险**：
    1. 负载下的假杀死（见上）。缓解办法：完整改写在安静的机器上跑。只跑 `npm run baselines -- mutator --migrate=…`，`catalog` 另跑，免得 catalog 失败把这次 mutator 白跑了。若要根治，就让 `killedListed` 也复查 `new` 名下被杀的变异（门槛代码的改动，本预检没做，留给主会话定）。
    2. 43b 第 2、3 次运行的杀死数是上限，可能还有没发现的假杀死。它们在最终运行里存活时会不带标签被 adopt，改写不会因此失败，但基线里会有没带理由的条目，打印出的 `adopted:` 要逐条看。
    3. 改写会顺带重写手写的 `packages/bridge/quality/unmeasured-baseline.json`：内容不变，只是两条换了顺序、去掉末尾空行（它本来就不是序列化后的样子；mod 的那份是稳定的）。
    4. 内核、mod 用票 47 的新命令跑全量 mutator，这次没跑（规定只跑部分文件）；ticket 47 已经用新命令把四个工作区未变异地各跑过一遍。
  - **补（同日）：88 条 `new` 全部对现在的测试复查过**。前面三次部分运行只真跑过其中 14 条（另一条 `ConfigFile.stop` 就是这样发现被杀死的），其余 74 条只对得上快照，而那些快照早于 43b 自己后来补的测试和票 46、47。复查用的是门槛自己的复看机制（`t43c/recheck-news.ts`）：从最新快照用 `identify` 取出每条的位置，交给 `planSecondLook` 当 recheck（跑 `confirm` 的全部 32 个测试文件，`feishu-cc.test.ts` 也在内，任何一个测试失败都算杀死），由 `scripts/src/main/copies.ts` 当 `mutants` 任务在 4 个完整副本里跑，再用 `readSecondLook` 读结果。16:09–16:50，2439 s：两次未变异运行通过，4 个金丝雀全绿，**88 条全部存活**，`config-schema.ts parseConfig` 那两条也在内。所以合并文件里的每条 `new`，按现在的源码和测试都是幸存者；完整改写里还能让它们对不上的，只剩负载下的假杀死。这三次部分运行加这次复查共约 560 次变异运行，12 个金丝雀全绿；被记成杀死的草稿条目只有 `ConfigFile.stop` 一条，它是被真测试杀死的。
  - 建议只跑 `npm run baselines -- mutator --migrate=…` 是读 `scripts/src/check.ts` 的 `selectSteps` 得出的（点名的步骤加上它依赖的 tools、test、measured），没有实际跑过。
- 2026-12-10 晚，本票的长跑步骤（catalog、mutator 改写、完整检查）：**停在第 2 步，没写任何基线，没跑完整检查。** 日志、快照和小脚本在 scratchpad `t43d/`（不入库）；迁移文件 `t43/migration.json` 没改（和备份 `t43d/migration.orig.json` 逐字节相同）。
  1. `npm run check -- catalog`：16:53:59–17:13:01，catalog 步骤 1142.4 s，**通过**。内核 320 个目录变异，4 份副本，杀死 314，存活 6（都在 `survivors.json` 里）；桥接程序、mod、`scripts` 没有目录。票 21、22、45 改过的目录这一步没问题。
  2. `npm run baselines -- mutator --migrate=<t43/migration.json>`：17:13:16–23:04:22，共 21066 s。各步：tools 0.0 s、measured 2.6 s、test 70.7 s、mutator 20992.3 s **FAIL**，门槛退出码 1，“baselines: nothing written”。开始时负载 3.1/4.4/4.7，结束时 7.8/11.1/10.9（门槛自己 4 个 worker、各 2 个测试文件也在里面，别的进程占了多少没测）。先读 `scripts/src/check.ts` 的 `selectSteps` 和 `context.ts` 的 `settle` 确认过：只点名 mutator 时跑 tools、measured、test、mutator，四个工作区的变异基线都会被写（桥接程序那份文件不存在，adopt 生效），`measured` 顺带重写桥接程序的 `unmeasured-baseline.json`。
     - 内核（edn 写于 17:18:55）：416 个变异，杀死 391，存活 25，复看杀掉 2 个（`Runtime.build` 的两个 `&&`，`types.test.ts`）。13 对 `entry`→`now` 全部打印成 migrated（`survivors[0]`–`[12]`），没有 dropped，基线仍是 23 条。`withCycle` 的 `+`→`-` 被杀死。和预检一致。“0 of 3 rechecked kills survived”：`killedListed` 把被移动函数里同样变异、被杀死的点也算作移动条目的候选，复看三个都又被杀死，条目由 `now` 配给了真正的幸存者，所以没有 stale。
     - mod：复看 0 of 8；`scripts`：复看 0 of 26，`planSecondLook` 那条打印成 dropped gone。和预检一致。
     - **桥接程序：“mutator exited 2”**，没有结论。有变异点的 46 个文件里 45 个变异完了（edn 写于 22:44:48，977 个变异点，worker 记的幸存 97 个；快照里另有 4 个没有变异点的文件，所以离线重放打印 `files 50`）。只有 `src/host/self-check.ts` 的 worker 未变异测试没过（“Worker build failed … before any mutation”）。输出只列了 `problems`、`reload`、`status`、`store`、`wiring` 五个测试文件，每个都是 “Promise resolution is still pending but the event loop has already resolved”。
  - **为什么看不出是什么失败了（实测）**：票 47 的 `first-failure.ts` 在测试文件进程里一见测试失败（或文件以非 0 退出）就给 runner 发 SIGTERM，这时失败结果还没报给 runner。在 scratchpad 里用三个小测试文件、按 worker 命令的形状跑：带这个预加载时，故意失败的测试 “a fails on purpose” 不出现，三个文件（失败的那个也在内）都报成上面那句，`fail 0`、`cancelled 3`；不带时报 `✖ a fails on purpose`。所以测得出的只有：runner 被叫停时这五个文件没跑完，起因在其中一个文件里（某个测试失败，或文件以非 0 退出）。是哪个、为什么，这次的输出给不出来。`problems.test.ts` 只有一个确定性的测试；`reload.test.ts` 靠目录监听加 5 s 的 `until`，嫌疑最大，但这是推断。这发生在任何变异之前，45 个文件的 worker 跑的是同一套测试都过了，所以是偶发的。log 里 4 处 `TIMEOUT` 都是测试名，没有变异超时。
  - **`fseventsd`（实测，原因没证实）**：23:08–23:16 采样 5 次，`fseventsd` 都在一个核的 100% 左右；但那几次都在门槛结束或我自己跑测试之后一分钟内。23:29–23:30 隔 5 分钟没有任何测试后采样 3 次，是 0–1.2%，负载 1.9/2.6/4.4。所以它不是一直被占满，更像是门槛和测试大量建删文件之后的积压；运行中它是否被占满没测。macOS 上的 `fs.watch` 走 FSEvents，这和监听类测试在运行中偶发失败对得上，但没证实。可比的用时：17:13 整个 `test` 步骤 70.7 s；23:06（负载 8.5，刚结束门槛）单跑 `reload.test.ts` 加 `problems.test.ts` 152 s（31 个测试全过）；23:13–23:16 跑两遍 `run` 的 31 个测试文件 87.5 s、84.4 s；23:19 的 `npm run check` 里 `test` 89.3 s。不需要用户动它。
  - **用这次 45 个文件的快照离线重放合并后的迁移**（`t43c/rehearse.ts`，只读；不含复看，没有 `self-check.ts` 的快照）。结果是 worse 3、`new` 对上 85、adopted 12：
    - `survivors[98]`（`self-check.ts clashes`）：对不上，因为这个文件没有快照，不说明什么。
    - `survivors[85]`、`[88]`：`fault.ts stackOf`、`firstLine` 的 `??`→`||` 被记成杀死，这样的话就算 `self-check.ts` 过了，改写也会失败（预检说的第一个风险，这次真出现了）。23:13–23:16 在主工作树里原地打上，安静地跑一遍 `run` 的 31 个测试文件（nice 15，`--test-concurrency=2`），两个都是 545 个测试全过，存活，所以是负载造成的假杀死，迁移里保留。之后从备份还原，`git status` 干净。
    - **12 个会被 adopt 却不带标签的幸存者**，都不在迁移里，也不在预检那 28 个里。43b 的运行各把它们记成杀死过一次：`SessionEndpoints.close` 那个在第 3 次，其余 11 个在第 2 次，那两次正是杀死数只是上限的运行。这次 worker 里它们存活；23:23 在主工作树里原地逐个打上，单跑复看唯一会多跑的 `test/feishu-cc.test.ts`（nice 15，`--test-concurrency=2`），12 个都是 7 个测试全过，存活，每次都从备份还原，`git status` 干净。所以下一次运行它们会不带标签进桥接程序的基线。它们是：
      - `config-schema.ts`：`defaults` 的 `false`→`true`（`takeover: { default_new: false },`）、`syntaxProblem` 删 `linePos?.[0]` 的 `?.`、`lineOf` 删 `node.range?.[0]` 的 `?.`；
      - `notices.ts replayNotices`、`waits.ts waits` 各一个 `??`→`||`（`row['key'] ?? null`）；
      - `session-scopes.ts SessionScopes.turn` 的 `===`→`!==`；
      - `spawn.ts`：`ask` 的 `??`→`||`、`resume` 删 `.get(sessionId)?.['agent']` 的 `?.`；
      - `questions.ts Questions.list` 的 `??`→`||` 两处（`status ?? null`）；
      - `waits.ts selectorKept` 的 `&&`→`||`；
      - `endpoints.ts SessionEndpoints.close` 的 `true`→`false`（`this.closed = true`）。

      没有逐个判断能不能写测试杀掉（`default_new`、`turn`、`close` 这几个看起来不像等价的）。
  - 照规定（“别的原因失败：先诊断、汇报，再重跑”）没有重跑。重跑前要主会话定的，见本次汇报；要点：worker 未变异运行偶发失败会让整个桥接程序没有结论；负载下 `new` 名下的假杀死会让改写失败（这次一轮里出现 2 个）；上面 12 个要先处理，否则不带标签进基线。门槛不能只重跑一个工作区，这次整个 mutator 改写 5 小时 51 分（桥接程序约 5 小时 20 分），之后完整检查还要再跑一遍 mutator 和 catalog。
  - 这几次运行没在 `$TMPDIR` 下留下 `feishu-cc-*`（前后都是 410 个，都是以前的），也没留下 `/tmp/feishu-cc-test-*`。
- 2026-12-11，本票长跑步骤的第二次（在票 48、49 之后）。日志、快照和小脚本放在 scratchpad 的 `t43e/` 下，不入库。迁移文件的原样备份是 `t43e/migration.orig.json`。
  1. **第 1 次运行**，`npm run baselines -- mutator --migrate=<t43/migration.json>`：00:49:36–07:44:37，共 24 901 s。各步用时：tools 0.0 s，measured 2.3 s，test 82.6 s，mutator 24 815.4 s，结果 **FAIL**，打印 “baselines: nothing written”。开始时负载 3.7/3.7/4.4，结束时 6.3/8.3/10.1。
     - 内核（edn 写于 00:55）：复看里 25 个幸存者中 2 个被杀死，3 个复查的杀死里 0 个存活。13 对 `migrated`，和上一次一样。
     - mod：复看 0/8。`scripts`：复看 0/26，`planSecondLook` 那条打印成 dropped gone。
     - **桥接程序没有结论**。mutator 本身跑完了：edn 写于 07:21，984 个变异点，worker 记下 92 个幸存者。`src/host/` 某个文件的 worker 未变异运行失败了一次，票 48 的重试让它第二次通过，日志记下了被点名的测试：`endpoint.test.ts > a body over 4 MiB … POST /size got no whole answer within 15000 ms`。挡住结论的是复看：它在完整副本里先跑一次未变异的 `run`，这次失败了，失败的是 `endpoint.test.ts > once an upgrade of the plugin commits, the 20 polls …`，断言 `Date.now() - since < DRAIN_MS`（“answered by the release signal, not by the drain”）不成立。`runBaselines` 只在超时时重试，所以整个工作区没有结论。
     - **用这次的快照离线重放**（`t43c/rehearse.ts`）：worse 2 条，都是 `new` 名下 worker 记成杀死的变异，按票 48 本来会被复查，它们是 `cli.ts statusLines` 第 1 个 `??`→`||` 和 `driver.ts Driver.use` 的 `||`→`&&`。adopted 1 条：`session-scopes.ts SessionScopes.turn` 的 `??`→`||`（`this.turns.get(id) ?? Promise.resolve()`），它在 t43d 那次被记成杀死过。
     - **在主工作树里原地打上这 3 个变异**，各跑一遍桥接程序的全部测试文件（nice 15，`--test-concurrency=2`，用 `trap` 还原，`git status` 干净）：`driver-use` 和 `scopes-turn` 都是 555 个测试全过，存活。`cli-counts` 是 554 过、1 个失败，失败的是 `endpoint.test.ts > a plugin the configuration turns off …` 里的同一种计时断言（5618 ms），和 `cli.ts` 无关；修了测试之后重跑，555 个全过，存活。可见这几个计时断言就是这次假杀死的来源，也是复看里那次未变异运行失败的来源。
  2. **修法，三处**：
     - 提交 2b033ea（测试）：`endpoint.test.ts` 里经过 `w.reload` 的两个测试去掉了计时断言，因为它们从 `w.reload` 之前开始计时，量进去的还有目录监听报告保存的时间（最多 10 次、每次 1 s）。回答本身已经分得出是哪个信号答的：排空一到，内核的 `race` 当场以 `ABORTED` 拒绝这次调用（500），所以 200 加 `released: true` 一定来自放手信号。验证方法：原地删掉 `SessionEndpoints.swap` 里的 `old.abort(...)`，这两个测试照样失败，失败在回答的断言上。故障边界暂停和收尾这两个测试不经过重载，计时断言保留，其中收尾那条是规格 §3.4 里 `Connection: close` 的证据（提交说明里误写成 §5.1）。
     - 提交 44fb460（门槛）：完整副本里未变异的运行失败或超时都重跑一次，日志打印 `[baseline] <状态> once, runs again: …`，失败两次仍然没有结论。这和票 48 给 mutator 未变异运行定的规矩相同，催化目录（catalog）的副本也走这段代码。金丝雀不变：它的作用是在变异的并发下抽样负载，红一个仍然没有结论。门槛外跑了 `scripts` 的部分 mutator（`mutants.ts`、`mutator-step.ts`）：69 个变异杀死 68 个，改到的那几行全部被杀死，剩下的 1 个是基线里已有的 `judge` `??`。**这是我对门槛行为的一个改动，主会话可以推翻。**
     - 迁移文件（不入库，改之前的副本是 `t43e/migration.orig.json`，改之后的是 `t43e/migration.run2.json`）：加了 1 条 `new`，即 `SessionScopes.turn` 的 `??`→`||`，class `equivalent`，理由是 `turns` 是 `Map<string, Promise<void>>`，Promise 不会是假值。指令数从 106 变成 107，其中 `new` 94 条。`validate.ts` 通过。用同一份快照离线重放，把 `cli.ts` 和 `Driver.use` 那两条当作存活：`new` 94 条全部对上，adopted 0，worse 0。
  3. **第 2 次运行**（修好之后，在 3cd2e14 上跑）：08:06:57–13:48:49，各步 tools 0.0 s，measured 2.3 s，test 115.0 s，mutator 20 394.5 s，结果**通过**，写了 4 个文件，提交为 ec05cd3。打印出来的变化：内核 13 对 `migrated`，基线仍是 23 条，复看杀死 25 个里的 2 个，复查的杀死是 0/3；桥接程序新建的基线有 94 条 `new`，每条都带 class，adopted 0，复看杀死 0/94，worker 没有把任何 `new` 记成杀死，也没有一次未变异运行失败；`scripts` 从 27 条变成 26 条，`planSecondLook` 那条 dropped gone；mod 复看 0/8，基线没变；relabelled 没有；桥接程序的 `unmeasured-baseline.json` 还是那 59 条，只是两条换了位置。
  4. **改写之后的快检查（13:52）失败了**，失败的是 4 个依赖真实目录监听的桥接程序测试，每个都是等了大约 10 s 没等到 `fs.watch` 的事件。它们是：`config-update.test.ts` 的 “config.update writes the file keeping comments and order, queues a reload itself and returns before it; the echo queues none”（断言 “the watch reported the write”）、`config.test.ts` 的 “a configuration invalid at start stalls the bridge with the place of the error; put right, the start goes on”、`reload.test.ts` 的 “a file put back the way it was while a reload runs is applied after it, not dropped as an echo” 和 “a new object that clashes with a plugin installed after its own record, named by that one, does not stop the bridge”（后三个的断言都是 “the watch reported no event for the save”）。当时的条件：6 小时的 mutator 刚结束 4 分钟，负载 5.6/6.6/7.8，`fseventsd` 占一个核的 100% 左右。之后 40 分钟里每 2 分钟采样一次，它一直在 100% 上下，14:32 我把快检查又跑了一遍，照样**通过**，而 `fseventsd` 还是 100%。所以 `fseventsd` 的占用率并不能说明监听事件会不会迟到，原因还没查清；能测到的只是这几个测试会偶发地在 10 s 内收不到监听事件。主会话定了：这几个测试现在不改（改了可能会杀死某个变异，基线就过期了），留给 M4 记录之后的一张票。
  5. **`npm run check:full`**：14:34:44–19:40:57。快的那几步都过了（test 90.5 s），mutator 跑了 18 275.8 s，结果 **FAIL**，catalog 因此没跑。内核：复看杀死 2/25；mod 0/8；`scripts` 0/26，都和基线对上。**桥接程序没有结论**，因为复看的金丝雀有 1 个是红的，日志原话是：“the unmutated tests failed 1 of 4 runs at once (✖ test/endpoint.test.ts > a plugin the fault boundary pauses answers what it held at once; retried a minute later, its next upgrade releases again: the watch reported no event for the save)”。这是第 5 个依赖监听的测试，它在 `w.reload` 里面失败，**而且是在门槛运行之中失败，不是运行结束之后**。同一次运行里 worker 把 5 个 `new` 名下的变异记成了杀死（`Core.constructor` 的 `scopes`、`decide` 两个 `??`，`log.ts prune` 的 `true`，`Questions.list` 第 2 个 `??`，`Log.write` 的 `??`），复查时 5 个都存活，所以都还是幸存者，89 加 5 正好是基线里的 94 条。粗略估一下：94 次运行里 5 次是假杀死，按每次跑整套测试约 5% 的偶发失败率算，4 个金丝雀里至少红一个的机会大约是五分之一；改写那次 4 个都是绿的，也没有一次假杀死。
  6. **留下的进程**：`scripts` 每跑一次完整的 mutator，大约在结束前 2 分钟就会留下一组进程，即一个 `node -e …spawn('sh'…)` 的组长，加上 worker 里一个被变异过的 `watchdog.ts`，各自待着、不占 CPU。来源是 `watchdog.ts` 的某个变异，具体是哪个没查。第 1 次运行留下的那组（07:42）、第 2 次的（13:46）、完整检查的（19:38）都由我结束了；上一次长跑留下的那组（12-10 23:02，进程号 71040/71058/71059）不是我的，没有动。`$TMPDIR` 下的 `feishu-cc-*` 前后都是 410 个，`/tmp/feishu-cc-test-*` 一个也没有。
- 2026-12-11 夜到 12-12，本票的第二次完整检查（在票 50、51、52 之后），**通过，已记录**。日志、记录输出和进程快照放在 scratchpad 的 `t43f/` 下，不入库。
  1. **开跑前**：HEAD 81253d8，`git status --short .` 为空。负载 8.4/8.4/9.3，`fseventsd` 占一个核的 107% 左右，没有别的测试在跑。进程表里没有 `watchdog.ts start|watch`、`spawn('sh'`、`feishu-cc-watchdog-`、`node --test`、`feishu-cc.ts run`（12-10 留下的那组已经不在了）。`$TMPDIR` 下 `feishu-cc-*` 410 个，`fcc-*` 6 个，`/tmp/feishu-cc-test-*` 0 个。
  2. **`npm run check:full`**：2026-12-11 23:26:03 到 2026-12-12 04:38:47，共 5 小时 12 分 44 秒，退出码 0。结束时负载 7.9/7.3/7.9。各步用时：lockfile 0.0 s，tools 0.0 s，typecheck 1.1 s，lint 1.2 s，format 0.1 s，measured 3.0 s，catalog-plan 0.1 s，test 80.0 s，coverage 0.0 s，crapper 1.0 s，dryer 1.8 s，mutator 17 507.9 s，catalog 1 167.5 s，全部 pass。test 步的 “✖ failing tests” 下面只有内核 `known-by-design.test.ts` 的 R8a，它带 ⚠，是按设计会失败的那个，不算失败。
  3. **各工作区的 mutator**：都没有重跑未变异的运行（日志里没有 “runs again”），4 个工作区共 16 个金丝雀全绿，日志里没有 stale、killed now、gone、dropped，也没有变异超时。worker 的杀死和存活数是从日志的 `KILLED`/`SURVIVED` 行数出来的；结束时刻取各工作区 `.metrics/mutate/` 里最新文件的修改时间。
     - 内核：416 个变异，杀死 391，存活 25。复看杀死其中 2 个（和前几次一样），所以还是基线的 23 条。复查的杀死 0/0。约 23:32 结束。
     - 桥接程序：984 个变异，杀死 890，存活 94。复看杀死 0/94，复查的杀死 0/0，也就是这次 worker 没有把任何基线条目记成杀死，上次那 5 个假杀死这次没出现。约 03:52 结束（约 4 小时 20 分）。
     - mod：399 个变异，杀死 391，存活 8。复看 0/8，约 04:04 结束。
     - `scripts`：984 个变异，杀死 958，存活 26。复看 0/26，约 04:19 结束。
  4. **catalog**（只有内核有）：320 个目录变异，4 份副本。314 个被测试杀死，6 个存活（`P-tsbuildinfo-published`、`A-hook-empty-id`、`A-service-empty-id`、`G11-dispose-rank-order`、`G4-previous-in-new-scope`、`X7c-commit-no-rank`），步骤通过。桥接程序、mod、`scripts` 没有目录。
  5. **记录**：门槛打印 “full check: recorded in git notes (refs/notes/full-check) for HEAD: content abab295cf530”。HEAD 上的 note 是 `{"content":"abab295cf530915bca19ead7c67c05f2bb1f43ecc67c7d637ae92cbde944601f", "summary":"passed 2026-12-12T09:38:47.639Z: …", "skipped":[]}`。结束后马上跑了 `npm run check:recorded`，退出码 0，输出原文如下：
     ```
     HEAD: full check passed 2026-12-12T09:38:47.639Z: lockfile 0.0 s, tools 0.0 s, typecheck 1.1 s, lint 1.2 s, format 0.1 s, measured 3.0 s, catalog-plan 0.1 s, test 80.0 s, coverage 0.0 s, crapper 1.0 s, dryer 1.8 s, mutator 17507.9 s, catalog 1167.5 s (note on 81253d86bb18)
     HEAD: no typecheck project was skipped
     ```
  6. **留下的进程**：04:39:46 拍了进程表快照，离结束 59 秒，比票 51 说的 `LIFE_MS`（30 秒）长，用的是 `ps -Aww`。快照前我没有起任何测试，结束后只跑了 `check:recorded`，它不起测试。结果：`watchdog.ts start|watch`、`spawn('sh'`、`feishu-cc-watchdog-`、`node --test`、`feishu-cc.ts run`、`check.ts`、`copies.ts`、mutator 一个都没有。`$TMPDIR` 下 `feishu-cc-*` 仍是 410 个、`fcc-*` 仍是 6 个，和开跑前相同；`/tmp/feishu-cc-test-*` 0 个。这是第一次完整的 `scripts` mutator 跑完、什么进程都没留下，和票 51 的结论对得上。
  7. 记下本条的提交 bf49c3d 只改 `docs/`，在它上面又跑了一次 `npm run check:recorded`：退出码 0，输出和上面相同，仍然是 81253d86bb18 上的 note。本票的 Status 和勾选没有动，留给主会话。
- 2026-12-12，本票的文档收尾（只动 `docs/`）：plan M4 第 7 条逐条对上证明它的测试。测试名照源码原文抄，文件都在 `packages/bridge/test/` 下；带 `<…>` 的是源码里用循环生成的一组，`<…>` 处是各次的取值。每条都读过测试体里的断言，确认断言的就是这一条说的事。“全绿”的证据有两样：81253d8 上完整检查的 test 步通过（四个工作区的全部测试文件，失败栏里只有内核按设计会失败的 R8a，带 ⚠），本提交之前的 `npm run check` 通过。81253d8 之后只改过 `docs/`。
  1. **示例插件**（夹具 `test/fixtures/plugins/example/`，读 `takeover`）。
     - 启动时加载并激活：`loader.test.ts` 的 “the example plugin is loaded and activated at start, and the status shows it running”。它断言状态汇总里 `example` 是 `active`，`feishu-cc status` 的排版里有 “  example：active”。工厂收到的东西见同一文件的 “the factory gets its declared sections by name, its own store, a log with its name, and the bridge's clock”。
     - 关了再开：`reload.test.ts` 的 “the example plugin turned off is disabled and its record cleared; turned on, step 2 gives it a new object”。桥接程序开着它启动；关掉后它是 `disabled`，记下的配置清空；再打开后它是 `active`，`setups` 为 2；`neighbor` 一直没动。
     - 照实说明：这条测试是“开着启动、先关再开”。“启动时关着、运行中第一次打开就装上”没用示例插件测，用的是别的夹具，走同一条路径（关着的插件连 `index.ts` 都不导入，打开它的那次重载在第 2 步导入）。对应的测试有三条：`reload.test.ts` 的 “in step 2 a plugin the kernel refuses is dropped with a notice, the rest resubmitted start, and it is not tried again”（`bystander` 启动时关着，打开后是 `active`）；同一文件的 “a plugin that step 2 starts already sees the configuration of its reload in effect”（`asker`）；启动时关着的不装，见 `loader.test.ts` 的 “a plugin turned off by plugins.<name>: false is not installed at start”。
     - “不进 `src/plugins/`、不进发布物”是代码树的事实，不靠测试：`packages/bridge/src/` 下没有 `plugins/`，桥接程序的包是 `private`，没有 `files`。
  2. **改了它读的配置段后按段换代**：`reload.test.ts` 的 “a change of the section the example plugin reads gives it a new object with the new value; neighbor is left alone”。改 `takeover.default_new` 后，`example` 换一代（`setups` 为 2），新对象拿到新值；不读这一段的 `neighbor` 不换代；再改一个它不读的段（`log.include_content`），它不再换代。插件收到的 `config.changed` 只列变了的段，见 `dispatch.test.ts` 的 “a reload that upgrades a plugin sends config.changed with the sections that changed; the start and a refused reload send none”。
  3. **出错停用、重试、一直停用、提示**（计时都用假时钟，故障经假的进程事件来源送进来）：
     - 出错后停用，发 `plugin.paused`：`fault.test.ts` 的 “a plugin's uncaught exception from its own timer disables that plugin alone; the others run, the bridge stays”。
     - 60 秒后重试：同一文件的 “a minute after the first fault the plugin is enabled again and runs, its store handle working again”，到点后是 `active`。差 1 毫秒时还没拉起由同一文件的 “the retry comes a minute after the fault, not a millisecond sooner” 证明（2026-12-12 改引：原先那条里差 1 毫秒的断言是空的，评审发现 5，票 55 删掉它、另加了这条）。
     - 1 小时内再犯，一直停用，发 `plugin.stopped`：同一文件的 “a second fault within the hour stops the plugin for good; the notice says why and both ways back”。之后再走一小时也不重试。两条边界：“a fault more than an hour after the last counts as the first again”，“a fault exactly an hour after the last is no longer within the hour: it counts as the first again”。
     - 每次停用都发宿主提示：上面两条断言了 `plugin.paused` 和 `plugin.stopped`，夹具 `listener` 经 `host.notice` 各收到一次。启动时激活失败发 `plugin.failed`，见 `loader.test.ts` 的 “a setup that throws leaves its plugin failed with a notice; those not depending on it run, its dependent waits”。重试后仍失败发 `plugin.retry-failed`，之后不再重试，见 `fault.test.ts` 的 “a plugin whose setup fails again on its retry stays failed, with a notice, and is not retried again”。
     - 启动时激活失败，同样重试：`fault.test.ts` 的 “a plugin whose setup throws at the start is enabled once a minute later, and starts”。
     - 运行中改配置新开的插件激活失败，配置照常生效：`reload.test.ts` 的 “a plugin turned on that fails to activate does not fail the reload: the rest is in effect, it is failed with a notice”。它和启动时一样进 60 秒重试：`fault.test.ts` 的 “a plugin turned on that fails to activate is retried a minute later with the configuration in effect; an inactive one is not”。被顺带激活而失败的插件同样处理：“a dependent the kernel activates along with the plugin it waited for, and that fails, is noticed and retried”。
  4. **入站转换表**，按票 34 “全表各格归哪张票”逐行对（核心接缝：真的 SQLite、假时钟、假的适配插件）：
     - `received` 立即路由（话题里的话 → `sent`，`catchup` → `discarded`）：`core-entry.test.ts` 的 “a message in the topic of a bound, taken over, attached session: first seen, sent, the adapter told, listed by key and attempt”，“a message created before this long connection was established is catchup and discarded; one created at it or after is live”。
     - `received` 单聊主界面的文字命令 → `handled`，其他话 → `awaiting_pick`：`core-main-chat.test.ts` 的 “received, a text command of the main chat, live: command.chat runs it by its first word, and it is handled”，“received, another message of the main chat, live: awaiting_pick on no session, waiting for a pick since now”。
     - `received` 启动时按登记时的路径重新路由：`core-restart.test.ts` 的 “a message registered and not yet routed when the bridge stopped is routed at the start by the path it came by”，“a message left received, as by a crash while it was routed, is routed again at the start: queued for the report (ticket 36), then sent, listed, the adapter told”。另外三条：`core-main-chat.test.ts` 的 “a main chat text command left received by a crash runs at the start, and a message left so waits for a pick”，`core-buttons.test.ts` 的 “a picked message a crash left received goes into the session picked at the start”，`core-spawn.test.ts` 的 “restart with a form’s message left received: the start opens its session, once”。
     - `awaiting_pick` 选了会话 → 按 `pick` 路由；24 小时没选 → `discarded`：`core-buttons.test.ts` 的 “awaiting_pick, a session picked: the path becomes pick, routed as a topic message into it, sent and listed”。`core-main-chat.test.ts` 的 “awaiting_pick, 24 hours with no pick: discarded, timed out waiting for a pick, broadcast on no session”，以及重启后接着计时的 “a restart goes on counting the 24 hours of a message the main chat left awaiting_pick, from its stored start”。
     - `awaiting_pick` 点“新建会话” → 开会话路径：`core-spawn.test.ts` 的 “awaiting_pick, "新建会话" submitted: the selector’s message keeps its key, attempt and place, and opens a session”。
     - `queued` detached → 续接，期间仍 `queued`；续接失败、超时、等过上限 → `failed`：`core-waits.test.ts` 的 “a session detached: what arrives is queued waiting for a resume, the adapter asked once; 2 minutes on, each one not attached fails”，“a resume that fails at once fails every message waiting for it, with the adapter’s reason; the next message asks again”，“a resume no adapter answers, or whose adapter throws, fails at once, saying so”，“a session whose liveness the adapter has not said yet: what arrives waits for the report, 30 seconds, then fails”。
     - `queued` 等的事落定时重新判断，该 `rejected` 的照办，再查接管和绑定，否则 `sent`：`core-waits.test.ts` 的 “queued, and the session attaches (the resume worked): sent, listed, the adapter told; the old limit does nothing”，“queued, and once the session attaches the table says not to run it (it waits for the person): rejected, as that row says”，“queued, and by the time the session attaches its takeover is off, or its binding gone: rejected”。`core-changes.test.ts` 的 “8. the session attaches after the resume: the queued ones are decided again and sent, listed in their order, the adapter told”。
     - `queued` 会话已被遗忘 → `failed`；被撤回 → 那一行的状态；转回 `queued` 前列出过的尝试被问 `start` → `void`，尝试号加一，仍 `queued`：`core-changes.test.ts` 的 “5. sent and queued: the session is forgotten: both failed; the confirmed one stays; session.forgotten; it leaves the list until it registers again”，“sent and queued: <停止接管、解除绑定、blocked>: every message nobody confirmed (the one handed to the holder first included) → <状态>; the confirmed one stays”，“queued: a start asked for the attempt listed before it went back to queued: void, the new attempt in again, still queued where it stood, waiting as before”。
     - `queued` “不发了” → `discarded`：`core-cells.test.ts` 的 “queued: 不发了 (withdrawing it): discarded”。
     - `queued` 新开的会话登记并建好话题 → `sent`；建话题失败 → `failed`：`core-spawn.test.ts` 的 “the session registers with the ticket: in that transaction it arrives and is taken over; the topic is made after; sent, listed”，“queued, the topic fails: failed, saying why; the session registered and taken over, no binding written”。
     - `sent` mod 确认开始 → `submitting`：`core-delivery.test.ts` 的 “sent: the right asker confirms: execute, submitting, confirmed by that instance, committed before the answer”。
     - `sent` 换了持有者、桥接程序重启 → 不变：`core-waits.test.ts` 的 “sent, and the session registers again (as when its holder changed): it stays sent and listed”。`core-changes.test.ts` 的 “sent at the start: 30 s for the first report, kept across a second restart; reported attached in time, it stays sent and executes”：重启后状态不变，同时按票 36 等适配插件第一次报上，30 秒为限。`core-delivery.test.ts` 的 “crash after routing: the store has it sent; the new core lists it with the same id and executes it once”。
     - `sent` 不该问的人问 `start`、为回过 `void` 的旧尝试再问、“不发了”：`core-cells.test.ts` 的 “sent: the wrong asker asks to start it: void, queued again where it stood, again names the new attempt”，“sent: a start asked again for an attempt already voided: void again, again names the attempt it stands as now, no new attempt”，“sent: 不发了 (withdrawing it): discarded, listed no more”。
     - `sent` 该问的人来问，但接管、绑定已不在或会话已被遗忘 → `void`，转 `rejected` 或 `failed`：`core-changes.test.ts` 的 “sent: the right asker asks to start it, <情形> (its withdrawal not yet made): void with no again, <状态>, listed no more”。判断的次序见 `core-decide.test.ts` 的 “what takes back a message the right asker asks to start: forgotten (failed), then not taken over, then not bound (rejected); nothing else”。
     - `sent` detached → 转回 `queued`；被遗忘 → `failed`；被撤回（回合被中断、blocked、停止接管或解除绑定、适配插件不在或没报上满 30 秒）：`core-changes.test.ts` 的 “4. sent: the session becomes detached: back to queued, attempt and place kept, listed no more; the resume starts; 2 minutes from then, failed”，“5. sent and queued: the session is forgotten: …”（同上），“3. sent and queued: the turn ends interrupted: every message nobody confirmed is rejected, "回合已被中断"; the confirmed one stays; turn.completed”，“6. a blocked session forgets what its holder said, and what was queued for a resume is turned away too”，上面 “sent and queued: <…>” 那一组，以及 “sent: the adapter stops: 30 s from then; at the limit failed and listed no more; a session reported in time keeps its sent ones; another agent’s session is untouched”。
     - `submitting` 回报 `accepted`、`ran`、`dialog` → `delivered`：`core-delivery.test.ts` 的 “submitting: reported <结果>: delivered, the result recorded in inbound.result”（三个结果各一个）。
     - `submitting` 别的实例来问 `start` → `void`，不重排：`core-delivery.test.ts` 的 “submitting: another instance asks to start it: void, no again, no new attempt, nothing changes”。
     - `submitting` 其余各格：`core-cells.test.ts` 的 “submitting: reported <结果>: <状态>, the result (and its text) recorded”（`dropped`、`unsupported`、`failed` 三个），“submitting: reported sessionLeft: queued again where it stood”，“submitting: the instance that confirmed it asks to start it again (right asker <true/false>): void, queued again where it stood, again names the new attempt”，“submitting: the instance that confirmed it is lost: unknown”，“submitting: that instance registers again without it: queued again where it stood; one it lists still running stays”，“submitting: that instance registers again with its result: taken as reported; a done for it after only acknowledged”。
     - `dropped`、`failed` 的“重新发送”：`core-cells.test.ts` 的 “<状态>: 重新发送: a new attempt, routed again”（`dropped`、`failed` 各一个）。
     - `unknown` 各格：`core-cells.test.ts` 的 “unknown, not reported: its result <结果> comes late: <状态>”（`accepted`、`ran`、`dialog`、`dropped`、`unsupported` 五个），“unknown, not reported: sessionLeft comes late: queued again where it stood”，“unknown, not reported: failed comes late: recorded, still unknown, and final”，“unknown, not reported: the instance that confirmed it registers again without it: queued again where it stood”，“unknown, not reported: the instance that confirmed it asks to start it again (right asker <true/false>): void, queued again, again names the new attempt”，“unknown, reported failed: neither reconciling nor a start asked again by its instance touches it; again is empty”，“unknown: 重新发送: a new attempt, routed again”，“unknown: 不发了: discarded”。迟到的结果是七种（协议规则 6 去掉 `aborted`、`stale`），按票 34 Comments 的更正，不是票里写的“九种”。迟到的 `dialog` 只让那条命令 `delivered`、不撤回别的话（用户 2026-12-09 定），见 `core-changes.test.ts` 的 “2. a dialog that comes late (the dialog closed, the command unknown) only makes that command delivered: nothing is taken back or turned away”。
     - （任一）“重新排队”之后判断出的各个去向：`core-waits.test.ts` 的 “queued again: the session blocked before the sessionLeft came: rejected, not sent to hang”，“queued again after the takeover was turned off: rejected, and a void for it names no attempt to queue”，“queued again after the binding went: rejected”，“queued again while the session is detached: queued, a resume started, its 2 minutes counted from then”，“queued again when it can be handed to the holder: sent, listed where it stood, the adapter told”。另有 `core-changes.test.ts` 的 “9. queued again while the adapter is stopped (sessionLeft): queued for the report, 30 s”，“5. queued again after the session was forgotten (sessionLeft), and a message arriving for it: failed”。
     - （任一）`done` 落在从没确认过的尝试上 → 忽略、记日志：`core-cells.test.ts` 的 “any state: a done for an attempt never confirmed is ignored and logged”。
     - `rejected` 点“接管并发送” → 打开接管，重新路由：`core-buttons.test.ts` 的 “rejected for want of a takeover, "接管并发送": the takeover turns on and the message is routed again as a new attempt”。
     - `rejected` 其余原因的“重新发送”：`core-cells.test.ts` 的 “rejected for another reason than no takeover: 重新发送: a new attempt, routed again, rewritten once from the text as it came”。没接管的不给重发，见 “rejected for want of a takeover: 重新发送 is not for it: the state changed, nothing changes”。
     - 不在 M4 的一格：`unknown` 按转录对上这句话 → `delivered`（规格 §7.2“先确认后执行”第 11 条）。要读转录，M4 没有对应的核心动作，留给 M6（plan M6 第 4 条读转录）。这一格没有测试，按票 34 的归属表除外。
  5. **`feishu-cc status` 经管理端点拿到状态汇总，停工时也能**。命令行接缝是进程内的 `runCli`，它读 `run/admin.token`，带管理令牌 `POST /admin/status`：
     - 在运行：`cli.test.ts` 的 “run starts the bridge; status shows its version, process ID and start time; a second run exits 0”，“status of a running bridge shows when its configuration was read, its sessions and its messages; then a newer file that does not validate”。排版见 “status prints the sessions, the messages, the plugins and then the recent problems after the bridge itself”。走的是管理端点：令牌文件换成别的值时，“status reports an answer other than 200 and exits 1” 印出管理端点回的 401。
     - 停工：`cli.test.ts` 的 “with a state store newer than the code, run says the bridge stalled and why, and status shows the stall”，“with a configuration that does not validate, run says the bridge stalled and why, and status shows the stall”，“with a state store that cannot be opened, status says the bridge is stalled and why, and counts nothing”。三种停工都打出停工和原因，退出码 0。
     - 子进程（真的入口脚本）：`feishu-cc.test.ts` 的 “feishu-cc run starts from its entry script, with socket, admin token and bridge.pid in a 0700 run/”，“with a state store newer than the code, feishu-cc status says the bridge is stalled and why”，“with a configuration that does not validate, feishu-cc status says the bridge is stalled and why”。
     - 汇总的六部分（规格 §18）：`status.test.ts` 的 “the status summary has its six parts, each as the facts the test made”。
  6. **内核余项和完整检查**：
     - 挡宿主的票 19、20 是 `resolved`，都在 2026-12-09。
     - 并行的票 21、22、23、42，连同后加的 44、45，都在完整检查之前 `resolved`。
     - `npm run check:full` 在 81253d8 上通过并留了记录（上一条 Comment）。提交本条（2daa46f）之后，`npm run check:recorded` 退出码 0，输出见本条末尾的补记。
  - 规格的证据标签：按本票“至少逐节过一遍”列的各节过了一遍，把有测试证明的 51 处 [设计] 改成了 [已测试]，各写上是哪个测试。另外新加了两处 [已测试]，原来的 [设计] 留着，都在 §4.3：
    - “票 38 的实现”里 `notice_card` 一句的前半，它后半的代价仍是 [设计]；
    - “票 37 的实现”里“先落库、后问适配插件”的前半，后半那个代价（问了适配插件、凭据还没落下时崩溃）没构造。
    - 各节改了几处：§3.3 2，§3.4 1，§3.5 2，§4.1 2，§4.3 21，§5.2 8，§5.5 2，§7.2 3，§16.1 7，§18 3。§4.2、§4.4、§5.3、§5.4、§5.6、§6.2 和 §16.2 没有改。
    - 这些照旧是 [设计]：
      - 节标题上的标签：这些节里还有 M5–M7 的内容。
      - 说的是 M5 以后的事。
      - 只测到一部分的。例如启动时 `use()` 被拒，只构造了 `INVALID`；建话题失败当场不重试；同一张表单 `failed` 后再提交时，已认出的旧会话留着绑定。
      - 实现段里写明“没构造”“没测”的。
      - 给插件作者的规矩（§5.5 除第 12 条以外的各条）。
      - 紧跟着就有一处 [已测试] 覆盖同一说法的。例如 §4.3 `transaction` 的保存点，§18 读计数失败给 `null`。
      - 2daa46f 改过、读了测试体之后又改回 [设计] 的三处：
        - §4.2 迁移抛错时停工：两半分开测过，没有用会抛错的迁移启动过桥接程序，括号里写明了；
        - §4.3 收尾时不调 `Core.close()`：测试在核心接缝上，票 35 写明宿主一侧没测；
        - §4.3 重启后不重发续接：引的测试里，停机前并没有发起过续接。
    - 票 46–52 改过的说法都核对过，没有要改的：定时比对（票 46），只剩一个测试等真实监听（票 50），放手信号关停后不再换（票 49），收尾不计时、`Connection: close` 由断言证明（票 52），分发队列收尾看中止原因（票 52）。
  - 补记（同日，后续提交）：在 2daa46f 上跑 `npm run check:recorded`，退出码 0，输出原文如下：
    ```
    HEAD: full check passed 2026-12-12T09:38:47.639Z: lockfile 0.0 s, tools 0.0 s, typecheck 1.1 s, lint 1.2 s, format 0.1 s, measured 3.0 s, catalog-plan 0.1 s, test 80.0 s, coverage 0.0 s, crapper 1.0 s, dryer 1.8 s, mutator 17507.9 s, catalog 1167.5 s (note on 81253d86bb18)
    HEAD: no typecheck project was skipped
    ```
- 2026-12-12，本票的第三次长跑（在评审修复票 53–56 之后）：**基线改写通过，完整检查通过，已记录。** 迁移文件、日志、进程快照和小脚本放在 scratchpad 的 `t43h/` 下，不入库。
  1. **迁移文件**（`t43h/migration.json`，不入库）：两条 move（`packages/bridge/src/core/routing.ts#beforeInterception`、`#routeLoose` 各自搬到自己），两条 `entry`/`now`（票 53 列的两条原文变化，都是 `??`→`||`，类别和说明不动），没有 `new`、没有 `adopt`。`entry` 从 `packages/bridge/quality/mutation-baseline.json` 原样拷出。`t43h/validate.ts`（照抄 `t43c/`：`scripts` 的 `parseMigration`，每条 `now` 的行在源码里恰好出现一次，每条 `entry` 逐字节在基线里）通过。另用 `t43h/lines.mjs` 把四个工作区基线全部 151 条（内核 23、mod 8、桥接程序 94、`scripts` 26）的 `line` 对照现在的源码：找不到的只有这两条，票 54、56 没有改到任何条目原文。81253d8 之后改过的 `src` 文件都在票 53、54、56 的部分 mutator 范围里（`model.ts` 只加了一个类型，没有变异点）。
  2. **`npm run baselines -- mutator --migrate=<t43h/migration.json>`**：10:21:28–15:58:59（本机时间，下同），共 5 小时 37 分 31 秒，一次通过。开跑时 HEAD 8ffb455、`git status --short .` 为空、负载 5.0/5.5/5.7，进程表里没有别的测试运行。各步：tools 0.0 s，measured 2.7 s，test 85.9 s，mutator 20 162.0 s。worker 记的数（日志的 `KILLED`/`SURVIVED` 行）：内核 416 个、杀死 391、存活 25，复看杀死 2/25（和前几次一样）；桥接程序 997 个（81253d8 上是 984，多出的 13 个在票 53、54、56 改过的文件里，没有逐个文件分）、杀死 903、存活 94，复看 0/94；mod 399 个、391、8，复看 0/8；`scripts` 984 个、958、26，复看 0/26。四个工作区复查的杀死都是 0/0，没有未变异运行重跑，没有变异超时。打印的变化只有两条 `migrated`（各标 `survivors[0]`、`survivors[1]`），没有 adopted、dropped、relabelled、new；只写了 `packages/bridge/quality/mutation-baseline.json`，diff 就是这两条的 `line`。`npm run check` 通过后提交为 e25d80c，提交说明引了打印的全部变化。
  3. **`npm run check:full`**（HEAD e25d80c，`git status --short .` 为空，开跑前进程表干净）：16:01:28–21:30:35，共 5 小时 29 分 7 秒，退出码 0。各步：lockfile 0.0 s，tools 0.0 s，typecheck 0.6 s，lint 0.7 s，format 0.1 s，measured 2.6 s，catalog-plan 0.1 s，test 89.1 s，coverage 0.0 s，crapper 1.0 s，dryer 1.8 s，mutator 18 464.2 s，catalog 1 186.2 s，全部 pass。test 步 “✖ failing tests” 下只有内核按设计会失败的 R8a（带 ⚠）。
     - mutator 的数和改写那次完全一样：内核 416/391/25，复看 2/25；桥接程序 997/903/94，复看 0/94；mod 399/391/8，复看 0/8；`scripts` 984/958/26，复看 0/26。16 个金丝雀全绿，复查的杀死都是 0/0，没有 “runs again”、stale、killed now，没有变异超时。各工作区结束时刻（`.metrics/mutate/` 里最新文件的修改时间）：内核 16:08，桥接程序 20:44（约 4 小时 36 分），mod 20:55，`scripts` 21:10。
     - catalog（只有内核）：320 个目录变异，4 份副本，314 个被杀，存活 6 个，和 81253d8 上那次是同样 6 个（`P-tsbuildinfo-published`、`A-hook-empty-id`、`A-service-empty-id`、`G11-dispose-rank-order`、`G4-previous-in-new-scope`、`X7c-commit-no-rank`）。
     - 门槛打印 “full check: recorded in git notes (refs/notes/full-check) for HEAD: content 288c23180e2a”。
  4. **`npm run check:recorded`**（完整检查结束后马上跑），退出码 0，输出原文：
     ```
     HEAD: full check passed 2026-12-13T02:30:35.302Z: lockfile 0.0 s, tools 0.0 s, typecheck 0.6 s, lint 0.7 s, format 0.1 s, measured 2.6 s, catalog-plan 0.1 s, test 89.1 s, coverage 0.0 s, crapper 1.0 s, dryer 1.8 s, mutator 18464.2 s, catalog 1186.2 s (note on e25d80c4d2f4)
     HEAD: no typecheck project was skipped
     ```
  5. **留下的进程**：结束后 16 s 拍了一次，75 s（21:31:50）又拍了一次，都用 `ps -Aww`：`watchdog.ts`、`spawn('sh'`、`feishu-cc-watchdog-`、`node --test`、`feishu-cc.ts run`、`check.ts`、`copies.ts`、mutator 一个都没有。改写那次结束后（16:01:25，2 分半之后）同样什么都没有。`$TMPDIR` 下 `feishu-cc-*` 始终 410 个、`fcc-*` 始终 7 个，和开跑前一样；`/tmp/feishu-cc-test-*` 0 个。
  6. **没动的**：CONTRIBUTING “The quality gate” 里 M4 出口的用时（5 h 12 min、mutator 292 分钟）是 81253d8 那次的；这次完整检查 5 h 29 min、mutator 308 分钟。改它就动了 `docs/` 以外的文件、让这次记录过期，所以没改，留给主会话定。本票的 Status 和勾选没有动。
- 2026-12-12，本票关闭（只动 `docs/`）。
  1. **独立评审**：Fable 在 high 档做的，评审的是 b80797a。报告 `review/m4-review.md` 在会话临时目录里，不入库，要点抄在这里：
     - 发现 1，评审运行复现过的缺陷：启动时同一条消息可能被路由两次（`recover` 把正卡在拦截钩子里的那一行再路由一遍）。票 53。
     - 发现 2，设计上的坑：适配插件在 `setup()` 里报的会话被清零抹掉。票 54。
     - 发现 3–6、9：几处 [已测试] 标签说得比测试多，几处行为没有测试守着。票 55。
     - 发现 7：内核删掉调用时的方法检查后，同 id 契约不一致的调用记在提供方头上，内核规格的说法不对。票 56 写明并钉住，内核行为不改。
     - 发现 8：停机途中仍跑 `recover`。票 53。
     - 小毛病：`setNotice` 没有守卫（票 53）；日志目录和文件的模式（票 56，改成 0700/0600）；停工时关监听那条测试分辨不出（票 55）。`resumeOnce`、`delivery.confirm` 重排时重新计时、`FaultBoundary` 不计还没提交的插件的定时器、宿主不调 `Core.close()` 没有票处理，记进了 plan M4“以后再议”；内核包名和条件名本来就在那里。
     - 门槛脚本（票 47、48 和 44fb460）：没找到把活着的变异算成杀死、或放过确定性失败的路。
     - 评审写明没看的：`2daa46f` 留下的 50 处标签里的 29 处（主要是 §4.3 核心各格、§3.3 两处、§5.2 加载器三处、§18 日志轮转）；`core-*.test.ts`、`status.test.ts`、`wiring.test.ts` 的大部分和 `scripts` 自己的测试；`scripts/src` 的 `record.ts`、`steps.ts`、`check.ts`、`watchdog.ts`，`catalog.ts` 只看了判定；桥接程序的 `core/columns.ts`、`core/model.ts` 正文、`host/contract.ts` 正文；内核只看了 M4 的差异；mod 只读了 `ledger.ts` 的一段；`CONTRIBUTING.md`、`docs/requirements.md` 正文和规格 §4.2–4.3、§5.3–5.6、§7.2、§18 的大部分；负载下的行为、Linux、真实的 Claude Code 和飞书端到端。
  2. **评审引出的修改**：票 53–56 都是 `resolved`、验收全勾，`map.md` 列着这四张。修改在 Opus 上做和复看（主会话的安排；票 53、54 的 Comments 写了 Opus 复看提的改动，票 56 写了自查后的跟进）。四张票动了 `docs/` 以外的文件（桥接程序的 `src` 和测试、内核的测试，`CONTRIBUTING.md`），81253d8 上的记录随之失效，所以本票按本条验收的要求重跑了完整检查。
  3. **重跑的记录**（上一条 Comment 有全文）：先按票 53 改到的两条原文改写桥接程序的变异基线，提交为 e25d80c；`npm run check:full` 在 e25d80c 上通过，2026-12-12 16:01:28–21:30:35，共 5 小时 29 分 7 秒，mutator 18 464.2 s，catalog 1 186.2 s，test 89.1 s。桥接程序 997 个变异、存活 94 个，等于基线；内核 416/25（复看再杀 2 个，剩 23 个），mod 399/8，`scripts` 984/26，目录 320 条杀死 314 条，都和上次相同。记录写在 `refs/notes/full-check`，note 在 e25d80c4d2f4 上。
  4. **退出标准第 3 条的改引**：上面“文档收尾”一条里“差 1 毫秒时还没拉起”原先引的断言是空的（评审发现 5）。按票 55 的说法改引 `fault.test.ts` 的 “the retry comes a minute after the fault, not a millisecond sooner”，原来那条只证明到点后拉起。那条 Comment 里逐字引的 101 个测试名（带 `<…>` 的按其余部分比），在 HEAD 的 `packages/bridge/test` 里都还找得到（票 53、54 改过已有的测试，逐个核对过）。
  5. **plan**：M4 的状态段改成评审之后的样子（e25d80c 上的完整检查，评审和票 53–56 各管什么，票 54 用户看得到的两处代价）；44fb460 那条改成主会话 2026-12-11 已接受（和票 48 同一条规矩）；评审之后留下的事记进“以后再议”，各写了等哪个里程碑或时机；内核规格 §14.1 那条和 M3 状态里指向它的一句标为已做（票 56）。
  6. **本票的 Status 改为 `resolved`**：验收全勾。挡它的 19–23、25–42、44–56 都是 `resolved`、验收全勾。
