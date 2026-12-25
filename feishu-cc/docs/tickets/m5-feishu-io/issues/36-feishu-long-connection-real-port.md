# 36: `feishu` 插件：长连接的真薄壳和本机假 WebSocket 服务

Status: resolved
Blocked by: 23

## 做成什么

2026-12-16 从票 24 拆出。票 24 管连接管理，全部在构造函数加假的长连接端口这一层测；本票做长连接端口的真实现，以及测它要用的本机假 WebSocket 服务。票号排在 35 后面，是因为票号一条序列、不重排（`map.md` 的 Notes）。做完之后：

- **长连接的真端口**：照规格 §8.9 的长连接端口（端口的类型在本票定，票 24 的连接管理照它写）（新建一个连接，带 `start`、`close`，和连上、掉线、重连、出错、事件、卡片回调这几个回调），包开发包（飞书官方 Node 开发包 `@larksuiteoapi/node-sdk`）的 `WSClient` 和事件分发器。每新建一个连接就是一个新的开发包实例，不在同一个实例上 `close()` 再 `start()`。地址是参数：`index.ts` 给飞书的，测试给本机假服务的。开发包的 logger 用票 24 的日志适配器。`index.ts` 的工厂把它接上。
- **本机的假 WebSocket 服务**（测试辅助，放在 `packages/bridge/test/` 的辅助里，和票 26 的 HTTP 部分放在一起）：端点接口加照开发包帧格式收发的 WebSocket 服务。测试能让它推事件帧和卡片回调帧、收到应答帧、断开连接、让端点接口回给定的错误码。它守 `docs/research/feishu-node-sdk.md` 第 9 节的规矩：端点应答的四个 `ClientConfig` 值都给、pong 带同样的 JSON 负载、`URL` 的查询串带 `service_id`；用的假 App ID 照规格 §16.1 的格式（`cli_` 加 16 位十六进制），否则开发包静默不连、也没有回调（规格 §8.1“App ID 的格式”）。
- **编码帧的开发依赖**：编码 protobuf 帧的库作为固定版本的开发依赖加进 `packages/bridge/package.json`，从公共 registry 装，用哪个由实现定，写进规格 §3.2。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §8.9“分层”的长连接端口和“测试”第 2 点；§8.1“一条长连接，开发包管”“重建：先建后关”里“不在同一个实例上 `close()` 再 `start()`”一句、“App ID 的格式”；§2“开发包”“本机的假飞书服务”；§3.2 第 3 点（编码帧的库作为固定版本的开发依赖）；§16.1（App ID 的格式）。
- 计划 M5 第 1 条第 3、4 点。
- 决策票 01（版本），04 第 1、3 条。
- 票 24 的长连接端口和日志适配器。
- 调研：`docs/research/feishu-node-sdk.md` 第 1 节（同一实例 `close` 再 `start` 留孤儿）、第 2 节（回调、各种连不上时的表现、`appId` 要匹配 `^cli_[0-9a-fA-F]{16}$`）、第 4、5 节（处理函数落定才应答、抛错回 `code: 500`；卡片回调的应答形状）、第 9 节（假服务端要守的规矩、帧格式）。

## 在哪里测

brief 的第 2 处接缝：真端口对测试辅助里的本机假 WebSocket 服务测。要有的测试：

- 连上触发连上回调；
- 服务端推一个事件帧，事件回调收到；处理函数落定后服务端收到应答帧，抛错时应答帧是 `code: 500`；
- 服务端推一个卡片回调帧，卡片回调收到；处理函数的返回值写成应答帧；
- 服务端断开，掉线、重连回调先后到，开发包自动重连连上；
- 端点接口回致命错误码，出错回调到；
- `close({ force: true })` 后服务端看到连接断开，没有残留连接。

