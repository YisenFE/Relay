# 飞书能走多远：平台上限

- 日期：2026-12-24
- 用途：回答「只用飞书的电脑端和手机端，一个助理替一个人盯着、带着很多编程会话，能走多远，在哪里撞墙」。给 `docs/plan.md` 里「往智能体蜂群走」的转向做决定用，也回答那里没定的第 4 条（一百来个带颜色的格子）。
- 方法：只读。读飞书开放平台文档、飞书帮助中心和三个公开仓库。没有登录任何飞书账号，没有调用任何接口。**本文没有一条是我实测的**；引用的实测来自本机已有记录，单独打标签。

## 调研对象与版本

| 对象 | 版本或日期 | 读法 |
|---|---|---|
| 飞书开放平台文档、更新日志 | 2026-12-24 抓取；更新日志最新一条是 2026-11-16 | 网址后加 `.md` 取原文 |
| 飞书帮助中心 | 2026-12-24 抓取 | 网页正文 |
| `larksuite/cli`（飞书官方命令行工具，开源） | 提交 `abc17b7d7b1aa1b49b8b34e0e02271300000a66b`，v1.0.101 | 源码 |
| botmux（公开的开源机器人，把编程工具接进飞书） | 提交 `632cc22b0fb641291b6323ea978787c31d4ade23` | 文档和源码 |
| dreamux（另一个公开的同类机器人） | 提交 `f68a3b5c83c01d40519d26f8895031987edc69aa` | 源码 |
| feishu-cc（用户自己的工具，在飞书话题里驱动 Claude Code） | 2026-12-05 至 12-24 的记录 | 只读记录 |

## 来源标签

- **[一手文档]**：链接指向飞书的官方页面。“弯引号”里的是原文。
- **[读代码 仓库 路径, 符号]**：公开仓库里的源码或文档，路径相对仓库根目录。
- **[实测记录 路径, 章节]**：别人在真飞书上测过、我只读了记录。路径相对 `/Users/bytedance/Developer/personal/simples/.claude/worktrees/next/feishu-cc/docs/`。
- **[推断]**：我的推理。**待实测**：文档这样写，但没人在真机上看过。
- **没找到**：在写明的地方查过、没看到。不等于不存在。

---

## 0. 结论先行

1. **能走很远。当「门铃加遥控器」，飞书够用；当「工作台」，要在飞书里再开一个网页。** 十件事里，原生能做五件，要靠网页的四件，公司账号里做不到的一件（见下表）[推断，依据在第 1 节]。
2. **桌面 App 和手机 App 现在都不用做** [推断]。手机 App 最值钱的是锁屏提醒，飞书已经有。桌面要的大屏和键盘，一个跑在自己电脑上的网页就能给，它可以开成飞书的标签页。以后要做 App，理由应该是这两条之一：个人项目也要在锁屏上响；不想让提醒和公司群挤在一个列表里。
3. **飞书自己已经做了同类的东西。** 「豆包工作 AI 同事」是飞书内置的智能助理，能带下级智能体，还能把活派给你电脑上的 Claude Code 和 Codex。它在内测、要付费，默认模型不能换，管理员还能禁止它连本地设备（见 7.1）。
4. **一百来个带颜色的格子：按文档能做，速度也够，真机没人试过。** 摆法见 1.c。
5. **最硬的墙是注意力，不是卡片大小。** 改卡片不响，要响只能发新的；你的提醒和公司所有群共用一个列表。没找到让网页自己响的办法，所以先按「网页补不了」来算（见第 13 节）。

