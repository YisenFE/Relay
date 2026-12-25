# 测试应用上的富文本和附件消息样本：飞书推来的事件长什么样

> 日期：2026-12-16。回答 `docs/tickets/m5-feishu-io/issues/29-rich-text-samples-on-test-app.md`。授权见需求 §1.6 第 5 条（由会话用浏览器档案代用户发消息、点按钮）；开始前主会话已告诉用户钥匙串可能弹授权框、单聊里会多出测试消息（票 29 的 Comments）。
>
> **做了什么**：用浏览器档案 `feishu-bytedance-shiyisen`，在网页版飞书里、在用户和测试机器人 test-dreamux（测试应用 `cli_aa33137e12341cb5`）的单聊里，以用户本人身份发了 18 条样本消息（主界面的文本、富文本、图片、文件，话题里的一条回复；另有一条插视频的没发成）；一个只连测试应用的一次性小程序在长连接上收下飞书推来的 `im.message.receive_v1` 事件原文。去掉身份信息后的 17 条存成票 30 的测试夹具 `packages/bridge/test/fixtures/feishu-messages/`。
>
> **证据在哪**：会话临时目录 `/private/tmp/claude-501/s/655382623481/scratchpad/t29/` 下，不进仓库，机器重启或清理后会消失。`evidence/` 是每一步的截图；`exp/recv.mjs` 是收事件的小程序，`exp/events.jsonl` 是事件原文（每行一个，`token` 的值换成了它的长度），`exp/events.log` 是每个事件的摘要和连接的变化，`exp/sdk.log` 是开发包日志；`exp/send.mjs` 和 `exp/api.log` 是机器人发那条带分隔线的富文本（样本 07）的程序和接口返回；`exp/build_fixtures.py` 是去身份、写夹具的脚本；`upload/` 是上传用的两张图片、一个文本文件和两段没发成的视频。
>
> **时间**：下文时刻写 UTC。本机是美国东部时间（UTC−5），截图里飞书显示的是本机时间。
>
> **界面语言**：网页版飞书是英文界面，下文照抄按钮的英文名。

## 0. 结论速览

| 项目 | 结论 | 标签 |
|---|---|---|
| 网页版什么时候发富文本（`post`） | 只在有代码块、列表、引用、标题（展开的编辑框里写了标题）或图片时。链接、@、表情、字体样式、多行文字，都还是文本消息（`text`） | [已测试，2026-12-16] |
| 文本消息里的 @ | 正文里是占位符 `@_user_1`，人在 `message.mentions` 里（`key`、`id`、`name`、`mentioned_type`）。规格 §8.5“普通文本直接取”会留下占位符 | [已测试，2026-12-16] |
| 文本消息里的链接 | 文字和网址不同时写成 Markdown 的 `[文字](网址)`；相同的、直接输入的网址原样出现 | [已测试，2026-12-16] |
| 文本消息里的字体样式 | 聊天里看得到加粗、斜体等，事件里一点都没有：飞书已经丢掉了 | [已测试，2026-12-16] |
| 文本消息里的表情 | 写成方括号里的文字：`[OK]`、`[赞]`（界面是英文，赞仍是中文） | [已测试，2026-12-16] |
| 富文本的元素 | `text`（带 `style` 数组：`bold`、`italic`、`lineThrough`、`underline`）、`a`（`href`、`text`）、`at`（`user_id` 是占位符，`user_name` 是名字）、`emotion`（只有 `emoji_type`）、`code_block`（`language`、`text`）、`hr`、`img`（`image_key`、`width`、`height`）。另有 `title`，和一份 `content_v2` | [已测试，2026-12-16] |
| 富文本里的表情 | 只有 `emoji_type`，如 `Lark_Emoji_OK_0`、`Lark_Emoji_Thumbsup_0`，没有文字。规格“表情写它的文字”照字面做不到 | [已测试，2026-12-16] |
| 代码块的语言 | 在 `code_block` 元素的 `language` 里，全大写（`PYTHON`）；`text` 以换行结尾 | [已测试，2026-12-16] |
| 列表、引用 | 列表项是文字段落，前面带 `1. `、`- `；引用是普通段落，没有任何标记 | [已测试，2026-12-16] |
| 分隔线 | 网页版写不出来（没有按钮，`---` 留作文字，粘贴 `<hr>` 不进编辑框）。机器人发一条带 `hr` 的富文本，用户转发到同一个单聊，事件里是用户自己的富文本，`hr` 单独一段 | [已测试，2026-12-16] |
| 图片消息、文件消息 | 图片只有 `image_key`，没有文件名；文件有 `file_key` 和 `file_name` | [已测试，2026-12-16] |
| 话题里的回复 | 带 `thread_id`，`root_id`、`parent_id` 都是话题的根消息 | [已测试，2026-12-16] |
| 富文本里的视频 | 没采到：展开的编辑框不收这次做的两段 mp4 | 未测 |

