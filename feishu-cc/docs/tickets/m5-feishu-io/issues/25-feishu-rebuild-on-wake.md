# 25: `feishu` 插件：唤醒立即重建

Status: resolved
Blocked by: 15, 24

## 做成什么

电脑醒来或时钟跳变时，`feishu` 插件不等心跳超时，立即重建长连接（需求 §3.7）。真的电源辅助程序和 `power` 插件在 M10，M5 先定下 `power.event` 的契约，用一个名叫 `power` 的夹具插件发模拟事件测。做完之后：

- `src/plugins/power/contract.ts` 放 `power.event` 的钩子对象（id 是 `power/event`，规格 §5.4“钩子的 id”）和事件的类型（即将睡眠、唤醒（完整唤醒或后台短暂唤醒）、电源来源变化、时钟跳变）；这个目录在 M10 之前只有契约，没有 `index.ts`，加载器不把它当插件。
- `feishu` 挂 `power.event`，`optional` 里写这个钩子本身 `power/event`（不是插件名 `power`）：没装 `power` 时 `feishu` 是 `active`，没有 `degraded` 的理由。
- 收到完整唤醒或时钟跳变时，用票 24 的“先建后关”重建：新建一个开发包实例，等它连上，再关掉所有更早的实例；连续唤醒也只剩一条。
- 重建期间，旧连接上还在来的事件带旧实例的连上时刻，新连接上来的带新实例的。
- 后台短暂唤醒不重建，即将睡眠、电源来源变化也不做什么：后台短暂唤醒时不连接、睡前断开，都是 M10 的事（规格 §13.6）。
- M10 之前，配置里写了 `plugins.power` 会得到宿主提示“plugins 下的 power 没有对应的插件目录，已忽略”（规格 §3.1 写明的代价）。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §8.1“重建：先建后关”的第 1 个时机；§3.1 最后一条（`power.event` 为什么放在 `src/plugins/power/contract.ts`、代价）；§5.4 观察表的 `power.event` 一行、“谁的钩子”和“钩子的 id”；§19“M5 的接缝”第 3 点；§13.6（后台短暂唤醒不连接）。
- 计划 M5 第 2 条第 5 点。
- 决策票 06 第 4、5 条。
- 票 15（内核：`optional` 写了钩子时种类不符照样报）做完之后，`feishu` 挂的种类和夹具发布的不一致会显示 `degraded`，本票的测试要看到相符时是 `active`。

## 在哪里测

brief 的第 1 处接缝：经构造函数换上假的长连接端口和假时钟，由名叫 `feishu` 的夹具插件装上；另一个夹具插件名叫 `power`，从 `src/plugins/power/contract.ts` 导入钩子对象并发布它，测试能叫它发出各种事件。从“启动桥接程序”入口测：

- 没有 `power` 夹具时 `feishu` 是 `active`、理由为空；
- 完整唤醒：实例数峰值 2、最后 1，新实例连上之前旧的没关；
- 连续两次完整唤醒（第一次的新实例还没连上就来第二次）：最后 1 个实例，没有孤儿；
- 时钟跳变：同完整唤醒；
- 后台短暂唤醒、即将睡眠、电源来源变化：实例数不变；
- 重建期间旧实例来一条事件、新实例来一条事件，各带各的连上时刻；
- 加载器：`src/plugins/` 下的 `power` 目录不被当成插件（命令行的测试照旧）；配置写了 `plugins.power` 时有那条宿主提示。

