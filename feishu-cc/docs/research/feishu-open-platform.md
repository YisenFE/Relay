# 飞书开放平台能力与限制调研（用于把 Claude Code 会话桥接到飞书机器人）

> 调研日期：2026-12-05。全程只读：没有发飞书消息、没有建应用、没有改任何飞书配置，也没有运行 `lark-cli event consume`；本机只执行了只读命令和两个只读 GET 请求。
>
> 标签说明：
> - [已测试]：本机只读命令的实际输出。
> - [文档]：飞书开放平台文档、飞书或 aily 帮助中心原文，或 larksuite 官方 GitHub 组织下的 SDK、CLI、插件源码（官方一手代码按文档对待）。
> - [推断]：由上述材料推出、没有直接文字或代码支撑的结论。
> - 文档里找不到的写“未确认”，不猜。
>
> 出处约定：开放平台文档用 `https://open.feishu.cn/llms.txt` 索引给出的 Markdown 版地址（`https://open.feishu.cn/document/<路径>.md`，网页版去掉 `.md`）。源码一律写“仓库 + 文件路径 + 符号名”，不写行号，对应的提交如下：
>
> | 仓库 | 提交 |
> |---|---|
> | larksuite/oapi-sdk-go（官方 Go SDK） | `096eb92a220ce1a42a4c558887f2024a4889abf0` |
> | larksuite/oapi-sdk-python（官方 Python SDK） | `2bff3fbf434a9b6514fc882f7e4bc36ade355bcf` |
> | larksuite/node-sdk（官方 Node.js SDK） | `4f69725bfb011a793ea58cd9f2d0af680f9c8f5e` |
> | larksuite/oapi-sdk-java（官方 Java SDK） | `472fa94f4aaebc5e877705ff6ac9dc91d267a93d` |
> | larksuite/cli（lark-cli 源码） | `71f8b946f483575999994023b31453eddf8110e8` |
> | larksuite/openclaw-lark（飞书官方出品的 OpenClaw 飞书插件） | `dde0be3680d6fd5443cab426c8f4b3216266346a` |
> | larksuite/channel-sdk-node（官方“让智能体接入飞书消息”的 SDK） | `ecdec28389a96b2cf668766b6d110fb24c8610f5` |

## 0. 名词速查

| 名词 | 含义 |
|---|---|
| 自建应用 | 企业自建应用，企业成员在开发者后台创建、只在本企业内可用的应用；与上架应用市场的“商店应用”相对 |
| 应用机器人 / 自定义机器人 | 前者是应用开启“机器人能力”后的机器人，能收发消息；后者是群里用 webhook 地址推消息的简易机器人，不能收消息 |
| TAT / UAT | tenant_access_token（应用身份令牌，以应用或机器人身份调接口）/ user_access_token（用户身份令牌，代表某个用户调接口） |
| 长连接 | 官方 SDK 与开放平台之间的 WebSocket（全双工网络连接）通道，开放平台经它把事件和回调推给本地程序，本机不需要公网 IP |
| 事件 / 回调 | 事件是异步通知，处理失败会补推；回调是同步请求（如卡片按钮点击），必须立即返回结果，不补推 |
| 卡片 JSON 2.0 | 飞书卡片结构的第 2 版（`"schema": "2.0"`），支持流式更新、更多组件 |
| CardKit | 卡片实体接口组 `cardkit/v1`：先创建“卡片实体”拿到 card_id，再发送、再按组件局部或流式更新 |
| 话题 | thread，挂在某条消息下的子对话，ID 以 `omt_` 开头 |
| QPS | 每秒请求次数 |
| p2p | 单聊（用户与机器人一对一会话） |
| open_id / union_id / user_id | 同一用户在某个应用内 / 同一开发者主体下 / 本租户内的三种 ID |
| chat_id / message_id | 会话 ID（`oc_` 开头）/ 消息 ID（`om_` 开头） |
| 可用范围 | 自建应用对哪些成员可见、可用，在开发者后台的版本里配置 |
| aily | 飞书智能伙伴创建平台，飞书官方的智能体搭建平台；帮助中心现以“豆包工作伙伴”系列产品出现 |
| OpenClaw | 一个开源的个人 AI 智能体框架；飞书版叫“飞书 OpenClaw（妙搭）”，飞书官方为它出了飞书渠道插件 openclaw-lark |
| SDK / IM / lark-cli | 软件开发工具包 / 即时通讯（消息与群聊）/ 飞书官方命令行工具 |

## 1. 结论速览