## 1. 方法

- **开发包**：`@larksuiteoapi/node-sdk` 1.78.0，开工前已装在空目录 `t29/pkg/` 里；`package-lock.json` 里它的 `resolved` 是 `https://registry.npmjs.org/@larksuiteoapi/node-sdk/-/node-sdk-1.78.0.tgz`，连依赖共 51 个包。
- **收事件的小程序**（`exp/recv.mjs`）：用绝对路径加载开发包，`nice -n 15 node` 跑在 `exp/` 下。
  - `WSClient` 加事件分发器，只注册 `im.message.receive_v1`。交给 `WSClient.start` 的是一个包了一层的分发器：它的 `invoke` 先把开发包交来的负载原文（`{schema, header, event}`，就是长连接帧里的 JSON，`RequestHandle.parse` 拍平之前）写下，再交给真的分发器。
  - 写之前把 `header.token` 的值换成“有、类型、长度”：实测它在，是空串。
  - 开发包日志经一个适配器写进 `sdk.log`，写之前按密钥原文、WebSocket 地址和地址里的凭据参数替换掉。
  - 密钥用 `security find-generic-password -s feishu-cc -a cli_aa33137e12341cb5 -w` 读，只放进小程序进程的环境变量 `T29_APP_SECRET`，小程序读到后就从 `process.env` 里删掉。钥匙串没有弹授权框。
- **连接**：16:47:43 连上（`onReady`）。17:02:39 开发包自己断了一次、2 秒后重连上（`onReconnecting`、`onReconnected`，原因没有记下），前后的消息都只收到一次。17:41:21 用 `close({ force: true })` 关掉，进程退出码 0，之后没有残留的 node 进程。
- **网页**：浏览器档案打开 `next/messenger`，用搜索框搜 test-dreamux，点标着 Agent 的那一条（元素引用）进单聊。之后的每次点击都用元素引用或 CSS 选择器，不按坐标。11:52（本机时间）浏览器自己重启过一次，页面变成 `about:blank`，原因不明；档案没变、登录还在，重新打开 messenger、再搜 test-dreamux 进单聊。
- **上传文件**：网页的“选文件”按钮会弹系统的文件选择框。做法是先在页面里临时改写 `HTMLInputElement.prototype.click`，把编辑器新建的文件输入框挂到页面上、不弹选择框（改写只生效一次），再用 `agent-browser upload` 把文件放进这个输入框。上传的都是临时做的中性文件：160×90 的蓝白条纹 PNG、120×120 的橙白棋盘 PNG、80 字节的 `sample-notes.txt`。
- **样本 07 的分隔线**：`exp/send.mjs` 用同一份密钥取租户令牌，以机器人身份往这个单聊发一条富文本（段落“feishu-cc 样本 07：分隔线上面”、一个 `hr`、“分隔线下面”），再按消息 ID 读回来。网页上在这条消息上点 Forward，在转发框里搜 test-dreamux，只选中这一个单聊，不写留言，点 Send。
- **去身份**（`exp/build_fixtures.py`）：把负载序列化成文本，逐个真值换成假值，再解析回来，所以 `content` 字符串里的名字、资源键也一起换掉，`content` 的写法（紧凑、不转义中文）不变。换完对每个夹具文件查一遍：48 个真值（App ID、tenant_key、两个人的 open_id 和 union_id、chat_id、话题 ID、话题根消息、17 条消息 ID 和事件 ID、两个图片键、一个文件键、两个名字）一个不在，按 `ou_`、`on_`、`oc_` 加 32 位十六进制、`om_x100`、`img_v3_`、`file_v3_`、公司域名、用户姓名的拼法等找也没有。原文里还留在夹具中的字符串逐个看过：样本的文字、消息和元素的类型、样式名、表情类型、`example.com/.org/.net` 的网址、`@_user_1` 这样的占位符、文件名 `sample-notes.txt`、`create_time` 等时刻。
- **密钥**：跑完用密钥原文在会话临时目录的全部文件、后台任务的输出文件里查（`security … -w | grep -rlF -f -`，密钥不进命令行参数），一处都没有。

