# dreamux-next 评估：作为 feishu-cc 插件架构的参考

- 日期：2026-12-05
- 材料：你的私有仓库 dreamux-next 的本地浅克隆，最后一次提交 `65b2298`（2026-10-15）。只读代码和仓库自带文档，没有运行测试，没有改克隆目录，没有访问上游仓库。
- 标签：[读代码] 读了源码；[读文档] 仓库自己的文档、工单、验收报告；[推断] 我的推断，未核实。
- 引用写“文件路径 + 符号名”，路径相对 dreamux-next 仓库根目录。
- 术语（以仓库 `CONTEXT.md` 为准）：
  - **L0 内核**：通用插件内核，不认识任何业务词。
  - **L1 宿主**：dreamux 的固定流程（收消息、拉起 agent、转发 agent 的动静），外加配置、目录、命令行。
  - **L2 插件**：所有功能。
  - **kit**：插件唯一要 import 的宿主包 `@excitedjs/dreamux-plugin-api`。
  - **dispatcher**：一个工作目录加它的配置，是 L1 最外层的作用域。
  - **fragment（片段）**：一个插件的一代在一个作用域里登记的挂钩、服务绑定和清理函数。
  - **CC**：Claude Code。**MCP**：Model Context Protocol，模型调用外部工具的协议。
  - **Team**：dreamux 里一个 leader 带若干组员 agent 的工作组。**Dispatcher**（首字母大写）：每个 dispatcher 里那个总管 agent，由 dispatcher-role 插件提供。

## 0. 结论先行

1. **进度**：代码已经全部做出来了，README 里“还没有正式代码”是过时的。`packages/` 下约 4.3 万行源码、5.5 万行测试，源码里搜不到“未实现”之类的桩 [读代码]。仓库记录 2026-10-02 最终验收通过，真飞书、真 Codex、真 CC 都跑过，但只在 Linux 上 [读文档]。
2. **复用**：
   - 最值得拿的是 L0 内核：4 个文件约 1.4 千行，只依赖 `semver`，热重载、resource 交接、调用内的错误归因都在里面 [读代码]。进程级的“出错停用插件、自动重试”不在内核里，在 L1 的 `fault.ts`，要另外改造过来 [读代码]。
   - 飞书传输层（`packages/feishu/src/transport/`，约 2.9 千行，只依赖飞书 SDK 和 `marked`）改造后能用；`packages/process` 可以原样拿 [读代码]。
   - L1 宿主和 kit 假设“宿主自己拉起 agent”，和 feishu-cc“用户自己开会话、会话主动接入”方向相反，只能参考设计 [读代码 `packages/plugin-api/src/contract.ts`]。
3. **驱动 CC**：自己拉起无头常驻进程 `claude --print --input-format stream-json --output-format stream-json`，在 stdin/stdout 上收发 stream-json 和控制消息 [读代码]。**接不上终端里已经开着的交互式会话**，替代不了 feishu-cc 的 mod 路线 [读代码 + 推断，见第 4 节]。
4. **最值得照搬**：工厂即配置校验器；`ctx.resource` 跨代交接（改配置不断飞书长连接）；两段式启动；按键分派的 first 钩子；按调用栈认出肇事插件的故障边界；契约版本跟着拥有者走；“具名失败 → 先写测试 → 变异测试”的纪律 [读代码 + 读文档，见第 5.2 节]。
5. **仓库自己记下、要避开的坑**：去重表和会话 id 只在内存里，进程一重启就丢 [读代码]；插件拿到的动作太底层，能绕过数据主人的规矩 [读文档，见第 5.3 节]。

## 1. 进度：哪些是真代码

| 包 | npm 名 / 版本 | 源码（文件 / 行） | 测试（文件 / 行） | 判断 |
|---|---|---|---|---|
| kernel（L0） | `@excitedjs/dreamux-kernel` 0.1.0 | 4 / 1,412 | 61 / 5.3k | 可用，自写，没有上游代码 |
| plugin-api（kit） | `@excitedjs/dreamux-plugin-api` 1.1.0 | 3 / 522 | 6 / 444 | 可用，自写 |
| dreamux（L1 宿主 + 安装器 + 命令行） | `@excitedjs/dreamux` 0.1.0 | 22 / 3,884 | 114 / 9.5k | 可用；服务管理器只有 Linux 的 systemd |
| feishu | 1.0.0 | 82 / 17,947 | 63 / 20.9k | 可用；76 个文件搬自上游 |
| claude-code | 1.0.0 | 36 / 5,768 | 25 / 6.2k | 可用；30 个文件搬自上游 |
| codex | 1.0.0 | 42 / 7,247 | 26 / 5.4k | 可用 |
| cron | 1.0.0 | 9 / 1,595 | 8 / 1.2k | 可用；依赖 `croner` |
| process | 0.1.0 | 3 / 166 | 4 / 490 | 可用；零依赖 |
| team、dispatcher-role、workflow、worktree | 1.0.0 | 1,153 / 191 / 2,810 / 371 | 共 38 个文件 | 可用 |
| examples/cc-guard、codex-model | 0.1.0 | 55 / 81 | 7 个文件 | 示例插件 |
| testing | private | 1,529 | 21 个文件 | 测试基建，不发布 |

- **依据**：逐包数了 `src/`、`test/` 行数；在 `packages/*/src`、`examples/*/src` 里 grep `未实现`、`not implemented`、`TODO` 零命中；每个“搬自”文件第一行写着 `搬自 excitedjs/dreamux@9b7f731 …（MIT …）` [读代码]。
- **测试**：每个包有变异测试（故意把代码改坏，看测试能不能抓住），例如内核 330 个变异抓住 320 个；最终验收时 10 个真集成套件一次全过，覆盖真飞书沙箱应用、真 Codex、真 claude 2.1.283–2.1.286、真 systemd [读文档 `.scratch/implementation/map.md`、`.scratch/implementation/assets/21-acceptance-report.md`]。
- **仍是假的或没测的** [读文档]：卡片点击在传输层注入（飞书没有模拟点击接口）；自动测试里“群里有人说话”也是注入的（该租户禁止 `im:message.send_as_user`）；macOS 完全没测；CC 的 acceptEdits 模式没测。
- **都没发布到 npm**：产品包名 `@excitedjs/dreamux` 和上游已发布的同名包撞了 [读文档 `.scratch/plugin-balance/compare-upstream-next.md`]，要用只能拷源码。
- **原型已被取代**：README 指向的 `.scratch/plugin-redesign/assets/` 下的原型（内核、L1 骨架、安装器、假飞书、demo）已被 `packages/` 的正式代码取代；`.scratch/plugin-balance/` 的目标架构只是设计，克隆里没有对应代码 [读文档 `.scratch/implementation/map.md`；读代码]。
- **方向变化**：2026-10-14、10-15 两次群讨论（发言人不是仓库主人）认为 dreamux-next “太自由，反而不健壮”，提出以上游为底子另做融合版，dreamux-next 退为参考。这个方向在最后一次提交时还在等仓库主人确认，提交说明写着“确认前只做本地工作”；融合版工作副本在不进 git 的目录里，克隆里看不到 [读文档 `.scratch/plugin-redesign/assets/context/session-log.md` 最后三节、`git log`]。

