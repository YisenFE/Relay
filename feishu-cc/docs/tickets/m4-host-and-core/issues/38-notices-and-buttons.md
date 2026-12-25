# 38: 提示和按钮：`setNotice` 与重播，按钮先校验状态，单聊主界面的话和文字命令，菜单和终端里的 `/feishu`

Status: resolved
Blocked by: 34, 35

## 做成什么

核心为飞书一侧的提示和按钮准备好它要的全部动作（飞书里长什么样是 M7 的插件的事）。做完之后能看到：

- **提示**：需要让用户知道的状态是 `awaiting_pick`、`rejected`、`dropped`、`failed`、`unknown`、`discarded`。发提示的插件经 `inbound.setNotice(key, cardId)` 把提示卡片的消息 ID 记进 `notice_card`。`inbound.replayNotices()` 把处在这些状态、却还没有 `notice_card` 的行的 `inbound.state` 再播一遍，标明是重播；记下了 `notice_card` 的行不再播。桥接程序启动时插件就绪后核心自己调一次（规格 §3.4 启动顺序第 7 步的第三件，开 socket 之前）；补齐结束时由离线补齐插件调（M10）。
- **按钮先校验状态**：所有由按钮触发的转换，先确认这条消息此刻仍处在按钮对应的状态、尝试号也对得上，否则只返回“状态已经变了”。所以选择器上先点 A 再点 B、先点“重新发送”再点“不发了”，都只有第一次生效。本票实现面向按钮的其余两个动作并把这条校验横着测一遍：
  - `delivery.pick(key, sessionId)`：`awaiting_pick` 的话选了会话 → 路径改为 `pick`，按“话题里的话”路由到那个会话；
  - `delivery.takeoverAndSend(key, attempt)`：因为没接管而 `rejected` 的话 → 打开接管，重新路由（只在没接管时有这个按钮）。
- **单聊主界面的话**（`inbound.claim` 的路由表其余两行）：
  - 单聊主界面里的桥接程序文字命令（`/list` 等）：`live` → 核心调 `command.chat` 分派、当场执行，记为 `handled`；`catchup` → `discarded`；
  - 单聊主界面里的其他话，包括主界面里某张卡片下的回复（这会形成一个没绑定的话题）：`live` → `awaiting_pick`；`catchup` → `discarded`；
  - `awaiting_pick` 的行落库 `waiting_for` 为“等选会话”、`waiting_since` 为登记时刻；24 小时没选 → `discarded`（用注入的时钟，经票 35 的等待上限机制，重启后按落库的起点接着计）。
- **菜单点击**（`inbound.menu(click)`）：查操作人在不在白名单（不在就不往下走），然后调 `menu.click` 分派、把结果交回调用方。按事件 ID 去重不在这里（M5 的 `feishu` 插件）。
- **终端里的 `/feishu`**（`inbound.terminalCommand(command)`）：由适配插件交来，核心调 `command.terminal` 分派，返回那一行字。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.2 `inbound` 一行（`waiting_for` 的“等选会话”，`awaiting_pick` 的 24 小时从 `waiting_since` 算）；§3.4 启动顺序第 7 步（等选会话的 24 小时也恢复）；§4.4“在哪里提示”全文、“要点”的“按钮先校验状态”、“路由（消息）”表的头两行、“排不排队”表的“单聊主界面里发的话”一行、“状态与转换”表的 `received`（主界面两行）、`awaiting_pick`、`rejected`（接管并发送）格子、“桥接程序启动时”里重播一句；§4.3 表里 `inbound`、`delivery` 两行，“M4 要实现的动作”里 `inbound` 的 `menu`、`terminalCommand`、`setNotice`、`replayNotices` 和 `delivery` 面向按钮的 `pick`、`takeoverAndSend`；§3.4“启动顺序”第 7 步；§5.4 分派表的 `command.terminal`、`command.chat`、`menu.click`，观察表的 `inbound.state`（带“是不是重播”，还没有会话的在 `root` 上发）；§11.4（飞书里的样子，M7）。
- 协议规则 13（`/feishu` 回一行字，规则 13 本身归 M6 的适配插件，M4 用假的适配插件触发 `terminalCommand`）。
- plan M4 第 2 条第 6 点（“按钮先校验状态”、启动时和补齐结束时重播缺提示的行）。
- 决策票 08（入口在核心）、10（核心不发飞书，只广播）。

## 在哪里测

