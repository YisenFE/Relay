# M5 飞书收发：任务说明

## 问题和解法

M4（宿主层与核心这个里程碑）做完后，桥接程序能装插件、守住送达约束，但还连不上飞书：核心的入口没有人喂消息，建话题的端口没有接上，`feishu` 服务只是规格里的一行。M5（飞书收发这个里程碑）写出 `feishu` 能力插件：开发包只管一条长连接，开放接口由插件自己调；发送队列按飞书文档的限额分桶；单聊的消息交给核心的入口，卡片回调按入口的结果应答；外加配对。宿主和核心为它补几处：插件根目录的列表、报状态端口、插件的缓存目录、宿主钩子 `topic.create`、`card.action` 的返回值 `CardAnswer`、`Message` 的附件、配对码和管理端点 `POST /admin/pair`；内核修一处 `optional` 的检查。M5 不画任何产品卡片，验收用门槛外的验收运行器加夹具插件，在测试应用上跑回声闭环。设计的来龙去脉在本目录的决策图 `map.md` 和 `issues/01` 到 `14`。

## 实现什么

- **规格**（`docs/spec.md` v1.9；v1.9 写入了 2026-12-16 M5 设计评审之后的决定，改了的决策票末尾各有一条更正说明）：
  - §8 全部：§8.0（权限表）、§8.1（连接）、§8.2（发送队列）、§8.3–§8.6（消息形态、话题、收消息、拉历史）、§8.7（卡片回调）、§8.8（`feishu` 服务的接口）、§8.9（插件的结构和测试）；
  - §3.1（`src/plugins/power/` 先只有契约、`dev/`）、§3.2（开发包 1.78.0、编码帧的开发依赖）、§3.3 插件的缓存目录、附件缓存的路径和清理、表后的缓存根目录、§3.4 停工时的 `pair`、§3.5 的 `pair` 和 `status` 里插件报的状态；
  - §4.2 `attachments` 列；§4.3 表里 `bindings`、`feishu` 两行，“M4 要实现的动作”里的 `claim`、`click`，“M5 的改动”整段；§4.4 入口第 0 步、第 3 步；
  - §5.2 的加载器（插件根目录的列表）、工厂收到的 `report` 和 `cacheDir`（含“启动桥接程序”收的缓存根目录）、管理端点；§5.4 的“谁的钩子”“钩子的 id”、`feishu.connection`、`feishu.inbound`、`power.event` 三行、`card.action`（含按钮的动作名）、`topic.create` 两行；§5.5 第 16 条；§5.6 的 `feishu` 一行；
  - §7.2 的 `POST /admin/pair`；§16.1（`feishu.app_id` 必填、没有默认值、格式是 `cli_` 加 16 位十六进制）、§16.3 全部；§18 的开发包日志和“插件报的状态”一行；§19 的“M5 的接缝”、M5 的验收运行器和它的自测；§21 V11。
- **内核**：`packages/kernel/src/runtime.ts` 的 `Runtime.soft` 在 `optional` 写钩子本身时只压“没有发布者”和“发布者不在”，写插件名时只压“发布者不在”，两种写法下种类不符都照样报（规格 §5.4“谁的钩子”）；`packages/kernel/docs/kernel-spec.md` §4.2 关于 `optional` 的那句改措辞，§4.4 补一句 `setup` 的信号在 `Runtime.release` 里同步中止、早于 `dispose()`（决策票 06 第 6 条）。
- **协议**（`packages/mod/src/protocol.ts`）：没有。M5 不碰 mod 和桥接程序之间的协议；管理端点不属于协议（规格 §7.2）。
- **计划**（`docs/plan.md`）：M5 一节的分界、顺序、第 1–8 条，退出标准以第 8 条为准。

## 在哪里测

测试写法和代码形状的硬要求以 `CONTRIBUTING.md` 为准（“What the tests must show”“What the tools must see”“Coverage”）。机器在用：在门槛之外自己跑测试或变异时用 `nice -n 15` 并加 `--test-concurrency=2`。

接缝六处（规格 §19“M5 的接缝”、§8.9）：