## 2. 插件模型（L0 内核 + L1 宿主）

### 2.1 插件对象、钩子、服务、作用域

- **插件对象**：普通对象，`use()` 时取冻结快照。12 个字段：`name`、`version`、`publishes`、`deps`、`optional`、`provides`、`conflicts`、`before`、`after`、`config`、`taps`、`setup`；另可用宿主钩子名（挂处理函数）和作用域种类名（作用域处理函数）作键，其余键拒绝（`INVALID`）[读代码 `packages/kernel/src/api.ts` 的 `PluginDef`、`PLUGIN_FIELDS`，`runtime.ts` 的 `snapshot`]。
- **工厂**：插件包的 `.` 出口只导出工厂 `(section) => plugin`，收下自己那段配置，不对就抛错。import 和调用工厂都不许有副作用，连接、定时器放进 `setup` [读代码 kit 的 `PluginFactory`；读文档 `docs/design.md` 第 5.7 节]。
- **钩子**：5 种，`first`、`waterfall` 默认出错即抛，`collect`、`notify`、`parallel` 默认只报告。种类和出错策略由拥有者写在句柄上，调用方改不了；`{ keyed: true }` 的钩子按键分开调；超时和中断用 `handle.with({ timeout, signal })` [读代码 `api.ts` 的 `hook`、`Hook`、`defaultPolicy`]。
- **只有拥有者能调**：写进自己 `publishes` 的钩子才能 `ctx.call`，类型层报 `NotInPublishes`，运行时报 `NOT_OWNER` [读代码 `Ctx.call`、`NotInPublishes`]。挂别人的钩子只能写 `taps: (tap) => [tap(句柄, 处理函数)]`，让处理函数的 `ctx` 也受类型检查 [读代码 `TapFn`]。
- **挂钩顺序**：一次调用内先按 `pre`/普通/`post` 分组，再按插件排名（依赖和 `before`/`after` 做拓扑排序，平局按名字），再按作用域深浅（外层先），最后按声明顺序；点名的 `before`/`after` 压过 `pre`/`post`；顺序只来自声明，和装载先后无关 [读代码 `packages/kernel/src/order.ts` 的 `computeOrder`、`orderTaps`]。
- **服务**：`service<T>(id, { 方法: true })` 声明并列出全部方法，一个服务只能有一个提供方。`ctx.use` 返回门面，每次方法调用现找此刻在线的提供方，提供方升级后下一次调用就走新版；写在 `optional` 里的服务可能是 `undefined` [读代码 `service`、`provide`、`Ctx.use`]。
- **作用域**：种类由宿主声明，插件不能加。插件写同名处理函数，每开一个作用域调一次，返回 fragment，作用域关闭时自动收走；父级先建；运行中才装上的插件，内核会给已开的作用域补建 fragment [读代码 `scope`、`Ctx.data`；读文档 第 4.4 节]。
- **L1 声明了什么**：3 种作用域 dispatcher、group、agent；2 个宿主钩子 `agent.beforeLaunch`（collect，任一挂钩者抛错这次启动就失败，10 秒上限）和 `agent.event`（parallel，L1 不等，10 秒上限）。宿主能力插件（以 kit 的名字和版本出现）另提供 5 个服务 `agents`、`scopes`、`config`、`paths`、`lifecycle`，发布 2 个钩子：`invoke`（按键的 first，命令行的 Command 和 agent 的工具调用都经它找到此刻在线的那一版插件）和 `runtimes` [读代码 `packages/plugin-api/src/contract.ts` 的 `host`、`invoke`、`runtimes`、`agents`、`Paths`]。

### 2.2 插件代切换、resource 交接、drain 和 dispose

- **插件代**指一个插件的一个版本加一份配置。同名再 `use()`：版本更高是升级；相等是重载，**改配置就是拿新配置再 `use()` 一次**；更低被拒（`CONFLICT`）[读代码 `runtime.ts` 头注释与 `use` 的校验；读文档 第 4.5 节]。
- **切换流程** [读代码 `runtime.ts` 头注释、`KernelOptions`]：
  1. 校验：会让某个在跑插件落到它声明的版本范围外面时整批拒绝，报 `P@v would break D`；
  2. 在每个已开作用域里先暗中建新 fragment，父级先建；有一个失败就回滚，报 `UPGRADE_FAILED`，旧版照跑；
  3. 全部建好后一步同步切换；
  4. 旧代在后台退役：等在途调用做完（drain，默认 5 秒，超时报 `ABORTED`），再 dispose（默认 5 秒，L1 改成 15 秒）。
- **resource 交接**：`ctx.resource(key, open(previous), close?)` 只能在 `setup` 或作用域处理函数里调，新一代的 `open` 收到旧一代同 key 的值。返回它本身是收养，两代共同持有，最后一个持有者退役时才关闭；返回别的值是拒绝，旧一代 drain 完自己关掉 [读代码 `Runtime.resource`、`Cell`]。
- **作者规矩**：定时器属于这一代，放闭包里、dispose 时清；要跨代保留的可变状态放进 resource 对象 [读文档 `docs/plugin-api.md` 第 4.3 节]。
- **其他保证** [读文档]：依赖方从不连带重启，提供方不在时只降级成 `degraded`；生命周期操作一次一个、先进先出，处理函数里再请求报 `REENTRANT`；重新启用前先等上一代退役完，端口、锁都已放掉。已知限制：一批里只有升级是一起提交的，新装成员逐个激活。

### 2.3 故障隔离和归因