| | 事 | 判断 | 一句话理由 |
|---|---|---|---|
| a | 一个排好序的收件箱 | 原生（十条上下）；多了走网页 | 一张自己排序的卡片就够，但卡片小，改了不响 |
| b | 有选项、能打字的决定 | 原生 | 选项、输入框、提交按钮都有 |
| c | 一张卡里约 100 格，变一小时 | 原生，待实测 | 约 10 KB，每秒能改 5 到 10 次 |
| d | 打开 30 个会话里任意一个看步骤 | 原生 | 一个会话一个话题，链接直达；细节比终端少 |
| e | 用前后对比图或视频验收 | 图片原生；视频要单独发一条；滑动对比走网页 | 卡片组件里没找到视频 |
| f | 看代码改动、逐行评论 | 网页应用 | 飞书文档评论只能凑合，认文字不认行号 |
| g | 预览电脑上正在跑的网页 | 网页应用 | 电脑能开；手机要同一局域网或公网地址 |
| h | 真终端 | 网页应用 | botmux 已经这么做 |
| i | 电脑上用键盘快速处理 | 网页应用 | 飞书快捷键按会话走，没找到卡片按钮的键位 |
| j | 内容不能进公司飞书的个人项目 | 公司账号里做不到 | 绕法是再登一个自己的企业账号 |

## 1. 十件事的依据