门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] `src/plugins/power/contract.ts` 导出 `power.event` 的钩子对象（id `power/event`）和事件类型，目录里没有 `index.ts`；`feishu` 插件和 `power` 夹具都从这里导入。
- [x] 没装 `power` 时，`feishu` 插件的状态是 `active`，`explain()` 里没有理由。
- [x] `power` 夹具发出完整唤醒后，新建一个开发包实例，等它连上才关掉旧的；过程中实例数最多 2，最后 1。
- [x] 连续两次完整唤醒，最后只剩 1 个实例，没有残留。
- [x] 时钟跳变和完整唤醒一样重建；后台短暂唤醒、即将睡眠、电源来源变化不新建实例。
- [x] 重建期间旧连接上来的事件带旧实例的连上时刻，新连接上来的带新实例的。
- [x] 配置里写 `plugins.power` 时，宿主提示“plugins 下的 power 没有对应的插件目录，已忽略”；`src/plugins/power/` 不被装成插件。
- [x] 规格 §8.1 唤醒重建那一点、§3.1 关于 `power` 目录的两句、§5.4 `power.event` 一行由 [设计] 改为 [已测试]（原型给的 [已测试] 改成指向本票的测试）。
- [x] `npm run check` 通过。

## 不在这张票里

- 内核 `optional` 的修正本身：票 15。
- 真的电源辅助程序、`power` 插件、区分两种唤醒（V10）、睡前断开、后台短暂唤醒时不连不发、时钟跳变的检测：M10。
- 发送队列在后台短暂唤醒时暂停：M10。

## Comments

- 2026-12-16 实现（分支 `m5-t25`）。契约是 `packages/bridge/src/plugins/power/contract.ts`：钩子对象 `powerEvent`（`power/event`，`parallel`）和事件类型 `PowerEvent`，目录里没有 `index.ts`。`feishu` 在 `src/plugins/feishu/plugin.ts` 里 `optional: [powerEvent]`，每一代 `setup()` 交回的根片段挂 `power.event`，处理函数调这一代的 `Link.power(event)`（`src/plugins/feishu/connection.ts`）。测试是 `packages/bridge/test/feishu-wake.test.ts` 的十二个；夹具 `power` 在 `test/fixtures/power-plugins/power/`，它交给测试的发事件的办法在 `test/fixtures/power.ts`；`feishu-connection.test.ts` 和本票的测试共用的几样（`linked`、`settle`、`reportLine`、`handOver`、`handed`、`changeLines`、`EXHAUSTED`、`BUSY`）从前者挪进 `test/feishu-link.ts`，前者的测试本身没改；`feishu-world.ts` 的配置能写 `plugins.power`，每个世界重置 `power` 夹具。规格 §8.1、§3.1、§5.4、§8.9、§19、§2（加了“时钟跳变”一行），计划 M10 第 2 条都写了。
- 做的取舍（简报交给我定的两件在前两条，写进了规格 §8.1“重建：先建后关”“重建的时机”）：
  1. **连续唤醒**：前一次唤醒新建的还没连上又来一次，还没连上的那个当场关掉、再新建一个。规格原来写“连续重建时，还没连上的那个新实例也算更早的”，等最新的连上时一起关；那样连续唤醒两次时同时开着 3 个实例，较早的那个先连上时还要多换一次。当场关的理由：它没连上过，没有可留的；它在这次唤醒之前开始连，睡眠可能已经断了它正在建的连接，握手挂住时开发包一直等、没有回调（票 36 没设 `handshakeTimeoutMs`）。于是一代同一时刻最多两个实例：最近连上过的（`kept`，连上之后可能又掉线、失败了）和在建的（`building`），`Link` 从实例列表改成这两个位置，只有 `kept` 可能连着。
  2. **定时器和唤醒**：致命错误定一个 60 秒后的重建，已经定了一个就不再定；有实例连上就取消它；唤醒、时钟跳变取消它、立即重建；到点的重建和唤醒的重建走同一个 `Link.rebuild`，都先关掉在建的那个。所以同一时刻最多一个实例在建、最多一个定着的重建。留着的失败、唤醒新建的还在建时，定着的那次重建照样在：唤醒新建的一分钟内连上就取消，一分钟到了还没连上就被它换掉；这样 `status` 写的“60 秒后新建连接再试”也是真的。没选“有更新的在建时不定重建”：在建的那个挂住时就再也不换了。
  3. **唤醒新建的那个没连上就失败、留着的还连着**：插件照旧算连着，订阅者什么也收不到；一分钟后照样再建。理由：留着的那个在睡眠之后可能是半开连接，`pingTimeout` 没设之前发现不了（规格 §8.1“半开连接”），唤醒的重建要做成。
  4. **插件整体的状态看留着的那个**（票 24 留下的）：一个实例掉线、失败时，留着的还连着就不算变化；唤醒新建的连上而留着的还连着，不发新的“连上”，`status` 的时刻不变（计划 M10 第 1 条已记：补齐不能只等这个事件）。
  5. **凭据被拒之后、这一代被处理掉之后唤醒不建**：`Link` 多了 `stopped`，`power()` 查它；到点的重建不查，因为停下时已经取消了。
  6. **每次重建记一行 info 的 `connection.rebuild`**，`detail.cause` 是 `didWake`、`clockJumped` 或 `failed`：唤醒重建时插件整体的状态多半不变，没有这一行就看不出重建过。
  7. **事件的形状**：`kind` 分四种，`willSleep`、`didWake`（带 `wake: 'full' | 'dark'`）、`sourceChanged`（带 `source: 'ac' | 'battery'`）、`clockJumped`；不带时刻。M10 要“睡了多久”之类时往里加字段，`feishu` 只看 `kind` 和 `wake`，不受影响。
  8. **挂载放在 `setup()` 交回的根片段上**，不放插件对象的 `taps`：处理函数要拿到这一代的 `Link`，片段和这一代同生同灭；`start` 因此标了返回类型 `FeishuFragment`（`Fragment<typeof host.members, FeishuCtx>`），`tap` 才有类型。
