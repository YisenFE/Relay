# 21: 核心：落定 `sessions.moved`（§9.7 第 2、3 步），写路由结果前按话题重算会话

Status: resolved
Blocked by: 20, 39

## 做成什么

飞书发的 `/clear`、`/branch` 落定之后，话题和后面的话跟到新会话，从 M7 挪进 M6，由核心在一个事务里做（决策票 09）。做完之后：

- 动作 `sessions.moved({ from, to, instances })`：适配插件在认出“这个进程原在 A、这次注册 B”的注册事务里调（适配插件一侧是票 33）。核心按 `instances` 对 A 上的屏障行（按进程、不按实例，`unknown` 的不认），对上就在同一事务里依次挪话、改绑、带过接管并关掉 A、在 B 上判断挪过去的、屏障行记 `landed`，广播 `session.moved`；对不上（手打的换会话）只广播 `session.moved`。顺序和两种例外（B 已有绑定 → 后面的话 `failed`、新原因 `{ code: 'moved-to-bound' }`；A 没有绑定 → 只带接管）照规格 §9.7 第 2 步的 (1)–(5) 和第 3 步。
- 新事件 `session.moved`（`from`、`to`、话题跟过去没有），规格 §5.4 事件表一行。
- `ifStillReceived` 里写路由结果之前调 `sessionOf` 按话题重算会话，`routeAlone` 把重算出的会话交给 `decideRoute`：落定时还在路由的话写结果时落到 B；选会话（`pick`）、开会话表单来的不随话题走；重算出没有会话时照旧按原来的会话判（规格 §4.3“票 53 的实现”的“写结果前再查”末尾 M6 加的几句）。
- `routeAlone` 提交之后的事跟着写下的这一行走：写下 `sent` 之后的 `tellListable`，和它先经端口开的会话作用域（§5.4“会话作用域什么时候开”），都取写下的这一行的 `session_id`，不取拦截之前算的那个；所以落到 B 的一句当场告诉 B、不告诉 A（同一句末尾“提交之后的事也跟着重算的会话走”）。

## 依据

- 规格 §9.7 第 1–3 步（第 2 步的顺序是先挪话、再改绑、再带过接管）；§4.3“M6 的改动”的 `sessions.moved`、“票 53 的实现”的“写结果前再查”、“票 36 的实现”的“改绑”；§4.4“M6 加的行”的“屏障落定”；§5.4 `session.moved`；§13.6（关掉 A 的理由）；§17 第 1 条。
- `docs/plan.md` M6 第 3 条第 5 点；第 6 条核心接缝里落定、改绑、挪话、重算会话的各项。
- 决策票 09（含 2026-12-18 的两次更正）、08。

## 在哪里测

核心接缝（brief 第 4 处），核心动作这一层：

- 落定：`ran` 起 30 秒内、`accepted` 起 30 秒内注册照常落定；注册先于 `ran`；回报 `ran` 之后 mod 重载换了实例照样落定；别的进程的注册不落定；转 `unknown` 期间同一个进程在新会话上注册不落定、只广播 `session.moved`、话题不跟；回报 `failed` 之后手打换到别的会话不当落定。
- 落定之后：屏障后面的话在 B 上、是 `sent`，没有被撤回过（没有一条 `rejected` 的 `inbound.state`）；绑定换到 B、两条 `binding.changed`；B 的接管随 A、A 关掉；屏障行 `landed`；一条 `session.moved`。丢掉核心对象、重开库再查一遍，全都在。
- 例外：B 已有绑定 → 后面的话 `failed`（`moved-to-bound`）、不改绑；A 没有绑定 → 只带接管；落定之后 A 上再有人注册。
- 落定时还在拦截的一句，写结果时落到 B、不转 `rejected`，并当场告诉 B：经 `agent.adapter` 的 `listableChanged` 发给 B（B 的作用域先开），A 一次也没收到；选会话来的一句不随话题改绑走。
- 一句话前面既有一道还没执行的屏障、又有一条还在等 `classify` 的斜杠命令（它等 `move`，票 39）：落定时随屏障挪到 B，在 B 上改等 `classify`、从此刻算；那条斜杠命令归类完、写下路由结果（经 `sessionOf` 落到 B）时，这句再判。

测试逐条以规格 §4.4“M6 加的行”的“测试”、§4.3“票 53 的实现”的“写结果前再查”和计划 M6 第 6 条为准。

## 验收

