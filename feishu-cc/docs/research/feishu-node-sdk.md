# 飞书 Node 开发包 1.77.0：长连接、事件应答、卡片回调和开放接口调用

> 日期：2026-12-16。回答 `docs/tickets/m5-feishu-io/issues/01-node-sdk-long-connection-facts.md` 列的 10 个问题。“开发包”指飞书官方 Node 开发包 `@larksuiteoapi/node-sdk`。
>
> **查的是哪个版本**：1.77.0。它是 npm 上的最新版（`latest` 标签，2026-11-23 发布），也是需求 §6.1 在 2026-12-05 实测用过的版本。源码按 GitHub 仓库 larksuite/node-sdk 的提交 `4f69725bfb011a793ea58cd9f2d0af680f9c8f5e` 读：仓库不打标签，这个提交的 `package.json` 版本号是 1.77.0，`feishu-open-platform.md` 引用的也是它。npm 包里只有打包后的 `lib/index.js`（CommonJS）、`es/index.js` 和 `types/index.d.ts`；抽查过 `WSClient` 的几处特征语句，与源码一致。下文的出处写源码仓库里的“文件路径 + 符号名”，同名符号在 `lib/index.js` 里都搜得到。
>
> **怎么查的**：逐项读源码。读源码定不下来、本机又能测的，就在本机起一个假的飞书服务，让开发包连上去测。假服务有两部分：HTTP 接口（长连接的端点接口、取令牌、开放接口），以及一个按开发包帧格式收发的 WebSocket 服务。没有连真飞书，没有读钥匙串，没有用浏览器。另外查了飞书开放平台的公开文档，以及开发包 GitHub 仓库的 issue。
>
> **实验脚本在哪**：都在会话临时目录 `/private/tmp/claude-501/s/655382623481/scratchpad/sdk/` 下，不进仓库，机器重启或清理后会消失。
> - `pkg/`：开发包，用 `npm install --ignore-scripts @larksuiteoapi/node-sdk@1.77.0` 从公共 registry 装。
> - `src/repo/`：源码克隆。
> - `exp/`：实验脚本和输出。`fake.mjs` 是假服务；`e1-lifecycle.mjs` 到 `e9-noautoreconnect.mjs` 是各个实验；`e*.out` 是输出；`tscheck/` 是类型检查样例。
>
> 每个实验都这样跑：`cd …/sdk/exp && nice -n 15 node eN-….mjs > eN.out 2>&1`（Node v26.13.0）。每个脚本都挂了 `uncaughtException`、`unhandledRejection` 监听。跑完都确认进程自己退出了，没有残留进程。实验一览见附录 A。
>
> **证据种类**：
> - [读源码]：附出处。
> - [本机实测]：附脚本、场景和看到的结果。
> - [官方文档]：附链接。开发包官方仓库里的 issue 和维护者回复也算这一类，并注明是 issue。
> - [推断]：写明理由。

几个词：

- **端点接口**：`POST {domain}/callback/ws/endpoint`。开发包每次建连前都调它，拿回两样东西：WebSocket 地址，和 `ClientConfig`（服务端给的心跳、重连参数）。
- **帧**：长连接上的一条二进制消息。开发包用 protobuf（一种二进制序列化格式）编码帧，结构名是 `pbbp2.Frame`。
- **响应帧**：开发包处理完一个事件帧后发回的帧，飞书据此判断投递成功没有。
- **令牌**：tenant_access_token，应用身份令牌。

## 0. 结论速览

| # | 问题 | 结论 | 证据 |
|---|---|---|---|
| 1 | 能否主动断开再连 | 有 `close({force})`，收得掉定时器和 socket；同一实例可以再 `start()`。但同一实例在一次连接尝试进行中被 `close()` 又 `start()`、或连调两次 `start()`，会留下一条关不掉、还在分发事件的孤儿连接；新建实例没有这个问题 | 读源码 + 本机实测 |
| 2 | 怎么知道连上了 | 有回调 `onReady`、`onReconnecting`、`onReconnected`、`onError`，都不带时刻；还有 `getConnectionStatus()`。`start()` 不等连上就返回。能重试的失败只打日志，不回调；致命错误码和重连次数用完才调 `onError` | 读源码 + 本机实测 |
| 3 | 心跳、重连默认值 | ping 120 秒；重连不限次数、间隔 120 秒；首次重连前随机等 ≤30 秒。端点接口的 `ClientConfig` 和每个 pong 都整体覆盖这四个值；默认不检测 pong 超时 | 读源码 + 本机实测 |
| 4 | 事件何时应答 | 处理函数落定后才应答。抛错回 500，永不返回就永不应答；开发包不设超时，各帧并发处理 | 读源码 + 本机实测 |
| 5 | 卡片回调应答 | 返回值整体 JSON 序列化，放进响应帧的 `data`；toast 和新卡片的形状照官方文档。抛错回 500，开发包不设时限。飞书一侧的表现要实测 | 读源码 + 本机实测 + 官方文档 |
| 6 | 处理函数能否运行中增删 | 能，`register`、`unregister` 随时生效 | 读源码 + 本机实测 |
| 7 | `Client` 的状态码、响应头、错误码、重试、令牌 | 成功时只拿得到响应体；失败时从 `AxiosError.response` 拿得到状态码、`x-ogw-ratelimit-reset` 和错误码。不重试，默认无超时。令牌懒取，进程级缓存，提前 3 分钟过期，不因“令牌无效”重取 | 读源码 + 本机实测 |
| 8 | 有没有没人接的异常 | 实测各种异常输入都没有；唯一测出的是我们传入的 logger 自己抛错。另有孤儿连接、NaN 风暴等非异常的残留 | 本机实测 + 读源码 |
| 9 | 地址能否指到本机 | 能：`domain` 指本机，WebSocket 地址由假端点给出；WebSocket 本身没有注入口 | 读源码 + 本机实测 |
| 10 | 版本与依赖 | 固定 1.77.0；装出 51 个包，直接依赖 7 个 | npm + 读源码 + 本机实测 |

## 1. `WSClient` 能不能由我们主动断开、再连上

**有公开的 `close()`，收得干净** [读源码 `ws-client/index.ts` `WSClient.close`、`WSClient.detachSocket`；`ws-client/data-cache.ts` `DataCache.destroy`]。它依次做这些事：

1. 置 `closed`，并把 `reconnectGeneration` 加一，让进行中的重连循环作废。
2. 清掉心跳定时器、重连定时器、存活看门狗定时器和分片缓存的清扫定时器。
3. 摘掉 socket 的全部监听，只留一个吞错误的监听。
4. 关闭 socket：默认 `close()`，`force: true` 时 `terminate()`。

实测：
- 已连上时 `close()`，假服务端马上看到连接关闭，之后 1.5 秒内没有任何端点请求。关掉假服务后进程自己退出，没有残留的定时器 [本机实测 `e1-lifecycle.mjs` C 段]。
- 默认的 `close()` 是优雅关闭：发关闭帧，等对端回应。对端不回时，socket 和一个定时器会留到 `ws` 库的 `closeTimeout`（默认 30 秒）或对端断开为止，这期间不会触发重连。`close({ force: true })` 立即销毁 [本机实测 `e7-robustness.mjs` U8；读源码 `ws` 8.23.2 `lib/websocket.js` 的 `closeTimeout` 默认 30000 毫秒]。