- **同一进程**：所有插件和宿主在一个进程里，L1 在装载任何插件前装好 `uncaughtException`、`unhandledRejection` 处理函数 [读代码 `packages/dreamux/src/fault.ts` 的 `FaultBoundary`、`installFaultBoundary`]。
- **归因**：装载器登记每个插件安装目录的真实路径，出错时逐帧看错误自己的调用栈，落在哪个插件目录下就是谁 [读代码 `PluginRoots.register`、`PluginRoots.whose`]。
- **三种处理**：
  - 认出是正在跑的版本：只停用它（不写进配置），60 秒后用当前配置重建一次，1 小时内再出事就一直停 [读代码 `FaultBoundary`、`packages/dreamux/src/l1.ts` 的 `LIMITS.faultRetryMs`、`faultRetryWindowMs`]；
  - 认不出：同步写 stderr（标 `unattributed`）后 `exit(1)`，交给服务管理器拉起 [读代码 `FaultBoundary.die`]；
  - 没人接的 reject：只报告，不停用、不退出 [读代码]。
- **作者三条规矩** [读文档]：自己建的 EventEmitter 都挂 `error` 监听；dispose 里清掉定时器和连接；处理函数里不做重的同步计算。故意不做 CPU 看门狗、不给第三方插件单开进程 [读文档 第 10.5 节]。
- **内核错误**：都是 `KernelError`，16 个错误码，每经过一层包一个新的，`culprit` 指向最内层出错的插件 [读代码 `api.ts` 的 `KernelError`]。
- **已知代价**：dispatcher 首次启动时，任何一个插件的处理函数失败，整个 dispatcher 都起不来 [读文档 `docs/plugin-api.md` 第 7 节]。

### 2.4 配置

- **形状**：config.json 顶层只有 `plugins`（数组，每项 `name`、`package`、`enabled`、`config`）和 `dispatchers`；未知键拒绝；权限不是 0600 就拒读 [读代码 `packages/dreamux/src/config.ts` 的 `checkShell`、`readConfig`]。
- **谁校验**：L1 只看外壳，各段由对应插件的工厂校验。`config.update(name, fn)` 排进全局队列：`fn` → 工厂 → `kernel.use` → 成功后只改写这一段、原子写回；失败用旧对象恢复 [读代码 kit 的 `Config`；读文档 第 5.7 节]。
- **不监听文件**：改完执行 `dreamux config reload`。理由：vim 用改名方式写文件、自己写回会触发回声、可能读到半截文件 [读文档 第 5.7 节]。
- **目录**：插件只能经 `paths` 服务拿 `state/<插件名>/…`（卸载时保留）和 `cache/…`（卸载时删）；lint 禁止插件代码里出现 `.dreamux`、`HOME` 这类字面量 [读代码 kit 的 `Paths`；读文档 第 12.3 节]。
- **数据迁移**：宿主不做迁移注册表。插件数据带格式号，读旧写新；旧版读到新格式抛 `NEWER_DATA`，绝不清空重建 [读代码 kit 的 `jsonDocument`、`testing/src/plugins/journal-demo.ts`]。

### 2.5 安装、升级、回退

- **布局**：每个版本装进 `plugins/<包名>/<版本>-<tarball 的 sha256 前 8 位>/`，带上自己全部依赖；先装进 `.staging/` 再改名；按路径 `import(main.mjs)` [读代码 `packages/dreamux/src/installer/installer.ts` 的 `install`、`loader.ts` 的 `importDefault`]。不原地覆盖，是因为 Node 按文件路径缓存模块，原地覆盖后共享依赖拿到的还是旧的，而且不报错 [读文档 第 9.1 节]。
- **版本记录**：`current.json` 记 current 和 previous，只在换代成功后才改；daemon 在跑时只有 daemon 写 [读代码 `readCurrent`、`writeCurrent`；读文档]。
- **回退**：先 `kernel.remove` 再 `use` 旧版，不交接 resource，插件掉线几秒；旧版起不来就装回原来的版本 [读代码 `installer/switch.ts` 的 `rollback`]。
- **其他**：只在命令行进程里跑 npm，daemon 从来不跑；命令行进程不建内核 [读文档 第 5.9 节]。服务管理器只做了 systemd [读代码 `packages/dreamux/src/service.ts` 的 `userService`]。

### 2.6 信任和安全

- **基本判断**：dreamux 分不清一个人和一个能跑 shell 的 agent（同一个系统用户），所以不在 dreamux 里做审批。把关靠三道门：渠道访问门（配对、白名单、要求 @ 机器人）、runtime 自己的沙箱、人亲手执行安装命令 [读文档 第 11 节]。
- **靠结构保证的事** [读文档]：没有哪个插件服务能装、启、停、升级插件；`config.update` 只能改已有项的 config 段；agent 的工具调用只走 `invoke`，到不了宿主的命令空间；不存在“文件写好就热加载”这条路。
- **admin.sock**（daemon 的本机控制 socket）：socket 0600、目录 0700，用 `wx` 建 pid 锁；一行 JSON 一个请求，单行 ≤256 KiB、嵌套 ≤16 层、列表 ≤1024 项 [读代码 `packages/dreamux/src/admin.ts` 的 `BOUNDS`]。仓库自己写明：0600 挡得住本机别的用户，挡不住同一用户下能跑 shell 的 agent [读文档]。
- **调用方身份取自 lease**：lease 是每个 agent 代、每个 MCP 服务器一个的令牌，开新一代时铸出；工具参数里写的身份不算，消息里的发送者身份只是提示 [读代码 kit 的 `Caller` 注释；读文档]。
- **真跑核实**（仅 Linux）：CC 在 bypass 模式下原先挡不住 agent 写 dreamux 根目录、连 admin.sock；插件改为默认打开 CC 自带沙箱后，两件事都被挡住 [读文档 第 11 节]。

### 2.7 契约版本

- **契约是什么**：插件发布的钩子、服务、它们的 id 和类型，以及公开名（工具名、命令名等别人照抄的字面量）。契约没有自己的版本号，版本就是拥有者插件的版本，破坏任何一项就是拥有者的大版本 [读文档 第 12.1 节、`docs/adr/0002-…`；ADR 是不可随意推翻的架构决定记录]。
- **使用方怎么写**：在 `deps` 里写对拥有者的范围，如 `'feishu@^1'`。每个插件必须对 kit 写范围；kit 版本和产品版本分开、从 1.0.0 起，免得 `^0.x` 在一次例行发版后卸掉所有插件 [读文档]。
- **兼容**：小版本只能加可选成员；兼容夹具 `packages/plugin-api/test/compat/1.0.ts`、`1.1.ts` 只做类型检查，发布后冻结 [读代码]。ADR 0001：加扩展点前要有一个下游以外的具名第二使用方 [读文档]。
- **两份 kit 并存也无害**：句柄按 id 字符串认，`KernelError` 用 `Symbol.for` 品牌认 [读代码 `KernelError`]。

