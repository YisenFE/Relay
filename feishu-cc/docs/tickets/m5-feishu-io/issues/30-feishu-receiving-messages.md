# 30: `feishu` 插件：收消息

Status: resolved
Blocked by: 20, 21, 24, 27, 29, 36

## 做成什么

长连接上来的收消息事件（`im.message.receive_v1`）经 `feishu` 插件交给核心或发给订阅者，按结果应答飞书。做完之后：

- **归一化**：事件转成 `Message`：消息 ID、chat_id、话题 ID（主界面为空）、发送人 open_id、`create_time`、送它来的那个开发包实例连上的时刻（票 24）、文本、附件列表（票 20）。
- **文本**：照规格 §8.5“文本”（2026-12-16 主会话按票 29 的样本定）转成 `Message` 的 `text`。普通文本直接取，只把 `@_user_N` 占位符按整个换成“@名字”（名字取 `message.mentions` 里对应那一项的 `name`；找不到对应项的原样留着，比如 `@_all`），`[文字](网址)` 的链接原样保留。富文本：标题不为空时单独占第一行；每段一行、段里的片段直接相连，只有一张图片的段落也留一个空行；链接写成“文字 (网址)”，文字和网址相同时只写网址；@某人写成“@名字”；代码块写成带语言的 ``` 围栏，语言照事件原样（`PYTHON`）；分隔线写成 `---`；表情写成 `[<表情类型>]`（`[Lark_Emoji_OK_0]`）；字体样式、引用都不还原；图片和视频进附件列表；整段去掉首尾空白。只有图片、没有文字的消息，`text` 是空串，附件在列表里；图片消息、文件消息的资源键和文件名进附件列表。收到时不下载附件。票 29 的夹具（`packages/bridge/test/fixtures/feishu-messages/`）里每条的 `expected` 就是验收标准。
- **定路径的两条**（核心，2026-12-16 M5 设计评审第 1 条，规格 §4.4 第 3 步）：`claim` 第 3 步改成下面任一条成立就算 `catchup`，否则 `live`：`create_time` 早于连上的时刻加 2 秒（恰好等于算 `live`）；消息的年龄，即核心收到它时读的 `clock.now()` 减 `create_time`，超过 10 秒（恰好 10 秒算 `live`）。两个数是核心里的常量，不进配置。判成 `catchup` 的，`inbound.claimed` 那一行日志带理由（`before-connect` 或 `aged`）和年龄毫秒数；两条都成立时理由记 `before-connect`，先查它（2026-12-16 复看后主会话定）。核心的这一处在本票做、不另开票：这两条要等真消息进来才起作用，本票是第一张让 `feishu` 交真消息的票；本票排在票 21 之后，两张票改 `claim` 不会撞。
- **交给谁**：
  - 单聊里的（以事件里的会话类型 `p2p` 为准，主界面和话题里的都算）交给 `inbound.claim`，在处理函数第一次 `await` 之前调；`claim` 返回之后才应答。
  - `claim` 抛任何错（内核拒绝了这次调用，比如过期的一代；或核心执行时出错）：记日志，处理函数照样抛错，不应答，让飞书重推。
  - 群里的归一化后经 `feishu.inbound` 发出（群消息的形状在 `src/plugins/feishu/contract.ts` 里定），收到就应答，不交 `claim`。
  - 机器人自己发的和系统消息：不交也不发，直接应答。
- **配对的回复**：`claim` 返回 `paired` 时，经 `feishu.reply` 回复那条消息“配对成功。以后在这里发的消息会交给你电脑上的 feishu-cc。”；返回 `pair-failed`（配对那一刻写配置出错）时回复“配对没成功：写配置出错，详情记在日志里。请在电脑上重新运行 feishu-cc pair。”（2026-12-16 M5 设计评审第 5 条改）。回复在 `await claim` 之后发，这一代被换掉时可能发不出去，丢了就丢了（规格 §5.5 第 16 条）。
- **撤回和表情回复事件**不注册处理函数，开发包照常按成功应答。
- **令牌被拒接到停连**：开放接口取访问令牌时被拒（令牌接口的回答带着不为 0 的 `code`，不论 HTTP 状态是 200 还是 429 以外的 4xx，规格 §8.2、§16.3；票 26 交回的“凭据被拒”），接到长连接的“凭据被拒”入口（票 24）：停下长连接、不再重建、报“凭据被拒（错误码 X）”。这一条两头分别在票 24 和 26，拆分时没有归属，放在本票，因为本票是第一张两者都已做完、真插件对本机假飞书服务整条跑的票。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §8.5 全部；§5.5 第 16 条；§4.4“入口”第 0 步（配对那条消息）、第 3 步（定路径的两条：连上的时刻加 2 秒、消息的年龄超过 10 秒）；§4.3“M5 的改动”的“只交单聊的”“`Message` 的连上的时刻按开发包实例给”；§5.4 观察表的 `feishu.inbound` 一行；§16.3“配对”的“成功之后”“写白名单”和“密钥被飞书拒绝”；§8.0（撤回、表情事件 M5 不注册）。
- 计划 M5 第 4 条第 2–5 点、第 6 条（`feishu` 插件回复那条消息）；§3 第 19 项（两句回复是主会话定、告诉了用户的，可以否决）。
- 决策票 06 第 2 条，09 全部及其“更正”（`claim` 抛任何错都不应答），11 第 4、6 条，13 第 3 条；07、11 末尾 2026-12-16 设计评审的更正（定路径的两条；配对先登记、`pair-failed`）。
- 现有代码（定路径）：`packages/bridge/src/core/inbound.ts` 的 `pathOf`（现在只比连上的时刻，不看时钟）和 `InboundEntry.claim`。
- 票 29 的样本夹具和调研 `docs/research/feishu-rich-text-samples.md`（第 2 节夹具里有什么，第 3 节原来的规则和样本对不上的地方、夹具里的取法）；决策票 09 末尾按样本的更正；票 36 的长连接真端口和本机假 WebSocket 服务，票 26 的本机假 HTTP 服务（真插件那一条要用）。
- 调研：`docs/research/feishu-node-sdk.md` 第 4 节（处理函数落定才应答、抛错回 `code: 500`、没注册的事件按成功应答）。

## 在哪里测

- **逻辑**（brief 第 1 处接缝）：经构造函数换上假的长连接端口（测试能让某个实例来一个事件，看处理函数的结果是应答还是抛错）、假的开放接口端口和假时钟，由名叫 `feishu` 的夹具插件装上，从“启动桥接程序”入口测，核心是真的。另一个夹具插件订阅 `feishu.inbound`；配对用票 21 的管理端点要码。每条路径一个测试：主界面和话题里的文本各进 `claim`，登记的行带对的 chat_id、话题、`create_time`、连上的时刻（判为离线的转 `discarded`，在线的照常路由）；`claim` 在第一次 `await` 之前被调（用一个先 `await` 才调的写法对照，或在处理函数开头同步断言调用已发出）；应答发生在 `claim` 返回之后；新一代的连接在升级提交之后送来的事件不得到 `STALE`（内核拒绝过期一代的调用时给的错误码）；`claim` 被内核拒绝、或核心出错时不应答；群消息只到 `feishu.inbound` 的订阅者、核心里没有这一行；机器人自己发的、系统消息直接应答、两边都没有；`paired` 和 `pair-failed` 各自回复对的那句话、回复的是那条消息；撤回、表情回复事件来了没有处理函数被调、开发包按成功应答；令牌接口回 HTTP 200 加不为 0 的 `code`、回 400 加不为 0 的 `code` 各一条，之后长连接停下、`status` 显示凭据被拒。
- **定路径**（核心的动作这一层，`packages/bridge/test/core-world.ts` 的写法，真的 SQLite、假时钟）：`create_time` 恰好等于连上的时刻加 2 秒的算 `live`，早 1 毫秒的算 `catchup`、理由 `before-connect`；年龄恰好 10 秒的算 `live`，多 1 毫秒的算 `catchup`、理由 `aged`；两条都成立的，理由是 `before-connect`；判成 `catchup` 的那一行 `inbound.claimed` 日志带理由和年龄毫秒数。M4 的测试里有几处在新规则下会判成离线，照新规则改：`test/core-entry.test.ts` 里“a message created before this long connection was established…”那条（`create_time` 恰好等于连上的时刻、比假时钟早 1 分钟）和其中 `pathOf` 的断言；`test/status.test.ts`、`test/wiring.test.ts` 造消息的辅助函数（`connectedAt: now - 1`）；夹具 `test/fixtures/plugins/transacting/`、`test/fixtures/reload-plugins/asker/`（`createTime: 0, connectedAt: 0`）。
- **文本和附件**：用票 29 的 17 个夹具逐条断言，每个夹具的 `expected` 就是验收标准：把夹具里的 `payload` 照开发包交给处理函数的样子（`header` 和 `event` 拍平到顶层，调研第 2 节）交给归一化，转出的 `Message` 除连上的时刻以外和 `expected` 逐项相同（`messageId`、`sender`、`chatId`、`threadId`、`createTime`、`text`、`attachments`）。没有样本、只按规格写的几条各加一个手写用例：两位数的占位符 `@_user_10`（不被 `@_user_1` 换掉前半截）、找不到对应项的 `@_all`、代码不以换行结尾、首尾有空白的富文本。
- **真插件**（brief 第 2 处接缝）：构造函数配上真薄壳、地址指到本机假飞书服务（票 36、26 的测试辅助），由夹具插件装上，测一条消息从假服务推来的事件帧到核心登记、再到假服务收到应答帧。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 单聊主界面和话题里的消息都交给 `claim`；登记的这一行的 chat_id、话题、`create_time`、文本和事件里的一致，定路径用的是送它来的那个实例连上的时刻。
- [x] 票 29 的 17 个夹具逐条断言：转出的 `Message` 除连上的时刻以外和夹具的 `expected` 逐项相同（含 `text` 和附件列表；只有图片的消息 `text` 为空串）；两位数的占位符、`@_all`、代码不以换行结尾、首尾有空白的富文本各有一个手写用例。
- [x] 定路径的两条：恰好加 2 秒、恰好 10 秒的算在线，再过 1 毫秒的算离线，各一个测试；判成离线的日志带理由（`before-connect` 或 `aged`，两条都成立时是 `before-connect`）和年龄毫秒数；M4 里受影响的测试和夹具照新规则改过。
- [x] 规格 §18“消息正文”里 `inbound.claimed` 日志行的内容补上判成离线时的理由和年龄毫秒数。
- [x] 处理函数在第一次 `await` 之前调 `claim`；新一代的连接在升级提交之后送来的事件照常登记，没有 `STALE`。
- [x] `claim` 返回之后才应答；`claim` 抛错（内核拒绝、核心出错各一个测试）时处理函数抛错、不应答，日志有一行。
- [x] 群消息经 `feishu.inbound` 发给订阅者、立即应答，核心的 `inbound` 表里没有它；机器人自己发的和系统消息立即应答，两边都没有。
- [x] `claim` 返回 `paired` 时，插件回复那条消息“配对成功。以后在这里发的消息会交给你电脑上的 feishu-cc。”；返回 `pair-failed` 时回复“配对没成功：写配置出错，详情记在日志里。请在电脑上重新运行 feishu-cc pair。”。
- [x] 撤回事件、表情回复事件没有注册处理函数，开发包按成功应答。
- [x] 令牌接口的回答带着不为 0 的 `code`（HTTP 200、429 以外的 4xx 各一个测试）后，长连接停下、不再重建，`status` 显示“凭据被拒（错误码 X）”，`feishu.connection` 的原因是 `credentials`。
- [x] 真插件对本机假飞书服务：一条单聊消息从事件帧到核心登记，假服务收到应答帧。
- [x] 群消息的形状写进 `src/plugins/feishu/contract.ts` 和规格 §8.5；规格 §8.5 各条、§4.4 第 3 步、§16.3“密钥被飞书拒绝”中令牌那一半由 [设计] 改为 [已测试]，写上测试名（飞书收到 500 会不会重推仍待票 34 实测）。
- [x] `npm run check` 通过。

## 不在这张票里

- 卡片回调、菜单点击：票 31。
- 送进会话前下载附件：M7 的 `inbound` 插件。
- 撤回即取消、排队标记、加删表情：M7。
- 飞书对 500 的重推、应答时限的实测：票 34。
- 假的 `feishu` 服务和契约测试：票 32。

## Comments

2026-12-16，实现（Opus，worktree `m5-t30`，从 04b6be6 起，中途快进到票 27 合进来的 143e326）。

- **模块**：
  - `packages/bridge/src/plugins/feishu/normalize.ts`（新）：`readMessage(event)` 把开发包交来的事件读成 `{ p2p, message }`，系统消息、机器人发的读成 `undefined`，读不成的抛 `TypeError`；`MESSAGE_EVENT`。文本、富文本、附件的规则照规格 §8.5“文本”“附件”。
  - `receive.ts`（新）：`messageInlet(ctx, parts)` 是 `im.message.receive_v1` 的收件口：单聊的同步调 `claim`、等它返回再落定，`claim` 抛错时记一行 warn `message.claim-failed` 再抛；`paired`、`pair-failed` 时不等地回复（`PAIRED_REPLY`、`PAIR_FAILED_REPLY`），发不出去记 warn `message.reply-failed`；群消息经 `feishu.inbound` 发出、不等。
  - `publish.ts`（新）：`published` 是调插件自己发布的观察钩子的共用写法，10 秒上限（`PUBLISH_LIMIT_MS`）跑在插件的时钟上，失败记 warn、不往外抛。票 24 在 `connection.ts` 里的 `announce` 改成用它，`ANNOUNCE_LIMIT_MS` 换成 `PUBLISH_LIMIT_MS`（`feishu-connection.test.ts` 跟着改了导入），两处不重复。
  - `contract.ts`：`GroupMessage` 定形：`Message` 去掉 `connectedAt`。
  - `plugin.ts`：`MakeIntake` 改成 `(ctx, parts)`，`IntakeParts` 是时钟、日志和这一代的动作（只用 `reply`）；`feishuIntake` 注册 `im.message.receive_v1`；`setup()` 先建 `Api`、队列、动作，再建连接；`Api` 的第五个参数接到 `link.refuse`。
  - `api.ts`：`Api` 构造时收 `Denied` 回调；`judgeToken` 对凭据被拒交回新的一种判定 `denied`（带错误码），`fetchToken` 先告诉回调、再照旧以 `permanent` 拒绝这次尝试。
  - 核心 `src/core/inbound.ts`：`pathOf(message, now)` 交回 `Pathed`（`live`，或 `catchup` 带 `reason`、`ageMs`），`CONNECT_MARGIN_MS`、`AGE_LIMIT_MS`；`claim` 只读一次时钟，判成 `catchup` 的 `inbound.claimed` 多三项。`model.ts` 只改了 `connectedAt` 的注释。
- **几个取舍**（都写进了规格 §8.5、§16.3，标了 [设计] 或 [已测试]）：
  - 读不成消息的事件抛错（开发包回 500、等飞书重推），不应答后丢掉：读不成多半是飞书改了格式或这里的代码错了，改好重启后还在重推期内的能补回来，和 `claim` 抛错时“不应答”一个道理；代价是飞书重推几次、每次一行错误日志。错误里只写哪一项不对：`content` 解析失败时不转述 `JSON.parse` 的错误，那里面有原文，开发包会把处理函数抛的错记进日志。
  - 系统消息先于发送人判：系统消息不论有没有 `sender` 都直接应答。机器人发的，是 `sender_type` 不为 `user` 的。
  - 表情包、分享的群名片、合并转发、卡片这类消息：`text` 空、没有附件，照常交 `claim`；在插件里丢掉的话用户什么回应都收不到，编一句“[表情包]”又是 M7 拼那句话时的事。M7 的 `inbound` 插件要处置“既没文字也没附件”的消息，记进了 `docs/plan.md` M7 第 3 项。
  - 不认识的富文本元素写它的 `text`，没有就不写；不是列表的段落按空段落算（一个空行）。
  - 群消息不查白名单（白名单管的是谁能让这台电脑执行，群消息不进入口），也不下载附件。
  - 订阅者自己抛错时，`feishu.inbound` 是 `parallel` 钩子，内核隔离它、报 `kernel.error`，调用照常落定，所以 `message.publish-failed` 只在超时或内核拒绝这次调用时出现；测试按这个写。
  - 令牌被拒接到停连用构造参数（回调），不另开一个注册口：`Api` 只在请求要令牌时取令牌，而第一个请求最早在 `setup()` 把连接建好之后才可能发出，所以回调里引用后声明的 `link` 不会落在暂时性死区。只有“凭据被拒”告诉它：99991400、429、暂时失败、回答不对（没有 `code`、缺令牌或有效期、不是 JSON）都不告诉，`feishu-api.test.ts` 的令牌测试逐条断言了。
  - 配对的回复走这一代自己的动作（`IntakeParts.actions`），不经内核：收件口拿不到经内核的 `feishu` 服务（插件不依赖自己），而经队列就有分桶、限流和重试；这一代停下时队列放弃它，丢了就丢了（规格 §5.5 第 16 条），记一行 warn。
- **测试**：
  - `test/feishu-normalize.test.ts`（新，27 条）：17 个夹具各一条、一条查夹具正好 17 个，加 9 条手写（两位数和找不到对应项的占位符、`@_all`、代码不以换行结尾、首尾空白、视频和语音、别的消息类型、不认识的元素和段落、机器人和系统消息、群消息、读不成的事件）。
  - `test/feishu-receive.test.ts`（新，10 条，宿主接缝）：单聊主界面、话题、只有图片的各登记一行，早于连上的时刻加 2 秒的那条转 `discarded`；插件只注册收消息和菜单（票 31）两种事件；`claim` 在第一次 `await` 之前被调、它返回之后才应答；换 App ID 后新连接照常登记，旧连接被关时交来的得到 `STALE`；状态库拒绝登记时（临时触发器）`HANDLER`，飞书再推时登记上；群消息、订阅者抛错和不答；机器人、系统消息、读不成的事件；`paired`、`pair-failed` 的回复（码经 `POST /admin/pair` 要，第二次在发码之后把配置文件改坏），回复被飞书拒绝时记日志；令牌接口回 HTTP 200、400 加错误码 10014 各一条。新夹具：`test/fixtures/feishu-receive-plugins/receiver/` 和 `test/fixtures/feishu-receive.ts`（订阅 `feishu.inbound`、挂住 `/hold` 这条文本命令）；借用 `test/fixtures/pair-plugins/` 的 `claimer` 读行。
  - `test/feishu-receive-real.test.ts`（新，1 条，真薄壳）：夹具 `test/fixtures/feishu-real-plugins/feishu/`（照 `index.ts` 的做法、地址换成本机假飞书）和 `test/fixtures/real-feishu.ts`，用的是票 31 的那一份（两张票各写了一份，几乎一样，合并时留了票 31 的）。
  - 核心：`test/core-entry.test.ts` 原来那条换成三条（见规格 §4.4 第 3 步）。M4 里会被新规则判成离线的：`pair-world.ts`、`status.test.ts`、`wiring.test.ts` 的造消息函数和夹具 `plugins/transacting`、`reload-plugins/asker` 改成连上已 1 分钟。
  - 别的改动：`test/feishu-world.ts` 的设置加 `allowlist`，世界交出 `configFile`、`store` 和 `admin(path, body)`；`test/fixtures/intake.ts` 跟着 `MakeIntake` 的新签名；`feishu-api.test.ts` 的世界记下 `denied`，四条令牌测试断言告没告诉；`feishu-actions`、`feishu-queue`、`feishu-open-api` 三个测试文件构造 `Api` 时多给一个空回调。
- **夹具的说明**：夹具 02、03、14 的 `notes` 照现在的规格改了说法，09 的“spec §8.5 has no rule for the title”也过时了，一并改了；`expected` 一个字没动（改完用脚本比对过 `expected` 和 `payload` 都不变）。
- **票面和规格的问题**：
  - 验收第一条说“登记的这一行的 chat_id”，`inbound` 表没有 chat_id 这一列（规格 §4.2），`Message` 的 chat_id 进不了行。chat_id 测在归一化那一层（17 个夹具的 `expected` 都有 `chatId`）和群消息上（订阅者收到的 `GroupMessage`），宿主接缝上测的是行里有的：话题、`create_time`、文本、附件、路径。这一条按这个理解打了勾。
  - 规格 §8.5 原来说群消息的形状“实现时定”，现在定了、写进了 §5.4 的表和 §8.5。
- **没测的**：
  - 没连真飞书。飞书收到 500 会不会重推、隔多久（V11，票 34），仍是推断；“读不成的事件抛错、等重推”也靠它。
  - 手机、桌面端发的富文本带不带语言层（`zh_cn`）：17 个样本都是网页版发的、都不带；带的话现在读出空文本。记进了 `docs/plan.md` M5 验收（票 34）顺带看的一项。
  - 这一代已经停下之后令牌才被拒（直接调用的请求在途时被处理掉）：`Link.refuse` 照代码什么都不报，没构造。
  - 真薄壳上处理函数抛错时开发包记的那一行（不带正文）：票 36 测过开发包怎么记处理函数的错，这张票没在真薄壳上再推一条读不成的事件。
- **门槛**：`FEISHU_CC_GATE_PROCESSES=4 npm run check` 通过（结果见提交说明）。没跑 `check:full`、mutator 和 catalog（留给票 35）。基线一个都没改。
- **变异**（没跑 mutator，留给票 35）：照 mutator 的算子手工放进去 9 个，每个跑相关的测试文件（`nice -n 15`、`--test-concurrency=2`），全部被杀：`receive.ts` 4 个（只对 `paired` 回复的判断反过来，普通消息也回复；调 `claim` 之前先 `await` 一次；`claim` 抛错时吞掉、不抛；群消息等订阅者答完才落定），`api.ts` 1 个（不告诉 `denied`），`normalize.ts` 2 个（去掉系统消息的判断；`=== 'p2p'` 改成 `!== 'group'`），核心 `pathOf` 2 个（`<` 改 `<=`、`>` 改 `>=`）。中间发现两处测试不够：`!== 'group'` 起初活下来（只有 `p2p`、`group` 两种时两者一样），加了一例别的会话类型（`topic_group`）后被杀；“群消息等订阅者答完才落定”起初让测试挂住、不失败（订阅者挂住时处理函数永远不落定，测试一直等，等了 10 分钟被我停掉），改成不等那次投递、`settle` 之后看它落定没有，现在直接失败。
- **变异基线条目**：改到的行没有一条出现在 `packages/*/quality/mutation-baseline.json` 里（`src/core/inbound.ts` 唯一的条目在 `InboundEntry.claimSpawn` 那一行，没动；`src/plugins/feishu/` 下没有条目），0 条。
- **和票 31 合并**（`git merge feishu-cc-m5`，票 31 先合进去了）：两张票都把 `MakeIntake` 改成 `(ctx, parts)`，`IntakeParts` 合成时钟、日志、插件存储（票 31）和这一代的动作（本票）；`feishuIntake` 的 `events` 收消息和菜单事件，卡片回调交给入口；真插件的夹具和 `world` 的 `Settings.allowlist` 两边都写了，留票 31 的（`allowlist` 写成行内列表），本票的 `feishu-real.ts` 去掉；规格 §4.4 第 2、3 步和 §8.1“处理函数”两边的话合在一起。
- **后续（2026-12-16，主会话定）**：带语言层的富文本也认了。内容顶层没有 `content` 数组、而有语言键时，取 `zh_cn`，再 `en_us`，再按键的顺序第一个有 `content` 数组的那一层，照原来的规则转；两种写法都没有照原来的读（`normalize.ts` 的 `postOf`，`test/feishu-normalize.test.ts` 加了三条，见规格 §8.5“文本”的“实现时定的”）。上面“没测的”里“带的话现在读出空文本”一句不再成立；手机端实际发哪种仍待票 34 看。手工放了 8 个变异（去掉顶层优先、只按键的顺序、两种语言换序、清空语言表、不查 `content` 数组、`&&` 改 `||`、两种都没有时返回空对象、不经 `postOf`），全部被杀。