**`close()` 管不到正在进行的那次连接尝试**。下面三样都要等它们自己结束；结束时开发包看到 `closed` 为真，就把建好的连接丢掉（`WSClient.discardConnection`）：
- 端点请求：开发包给它设了 15 秒超时 [读源码 `WSClient.pullConnectConfig`]。
- WebSocket 升级握手：没设 `handshakeTimeoutMs` 时不限时 [读源码 `WSClient.connect`]。
- 握手看门狗定时器：最多 `handshakeTimeoutMs`。

实测：
- 端点请求进行中 `close()`，请求结束后连接被丢弃，没有残留 [本机实测 `e3-races.mjs` R2]。
- 握手挂住时 `close()`，TCP 连接一直留着，直到对端断开 [本机实测 `e2-failures.mjs` F12]。

**正在跑的处理函数不会被取消**。它在 `close()` 之后才落定时，找不到连接，应答被静默丢弃 [本机实测 `e5-events-cards.mjs` 最后一段：无应答、无报错；读源码 `WSClient.sendMessage`]。

**同一个实例可以再 `start()`**。`start()` 会清掉 `closed`、`terminalError`，重新挂上清扫定时器 [读源码 `WSClient.start`]；实测重启后正常连上、触发 `onReady` [本机实测 `e1-lifecycle.mjs` D 段]。但同一实例重启有两个问题：

- **回调可能报错种类**：`close()` 不清 `hasEverConnected`。重启后第一次尝试若失败、靠重连循环连上，触发的是 `onReconnecting` 加 `onReconnected`，而不是 `onReady` [本机实测 `e1-lifecycle.mjs` E 段：`["onReconnecting","onReconnected"]`；读源码 `WSClient.reConnect` 里的 `loopReConnect` 按 `hasEverConnected` 选回调]。
- **孤儿连接**：在一次连接尝试进行中 `close()`，紧接着对同一实例 `start()`，就会留下孤儿连接 [本机实测 `e3-races.mjs` R1 same-instance]。
  - 原因：旧尝试完成时，`closed` 已被新的 `start()` 清掉，于是它建好的连接没有被丢弃。代码里“已被更新的会话取代”那个分支只 `return`，注释写明 “Leave the socket alone”（`WSClient.reConnect` 中 `currentGeneration !== this.reconnectGeneration` 的分支）[读源码]。
  - 实测：假服务端同时看到 2 条打开的连接。发到孤儿连接上的事件照样被分发器处理，应答从当前那条连接发出。最后再 `close()`，孤儿连接仍开着，活跃资源里还留一个 `Timeout`。
  - 不 `close()` 直接连调两次 `start()`，结果一样 [本机实测 `e7-robustness.mjs` U9]。

**丢掉旧实例、新建一个，没有上面的问题**。旧实例的 `closed` 一直为真，它进行中的尝试完成后会被 `discardConnection` 收掉 [读源码 `WSClient.discardConnection`]。同样的竞态，换成新实例后，假服务端只剩一条连接，最后 `close()` 后没有任何残留 [本机实测 `e3-races.mjs` R1 new-instance]。

**没有公开的“立即重连”方法**。`reConnect` 在 TypeScript 层面是 private。能用的只有两条路：`close()` 后再 `start()`，或者新建实例 [读源码]。

## 2. 怎么知道“此刻连上了”

**回调**：构造参数里有四个可选回调 [读源码 `ws-client/types.ts` `IConstructorParams`]：

| 回调 | 何时触发 |
|---|---|
| `onReady` | 第一次连上 |
| `onReconnecting` | 连上过之后掉线、进入重连 |
| `onReconnected` | 重连成功 |
| `onError(err)` | 开发包放弃连接 |