### 2.8 最小插件摘录

cc-guard：在 Claude Code 执行危险 Bash 前拦下，只挂一个别人发布的钩子（`RULES` 和 `guard` 的正文从略）：

```ts
// examples/cc-guard/src/index.ts（节选）
import { createRequire } from 'node:module'
import { host, type PluginFactory } from '@excitedjs/dreamux-plugin-api'
import { claudeCodeHook, type HookInput, type HookOutput } from '@excitedjs/dreamux-claude-code/api'
const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
function guard(input: HookInput): HookOutput | undefined {
  if (input.tool_name !== 'Bash') return undefined
  // …命中规则时返回 { hookSpecificOutput: { …, permissionDecision: 'deny', … }, systemMessage }
}
const factory = ((section: unknown) => {
  const empty = section === undefined || section === null || (typeof section === 'object' && !Array.isArray(section) && Object.keys(section).length === 0)
  if (!empty) throw new Error('cc-guard: takes no config section')
  return host.plugin({
    name: 'cc-guard',
    version,
    deps: ['@excitedjs/dreamux-plugin-api@^1', 'claude-code@^1'],
    taps: (tap) => [tap(claudeCodeHook, { PreToolUse: (input) => guard(input) })],
  })
}) satisfies PluginFactory
export default factory
```

要点：工厂不收配置，段里写了东西就拒绝而不是悄悄忽略；对 kit 和被挂的插件都写了版本范围；不归自己管就返回 `undefined`，交给下一个挂钩者。

长连接跨代交接，摘自 `packages/feishu/src/plugin.ts` 的 `createFeishuPlugin`：

```ts
const connection = ctx.resource<Connection>(
  'connection',
  (prev) => (prev?.key === key ? prev : { key, bot: makeBot(credentials, log), attached: [], closed: false }),
  (c) => { c.closed = true; return c.bot.close() },
)
```

`key` 由 App ID 和 Secret 拼成，凭据不变就收养旧连接。新一代的会话在 `afterStart` 里压进 `attached`，事件只交给栈顶（见 `forwarding`），dispose 时出栈，所以升级回滚后事件自动交回旧版 [读代码]。

## 3. packages/feishu

### 3.1 长连接、收消息、去重

- **长连接**：官方 `@larksuiteoapi/node-sdk` 的 `WSClient` 加 `EventDispatcher`，开 `autoReconnect: true`；握手超时 15 秒；启动后 30 秒没连上就关掉并抛错，dispatcher 首次启动随之失败 [读代码 `packages/feishu/src/transport/transport/feishu.ts` 的 `createFeishuTransport`、`WS_HANDSHAKE_TIMEOUT_MS`、`WS_STARTUP_GRACE_MS`、`raceConnectionReady`]。
- **订阅 4 个路由**：`im.message.receive_v1`、`im.chat.member.bot.added_v1`、`card.action.trigger`、`drive.notice.comment_add_v1` [读代码 `packages/feishu/src/bot.ts` 的 `createFeishuBot` 里的 `start`]。
- **处理完才 ack**：处理函数在 SDK 回 ack 之前被 await，访问门、渲染、提交到 agent 受理都在里面 [读代码 `bot.ts` 的 `start` 注释、`feishu-channel.ts` 里 `handlers` 的 `onMessage`]。agent 懒启动最长 60 秒，可能超过飞书 3 秒处理时限而引来重推，要靠下面的去重挡住 [推断]。
- **访问门**：私聊默认走配对，发一张带 6 位十六进制授权码的卡，只有 App Owner 点了才算批准；群默认 `follow-user` 并要求 @ 机器人；另有白名单和配置里的 `preauthorize` 免配对名单 [读代码 `packages/feishu/src/feishu-gate.ts` 的 `dreamuxFeishuGate`、`defaultDispatcherAccessState`]。
- **机器人身份**：自己的 open_id 在处理第一条消息前补解析，失败时这条消息按“没 @ 机器人”处理 [读代码 `createFeishuTransport` 的 `withSelfIdentityRecovery`]。
- **入站去重**：
  - 飞书插件把 `msg:<message_id>` 作为 sourceId 交给 L1 [读代码 `packages/feishu/src/feishu-session-inbound.ts` 的 `buildSubmission`]；
  - L1 在同一个同步函数里渲染并预留去重键，每个 dispatcher 记最近 1024 个、先进先出，被拒的键立即释放 [读代码 `packages/dreamux/src/l1.ts` 的 `L1.declareInput`、`L1.windowOf`、`LIMITS.dedupeKeys`]；
  - **去重表只在内存里**（`L1.windows` 是 `Map<string, Set<string>>`），daemon 重启就清空 [读代码]。
- **发送幂等**：发消息带飞书的 `uuid`，1 小时内同一 uuid 只发一次；长文本分成多条时第 i 条用 `<uuid>-<i>` [读代码 `packages/feishu/src/transport/transport/outbound-message.ts` 的 `sendFeishuMessage`、`createFeishuTransport` 的 `send`]。
- **没有离线补拉**：不调历史消息接口；进度卡的状态也“不恢复、不重放、不补发” [读代码：grep 不到 `message.list`；`feishu-cot-state.ts` 头注释]。
- **回复落点校验**：回复、提问卡、`feishu/api.send` 带 message_id 时，先确认这条消息就在点名的群里，不在就拒绝，也不透露那个群 [读文档 `docs/design.md` 第 11 节]。

### 3.2 卡片、话题、卡片回调

- **回复**：一律是交互卡片，卡片 JSON 2.0 里一个 markdown 元素，带 `config.update_multi: true`；用 `im/v1/messages` 创建或 `…/reply` 回复 [读代码 `packages/feishu/src/transport/transport/message-content.ts` 的 `cardContent`、`sendFeishuMessage`]。
- **不用 CardKit**（飞书的卡片实体接口，feishu-cc 计划用它做流式卡片）：源码里没有 `cardkit`、`streaming_mode`、`card_id` [读代码 grep]。改已发的卡用 `im.message.patch`，如提问卡过期后重画 [读代码 `createFeishuTransport` 的 `editCard`]。
- **进度卡走飞书 `message_cot`（思维链消息）接口**：
  - 接口是 `POST`/`PUT /open-apis/im/v1/message_cot` 和 `…/complete/{cot_id}`，事件用 AG-UI（一种公开的 agent 界面事件格式）：`RUN_STARTED`、`TEXT_MESSAGE_*`、`TOOL_CALL_*`、`RUN_FINISHED`、`RUN_ERROR` [读代码 `transport/transport/cot.ts` 的 `createFeishuCotClient`、`feishu-cot-events.ts`]；
  - 代码注释写明，这个接口只在企业文档站 open.larkoffice.com 有说明，公开文档 open.feishu.cn 里没有 [读代码 `feishu-cot-events.ts` 的 `runTerminalEvent` 注释]；
  - 该仓库在自己的沙箱应用上真跑通过：建卡、追加、结束 [读文档 `.scratch/implementation/issues/10-plugin-feishu.md`]；普通租户能不能用没核实 [推断]。
