# 31: `feishu` 插件：卡片回调和菜单点击

Status: resolved
Blocked by: 19, 24, 28, 36

## 做成什么

长连接上来的卡片回调（`card.action.trigger`）交给核心的入口 `inbound.click`，按结果同步应答飞书；菜单点击按事件 ID 去重后交给 `inbound.menu`。做完之后：

- **交给入口**：回调一到，在处理函数第一次 `await` 之前调 `inbound.click`，交进去的是操作人 open_id（`operator.open_id`）、卡片所在的消息 ID（`context.open_message_id`）、动作名（`action.value.action`）和按钮值（整个 `action.value`，原样）。
- **按钮的动作名**（规格 §8.7“按钮的动作名”、§5.4 `card.action` 一行，2026-12-16 主会话定）：按钮的 `action.value` 一律是对象，写成 `{ action: '<动作名>', …参数 }`，`card.action` 按 `value.action` 分派。`action.value` 里没有 `action`，或者它不是字符串：动作名记为空串，照样交给 `inbound.click`（点击只有入口这一处）；白名单外的人得到“无权操作”，白名单里的人得到 `unhandled`，回警告提示“这个按钮已失效”。
- **按结果应答**（规格 §8.7）：
  - `unauthorized`：错误提示“无权操作”；
  - `duplicate`：空应答；
  - `unhandled`：警告提示“这个按钮已失效”；
  - `failed`：错误提示“出错了，详情记在日志里”；
  - `handled`：照处理函数返回的 `CardAnswer`（票 19）写回：提示写成飞书的 `{ toast: { type, content } }`，换卡片写成 `{ card: { type: 'raw', data } }`；`{}` 得到空应答。
  - 内核拒绝了这次调用（过期的一代之类）：处理函数抛错，开发包回 `code: 500`。
- **最多等 2.5 秒**（注入的时钟）：到点处理函数还没返回，先回一个 `info` 提示“处理中…”；处理函数后来的返回值丢掉、记日志。
- **流式中的卡片**：点击来自票 28 记着“正在流式中”的卡片时，应答里只留提示、去掉新卡片。
- **菜单点击**：菜单事件按事件 ID 去重，见过的 ID 记在插件存储里，保留 1 天。没见过的，先把事件 ID 记进插件存储，再交给 `inbound.menu`（同样在第一次 `await` 之前）；见过的直接应答。宁可丢一次，不做两次：交的时候被内核拒绝的，重推来时已经记过，这次点击就丢了，用户再点一下（2026-12-16 M5 设计评审第 12 条，规格 §8.7“菜单点击”）。菜单事件在 M11 才订阅，本票用模拟事件测。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §8.7 全部；§5.5 第 16 条；§4.4“入口”第 1、2 步（卡片点击看操作人、10 秒去重在核心；菜单点击按事件 ID 去重在 `feishu` 插件、保留 1 天）；§4.3 `inbound` 的 `click`、`menu` 两条和“票 38 的实现”的“菜单”；§5.4 `card.action` 一行。
- 计划 M5 第 5 条、第 7 条“菜单点击按事件 ID 去重”；§3 第 19 项（几句提示文案和 2.5 秒先回“处理中…”是主会话定、告诉了用户的，可以否决）。
- 决策票 06 第 2 条，10 全部及其“更正”。
- 调研：`docs/research/feishu-node-sdk.md` 第 5 节（回调的应答形状，原卡片是 JSON 2.0 时换上的也必须是 2.0；`action.value` 只能是对象）。
- 票 36 的长连接真端口和本机假 WebSocket 服务（真插件那一条要用）。

## 在哪里测