- 这些回调都没有参数，不带时刻。
- 回调里抛的错会被吞掉，并打一条 error 日志 [读源码 `WSClient.safeInvoke`；本机实测 `e7-robustness.mjs`：日志里有 “onReady callback threw”]。
- 这些回调是 1.62.0 随 `channel` 模块加进来的 [读源码 git 历史：提交 `0a8cba7` “feat: channel (#187)”]。

**“连上”指什么**：WebSocket 握手完成，也就是 `open` 事件。开发包在 `open` 时立刻发第一个 ping，然后触发回调。服务端没有另外的“就绪”帧 [读源码 `WSClient.connect`、`WSClient.reConnect`]。

**`start()` 不等连上**：它调 `reConnect(true)`，既不 await，也不返回它的 Promise，所以 `await start()` 立刻得到 `undefined` [读源码 `WSClient.start`]。实测 3 毫秒后就 resolve 了，此时状态是 `connecting`；`onReady` 在 317 毫秒后才来，假服务端的端点接口当时延迟 300 毫秒 [本机实测 `e1-lifecycle.mjs` A 段]。issue #183 报过这个问题，维护者回复 “Fixed in 1.62.0”，但 1.77.0 的 `start` 仍然不 await。所谓的修复其实是加了 `onReady` 等回调 [官方文档：GitHub issue larksuite/node-sdk#183；读源码]。

**可查询的状态**：`getConnectionStatus()` 返回 `{state, lastConnectTime, nextConnectTime, reconnectAttempts}`，`state` 取 `idle`、`connecting`、`connected`、`reconnecting`、`failed` 之一 [读源码 `WSClient.getConnectionStatus`、`WSClient.computeState`]。有三处要注意：

- `lastConnectTime` 是最近一次**尝试开始**的时刻，在调端点接口之前就记下了，不是连上的时刻。实测它比 `onReady`、`onReconnected` 早 307 到 317 毫秒，正好是一次端点请求加握手的时间 [读源码 `WSClient.reConnect` 里的 `tryConnect`；本机实测 `e1-lifecycle.mjs` A、B 段]。
- 在 `onReconnected` 回调里读到的 `state` 还是 `reconnecting`：`isConnecting` 要到回调之后才清。重连成功后 `nextConnectTime` 也不清，留的是旧值 [本机实测 `e1-lifecycle.mjs` B 段；读源码 `loopReConnect`]。
- `autoReconnect: false` 时掉线，`state` 会一直停在 `reconnecting`（见下）。

**开着 `autoReconnect` 时，它自己重连成功我们能知道**。`autoReconnect` 默认开启 [读源码 `WSClient` 构造函数]。
- 掉线时，收到 `close` 事件就调 `onReconnecting`，在等待重连之前。
- 重连成功调 `onReconnected`。
- 实测：服务端断开连接后 2 毫秒内来了 `onReconnecting`，约 300 毫秒后来了 `onReconnected` [本机实测 `e1-lifecycle.mjs` B 段]。
- 连上的时刻只能在回调里自己取 `Date.now()`。

例外：第一次连上之前的重连循环里不调 `onReconnecting`，循环成功时调的是 `onReady` [读源码 `reConnect`；本机实测 `e2-failures.mjs` F8：已重试 1 次，仍无任何回调]。同一实例重启时的偏差见第 1 项。

**连不上时**：下表是假服务端给出各种应答时开发包的表现 [本机实测 `e2-failures.mjs`、`e9-noautoreconnect.mjs`；读源码 `WSClient.pullConnectConfig`、`WSClient.reConnect`、`ws-client/enum.ts` `ErrorCode`]：

| 情形 | `start()` | 回调 | 之后 | 状态 |
|---|---|---|---|---|
| 端点接口连不上（ECONNREFUSED，F1） | 不抛错 | 无 | 打 error 日志，进重连循环 | `connecting` |
| 端点接口 HTTP 403（F6）、502（F9）、500（`e1-lifecycle.mjs` E 段），或返回体缺 `data`（F7） | 不抛错 | 无 | 同上 | `connecting` 或 `reconnecting` |
| 端点接口错误码 1000040343（internal_error，F4） | 不抛错 | 无 | 同上 | `connecting` |
| WebSocket 升级被拒（403，F8）、握手超时（F12） | 不抛错 | 无 | 同上 | `connecting` |
| 端点接口 HTTP 200，错误码非 0 且不是 1000040343，例如 514（auth_failed）、1（system_busy）、1000040350（超出连接数上限）（F2、F3、F5） | 不抛错 | `onError("pullConnectConfig failed: code=…, msg=…")` | 不再重试；在重连循环中途遇到也一样（F10） | `failed` |
| 服务端给的 `ReconnectCount` ≥ 0 且用完（F9） | — | `onError("WebSocket reconnect exhausted after N attempts")` | 之后服务恢复也不再尝试 | `failed` |
| `autoReconnect: false`，第一次就连不上（A2） | 不抛错 | `onError("WebSocket connect failed and autoReconnect is disabled")` | — | `failed` |
| `autoReconnect: false`，连上后掉线（A1） | — | **无回调，也无日志** | 不重连 | 停在 `reconnecting` |
| `appId` 不符合 `^cli_[0-9a-fA-F]{16}$`（F11） | 不抛错 | 无 | 只打一条 error 日志，不发任何请求 | `idle` |

- system_busy（错误码 1）也被当成致命错误，开发包从此停在 `failed`，不再自己重试。
- 只要不是凭据类的配置错误，端点请求抛出的任何异常都算可重试 [读源码 `pullConnectConfig` 的 `catch`]。所以真实的“网络不通”（DNS 失败、无路由）应和 ECONNREFUSED 一样进重连循环 [推断]。
- 凭据错时真飞书的端点接口回什么码、因而落在“致命”还是“可重试”，没测（第 11 节）。
- 日志会误导：开始时就连不上的几种情形里，开发包照样打 info 日志 “ws client ready” [本机实测 `e2-failures.mjs` F1、F4、F6、F7 的日志；读源码 `reConnect(true)` 失败分支之后的 `logger.info('[ws]', 'ws client ready')`]。官方文档却说“如成功启动长连接，控制台会打印 ws client ready”[官方文档 https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/handling-callbacks]。

**半开连接发现不了**：半开连接指对端已经没了，但本机 TCP 没收到 FIN 或 RST。
- 默认不设 `wsConfig.pingTimeout`，开发包永远发现不了半开连接：状态一直是 `connected`，没有回调，也没有日志 [本机实测 `e4-heartbeat.mjs` H3；官方文档：GitHub issue #233，尚未关闭]。
- 设了 `wsConfig.pingTimeout`（单位秒）后，发 ping 后这么久没收到任何帧，就 `terminate()` 连接，走正常重连，并触发 `onReconnecting`、`onReconnected` [读源码 `WSClient.armLiveness`、`WSClient.clearLiveness`；本机实测 `e4-heartbeat.mjs` H3 中 pingTimeout=1]。
- 看门狗在每次发 ping 时重新计时，所以 `pingTimeout` 要小于心跳间隔才起作用 [读源码 `armLiveness`]。
- `ws` 库没有开 TCP keepalive [读源码 `ws` `lib/websocket.js` `setSocket`：只调了 `setTimeout(0)` 和 `setNoDelay()`]。

## 3. Node 版心跳和重连的默认值；服务端下发 `ClientConfig` 覆盖时怎样

**客户端默认值**：ping 每 120 秒；重连次数 -1，即不限；重连间隔 120 秒；首次重连前随机等待，上限 30 秒 [读源码 `ws-client/ws-config.ts` 中 `WSConfig` 的 `ws` 初值；本机实测 `e4-heartbeat.mjs` H0 打印出的值]。和 Go、Python 版相同（`feishu-open-platform.md` §2.2）。

**这些默认值只在第一次拿到端点应答之前起作用**：
- 每次端点接口成功，开发包都用返回的 `ClientConfig.PingInterval`、`ReconnectCount`、`ReconnectInterval`、`ReconnectNonce` 整体覆盖这四个值（秒数乘 1000）[读源码 `WSClient.pullConnectConfig`]。
- 每个带负载的 pong 也整体覆盖一次 [读源码 `WSClient.handleControlData`]。
- 实测：端点接口给 PingInterval=1，随后 pong 给 2。ping 间隔先是 1000 毫秒，之后变成 2001、2002 毫秒；pong 里的四个值全部生效 [本机实测 `e4-heartbeat.mjs` H1]。
- pong 给的新间隔从下一次排定的 ping 起生效 [同上]。
- 重连循环只在开始时读一次间隔、次数和随机等待，循环中途的覆盖不影响本轮 [读源码 `WSClient.reConnect` 对 `this.wsConfig.getWS()` 的解构]。

**所以实际的心跳和重连节奏由飞书服务端决定，不由开发包决定**。真实服务端下发多少，没测（第 11 节）。issue #164 里维护者说“每次 try 的间隔是 90s”[官方文档：GitHub issue #164 维护者回复]，和 120 秒的默认值不同，说明服务端确实在覆盖这些值 [推断]。

**掉线后的节奏**：先随机等 0 到 `ReconnectNonce`，然后每隔 `ReconnectInterval` 试一次；每次尝试是一次端点请求加一次握手 [读源码 `reConnect`]。如果一开始就连不上，开发包还没拿到服务端参数，用的是默认值：第一次重试落在 0–30 秒内，之后每 120 秒一次。实测下一次尝试分别排在 12.8 秒后和 28.4 秒后 [本机实测 `e2-failures.mjs` F1、F6]。

**下发的值缺字段时没有兜底**：缺的字段算出来是 `undefined * 1000`，即 NaN；`setTimeout(NaN)` 按 1 毫秒执行，于是变成 ping 风暴、重连风暴 [本机实测 `e4-heartbeat.mjs`]：
- H2：pong 负载是 `{}` 时，0.5 秒内发了 408 个 ping，Node 打出 `TimeoutNaNWarning`。
- H4：端点给的 `ClientConfig` 是 `{}` 时，0.3 秒内发了 264 个 ping；掉线后 0.3 秒内调了 118 次端点接口。

真实服务端是否总是给全，没测；假服务端必须给全（第 9 项）。

**没有 pong 超时**，见第 2 项的半开连接。

## 4. 事件帧什么时候应答

**处理函数返回的 Promise 落定之后才应答** [读源码 `WSClient.handleEventData`]：
- 开发包 `await this.eventDispatcher.invoke(...)`，然后用 `sendMessage` 回一个响应帧。
- 响应帧的帧头沿用原帧，再加一个 `biz_rt`（处理耗时字段）。
- 负载是 `{"code":200}`；处理函数有返回值时，再加一个 `data`，值为返回值 JSON 的 base64。

| 处理函数的情形 | 应答 | 证据 |
|---|---|---|
| 立即返回 | 1 毫秒后 `{"code":200}` | 本机实测 `e5-events-cards.mjs` item 4 段 |
| 1.5 秒后返回 | 1503 毫秒后 `{"code":200}` | 同上 |
| 抛错（同步、异步都算） | `{"code":500}`，再打一条 error 日志 | 同上；`e7-robustness.mjs` U6 |
| 永不返回 | 永不应答，开发包不设超时 | 同上 |
| 返回一个对象 | `{"code":200,"data":<base64>}` | 同上 |
| 该事件类型没注册处理函数 | `{"code":200}` 加 `data`，`data` 是字符串 `"no <type> event handle"`，也就是按成功应答 | 同上；读源码 `dispatcher/event.ts` `EventDispatcher.invokeWithHandle` |

- **各帧并发处理，不排队**：慢的不挡快的，实测应答顺序是 fast、fast2、thr、ret、unknown、slow [本机实测 `e5-events-cards.mjs`]。同时在跑的处理函数个数没有上限 [读源码 `WSClient.communicate` 的 `message` 监听：每帧一个独立的 async 调用]。
- **`biz_rt` 是负数**：代码写的是开始时刻减结束时刻，处理 1.5 秒得到 -1501 [读源码 `handleEventData` 的 `String(startTime - endTime)`；本机实测]。服务端怎么用这个字段，不知道。
- **应答发到“当前连接”，不一定是收到这一帧的那条**：处理期间如果已经重连，应答就从新连接发出。实测在连接 0 上收到一帧，处理 4 秒，其间连接 0 被断开、重连成连接 1，应答出现在连接 1 上 [读源码 `WSClient.sendMessage` 取的是 `wsConfig.getWSInstance()`；本机实测 `e5-events-cards.mjs` slow card]。飞书收不收这种应答，没测。其间如果已 `close()`，就不应答。
- **分片**：开发包按 `message_id` 收齐 `sum` 片才处理；缺片的话，10 秒后从缓存清掉，不应答 [读源码 `ws-client/data-cache.ts` `DataCache.mergeData`、`DataCache.clearAtInterval`；本机实测 `e5-events-cards.mjs` fragmented 段]。

**飞书一侧**：官方文档说，长连接模式下收到消息后“需要在 3 秒内处理完成且不抛出异常，否则会触发超时重推机制”[官方文档 https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case]。按这句话推，有两点 [推断]：
- 处理超过 3 秒才应答的事件，会被重推。
- 应答 `code:500` 的事件，也会被重推。

重推的间隔见 `feishu-open-platform.md` 和需求 §6.1：离线时实测约 5 分 15 秒后补推。3 秒是否严格、500 之后多久重推，要实测（第 11 节）。

## 5. 卡片回调（`card.action.trigger`）经长连接到达时怎么应答

**走的路**：新版回调 `card.action.trigger` 以 `type=event` 的帧到达，和事件走同一条路：用同一个 `EventDispatcher`，`register({ 'card.action.trigger': fn })` 注册 [官方文档：Node 开发包“处理回调”页的长连接示例 https://open.feishu.cn/document/server-side-sdk/nodejs-sdk/handling-callbacks；需求 §6.1 实测收得到]。
- `type=card` 的帧（旧版协议）直接丢弃：既不处理，也不应答 [读源码 `handleEventData` 开头的 `if (type !== MessageType.event) return`；本机实测 `e5-events-cards.mjs` asCardFrame：无应答]。
- 旧版卡片回调本来也不支持长连接 [官方文档 同页“使用限制”]。
- `CardActionHandler` 只用于 HTTP 回调；`WSClient.start` 只收 `EventDispatcher` [读源码 `dispatcher/card.ts`、`WSClient.start` 的签名]。

**处理函数收到什么**：一个拍平的对象。`header` 和 `event` 的字段都合并到顶层，实测键为 `schema, event_id, token, create_time, event_type, tenant_key, app_id, operator, action, host, context` [读源码 `dispatcher/request-handle.ts` `RequestHandle.parse`；本机实测 `e5-events-cards.mjs` 打印的键]。
- 同名字段 `event` 的覆盖 `header` 的。所以顶层的 `token` 是卡片更新用的凭证（`event.token`），不是 Verification Token。
- 事件类型另存在一个 Symbol 键上。
- 长连接这条路不验签、不解密（`needCheck: false`）[读源码 `handleEventData`]。
- 回传参数 `action.value` 只支持对象，不支持字符串 [官方文档 Node“处理回调”页“注意事项”]。

**返回值怎么写回**：和第 4 项一样，`JSON.stringify(返回值)` 的 base64 放进响应帧负载的 `data`，`code` 为 200。形状照官方文档“卡片回传交互回调”的“响应回调的结构体”[官方文档 https://open.feishu.cn/document/feishu-cards/card-callback-communication]：

| 处理函数返回 | 响应帧负载（`data` 已解码） | 证据 |
|---|---|---|
| 提示：`{ toast: { type: 'success'\|'info'\|'warning'\|'error', content, i18n? } }` | `{"code":200, data: {"toast":{…}}}` | 本机实测 `e5-events-cards.mjs` toast；形状见官方文档 |
| 换卡片（JSON）：`{ toast?, card: { type: 'raw', data: <卡片 JSON> } }` | 原样写回 | 本机实测 card；官方文档 |
| 换卡片（模板）：`{ toast?, card: { type: 'template', data: { template_id, template_version_name?, template_variable? } } }` | 原样写回 [推断：开发包不看内容] | 官方文档 |
| `undefined`、`null` 或空串 | `{"code":200}`，没有 `data` | 本机实测 none |
| 抛错 | `{"code":500}`，没有 `data` | 本机实测 throw |
| 4 秒后才返回 | 4003 毫秒后照常发出，开发包不设时限 | 本机实测 slow |
| 没注册 `card.action.trigger` | `{"code":200}` 加 `data`，`data` 是字符串 `"no card.action.trigger event handle"` | 读源码，同第 4 项 |

- 原卡片是 JSON 2.0 时，换上的卡片也必须是 2.0，否则报 200830 [官方文档 同页错误码表]。
- 没注册时那个字符串 `data`，飞书大概会当作“响应体格式错误”（200672）处理 [推断：文档要求响应体是对象]。

**飞书一侧**：文档要求 3 秒内响应。错误码表里写的是：超时报 200341，回调服务返回非 200 的 HTTP 状态报 200671，响应体格式错报 200672 [官方文档 同页]。这张表是按 HTTP 回调写的。长连接上回 `code:500`、超过 3 秒才回、返回 `undefined`，飞书里分别显示什么，要实测（第 11 节，并进票 14 的 V11）。需求 §6.1 只测过返回 toast 的情形：提示正常弹出。

## 6. 事件分发器能不能在 `start` 之后更换、增删处理函数

**能，随时生效** [读源码 `dispatcher/event.ts`]：
- `EventDispatcher` 把处理函数存在一个 `Map`（`handles`）里，每来一帧现查（`EventDispatcher.invokeWithHandle`）。
- `register` 可以随时加或替换；替换已有的会打一条 warn（`EventDispatcher.register`）。
- `unregister` 可以随时删，1.74.0 起才有（`EventDispatcher.unregister`）。

实测连上之后注册、删除、替换，下一帧马上按新的状态分发 [本机实测 `e5-events-cards.mjs` item 6 段]：
- 注册前：按“没注册”应答。
- 注册后：处理了 1 次。
- 删除后：又回到“没注册”。
- 替换 `card.action.trigger`：新函数的返回值被写回。

`WSClient` 持有 `start` 时交给它的那个分发器对象。要换成另一个分发器对象，只能再 `start` 一次，而同一实例上再 `start` 有第 1 项的孤儿连接问题 [读源码 `WSClient.start` 里设 `this.eventDispatcher`]。

分发器还内置一个 `app_ticket` 处理函数（商店应用用），删掉它会打 warn [读源码 `EventDispatcher.registerAppTicketHandle`]。

## 7. `Client` 调开放接口：状态码、响应头、错误码、重试、令牌

**成功时只拿得到响应体**：
- 默认的 HTTP 实例是一个 axios 实例，它的响应拦截器返回 `resp.data`。生成的接口方法（如 `client.im.v1.message.create`）把它原样交回，所以拿不到 HTTP 状态码和响应头 [读源码 `http/index.ts` 的 `interceptors.response.use`、`code-gen/projects/im.ts` 的 `message.create`；本机实测 `e6-client.mjs` C1：只有 `{code, msg, data}`]。
- 拦截器有个 `$return_headers` 开关能带回响应头，但只有少数下载类方法（drive、baike 下若干个）用了它 [读源码]。

**失败时拿得到**：HTTP 非 2xx 时 axios 抛 `AxiosError`，生成的方法打一条 error 日志后原样再抛。调用方可以从 `e.response.status`、`e.response.headers['x-ogw-ratelimit-reset']`、`e.response.data.code` 分别拿到状态码、响应头和飞书错误码 [本机实测 `e6-client.mjs`]：

| 假服务端应答 | 调用方看到 | 请求次数 |
|---|---|---|
| 429，`x-ogw-ratelimit-reset: 3`，`code: 99991400` | 抛 `AxiosError`：`status` 429，`x-ogw-ratelimit-reset` 为 `"3"`，`data.code` 为 99991400 | 1 |
| 400，`code: 230020` | 抛 `AxiosError`：`status` 400，`data.code` 为 230020 | 1 |
| 500 | 抛 `AxiosError`：`code` 为 `ERR_BAD_RESPONSE`，`status` 500 | 1 |
| 400，`code: 99991663`（令牌无效） | 抛 `AxiosError` | 1 |
| 200，`code: 230002` | **不抛**，正常返回 `{code: 230002, msg}`，要调用方自己判 `code` | 1 |
| 连不上 | 抛错：`code` 为 `ECONNREFUSED`，没有 `response` | 1 |

官方频控文档的说法：限流时返回 HTTP 429（部分旧接口是 400）、错误码 99991400，失败响应的响应头 `x-ogw-ratelimit-reset` 给出建议等待的秒数 [官方文档 https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control]。

**不重试**：上表每种失败都只发了 1 次请求 [本机实测；读源码 `client/client.ts` 和 `code-gen` 生成的方法里都没有重试逻辑]。开发包里的 `channel/outbound/retry.ts` 属于另一个高层模块 `LarkChannel`，不作用于 `Client`。

**默认没有请求超时**：服务端不回时，调用一直挂着；实测 2 秒后仍未落定 [本机实测 `e6-client.mjs`；读源码 `http/index.ts` 的 `axios.create()` 没设 timeout]。可以传自己的 `httpInstance`，比如一个带 `timeout` 的 axios 实例：
- 生成的方法把它的返回值原样交回。实测 500 毫秒超时时报 `ECONNABORTED`；让实例返回 `{status, headers, body}`，调用方就拿到了状态码和响应头 [本机实测 `e6-client.mjs`]。
- 取令牌也走同一个实例，并期待拿到响应体 [读源码 `client/token-manager.ts` `TokenManager.requestToken`]。

**令牌怎么缓存和刷新**：

- 第一次调接口时才去取，没有后台刷新的定时器；取到后放进缓存，过期时间按 `expire` 提前 3 分钟 [读源码 `TokenManager.getCustomTenantAccessToken`]。
- 默认缓存是整个进程共用的 `internalCache`，按 appId 分区。同一 appId 的所有 `Client` 共用一个令牌，哪怕各自的 `domain` 不同 [读源码 `utils/default-cache.ts`、`client/client.ts`]。实测第二个 `Client` 指向另一台假服务，没有去取令牌，直接用了第一台发的 `t-5` [本机实测 `e6-client.mjs`]。给每个 `Client` 传 `cache: new DefaultCache()` 就能隔开 [同上]。
- 冷启动时的并发请求不合并：5 个并发调用发了 5 次令牌请求 [本机实测]。
- 服务端回“令牌无效”（99991663）时不清缓存、不重取，下一次调用照用旧令牌，直到本地按时间算出过期 [本机实测；读源码：`client/` 下没有处理这类错误码的代码]。
- 令牌接口 HTTP 200 但错误码非 0（如 10003）：抛出 `Error("failed to get tenant_access_token, code: 10003, msg: …")`，业务请求不会发出 [本机实测]。
- `disableTokenCache: true` 的实际效果是“不自动带令牌”，不是“不缓存” [读源码 `Client.formatPayload`]。
- 飞书一侧：令牌最长有效 2 小时；剩余不足 30 分钟时再取，会得到一个新令牌，新旧两个同时有效 [官方文档 https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal]。

**日志里的敏感内容**：

- 令牌接口在 HTTP 层失败（如 500）时，`TokenManager.requestToken` 把整个 `AxiosError` 交给 `logger.error`。`AxiosError` 的 `config.data` 是 `{"app_id":…,"app_secret":…}`，于是 App Secret 原文进了日志；默认 logger 会把它打到 `console.log` [读源码 `TokenManager.requestToken`；本机实测 `e6-client.mjs`、`e6b-secret-line.mjs`：自定义 logger 收到的行和默认 `console.log` 的输出里都有密钥]。
- 业务接口失败的 error 日志带请求体，例如消息正文，因为 `formatErrors` 取了 `config.data`；不带 `Authorization` 头 [读源码 `client/utils/format-errors.ts` `formatErrors`；本机实测]。
- 日志级别为 debug 时，`WSClient` 会记下带 ticket 的长连接地址 [读源码 `pullConnectConfig` 的 debug 日志]。
- 日志接口的形状：`LoggerProxy` 把所有参数装进一个数组，再传给 logger 的方法，即 `logger.error([...])` [读源码 `logger/logger-proxy.ts`]。
- 默认级别是 info：每次 `start()` 打一大段“长连接只支持自建应用”的说明，`EventDispatcher`、`Client` 构造时各打一行 [读源码；本机实测]。

## 8. 开发包会不会留下没人接的异常

**实测没有**：每个实验脚本都挂了全局监听，下面这些情形都没有出现 uncaughtException 或 unhandledRejection [本机实测 `e1`–`e7`、`e9`]：
- 端点接口不可达、HTTP 错误、致命错误码。
- 握手被拒、握手超时、握手中 `close()`、重连循环中 `close()`。
- 服务端发来非 protobuf 数据、文本帧、坏的 pong、`sum=0` 的分片、非 JSON 的负载。
- 处理函数同步抛错、异步抛错、永不返回；回调里抛错。
- 优雅关闭时对端不回应，之后又 reset 连接。

坏帧都只打一条 error 日志，连接保持不断 [本机实测 `e7-robustness.mjs` U1–U6]。

**源码里的防护**：
- 入站帧的处理整体包在 try/catch 里，1.73.3 起才有（issue #201）[读源码 `WSClient.communicate`]。
- 要丢弃的 socket 会留一个错误监听，1.73.1 起才有（issue #197、#219）[读源码 `WSClient.detachSocket`]。在这之前，迟到的 `error` 事件没人监听，会直接打崩进程 [官方文档：GitHub issue #197 维护者回复]。

**仍有的口子**：

1. **我们传入的 logger 抛错**：开发包在 catch 里调 `logger.error`，logger 再抛错，就成了 unhandledRejection [本机实测 `e7-robustness.mjs` U10]。
2. **浮空的 Promise**：`start` 里的 `reConnect(true)`、`close` 事件里的 `reConnect()`、重连定时器里的 `loopReConnect`，都没有被 await 或 catch [读源码]。按 1.77.0 的代码，它们内部每一步都自己吞了错，读不出会 reject 的路径 [推断]。
   - issue #234（尚未关闭）报告，在 Bun 上端点请求可能永远挂住，使重连停摆；还提到 `tryConnect` 的 reject 可能逃出这些循环 [官方文档：GitHub issue #234]。
   - Node 上开发包给端点请求设了 15 秒超时 [读源码]。axios 在 Node 上的 `timeout` 是 socket 空闲超时，挂住不回的服务端会触发它 [推断]。
3. **不是异常、但同样会留下东西的**：第 1 项的孤儿连接、不设 `handshakeTimeoutMs` 时不限时的握手、第 3 项的 NaN 风暴，以及 Node 的 `TimeoutNaNWarning` 进程警告。
4. **服务端发来负载为 JSON `null` 的事件帧**：静默丢弃，不应答，trace 级别下也没有一行提到它 [本机实测 `e7b-null-payload.mjs`；读源码 `handleEventData` 的 `if (!mergedData) return`]。

**`Client` 不在后台起 Promise**：它的失败都以 reject 交给调用方 [读源码 `Client.request` 和生成的方法]；没有 catch 是调用方自己的事。

**载入开发包本身不起定时器**：`require` 之后的活跃资源只有标准输出 [本机实测 `e8-load.mjs`]。

## 9. 能不能把开放接口和长连接的地址指到别处

**能，所有实验都是这么做的** [本机实测 `e1`–`e9`]：
- **`domain`**：`WSClient` 和 `Client` 都接受，任意字符串原样使用，`http://127.0.0.1:端口` 也可以 [读源码 `utils/format-domain.ts` `formatDomain`]。`WSClient` 用它拼端点接口 `${domain}/callback/ws/endpoint`；`Client` 用它拼令牌接口和全部开放接口 [读源码 `ws-client/ws-config.ts` `WSConfig.wsConfigUrl`、`TokenManager`、生成的方法]。
- **WebSocket 地址**：开发包原样连端点接口返回的 `data.URL`。所以假端点返回 `ws://127.0.0.1:端口/…`，就连到了本机，不需要 TLS [读源码 `pullConnectConfig`；本机实测]。
- **`connectionHost`**：1.76.0 起有，只改 WebSocket 地址的主机和端口 [读源码 `ws-client/connection-config.ts` `buildConnectionUrl`]。
- **注入口**：两者都能注入 `httpInstance`；`agent` 会传给 `ws` [读源码]。WebSocket 本身没有注入口（`WSClient.connect` 直接 `new WebSocket`），所以假长连接必须是一个真的本机 WebSocket 服务 [读源码]。

**假服务端要守的规矩**（违反了会出事，都实测过）：

- `appId` 必须匹配 `^cli_[0-9a-fA-F]{16}$`，否则 `start` 静默不连 [`e2-failures.mjs` F11]。
- 端点接口应答 `{code:0, data:{URL, ClientConfig:{PingInterval, ReconnectCount, ReconnectInterval, ReconnectNonce}}}`，四个值都要给（单位秒）；pong 也要带同样的 JSON 负载。缺了就会出现 NaN 风暴 [`e4-heartbeat.mjs` H2、H4]。
- `URL` 的查询串里要有 `service_id`，开发包发 ping 时要用 [读源码 `pullConnectConfig` 用 `qs.parse(URL)` 取 `service_id`]。
- 帧格式是 protobuf 的 `pbbp2.Frame`，各字段的编号和类型：

  | 编号 | 字段 | 类型 |
  |---|---|---|
  | 1 | SeqID | uint64 |
  | 2 | LogID | uint64 |
  | 3 | service | int32 |
  | 4 | method | int32，0 为控制帧、1 为数据帧 |
  | 5 | headers | 可重复的 {key=1, value=2} |
  | 6 | payloadEncoding | string |
  | 7 | payloadType | string |
  | 8 | payload | bytes |
  | 9 | LogIDNew | string |

  数据帧的帧头要有 `type`、`message_id`、`sum`、`seq`、`trace_id` [读源码 `ws-client/proto-buf/pbbp2.js`、`ws-client/enum.ts`]。`exp/fake.mjs` 照此实现，开发包能正常和它收发。
- 令牌缓存是进程级的。测试之间要隔开，就给每个 `Client` 传自己的 `cache` [`e6-client.mjs`]。

## 10. 选哪个版本，带进来哪些依赖

**更正（2026-12-16，主会话）**：下面写“1.78.0 还没发布到 npm”，是因为调研时 `npm view` 查的是本机配置的公司镜像，它落后于公共 registry。公共 registry（`registry.npmjs.org`）上，1.78.0 已在 2026-12-14 发布，是 latest。票 13 在测试应用上实测时装的就是 1.78.0，长连接收事件、撤回事件、表情事件都正常（`feishu-recall-and-reaction.md`）。M5 定用 1.78.0（票 01 的 Answer）。本文其余结论是读 1.77.0 源码、实测 1.77.0 得出的；1.78.0 只多出下面两样，本项目用不到；门槛里对本机假飞书服务的测试（票 04）会在 1.78.0 上重新覆盖本文依赖的那些行为。

**调研时选的是 1.77.0**：
- 公司镜像上的最新版是 1.77.0（2026-11-23 发布），就是 2026-12-05 实测过的版本，本次读源码和实测用的也是它 [2026-12-16 `npm view @larksuiteoapi/node-sdk dist-tags time`，查的是公司镜像]。
- GitHub 主干已到 1.78.0（提交 `210f32a`，2026-12-14），还没发布到 npm。它比 1.77.0 只多两样，都和本项目无关 [读源码 `git diff 4f69725 210f32a`]：
  - 长连接可以用 tenant_access_token 建连（`tenantAccessTokenProvider`，端点改为 `/callback/ws/v2/endpoint`）。
  - 显式指定 OAuth audience。
- 1.77.0 之前，有这些和本项目有关的修复或新增 [读源码 git 历史]，所以更旧的版本不考虑：
  - 1.73.1：被丢弃的连接迟到的错误不再打崩进程；握手中 `close()` 不再复活重连（#197、#219）。
  - 1.73.3：坏帧记日志，不再静默丢掉（#201）。
  - 1.74.0：加了 `unregister`。
  - 1.76.0：加了 `connectionHost`、`connectionHeaders`。
- 进仓库时写成 `"@larksuiteoapi/node-sdk": "1.77.0"`，不带 `^`。开发包声明自己的依赖用的是 `^` 范围，实际版本由 `package-lock.json` 固定。

**依赖**：2026-12-16 从公共 registry 装出，共 51 个包。
- 直接依赖 7 个（括号里是开发包声明的范围）：axios 1.22.0（^1.16.0）、ws 8.23.2（^8.19.0）、protobufjs 7.6.6（^7.2.6）、qs 6.17.2（^6.14.2）、lodash.merge 4.6.2、lodash.pickby 4.6.0、lodash.identity 3.0.0。
- 间接依赖：完整清单见附录 B。其中要留意的一个：`@types/node` 26.6.12 是 protobufjs 的正式依赖，而仓库现在用 26.6.11。
- 许可证：MIT、BSD-3-Clause、Apache-2.0。
- 安装脚本：只有 protobufjs 有 postinstall，作用只是检查依赖方的版本写法并打警告。本次用 `--ignore-scripts` 装，开发包照常工作 [读源码 `protobufjs/scripts/postinstall.js`；本机实测]。`ws` 的可选依赖 bufferutil、utf-8-validate 没装，不影响使用。

**进仓库的代价** [本机实测 `e8-load.mjs`、`exp/tscheck/`]：
- 安装体积 41 MB。其中开发包自身 30 MB：类型声明 `types/index.d.ts` 17.7 MB，`lib/index.js` 6.3 MB。
- 载入：`require` 约 47 毫秒（三次 46–48），常驻内存多出约 50 MB。
- 包里没有 `exports` 字段，`main` 指向 CommonJS 的 `lib/index.js`。在 `"type": "module"` 的代码里，`import { WSClient, EventDispatcher, Client } from '@larksuiteoapi/node-sdk'` 能拿到具名导出（`tscheck/b.mjs`）。
- 用仓库的 TypeScript 7.0.2 和 `tsconfig.base.json`（含 `exactOptionalPropertyTypes`、`skipLibCheck: true`），检查一个调用了 `WSClient`、`EventDispatcher` 和 `message.create` 的样例文件：没有错误，用时 0.15 秒（`tscheck/a.ts`）。

## 11. 要到真飞书上测的

下面各项读源码和本机实测都定不了，打算并进票 14 的 V11 实测（V11 是规格 §21 待验证的第 11 项：`uuid` 去重和卡片回调的应答时限）。做法：在会话临时目录写一个只连测试应用的小程序，用开发包 1.77.0；读钥匙串里的真密钥之前先告诉用户。发消息、点按钮，用浏览器档案代用户操作（用户 2026-12-05 已同意，需求 §1.6 第 5 条）。

1. **卡片回调的应答时限和失败表现**：V11 已列了处理函数在 2、2.9、3.1、5 秒后应答。再加四种处理函数：抛错（开发包回 `code:500`）、返回 `undefined`、返回 `card` 换卡片、没注册处理函数。每种都看三样：网页上有没有提示，卡片变没变，飞书报哪个错误码（200341、200671、200672 等）。
2. **事件应答和重推**：`im.message.receive_v1` 的处理函数分别做到：立即返回、4 秒后返回、抛错。看同一个 `event_id` 会不会再到、隔多久到。这能回答 3 秒是否严格、`code:500` 会不会重推。
3. **服务端下发的心跳和重连参数**：在 `onReady` 里，以及第一个 pong 之后，各打印一次 `wsClient.wsConfig.getWS()` 中的 `pingInterval`、`reconnectInterval`、`reconnectNonce`、`reconnectCount`。这是私有字段，但运行时读得到。不需要用户配合。
4. **凭据错时端点接口回什么**：用测试应用的 App ID 加一个故意写错的密钥去建连，看开发包是调 `onError`（报的是 514、403 还是别的码），还是进了重连循环。不用读钥匙串。
5. （可选）**应答从新连接发出时，飞书认不认**：让处理函数拖 2 秒，其间用 `wsClient.wsConfig.getWSInstance().terminate()` 触发开发包自己重连，看这条事件会不会被重推。
6. （可选，票 06 用）**两个实例同时在线时谁收到事件**：文档说集群模式下随机给其中一个；可以在新旧两个实例同时在线的几秒里连发几条消息，看各落到哪个实例。

半开连接在真实网络上（合盖睡眠）的表现，归 M10，不在 M5 测。

## 12. 对后面的票意味着什么

只列事实带来的约束，不替后面的票做决定。

**长连接的断开、重建、换代**（票 06）
- 开发包没有公开的“立即重连”。能用的只有两条路：`close()` 后再 `start()`，或丢掉实例、新建一个。
- 同一实例在连接尝试进行中被 `close()` 又 `start()`，或者连调两次 `start()`，会留下一条关不掉、还在分发事件的孤儿连接；新建实例没有这个问题。
- `close()` 收不掉进行中的那次尝试：端点请求最长 15 秒；不设 `handshakeTimeoutMs` 时，握手不限时。它们结束后会自己丢弃。
- 默认的优雅关闭最长要挂 30 秒，`force` 是立即关闭。
- 同一应用有两条连接同时在线时，飞书把每条消息随机推给其中一条 [官方文档，见第 4 节的链接]。新旧连接重叠的那段时间里，事件可能落到旧实例上。
- 处理函数在 `close()` 之后才落定的，不应答。开发包自动重连期间落定的，应答从新连接发出，飞书认不认未知。
- 处理函数可以随时 `register`、`unregister`；换成另一个分发器对象，只能重新 `start`。

**连接时刻和状态**（票 07、08）
- 有回调能知道连上和掉线：首次连上 `onReady`，掉线 `onReconnecting`，自动重连成功 `onReconnected`。回调都不带时刻，只能在回调里取本地时钟。
- `start()` 立即返回，不表示已经连上；`onReady` 之前收不到事件。
- `getConnectionStatus().lastConnectTime` 是尝试开始的时刻，不是连上的时刻。在 `onReconnected` 回调里读 `state`，得到的是 `reconnecting`。
- 同一实例 close 后再 start，第一次连上可能报成 `onReconnected`。
- `autoReconnect: false` 时，掉线没有任何信号，`state` 卡在 `reconnecting`。
- 默认发现不了半开连接，状态一直是 `connected`。只有设了 `wsConfig.pingTimeout`，并且它小于服务端下发的 `PingInterval`，才发现得了。真实的 `PingInterval` 没测。
- 可重试的失败没有回调，只有日志；日志里还会出现误导人的 “ws client ready”。致命错误码和重连次数用完时调 `onError`，此后开发包永久停在 `failed`，不再自己尝试。system_busy 也算致命。
- `appId` 格式不对时，`start` 静默不连，也没有回调。

**收消息的应答**（票 09）
- 应答时机就是处理函数落定的时刻：抛错回 500；不返回就永不应答；开发包不设超时。
- 没注册处理函数的事件按成功应答，飞书不会重推。
- 飞书要求 3 秒内应答，否则重推 [官方文档]。
- 各帧的处理函数并发执行，没有上限，完成顺序不固定。

**卡片回调的应答**（票 10）
- 处理函数的返回值整体 JSON 序列化后写回，形状要照文档：`{toast}`、`{card:{type:'raw', data}}`、`{card:{type:'template', data}}`。返回 `undefined` 时只回 `code:200`。
- 处理函数抛错时回 `code:500`；开发包不设时限，迟到的应答照样发出。
- 处理函数收到的是拍平的对象，顶层的 `token` 是卡片更新凭证。
- 只有 `type=event` 的帧会被处理。

**发送队列和 `feishu` 服务接口**（票 02、03）
- `Client` 不重试，默认也没有超时。
- 限流（429，或旧接口的 400）以 `AxiosError` 抛出，`e.response.status`、`e.response.headers['x-ogw-ratelimit-reset']`、`e.response.data.code` 都读得到。
- HTTP 200 的业务错误码不会抛出，要看返回体里的 `code`。
- 成功时拿不到响应头，除非自带 `httpInstance`。
- 令牌：懒取，提前 3 分钟过期；收到 99991663 不会重取；冷启动时并发调用会各取一次。

**测试接缝**（票 04）
- `domain` 可以指向本机，WebSocket 地址由假端点给出；WebSocket 没有注入口，需要一个真的本机 WebSocket 服务。
- 假服务端要守第 9 节的规矩：`appId` 格式、完整的 `ClientConfig`、pong 带负载、`service_id`、帧格式。
- 令牌缓存是进程级共享的，每个 `Client` 要自带 `cache` 才能隔开。
- 开发包默认往 console 打 info 日志，每次 `start` 打一大段；要传自己的 logger，而且这个 logger 不能抛错。

**凭据**（票 05）
- App Secret 会在两处发出去：每次建连的端点请求体，和令牌请求体。
- 令牌接口在 HTTP 层失败时，App Secret 原文会进 error 日志。业务接口失败时，日志里带请求体（消息正文）。
- 凭据错在长连接上落成 `onError` 还是重连循环，取决于真飞书返回的错误码，没测。
- 凭据错在 `Client` 上：令牌接口回 HTTP 200 加非 0 码，第一次调用时以 `Error` 抛出。

**版本**
- 固定 `@larksuiteoapi/node-sdk` 1.77.0。

## 13. 没查到或没把握的

- 第 11 节各项：飞书服务端的行为，包括时限、重推，以及应答 500、迟到应答、应答走错连接时怎么处理；真实的 `ClientConfig` 取值；凭据错时的错误码。
- 第 8 项“没有会 reject 的路径”，是读 1.77.0 源码得出的推断。实测只覆盖了上面列出的那些情形；Bun 或代理环境下的停摆（issue #234）没有测。
- `biz_rt` 是负数，服务端拿它做什么，不知道。
- 代理：axios 会读 `http_proxy`、`https_proxy`、`all_proxy`、`no_proxy` 环境变量 [读源码 axios 1.22.0 `lib/adapters/http.js` 调 `lib/helpers/proxyFromEnv.js` 的 `getProxyForUrl`]，而长连接只用传入的 `agent` [读源码 `WSClient.connect`]。所以在设了代理环境变量的机器上，端点请求、开放接口和长连接可能走不同的路；实际影响没测。

## 附录 A：实验一览

| 脚本 | 对应项 | 场景 | 关键结果 |
|---|---|---|---|
| `e1-lifecycle.mjs` | 1、2 | A：`start` 的时机；B：服务端断开后自动重连；C：`close`；D：同一实例重启；E：重启时首次尝试失败；F：新建实例 | `start` 3 毫秒 resolve；`onReady` 在 317 毫秒；`onReconnecting` 在 2 毫秒内、`onReconnected` 约 300 毫秒后；`close` 后无请求、无残留；E 报成 `onReconnecting`+`onReconnected` |
| `e2-failures.mjs` | 2 | F1–F12：各种连不上 | 见第 2 节的表 |
| `e3-races.mjs` | 1 | R1：重连尝试进行中 `close` 再 `start`（同一实例 / 新实例）；R2：首次端点请求中 `close` | 同一实例留下孤儿连接，事件被重复处理，`close` 后仍开着并留 `Timeout`；新实例干净；R2 干净 |
| `e4-heartbeat.mjs` | 3、2 | H0：默认值；H1：端点和 pong 的覆盖；H2：pong `{}`；H3：静默的服务端，带不带 `pingTimeout`；H4：`ClientConfig` `{}` | 间隔 1000→2001→2002；408 ping/0.5 秒；不设 `pingTimeout` 时一直 `connected`；设了 1 秒就重连；118 次端点请求/0.3 秒 |
| `e5-events-cards.mjs` | 4、5、6 | 事件应答；卡片回调；分片；运行中增删处理函数；`close` 后才落定 | 见第 4、5、6 节 |
| `e6-client.mjs`、`e6b-secret-line.mjs` | 7 | 成功和各种失败；并发取令牌；跨实例的令牌缓存；日志内容；超时 | 见第 7 节 |
| `e7-robustness.mjs` | 8、1 | U1–U7：坏帧；U8：优雅关闭时对端不回；U9：两次 `start`；U10：logger 抛错 | 只有 U10 出现 unhandledRejection；U9 留下孤儿连接 |
| `e7b-null-payload.mjs` | 8 | 负载为 JSON `null` 的事件帧 | 不应答、无日志 |
| `e8-load.mjs`、`tscheck/` | 10 | 载入耗时和内存、ESM 导入、类型检查 | 约 47 毫秒、约 50 MB；具名导出可用；tsc 0.15 秒无错 |
| `e9-noautoreconnect.mjs` | 2 | `autoReconnect: false` 时掉线、首连失败 | 掉线无信号、状态卡在 `reconnecting`；首连失败调 `onError` |

## 附录 B：1.77.0 的完整依赖清单（2026-12-16 装出，共 51 个包）

@larksuiteoapi/node-sdk 1.77.0、@protobufjs/aspromise 1.1.2、@protobufjs/base64 1.1.2、@protobufjs/codegen 2.0.5、@protobufjs/eventemitter 1.1.1、@protobufjs/fetch 1.1.1、@protobufjs/float 1.0.2、@protobufjs/path 1.1.2、@protobufjs/pool 1.1.0、@protobufjs/utf8 1.1.2、@types/node 26.6.12、agent-base 6.0.2、asynckit 0.4.0、axios 1.22.0、call-bind-apply-helpers 1.0.2、call-bound 1.0.4、combined-stream 1.0.8、debug 4.4.3、delayed-stream 1.0.0、dunder-proto 1.0.1、es-define-property 1.0.1、es-errors 1.3.0、es-object-atoms 1.1.2、es-set-tostringtag 2.1.0、follow-redirects 1.16.3、form-data 4.0.7、function-bind 1.1.2、get-intrinsic 1.3.0、get-proto 1.0.1、gopd 1.2.0、has-symbols 1.1.0、has-tostringtag 1.0.2、hasown 2.0.4、https-proxy-agent 5.0.1、lodash.identity 3.0.0、lodash.merge 4.6.2、lodash.pickby 4.6.0、long 5.3.2、math-intrinsics 1.1.0、mime-db 1.52.0、mime-types 2.1.35、ms 2.1.3、object-inspect 1.14.0、protobufjs 7.6.6、qs 6.17.2、side-channel 1.1.1、side-channel-list 1.0.1、side-channel-map 1.0.1、side-channel-weakmap 1.0.2、undici-types 8.9.0、ws 8.23.2。
