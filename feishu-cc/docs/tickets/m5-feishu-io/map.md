# M5 飞书收发：决策图

## Destination

M5（飞书收发这个里程碑）的设计定稿：`docs/spec.md` 相关各节改到可以直接实现、证据标签如实，主要是 §8，连带被牵动的 §4.3（`feishu` 服务一行、`bindings.ensure`、`claim`）、§4.4（入口第 0 步配对、第 3 步定路径）、§16.3（凭据和配对）、§18（状态汇总的“飞书连接”一行）、§21（V11，规格里待验证的第 11 项：`uuid` 去重和卡片回调的应答时限）；`docs/plan.md` 的 M5 一节按定下来的分界和顺序更新；`docs/tickets/m5-feishu-io/brief.md`（交给实现者的任务说明，指向 spec）发布；实现票拆好。

## Notes

- **术语**：一律用 `docs/spec.md` §2 的词；内核的词（代、片段、作用域、门面、收养、排空等）用 `docs/research/kernel-ub-review.md` §4 的中文名。代码里的英文名以 `packages/mod/src/protocol.ts` 和 `packages/kernel/docs/kernel-spec.md` 为准（`docs/agents/domain.md`）。“开发包”指飞书官方的 Node 开发包 `@larksuiteoapi/node-sdk`。
- **一轮定完**：本图的决策票在一个会话里一轮定完，和 M4 一样，不按 wayfinder 技能“每个会话只定一张”的默认做法。
- **决定写到哪里**：按 `docs/agents/issue-tracker.md` 的 “Where a settled thing is written”：产品决定写进 `docs/requirements.md`（带日期和用户原话），设计决定写进 `docs/spec.md` 对应一节并打标签，两边都要守的规则写进 `packages/mod/src/protocol.ts`，调研和实测的事实写进 `docs/research/`，推迟的事写进 `docs/plan.md`。票里只留一行指向去处。
- **票号**：一条序列。决策票从 01 起；之后拆出的实现票接着往下编，不重排。
- **实验**：调研或原型的一次性代码放会话临时目录，不进仓库；开发包还不是仓库的依赖（2026-12-16 查：仓库里没有 `node_modules/@larksuiteoapi`，`packages/bridge/package.json` 的依赖只有 `yaml`），调研时装在会话临时目录。跑测试一律 `nice -n 15` 并加 `--test-concurrency=2`，机器正被用户使用。
- **本图只产出 `docs/` 下的改动**：改 `packages/` 下任何文件（包括 `packages/kernel/docs/kernel-spec.md` 和 `packages/mod/src/protocol.ts`）都属于实现，写成实现票，不在决策时改。
- **该找用户的**：票里标“需要用户定：是”的，是用户在产品里看得到差别、又没有已记录的决定管着的，只限票里点名的那几项；其余由主会话按文档、代码和实测定，并写明理由（`CLAUDE.md` 的 “What goes to the user”）。重开用户已做的决定，也要找用户。
- **动测试应用和用户的账号，先问用户**：给测试应用改事件订阅、加权限、发布新版本，要用户事先同意（票 13）。用浏览器档案 `feishu-bytedance-shiyisen`（用户的公司飞书登录，永久保留）代用户发消息、点按钮做实测，用户 2026-12-05 已同意（需求 §1.6 第 5 条“由我自己发消息、点按钮，不再请用户配合”），这项同意不包括改应用配置；档案的登录过期时要用户扫码（`docs/plan.md` §3 第 8 项）。第一次让桥接程序读钥匙串里的真密钥前告诉用户，可能弹授权框。
- **内核的来源是用户的私有仓库**：内核代码和文档不发给任何外部服务，不拿去做网页搜索。

## Decisions so far

<!-- 每定一张票加一行：票的标题（链接）和一句话要点 -->