- **进度卡状态**：每个收件人一个常驻“锚点”，至多一张开着的进度卡，`turn.ended` 活动是唯一的收尾信号 [读代码 `packages/feishu/src/feishu-cot-adapter.ts` 的 `FeishuCotAdapter` 头注释]。
- **话题**：
  - 目标分三种：p2p、group、topic（话题群里的一个话题，带 threadId）；话题没有自己的绑定时退到所在群，只退一层 [读代码 `packages/feishu/src/routing/target.ts` 的 `topicTarget`、`resolutionChain`]；
  - 认话题群时两种报法都认：`chat_mode=topic`，或 `chat_mode=group` 加 `group_message_type=thread` [读代码 `createFeishuTransport` 的 `getChatMode`]；
  - 话题群登记成“协作空间”后，每个新话题自动建一个 Team 并绑定 [读文档 第 14.2 节]。
- **卡片回调**：`card.action.trigger` 走同一条长连接；按钮 value 里的 `dreamux_action` 键（`ACTION_KEY`）决定交给 `feishu/interaction` 钩子的哪个键；2.5 秒内回 toast 或新卡，超时回 `{}`；需要唤醒 agent 的提交分离出去不等 [读代码 `packages/feishu/src/api.ts` 的 `ACTION_KEY`、`interaction`、`InteractionEvent`，`plugin.ts` 的 `INTERACTION_MS`、`hostOf`]。内置提问卡和配对卡也挂在这个钩子上（`order: 'post'`），可被替换 [读代码 `createFeishuPlugin` 的 `taps`]。
- **提问**：Claude Code 自带的 AskUserQuestion 被禁用，改用飞书插件的 MCP 工具 `ask_user_question` 出卡片，最多 4 题、每题最多 4 个选项、24 小时有效 [读代码 `packages/claude-code/src/provider.ts` 的 `create` 里的 `disableFeatures`、`args.ts` 的 `CLAUDE_DISALLOWED_TOOLS_BY_FEATURE`、`packages/feishu/src/tools/ask-user-question.ts`、`feishu-ask-user.ts` 的 `ASK_USER_CARD_TTL_MS`]。

### 3.3 限流和体积

- **没有显式限流**：源码里没有 HTTP 429、错误码 99991400、230020 的处理，也没有退避重试 [读代码 grep]。
- **隐式节流** [读代码 `FeishuCotAdapter` 的 `enqueue`、`runFlush`、`abandon`，`feishu-cot-outbox.ts` 的 `admitCotOutboxEvents`、`takeCotAppendBatch`]：
  - 每个收件人的进度卡请求串成一条队列，同时只有一个在发；
  - 一次追加最多 50 个事件、64 KB；缓冲上限 400 个事件或 256 KB，满了丢最新的并记日志；
  - 建卡或追加失败就放弃这张卡、不重试，下一次活动再新开一张。
- **消息体积**：一条消息 content 预算 28 KB（低于官方 30 KB 上限，按 JSON 转义后字节算）；超了用 `marked` 按块切成多条，单块太大再按代码围栏、表格行、行、字形簇切 [读代码 `message-content.ts` 的 `FEISHU_MESSAGE_CONTENT_SAFE_BYTES`、`cardContents`、`splitMarkdownBody`]。
- **其他上限**：进度卡单个事件 ≤4 KB，工具调用条目软上限 512 B [读代码 `feishu-cot-events.ts` 的 `FEISHU_COT_EVENT_CONTENT_MAX_BYTES`、`feishu-cot-presentation.ts` 的 `TOOL_ITEMS_SOFT_MAX_BYTES`]；入站附件单个 ≤25 MB、合计 ≤100 MB、最多 32 个 [读代码 `packages/feishu/src/feishu-message.ts` 的 `FEISHU_MAX_RESOURCE_BYTES` 等常量]。

### 3.4 权限和事件订阅

依据 `testing/wizards/feishu-sandbox`（建测试应用的交互向导）[读代码]：

- **12 个权限**：`application:application:self_manage`、`contact:user.base:readonly`、`im:chat.members:bot_access`、`im:chat:read`、`im:message`、`im:message.group_at_msg:readonly`、`im:message.p2p_msg:readonly`、`im:message.reactions:write_only`、`im:message:readonly`、`im:message:send_as_bot`、`im:message:update`、`im:resource`。
- **事件**（“使用长连接接收事件”）：`im.message.receive_v1`、`im.chat.member.bot.added_v1`、`drive.notice.comment_add_v1`，最后这个要的文档权限在事件配置页单独开。**回调**（“使用长连接接收回调”）：`card.action.trigger`。
- **发布**：创建版本时可见范围只选自己；有的权限要租户管理员审批。
- **和 feishu-cc 的差异** [推断]：
  - 拉单聊历史消息靠 `im:message` 或 `im:message:readonly` 就够（见 feishu-cc 的 `requirements.md` 第 5 节），这两个清单里都有。dreamux 缺的是“离线补拉”这个调用，不是权限。
  - 真正缺的权限：收群里全部消息的 `im:message.group_msg`（清单里只有收 @ 机器人的 `im:message.group_at_msg:readonly`）；以用户身份读群消息的权限（feishu-cc 群监听要用）；CardKit 的 `cardkit:card:write`。
  - `message_cot` 需要哪个权限，仓库里没写。
- **`docs/feishu/`**：只有把设计文档和插件 API 文档发布成飞书文档的脚本和步骤，没有权限清单 [读代码]。

### 3.5 App ID / Secret

