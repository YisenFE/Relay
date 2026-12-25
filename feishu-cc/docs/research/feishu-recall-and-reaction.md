# 测试应用的消息撤回事件与表情回复：后台改动和实测

> 日期：2026-12-16。回答 `docs/tickets/m5-feishu-io/issues/13-test-app-recall-and-reaction.md`。授权见需求 §7 “2026-12-16，测试应用加撤回事件和表情权限，由会话动手”：用户原话“按照推荐”。
>
> **做了什么**：用浏览器档案 `feishu-bytedance-shiyisen`，在飞书开发者后台（`open.larkoffice.com`，档案已登录，没有遇到登录墙）给测试应用 `cli_aa33137e12341cb5`（test-dreamux）订阅消息撤回事件、发布新版本；表情回复的权限后台早已开通，没有改。然后写了一个最小 Node 程序连长连接，以用户本人身份在网页版飞书里和机器人的单聊中发消息、撤回，让机器人加、删表情回复，记下程序收到的事件和接口返回。
>
> **证据在哪**：都在会话临时目录 `/private/tmp/claude-501/s/655382623481/scratchpad/live13/` 下，不进仓库，机器重启或清理后会消失。
> - `evidence/`：每一步的截图（文件名带序号和步骤名），以及三段录屏 `a-recall-main.mp4`、`b-recall-thread.mp4`、`cd-reaction.mp4`。
> - `exp/live.mjs`：实测程序。`exp/events.log` 是每个事件的摘要（一行一个），`exp/events.jsonl` 是事件原文，`exp/api.log` 是每次开放接口调用的请求和返回，`exp/sdk.log` 是开发包日志。
>
> **时间**：下文时刻写 UTC。本机时区是美国东部时间（UTC−5），截图里飞书显示的是本机时间，比 UTC 早 5 小时，例如截图里的 4:45 AM 是 09:45 UTC。
>
> **界面语言**：开发者后台和网页版飞书都是英文界面，下文照抄英文名，中文名另注出处。

## 0. 结论速览

| 项目 | 结论 | 标签 |
|---|---|---|
| 订阅 `im.message.recalled_v1` | 已订阅，走长连接（应用的订阅方式本来就是长连接）。后台列出的所需权限“任一即可”：`im:message:readonly`（已开）或 `im:message`（未开），所以没有开新权限 | [已测试，2026-12-16] |
| 给消息加、删表情回复的权限 | 早已开通，这次没有改。确切名字 `im:message.reactions:write_only`，后台英文名 “Send and delete message reaction”，官方文档的中文名“发送、删除消息表情回复” | [已测试，2026-12-16] |
| 新版本 | 1.0.2，备注“feishu-cc M5：撤回事件、表情回复”。页面写明不需要审批，保存后点 Publish 当即 Released。可用范围仍然只有用户本人 | [已测试，2026-12-16] |
| a. 单聊主界面撤回 | 程序收到 `im.message.recalled_v1`，`message_id` 和之前的 `im.message.receive_v1` 一致，撤回后约 0.3 秒到达 | [已测试，2026-12-16] |
| b. 话题里撤回 | 收到撤回事件，但事件里**没有** `thread_id`、`root_id`、`parent_id`，只有 `message_id` 和 `chat_id`。用 `message_id` 查这条消息，返回里仍带 `thread_id`、`root_id` | [已测试，2026-12-16] |
| c. 机器人加、删表情 | 加、删都成功，网页上看得到、删后消失。机器人自己加、删，也会推来 `im.message.reaction.created_v1` 和 `deleted_v1`，`operator_type` 为 `app` | [已测试，2026-12-16] |
| d. 加表情会不会出未读、排到最上面 | 网页版里都没有：会话列表里这个单聊既没有未读标记，也没有挪位置，预览和时间都不变。只看了网页版一次 | [已测试，2026-12-16] |

## 1. 后台改动

### 1.1 改动前的样子