brief 的核心接缝：真的 SQLite 放临时目录，假时钟，假的适配插件（调 `terminalCommand`），夹具插件挂 `command.chat`、`command.terminal`、`menu.click` 的键。

- 按钮：`pick`、`takeoverAndSend` 各自的正常转换；横着的校验：选择器先点 A 再点 B 只有 A 生效；先“重新发送”再“不发了”只有前者生效；拿旧尝试号点任何一个按钮都返回“状态已经变了”且什么都不改（“重新发送”“不发了”两个动作本身在票 34）。
- 主界面：文字命令 `live` → `handled` 并调到 `command.chat` 的处理函数、`catchup` → `discarded`；其他话 `live` → `awaiting_pick`、`catchup` → `discarded`；没绑定的话题里的回复 → `awaiting_pick`；24 小时用假时钟走过 → `discarded`。
- 菜单：白名单外的操作人不调 `menu.click`；名单内的调到并拿回结果。终端命令：返回处理函数给的那一行。
- 24 小时上限用票 35 立起的等待上限机制；启动时自动重播接在票 35 立起的启动恢复（重新路由、恢复计时）之后、开 socket 之前。
- 重播：`setNotice` 之后这一行不再被重播；没有 `notice_card` 的各种状态的行在 `replayNotices()` 时各被播一次、带重播标记；启动时（丢掉核心对象、重新打开同一个库、走启动时的恢复）自动播一次。重播在核心的事件出口上用收集器断言（出口由票 33 立起）：每条被重播的行交出一个带重播标记的 `inbound.state`。

本票管的“状态与转换”表格子（每格一个测试；全表归属见票 34）：
- `received`：单聊主界面的文字命令 → `handled`；主界面其他话 → `awaiting_pick`；
- `awaiting_pick`：选了会话 → 路径改为 `pick` 并路由；24 小时没选 → `discarded`；
- `rejected`：点“接管并发送”（只在没接管时有）→ 打开接管，重新路由。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 上面列的各格每格一个测试，全部通过。
- [x] `awaiting_pick` 的话 `pick` 到一个接管中的会话：路径变成 `pick`，按话题里的话路由（可交给持有者时成为 `sent`）。
- [x] 选择器上先 `pick` 会话 A 再 `pick` 会话 B：只有 A 生效，第二次返回“状态已经变了”。
- [x] 一句 `failed` 的话先“重新发送”再“不发了”：只有“重新发送”生效。拿旧尝试号点按钮返回“状态已经变了”。
- [x] 因没接管而 `rejected` 的话点“接管并发送”：会话打开接管，这句话重新路由；会话已经在接管或这句话因别的原因被拒时返回“状态已经变了”。
- [x] 单聊主界面的 `/list` 在 `live` 时调到 `command.chat` 的处理函数并记为 `handled`，`catchup` 时 `discarded`、不执行。
- [x] 单聊主界面的其他话 `live` 时成为 `awaiting_pick`，`waiting_for` 是“等选会话”；假时钟走过 24 小时没选 → `discarded`；重启之后从落库的 `waiting_since` 接着计，不从头算。
- [x] 菜单点击：操作人不在白名单时不调 `menu.click`；在名单内时调到并返回结果。
- [x] `terminalCommand` 返回 `command.terminal` 处理函数给的那一行。
- [x] `setNotice` 之后这一行不再被 `replayNotices()` 播；处在六种要提示的状态、没有 `notice_card` 的行各被播一次，带重播标记。
- [x] 桥接程序启动时，在开 socket 之前自动重播一次缺提示的行。（核心接缝上测的，照“在哪里测”：重播在 `Core.recover` 里，`recover` 在开 socket 之前走完是票 35 在宿主接缝测过的；宿主接缝上看不到事件，见 Comments。）
- [x] 本票新增的每种状态变化，在核心的事件出口上用收集器断言收到了对应的事件（`inbound.state` 带新状态，或规格 §5.4 写的那个事件）。
- [x] `npm run check` 通过。

## 不在这张票里

- “重新发送”“不发了”两个动作和它们触发的格子：票 34。
- `card.action`、`menu.click`、`command.*` 没有处理函数或处理函数出错时的通用处理，事件出口接到分发队列：票 40。
- 卡片点击的白名单和 10 秒去重：票 33。
- 飞书里提示、选择器、排队小卡片的样子：M7 的 `inbound`、`main-chat` 插件。补齐结束时调 `replayNotices()`：M10 的离线补齐插件。