这些测试要杀掉薄壳里的变异体，不加覆盖率豁免。把真端口接进 `index.ts` 的工厂在票 24：本票只导出真端口（2026-12-16 主会话调了两张票的先后：本票先做，票 24 接线，两张都不用占位）。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 真端口对本机假 WebSocket 服务：连上、事件到达（应答帧在处理函数落定后发出，抛错时 `code: 500`）、卡片回调到达（应答帧带处理函数的返回值）、服务端断开后掉线和重连并自动连上、端点回致命错误码后出错回调，各有测试；`close({ force: true })` 后服务端没有残留连接。
- [x] 本机假 WebSocket 服务在 `packages/bridge/test/` 的辅助里，守调研第 9 节的规矩；用的假 App ID 照规格 §16.1 的格式。
- [x] 真端口导出给票 24 接进 `index.ts` 的工厂；真端口的每个函数都被本票的测试调到，没有新的覆盖率豁免。
- [x] 编码帧的开发依赖精确固定，锁文件从公共 registry 下载；用的库写进规格 §3.2。
- [x] 规格 §8.9 的长连接端口、“测试”第 2 点里长连接薄壳的部分、§3.2 编码帧那句由 [设计] 改为 [已测试]，写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- 连接管理（每一代自己建、自己关连接，先建后关，按实例记连上的时刻，`feishu.connection`，报状态，致命错误后重建，凭据被拒，App ID 变了）和开发包的日志适配器：票 24。
- 本机假飞书服务的 HTTP 部分：票 26，两张票都写这个测试辅助，合并时留意。
- 真插件对本机假飞书服务整条跑（事件到核心登记、卡片回调按入口的结果应答）：票 30、31。
- 长连接端点回哪个错误码算凭据被拒、`pingTimeout` 设多少：M5 验收实测（票 34）。

## Comments

### 2026-12-16 实现

- **端口的类型**在 `src/plugins/feishu/plugin.ts`（和 `ReadSecret` 放在一起）：`OpenConnection(credentials, listener)` 交回 `Connection`（`start()`、`close()`）。`FeishuPorts` 还没加它：加端口、写假端口、接进 `index.ts` 是票 24 的。给票 24 的要点：
  - 每调一次 `OpenConnection` 就是一个新的开发包实例，`start()` 之前不碰网络。`start()` 只开始一次：已经 `start()` 或 `close()` 过的，再 `start()` 什么也不做，由薄壳守着（开发包同一实例连调两次 `start()`、或尝试中 `close()` 后再 `start()` 会留孤儿连接）。`close()` 任何时候都能调、能重复调，总是 `force`；连接尝试还在进行时关掉，那次尝试建好的 socket 随后被丢掉，`ready` 不会来。
  - `ready` 和 `reconnected` 分开给（连上的时刻两个都要记）；`dropped` 只在连上过之后才有。第一次连上之前连不上的尝试没有任何回调，开发包自己重试，第一次重试要等 0 到 30 秒（调研第 2、3 节）。
  - `failed` 带 `{ message, code? }`：端点回了错误码时 `code` 就是它（从开发包的原话 `code=…` 里读出来；票 34 定哪个码算凭据被拒时用得上），重连次数用完时没有 `code`。`failed` 之后开发包不再连。
  - `events` 是按事件类型给的处理函数（票 30 给 `im.message.receive_v1`，票 31 给菜单）；没给的类型（撤回、表情）开发包自己按成功应答，不交给谁。卡片回调走 `cardAction`，交回飞书形状的 `CardResponse`（`toast.type` 用宿主的 `ToastKind`），交回 `undefined` 时应答里什么也没有，抛错回 500。
  - 处理函数收到的是开发包拼平的对象：`header` 和 `event` 的字段并到一层，同名时 `event` 的赢（卡片回调的 `token` 是卡片的更新凭证）；对象上另有一个 symbol 键记事件类型。票 30 用票 29 的样本在假端口上测归一化时，要把样本的 `payload` 照这个规则拼平了再交（`feishu-long-connection.test.ts` 的 `merged` 就是这么拼的，并测了真开发包交出来的和它一样）。