- 版本：最新已发布 1.0.1，2026-09-27 20:19 由用户本人提交，状态 Released。页头横幅 “The current changes have been published”，即没有没发布的改动（`evidence/03-versions-before.png`）。
- 事件（`evidence/01-events-before.png`）：订阅方式 “Receive events through persistent connection”（长连接）。已订阅 9 个：`im.chat.member.bot.added_v1`、`im.chat.member.bot.deleted_v1`、`im.message.reaction.created_v1`、`im.message.reaction.deleted_v1`、`im.message.receive_v1`、`drive.notice.comment_add_v1`，以及 3 个用户身份订阅的事件 `vc.meeting.participant_meeting_ended_v1`、`vc.note.generated_v1`、`minutes.minute.generated_v1`（这 3 个的所需权限都没开，后台标着 “Please add any one of the following scopes”）。没有 `im.message.recalled_v1`。需求 §9.3 在 2026-12-05 没有记那 3 个用户身份事件，这次没有动它们。
- 权限：按 `im:message` 筛出 12 项，全部 Added，其中有 `im:message.reactions:read`（View message reaction）和 `im:message.reactions:write_only`（Send and delete message reaction）（`evidence/02-scopes-before-im-message-filter.png`）。

### 1.2 订阅撤回事件

- 在 Events & Callbacks → Add Events 里搜 `im.message.recalled_v1`，“Tenant Token-Based Subscription” 下只有一条：名称 message.recall，说明 “a message recalled”。勾上，点 Add（`evidence/05-search-recalled.png`、`06-recalled-checked.png`）。
- 没有任何确认框或警告。加完后列表里多了一行：message.recall，`im.message.recalled_v1`，订阅类型 Tenant token；所需权限（任一即可）展开后是两项：“Read direct messages and group chat messages”（`im:message:readonly`）标着 Added，“Read and send direct messages and group chat messages”（`im:message`）没开（`evidence/07-events-after-recalled-added.png`、`08-recalled-row-scopes-expanded.png`）。所以**没有开新权限**。官方文档写的所需权限也是这两项任一 [文档，[撤回消息事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/recalled.md)]。
- 页头横幅变成 “The changes will take effect after the current version is published.”

### 1.3 表情回复的权限