- **逻辑**（brief 第 1 处接缝）：经构造函数换上假的长连接端口（测试能让某个实例来一次卡片回调或菜单事件，看处理函数交回的应答）、假的开放接口端口和假时钟，由名叫 `feishu` 的夹具插件装上，从“启动桥接程序”入口测，核心是真的；另一个夹具插件挂 `card.action`，测试能让它返回各种 `CardAnswer`、返回 `undefined`、抛错、或晚于 2.5 秒才返回；`menu.click` 同样有一个夹具。每种结果一个测试：按钮值 `{ action: 'x', n: 1 }` 交给 `inbound.click` 的动作名是 `x`、按钮值是整个对象；按钮值里没有 `action`、`action` 不是字符串（比如数字）时，`inbound.click` 被调、动作名为空串，`card.action` 的夹具没被调；白名单里的人得到“这个按钮已失效”，白名单外的人得到“无权操作”（2026-12-16 M5 设计评审第 7 条改正：原来写成“`inbound.click` 没被调”，和上面“按钮的动作名”对不上）；五种结果各自的应答；`{}` 得空应答；第 2.5 秒整回“处理中…”、之后的返回值丢掉且日志有一行，差 1 毫秒时仍等着；流式中的卡片换卡片被去掉、只留提示，`close` 之后同一张卡片的换卡片照常，没有 `close` 时假时钟走过 10 分钟后同一张卡片的换卡片也照常（票 28 的登记过期）；`inbound.click` 在第一次 `await` 之前被调；内核拒绝时处理函数抛错；菜单事件同一 ID 第二次来不再交 `inbound.menu`，假时钟走过 1 天后那条记录被清掉；`inbound.menu` 被调的时候，插件存储里已经有这个事件 ID；交的时候被内核拒绝（处理函数抛错）之后同一 ID 再来，直接应答、不再交。
- **真插件**（brief 第 2 处接缝）：构造函数配上真薄壳、地址指到本机假飞书服务（票 36 的测试辅助），由夹具插件装上，假服务推一个卡片回调帧，收到的应答帧的形状是 `{ toast: { type, content } }` 加 `{ card: { type: 'raw', data } }`。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 卡片回调在第一次 `await` 之前交给 `inbound.click`，带操作人、卡片的消息 ID、动作名（`action.value.action`）和按钮值（整个 `action.value`）。
- [x] 按钮值里没有 `action` 或它不是字符串：仍交给 `inbound.click`；白名单外的操作人得到“无权操作”，白名单里的得到警告提示“这个按钮已失效”。
- [x] 操作人不在白名单：应答是错误提示“无权操作”；10 秒内同一按钮第二次：空应答。
- [x] 没有处理函数、或处理函数返回 `undefined`：警告提示“这个按钮已失效”；处理函数抛错：错误提示“出错了，详情记在日志里”。
- [x] 处理函数返回 `CardAnswer`：提示写成 `{ toast: { type, content } }`、卡片写成 `{ card: { type: 'raw', data } }`；四种 `kind` 各对上飞书的 `type`；返回 `{}` 得空应答。
- [x] 处理函数到 2.5 秒还没返回：应答是 `info` 提示“处理中…”；它后来返回的值被丢掉，日志有一行。
- [x] 点击来自正在流式中的卡片：应答里只有提示，没有卡片；这张卡片 `close` 之后，或者没有 `close`、最后一次开启流式 10 分钟之后，换卡片照常写回。
- [x] 内核拒绝 `inbound.click` 时处理函数抛错（开发包回 `code: 500`）。
- [x] 菜单事件：没见过的事件 ID 先记进插件存储、再交给 `inbound.menu`，同一 ID 再来不交、直接应答（交的时候被拒的也一样）；见过的 ID 在插件存储里保留 1 天，过后清掉。
- [x] 真插件对本机假飞书服务：一次卡片回调得到形状正确的应答帧。
- [x] 规格 §8.7 各条（含“按钮的动作名”；2.5 秒和飞书里显示什么仍待票 34 实测）、§5.4 `card.action` 一行里动作名那句、§4.4 入口第 2 步菜单去重那句由 [设计] 改为 [已测试]，写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `CardAnswer` 的类型和 `card.action` 的返回值：票 19。
- 卡片点击的白名单、10 秒去重：核心里已有（M4）。
- 飞书实际的应答时限、超时和出错时网页上显示什么：票 34 实测后改 2.5 秒。
- 菜单事件的订阅、菜单配置：M11（要用户同意改应用）。
- 回调里“延时更新”的凭证：不用（规格 §8.7“来不及时”）。

## Comments

### 2026-12-16 实现（分支 `m5-t31`），流式中的卡片那一条除外

流式那一条等票 28：做到它时票 28 还没合进 `feishu-cc-m5`，所以先提交其余的，`Status:` 留 `claimed`，验收里流式那条、规格改标签那条（§8.7“流式卡片”仍是 [设计]）没勾。