- 手动变异（门槛外，`nice -n 15`、`--test-concurrency=2`，只跑 `feishu-wake.test.ts` 和 `feishu-connection.test.ts`）：对 `Link` 改了 28 处（重建不关在建的、`lost` 不看留着的、`??=` 改成 `=`、连上时不取消重建、重建时不取消重建、停下后唤醒照建、暗唤醒也建、时钟跳变不建、`holds` 恒真、停下时不清两个位置、不取消重建等），全部有测试失败。最初有两个活下来，各补了测试：“留着的自己重连时把在建的丢掉”（补了 “the kept instance dropping and reconnecting by itself while a wake's is being built: …”），“停下时不取消定着的重建”（原来被重建里查 `stopped` 掩住，改成只在 `power()` 查，票 24 的 “plugins.feishu turned off: …” 就能看出来）。另补了 “the first instance failing before it ever came up: …”，`lost` 在还没有留着的实例时那条路原来没有测试走到。没跑 mutator。
- 没测的、留给后面的：
  - 真的电源事件和真飞书上的唤醒重建：电源辅助程序和 `power` 插件在 M10，真睡眠的实测是 V9、V10。
  - 在建的那个挂住（握手没有回音）时：唤醒、时钟跳变或留着的失败后一分钟的重建会换掉它；第一次连接就挂住时什么也不换，`status` 一直“正在连接”，等票 34 定 `handshakeTimeoutMs`。
  - 这一代被处理掉开始之后（信号已中止、资源还没关）来的唤醒：内核不再把调用交给被取走的片段，构造不出来；真来了也只是新建一个、随即在关资源时关掉，不会留下。
  - 后台短暂唤醒里测出的时钟跳变会让 `feishu` 重建（也就连上了飞书），和规格 §13.6“后台短暂唤醒不连接”冲突，交给 M10，计划 M10 第 2 条写了。
  - 加了 `src/plugins/power/index.ts` 之后，本票说 `power` 不是插件目录、`plugins.power` 有宿主提示的两个测试要改写：计划 M10 第 2 条写了。
- 变异基线：本票改到的行没有一条是 `packages/bridge/quality/mutation-baseline.json` 的条目（`src/plugins/` 下没有条目），共 0 条。