- **logger**：端口收开发包的 `Logger`。票面“做成什么”里有“`index.ts` 的工厂把它接上”，但“在哪里测”一节写明接线在票 24（主会话 2026-12-16 调的先后），以后者为准：本票没碰 `index.ts`，也就没有正式运行的路径经过这个端口，所以没另做一个简易的遮密钥适配器，适配器照规格 §18 仍是票 24 的。本票做的是：级别用开发包默认的 info（debug 级会记下带 ticket 的长连接地址）；每个测试结束时查开发包交给 logger 的全部内容，确认它确实经这个 logger 记（分发器和客户端各有一行），且没有 App Secret、没有 ticket、没有收到的消息里用户写的字。为了确认这些检查不是空的，把级别临时调到 debug 跑过一次：十个测试里九个查出 ticket 进了日志（剩下那个是端点回错误码的，从没给过地址）。收到事件时的那行 debug 日志 `receive message … data: …` 在 1.78.0 里记的是 `undefined`（它取的字段在解析后的事件上没有），所以正文那条检查在 debug 下也过，它守的是以后。读 1.78.0 的 `WSClient` 源码，它在 info 级以上不记请求体（端点请求失败时只记 `e.message`），但会记事件处理函数和 `ConnectionListener` 回调抛的错（规格 §18 已写明，给票 24、30、31：抛的错里别带消息正文）；会把带 App Secret 的请求整个交给 logger 的那条路在开发包的 `Client` 里，插件不用它。
- **开发依赖**：`protobufjs` 7.6.6 和 `ws` 8.23.3 是开发包自己装进来的那两份，锁文件里不多包；`@types/ws` 8.18.2 是锁文件里唯一多出的包，从公共 registry 装。票面只说了“编码帧的库”，`ws` 和它的类型是本票加的：Node 自带的 WebSocket 只有客户端，自己写服务端是一段只为测试、又要另外测的协议代码。理由写在规格 §3.2；`dependencies.test.ts` 新加一条，钉住三个版本，并查开发包和桥接程序解析到同一份 `protobufjs`、同一份 `ws`。
- **protobufjs 的 postinstall**：不跑也正常：整套长连接测试的帧都经它编解码，而这个脚本在本工作树里从没跑过。它只检查依赖它的包把版本写成什么样、打一句警告。仓库根 `package.json` 用 `allowScripts` 明确拒绝（`npm install-scripts deny protobufjs` 写入 `"allowScripts": { "protobufjs": false }`）；之后 `npm ci --registry https://registry.npmjs.org` 不再提示 install-scripts，`npm install-scripts ls` 报 “No packages with unreviewed install scripts.”（2026-12-16 实测，npm 11.20.0）。
- **假服务和票 26 的分工**（照主会话的协调）：长连接这一半是 `test/fake-feishu-ws.ts` 的 `FakeLongConnection`：`request(req, res)` 只答 `POST /callback/ws/endpoint`、返回答没答，`upgrade(req, socket, head)` 只收 `/ws?…`，都能挂到外部给的 `node:http` 服务上。`fakeFeishu(t)` 为一个测试起这样一个服务，请求先问 `ws.request`，没人答就 404。票 26 的 `fake-feishu-http.ts` 合进来时，在同一个请求回调里多问它的处理器一句即可，一个端口、按路径分。
- **测试收尾**：每个测试结束时先关它开的连接，再停假服务，最后等 `process.getActiveResourcesInfo()` 回到测试开始时的样子，10 秒内等不到就失败、列出剩下的。用一个故意留下的定时器验证过它会报 “left running after the test: Timeout”。要是哪天薄壳的 `close()` 坏了，开发包会一直重连，测试报错之后这个测试文件的进程不会自己退出，和任何留下句柄的测试一样；门槛里变异体的跑法遇到第一个失败就结束整轮（`scripts/src/first-failure.ts`），不受影响。
- **变异**（没跑 mutator，留给票 35）：mutator 会在薄壳里产生的变异点都手工试过，全被杀：`force: true`→`false`（`close()` 那条，服务端看到 1005 而不是 1006）、`code === null`→`!==`（错误码和重连用完两条）、`code[1]`→`code[0]`（错误码那条）、构造函数里 `used = false`→`true`（全部）、`start()` 里 `used = true`→`false`（“只开始一次”那条；去掉守卫时开发包确实留下孤儿连接，测试进程退不出去）、`close()` 里 `used = true`→`false`（同一条）。
- **没做、留给后面的**：
  - `handshakeTimeoutMs`、`wsConfig.pingTimeout` 都没设：握手挂住（端点给了地址、升级一直没有回音）时开发包一直等、没有回调，和半开连接一样。已记进规格 §8.9 和计划 M5 第 8 条，和 `pingTimeout` 一起在票 34 之后定。
  - 开始时就连不上（端点不通、回 5xx）再连上的情形没在门槛里测：开发包第一次重试要等 0 到 30 秒。
  - 端点回错误码时，假服务的应答带 `data: {}`：开发包先读 `data` 再看 `code`，不带 `data` 就当格式错误、默默重试，不报 `failed`。真飞书回什么，票 34 看。
- **变异基线条目**：改到的行没有一条出现在 `packages/*/quality/mutation-baseline.json` 里（`src/plugins/feishu/` 下没有条目），0 条。