## 2. 样本

“夹具”一列是 `packages/bridge/test/fixtures/feishu-messages/` 下的文件。每个夹具里有：`sample`（样本编号，和消息文字里的编号一致）、`sent`（在网页上做了什么、输入了什么）、`notes`（这一条的要点和期望值里做的取舍）、`expected`（按规格 §8.5 和第 3 节的取舍应得的 `Message`，不含连上的时刻：`messageId`、`sender`、`chatId`、`threadId`、`createTime`、`text`、`attachments`，附件的写法照 `src/core/model.ts` 的 `Attachment`）、`payload`（去身份后的负载原文 `{schema, header, event}`；开发包交给处理函数的是把 `header` 和 `event` 拍平到顶层的样子，见 `docs/research/feishu-node-sdk.md` 第 5 节）。`createTime` 取 `message.create_time`，不是 `header.create_time`（事件生成的时刻，晚几百毫秒）。

| 样本 | 收到时刻 | 网页上怎么发的 | 消息类型 | 要点 | 夹具 |
|---|---|---|---|---|---|
| 01 | 16:48:47 | 输入框里打一行字，回车 | `text` | 主界面的普通文本；没有 `thread_id`、`root_id`、`parent_id` 这几个键 | `01-text-main-chat.json` |
| 02 | 16:49:48 | 打字，`@` 后在提及列表里选用户本人，再打字 | `text` | 正文是 `@_user_1`，`mentions` 里有 `key`、`id`、`name`、`mentioned_type: "user"`、`is_agent`、`tenant_key`；提及后面客户端自带一个空格 | `02-text-mention.json` |
| 03 | 16:51:07 | 格式栏的链接按钮，Text 填“示例文档”，Link 填网址 | `text` | `[示例文档](https://example.com/docs/page?from=feishu-cc)` | `03-text-link-text-differs.json` |
| 04 | 16:52:02 | 链接按钮，Text 和 Link 填同一个网址；再直接打一个网址 | `text` | 两个网址都原样 | `04-text-link-text-is-url.json` |
| 05 | 17:05:44 | 格式栏的加粗、斜体、删除线、下划线各写一个词 | `text` | 聊天里显示样式，事件里没有 | `05-text-font-styles.json` |
| 06 | 17:08:11 | 代码块按钮，语言菜单选 Python，写两行代码，方向键下移出代码块再写一行 | `post` | `code_block` 单独一段，`language: "PYTHON"`，`text` 以换行结尾 | `06-post-code-block.json` |
| 07 | 17:41:07 | 机器人发、用户转发（见第 1 节） | `post` | `hr` 单独一段；事件里看不出是转发的 | `07-post-divider.json` |
| 08 | 17:15:23 | 表情面板选 OK 和 Like（竖拇指） | `text` | `[OK]`、`[赞]` | `08-text-emoji.json` |
| 09 | 17:13:18 | 展开的编辑框：写标题；一行里四种样式加“加粗又斜体”；有序列表、无序列表各两项；引用一段；最后一行 | `post` | `title` 有值；`style` 数组；列表项前面是 `1. `、`2. `、`- `；引用没有标记；`content_v2` 里那个词的样式顺序是 `["italic", "bold"]`，`content` 里是 `["bold", "italic"]` | `09-post-title-styles-lists-quote.json` |
| 10 | 17:17:07 | Shift+Enter 分成五行：两种链接、直接输入的网址、@机器人和@本人、一个表情 | `text` | 有换行、链接、@、表情，仍是文本消息；机器人的 `mentioned_type` 是 `"bot"` | `10-text-lines-links-mentions-emoji.json` |
| 11 | 17:19:18 | 和 10 一样的内容，在展开的编辑框里写、不写标题 | `text` | 展开的编辑框不写标题也发文本消息；结构和 10 相同，没做夹具 | — |
| 12 | 17:20:18 | 链接（文字和网址不同），换行，引用一段 | `post` | 引用让它成了富文本；`a` 元素带 `href`、`text`、`style` | `12-post-link-text-differs.json` |
| 13 | 17:21:00 | 链接（文字和网址相同）、直接输入的网址，换行，引用一段 | `post` | 直接输入的网址在富文本里也是 `a` 元素，文字就是网址 | `13-post-link-text-is-url.json` |
| 14 | 17:22:11 | @机器人、@本人、OK、Like，换行，引用一段 | `post` | `at` 元素 `{user_id: "@_user_1", user_name}`；`emotion` 元素只有 `emoji_type` | `14-post-mentions-emoji.json` |
| 15 | 17:23:40 | 展开的编辑框：一行字，图片按钮插一张图，下一行再写字 | `post` | 编辑框把图片单独放一行；`img` 单独一段，带 `image_key`、`width`、`height`，没有文件名 | `15-post-image-between-text.json` |
| 16 | 17:24:39 | 输入框的 + → Image & Video，选图，在弹框里点 Send | `image` | `{"image_key": …}` | `16-image.json` |
| 17 | 17:36:13 | + → Local File，选 `sample-notes.txt`，点 Send | `file` | `{"file_key": …, "file_name": "sample-notes.txt"}` | `17-file.json` |
| 18 | 17:36:56 | 打开票 13 时机器人建的话题，不勾 Also send to the chat，打字回车 | `text` | `thread_id`；`root_id`、`parent_id` 都是根消息 | `18-text-in-thread.json` |
| 19 | — | 展开的编辑框里用图片按钮插视频（1 秒 160×90、2 秒 320×180 的 H.264 mp4 各试一次） | 没发 | 编辑框里什么都没出现，也没有提示；浏览器报能播 H.264。草稿清掉了，没有发出 | — |