**a. 收件箱：小的原生，大的网页**
- 做法一：机器人单聊里放一张「等你」卡，自己排序、原地刷新。一张卡 “最多支持 200 个元素” [[一手文档]](https://open.feishu.cn/document/cardkit-v1/card/create)，一行按四五个元素算，最多约 40 行；手机上看得舒服的是十行左右 [推断]。botmux 的任务卡只列 “最多 8 条未完成事项”，其余点「全部」进网页 [读代码 botmux docs-site/docs/zh/decision-board.md]。
- 做法二：消息流卡片（见第 3 节），每件事在消息列表里自成一行。能置顶；几行之间谁排前面，没找到能指定的办法。
- 做法三：飞书任务。任务已有 “智能体任务状态” 和 “智能体任务进度” 两个字段 [读代码 larksuite/cli internal/registry/catalog/services/task.json, `agent_task_status`、`agent_task_progress`]。你在任务里会看到什么样，没找到说明，待实测。

**b. 决定：原生**
- 表单里能放单选、多选、图片选项、输入框和提交按钮。输入框长度 “可取 1~1,000 范围内的整数” [[一手文档]](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/interactive-components/input)。
- 三个坑。第一，没找到上传图片的组件，带图回答要在话题里回复。第二，不断刷新的卡片里不能放表单，“还没提交的勾选和备注会被刷掉” [读代码 botmux docs-site/docs/zh/cards.md]，所以决定卡和进度卡要分开发。第三，“仅支持更新 14 天内发送的消息” [[一手文档]](https://open.feishu.cn/document/server-docs/im-v1/message-card/patch)。
- botmux 的门槛可以照抄：“选项超过 6 个、内容太长放不下”，就只给网页链接 [读代码 botmux docs-site/docs/zh/decision-board.md]。

**c. 一百来格、变一小时：按文档可行，待实测**
- **摆法**：一个富文本组件，10 行，每行 10 个「数字角标」（带底色的圆点，里面写数字）。它 “支持添加 0-99 之间的数字”，底色、字色、点击链接逐个设，电脑和手机的链接可以不同 [[一手文档]](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/rich-text)。所以每一格都能点开对应的那件活。
- **大小**，都是按文档写法算的 [推断]：每格放短链接，共约 10 KB；放只带两个编号的话题链接，约 20 KB；放 dreamux 那种五个参数的话题链接，约 29.9 KB，等于放不下。所以要么用短链接，要么只给出问题的格子加链接。上限是 30 KB，“若消息中包含大量样式标签，会使实际消息体长度大于你输入的请求体长度” [[一手文档]](https://open.feishu.cn/document/server-docs/im-v1/message-card/patch)，要留余量。
- **速度**：改整条消息，“单条消息更新频控为 5 QPS”（QPS 是每秒次数）[同上]；改卡片实体，“频率上限为 10 次/秒” [[一手文档]](https://open.feishu.cn/document/cardkit-v1/streaming-updates-openapi-overview)。每秒改一次，一小时 3,600 次，没碰到写明的上限。
- **没把握的三处**：100 个角标算 1 个元素还是 100 个；手机窄屏会不会折行；连续改一小时会不会漏刷。
- **退路**：官方图表有条形和环形进度图（文档列的 13 种里没找到热力图）；再退就是一行一个数。

**d. 30 个会话：原生**
- 一个会话一个话题。官方接口返回的 “消息跳转链接” 带话题编号，点了直达 [读代码 larksuite/cli internal/registry/catalog/services/im.json, `message_app_link`]，dreamux 的团队卡用同样格式的链接跳到话题 [读代码 dreamux packages/channel/feishu-channel/src/cards/running-teams.ts, `bindingLink`]。
- 步骤有两种画法：自己画卡片，或用飞书原生的「思考过程」消息（见 7.2）。
- 代价：同一个群里发新消息是 “群内机器人共享 5 QPS” [[一手文档]](https://open.feishu.cn/document/server-docs/im-v1/message/create)，30 个会话同时说话要排队。看完整输出和历史，还得进网页或终端。

**e. 看图验收：图片原生，视频半原生**
- 前后两图并排用多图混排的 “双图混排，最多可排布两张图” [[一手文档]](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/multi-image-laylout)，点开能放大。
- 没找到能放进卡片的视频组件。视频单独发一条消息，mp4，“文件大小不得超过 30 MB” [[一手文档]](https://open.feishu.cn/document/server-docs/im-v1/file/create)。做法是同一话题里一条视频加一张决定卡 [推断]。
- 滑动对比、逐帧看，走网页。botmux 的看板页就在网页里放视频 [读代码 botmux docs-site/docs/zh/decision-board.md]。

**f. 逐行评代码：网页应用**
- 卡片的代码块支持 diff 着色，只能看，不能评。
- 凑合的原生路：改动放进飞书文档的代码块（语言可选 Diff [[一手文档]](https://open.feishu.cn/document/docs/docs/data-structure/block)），你划词评论，机器人收到事件后去读 “局部评论的引用字段” [[一手文档]](https://open.feishu.cn/document/server-docs/docs/CommentAPI/batch_query)。
- 它缺两样：锚点是划中的文字，不是行号；机器人自己只能加全文评论，“不支持局部评论” [[一手文档]](https://open.feishu.cn/document/server-docs/docs/CommentAPI/create)。代码块里能不能划词评论，待实测。
- 更省事的是把代码平台自己的评审页开在飞书标签页里 [推断]。

**g. 预览本机网页：网页应用**
- 电脑：飞书能在侧边栏、独立窗口、标签页里打开指定网址 [[一手文档]](https://open.feishu.cn/document/common-capabilities/applink-protocol/supported-protocol/open-the-web-view-in-feishu-to-access-the-specified-url)。本机地址文档只当调试用法：“可暂时先使用本地环境调试，填写 `http://127.0.0.1:3000`即可” [[一手文档]](https://open.feishu.cn/document/client-docs/h5/development-guide/step1)。
- 手机：用内网地址时要 “确保移动端、桌面端和项目服务器同处一个局域网中” [[一手文档]](https://open.feishu.cn/document/client-docs/h5/development-guide/step-4)。出门就要公网地址或中转。
- iPhone 上，“iOS 的飞书内置浏览器常会拦下非加密的实时连接” [读代码 botmux docs-site/docs/zh/workbench.md]。改代码后页面自动刷新也靠这种连接，可能失灵 [推断]。

**h. 真终端：网页应用**
- botmux 每个会话有一个网页终端，能看能敲，“手机上的终端默认是只读视图” [读代码 botmux docs-site/docs/zh/workbench.md]。飞书客户端里没找到终端类组件。

**i. 键盘快速处理：网页应用**
- 飞书给了半套：切到上一个、下一个未读会话，“将当前会话移至“已完成”分组”，还能让快捷键在后台也响应 [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/894529368028)。打字回答和斜杠命令也不用鼠标。但它按会话走，不按待办走。
- 网页能补：开成飞书标签页，自己定按键；撞键时可以选 “应用和网站优先响应” [同上]。botmux 的驾驶舱页（会话列表加终端）已有 `/`、`j`、`k` [读代码 botmux docs-site/docs/zh/workbench.md]。

**j. 个人项目：公司账号里做不到**
- 消息和卡片一发出，内容就在公司的飞书里 [推断]。
- 绕法一：同一个客户端再登一个自己建的企业账号，“各个账号下的信息相互独立” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/360043506013)。代价：
  - 跨账号通知只有手机有，而且 “需使用 iOS 系统的移动端设备” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/908737737276)。电脑上只在账号图标旁显示数字红点 [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/259637325656)。
  - 免费版的接口次数按月封顶。2024-11 起是 “10,000 次/月”，后来有 “2026 年 6 月份限时 100 万次”，12 月是多少没找到；超了 “将无法继续调用计算调用量的 OpenAPI” [[一手文档]](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit)。若仍是一万次，每秒刷一次的进度卡不到三小时就用完 [推断]。
  - 公司电脑上能不能这样登，要看公司规定，我没查。
- 绕法二：内容只放在自己电脑的网页里，飞书只发一句不带内容的提醒。公司那边仍会留下「有事等你」这条记录 [推断]。

## 2. 消息卡片

- **有的组件**：分栏、表单、折叠面板、交互容器；标题、文本、富文本、图片、多图、人员、图表、表格；输入框、按钮、下拉选择、日期时间、图片选择、勾选 [[一手文档]](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/component-json-v2-overview)。另有音频组件，“仅支持飞书 V7.49 及以上版本的客户端” [[一手文档]](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/card-json-v2-components/content-components/audio)。
- **没找到**：视频、文件上传、终端、代码逐行评论。
- **客户端版本**：新版卡片要 “7.20 及之后版本” [[一手文档]](https://open.feishu.cn/document/cardkit-v1/streaming-updates-openapi-overview)。

| 上限 | 原文 | 出处 |
|---|---|---|
| 整张卡大小 | “卡片消息、富文本消息请求体最大不能超过 30 KB” | [一手文档](https://open.feishu.cn/document/server-docs/im-v1/message/create) |
| 元素数 | “一张卡片最多支持 200 个元素” | [一手文档](https://open.feishu.cn/document/cardkit-v1/card/create) |
| 表格 | “单张卡片最多支持放置五个表格组件”；每页行数 “支持 [1,10] 整数”；“最多支持添加 50 列” | [一手文档](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/table) |
| 图表 | “单张卡片建议最多放置五个图表组件” | [一手文档](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/chart) |
| 嵌套 | “容器类组件最多支持嵌套五层组件” | [一手文档](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/containers/form-container) |
| 能改多久 | 普通卡片 14 天；卡片实体 “有效期为 14 天” | [一手文档](https://open.feishu.cn/document/cardkit-v1/card/settings) |
| 点按之后 | “需要在 3 秒内响应回调请求”；之后用凭证补改，“有效期为 30 分钟，最多可更新 2 次” | [一手文档](https://open.feishu.cn/document/feishu-cards/card-callback-communication) |

- 表格数有反例：飞书官方的 OpenClaw 插件把上限写成 3 个，注释说 4 个以上会报错 [实测记录 research/feishu-open-platform.md]。做多表格的卡片前先试。
- **流式更新**（像打字机一样逐字出）：“将在距上次开启 10 分钟后自动关闭” [[一手文档]](https://open.feishu.cn/document/cardkit-v1/streaming-updates-openapi-overview)。进度卡用不着它：“无论是否开启流式更新模式，你均可对卡片内的组件进行精细化操作” [同上]。
- **刷新多快看得见**：网页端从修改到出现约 0.9 秒；手机开着聊天时原地变，没有「已编辑」字样 [实测记录 research/local-experiments.md, 9.6]。
- **电脑和手机的差别**：默认时 “PC 端宽版、iPad 端上的宽度上限为 600px”，也可以撑满窗口 [[一手文档]](https://open.feishu.cn/document/feishu-cards/card-json-v2-structure)；图表 “PC 端上，图表支持独立窗口查看；移动端上，图表支持点击后全屏查看”，部分写法会 “在移动端加载失败” [[一手文档]](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/chart)；输入框随内容变高 “仅在 PC 端生效”。

## 3. 消息列表里的置顶

| | 消息流卡片（自成一行） | 机器人会话的即时提醒 |
|---|---|---|
| 作用 | 一件事占一行：标题、一行预览、状态标签 | 把机器人单聊顶到最上面 |
| 置顶 | 可以。打开后 “保持在消息列表第一位，不会被新消息淹没” | 同左 |
| 按钮 | “最多展示 2 个按钮”，打开网址或回调 | 另一个接口给会话行加按钮，也是 “最多展示 2 个按钮” |
| 响不响 | 默认响；`close_notify` 设为真就不响。还能念一句自定义文字：“仅支持移动端”，“最大长度：20 字符” | 没找到说明 |
| 一次发给几人 | “长度范围：1 ～ 20” | “长度范围：1 ～ 50” |

- 出处：[总览](https://open.feishu.cn/document/im-v2/overview)、[消息流卡片](https://open.feishu.cn/document/im-v2/app_feed_card/create)、[即时提醒](https://open.feishu.cn/document/im-v2/groups-bots/bot_time_sentive)、[会话按钮](https://open.feishu.cn/document/im-v2/groups-bots/update)，都是一手文档。
- 一个人最多能有几张消息流卡片，没找到（查了上面四页）。
- 消息流卡片和即时提醒的权限，不在「智能体应用」的预置清单里 [[一手文档]](https://open.feishu.cn/document/mcp_open_tools/integrating-agents-with-feishu/overview)，要另外申请 [推断]。

## 4. 通知

- **机器人能不能逐条选响或不响**：普通消息的发送和回复接口里没找到静音参数。能选的是三招：
  - 不响：改旧卡片。“修改卡片不会以任何方式提醒用户，要引起注意必须发新消息” [实测记录 research/local-experiments.md, 9.6]。话题里的卡片没测过。
  - 可响可不响：消息流卡片的 `close_notify`。
  - 最硬的一招：加急。会话设了免打扰，加急 “仍会有新消息通知” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/360045201713)；飞书的通知设置里它也关不掉，“无法取消勾选” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/111093338362)。
- **加急额度**（短信、电话）：基础版 “认证前：0 次 认证后：50 次/月”，往上是 “（50 + 10 * X）次/月” 和 “（5000 + 10 * X）次/月”，X 是企业人数 [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/360024757913)。应用内加急没找到月额度，但 “未读的加急消息超过 200 条时” 会失败 [[一手文档]](https://open.feishu.cn/document/im-v1/buzz-messages/buzz-overview)。
- **人能设什么**：
  - 单个会话免打扰；整个标签 “批量设为免打扰” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/360045201713)。
  - 某个标签或分组「有新消息时展示」「有重要新消息时展示」或「始终不展示」 [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/352428800548)。
  - 电脑在线时，“手机端设备不会接收重复的新消息通知” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/360045201713)。
  - 话题：进话题详情页可以设免打扰 [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/423295624296)；在手机列表里长按不行，“话题不支持置顶和消息免打扰” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/429516494075)。
- **助理能替你整理列表**：官方命令行工具有接口给会话打标签，也能把会话钉到顶部（“max 10 per call”）。两样都要你本人授权，不能用机器人身份 [读代码 larksuite/cli skills/lark-im/references/lark-im-feed-shortcut-create.md、lark-im-feed-groups.md]。

## 5. 入口

| 入口 | 能做什么 | 限制（原文加引号） |
|---|---|---|
| 机器人菜单 | 单聊底部常驻按钮 | “机器人菜单仅支持单聊场景” [一手文档](https://open.feishu.cn/document/client-docs/bot-v3/bot-customized-menu) |
| 斜杠命令 | 输入 `/` 选命令，2026-07-20 起可用命令行工具管理 | [更新日志](https://open.feishu.cn/changelog) |
| 消息快捷操作 | 右键一条或多条消息，交给网页处理 | “消息条数不能超过20条” [一手文档](https://open.feishu.cn/document/client-docs/extensions/message-shortcut) |
| 输入框加号菜单 | 在聊天里打开网页应用 | 专页打不开（404），只在[网页应用介绍](https://open.feishu.cn/document/client-docs/h5/introduction)里看到 |
| 链接预览 | 你的链接自动变成卡片 | “最多可配置 10 个 URL 规则”；不能用 IP 地址 [一手文档](https://open.feishu.cn/document/development-link-preview/link-preview-development-guide) |
| 工作台小组件 | 工作台里一小块 | 要商业版或企业版；标准的 “高度固定 150 px” [一手文档](https://open.feishu.cn/document/client-docs/block/hosting-scenario-introduction/workplace) |
| 会话标签页 | 群或单聊顶部挂文档、网页 | “一个会话内最多只允许添加 20 个自定义会话标签页” [一手文档](https://open.feishu.cn/document/server-docs/group/chat-tab/create) |
| 电脑侧边栏 | 聊天旁边开网页 | 宽度 “最小值：350”（像素）[一手文档](https://open.feishu.cn/document/common-capabilities/applink-protocol/supported-protocol/open-an-h5-app) |
| 全局快捷键 | 后台唤起飞书自己的功能 | 没找到第三方应用注册全局快捷键的办法（查了快捷键页） |

## 6. 飞书里的网页应用

- **怎么打开**：电脑上可以是导航栏标签页（能固定）、侧边栏或独立窗口 [[一手文档]](https://open.feishu.cn/document/common-capabilities/applink-protocol/supported-protocol/open-an-h5-app)；手机上在飞书内置浏览器里打开。
- **地址**：正式使用 “此处配置的地址需要是公网地址” [[一手文档]](https://open.feishu.cn/document/client-docs/h5/development-guide/step1)。实际上内网地址的链接也能点开：botmux 默认给的就是局域网链接，“只有同一网段才能打开” [读代码 botmux docs-site/docs/zh/web-terminal.md]。
- **公网地址要满足什么**：调用飞书客户端接口的页面，域名要进后台的「H5 可信域名」[[一手文档]](https://open.feishu.cn/document/uYjL24iN/uEzM4YjLxMDO24SMzgjN)。备案、证书的明文要求没找到（查了网页应用开发指南各页）。iPhone 上要实时连接，最好用 HTTPS（见 1.g）。
- **实时连接**：飞书自带的 `connectSocket` “仅支持小程序调用” [[一手文档]](https://open.feishu.cn/document/client-docs/gadget/-web-app-api/network/websocket/connectsocket)。网页用浏览器标准的 WebSocket（网页和服务器之间的常开连接）就行，botmux 的终端就是证据。切到后台后连接能撑多久，待实测。
- **值得用的客户端接口**：
  - 免登录识别身份：确认打开网页的是你本人。
  - `toggleChat`：“侧边栏形式打开或关闭会话”，网页在左、聊天在右，只有电脑能用 [[一手文档]](https://open.feishu.cn/document/client-docs/gadget/-web-app-api/open-ability/chat/toggleChat)。很适合「左边收件箱、右边会话」[推断]。
  - `updateBadge`：改应用图标上的数字 [[一手文档]](https://open.feishu.cn/document/client-docs/gadget/-web-app-api/open-ability/appbadge/updagebadge)。
  - 网页自己弹系统通知：没找到（查了客户端接口总览）。已知会响的路是让机器人发消息。

## 7. 2026 年的智能体能力

### 7.1 飞书自己的「AI 同事」

- **是什么**：常驻飞书的智能助理，分两类：「团队成员」能进群、开会；「个人助理」只给你一人用，“不支持加入群聊或会议” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/265490945728)，2026-12-10 上线 [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/742029600499)。
- **能带智能体**：团队成员类型可以加下级智能体，“最多支持添加三层下级智能体”；也能连你电脑上的 “Claude Code、Codex、Trae、Kiro、Qoder CN、DeepSeek，和 Antigravity” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/978032982043)。
- **怎么连**：电脑装一个连接程序 `ai-coworker`，“本地电脑需要保持开机和联网”。花的是本地工具自己的用量 [同上]。
- **过程展示**：可选 “展示完整过程、仅展示关键步骤和进度，或只展示最终结果” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/742029600499)。
- **限制**：“功能内测中”；要飞书 “V8.9.13 及以上版本” 和付费版本 [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/265490945728)。管理员没放行时，添加本地设备会显示 “企业禁用” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/750390124355)；这个开关管不管本地智能体，文档没写。领头的模型固定，连本地工具 “不会更换其默认模型” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/918302686330)。
- **没找到**（查了上面几页和它的更新日志）：接住终端里已经开着的会话；一眼看几十个本地会话；个人助理能不能连本地智能体（文档只在团队成员下面讲）。
- **含义** [推断]：「能聊天、能派活的总管」飞书自己在做。自己的工具该做它没写的部分：已有会话、排好序的决定、看得见的证据。

### 7.2 带自己的智能体进来

- **智能体应用**：扫码一次就建好应用，预置收发消息、文档评论等权限，默认走长连接 [[一手文档]](https://open.feishu.cn/document/mcp_open_tools/integrating-agents-with-feishu/overview)。没自动通过时，“就需要按企业规则提交管理员审批” [[一手文档，2026-06-16]](https://www.feishu.cn/content/article/7651905073454304222)。
- **任务里的智能体**：能注册智能体、更新它的主页、写任务记录，任务带状态和进度（例子是 “1/4”），都用应用身份 [读代码 larksuite/cli internal/registry/catalog/services/task.json, `register_agent`、`update_agent_profile`、`append_task_steps`]。更新日志 2026-05-08 写 “任务成员可以是 AI 智能体” [[一手文档]](https://open.feishu.cn/changelog)。开放平台上没找到对应的公开页面。
- **原生「思考过程」消息**（接口名 `message_cot`）：固定高度、可滚动、可折叠的过程气泡，要电脑端 7.70、手机端 7.74 以上 [读代码 botmux src/im/lark/cot-message.ts, 文件头注释]；单个事件最多 4,096 字节 [读代码 dreamux packages/channel/feishu-channel/src/cot/bytes.ts, `FEISHU_COT_EVENT_CONTENT_MAX_BYTES`]。官方页面存在但不公开（返回 “This document is not public”，瞎编的名字返回 “not found”）。
  - 实测：标题改不了，一组工具只显示「已调用 3 次工具」，收尾是英文 Completed，网页端 18 条漏刷 1 条；每分钟写一次，写满 50 分钟仍可写。feishu-cc 因此改用自己画的卡片 [实测记录 spec.md, 10.4]。
- **标成智能体的机器人**：搜索机器人的结果里有一项 `is_agent`，说明是 “是否是智能体” [读代码 larksuite/cli skills/lark-contact/references/lark-contact-search-bot.md]。标上以后在聊天里有什么不同，没找到。
- **命令行工具** `larksuite/cli`：2026-03-28 开源，给智能体直接操作飞书用 [[一手文档]](https://open.feishu.cn/changelog)。
- **智能体之间**：“能 @ 其他 Agent、互相调用”，2026-05-08 起 [[一手文档]](https://open.feishu.cn/changelog)。

## 8. 文档

- **评论当事件用**：别人在评论里 @ 机器人，或回复它参与的评论，机器人会收到 `drive.notice.comment_add_v1`。事件只带编号，正文要再读一次 [读代码 larksuite/cli skills/lark-event/references/lark-event-drive.md]。botmux 已经做成「住进一篇文档，在评论里答」[读代码 botmux docs-site/docs/zh/doc-comment.md]。
- **当实时报告用**：能改，但慢。“单篇文档并发编辑上限为每秒 3 次”，“单个应用调用频率上限为每秒 3 次” [[一手文档]](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document-block/patch)。适合「做完了交一份报告」，不适合百格进度 [推断]。

## 9. 语音

- **电脑**：按住 Fn 说话，自动转成整理过的文字，要桌面端 “V7.72 及以上版本” [[一手文档]](https://www.feishu.cn/hc/zh-CN/articles/360039394633)。手机也能语音转文字再发 [同上]。
- **语音消息**：机器人只收到文件编号和时长，没有文字 [[一手文档]](https://open.feishu.cn/document/server-docs/im-v1/message-content-description/message_content)，得自己转写。所以最省事的是让人在客户端转成文字再发 [推断]。

## 10. 公司这一侧

- **发版审核**：改权限、功能、事件订阅，“都需要发布新的应用版本，并且通过企业管理员的审核后才能生效”；管理员可以给单个应用开免审 [[一手文档]](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review)。
- **哪些权限要管理员点头**：由企业自己划线，分「免审权限」和「需审核权限」[[一手文档]](https://open.feishu.cn/document/server-docs/application-scope/introduction)。
- **发消息**：“向同一用户发送消息的限频为 5 QPS”，同一个群里所有机器人合用 5 QPS；整个接口 “1000 次/分钟、50 次/秒” [[一手文档]](https://open.feishu.cn/document/server-docs/im-v1/message/create)。消息类接口 “暂时不支持提频” [[一手文档]](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control)。
- **长连接**（电脑主动连飞书收事件，不用公网地址）：“每个应用最多建立 50 个连接”；多个连接时只有 “其中随机一个” 收到消息，所以只让一个常驻程序去连；事件要在 “3 秒内处理完成” [[一手文档]](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case)。

## 11. 没找到

- 卡片里的视频、文件上传组件：查了组件总览、卡片结构两页。
- 卡片按钮的键盘操作：查了快捷键一览、按钮组件两页。
- 普通消息的逐条静音参数：查了发送、回复、常见问题三页。
- 一个人能有几张消息流卡片、几张之间怎么排序：查了第 3 节的四页。
- 网页应用自己弹系统通知：查了客户端接口总览。
- 免费版 2026 年 12 月的接口月上限：查了公告页，只写到 6 月。
- 任务智能体、思考过程消息的公开文档：查了文档索引、接口目录和三次站内搜索。

## 12. 待实测（按影响排）

1. 你公司的飞书开没开「AI 同事」，能不能连上本机的 Claude Code。先在飞书里搜一下有没有它。
2. 1.c 的百格卡：手机上折不折行，200 个元素怎么数，每秒改一次、连改一小时漏不漏。
3. 话题里发新卡片、改旧卡片，手机各响不响。feishu-cc 只测过单聊。
4. 消息流卡片：连发十张怎么排，`close_notify` 是否真的不响。
5. 任务里的智能体：状态、进度、任务记录在手机和电脑上长什么样。
6. 网页应用三件事：电脑上飞书标签页能不能稳定打开 `http://127.0.0.1` 的页面；网页能不能用浏览器自带的通知弹提醒；iPhone 上打开局域网网页，实时连接通不通、切后台再回来断不断。
7. 飞书文档的代码块里能不能划词评论。

## 13. 三堵墙

1. **卡片又小又笨。** 30 KB、200 个元素、表格一页 10 行、输入 1,000 字；没找到按钮的键位、逐行评论、视频和终端组件。**网页能拆掉这堵墙**：电脑上全拆；手机上大半能拆，前提是有 HTTPS 地址。
2. **响不响、排第几，由飞书说了算。** 改卡片不响；普通消息没找到静音开关；你的提醒和公司群挤在一个列表里。**网页按拆不掉算**：网页里可以有排好序的收件箱，但没找到让它自己弹提醒的办法（查了客户端接口总览，浏览器自带的通知没试），眼下还得靠机器人发消息叫你。能减轻的是飞书自带的三样：把助理那一行置顶、给公司群打标签后收起来、真急的才用加急。
3. **内容归公司，地址要公网。** 消息内容进公司的飞书，权限变更要过审，个人项目进不来。**网页只能拆一半**：内容可以留在自己电脑上，但出门用手机看，就要一个别人打不开的公网 HTTPS 地址，电脑也得醒着；而且应用和提醒仍在公司账号里。

**合起来的形状** [推断]：飞书管叫人、做决定、看小进度；一个本机网页管收件箱、对比图、代码改动和终端；两边用链接互跳。先测第 12 节的前三条和第 6 条，再定要不要动手。