1. **`feishu` 插件的逻辑**：经构造函数换上假的开放接口、长连接、读密钥三个端口，指到临时目录的 `cacheDir` 和假时钟，测发送队列（分桶、撞限只停一个桶、合并键、优先级、`uuid`、重试和错误分类）、归一化（富文本规则对照测试夹具）、回调应答（五种结果、2.5 秒、流式卡片）、连接管理（每一代自己建、自己关连接，App ID 变了时新旧两代各一条、旧一代被处理掉后旧的关掉，先建后关，按实例记连上的时刻，连接状态只报插件整体的，致命错误 60 秒后重建，凭据被拒不重建）。电源事件由一个名叫 `power` 的夹具插件从 `src/plugins/power/contract.ts` 发布。
2. **真端口**：对测试辅助里本机的假飞书服务测（HTTP，加照 `docs/research/feishu-node-sdk.md` 第 9 节帧格式的 WebSocket）；读密钥的薄壳把命令路径换成假的可执行脚本。同一组契约用例跑两遍：一遍对测试辅助里假的 `feishu` 服务，一遍对接上本机假飞书服务的真插件。
3. **宿主的改动**（`topic.create`、报状态端口、缓存目录、插件根目录的列表、管理端点 `POST /admin/pair`、`card.action` 的 `CardAnswer`）：从“启动桥接程序”这一个入口测，和 M4 的宿主接缝一样。
4. **核心的改动**（`Message` 的附件、`claim` 的 `paired` 和 `pair-failed`、配对码和“试”的计数、定路径的两条）：在核心的动作这一层测，和 M4 的核心接缝一样。
5. **内核 `optional` 的修正**：用内核自己的测试。
6. **命令行 `pair`**：当子进程跑，看成功、试满、过期、配对那一刻写配置出错（打印原因，以非 0 退出）、停工、配置此刻校验不过时各打印什么。

**以后的插件测试怎么用假的 `feishu` 服务**（票 32；规格 §8.9“测试”的“假的 `feishu` 服务”“契约测试”两条）：

- **放进哪个插件根目录**：`packages/bridge/test/fake-feishu-service.ts` 导出的 `FAKE_FEISHU_ROOT`（`test/fixtures/fake-feishu-plugins/`），代替真插件的根目录，和被测插件的根目录一起交给 `test/feishu-world.ts` 的 `world(t, settings, roots)`，它每次先 `fakeService.reset()`。那里名叫 `feishu` 的夹具读 `feishu` 段、发布 `feishu.connection` 和 `feishu.inbound`、提供 `feishu` 服务，和真插件声明的一样；被测插件照常把 `feishu` 列进 `deps`、订阅那两个钩子，一行不改。不用钥匙串，不起本机假飞书服务，也没有限流要等。
- **看它做了什么**：`fakeService.taken` 按先后记下每次调用（动作、照原样的参数；句柄的 `write`、`close` 带卡片实体 ID），`fakeService.calls('send')` 取一个动作每次的参数。什么到了飞书看 `fakeService.side`（“飞书那一侧”，`test/fake-feishu-side.ts`）：`posted` 是发出和回复的消息（会话、话题、回复的是哪条、内容、`uuid`），`updates` 是 `patch` 换上的卡片，`cards.get(cardId)` 是卡片实体此刻显示的卡片和流式开没开。要飞书那一侧先有的东西也放进它：`side.resources.set('<消息 ID>/<键>', { headers, bytes })` 给 `download`，`side.messages.push(<列表接口的消息条目>)` 给 `history`。
- **怎样设返回值**：默认照真插件对飞书做的那样回（发消息给 `om_bot_<n>` 和会话，回复带话题，`patch` 同键合并，`stream` 交回能写的句柄，等等）。`fakeService.next('send', { messageId, chatId })` 让下一次调用得到这个值；给一个 `Error`（比如 `new FeishuError('stopped', '…')`，五种 `kind` 都行）就抛它；给一个 promise，由测试定什么时候、得到什么；可以一次排几个，依次用掉。`fakeService.refuse('reply', 230002, '…')` 是飞书以这个码拒绝，抛的是真插件对这个码造的那个 `FeishuError`（200810 是 `streaming`，200860 是 `too-large`）。`fakeService.hold('patch')` 挂住下一次调用，交回放行的函数。句柄的 `write`、`close` 也能这样排。经内核调服务时，调用方拿到的是内核的 `HANDLER` 错，`FeishuError` 在它的 `cause` 里；句柄的 `write`、`close` 不经内核，拒绝的就是 `FeishuError`。
- **怎样模拟入站**（都经夹具最近的一代，所以在 `w.start()` 之后调）：`await fakeService.message({ sender, text })` 是单聊里的一条消息，交 `inbound.claim`，交回 `claim` 的结果，配对码的那条机器人照样回复；`await fakeService.group({ sender, chatId, text })` 是群消息，发给 `feishu.inbound` 的订阅者；`await fakeService.click({ operator, messageId, value: { action: '<动作名>', … } })` 是按钮点击，交 `inbound.click`，交回应答飞书的 `CardResponse`；`await fakeService.connection({ state: 'connected', at })` 发布 `feishu.connection`。假服务自己不发连接变化：订阅它的插件要先看到连上，就先模拟一次。没给的字段有默认值（规格 §8.9）。
- **它不做的**：发送队列（限流、优先级、重试、停下）、状态行、菜单点击（M11 用到时加）、按 `uuid` 去重。要测这些，用真插件整条跑：
- **真插件整条跑**（票 33 的运行器自测也是这个夹具）：插件根目录放 `test/fixtures/feishu-real-plugins/`；先 `fakeFeishu(t)`（`test/fake-feishu-ws.ts`）起本机假飞书服务，把它的 `domain` 给 `test/fixtures/real-feishu.ts` 的 `realFeishu.domain`，再 `keychain.put(APP_ID, <密钥>)`。本机假飞书服务从票 32 起也答发消息、回复、更新卡片和 CardKit 的四个接口，什么到了飞书看 `http.side`，和假服务的 `side` 是同一个模型；让飞书拒绝用 `http.next(<路由>, { status: 400, json: { code, msg } })`，挂住一个请求用 `http.next(<路由>, { until: <promise> })`，推消息和卡片回调用 `ws.push(<帧>)`，断线用 `ws.drop()`。真插件有限流：一个收件人的桶每秒 5 个，假时钟不走时第六个会一直等，要拨过一秒。`packages/bridge/test/feishu-contract.test.ts` 的两个 `Side` 就是两种写法的样子。