## Comments

- 2026-12-09，票 40：`menu.click`、`command.terminal`、`command.chat` 三个钩子已在 `src/host/contract.ts` 声明（`menuClick`、`commandTerminal`、`commandChat`），参数是 `src/core/model.ts` 的 `MenuClick`（`operator`、`eventKey`）、`TerminalCommand`（`sessionId`、`subcommand`、`args`）、`ChatCommand`（`key`、`sender`、`command`、`args`），本票的入口需要时可以加字段。调它们照 `InboundEntry.click` 的写法经 `src/core/calls.ts` 的 `dispatchKeyed`：结果是 `Dispatched`（`handled` 带返回值、`unhandled`、`failed` 带错误并记日志），从不拒绝；没有处理函数、处理函数出错的通用处理已在票 40 测过（`test/core-wiring.test.ts`），本票只测各入口自己的事（白名单、`handled` 落库、返回那一行字）。
- 2026-12-09，票 38 实现（第二工作树，分支 feishu-cc-m4-lane2）：设计写在规格 §4.3“票 38 的实现”，§4.2 `inbound` 一行补了 `notice_card` 的寿命，§3.4 第 7 步、§4.4 入口一段和“在哪里提示”“按钮先校验状态”、§5.4 分派表和宿主成员数随之改了；给 M7 插件的约束记在 plan M7 第 0 条。测试：`packages/bridge/test/core-main-chat.test.ts`（主界面、菜单、终端命令）、`core-buttons.test.ts`（选会话、接管并发送、横着的校验）、`core-notices.test.ts`（`setNotice`、重播、启动时重播）；改了 `core-entry.test.ts` 那条“停在 `received`”的测试、`core-restart.test.ts` 那条 24 小时的测试（启动时多了一条重播）、`dispatch.test.ts` 的宿主成员表。
- 取舍，都标了 [设计]：
  - `notice_card` 只算眼下这个状态的，`moveTo` 每次改状态都清空。不清的话，`rejected` 记下的卡片会挡住之后 `failed` 的重播。代价：插件改前一张卡片得自己记着它；分发异步，插件为旧状态记的卡片可能落在新状态上，只有恰在两次 `setNotice` 之间崩溃才少补一次。`setNotice` 的签名没加状态或尝试号。
  - 启动时的重播放在清空和清理之后、恢复计时和重新路由之前，不是票里写的“接在之后”：放在之后，启动时被处置的行会先发新状态、又被重播一遍，同一个状态播两遍。
  - `接管并发送` 新开尝试（状态表那一格没写）：停止接管撤回的 `sent` 可能已列给持有者、回过 `void`，同一个 ID 再列出来 mod 不执行。`pick` 不新开尝试，也不带尝试号。
  - 主界面里以 `/` 开头而没有处理函数回答的词按“其他话”处理（`awaiting_pick`），`kind` 改成 `slash`。文字命令先调处理函数、后记 `handled`：要先问过才知道是不是命令；两者之间崩溃，重启时再执行一次（文字命令只是显示东西）。
  - 选会话时、24 小时没选而过期时，`origin_card` 取当时的 `notice_card`（选择器那张卡片）：话题出现之前的提示发在它上面，插件从这一行就找得到要标“已过期”的选择器（跟进提交，评审时指出 `moveTo` 清空 `notice_card` 会让过期这条路上找不到它）。
  - 与票 40 不只是文件上撞：本票的测试依赖“`command.chat` 没有处理函数回答 → 不是文字命令 → `awaiting_pick`”，而票 40 的验收说这四个分派钩子没有处理函数时“调用方拿到没有处理”。对 `command.chat` 来说调用方就是核心自己，本票定的就是核心拿到“没有处理”之后怎么办；票 40 要是给 `hooks.call` 包一层，得保留这个区分。
  - 票 40 接上事件出口之后，启动时的重播会在 `recover` 里发会话上的事件，按需开那些会话的作用域：M7 之前没人记提示，库里每个有缺提示的行的会话都会在启动时被开一次，票 40 的“启动时不开”只在库里没有这种行时成立。