- **做了什么**：
  - 逻辑在新文件 `src/plugins/feishu/clicks.ts`：`clickCard` 管卡片回调，`clickMenu` 管菜单事件，`actionOf` 把回调读成 `CardAction`。
  - 插件自己的收件口 `feishuIntake(ctx, parts)` 把这两样交给它们。收件口的工厂改成 `MakeIntake(ctx, parts)`，`parts` 是 `IntakeParts`：这一代的工厂收到的时钟、日志和插件存储。测试的探针 `test/fixtures/intake.ts` 跟着改，它包着插件自己的收件口。
  - 测试在 `test/feishu-clicks.test.ts`，12 个，逐个写在规格 §8.7“实现”。新夹具三样：
    - `buttons` 插件（`test/fixtures/feishu-click-plugins/`，配合 `test/fixtures/buttons.ts`），挂 `card.action` 的 `x` 和 `menu.click` 的 `new_session`；
    - 真薄壳版的 `feishu`（`test/fixtures/feishu-real-plugins/feishu/`）；
    - 告诉它本机假飞书服务地址的 `test/fixtures/real-feishu.ts`。
  - `test/feishu-world.ts` 加了两样：`Settings.allowlist`，写进 `security.allowlist`；`stored()`，读 `feishu` 插件存储的内容。
  - `test/feishu-connection.test.ts` 第一个测试原来断言卡片回调“答空”，那是票 24 的占位。现在改成：这一代把回调交给入口，入口拒绝白名单外的人，回“无权操作”。
  - 规格改了这几处：§8.7 各条的标签和“实现”一段，§5.4 `card.action` 一行，§4.4 入口第 2 步菜单那句，§8.1“处理函数”里收件口的写法。
- **自己定的**（规格里标了 [设计] 的几条）：
  1. **空应答**：应答里既没有提示、也没有卡片。插件交回 `undefined`，开发包回 `{"code":200}`、不带 `data`。没交回 `{}`，是为了让飞书对它显示什么，正好就是票 34 的 V11 要测的“返回 `undefined`”那一项，不再多一种要测的写法。`duplicate` 和处理函数返回 `{}` 都是这样答的。
  2. **回调里缺字段不抛错**：缺了的读成空串，按钮值缺了读成 `null`，照样交给入口。结果是：没有操作人的点击被入口拒绝，回“无权操作”；没有动作名的点击没人处理，回“这个按钮已失效”。没选的写法是抛错：开发包会回 500，飞书那边显示什么要等 V11 才知道，用户看到的反而不清楚。
  3. **菜单事件**：
     - 见过的 ID 记在插件存储的键 `menu-seen:<事件 ID>` 下，值是收到时的时刻。
     - 每来一个菜单事件先清一次：记了满一天的删掉，读不懂的值也删掉。不设定时器，和 `inbound` 表 7 天的清理是同一个做法。
     - 不论入口回什么都应答成功；没人处理的菜单项不另给提示（菜单事件的应答里放不了提示）。
     - 没有 `event_id` 的事件读成空串，算同一个 ID，一天里只交第一个，站在“宁可丢”一边。飞书 2.0 事件的 header 里都有 `event_id`，实际遇不到。
  4. **超过 2.5 秒才到的结果**记一行 warn 的 `card.late`，`detail` 是 `cardId`、`action`、`outcome`。`inbound.click` 的承诺在到点之后才拒绝的，写成 `outcome: 'rejected'` 并带上错误。
- **怎么测“第一次 `await` 之前”**（票 30 用得上）：
  - 没测通的办法：在旧一代的 `setup` 信号中止时（探针的 `onAbort`）送一个点击，指望它照常完成。实际在这一刻，这一代已经拿到 `STALE`：内核的 `Runtime.release` 先把片段标成 `disposed`，再中止信号。所以 `onAbort` 和 `onClose` 一样，只能用来测被拒。
  - 现在的办法：送一个白名单外的人的点击，或者菜单事件；在处理函数交回承诺的那一刻，同步地看日志里有没有入口写下的 `inbound.click-refused` 或 `inbound.menu-refused`。入口在它第一个 `await` 之前写这一行，日志又是同步写文件的，所以这一刻看得见，就说明入口是在处理函数第一次 `await` 之前被调的。
  - 另有一个测试测“交出去之后这一代被处理掉，调用照样完成”：点击在等处理函数时，App ID 变了。
- **手动变异**（门槛外，`nice -n 15`、`--test-concurrency=2`，只跑 `feishu-clicks.test.ts`），九个全被杀：
  - `clickCard` 调入口前加 `await Promise.resolve()`；
  - `clickMenu` 调入口前加 `await Promise.resolve()`；
  - 先交给 `inbound.menu`、再记 ID；
  - 删掉清理；
  - 满一天的判断 `>=` 改成 `>`；
  - “见过”的判断取反；
  - 去掉取消定时器的 `.finally(cancel)`；
  - 空应答的 `&&` 改成 `||`；
  - `card.late` 的 `outcome` 写死成 `handled`。
  
  第一个变异原来会让 2.5 秒那个测试挂住：定时器晚设了一拍，假时钟走过去时它还没设上。现在那个测试先等点击到了处理函数、再走时钟，变异体只被针对它的那个测试杀掉，不再挂住。
- **没测的**：
  - 飞书里各种应答显示成什么、2.5 秒够不够：票 34。
  - 真的菜单事件长什么样：照的是开发包类型声明里的字段，等 M11 订阅后实测。
  - `card.late` 里 `rejected` 那一种：经内核调核心，只有核心停下时，`inbound.click` 的承诺才会异步拒绝，没造出来。