| 能力 | 是否支持 | 关键限制（具体数字） | 出处 | 标签 |
|---|---|---|---|---|
| “智能体”作为开放平台的应用类型 / 能力 | 公开文档里没有；平台内部疑似存在，未确认 | 公开文档只列应用机器人、自定义机器人两类，aily 智能体落到飞书里也是一个应用机器人；但官方 SDK 用到未公开的应用原型 `PersonalAgent`，通讯录搜机器人的接口返回 `is_agent` 字段 | [机器人概述](https://open.feishu.cn/document/client-docs/bot-v3/bot-overview.md)、[aily 飞书渠道](https://aily.feishu.cn/hc/1u7kleqg/uv8vbhxz)、node-sdk 与 lark-cli 源码 | [文档] / 未确认 |
| 自托管程序作为 aily / 豆包工作伙伴的智能体后端 | 未确认 | 帮助中心称“开源的、三方的、企业自建的智能体都能接入”，但接入协议在官方文档中没找到 | [豆包工作伙伴欢迎页](https://aily.feishu.cn/hc/1u7kleqg/3d5z9ttt) | [文档] / 未确认 |
| 智能体专用的 IM 会话接口（新话题按钮、会话列表等） | 未找到 | aily 的 session/run 接口用于调用 aily 托管的智能体，方向相反 | [aily 创建会话](https://open.feishu.cn/document/aily-v1/aily_session/create.md) | [文档] / 未确认 |
| 长连接接收事件和回调 | 支持，仅自建应用 | 每应用最多 50 个连接；集群模式，每条消息只投给随机一个连接，不广播；3 秒内处理完且不抛异常 | [使用长连接接收事件](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case.md) | [文档] |
| 事件补推 | 支持 | 失败后按 15 秒、5 分钟、1 小时、6 小时重推，最多 4 次；至少投递一次，需去重 | [事件概述](https://open.feishu.cn/document/server-docs/event-subscription-guide/overview.md) | [文档] |
| 卡片交互回调 `card.action.trigger` | 支持长连接 | 3 秒内响应，不补推；响应可带 toast（轻提示）和 / 或新卡片 | [回调概述](https://open.feishu.cn/document/event-subscription-guide/callback-subscription/callback-overview.md)、[卡片回传交互](https://open.feishu.cn/document/feishu-cards/card-callback-communication.md) | [文档] |
| 延时更新卡片 | 支持 | token 有效 30 分钟、最多用 2 次；卡片 ≤30 KB；必须先响应回调 | [延时更新消息卡片](https://open.feishu.cn/document/server-docs/im-v1/message-card/delay-update-message-card.md) | [文档] |
| 发消息频率 | 有限制 | 同一用户 5 QPS；同一群内所有机器人共享 5 QPS；接口 1000 次/分钟、50 次/秒 | [发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create.md) | [文档] |
| 消息体大小 | 有限制 | 文本 ≤150 KB；卡片、富文本 ≤30 KB | 同上 | [文档] |
| 卡片元素数 | 有限制 | JSON 2.0 一张卡片的元素加组件 ≤200 个 | [创建卡片实体](https://open.feishu.cn/document/cardkit-v1/card/create.md) | [文档] |
| CardKit 流式文本（打字机效果） | 支持 | 实体有效 14 天、只能发送一次；流式模式开启 10 分钟后自动关闭；打字机默认 70 ms 一步、每步 1 字，客户端 7.23+ 可调；频率表述三处互相冲突（见 2.3） | [流式更新概述](https://open.feishu.cn/document/cardkit-v1/streaming-updates-openapi-overview.md) | [文档] |
| 更新已发送卡片（PATCH） | 支持 | 只能更新 14 天内的消息；单条消息 5 QPS；更新前后都要 `update_multi: true`（共享卡片开关） | [更新应用发送的消息卡片](https://open.feishu.cn/document/server-docs/im-v1/message-card/patch.md) | [文档] |
| 编辑已发送的文本 / 富文本 | 支持 | 每条最多编辑 20 次；可编辑时限由企业管理员设定（帮助中心称默认 24 小时）；帮助中心称编辑后显示“已编辑”、不再推送给接收方（接口编辑是否相同属推断） | [编辑消息](https://open.feishu.cn/document/server-docs/im-v1/message/update.md)、[帮助中心：编辑已发送消息](https://www.feishu.cn/hc/zh-CN/articles/219464343884) | [文档] |
| 卡片更新是否显示“已编辑”、是否触发手机推送 | 未确认 | 文档未说明，需写操作实测 | — | 未确认 |
| 卡片 Markdown | 大部分支持 | 围栏代码块可带语言、标题、列表、链接、图片（需先上传拿 image_key）；表格每个组件 ≤4 个、每表分页显示每页 5 行 | [富文本（Markdown）组件](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/rich-text.md) | [文档] |
| 富文本消息里的 `md` 标签 | 支持 | CommonMark 0.31（Markdown 标准规范）+ GFM（GitHub 风格 Markdown）常用语法；不支持 Setext 标题（用下划线标记的标题写法）、缩进代码块、raw HTML | [发送消息内容结构](https://open.feishu.cn/document/server-docs/im-v1/message-content-description/create_json.md) | [文档] |
| 卡片交互组件 | 支持 | 按钮、勾选器、单选 / 多选下拉、输入框（默认最长 1000 字）、表单容器；回调带点击者 open_id 和卡片所在 message_id、chat_id | [卡片回传交互](https://open.feishu.cn/document/feishu-cards/card-callback-communication.md) 等 | [文档] |
| 单聊里的话题 | 客户端支持 | 客户端 V5.19+ 可在单聊中为消息建话题；机器人用 `reply_in_thread` 以话题形式回复；机器人在单聊里这样做的实际效果未实测 | [帮助中心：使用话题回复](https://www.feishu.cn/hc/zh-CN/articles/423295624296)、[回复消息](https://open.feishu.cn/document/server-docs/im-v1/message/reply.md) | [文档] |
| 机器人建群 | 支持 | 每次最多拉 50 个用户、5 个机器人（群内机器人 ≤15）；uuid（调用方自定的请求去重字符串）去重窗口 10 小时；建群总数上限未找到 | [创建群](https://open.feishu.cn/document/server-docs/group/chat/create.md) | [文档] |
| 用接口建“话题群” | 否 | `chat_mode=topic`（群模式字段取值“话题群”）只能在客户端建；接口可建“话题形式群” | 同上 | [文档] |
| 解散群 / 归档群 | 解散支持；归档未发现接口 | 机器人须是群主，或是创建者并有 `im:chat:operate_as_owner` 权限 | [解散群](https://open.feishu.cn/document/server-docs/group/chat/delete.md) | [文档] |
| 加急（应用内 / 短信 / 电话） | 支持 | 只能加急机器人自己发的消息；用户未读加急 >200 条即失败（230023）；短信、电话加急消耗企业额度 | [加急概述](https://open.feishu.cn/document/im-v1/buzz-messages/buzz-overview.md) | [文档] |
| 应用消息流卡片 / 机器人单聊即时提醒 | 支持 | 消息流卡片 10 次/秒、客户端 V7.6+；即时提醒把机器人单聊置顶，每次 ≤50 个用户 | [消息流概述](https://open.feishu.cn/document/im-v2/overview.md) | [文档] |
| 会话置顶到侧栏（feed shortcut） | 只能以用户身份 | 每次 ≤10 个 chat_id；只开放会话类型；开放平台文档索引里没找到该接口 | lark-cli 源码 `shortcuts/im/im_feed_shortcut_create.go` | [文档] |
| 下载用户发来的图片 / 文件 | 支持 | 文件 <100 MB 可整包下，更大用 Range 分片、每片 ≤32 MB；图片 <100 MB 且不支持分片；不支持表情包 | [获取消息中的资源文件](https://open.feishu.cn/document/server-docs/im-v1/message/get-2.md) | [文档] |
| 语音转文字 | 支持（免费版不支持） | 文件识别 ≤60 秒 PCM（未压缩音频）；流式识别；租户 20 QPS / 20 路并发 | [语音文件识别](https://open.feishu.cn/document/server-docs/ai/speech_to_text-v1/file_recognize.md) | [文档] |
| 机器人自定义菜单 | 支持 | 仅单聊；可切换菜单 3×5（客户端 5.27+）、悬浮菜单 5×10（7.22+）；点击可推送 `application.bot.menu_v6` 事件 | [机器人自定义菜单](https://open.feishu.cn/document/client-docs/bot-v3/bot-customized-menu.md) | [文档] |
| 斜杠指令 | 文档称不支持；存在未入目录的接口 | IM 常见问题称机器人本身不支持 `/help`；lark-cli 却在调用 `/open-apis/application/v7/app_slash_commands`（源码注释“不在 API 目录和 SDK 中”）；用户触发后如何投递未确认 | [IM 常见问题](https://open.feishu.cn/document/server-docs/im-v1/faq.md)、lark-cli 源码 | [文档] / 未确认 |
| 群里收消息 | 默认只收 @机器人 | 收全部消息需 `im:message.group_msg`（敏感权限，需管理员审批） | [接收消息事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive.md) | [文档] |
| 本机 lark-cli | 官方工具 | larksuite/cli（MIT）；本机 v1.0.100，已绑定一个自建应用、机器人身份可用；`event consume` 走长连接，同一应用全局只允许一个事件总线 | 本机命令输出、lark-cli 源码 | [已测试] / [文档] |
| 应用发版审批 | 需要 | 改基本信息、权限、能力、事件订阅都要发新版本并经管理员审核；管理员可配置免审 | [自建应用发版审核指南](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review.md) | [文档] |
| 测试企业 | 支持 | 每个开发者最多 3 个、每个最多 100 名测试人员；测试版改动即时生效；与正式版是两套 App ID / Secret；固定为未认证基础版 | [测试企业和人员](https://open.feishu.cn/document/develop-process/test-and-release-app/testing-enterprise-and-personnel-functions.md) | [文档] |
| 每月 API 调用总量 | 基础免费版有上限 | 基线 10,000 次/月（2024-11-13 起）；文档现写“2026 年 6 月份限时 100 万次”；12 月的数值未确认；付费版未见上限说明 | [自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit.md) | [文档] / 未确认 |

## 2. 分题详述

### 2.1 问题 1：开放平台上的“智能体”到底指什么

**结论：公开文档里没有“智能体”这种应用类型或能力；但官方源码显示平台内部存在未公开的 `PersonalAgent` 应用原型和 `is_agent` 标记，它们意味着什么，未确认。** 飞书里叫“智能体”的东西是几款产品，接入飞书对话时用的都是应用机器人。没找到面向外部自托管后端的“智能体接入”协议。

1. 开放平台的机器人只分两类：应用机器人和自定义机器人 [文档]（[机器人概述](https://open.feishu.cn/document/client-docs/bot-v3/bot-overview.md)）。在 `llms.txt` 及各模块索引中，没有把“智能体”列为应用能力的文档 [推断]（基于对索引的检索，检索不到不等于不存在）。

2. 飞书里叫“智能体”的几类东西：
   - **aily / 豆包工作伙伴**：飞书托管的大模型智能体平台。选型指南（更新于 2026-10-12）列出三条产品线：专属工作伙伴（一人一个，1:1）、企业工作伙伴（一个智能体服务一群人，1:N）、飞书 OpenClaw（妙搭；“极致个性化的开源智能体框架”，用户自行管理密钥与凭证，渠道覆盖“飞书 + Discord + Telegram + Web 等”）[文档]（[选型指南](https://aily.feishu.cn/hc/1u7kleqg/7xmbj121)）。
   - **企业工作伙伴的飞书渠道**：每个智能体由系统“在创建智能体时自动生成并集成”一个飞书应用（App ID / App Secret）。在单聊、群聊里对话，“流式输出 + 思考过程可见，首条消息响应延迟 ≤ 2 秒”。扩大可用范围要到开放平台提交新版本，“部分企业可能涉及管理员审批”。普通群默认被 @ 才回复，回复方式可选引用回复、直接回复、建话题回复；“群内新增消息时回复”需要 `im:message.group_msg` 权限 [文档]（[通过飞书机器人与智能体对话](https://aily.feishu.cn/hc/1u7kleqg/uv8vbhxz)）。也就是说，aily 智能体在飞书里就是一个自建应用机器人 [推断]。
   - **aily 快捷指令**：相当于机器人菜单。只在机器人单聊中生效，客户端 7.22+，超过 5 个收进“更多”；aily 应用不要在开放平台改机器人菜单，否则会冲突 [文档]（[快捷指令](https://aily.feishu.cn/hc/1u7kleqg/jxgrvifl)）。
   - **任务智能体**：飞书任务里的“AI 智能体”。`task agent register_agent`（注册 / 注销 AI 智能体，返回所属应用的 app_id、app_name）、`update_agent_profile`（更新主页数据）、`agent_task_step_info append_task_steps`（写任务步骤），只能用机器人身份（TAT），权限 `task:task:write` 等，文档入口指向 API 调试台的 task v2 agent [已测试]（`lark-cli task agent --help`、`lark-cli schema task.agent.register_agent`）。这是任务域能力，与 IM 会话无关；`llms-tasks.txt` 索引里没有收录 [推断]。
   - **通讯录里的“智能体”**：`/open-apis/bot/v4/bot/search` 搜索机器人时返回 `is_agent` 布尔字段 [文档]（lark-cli `shortcuts/contact/contact_search_bot.go` 常量 `botSearchURL`、结构体字段 `IsAgent`）。该接口不在开放平台 API 目录中；`is_agent` 由什么决定：未确认。
   - **“PersonalAgent”应用原型**：官方 Node SDK 的扫码注册流程 `registerApp` 调用 `POST https://<域名>/oauth/v1/app/registration`，参数 `archetype: 'PersonalAgent'`、`auth_method: 'client_secret'`，按 RFC 8628 设备码流程轮询，用户扫码“创建 / 授权应用”后返回 `client_id`、`client_secret`；还能预填权限、事件（如 `im.message.receive_v1`）、回调（如 `card.action.trigger`），这部分“需要平台灰度开启”[文档]（node-sdk `scene/registration/index.ts` 函数 `begin`、`scene/registration/types.ts` 接口 `AppAddons`；channel-sdk-node `src/registration.ts` 转导出）。这个原型在开放平台文档中没有出现；它和普通自建应用在能力、审批上有何区别：未确认。

3. **智能体比普通自建应用机器人多什么？** 文档里没有只给智能体用的流式、思考过程、工具调用展示组件：
   - 流式输出、思考过程、工具调用展示：官方 OpenClaw 插件用 CardKit 流式卡片自己渲染“Thinking / Generating / Complete”状态、推理文本和工具调用轨迹 [文档]（openclaw-lark `README.md`；`src/card/streaming-card-controller.ts` 类 `StreamingCardController`；`src/card/tool-use-display.ts`）。
   - “正在输入”：没有一等接口。插件给用户消息加一个 `Typing` 表情回复来模拟，处理完再删掉；文件头注释原文为 “Feishu does not expose a first-class ‘typing indicator’ API” [文档]（openclaw-lark `src/messaging/outbound/typing.ts` 函数 `addTypingIndicator`）。
   - 由此推断：上述体验普通自建应用机器人加 CardKit 就能做到，没有只对“智能体”开放的原生打字机或思考 UI [推断]。
   - 其他可用于“AI 对话”体验、但同样对普通应用开放的能力 [文档]：
     - 单聊“新会话”分割线：系统消息 `msg_type: "system"`，`type: divider`，文案可设为“新会话”。只在机器人与用户的单聊中生效，需 `im:message:send_sys_msg` 权限，客户端 V7.20+（[发送消息内容结构](https://open.feishu.cn/document/server-docs/im-v1/message-content-description/create_json.md)）。
     - 跟随气泡：给单聊里机器人发的最新一条消息挂 1–3 个快捷回复（[push_follow_up](https://open.feishu.cn/document/im-v1/message/push_follow_up.md)）。
     - 悬浮菜单（见 2.8）。
     - 用户进入机器人单聊事件 `im.chat.access_event.bot_p2p_chat_entered_v1`（[文档](https://open.feishu.cn/document/group/chat-member/event/bot_p2p_chat_entered.md)）。
   - “新话题”按钮、侧边栏入口：开放平台文档中没找到，未确认。

4. **外部自托管程序能不能当智能体的后端？**
   - aily 的 OpenAPI 渠道是“调用 aily 智能体”：发起会话、`session_id` 多轮、异步轮询或 `stream=true`（服务端推送事件流，SSE），权限 `aily:agent_chat:write` 等，只能调用本租户内的智能体 [文档]（[通过 Open API 调用智能体](https://aily.feishu.cn/hc/1u7kleqg/t973w36g)；开放平台 [aily 会话](https://open.feishu.cn/document/aily-v1/aily_session/create.md)、[运行](https://open.feishu.cn/document/aily-v1/aily_session-run/create.md)、[取消运行](https://open.feishu.cn/document/aily-v1/aily_session-run/cancel.md) 均标“Custom App”，即仅自建应用可调）。方向是外部程序 → aily，不是 aily → 外部后端。
   - 豆包工作伙伴常见问题：“开源的、三方的、企业自建的智能体都能接入”；豆包工作伙伴“主体跑在云端”，需要本地文件或内网时“通过飞书客户端在用户授权范围内直达本机执行”[文档]（[欢迎页](https://aily.feishu.cn/hc/1u7kleqg/3d5z9ttt)，更新于 2026-10-12）。但 aily 开发者手册的目录只有 OpenAPI 接入、Web SDK、知识空间 API 等调用方向的内容（[开发者手册](https://aily.feishu.cn/hc/8qluoxsa_cvg9t9pe)），没找到三方智能体的接入协议 → **未确认**。
   - aily 的“调用其他智能体”只支持在企业工作伙伴之间做父子调用，“不支持智能伙伴或飞书Openclaw智能体”[文档]（[调用其他智能体完成任务](https://aily.feishu.cn/hc/1u7kleqg/anyclaw)）。
   - 官方给的自托管路径是“应用机器人 + 长连接（或 webhook）”：openclaw-lark 由飞书开放平台团队维护（MIT），把本地运行的 OpenClaw 智能体接到飞书，README 建议把机器人当私人助手用、不要拉进群 [文档]（openclaw-lark `README.md`）。channel-sdk-node 的定位是“让智能体和外部服务接入飞书消息系统”，封装了长连接、消息归一化、流式打字机卡片、卡片回调 [文档]（channel-sdk-node `README.md`）。openclaw-lark 的配置项是应用的 `appId` / `appSecret`，连接方式可选 `websocket`（长连接）或 `webhook` [文档]（openclaw-lark `src/core/config-schema.ts` 中的 `appId`、`appSecret`、`ConnectionModeEnum`）。channel-sdk-node 既可用已有应用的凭证，也可用 `registerApp` 扫码新建 `PersonalAgent` 原型的应用；后者与普通自建应用的差别未确认（见本节第 2 点）。

5. **智能体会话相关的 IM 接口**：没找到专门的“智能体会话”IM 接口（新建话题按钮、会话列表、侧栏入口）→ 未确认。aily 的 session / message / run 接口只作用于 aily 托管的智能体 [文档]。

### 2.2 问题 2：长连接收事件和回调

**订阅方式本身** [文档]（[使用长连接接收事件](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case.md)、[使用长连接接收回调](https://open.feishu.cn/document/event-subscription-guide/callback-subscription/step-1-choose-a-subscription-mode/configure-callback-request-address.md)）：
- “长连接模式仅支持企业自建应用”。商店应用只能用公网地址接收。
- “每个应用最多建立 50 个连接（在配置长连接时，每初始化一个 client 就是一个连接）”。
- “消息推送为集群模式，不支持广播，即如果同一应用部署了多个客户端（client），那么只有其中随机一个客户端会收到消息”。
- “接收到消息后，需要在 3 秒内处理完成且不抛出异常，否则会触发超时重推机制”。
- 在开发者后台保存“长连接”订阅方式时，本地必须已有一个在线的长连接客户端，否则保存不了。
- 旧版回调“消息卡片回传交互（旧）”不支持长连接，新版 `card.action.trigger` 支持。

**事件的投递与重推** [文档]（[事件概述](https://open.feishu.cn/document/server-docs/event-subscription-guide/overview.md)）：
- 推送失败后“以 15秒、5分钟、1小时、6小时 的间隔重新推送事件，最多重试 4 次”。
- 链路“采取至少发送一次的策略”，可能重复。`im.message.receive_v1` 文档建议用 `message_id` 去重（[接收消息](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive.md)）；发消息接口的 `uuid` 去重窗口为 1 小时（[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create.md)）。

**回调的规则** [文档]（[回调概述](https://open.feishu.cn/document/event-subscription-guide/callback-subscription/callback-overview.md)、[接收回调](https://open.feishu.cn/document/event-subscription-guide/callback-subscription/receive-and-handle-callbacks.md)）：
- 需要“在 3 秒内响应回调”。
- “回调是同步操作，不提供补推机制”，超时则客户端展示报错。

**`card.action.trigger` 的结构与响应** [文档]（[卡片回传交互](https://open.feishu.cn/document/feishu-cards/card-callback-communication.md)）：
- 请求里有：
  - `event.operator.{open_id, union_id, user_id}`；
  - `event.action.{tag, value, form_value, name, option(s)}`；
  - `event.context.{open_message_id, open_chat_id}`；
  - `event.host`（`im_message` 聊天消息或 `im_top_notice` 群置顶）。
- 文档列出的回调字段里没有任何 thread 字段（全文检索“thread”无结果）。要知道卡片属于哪个话题，得用 message_id 另行查询 [推断]。
- 响应体可以是 `{}`，也可以是：
  - `toast: {type: info|success|error|warning, content, i18n}`，轻提示；
  - `card: {type: raw|template, data}`，原地替换卡片。
  - 两者可同时返回。不能返回 HTTP 3xx。
- 延时更新：3 秒内来不及更新时，用回调里的 `token` 调 `POST /open-apis/interactive/v1/card/update`。规则：“token 有效期为 30 分钟……同一个 token 只能使用 2 次”；卡片 ≤30 KB；“必须在响应回调之后进行”（[延时更新消息卡片](https://open.feishu.cn/document/server-docs/im-v1/message-card/delay-update-message-card.md)）。
- 卡片流式模式开启期间，服务端收到回调后“将无法立即更新卡片”（见 2.3）。

**逐个事件能否走长连接**：
- 文档只给出通用规则：长连接是一种订阅方式，适用于应用订阅的事件；点名的例外只有旧版卡片回调 [文档]。各事件页面上的“推送方式”链接是通用模板，不能当作逐事件声明 [推断]。
- 官方 Go SDK 的事件分发器为下列事件都提供了类型化处理函数 [文档]（oapi-sdk-go `event/dispatcher/im_v1_event_dispatch.go`、`application_v6_event_dispatch.go`、`callback_dispatch.go`）：

  | 事件 | Go SDK 处理函数 |
  |---|---|
  | `im.message.receive_v1` | `OnP2MessageReceiveV1` |
  | `card.action.trigger`（回调） | `OnP2CardActionTrigger` |
  | `application.bot.menu_v6` | `OnP2BotMenuV6` |
  | `im.chat.access_event.bot_p2p_chat_entered_v1` | `OnP2ChatAccessEventBotP2pChatEnteredV1` |
  | `im.message.reaction.created_v1` / `deleted_v1` | `OnP2MessageReactionCreatedV1` / `OnP2MessageReactionDeletedV1` |
  | `im.message.recalled_v1`（撤回） | `OnP2MessageRecalledV1` |
  | `im.message.message_read_v1`（已读） | `OnP2MessageReadV1` |
  | 机器人进群 / 被移出、群解散、群配置更新 | `OnP2ChatMemberBotAddedV1`、`OnP2ChatMemberBotDeletedV1`、`OnP2ChatDisbandedV1`、`OnP2ChatUpdatedV1` |

- Go 长连接客户端把所有 `event` 类型的帧交给同一个分发器 [文档]。因此上表事件都能经长连接收到 [推断]，没有逐个实测。
- 本机 `lark-cli event list` 的目录共 26 个 [已测试]：
  - 包含 `im.message.receive_v1`、`card.action.trigger`（标为 callback 类型）、`application.bot.menu_v6`、reaction created / deleted、`message_read_v1`、机器人进出群、群解散、群更新；
  - 不包含 `bot_p2p_chat_entered_v1` 和 `im.message.recalled_v1`。
  - 这只说明 lark-cli 没收录这两个事件，不代表平台不支持 [推断]。

**官方 SDK 的长连接实现**（源码，均为 [文档]）：
- 共同流程：
  - 先向 `/callback/ws/endpoint` 申请 WebSocket 地址；
  - 帧用 protobuf（二进制序列化格式）编码，帧头 `type` 区分 `event` / `card` / `ping` / `pong`，大消息按 `sum` / `seq` 分片；
  - 处理完回一个响应帧（成功 `{"code":200}`，处理函数报错则 500），帧头带处理耗时 `biz_rt`（毫秒）；
  - 服务端可在 pong 里下发 `ClientConfig`，覆盖客户端的心跳和重连参数。
  - 依据：oapi-sdk-go `ws/const.go`（`GenEndpointUri`、`MessageTypeEvent` 等常量）、`ws/client_message.go` 方法 `(*Client).handleDataFrame` 与 `(*Client).writeEventResponse`。
- 错误码常量：`ExceedConnLimit = 1000040350`（超出连接数上限）、`AuthFailed = 514`、`Forbidden = 403`（oapi-sdk-go `ws/const.go`）。

| SDK | 默认心跳与重连 | 回调经长连接 | 没注册处理函数时 |
|---|---|---|---|
| Go | ping 每 120 秒；自动重连、次数不限、间隔 120 秒，首次重连前随机等待 ≤30 秒；`pongWait = 2×pingInterval + 5 秒`（`ws/client.go` 函数 `NewClient` 的默认值、`ws/client_session.go` 常量 `pongGracePeriod`） | 支持。回调处理函数的返回值被序列化写回响应帧的 `Data`，所以 toast 和卡片能同步返回（`(*Client).writeEventResponse`、`event/dispatcher/dispatcher.go` 方法 `(*EventDispatcher).Do`） | 返回 `NotFoundEventHandlerErr`，响应 500 |
| Python | 同 Go：首次重连前随机等待 ≤30 秒、次数不限、间隔 120 秒，ping 每 120 秒（`lark_oapi/ws/client.py`） | `card` 类型帧直接丢弃（`_handle_data_frame` 中 `elif message_type == MessageType.CARD: return`）；新版回调以 `event` 帧到达并经分发器处理 [推断] | 抛 `EventException("processor not found, type: ...")`（`dispatcher_handler.py`） |
| Node.js | 未逐项核对 | 非 `event` 帧直接 return（`ws-client/index.ts` 方法 `handleEventData`）；启动日志写明长连接“only available in self-build & Feishu app” | 打 warn 日志并返回字符串 `no ${type} event handle`（`dispatcher/event.ts`），即按成功应答 [推断] |
| Java | 同 Go；处理线程池为 CPU 核数×2+1（`com/lark/oapi/ws/Client.java`） | `handleDataFrame` 中 `case CARD: return;` | 未核对 |

- 三份 SDK 指南（[Go](https://open.feishu.cn/document/server-side-sdk/golang-sdk-guide/handle-callback.md)、[Python](https://open.feishu.cn/document/server-side-sdk/python--sdk/handle-callbacks.md)、[Node.js](https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/handling-callbacks.md)）都写明可以用长连接接收回调，并给出 `card.action.trigger` 示例 [文档]。
- 处理函数报错得到 500。按“不抛异常才算成功”的规则，事件会被重推 [推断]。

**在线连接数可查**：
- `GET /open-apis/event/v1/connection` 返回 `data.online_instance_cnt`。lark-cli 用它做启动前检查 [文档]（lark-cli `internal/event/consume/remote_preflight.go` 函数 `CheckRemoteConnections`）。
- 本机绑定应用当前为 `{"online_instance_cnt": 0}` [已测试]。
- 一个连接都不在线时事件怎么处理（按重推规则补推，还是丢弃）：未确认。

### 2.3 问题 3：发送、更新消息与流式卡片（决定“无损”的上限）

**消息类型** [文档]（[发送消息内容结构](https://open.feishu.cn/document/server-docs/im-v1/message-content-description/create_json.md)）：
- 文本 `text`、富文本 `post`、图片 `image`、卡片 `interactive`；
- 群名片 `share_chat`、个人名片 `share_user`；
- 语音 `audio`、视频 `media`、文件 `file`、表情包 `sticker`；
- 系统消息 `system`（仅单聊的分割线）。

**富文本的 `md` 标签** [文档]（同上）：
- 支持 CommonMark 0.31 + GFM 常用语法：表格、任务列表、删除线、自动链接、脚注（可展示，不能点击跳转）、围栏代码块（可指定语言）、ATX 标题 `#`–`######`，以及 `<at>` 和 `![alt](img_key)` 扩展。
- 不支持 Setext 标题、缩进代码块、raw HTML、邮箱自动链接；表格不能嵌套，表格内不能放图片。
- `md` 标签独占段落。读取时请优先读 `content_v2` 字段，旧 `content` 字段会把表格、列表等降级为纯文本。
- 富文本属于可编辑类型（见下文“编辑”）[文档]。

**大小与频率** [文档]（[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create.md)、[频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control.md)）：
- 文本消息请求体 ≤150 KB；卡片和富文本 ≤30 KB；用卡片模板时，模板数据也计入大小。
- “向同一用户发送消息的限频为 5 QPS、向同一群组发送消息的限频为群内机器人共享 5 QPS”。
- 发送接口本身 1000 次/分钟、50 次/秒。
- 超限返回 HTTP 429 和错误码 `99991400`，响应头 `x-ogw-ratelimit-reset` 给出恢复秒数。

**卡片 JSON 2.0** [文档]（[卡片 JSON 2.0 结构](https://open.feishu.cn/document/feishu-cards/card-json-v2-structure.md)、[创建卡片实体](https://open.feishu.cn/document/cardkit-v1/card/create.md)）：
- 需要飞书客户端 7.20+。
- 2.0 卡片可交互、可更新的期限为 14 天。
- “一张卡片最多支持 200 个元素……或组件”。

**卡片里的 Markdown**（富文本组件 `tag: markdown`）[文档]（[富文本（Markdown）组件](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/rich-text.md)）：
- 支持除 HTML 块之外的 CommonMark 语法。
- 围栏代码块可指定语言，文档列出约 70 种。
- 标题 h1–h6；列表用 4 个空格缩进表示嵌套。
- 链接只支持 http / https。
- 图片写成 `![悬浮文字](image_key)`，必须先上传图片拿 key，不能直接用外链 URL。
- 表格：每个组件最多 4 个，每表分页显示、每页 5 行数据，不能设列宽。
- 额外标签：`<at>` `<person>` `<text_tag>` `<font>` `<link>` `<local_datetime>` `<number_tag>` `<audio>` `<br>` `<hr>` `<raw>`。
- `*` `~` `>` `<` `#` 等字符要按文档表格转义。
- 官方 OpenClaw 插件的经验上限与文档有出入：插件把每张卡片的表格数限制为 3，注释写“4+ 张触发 230099/11310（2026-03 实测）”[文档]（openclaw-lark `src/card/card-error.ts` 常量 `FEISHU_CARD_TABLE_LIMIT`）。两处说法冲突，以实测为准。

**CardKit 流式更新**（打字机效果）[文档]（[流式更新概述](https://open.feishu.cn/document/cardkit-v1/streaming-updates-openapi-overview.md)、[创建卡片实体](https://open.feishu.cn/document/cardkit-v1/card/create.md)、[流式更新文本](https://open.feishu.cn/document/cardkit-v1/card-element/content.md)、[更新卡片配置](https://open.feishu.cn/document/cardkit-v1/card/settings.md)）：
- 流程：
  1. `POST /open-apis/cardkit/v1/cards` 用 JSON 2.0 创建实体，`config.streaming_mode: true`（流式模式开关）；
  2. 以 `{"type":"card","data":{"card_id":"..."}}` 作为卡片内容发送消息；
  3. 反复调用 `PUT /open-apis/cardkit/v1/cards/:card_id/elements/:element_id/content`。每次传该组件的全量文本（1–100000 字符），客户端自动比对差异并以打字机效果显示增量。每次带严格递增的 `sequence`；
  4. 结束时用 `PATCH /open-apis/cardkit/v1/cards/:card_id/settings` 把 `streaming_mode` 设为 false。
- 实体限制：“卡片实体的有效期为 14 天”；“一个卡片实体，仅支持发送一次”；不能设为独享卡片（`update_multi` 必须为 true）。
- 体积：流式文本接口单次可传 100000 字符，但卡片整体仍受 30 KB 限制。CardKit 各接口都列有错误码 200860“卡片体积超限。请将卡片大小控制在 30KB 以内”（[流式更新文本](https://open.feishu.cn/document/cardkit-v1/card-element/content.md) 等）。
- 打字机参数 `streaming_config`：
  - `print_frequency_ms` 默认 70 ms，`print_step` 默认 1，`print_strategy` 为 `fast` 或 `delay`；
  - 客户端 7.20–7.22 只能用默认值，7.23+ 才能自定义；
  - 流式期间，客户端消息列表预览默认显示“[生成中...]”，可用卡片摘要自定义。
- 时长：“流式更新模式将在距上次开启 10 分钟后自动关闭”。
- 与交互的冲突：
  - 流式模式开启期间，“在用户交互卡片时，当服务端收到卡片的回调请求后，将无法立即更新卡片”（错误码 200810）；
  - 需要先关闭流式模式，再用组件接口更新。
- 流式卡片不能转发。
- 频率，文档有三种表述，未能调和：
  1. “对于单个卡片实体，使用卡片和组件级 OpenAPI 操作卡片的频率上限为 10 次/秒”；
  2. 流式模式下调用卡片和组件接口“不会触发接口的频率限制（QPS）”；
  3. 流式文本接口页标注“1000 次/分钟、50 次/秒”。
- 官方插件的实际节流 [文档]（openclaw-lark `src/card/reply-dispatcher-types.ts` 常量 `THROTTLE_CONSTANTS`）：
  - CardKit 文本流式更新间隔 100 ms；
  - 改用消息 PATCH 更新卡片时间隔 1500 ms，注释写 PATCH 有“strict rate limits (code 230020)”；
  - 遇到 230020 时跳过这一帧（`src/card/streaming-card-controller.ts`）。

**更新已发送的卡片（PATCH）** [文档]（[更新应用发送的消息卡片](https://open.feishu.cn/document/server-docs/im-v1/message-card/patch.md)）：
- `PATCH /open-apis/im/v1/messages/:message_id`；
- “仅支持更新 14 天内发送的消息”；“单条消息更新频控为 5 QPS”；
- 更新前后都要声明 `"update_multi": true`（共享卡片，所有接收者看到同一份）；
- 不支持更新批量发送的消息。

**编辑已发送的文本 / 富文本** [文档]：
- 接口 `PUT /open-apis/im/v1/messages/:message_id` 只支持 `text` 和 `post` 两种类型，规则：
  - “一条消息最多可编辑 20 次”；
  - 只能编辑自己发送的消息；
  - 已撤回、已删除、超出可编辑时间的消息不能编辑；可编辑时间“由企业管理员设定”。
  - 出处：[编辑消息](https://open.feishu.cn/document/server-docs/im-v1/message/update.md)。
- 帮助中心（描述的是用户在客户端编辑消息）：
  - “单条消息最多可编辑 20 次”；“默认允许编辑时间为消息发送后 24 小时内”，管理员可在管理后台修改；
  - “编辑后的消息右侧会显示 已编辑 字样。重新编辑的消息不会再次推送给接收方，不影响消息发送顺序”。
  - 机器人经接口编辑时同样显示“已编辑”、同样不推送 [推断]（接口文档没写）。
  - 出处：[编辑已发送消息](https://www.feishu.cn/hc/zh-CN/articles/219464343884)。
- 卡片（PATCH 或流式）更新后是否显示“已编辑”、是否触发推送：文档没写，未确认。

**租户的每月 API 调用量** [文档]（[自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit.md)）：
- 适用范围：只针对飞书基础免费版，“单租户下所有企业自建应用的 API 调用总量”共用一个月度上限，每月 1 号刷新。
- 数值：
  - 2024-11-13 起为 10,000 次/月；
  - 文档当前写“2026 年 6 月份限时 100 万次”；
  - 现在（2026 年 12 月）适用哪个数：未确认。
- 超限后计入调用量的接口返回 `99991403`。
- 不计入的接口：认证及授权、事件订阅、通讯录、AI 能力、Aily 等业务；返回 4xx / 5xx 的调用、自定义机器人 webhook 也不计入。
- 发消息、改卡片、CardKit 流式更新不在豁免名单里，会计入 [推断]。
- 付费版是否有上限，文档没写，未确认。

### 2.4 问题 4：交互输入（批权限、答选择题）

**可用组件**（卡片 JSON 2.0）[文档]：
- 按钮：需在 `behaviors` 里配 `callback` 才回调（[按钮](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/interactive-components/button.md)）。
- 勾选器 `checker`（[勾选器](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/interactive-components/checker.md)）。
- 单选下拉 `select_static`、多选下拉 `multi_select_static`（[单选](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/interactive-components/single-select-dropdown-menu.md)、[多选](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/interactive-components/multi-select-dropdown-menu.md)）。
- 输入框 `input`：`max_length` 默认 1000（[输入框](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/interactive-components/input.md)）。
- 表单容器 `form`：容器内组件的值暂存在客户端，点提交按钮时经 `action.form_value` 一次性回传（[表单容器](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/containers/form-container.md)）。
- 交互容器 `interactive_container`（[交互容器](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/containers/interactive-container.md)）。

**回调怎么认人、认消息** [文档]（[卡片回传交互](https://open.feishu.cn/document/feishu-cards/card-callback-communication.md)）：
- 点击者：`operator.open_id` / `union_id` / `user_id`。
- 卡片所在的消息和会话：`context.open_message_id`、`context.open_chat_id`。
- 点了哪个控件：`action.tag`、按钮上自定义的 `action.value`、组件的 `name`；表单提交时看 `form_value`。

**批权限（允许 / 拒绝 / 总是允许）**：
- 没有专门的“审批”组件。用几个按钮，各自的 `value` 里带上请求 ID 和选择，就能区分 [推断]。
- 官方 OpenClaw 插件就有“敏感操作的确认按钮”[文档]（openclaw-lark `README.md`）。

**答选择题（单选 / 多选 + 自由文本）**：
- 用表单容器装单选或多选下拉（或勾选器）加输入框，提交时一次性拿到全部值 [推断]。
- 官方插件的 `ask_user_question` 工具就是这样做的。源码注释：
  - 用表单统一回传，是为了“避免独立回调导致的 loading 闪烁”；
  - 按钮的 `value` 缺失时直接报 200340，回调不会发到服务端；
  - 待答问题 5 分钟后过期，过期就把卡片改成“已过期”状态，这是插件自定的时长。
  - 出处：[文档]（openclaw-lark `src/tools/ask-user-question.ts`）。

**相关时限与陷阱**：
- 回调 3 秒内必须响应；超过 3 秒只能用延时更新（token 30 分钟、2 次）[文档]。
- 2.0 卡片的交互期限是 14 天 [文档]。
- 流式模式开启中的卡片，收到回调后不能立即更新 [文档]。
- 群里的共享卡片谁都能点，需要自己校验 `operator` 是不是有权操作的人 [推断]。
- channel-sdk-node 的 README 专门提醒：
  - 如果消息处理函数要等一次卡片点击（例如“智能体回合请求工具审批”），而卡片回调和消息排在同一个串行队列里，就会死锁，要给卡片回调单独一条队列（`cardActions: 'separate'`）；
  - 多实例部署时，审批结果要按“先到先得”幂等落定。
  - 出处：[文档]（channel-sdk-node `README.md` 中 “Card action callback responses” 一节）。

### 2.5 问题 5：会话与飞书容器的映射

**(a) 机器人单聊里每个会话一个话题**：
- 单聊支持话题：
  - 帮助中心：“你可以在对话群或单聊会话中为某条消息创建话题并回复”；
  - 客户端需 V5.19+，会话内查看话题列表需 V5.30+。
  - 出处：[文档]（[使用话题回复](https://www.feishu.cn/hc/zh-CN/articles/423295624296)）。
- 机器人能自己开话题：回复消息接口 `POST /open-apis/im/v1/messages/:message_id/reply` 的 `reply_in_thread: true` 表示以话题形式回复 [文档]（[回复消息](https://open.feishu.cn/document/server-docs/im-v1/message/reply.md)、[话题概述](https://open.feishu.cn/document/im-v1/message/thread-introduction.md)）。回复单聊消息时，用户必须在机器人的可用范围内 [文档]。
- 回复接口文档的相关细节 [文档]（[回复消息](https://open.feishu.cn/document/server-docs/im-v1/message/reply.md)）：
  - “如果要回复的消息已经是话题形式的消息，则默认以话题形式进行回复”；
  - 错误码 230071“该消息所属的群聊不支持以话题形式回复”、230072“已聚合的消息不支持以话题形式回复”；
  - 文档没有提到单聊不能以话题形式回复。
- 机器人在单聊里用 `reply_in_thread` 的实际效果（会不会被拒、用户端如何显示）：未实测，未确认。
- 事件带话题信息：`im.message.receive_v1` 的 `message` 里有 `root_id`、`parent_id`、`thread_id` [文档]（[接收消息](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive.md)）。卡片回调里没有 thread_id（见 2.2）。
- 单聊里可以发“新会话”分割线系统消息（见 2.1）[文档]。

**(b) 每个会话一个群** [文档]：
- 建群 `POST /open-apis/im/v1/chats`：
  - “最多同时邀请 50 个用户”；“最多同时邀请 5 个机器人，且邀请后群组中机器人数量不能超过 15 个”；
  - 调用接口的机器人自动入群；可指定群主；
  - “持有相同 uuid + owner_id（若有）的请求 10 小时内只可成功创建 1 个群聊”；
  - 限流时返回 232019。
  - 出处：[创建群](https://open.feishu.cn/document/server-docs/group/chat/create.md)。
- 拉人入群：对同一个群并发调用可能返回 232019，“建议你串行调用”（[将用户或机器人拉入群聊](https://open.feishu.cn/document/server-docs/group/chat-member/create.md)）。
- 改群名、群配置：[更新群信息](https://open.feishu.cn/document/server-docs/group/chat/update-2.md)。
- 解散群 `DELETE /open-apis/im/v1/chats/:chat_id`：以应用身份解散时，机器人要么是群主，要么是群的创建者且应用有 `im:chat:operate_as_owner` 权限（[解散群](https://open.feishu.cn/document/server-docs/group/chat/delete.md)）。
- 归档群：在下载的群组文档和索引中没发现归档接口，未确认，不等于不支持。
- 一个机器人最多能建多少个群：文档中没找到，未确认。
- 群里收消息 [文档]（[接收消息](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive.md)）：
  - 默认只收到 @机器人的消息，需 `im:message.group_at_msg:readonly` 等权限；
  - 收群里全部消息要 `im:message.group_msg`，aily 文档称这是“较敏感的权限，需要管理员审批”。
  - 即使是“只有我和机器人”的群，不 @ 也收不到，除非申请该权限 [推断]。

**(c) 话题群里每个会话一个话题** [文档]（[创建群](https://open.feishu.cn/document/server-docs/group/chat/create.md)）：
- `chat_mode=topic`（话题群）不能用接口创建，只能在客户端建。
- 接口能建的是“话题形式群”：`chat_mode=group` 加 `group_message_type=thread`，群里的消息以话题形式组织。
- 机器人在话题群里收消息，同样受上面的 @ 规则约束。

### 2.6 问题 6：空闲提醒与引起注意

**加急**（buzz，让消息以强提醒弹出，可选应用内、短信、电话三种）[文档]（[加急概述](https://open.feishu.cn/document/im-v1/buzz-messages/buzz-overview.md)、[应用内加急](https://open.feishu.cn/document/server-docs/im-v1/buzz-messages/urgent_app.md)、[短信加急](https://open.feishu.cn/document/server-docs/im-v1/buzz-messages/urgent_sms.md)、[电话加急](https://open.feishu.cn/document/server-docs/im-v1/buzz-messages/urgent_phone.md)）：
- 接口与权限：

  | 方式 | 接口 | 权限 |
  |---|---|---|
  | 应用内 | `PATCH /open-apis/im/v1/messages/:message_id/urgent_app` | `im:message.urgent` |
  | 短信 | `PATCH /open-apis/im/v1/messages/:message_id/urgent_sms` | `im:message.urgent:sms` |
  | 电话 | `PATCH /open-apis/im/v1/messages/:message_id/urgent_phone` | `im:message.urgent:phone` |

- 每次可指定一批用户（`user_id_list`，上限 200）。
- 只能加急机器人自己发的消息；机器人必须在会话里；群里还受群设置“谁可以加急”约束。
- “加急用户的未读加急总数不能超过 200 条”，超过返回 230023。用户必须在会话内读掉加急消息，“点掉终端弹出的加急提醒弹框不会视为已读”。
- 短信、电话加急消耗企业的加急额度。额度“与你所使用的飞书版本有关”，不足时管理员可购买扩容包 [文档]（[帮助中心：使用加急功能](https://www.feishu.cn/hc/zh-CN/articles/360024757913)）。

**应用消息流卡片与即时提醒** [文档]（[消息流概述](https://open.feishu.cn/document/im-v2/overview.md)、[创建应用消息流卡片](https://open.feishu.cn/document/im-v2/app_feed_card/create.md)、[机器人单聊即时提醒](https://open.feishu.cn/document/im-v2/groups-bots/bot_time_sentive.md)、[即时提醒](https://open.feishu.cn/document/im-v2/groups-bots/patch.md)）：
- 应用消息流卡片：在用户的消息列表里插一张应用自己的卡片，标题 ≤60 字符、预览 ≤120 字符、最多展示 2 个按钮，可选关闭通知、可设移动端语音播报文本；接口 10 次/秒；客户端 V7.6+。
- 机器人单聊即时提醒：`PATCH /open-apis/im/v2/feed_cards/bot_time_sentive`，把机器人单聊置顶标为即时提醒（`time_sensitive`），每次 ≤50 个用户。
- 群也能设即时提醒。

**会话置顶到侧栏（feed shortcut）**：
- `POST /open-apis/im/v2/feed_shortcuts`，只能用用户身份，机器人身份被服务端拒绝；
- 只开放会话（CHAT）类型，每次 ≤10 个 chat_id，权限 `im:feed.shortcut:write`；
- 另有对应的列出、移除命令。
- 出处：[文档]（lark-cli `shortcuts/im/im_feed_shortcut_create.go`：变量 `ImFeedShortcutCreate` 的 `AuthTypes: []string{"user"}`、描述“user-only; batch up to 10 chat IDs per call”，注释“Currently only CHAT-type shortcuts are exposed by the OpenAPI gateway”）。同仓库的参考文档 `skills/lark-im/references/lark-im-feed-shortcut-create.md` 还写“bot identity is not allowed by the server”。开放平台文档索引里没找到该接口的官方页面。

**推送行为**：
- 用户把会话设为免打扰并“移入折叠的会话”后，没有消息通知，但“如果折叠的会话中有 @ 你或者对你加急的消息，你仍会收到消息通知”[文档]（[帮助中心：折叠的会话](https://www.feishu.cn/hc/zh-CN/articles/360025267393)）。
- 编辑消息不再推送 [文档]（见 2.3）。
- 机器人单聊消息在手机上的推送规则（与真人单聊是否一致）、卡片更新是否推送：未确认。

**跟随气泡**（`push_follow_up`，挂在消息下方的快捷回复）[文档]（[push_follow_up](https://open.feishu.cn/document/im-v1/message/push_follow_up.md)）：
- “仅支持在当前机器人与用户单聊的消息上添加”（群里返回 230003）；
- 消息必须是机器人发的、会话内最新的、发出不超过 600 秒；
- 1–3 个，每个 1–200 字符；
- 用户点击后，气泡内容自动变成该用户发出的一条消息；用户点击或有新消息到达时气泡消失。

### 2.7 问题 7：富输入（图片、文件、富文本、语音）

**下载用户发来的资源** [文档]（[获取消息中的资源文件](https://open.feishu.cn/document/server-docs/im-v1/message/get-2.md)）：
- 接口：`GET /open-apis/im/v1/messages/:message_id/resources/:file_key?type=image|file`，机器人和消息须在同一会话。
- 文件：<100 MB 可直接下；≥100 MB 用 `Range` 分片下载，“单次请求的分片大小不得超过 32 MB”。
- 图片：不支持分片，只能整包下载 <100 MB 的图片。
- “暂不支持获取表情包资源”。

**上传（机器人往飞书发图片和文件）** [文档]：
- 图片 ≤10 MB（[上传图片](https://open.feishu.cn/document/server-docs/im-v1/image/create.md)）。
- 文件 ≤30 MB，不能传空文件（[上传文件](https://open.feishu.cn/document/server-docs/im-v1/file/create.md)）。
- 语音消息只收 OPUS（一种音频压缩格式）格式，文档给了 ffmpeg 转换命令。
- 两个接口都是 1000 次/分钟、50 次/秒。

**富文本输入**：用户发的富文本，`content_v2` 字段完整保留 `md` 原文 [文档]（[发送消息内容结构](https://open.feishu.cn/document/server-docs/im-v1/message-content-description/create_json.md)）。

**语音转文字** [文档]（[语音文件识别](https://open.feishu.cn/document/server-docs/ai/speech_to_text-v1/file_recognize.md)、[流式语音识别](https://open.feishu.cn/document/server-docs/ai/speech_to_text-v1/stream_recognize.md)）：
- 文件识别：只收 ≤60 秒的 PCM 音频（`16k_auto`），租户 20 QPS。
- 流式识别：最多 20 路并发。
- 免费版不支持。“AI 能力”类接口不计入月调用量（见 2.3）。

**语音指令是否可行**：
- 链路是：下载语音消息（OPUS）→ 本地转成 PCM → 识别 [推断]。
- 超过 60 秒的语音要走流式识别或自行切段 [推断]。

### 2.8 问题 8：菜单、斜杠指令与 @ 机器人

**机器人自定义菜单** [文档]（[机器人自定义菜单](https://open.feishu.cn/document/client-docs/bot-v3/bot-customized-menu.md)、[菜单事件](https://open.feishu.cn/document/client-docs/bot-v3/events/menu.md)）：
- 只在单聊里显示。
- 两种形态：
  - 可切换菜单：输入框和菜单可以切换，最多 3 个主菜单、每个最多 5 个子菜单，客户端 5.27+；
  - 悬浮菜单：浮在输入框上方，最多 5 个主菜单、每个最多 10 个子菜单，客户端 7.22+。
- 名称 ≤60 字符。
- 点击动作有三种：跳转链接、发送文字消息、推送事件 `application.bot.menu_v6`（带开发者设定的 `event_key`）。
- 菜单在开发者后台配置，要发布版本才生效，客户端约 5 分钟后可见。
- 用 aily 建的应用，悬浮菜单由 aily 管理（见 2.1）。

**斜杠指令**：
- 开放平台 IM 常见问题原文：“机器人是否支持 /help 这类斜线命令？机器人本身不支持”，建议收消息后自己解析 [文档]（[IM 常见问题](https://open.feishu.cn/document/server-docs/im-v1/faq.md)）。
- 但存在一个未入目录的接口 [文档]：
  - lark-cli v1.0.69（2026-07-13）新增“application domain with slash command management shortcuts”（本机安装包 `CHANGELOG.md`）；
  - 源码 `shortcuts/application/slash_command_common.go` 常量 `slashCommandBasePath = "/open-apis/application/v7/app_slash_commands"`，注释为“the raw v7 endpoint (not in the API catalog or SDK)”；
  - 指令名不能以 `/` 开头；
  - 改动后“changes take ~5 minutes to appear in Feishu clients (client-side cache)”（同文件 `clientCacheHint`）；
  - 每个应用最多 100 条，一次全部返回、不分页（lark-cli `affordance` 文档 application 部分）。
- 本机绑定应用的权限列表里有 `application:app_slash_command:read` / `write` [已测试]（`lark-cli auth status`）。
- 用户在客户端触发斜杠指令后，飞书以什么形式交给应用（普通消息、专门事件还是回调）：没找到说明，未确认。

**消息快捷操作**：让应用出现在消息的“更多操作”菜单里，用户可以选中一条或多条消息交给应用处理 [文档]（[消息快捷操作](https://open.feishu.cn/document/client-docs/extensions/message-shortcut.md)）。它怎样把消息交给后台（打开网页应用还是推事件），本次没细读，未确认。

**@ 机器人与群消息权限** [文档]（[接收消息](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive.md)）：
- 只收用户 @ 当前机器人的消息：`im:message.group_at_msg` 或 `im:message.group_at_msg:readonly`。
- 连其他机器人 @ 当前机器人的也收：`im:message.group_at_msg.include_bot:readonly`。
- 收群里全部用户消息：`im:message.group_msg`。连其他机器人的消息也收：`im:message.group_msg.include_bot:read`。都不含机器人自己发的消息。
- 单聊消息：`im:message.p2p_msg:readonly`。
- 事件的 `message.mentions` 列出被 @ 的对象。

### 2.9 问题 9：本机的 lark-cli

- **是什么、是否官方**：
  - 飞书官方 CLI。仓库 <https://github.com/larksuite/cli>，MIT 许可，GitHub 描述为“The official Lark/飞书 CLI tool, maintained by the larksuite team — built for humans and AI Agents”[已测试]（`gh repo view larksuite/cli`）。
  - 本机 `~/.local/bin/lark-cli` 为 v1.0.100（2026-11-10 发布）[已测试]。
- **当前身份**，`lark-cli auth status` 只读输出 [已测试]：
  - 品牌 feishu；已绑定一个自建应用（App ID 打码为 `cli_a956…1bd4`）；
  - 机器人身份可用；用户身份需要重新授权（needs_refresh）；
  - 凭证存在 macOS 钥匙串，令牌启用 DPoP（把令牌绑定到客户端密钥的持有证明机制）；
  - 配置文件 `~/.lark-cli/config.json`。
  - `GET /open-apis/bot/v3/info` 显示该应用机器人已启用（`activate_status` 2）。
- **`event consume` 用什么连接、谁的凭证** [文档]（lark-cli `internal/event/adapter/lark/websocket/feishu.go`）：
  - 用官方 Go SDK 的长连接客户端，`larkws.NewClient(s.AppID, s.AppSecret, ...)`，即用 lark-cli 绑定应用的 App ID / Secret，以应用身份连接；
  - 每种事件用 `dispatcher.OnCustomizedEvent(eventType, rawHandler)` 注册；
  - 单个事件超过 1 MB（常量 `maxEventBodyBytes = 1 << 20`）直接丢弃。
- **能不能收 `im.message.receive_v1` 和 `card.action.trigger`**：
  - 两者都在 `lark-cli event list` 目录里，后者标为 callback 类型 [已测试]。按要求没有实际运行 `event consume`。
  - `OnCustomizedEvent` 注册的是普通事件处理函数，不是回调处理函数。Go 分发器 `(*EventDispatcher).Do` 对这类处理函数返回空响应，所以经 lark-cli 收到的卡片点击只能得到一个空的成功应答，不能同步返回 toast 或新卡片 [推断]（源码）。
- **一个应用只能有一个事件总线**：
  - lark-cli 启动事件总线前，会调 `GET /open-apis/event/v1/connection`；
  - 只要 `online_instance_cnt > 0`，就拒绝启动，报错“another event bus is already connected to this app ... only one bus should run globally to avoid duplicate event delivery”[文档]（lark-cli `internal/event/consume/startup.go`、`remote_preflight.go`）。
  - 因此同一应用上，任何其他长连接客户端在线时 lark-cli 都起不来。反过来，lark-cli 总线在线时，别的客户端仍能连上，但事件会在两者之间随机分配（集群模式）[推断]。
- **本机当前状态** [已测试]：`lark-cli event status` 为 `not_running`；`GET /open-apis/event/v1/connection` 为 `{"online_instance_cnt": 0}`。

### 2.10 问题 10：应用创建与审批

- **发版要审核**：
  - 修改应用基本信息、权限、能力、事件订阅等，都要创建新版本并提交发布，经企业管理员（或指定审核人）审核 [文档]（[自建应用发版审核指南](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review.md)、[自建应用开发流程](https://open.feishu.cn/document/develop-process/self-built-application-development-process.md)）。
  - 审核可在管理后台或飞书审批里进行 [文档]（[帮助中心：自建应用发版审核指南](https://www.feishu.cn/hc/zh-CN/articles/374230668270)）。
- **免审途径**（都由企业管理员配置）[文档]（同上两处）：
  - 为具体应用开启免审。
  - 设置“免审开发者”。
  - 对其他开发者开启“小范围使用免审”：
    - 默认开启，可用成员人数默认 10（不含应用所有者），0 代表仅所有者可用；
    - 条件：可用成员数在设定范围内，通讯录权限范围与可用范围一致，“应用的权限在指定范围内”。
  - 本企业的“指定范围”包括哪些权限，要看管理员配置，未确认。
- **可用范围**：在开发者后台的版本里设置，扩大可用范围需要发新版本 [文档]（[可用范围](https://open.feishu.cn/document/develop-process/test-and-release-app/availability.md)、[aily 飞书渠道](https://aily.feishu.cn/hc/1u7kleqg/uv8vbhxz)）。自 2024-12-30 起，用户不在应用可用范围内时，应用在与该用户的单聊里调用多个消息、群组接口会返回错误 [文档]（[可用范围补充管控公告](https://open.feishu.cn/document/platform-notices/breaking-change/app-availability-range-additional-control.md)）。
- **测试企业** [文档]（[测试企业和人员](https://open.feishu.cn/document/develop-process/test-and-release-app/testing-enterprise-and-personnel-functions.md)）：
  - 数量：每个开发者最多创建 3 个测试企业，每个测试企业最多 100 名测试人员，同一手机号最多创建 10 个测试企业。
  - 测试版应用与正式版是两套 App ID / App Secret；测试版的改动即时生效，不用审核。
  - 测试企业固定为未认证基础版，所以月 API 调用量上限、免费版不支持的能力（如语音识别）都会作用到测试企业 [推断]。
  - 测试企业解散在 72 小时后生效。
  - 测试企业里的机器人给用户发消息，用户在主企业里时怎么提醒：未确认。
- **其他创建途径** [文档]：
  - 官方 Node SDK 的扫码注册流程能直接创建或更新应用（`PersonalAgent` 原型，见 2.1），这类应用要不要走发版审核：未确认。
  - `lark-cli config init --new` 也能在浏览器里新建应用 [已测试]（`lark-cli config init --help`）。
- **谁有权创建自建应用**：本企业是否限制成员创建应用，文档里没找到通用说明，未确认。
- **个人版飞书**：没找到官方说明，未确认。

## 3. 对桥接设计的约束清单

只列约束及其含义，不给方案。每条末尾括号里是出处所在的小节，具体出处和标签见该小节；“所以……”部分是由约束推出的含义，属 [推断]。

**连接与事件**
1. 事件和回调只能经长连接进来，所以必须是企业自建应用（或测试企业里的测试版），商店应用走不通。（2.2）
2. 同一应用的多个长连接是“随机一个收到”，不是广播。所以同一应用下只能有一个逻辑上的消费者；多个本地进程（包括 lark-cli 事件总线）同时连接，会互相分走事件。（2.2）
3. lark-cli 事件总线发现应用已有在线连接就拒绝启动。所以桥接进程和 lark-cli 事件总线不能同时用同一个应用收事件。（2.9）
4. 每条事件 3 秒内必须处理完且不报错，否则会在 15 秒、5 分钟、1 小时、6 小时后重推，最多 4 次；投递是“至少一次”。所以收到的消息会有重复，而且重推可能在几小时后到达。（2.2）
5. 卡片点击回调 3 秒内必须给出结果，不补推。超过 3 秒只剩延时更新：token 30 分钟内有效、最多用 2 次。（2.2）
6. 卡片回调里有点击者 ID 和卡片所在的 message_id、chat_id，但没有 thread_id。（2.2）

**输出与更新**
7. 向同一用户发消息 5 QPS，同一群内所有机器人合计 5 QPS。消息拆得越碎，越容易撞限。（2.3）
8. 单张卡片 ≤30 KB、≤200 个元素；文本消息 ≤150 KB。一个长回合的完整输出可能装不进一张卡片。（2.3）
9. 流式卡片：实体 14 天有效、只能发一次，流式模式开启 10 分钟后自动关闭；开启期间卡片按钮的回调不能立即改卡片。所以超过 10 分钟的回合、或流式中途要交互的卡片，都要处理流式模式的关闭和重开。（2.3）
10. 单个卡片实体的接口频率，文档写法互相矛盾（10 次/秒、流式模式不限频、接口级 50 次/秒）；官方插件实际按 100 ms 一次推送。（2.3）
11. 已发卡片只能在 14 天内用 PATCH 更新，单条消息 5 QPS；文本和富文本最多编辑 20 次，时限由企业管理员定（默认 24 小时）。所以较早的输出最终会变成不可改。（2.3）
12. 编辑后的消息不会再推送；卡片更新是否推送、是否显示“已编辑”未确认。所以“原地更新”不能当作提醒手段。（2.3、2.6）
13. 卡片 Markdown 有表格数量（每组件 ≤4，插件实测 4 张及以上报错）和每页 5 行的限制；图片必须先上传换成 image_key；不支持 HTML 块。所以终端里的表格、图片、HTML 不能原样搬进卡片。富文本 `md` 标签支持更完整的 GFM，但单条 ≤30 KB，而且不能流式。（2.3）

**容器与会话**
14. 单聊支持话题，机器人可用 `reply_in_thread` 开话题，事件带 `thread_id`、`root_id`；但机器人在单聊里开话题的实际表现未实测。（2.5）
15. 接口建不了“话题群”（`chat_mode=topic`），只能建“话题形式群”。（2.5）
16. 群里默认只收 @机器人的消息；不 @ 也要收，需申请敏感权限 `im:message.group_msg`（需管理员审批）。（2.5、2.8）
17. 建群每次最多 50 人、5 个机器人，uuid 10 小时去重，对同一群并发拉人会被限流（232019）；建群总数上限和归档接口都没找到。（2.5）

**提醒**
18. 加急只能加急机器人自己发的消息；用户未读加急超过 200 条后，再加急会失败；短信和电话加急消耗企业额度。（2.6）
19. 免打扰并折叠的会话不推送，只有 @ 和加急例外。（2.6）
20. 侧栏置顶（feed shortcut）只能以用户身份调用，所以需要用户授权的 user_access_token。（2.6）

**输入**
21. 用户发来的文件可下载，>100 MB 要分片；图片 <100 MB；表情包取不到。（2.7）
22. 语音识别只收 PCM（而语音消息是 OPUS），单段 ≤60 秒，免费版不支持。（2.7）
23. 机器人菜单只在单聊里有；斜杠指令官方文档说不支持，唯一的入口是一个未入目录的 v7 接口，触发后怎么投递未确认。（2.8）

**应用与额度**
24. 任何权限、事件订阅、菜单的改动都要发新版本；除非落在管理员设的免审范围内，否则要等管理员审核。（2.10）
25. 基础免费版（也包括测试企业）所有自建应用共用每月 API 调用量。发消息、改卡片、流式更新都会计入；当前上限数值未确认。（2.3、2.10）
26. 用户不在应用可用范围内时，单聊里的多个消息接口会报错。所以可用范围必须覆盖使用桥接的人。（2.10）

## 4. 未能确认的问题

**文档里没找到的**
1. 外部自托管程序能否作为 aily / 豆包工作伙伴的“三方智能体”接入；如果能，接入协议是什么。
2. `bot/v4/bot/search` 返回的 `is_agent` 由什么决定；`PersonalAgent` 应用原型与普通自建应用在能力和审批上的区别。
3. 有没有面向智能体的 IM 能力：“新话题”按钮、侧边栏入口、会话列表。
4. 斜杠指令（`application/v7/app_slash_commands`）在用户触发后，以什么事件或消息形式交给应用；该接口是否属于公开能力。
5. 2026 年 12 月基础免费版的月 API 调用量上限具体数值；付费版有没有上限。
6. 一个机器人最多能建多少个群；有没有群归档接口。
7. 本企业的“小范围使用免审”权限白名单包括哪些权限，是否限制成员创建自建应用。
8. 个人版飞书能否用来开发和使用自建应用机器人。
9. 消息快捷操作把消息交给应用的具体方式。

**需写操作实测（本次只读，无法验证）**
10. 机器人在单聊里调用 `reply_in_thread=true` 的实际效果（是否报错，用户端如何显示）。
11. 卡片 PATCH 或流式更新后，是否显示“已编辑”，是否触发手机推送或角标。
12. 所有长连接都离线时产生的事件，是按重推规则补推，还是丢弃。
13. 测试企业里的机器人给用户发消息、加急时，用户在主企业中能否收到提醒。
14. CardKit 流式更新在实际使用中的可持续频率（三处文档表述冲突）。
15. 卡片 Markdown 的表格上限：文档写每组件 4 个，官方插件实测 4 个及以上报错。
16. 机器人单聊消息在手机上的推送规则是否与真人单聊一致。