- 没测的、留给后面的：
  - 宿主接缝上看不到启动时的重播：桥接程序在票 40 之前丢掉核心的事件。只在核心接缝测了 `recover` 里重播；`recover` 在开 socket 之前走完是票 35 在宿主接缝测过的。票 40 接上出口后，可在宿主接缝补一条“socket 开之前订阅者收到重播”。
  - `command.chat`、`command.terminal`、`menu.click` 没有处理函数或处理函数抛错的通用处理在票 40：现在 `menu` 回 `handled` 加 `undefined`，`terminalCommand` 回 `undefined`，`command.chat` 的处理函数抛错时 `claim` 以那个错误拒绝、这一行停在 `received`（和拦截钩子出错一样）。
  - 与票 40 撞的地方：`src/host/contract.ts`（三个钩子、两个令牌的方法）、`test/dispatch.test.ts` 的 `CALLED`、`src/core/routing.ts` 的 `route`（加了 `routeLoose` 一支，`intercept` 没动）、`src/core/inbound.ts`（加了三个方法，`click` 没动）。`src/core/core.ts` 的 `recover`（加了一行重播），事件出口没动；没动 `host/bridge.ts`、`host/dispatch.ts`、`host/driver.ts`。票 40 的代理要是也定义了这三个钩子，合并时以一份为准，id 都照规格 §5.4。
  - `inbound.state` 事件仍不带 `result`（票 34 留的问题），本票没加：M7 提示插件读 `inbound.get`。
- 变异基线：桥接程序没有 `quality/mutation-baseline.json`，本票改到的行都不在任何变异基线里，0 条。手写的 `quality/unmeasured-baseline.json` 加了 9 条（三个钩子常量、令牌里六个方法），理由照已有同类条目写。
- 手动变异（门槛外，`nice -n 15`、`--test-concurrency=2`，跑三个新测试文件）：`moveTo` 不清 `notice_card` 失败 2 条；重播挪到 `recover` 最后失败 1 条；`接管并发送` 不新开尝试失败 3 条；`sessionOf` 不认 `pick` 路径失败 5 条；`/` 词不改 `kind` 失败 1 条。改完复原。
- 2026-12-09，合并于 feishu-cc-m4：本票两个提交 cherry-pick 到含票 39、票 40 的主分支（1fedb31“feishu-cc: ticket 38: the main chat's messages are handled or wait for a pick, the selector and "接管并发送" check the state first, and notices missing at the start are replayed”、6fe0327“feishu-cc: ticket 38 follow-up: a selector that times out stays the message's origin card, "接管并发送" is shown to rewrite once, and the ticket names what collides with ticket 40”），语义接合在提交“feishu-cc: tickets 38, 39 and 40 joined: text commands, the menu and /feishu go through the keyed dispatch, a text command that fails is failed, and the start's replay opens the scopes it needs”。
  - 三个钩子票 40 也声明过，留一份：参数取本票的 `ChatCommand { key, text }`、`TerminalCommand { sessionId, args }`（`inbound` 表不存发送人，重启时重新路由凑不出票 40 的 `sender`；票 40 测试里的两个字面量跟着改），返回值取票 40 的 `unknown`（本票的 `true` 容不下票 40 测试里回 `'done'` 的处理函数）。
  - 三个入口改经 `dispatchKeyed`：`inbound.menu` 回 `unauthorized` 或 `Dispatched`；`inbound.terminalCommand` 回 `Dispatched<string>`（上面“没测的”里“回 `undefined`”作废，没有处理、出错时回给 mod 的那一行记进 plan M6 第 2 条）；文字命令“没有处理”照旧转 `awaiting_pick`，“出错”转 `failed`（新原因 `command-failed`，写法同拦截出错，`routing.ts` 的 `interceptText` 改名 `failureText`），上面“抛错时 `claim` 以那个错误拒绝、停在 `received`”作废。理由在规格 §4.3“票 38 的实现”的“文字命令出错”：留在 `received` 每次启动都会再执行，`awaiting_pick` 会把命令当斜杠命令送进会话，`handled` 用户看不到。
  - 启动时重播现在经票 40 的出口发，开有缺提示的行的会话的作用域，空闲的随即关；宿主接缝补了一条：重启后订阅者在会话作用域上收到重播（上面“没测的”第一条的一半；“早于 socket 开”仍没测），规格“启动时重播”“会话作用域什么时候开”、§3.4 第 7 步和“socket 最后开”、§5.3“开”写明了。票 40 的 `wiring.test.ts` 里主界面那句话从 `received` 改成 `awaiting_pick`。
  - 变异基线条目：0 条（桥接程序没有变异基线）。