- **存放**：明文写在 config.json 飞书插件那一段，形如 `{ dispatchers: { <dispatcher id>: { appId, appSecret } }, preauthorize?: [open_id…] }`；一个 dispatcher 一个应用，未知键拒绝 [读代码 `packages/feishu/src/section.ts` 的 `readSection`]。config.json 不是 0600 时宿主拒读 [读代码 `readConfig`]。
- **onboard**（首次安装向导）逐个 dispatcher 问 App ID，Secret 不回显输入；**doctor**（健康检查命令）拿凭据换一次 tenant token 来检查，不打印密钥和令牌 [读代码 `packages/feishu/src/cli.ts` 的 `onboard`、`tokenCheck`]。
- **测试凭据**放在仓库外的 `~/.config/dreamux-next/it.env`，权限 0600，由向导写入 [读代码 `testing/wizards/feishu-sandbox`]。
- **风险**：能跑 shell、又没被沙箱挡住的 agent 直接读 config.json 就拿到密钥 [读文档 第 11 节]。feishu-cc 的会话跑在 bypass 模式下、没有沙箱，桥接进程配置里的 Secret 对每个会话里的 agent 都可读 [推断]。

## 4. packages/claude-code：怎么驱动 Claude Code

- **常驻子进程**：每个 agent 一个，`claude --print --input-format stream-json --output-format stream-json --verbose --mcp-config <json> …`；每轮往 stdin 写一行 user 消息，从 stdout 读 init、assistant、result [读代码 `packages/claude-code/src/args.ts` 的 `claudeCodeResidentArgs`]。
- **进程管理**：`SupervisedChild` 以独立进程组拉起，停的时候整组发 SIGTERM，1 秒后 SIGKILL [读代码 `packages/process/src/supervised-child.ts` 的 `SupervisedChild`]。
- **会话续接**：新会话用 `--session-id <uuid>` 预先定 id，下一代用 `--resume <id>` [读代码 `packages/claude-code/src/runtime.ts` 的 `ClaudeCodeRuntime.createSession`]。L1 只在内存里记 session id（`AgentRec.sessionId`），daemon 一重启，所有会话都换成新的 [读代码 `l1.ts`；仓库自己在 `compare-upstream-next.md` 记为缺陷]。
- **控制消息**（stream-json 里的 `control_request`/`control_response`）：启动后发 `initialize`，只注册这一代有人挂的 hook 事件；CC 回调 `hook_callback`，插件经 `claude-code/hook` 钩子按事件名分派，10 秒为限，超时按“继续”回答；中断、`list_models` 和任意控制请求（`claude-code/api.control`）也走这条路 [读代码 `ClaudeCodeRuntime.initialize`、`onHookCallback`，`control-rpc.ts` 的 `ClaudeCodeControlRpc`，`models.ts`]。
- **权限请求**：不带 `--permission-prompt-tool stdio`，收不到 `can_use_tool`，默认模式下要批准的工具直接被拒；“审批和提问进聊天”的扩展点推迟了 [读代码 `claudeCodeResidentArgs`；读文档 第 11、15 节]。
- **给 agent 的工具**：dreamux 自己的 MCP 服务器以 `dreamux mcp` 转接进程挂上，经 admin.sock 和这一代的 lease 调到插件，用 `--allowedTools mcp__<服务器名>` 预先放行 [读代码 `args.ts` 的 `claudeCodeMcpAllowRules`；读文档 第 5.8 节]。
- **其他参数**：提示词用 `--append-system-prompt`，技能用 `--add-dir`；bypass 模式下另传 `--settings` 打开 CC 自带沙箱；有 `remote_control` 配置项可开官方 Remote Control，默认关 [读代码 `claudeCodeResidentArgs`、`packages/claude-code/src/config.ts`]。
- **读历史**：按 `CLAUDE_CONFIG_DIR`（默认 `~/.claude`）推出 `projects/<编码后的 cwd>/<session>.jsonl`；有界读取（≤8 MB、≤2 万条、≤2 秒），按 size、dev、ino 校验文件身份；产出中立记录（助手文本、工具名和状态）和不透明游标，**不带原生 `uuid`** [读代码 `activity/path.ts` 的 `claudeHistoryRoots`、`activity/reader.ts`、`neutral-types.ts` 的 `AgentActivityRecord`]。
- **没用到的**：Agent SDK（只在注释里引了它的类型文件）、tmux、PTY、settings.json 里的命令型 hook [读代码 grep]。核实范围是 claude 2.1.283–2.1.286、Linux [读文档]。

**能不能接上终端里已经开着的交互式会话：不能。**

- 只驱动自己拉起的子进程；`claude-code/api.control` 也只对自己的子进程有效，`ClaudeCodeRuntime.control` 手里没有子进程时返回 `undefined` [读代码]。
- 唯一沾边的是 `--resume <id>`：它另起一个无头进程读同一个会话文件，并不是接入正在跑的终端进程。feishu-cc 的本机实测已证明，终端开着时这样做两边上下文会分叉（`docs/research/local-experiments.md`）[推断，依据是那份实测]。
- 所以“必须接上已开会话”只能靠 mod 路线。这个包只对“终端已关、用无头 `--resume` 接手”有参考价值；“从飞书新开会话”feishu-cc 已定用 `claude --bg` [推断]。

## 5. 复用评估

### 5.1 逐包结论

拷源码时照仓库自己的做法，在文件头写一行来源（`搬自 dreamux-next@65b2298 <原路径>`）；搬自上游的文件再保留原有的 MIT 来源声明 [推断]。