所有事件：`schema` 是 `"2.0"`；`header` 有 `event_id`、`token`（空串）、`create_time`、`event_type`、`tenant_key`、`app_id`；`sender` 有 `is_agent`、`sender_id`（`open_id`、`union_id`，`user_id` 为 `null`）、`sender_type: "user"`、`tenant_key`；没有 `user_agent`。每条只收到一次，没有重推。机器人自己发的那条（样本 07 的原件）没有推来收消息事件。富文本的 `content` 里，`content_v2` 和 `content` 除了样本 09 那个样式顺序，都相同。

## 3. 和规格 §8.5 对不上的地方，以及夹具里的期望值怎么取的

规格 §8.5 的规则是照富文本的结构写的，当时不知道网页版大多发文本消息。下面每一条先写事实，再写夹具 `expected.text` 用了哪种写法；票 30 照实改规格 §8.5 时，要么认下这个写法，要么改规则、同时改对应夹具里的一行。

1. **文本消息里的 @**（样本 02、10）：正文里是 `@_user_N`，“普通文本直接取”会把占位符交给 Claude。夹具：把每个 `mentions[].key` 换成 `@` 加它的 `name`。另一种是保留占位符，那句话里就看不出提到了谁，不取。
2. **文本消息里的链接**（样本 03、10）：文字和网址不同时写成 `[文字](网址)`。夹具：照原样，文本消息仍是“直接取”。另一种是把它改写成“文字 (网址)”，和富文本一致，但要从正文里认 Markdown 链接，用户自己打的方括号也会被改；Claude 读 Markdown 链接没有障碍，不取。
3. **富文本里的表情**（样本 14）：`emotion` 只有 `emoji_type`，没有文字；同样两个表情在文本消息里是 `[OK]`、`[赞]`（样本 08）。夹具：写成 `[emoji_type]`，即 `[Lark_Emoji_OK_0]`。另一种是查一张 `emoji_type` 到文字的对照表，和文本消息写得一样；事件里没有这张表，要另找来源。表情回复接口的那套取值（票 13 用的 `OneSecond`，见 `docs/research/feishu-recall-and-reaction.md`）写法和这里的 `Lark_Emoji_OK_0` 不同，能不能对上没查。
4. **代码块的语言**（样本 06）：全大写。夹具：照原样写 ```` ```PYTHON ````。`text` 以换行结尾时，结尾的 ```` ``` ```` 直接接在后面；不以换行结尾的要补一个（这次没有遇到）。
5. **标题**（样本 09）：规格没有说。夹具：标题不为空时作第一行。不取“丢掉”：那是用户写的字。
6. **只有图片的段落**（样本 15）：照“每段一行”字面，图片那段留下一个空行，夹具就是这样写的（`前面的文字\n\n后面的文字`）。另一种是没有文字的段落不占行；网页版的编辑框总把图片单独放一段，两种写法只差这个空行。图片在一段里夹在文字中间、或者整条富文本只有一张图片（开头、结尾的空行）这两种情形没有样本。
7. **引用的格式**（样本 09、12、13、14）：事件里没有，转出来就是一段普通文字。规格没有引用的规则，这里没有可选的。
8. **列表**（样本 09）：列表项就是带 `1. `、`- ` 的文字段落，现有规则（每段一行、片段相连）自然得出“1. 有序第一项”。
9. **字体样式**（样本 05、09）：文本消息里飞书已经丢掉；富文本里是 `style` 数组，按规则丢掉。
10. **分隔线**（样本 07）：`{"tag": "hr"}` 单独一段，按规则写成 `---`。网页版发不出分隔线，只有机器人发的、或转发来的富文本里会有。