- [飞书 Node 开发包的长连接、事件应答和卡片回调实际怎么工作](issues/01-node-sdk-long-connection-facts.md)：用 1.78.0（调研读的是 1.77.0，同日更正：公共 registry 上 1.78.0 已发布）；能 `close` 后再 `start`，但连接尝试中重启会留孤儿连接，新建实例才干净；连上、重连有回调、不带时刻，可重试的失败没有回调；处理函数落定才应答、无时限；`Client` 不重试、无超时，限流信息只在抛出的错误里；地址能指到本机假服务（`docs/research/feishu-node-sdk.md`）
- [发送队列：哪些请求共用一个限额、退避挡多大范围、跳帧要调用方给什么、`uuid` 怎么取、队列落不落库](issues/02-send-queue-buckets-uuid-persistence.md)：按文档分桶（接收方、消息、卡片实体），撞限只停那个桶；合并键只留最新一帧，230020 当撞限；严格优先级；`uuid` 调用方可给；不落库；暂时失败重试三次，99991663 重取令牌（2026-12-16 设计评审更正：每个桶同一时刻只有一个请求在途，等重试的仍占着桶，同合并键的新帧顶掉等重试的旧帧）
- [`feishu` 服务的接口、假实现、契约测试](issues/03-feishu-service-interface-and-fake.md)：M5 只做七个动作，`cot` 推到 M7；`stream` 是一个句柄；`FeishuError` 带 `kind`；`feishu.inbound` 只发群消息；假实现在测试辅助里，契约测试跑假的和真的
- [`feishu` 插件的分层和测试接缝](issues/04-feishu-plugin-test-seam.md)：开放接口自己用 `fetch` 调，开发包只管长连接；构造函数收端口；真端口对本机假飞书服务测；真入口的测试关掉 `feishu` 插件
- [凭据：钥匙串怎么读、读不到或不对时怎样](issues/05-credentials-keychain-and-failures.md)：`security` 子进程，每代 `setup()` 读一次；读不到算激活失败；被拒就停连、等重启或改配置；`app_id` 一律必填；开发包的日志经不抛错、抹密钥的适配器（2026-12-16 设计评审更正：换了密钥要重启或把 `plugins.feishu` 关了再开，不再“读到不同的密钥就重建”）
- [长连接跨换代：事件交给谁、旧监听怎么摘、立即重建、模拟的电源事件](issues/06-long-connection-across-generations.md)：`attached` 栈，`setup()` 末尾压栈、在 `setup` 的 signal 上出栈（2026-12-16 设计评审更正：去掉收养和 attached 栈，每一代自己建、自己关连接；栈的做法留在票里，等 `feishu` 段有了第二个键再加回）；处理函数在第一次 `await` 之前把事件交给核心，被拒就不应答；App ID 变了不转发；重建先建后关；`power.event` 的契约放 `src/plugins/power/contract.ts`；内核 `optional` 压掉种类不符的问题拆一张实现票（原型，37 个用例）
- [本次连上的时刻、`feishu.connection`、状态汇总的“飞书连接”](issues/07-connected-at-and-connection-status.md)：连上时取本机时钟、不留余量，按开发包实例记（2026-12-16 设计评审更正：入口另加两条，连上后 2 秒内发的、收到时已发出 10 秒以上的都算离线；连接状态只报插件整体的，去掉原因 `stopped`）；开发包自己重连也换时刻；宿主给插件一个报状态的端口；致命错误 60 秒后换实例重建；半开连接等测出 `PingInterval` 再设
- [启动窗口：`setup()` 里就收消息，和 `recover`、故障边界怎么相处](issues/08-startup-window-before-recover.md)：立即连、立即收，不加“启动完了”的信号；票 53 的两条空隙无害，照留；故障边界不改
- [收消息：何时应答、交哪些给 `claim`、附件](issues/09-receiving-ack-normalize-attachments.md)：`claim` 返回后再应答；只交单聊的；`Message` 带附件列表；附件在 M7 送进会话前才下载；7 天清理由 `feishu` 插件在 `setup()` 和下载前做
- [卡片回调的应答](issues/10-card-callback-answer.md)：`CardAnswer` 定在宿主契约；双击回空、失效回“这个按钮已失效”、出错回“出错了”；2.5 秒到点回“处理中…”；流式卡片只回提示
- [配对](issues/11-pairing.md)：码在内存；只数白名单外的人发的 6 位数字；配对消息登记为 `handled`（2026-12-16 设计评审更正：先登记、再写白名单，写不进去时 `claim` 返回 `pair-failed`，离线时发来的码照样算数）；成功后单聊回一句、`pair` 等到结果；再配对替换白名单；单聊主界面是白名单第一个人的单聊
- [建话题的端口和话题头卡片](issues/12-topic-port-to-feishu-plugin.md)：新宿主钩子 `topic.create`，M7 由 `takeover` 回答、M5 由验收夹具回答；`feishu` 插件不画产品卡片；崩在两步之间接受多一张卡；重试只在发送队列
- [M5 怎么验收](issues/14-exit-run-echo-loop-and-v11.md)：宿主收插件根目录的列表；`dev/` 下的验收运行器加夹具插件；会话用浏览器档案实测，网页和日志两边判；V11 和开发包留下的真飞书实测一起做
- [给测试应用订阅撤回事件、开通表情权限、发版，再实测](issues/13-test-app-recall-and-reaction.md)：发布了 1.0.2，表情权限早已授权；撤回事件和机器人加删表情都实测通过，M7 照计划做“撤回即取消”和排队标记，加删表情的动作和撤回事件的处理随 M7 加

## 实现票

按 `docs/plan.md` M5 拆成的实现票，接着决策票编号，一张票一个全新会话领走（2026-12-16 拆）。每行：编号、标题、挡它的票。按依赖排，后来拆出的票照 Notes 的“票号”接着往下编、不重排，插在它依赖的位置。