| 包 | 结论 | 理由 | 代价 |
|---|---|---|---|
| kernel（L0） | **原样复用**（拷源码，不改） | 不认识任何业务词，仓库用玩具打包器和聊天机器人两个宿主测过（`packages/kernel/test/hosts/`）[读代码]；改 YAML 后拿新配置再 `use()` 一次就是热更新，凭据不变时飞书长连接可被新一代收养 [推断]；内核只管调用内的错误隔离和归因（`KernelError.culprit`），进程级的停用和重试在 L1 的 `fault.ts` [读代码] | 约 1.4 千行（`runtime.ts` 近 1 千行、密度高），另有 1.5 千行规格、5.3 千行测试；唯一依赖 `semver`；要求 Node ≥24（直接跑 `.ts`、只用可擦除的 TS 语法），Node 26 应可用 [推断]；MIT，全部是你自己写的；0.1.0 未发布；只能单进程用，mod 那边用不上 |
| plugin-api（kit） | **只参考设计**；`store.ts` 照搬 | 契约全是“宿主拉起 agent”的形状（agent 作用域、`agent.beforeLaunch`、`RuntimeHandle`、lease、经 admin.sock 的 `invoke`），feishu-cc 的会话是用户自己开、主动接入的 [读代码 `contract.ts`] | 照搬 `writeFileAtomic`、`publishExclusive`、`jsonDocument`，74 行纯函数 |
| dreamux（L1 宿主等） | **只参考设计**；个别文件改造后复用 | `fault.ts`（170 行）改造后可用；admin.sock 的协议和界限、config 写入保留软链接、doctor 和 onboard 的结构值得照抄；轮次账本、agents 服务、lease 和 MCP 转接不适用 [读代码] | 共 3.9 千行；依赖 `@clack/prompts`、`@modelcontextprotocol/server` 2.0.0；没有 macOS 的 launchd |
| feishu | **改造后复用** `src/transport/`；其余只参考设计 | 传输层只依赖飞书 SDK、`marked`、`node:stream`：长连接封装、发送 uuid 幂等、28 KB 切分、消息解析、附件下载、进度卡客户端都能用；其余约 1.5 万行绑死在 Dispatcher、Team、协作空间、MCP 工具上 [读代码] | 拷约 2.9 千行，22 个文件全部搬自上游，要保留来源声明；要自己补显式限流、去重落盘、离线补拉、CardKit 流式卡片；依赖 `@larksuiteoapi/node-sdk` ^1.73、`marked` ^15 |
| claude-code | **不适用**；`activity/` 只参考设计 | 只能驱动自己拉起的无头进程；feishu-cc 按 mod 给的 `transcriptPath` 和记录里的 `uuid` 同步，这个读取器不暴露 `uuid`；可借的是有界读取和文件身份校验 [读代码] | 5.8 千行，30 个文件搬自上游；只在 Linux、claude 2.1.283–2.1.286 上核实过 |
| process | **原样复用**（拷源码） | 166 行、零依赖：按进程组拉起、整组杀掉、SIGTERM 后升级到 SIGKILL；桥接进程管 `caffeinate -i` 和 Swift 辅助程序正好用 [读代码] | 拷 3 个文件，其中 2 个搬自上游；独立进程组在 macOS 上同样成立 [推断] |
| cron | **不适用**；只借三条规矩 | 绑定 Team 和 dispatcher-role，是“给 agent 的定时任务”。可借：触发键 `cron:<任务>:<计划时刻>`，升级前后两代都触发时只执行一次；定时器属于这一代；文件写队列放进 resource [读代码 `packages/cron/src/index.ts` 头注释] | — |
| codex、team、dispatcher-role、workflow、worktree | **不适用** | dreamux 的多 agent 编排领域 | — |
| examples | 只参考 | cc-guard 是最小插件；codex-model 演示挂飞书斜杠命令钩子，对应 feishu-cc“插件加飞书侧命令” | — |
| testing | 只参考设计 | 真集成跑了、跳过的表；`it.env` 0600；隔离 HOME；在传输层注入“有人说话”“点卡片” [读文档 `docs/plugin-api.md` 第 17 节] | — |

### 5.2 代码不复用、但值得照搬的设计

1. **工厂即配置校验器**：`(section) => plugin`、无副作用；doctor、onboard、热更新前的校验都只调工厂，从不跑 `setup`；未知键拒绝 [读代码 kit 的 `PluginFactory`、`readSection`]。用到 feishu-cc：YAML 每段交给对应工厂，全部通过才 `use()`，任一段失败就保留旧配置 [推断]。
2. **两段式启动**：所有处理函数挂好以后才在 `afterStart` 里开长连接，免得最初几秒的消息没人接 [读代码 `createFeishuPlugin`]。
3. **resource 收养长连接**：凭据不变就交给新一代，新会话压栈、事件给栈顶，回滚后事件自动交回旧版（第 2.8 节）[读代码]。
4. **按键的 first 钩子做分派**：斜杠命令按命令名、卡片按 `ACTION_KEY`、CC hook 按事件名；不归自己管就返回 `undefined`；内置实现挂 `order: 'post'` 让替换者优先；`ctx.keys()` 列出全部命令给 `/help` [读代码 `packages/feishu/src/api.ts` 的 `slash`、`interaction`，kernel 的 `Ctx.keys`]。
5. **每个等待点都有上限，且比外部时限短**：飞书提醒钩子 2 秒、卡片回调 2.5 秒（飞书给 3 秒）、CC hook 10 秒、`invoke` 30 秒 [读代码 `plugin.ts` 的 `REMINDER_MS`、`INTERACTION_MS`，`provider.ts` 的 `HOOK_TIMEOUT_MS`，`l1.ts` 的 `LIMITS`]。
6. **故障边界**：按调用栈认人；停用后 60 秒重试一次、1 小时内再犯就一直停；认不出就退出、让守护进程拉起；未处理的 reject 只报告 [读代码 `fault.ts`]。
   - 前提：它按“调用栈里的文件落在哪个插件的安装目录下”认人，和宿主打包成一个文件的内置插件认不出，只能整个退出 [读代码 `PluginRoots.whose`；读文档 `docs/design.md` 第 10.4 节]。
   - feishu-cc 若把插件都放在一个包里，每个内置插件要留在自己的目录里、不打包成单文件，并把这些目录登记给故障边界 [推断]。
   - 在 macOS 上“拉起”要交给 launchd 的 KeepAlive [推断]。
7. **契约管理**：版本归拥有者，kit 单独定版本，小版本只加可选成员，兼容夹具冻结，契约测试钉住公开名 [读文档 第 12 节；读代码 `packages/plugin-api/test/compat/`]。
8. **数据格式**：带格式号、读旧写新，读到新格式就拒绝而不是清空 [读代码 kit 的 `jsonDocument`]。
9. **preset、onboard、doctor** [读文档 第 5.9、6 节]：preset（发行用的插件清单）只是数据，daemon 从不读；onboard 每一步都能重跑，拿到外部产物马上写进 state；就绪由 doctor 判定；命令行进程不建内核，否则跑一次 doctor 就开出第二条飞书长连接。
10. **测试纪律** [读文档 第 13 节]：每个机制写出一个“具名失败”（没有它会出的具体问题）并先写成测试；另起一个 agent 按具名失败写变异；有没登记的存活变异就不许合并；真集成缺凭据时明确标 SKIP，不悄悄算通过。
11. **信任**：同一系统用户下，本机 socket 权限挡不住能跑 shell 的 agent [读文档 第 11 节]。用到 feishu-cc：要假设任何会话里的 agent 都能连上桥接进程、冒充 mod，“开新会话”“改配置”这类操作不能只凭 socket 能连上就放行 [推断]。

### 5.3 仓库自己后来的反思

依据 `.scratch/plugin-balance/design.md`、`target-architecture.md` [读文档]，按 2026-10-14 群讨论写成，发言人不是仓库主人。