验收运行器是 `packages/bridge/dev/acceptance.ts`（票 33），不进门槛；它和夹具插件、浏览器实测的做法见规格 §19 和 `docs/plan.md` M5 第 8 条。运行器和门槛里的 `packages/bridge/test/acceptance.test.ts` 共用 `test/acceptance-run.ts`（插件根目录的列表、写给运行器的配置、自测的十步）；夹具发到飞书的文字和卡片写在 `test/fixtures/acceptance.ts`，夹具本身在 `test/fixtures/acceptance-plugins/acceptance/`。给夹具加一个命令，照“卡片”“流式”“历史”的写法，再在自测里加一步，两种跑法就都有了。开始验收前，先把 `docs/plan.md` §3 第 17 项的三件事告诉用户。

可以参照的：开发包的调研 `docs/research/feishu-node-sdk.md`（尤其第 1、2、4、5、7、9 节）和撤回、表情的实测 `docs/research/feishu-recall-and-reaction.md`；M4 的宿主接缝和核心接缝的测试（`packages/bridge/test/wiring.test.ts`、`core-wiring.test.ts`）及其中假的适配插件。决策票 06 的原型脚本在当时的会话临时目录，不在仓库里，结论已写进规格 §8.1、§5.5 第 16 条；其中收养和 attached 栈那部分 2026-12-16 设计评审后从规格去掉，只留在票 06，等 `feishu` 段有了第二个键再加回（`docs/plan.md` M5“分界”）。

## 主会话定、告诉了用户可以否决的几项（2026-12-16）

用户在飞书里看得到、没有已记录的决定管着的几项，主会话按票里写的理由定了，写进给用户的汇报，用户可以否决（`docs/plan.md` §3 第 19 项），照下面实现：

1. 卡片按钮各种结果的提示文案，和超过 2.5 秒先回“处理中…”（规格 §8.7，决策票 10 第 2、3 条）；
2. 配对成功、配对失败时单聊里的回复，和 `pair` 等到结果再结束（规格 §16.3，决策票 11 第 4、6 条）；
3. 再配对时白名单换成新配对的人，不是追加（规格 §16.3，决策票 11 第 7 条）。

## 不在范围内

- `cot` 动作和 V12；加、删表情的动作，撤回事件的处理（“撤回即取消”和排队标记）；`takeover` 回答 `topic.create` 和真的话题头卡片；`inbound` 插件在送进会话前下载附件；LaunchAgent 下读钥匙串：M7（`docs/plan.md` M5“分界”、M7）。
- 发送队列在后台短暂唤醒时的暂停和恢复；`history` 的游标；真的电源辅助程序和 `power` 插件：M10。
- 菜单事件的订阅和菜单配置：M11。M5 只做菜单点击按事件 ID 去重，用模拟事件测。
- `resolveUser`、`resolveChat`：M12。
- 正式应用的认证方式（新建应用不再支持 App Secret）：M13。
- 回合卡片、续卡、各功能插件的卡片长相：M7 起各功能插件自己画，`feishu` 服务原样发。

## 实现票

拆好的实现票见本目录 `map.md` 的“实现票”一节（编号 15–36，36 是同日从 24 拆出的）。