- [x] `sessions.moved` 的落定、不落定、两种例外各有测试；顺序是挪话、改绑、带过接管。
- [x] 重开库后状态一致（同一事务）。
- [x] `ifStillReceived` 按话题重算会话、交给 `decideRoute`，`pick`、开会话表单来的不跟，有测试。
- [x] `routeAlone` 提交之后的告诉和开作用域取写下的 `session_id`：B 当场被告诉、A 没有，有测试。
- [x] 前面既有屏障又有还在归类的斜杠命令的那一句，落定时到 B、在 B 上改等 `classify`、归类完再判，有测试。
- [x] `session.moved` 事件和 §5.4 一行。
- [x] 规格 §9.7 第 2、3 步、§4.4“屏障落定”里本票做的写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 适配插件认出进程换会话、留实例标识串、调 `sessions.moved`：票 33。
- `takeover` 订阅 `session.moved` 发“已开始新对话”、手打换会话的“跟不跟”卡片：M7 第 1 条。

## 碰同一批文件

`src/core/sessions.ts`（票 17、19、22）、`src/core/routing.ts`（票 17、18、20、39 在前）、`src/core/inbound-rows.ts`（票 17、18、20）、`src/core/bindings.ts`、`takeover.ts`、`changes.ts`、`src/core/model.ts`；`src/host/` 的事件表（票 23 也加一个事件）；`test/core-world.ts`（票 17–20、22、23、39）。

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

2026-12-18，票 36 留下的（M6 验收夹具）：票 36 做 M6 验收夹具时宿主还没有 `session.moved` 这个钩子，夹具 `packages/bridge/test/fixtures/acceptance-m6-plugins/acceptance-m6/index.ts` 只挂了 `session.update`、`inbound.state`、`binding.changed` 三个。本票加 `session.moved` 时，在夹具 `setup()` 返回的对象里照另三个加一行挂上，写进 `events.jsonl`（`{ at, event: 'session.moved', …参数 }`），在 `packages/bridge/test/acceptance-m6.test.ts` 的 events 那条测试里加一条它的断言，并把规格 §19“M6 的验收运行器”里“夹具现在不挂它”那句改掉。票 37 的 `/clear` 一步靠这一行判“有 `session.moved`”。

### 2026-12-18 实现（票 21）

做了什么：
- `src/core/landing.ts`（新）：`sessionMoved` 认屏障、落定（`land`：挪话、改绑、带过接管并关掉 A、`barrierMoved` 在 B 上判、记 `landed`）、广播 `session.moved`；B 已有绑定时后面的话 `failed`（`moved-to-bound`）、不改绑不带接管。`src/core/sessions.ts` 加 `Sessions.moved`（`to` 没登记、`from` 等于 `to` 拒绝），`src/host/contract.ts` 的令牌加 `moved`。
- `src/core/inbound-rows.ts`：`landingBarrier`（和 `behindMoveOf` 共用新拆出的 `barrierOf` 和 `holdOf`，条件是 `state === 'submitting' || holdOf(...)?.value === 'landing'`）、`behindBarrier`（屏障之后、等 `move`、`landing` 的 `queued`）；`BARE_REASONS` 加 `moved-to-bound`。`src/core/bindings.ts` 拆出 `rebindThread`、`bindingOf`。`src/core/model.ts`：`SessionMove`、`SessionMoved`、`Reason` 的 `moved-to-bound`、`CoreEvent` 的 `session.moved`。
- `src/core/routing.ts`：`decideRoute` 取 `sessionOf(parts, row) ?? routed`；`routeAlone` 写下 `sent` 后 `tellListable(onSession(placed))`。
- 宿主：`src/host/hooks.ts` 的 `session.moved`（root）、`src/host/core-events.ts` 发它；`src/core/scopes.ts` 不为它判作用域。
- 测试：新文件 `test/core-landing.test.ts`（18 条）；`test/wiring.test.ts` 一条到订阅者；`test/dispatch.test.ts` 的钩子表、观察夹具加一行。票 36 的留言照做：验收夹具 `acceptance-m6` 挂 `session.moved`，`test/acceptance-m6.test.ts` 的 events 那条加断言，规格 §19 那句改了。
- 规格：§4.3“M6 的改动”的 `sessions.moved`、“写结果前再查”，§4.4 屏障一段和“屏障落定”，§5.4 `session.moved` 一行，§9.7 第 2、3 步，§19 夹具一句。

票里没定、我定的（写进规格 §4.4“屏障落定”的“票 21 定的几处”和 §4.3、§5.4）：几道对得上的屏障取最靠后的；挪的行是屏障之后等 `move`、`landing` 的 `queued`（后面还有没执行的屏障时连它一起挪）；B 的接管设成 A 此刻的开关；`landed` 直接写列、不经 `moveTo`；B 已有话题、A 没有话题时 `followed` 都是假；`moved` 返回 `SessionMoved`，`to` 没登记或等于 `from` 拒绝，`from` 不查；`session.moved` 不让核心判作用域关不关。

没测的：开会话表单来的一句“不随话题走”没有单独构造（表单行要么没话题，要么是选会话卡片转来、话题当时没绑定），它和 `pick` 走 `sessionOf` 同一分支，`pick` 那条测了。适配插件一侧调 `sessions.moved`（票 33）不在本票；验收夹具里的 `session.moved` 只由测试直接调核心触发。