- **一句话：“数据收紧，动作放开”**。核心数据（会话 id、绑定、配置）只有它的主人能改；主人把“改数据”做成带规矩的动作，插件只能调其中刻意开放的一小部分。
- **dreamux-next 的毛病**：插件能直接调 `agents.close`、`agents.spawn` 这类零件，绕过 Team 的规矩；会话 id 不落盘。
- **非核心插件扩展核心的五种接法**：参数槽（主人在自己的动作上留参数位置）、检查点（只能拒绝）、流程步骤（主人按顺序等它做完）、启动注入、小对象（主人交出的受限句柄）。
- **代码组织**：内置插件和核心放在一个包里（像 webpack），不一个插件一个 npm 包。
- **对 feishu-cc 的意思** [推断]：桥接进程的核心拥有“会话登记、话题绑定、同步游标、去重表”并落盘；空闲提醒、群监听、阻止睡眠、离线补发、新开会话这些插件只拿到核心给的受限动作。

## 6. docs/design.md 第 15、16 节里和 feishu-cc 相关的

第 15 节（推迟和否决的机制）[读文档]：

| 机制 | 状态 | 和 feishu-cc 的关系 |
|---|---|---|
| 一轮对话做成一次调用或一个作用域 | 否决 | 插件升级时 drain 最多等 5 秒就中断，几分钟长的回合会被掐断。feishu-cc 的回合追踪也不能挂在插件调用上，要做成核心里的一条记录 |
| 更多宿主钩子（如“启动完成”） | 否决 | 运行中才装上的插件收不到一次性钩子；feishu-cc 用“每个会话接入时”的作用域处理函数代替 |
| 在宿主里加审批、按插件分信任等级 | 否决 | 同一系统用户，挡不住 |
| 热降级、原地安装、共用一个 node_modules、import 路径加 `?v=` | 否决 | 共享依赖会停在旧版；feishu-cc 若要热换代码，得用按版本分的目录 |
| 在 daemon 里跑 npm | 否决 | daemon 环境里没有代理变量；launchd 起的桥接进程同样拿不到 shell 里的环境变量 [推断] |
| CPU 看门狗、第三方插件单开进程、AsyncLocalStorage 归因 | 推迟 | 一期可以照样不做 |
| `claude-code/permission`（审批和提问进聊天） | 推迟 | feishu-cc 必需（PermissionRequest hook、PreToolUse 代答），仓库里没有可用代码 |
| 活动结果的大小上限 | 不做 | 各显示端按自己的版面截；feishu-cc 在飞书侧自己截断或续卡 |
| macOS 的 launchd 服务 | 推迟 | feishu-cc 跑在 macOS，要自己写 |

另有第 5.7 节的“不监听配置文件”：feishu-cc 要做 YAML 热更新，就得自己处理编辑器的改名写入、自己写回的回声、读到半截文件这三件事 [读文档]。

第 16 节（推断和未核实）：

1. 飞书长连接是集群模式，一个应用开两条连接时每个事件只推给其中一条：**仍未核实**，仓库没有存档 [读文档]。feishu-cc 已按官方文档定了“桥接进程独占长连接”，这条仍值得实测。
2. runtime 沙箱能不能挡住 agent 写根目录、连 admin.sock：CC 只在 Linux 的 bypass 模式加沙箱下核实过，macOS 没测 [读文档]。feishu-cc 的会话没有沙箱，配置文件和本机 socket 对 agent 都是敞开的 [推断]。
3. Node 会记住一条路径当时解析到的真实位置，所以改指符号链接无效：只有探针结果 [读文档]。只在用符号链接切换版本时相关。
4. npm 11.19 默认运行安装脚本：只做过一次手工探针 [读文档]。只在采用安装器时相关。
5. 真集成整机走查：已在 Linux 上核实，但点卡片、群里有人说话仍是注入的 [读文档]。feishu-cc 也要预留人工验证的步骤。

## 7. 待你定

1. **桥接进程的插件内核从哪来**
   - 你会看到：改了 YAML（比如加一个监听群、改空闲提醒阈值）后不用重启桥接进程，飞书长连接也不断。另外，某个扩展功能抛出没人接的异常时，只有它被停用，一分钟后自动重试，桥接进程本身不退出。
   - 选项：一是把 dreamux-next 的 L0 内核源码原样拷进 feishu-cc；二是参考它自写一个只支持“改配置重载”的轻量版；三是不做插件内核，功能直接写进桥接进程。
   - 推荐拷入内核：改配置热更新、长连接跨代交接已经在内核里做好，有测试和变异测试兜底；自写要重踩它记下的坑（resource 交接、升级回滚、在途调用）。代价是要读懂约 1 千行高密度代码。“出错停用、自动重试”不在内核里，要另外把 L1 的 `fault.ts`（170 行）改造过来。
   - 不定的话：规格文档里插件 API 那一节没法写；群监听等功能会先写死在桥接进程里，以后再拆。
2. **功能插件拆不拆成独立 npm 包**
   - 你会看到：
     - 全放一个包时，装一次就有全部功能，不会出现“插件版本对不上”；代价是改插件代码要重启桥接进程（离线几秒，由补发兜底），只有改配置是热生效的。
     - 拆开并带安装器时，可以单独热升级某个功能。
   - 选项：一是内置插件都放在 feishu-cc 一个包里，第三方插件以后再说；二是照 dreamux-next 一个插件一个包，带安装器和热升级。
   - 推荐全放一个包：只有你一个人用，安装器、版本目录、`current.json` 要等第三方插件多起来才有价值；dreamux-next 后来的讨论也倾向这样做。条件是每个内置插件留在自己的目录里、不打包成单文件，否则出错时认不出是谁，只能整个退出。
   - 不定的话：默认按全放一个包来写。
3. **要不要实测飞书的 `message_cot` 接口**
   - 你会看到：如果能用，飞书里会出现原生的“思考过程 / 工具调用”折叠卡（dreamux 的进度卡就是它），不用自己拿 CardKit 画。
   - 选项：一是建好飞书应用后实测一次；二是只用 CardKit。
   - 推荐实测一次：成本很低。它只在企业文档站有说明，不能直接依赖，测不通就按 CardKit 做。
   - 不定的话：只用 CardKit 做，少一个可能更好的展示方式。

## 8. 说明

- 读克隆时，曾在克隆目录里运行过一次 `node -e`，只用来解析各包的 `package.json`，没有执行仓库代码；之后 `git status` 干净。其余操作都用 cat、grep、sed。
- 没有访问上游仓库，也没有把仓库内容发给任何外部服务。下游私有插件集和群讨论里的人名、链接都没有写进本文。