规格里其余几条和实际的结构对得上：每段一行、片段直接相连；富文本里的链接写成“文字 (网址)”，文字和网址相同时只写网址（样本 12、13）；@ 写成“@名字”（样本 14 的 `user_name`）；图片进附件列表；只有图片的图片消息 `text` 是空串。

## 4. 没测的、没把握的

- 只用了网页版。桌面客户端、手机发的消息可能不同（比如带样式的文字会不会发成富文本、表情的写法），没看。
- 富文本里的视频（`media` 元素）、语音、表情包（`sticker`）、合并转发（`merge_forward`）、卡片、@所有人、群里的消息，都没有样本。视频在网页版的编辑框里插不进去，原因没查。
- 富文本里的空行（用户在段落之间空一行）会不会成为空段落，没有样本。
- `content_v2` 和 `content` 的区别只见到样式的顺序，没查文档。
- 17:02:39 那次断开重连的原因、浏览器那次自己重启的原因，都没有查。
- 转发来的富文本和用户自己写的看不出区别，所以样本 07 能代表“用户发来的带分隔线的富文本”；但网页版用户自己写不出分隔线，这样的消息实际上只会来自转发。

## 附录：截图

目录 `/private/tmp/claude-501/s/655382623481/scratchpad/t29/evidence/`。

| 文件 | 内容 |
|---|---|
| `00-messenger.png`、`01-search.png`、`02-chat-open.png` | 打开 messenger、搜 test-dreamux、进单聊 |
| `03`～`05` | 样本 01、02（提及列表） |
| `06-format-toolbar.png`、`07`～`09` | 格式栏；样本 03 的链接框；样本 03、04 打好、还没发的样子 |
| `10-after-s04.png`、`11-chat-reopened.png` | 浏览器自己重启后的 `about:blank`；重新进单聊 |
| `12`～`18` | 样本 05、06（代码块、语言菜单） |
| `19-plus-menu.png`、`20-s07-paste.png`、`21-expanded-editor.png` | 找分隔线：+ 菜单、粘贴、展开的编辑框（有标题栏） |
| `22`～`33` | 样本 09、08、10、11、12、14、15、16 |
| `34-resume-check.png` | 会话中断后接着做之前看的页面 |
| `35`～`37` | 样本 17、18 |
| `38`～`40` | 样本 19（视频没插进去）和清掉草稿后 |
| `41`～`45` | 样本 07：机器人发的原件、转发框、只选这个单聊 |