- 15 [内核：`optional` 写了钩子时，种类不符照样报](issues/15-kernel-optional-kind-mismatch.md)：挡它的 无
- 16 [宿主：插件根目录是一个列表](issues/16-plugin-roots-list.md)：挡它的 无
- 17 [宿主：给插件的报状态端口和缓存目录](issues/17-plugin-report-port.md)：挡它的 无
- 18 [宿主：`topic.create` 接到核心的建话题端口](issues/18-topic-create-hook.md)：挡它的 无
- 19 [宿主契约：`card.action` 的返回值是 `CardAnswer`](issues/19-card-answer.md)：挡它的 无
- 20 [核心：`Message` 带附件列表](issues/20-message-attachments.md)：挡它的 无
- 21 [核心和宿主：配对码、入口第 0 步、管理端点 `POST /admin/pair`](issues/21-pairing-core-and-admin-endpoint.md)：挡它的 20
- 22 [命令行 `feishu-cc pair`](issues/22-cli-pair.md)：挡它的 21
- 23 [`feishu` 插件骨架和读密钥](issues/23-feishu-plugin-skeleton-and-keychain.md)：挡它的 无
- 36 [`feishu` 插件：长连接的真薄壳和本机假 WebSocket 服务](issues/36-feishu-long-connection-real-port.md)：挡它的 23（2026-12-16 从票 24 拆出，排在它前面）
- 24 [`feishu` 插件：长连接的管理](issues/24-feishu-long-connection.md)：挡它的 17、23、36
- 25 [`feishu` 插件：唤醒立即重建](issues/25-feishu-rebuild-on-wake.md)：挡它的 15、24
- 26 [`feishu` 插件：开放接口和直接调的动作](issues/26-feishu-open-api-and-direct-actions.md)：挡它的 17、23
- 27 [`feishu` 插件：发送队列和 `send`、`reply`、`patch`](issues/27-feishu-send-queue.md)：挡它的 26
- 28 [`feishu` 插件：`stream` 句柄](issues/28-feishu-stream-handle.md)：挡它的 27
- 29 [在测试应用上采富文本和附件消息的样本](issues/29-rich-text-samples-on-test-app.md)：挡它的 无
- 30 [`feishu` 插件：收消息](issues/30-feishu-receiving-messages.md)：挡它的 20、21、24、27、29、36
- 31 [`feishu` 插件：卡片回调和菜单点击](issues/31-feishu-card-callbacks-and-menu.md)：挡它的 19、24、28、36
- 32 [假的 `feishu` 服务、夹具插件和契约测试](issues/32-fake-feishu-service-and-contract-tests.md)：挡它的 28、30、31
- 33 [验收运行器和验收夹具](issues/33-acceptance-runner-and-fixtures.md)：挡它的 16、18、22、32
- 34 [M5 验收：在测试应用上实测](issues/34-m5-acceptance-on-test-app.md)：挡它的 33
- 35 [M5 收尾](issues/35-m5-exit.md)：挡它的 25、34

## Not yet specified
- **拉历史交出什么、翻到哪里停**：§8.6 只定了单聊按 `start_time`、话题倒序翻页、以机器人身份。M5 的退出标准要“拉历史”，真正用它的是 M10 的补齐（§13.1“每次连上都执行一遍补齐”）；`history` 要给 M10 什么样的游标、一次拉多少，要等 M10 把补齐的步骤写清楚才能问准。票 03 只定动作的大致形状。

## Out of scope

<!-- 已有的票被判定超出本图终点时，关掉它并在这里留一行原因 -->

- 真的电源辅助程序、区分完整唤醒和后台短暂唤醒（V10）、睡前断开、后台短暂唤醒时不连接不发、时钟跳变的检测：M10（`docs/plan.md` §5、M10；`docs/spec.md` §13.6）。M5 只对模拟的 `power.event` 作出反应（`docs/plan.md` §1）。
- 补齐（`catchup` 插件）和离线消息的提示：M10。
- 菜单事件的订阅、菜单配置和测试应用上的相应改动：M11（`docs/plan.md` M11，要用户同意）。M5 只做菜单点击按事件 ID 去重，用模拟事件测。
- “撤回即取消”和排队标记本身：M7（`docs/plan.md` M5“补充（2026-12-06）”）。M5 只做订阅、授权、发版和实测（票 13）。
- 宿主提示发到单聊主界面（`main-chat` 插件订阅 `host.notice`）、入站状态的提示卡片、附件路径追加进那句话（`inbound` 插件）、回合卡片和续卡、`display.process_view` 选思维链消息（V12）：M7（`docs/spec.md` §5.4 `host.notice` 一行、§11.3、§10）。
- `resolveUser`、`resolveChat` 的使用方，监听群：M12。
- `install`、`doctor`、LaunchAgent：M7 最小版，M13 完整（`docs/plan.md` M7 第 5 条、M13 第 1 条）。