- **没有改**：`im:message.reactions:write_only` 早已是 Added。
- **它管哪两个接口**：后台点这一项的 “Related APIs/Events”，列出 “[API] Add a reaction for a message” 和 “[API] Delete a reaction for a message”（`evidence/16-write_only-related-apis.png`）。
- **中文名**：官方文档“添加消息表情回复”接口写的所需权限是“发送、删除消息表情回复(`im:message.reactions:write_only`)”或“获取与发送单聊、群组消息(`im:message`)”任一 [文档，[添加消息表情回复](https://open.feishu.cn/document/server-docs/im-v1/message-reaction/create.md)]。
- **什么时候开的**：不知道。新建版本页上 “Scope changes” 一栏是 None，即这次的权限集合和上一个发布版本 1.0.1 相同，所以至迟在 1.0.1（2026-09-27）里就有了 [推断]。2026-12-05 的核对（需求 §9.3）列了 6 项必需权限，另记“其他已授权（共 39 项）”并只举了几例，没有点名它；规格 §8.0 的“未授权”由此而来。
- 表情回复事件 `im.message.reaction.created_v1`、`deleted_v1` 也早已订阅（见 1.1）。

### 1.4 发布新版本

- Version Management & Release → Create Version。表单页顶上是绿色提示：“No approval is required for the current version release request. The version will be available to the app's users once submitted.”（`evidence/09-create-version-form.png`）
- 表单预填：版本号 1.0.2（“Your last release was 1.0.1”）；移动端、桌面端默认功能都是 Bot；更新说明预填 “Updated app version”；Scope changes：None；Refresh user_access_token：Allowed；可用范围 Selected members，成员只有 Yisen Shi；外部共享两个勾选框都没勾。只把更新说明改成“feishu-cc M5：撤回事件、表情回复”，其他都没动（`evidence/10-create-version-filled.png`）。
- 点 Save：版本 1.0.2 状态 Not Requested，页上只有一个 Publish 按钮，提示同上（`evidence/11-after-save.png`）。点 Publish：没有弹框，状态直接变成 Released（`evidence/12-after-publish-click.png`）。
- 版本列表：1.0.2 Released，Approved at 2026-12-16 4:41（本机时间），页头横幅回到 “The current changes have been published”（`evidence/13-versions-after-release.png`）。同一时刻用户的飞书里，“Developer Assistant” 机器人发来 “App release request approved”（`evidence/20-messenger-open.png` 会话列表）。
- **是否经过审核**：没有人工审核，平台当即自动通过。对照：版本 1.0.1 在 2026-09-27 走过两次“Custom app release request”审批（网页版飞书搜 test-dreamux 时看到，`evidence/21-search-bot.png`），那次的范围或权限变化需要审批，这次只加了一个不需要新权限的事件，不需要。
- 发布后：事件列表 10 个，多了 `im.message.recalled_v1`（`evidence/14-events-after-release.png`）；权限按 reaction 筛仍是那两项 Added（`evidence/15-scopes-reaction-after-release.png`）。

### 1.5 顺带看到的

- 凭证页顶上有组织的通知：“The organization has enabled Client Assertion authentication for app integration. Apps created after July 31, 2026 (excluding agent apps) will no longer support App Secret authentication.” 测试应用早于这个日期，这次用 App Secret 取令牌、连长连接都正常。这关系到规格 §8.0 “正式使用”在 M13 新建应用那条路：新建的自建应用可能不能再用 App Secret。没有测，只是记下看到的提示。
- 这次没有打开、查看或重置密钥，没有改可用范围，没有碰别的事件、回调、权限或别的应用。

## 2. 实测方法

- **开发包**：在空目录 `live13/pkg/` 里 `npm install --ignore-scripts --registry https://registry.npmjs.org @larksuiteoapi/node-sdk`，装到的是 **1.78.0**（npm 当前最新，`resolved` 为 `registry.npmjs.org/@larksuiteoapi/node-sdk/-/node-sdk-1.78.0.tgz`），51 个包。`docs/research/feishu-node-sdk.md` 写的是 1.77.0，两份结论所依的版本不同。
- **程序**：`exp/live.mjs`，用绝对路径加载开发包，`nice -n 15 node` 跑在 `exp/` 下。
  - `WSClient` + `EventDispatcher` 注册 `im.message.receive_v1`、`im.message.recalled_v1`、`im.message.reaction.created_v1`、`im.message.reaction.deleted_v1`；每个事件写一行摘要（事件类型、`message_id`、`chat_id`、`thread_id`、`root_id`、`parent_id`、收到的时刻等）和一行原文（写之前删掉 `token` 字段，如果有）。
  - 机器人身份的开放接口用 `Client`，由程序在 `127.0.0.1` 上开一个只供本机的小控制口触发（发消息、回复、加删表情、查消息），每次调用的请求和返回写进 `api.log`。
  - 密钥用 `security find-generic-password -s feishu-cc -a cli_aa33137e12341cb5 -w` 读，只放进程序进程的环境变量。钥匙串没有弹授权框。日志写入前把 WebSocket 地址和令牌形状的串替换掉；跑完用密钥原文在 `live13/` 下全部文件里查过，一处都没有。
- **连接**：09:44:28 连上（`onReady`），`getConnectionStatus()` 为 `connected`。09:51:48 主动 `close({ force: true })`，进程退出码 0，之后没有残留的 node 进程。
- **网页**：同一个浏览器档案打开网页版飞书 `bytedance.larkoffice.com/next/messenger`，搜 test-dreamux（标 “Agent”）进单聊。

## 3. 结果

### a. 单聊主界面：发一条、撤回 [已测试，2026-12-16]

1. 用户在单聊输入框发“feishu-cc M5 撤回实测 1 04:45:35”（`evidence/23-a-msg1-sent.png`）。程序 09:45:43.897 收到：

   ```json
   {"type":"im.message.receive_v1","event_create_time":"1797414343659","message_id":"om_x100b7d1192bf1cb0ce52a236217dc6a","chat_id":"oc_d039d38d6cadd107bcbd2eacbe224686","chat_type":"p2p","message_type":"text","sender_type":"user"}
   ```

2. 网页上悬停这条消息 → “…” → 菜单第一项 Recall（`evidence/24-a-msg1-more-menu.png`）。点了没有确认框，原处变成 “You recalled a message. Re-edit”（`evidence/25-a-after-recall-click.png`）。程序 09:47:18.581 收到，事件原文（删去 `token`）：

   ```json
   {"schema":"2.0","event_id":"a88ed2ed2ca20cb0a63b5cbaa93e719d","create_time":"1797414438395","event_type":"im.message.recalled_v1","tenant_key":"736588c9260f175d","app_id":"cli_aa33137e12341cb5","chat_id":"oc_d039d38d6cadd107bcbd2eacbe224686","message_id":"om_x100b7d1192bf1cb0ce52a236217dc6a","recall_time":"1797414438276","recall_type":"message_owner"}
   ```

   - `message_id` 和 receive 事件的一致。
   - 从 `recall_time` 到程序收到约 0.3 秒。
   - 字段和官方文档、开发包 1.78.0 的类型声明一致：`message_id`、`chat_id`、`recall_time`、`recall_type`（`message_owner` 等四种），没有 `thread_id`、`root_id`，也没有撤回人的 ID。
3. 撤回没有让这个单聊在会话列表里挪位置：撤回后它仍排在 4:45 的位置，预览变成 “You recalled a message.”（`evidence/25-a-after-recall-click.png` 左栏）。

### b. 话题里：发一条、撤回 [已测试，2026-12-16]

1. 机器人在单聊主界面发一条文本：`POST /open-apis/im/v1/messages?receive_id_type=chat_id`，`receive_id` 用上面的 `chat_id`。返回 `code: 0`，`message_id` 为 `om_x100b7d11aabe60b4dd5437092b59ee5`。
2. 机器人对它以话题形式回复：`POST /open-apis/im/v1/messages/om_x100b7d11aabe60b4dd5437092b59ee5/reply`，请求体 `{"msg_type":"text","content":"{\"text\":\"…\"}","reply_in_thread":true}`。返回 `code: 0`，带 `thread_id: "omt_1847d68e18ce5a79"`、`root_id` 和 `parent_id` 都是根消息（`evidence/26-b-thread-created.png`）。做法同需求 §6.1 和规格 §8.4，只是根消息用了文本而不是话题头卡片。
3. 网页上点根消息下的 Reply 打开话题面板，不勾 “Also send to the chat”，发“feishu-cc M5 撤回实测 2 04:48:21”（`evidence/27-b-thread-panel.png`、`28-b-msg2-in-thread.png`）。会话列表里出现话题自己的条目 “test-dreamux: feishu…”，和需求 §6.1 看到的一样。程序 09:48:26.223 收到：

   ```json
   {"type":"im.message.receive_v1","message_id":"om_x100b7d11a85aa0a8cf610c9f54f8a9b","chat_id":"oc_d039d38d6cadd107bcbd2eacbe224686","chat_type":"p2p","thread_id":"omt_1847d68e18ce5a79","root_id":"om_x100b7d11aabe60b4dd5437092b59ee5","parent_id":"om_x100b7d11aabe60b4dd5437092b59ee5","message_type":"text","sender_type":"user"}
   ```

4. 在话题面板里悬停 → “…” → Recall（`evidence/29-b-msg2-more-menu.png`）。面板里变成 “This message was recalled. Re-edit”，话题条目的预览变成 “You recalled a reply.”（`evidence/30-b-msg2-recalled.png`）。程序 09:48:57.014 收到：

   ```json
   {"schema":"2.0","event_id":"7ba86ee52a88cfb87a987c631ac36879","create_time":"1797414536837","event_type":"im.message.recalled_v1","tenant_key":"736588c9260f175d","app_id":"cli_aa33137e12341cb5","chat_id":"oc_d039d38d6cadd107bcbd2eacbe224686","message_id":"om_x100b7d11a85aa0a8cf610c9f54f8a9b","recall_time":"1797414536504","recall_type":"message_owner"}
   ```

   - **不带 `thread_id`、`root_id`、`parent_id`**，字段和 a 完全一样；单看事件分不出撤回的是主界面的话还是话题里的话。
   - `message_id` 和 receive 事件的一致。约 0.5 秒到达。
5. 撤回之后以机器人身份查这条消息：`GET /open-apis/im/v1/messages/om_x100b7d11a85aa0a8cf610c9f54f8a9b`，返回 `code: 0`，`deleted: true`，`body.content` 为 “This message was recalled”，**仍带** `thread_id: "omt_1847d68e18ce5a79"`、`root_id`、`parent_id`、`thread_message_position: "1"`、发送人的 `open_id`。

### c. 机器人加、删表情回复 [已测试，2026-12-16]

- **选哪个表情**：官方表情列表 [文档，[表情文案说明](https://open.feishu.cn/document/server-docs/im-v1/message-reaction/emojis-introduce.md)] 里没有沙漏、“排队中”一类的；意思最近的是 `OneSecond`（稍等），另有 `OnIt`、`Typing`。用了 `OneSecond`。网页上是一个竖起一根手指的黄色小人，悬停提示 “OneSecond”。
- **对哪条消息**：a 里撤回之后另发的用户消息“feishu-cc M5 表情实测 3 04:47:38”（`om_x100b7d11ad2a80a0cea8830b52e13ec`，单聊主界面，没有撤回）。
- **加**：`POST /open-apis/im/v1/messages/om_x100b7d11ad2a80a0cea8830b52e13ec/reactions`，请求体 `{"reaction_type":{"emoji_type":"OneSecond"}}`。返回：

  ```json
  {"code":0,"msg":"success","data":{"action_time":"1797414592837","operator":{"operator_id":"cli_aa33137e12341cb5","operator_type":"app"},"reaction_id":"Wu-hD4HuVEkawthftY9a62YH1jhewpuPTlmAySHaOFv2HNjFSCJxwnIj_WkHADnbJgJ63ddn4d3N8bvBreucJA==","reaction_type":{"emoji_type":"OneSecond"}}}
  ```

  网页上消息下面出现这个表情和 “test-dreamux”（`evidence/35-c-reaction-visible.png`，放大 `35b-c-reaction-crop.png`）。
- **查**：`GET /open-apis/im/v1/messages/{message_id}/reactions` 返回一项，就是上面这个 `reaction_id`，`has_more: false`。
- **删**：`DELETE /open-apis/im/v1/messages/om_x100b7d11ad2a80a0cea8830b52e13ec/reactions/{reaction_id}`，无请求体。返回 `code: 0`，`data` 里是被删的 `reaction_id`、`reaction_type` 和 `operator`（`operator_type: "app"`）。网页上表情随即消失（`evidence/36-c-reaction-removed.png`）。
- **表情回复事件会不会因为机器人自己加删而推来**：会。加之后 09:49:53.122、删之后 09:51:27.449，程序各收到一条，都在约 0.3 秒内：

  ```json
  {"schema":"2.0","event_id":"1f769dfab4eb686bd5438fdd3c49164a","create_time":"1797414592859","event_type":"im.message.reaction.created_v1","tenant_key":"736588c9260f175d","app_id":"cli_aa33137e12341cb5","action_time":"1797414592859","is_agent":false,"message_id":"om_x100b7d11ad2a80a0cea8830b52e13ec","operator_type":"app","reaction_type":{"emoji_type":"OneSecond"}}
  ```

  `deleted_v1` 字段相同（`event_id`、时刻不同）。事件里**没有 `chat_id`**，操作者是应用时也没有 `user_id`，只有 `operator_type: "app"`；`is_agent` 不在开发包的类型声明里。

### d. 机器人加表情会不会出未读、排到最上面 [已测试，2026-12-16]

- 做法：网页版重新打开飞书时会自动打开上次的会话，所以先点开话题自己的条目（打开的是话题，不是单聊主界面），再让机器人加表情，过 6 秒和 16 秒各截一次会话列表（`evidence/32-d-thread-entry-open.png`、`33-d-list-after-bot-react.png`、`34-d-list-16s-after-bot-react.png`）。
- 结果：单聊 test-dreamux 的条目留在原处，时间仍是 4:47，排在 4:48、4:49 有新消息的会话下面；没有未读红点或数字；预览仍是机器人上一条话。Chats 未读总数的变化来自别的群。
- 删表情时单聊是打开着的，看不出删会不会影响列表。
- 只看了网页版。桌面客户端、手机上会不会提示“某某回应了你的消息”、会不会推送，没有看（看不到用户的手机和桌面客户端）。

## 4. 对规格的含义（只写事实，规格没改）

- **§8.0 撤回事件那一行**（现写“未订阅……M5 订阅并实测”）：已订阅，走长连接，在版本 1.0.2 里发布；没有新增权限，靠已开的 `im:message:readonly`。主界面和话题里的撤回都收到了，`message_id` 和收消息事件的一致，0.3～0.5 秒到达。
- **§8.0 表情权限那一行**（现写“未授权，权限名在 M5 实测时确认”）：权限是 `im:message.reactions:write_only`（发送、删除消息表情回复），测试应用至迟在 1.0.1 就已开通，不是“未授权”；加、删都实测成功。
- **§8.0 那张表没列的**：表情回复事件 `im.message.reaction.created_v1`、`deleted_v1` 早已订阅，机器人自己加、删也会推来，`operator_type` 为 `app`，事件不带 `chat_id`。长连接上会收到它们。
- **§4.4 “撤回即取消”要用的信息**：
  - 撤回事件只给 `message_id`、`chat_id`、`recall_time`、`recall_type`。话题里的撤回也不带 `thread_id`，要知道撤回的是哪句话、属于哪个会话，只能按 `message_id` 对上桥接程序自己记下的那句话。规格 §4.3 的 `withdraw(keyOrCommandId)` 已经按消息 ID 找（“先按消息的键找”），和这个形状对得上。
  - 不认识的 `message_id`（没登记过的消息被撤回）也会推来，比如用户撤回自己很久以前的话；用 `message_id` 查消息能拿回 `thread_id`、`root_id` 和 `deleted: true`。
  - 撤回在网页上没有确认框，一点就撤。撤回不会让会话在列表里挪位置。
  - 离线时撤回的事件会不会像收消息事件那样约 5 分钟后补推（需求 §6.1），没有测。
- **§4.4 排队标记要用的信息**：机器人能给用户的话加、删表情，`OneSecond` 在网页上可见、可删；这次网页上加表情没有让单聊出现未读或挪位置。官方文档写已撤回的消息不能加表情回复 [文档]，没有测“先加标记再撤回”时标记的样子。

## 5. 没测的、没把握的

- 桌面客户端和手机上表情回复的样子、是否提示或推送：没看，需要用户看自己的设备。
- 离线期间撤回，恢复后会不会补推撤回事件：没测。
- 用户自己加表情时事件的样子（`operator_type` 应为 `user`、带 `user_id`）：没测，按开发包的类型声明推断。
- 表情权限是哪个版本开的：只知道不晚于 1.0.1。
- 后台和网页都是英文界面；权限的中文名取自官方文档，不是后台截图。
- 实测用的开发包是 1.78.0，不是 `feishu-node-sdk.md` 依据的 1.77.0；这次只用到 `WSClient`、`EventDispatcher` 和 `Client` 的几个接口，没有比较两版差异。
- 事件原文里 `token` 字段在写日志前删掉了，没有记它原来在不在。

## 6. 过程中的一处失误

- 第 d 项之后点开单聊时，会话列表正好刷新挪了位置，按坐标点到了下一个条目，打开了用户的 “Codebase Assistant” 机器人会话（已静音，内容是合并请求通知）约一分钟，随后改用元素引用重新点开 test-dreamux。这可能把那个会话里的未读消息标成了已读。没有在那个会话里做任何操作。

## 附录：截图与录屏

目录 `/private/tmp/claude-501/s/655382623481/scratchpad/live13/evidence/`：

| 文件 | 内容 |
|---|---|
| `00-console-home.png` | 开发者后台首页，已登录 |
| `01-events-before.png` | 改之前的事件列表 |
| `02-scopes-before-p1.png`、`02-scopes-before-im-message-filter.png` | 改之前的权限列表；按 `im:message` 筛出的 12 项 |
| `03-versions-before.png` | 改之前的版本列表（1.0.1） |
| `04`～`06` | 添加事件对话框、搜到撤回事件、勾选 |
| `07-events-after-recalled-added.png`、`08-recalled-row-scopes-expanded.png` | 加上撤回事件后的列表；它的所需权限展开 |
| `09`～`12` | 新建版本表单（含“不需要审批”提示）、填好备注、保存后、点 Publish 后 |
| `13-versions-after-release.png` | 版本列表：1.0.2 Released |
| `14-events-after-release.png` | 发布后的事件列表 |
| `15-scopes-reaction-after-release.png`、`16-write_only-related-apis.png` | 表情相关的两项权限；`write_only` 对应的两个接口 |
| `20`～`22` | 网页版飞书、搜机器人、进单聊 |
| `23`～`25` | a：发出、撤回菜单、撤回后 |
| `26`～`30` | b：话题建好、话题面板、话题里发出、撤回菜单、撤回后 |
| `31`～`34` | d：重开网页、打开话题条目、加表情后 6 秒和 16 秒的会话列表 |
| `35-c-reaction-visible.png`、`35b-c-reaction-crop.png`、`36-c-reaction-removed.png` | c：表情出现、放大、删除后 |
| `a-recall-main.mp4`、`b-recall-thread.mp4`、`cd-reaction.mp4` | 三段录屏，各 118、77、112 秒 |