- **给票 28：流式那一条要登记提供什么**：
  - 一个同步的查询：按卡片的消息 ID（回调里的 `context.open_message_id`，也就是句柄的 `messageId`）问此刻是不是在流式中，比如 `streaming(messageId: string): boolean`。
  - 10 分钟的过期由登记自己按插件的时钟算：从最后一次开启流式（建好时，或句柄重新打开流式时）算起 10 分钟；`close` 时立即忘掉。
  - 登记每一代一个，在 `start()` 里建，`stream` 动作（`Actions`）和收件口共用。收件口经 `IntakeParts` 拿到它，比如加一个字段 `streaming`。
  - 本票接上它时打算这样做：点击到达时问一次，答应答之前再问一次，两次里有一次在流式中，就去掉新卡片、只留提示。理由：处理函数跑的时候，流式可能刚开、也可能刚关。
- **给票 30**（同时在改 `plugin.ts`、`feishu-world.ts`，合并时留意）：
  - 收件口的工厂现在是 `MakeIntake(ctx, parts)`，插件自己的是 `feishuIntake(ctx, parts)`；收消息的处理函数加在它的 `events` 里。
  - 真插件的夹具 `test/fixtures/feishu-real-plugins/feishu/` 可以直接拿去测收消息。
  - `world` 的 `Settings.allowlist` 也可以直接用。
- **变异基线**：改到的行没有一条是 `packages/bridge/quality/mutation-baseline.json` 的条目（`src/plugins/feishu/` 下没有条目），0 条。

### 2026-12-16 收尾：流式中的卡片只回提示（票 28 合进 `feishu-cc-m5` 之后）

- **做了什么**：`clickCard` 经 `IntakeParts.streaming(messageId)` 问两次票 28 的登记。第一次在调过 `inbound.click` 之后、第一个 `await` 之前，第二次在拿到结果之后。两次里有一次在流式中，结果里又有卡片，就去掉卡片、只留提示（新函数 `shown`）；没有提示就是空应答。同时记一行 info 的 `card.streaming`，`detail` 是 `cardId` 和 `action`。
- **自己定的**（规格 §8.7“实现”里标 [设计]）：
  - 问两次，是因为处理函数跑的时候，流式可能刚关，也可能刚重新打开。两种都偏向去掉卡片，和票 28 的登记偏向多算是一个道理：错了的代价是卡片没换，不是撞 200810（飞书拒绝更新正在流式中的卡片）。
  - 去掉卡片时记一行日志。处理函数给了卡片却没换上，不记的话排查时无从查起。回合卡片上的按钮本来只回提示（规格 §8.7“流式卡片”），所以平时不会记这一行。
- **测试**：`test/feishu-clicks.test.ts` 加了三个，现在共 15 个。这三个用这一代绑定的动作（`fixtures/feishu-user.ts` 的 `bound`）经假开放接口真建一个流式卡片，它的消息就是被点的卡片；用探针记下的 `parts` 确认登记此刻的状态：
  - “a click on a card that streams is answered with the toast its handler gave alone, …”：提示加卡片只回提示、记一行；只有卡片，空应答；只有提示，照答、不记；`close` 之后卡片照常答回。
  - “a card whose stream did not close streams until 10 minutes after it last turned streaming on: …”：没有 `close` 时，差 1 毫秒满 10 分钟仍去掉卡片，满 10 分钟照常。
  - “the record is asked when the click comes and again once its handler answered, …”：处理函数跑的时候整卡写成（登记重新记上），去掉；处理函数跑的时候 `close` 了，也去掉。
- **手动变异**（门槛外，`nice -n 15`、`--test-concurrency=2`），九个全被杀：
  - 去掉点击到达时那次问；
  - 去掉拿到结果后那次问；
  - “任一次”改成“两次都”；
  - `shown` 里的 `||` 改成 `&&`；
  - `card === undefined` 改成 `!==`；
  - 去掉取反；
  - 去掉日志；
  - 只留提示时 `toast === undefined` 改成 `!==`；
  - 把问登记挪到一个 `await` 之后、调入口之前。
- **规格**：§8.7“流式卡片”里这条规则改成 [已测试]，写上三个测试名；“实现”一段写了怎么做的，原来那行“还没做，由票 31 接上”换掉了。
- **没测的**：点流式中卡片上的按钮时，飞书实际回什么，那一刻的流式写入是不是撞 200810，都留给票 34（计划 M5 验收里已列）。
- **变异基线**：这次改到的行仍不在 `packages/bridge/quality/mutation-baseline.json` 里，0 条。
