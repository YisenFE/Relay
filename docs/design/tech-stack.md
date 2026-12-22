# Relay 的技术栈与工程骨架（草案）

- 状态：**未完成草案，2026-12-21 因会话重启中断。** 原定状态为「草案，待主会话审定」。
- 日期：2026-12-21
- 对应票：票 14「技术栈与工程骨架」（`docs/wayfinder/relay-plan/tickets/14-grilling-tech-stack.md`）。本文只起草，不改票、不改地图。
- 完成度：§0–§11 的结论和理由已能成文（写得比原计划简略）；§12 对齐点按连接方案的候选分情况写（`docs/design/connectivity.md` 在两次检查时都不存在）；§13 列出没查完的问题；§15 是全部已查事实及来源。没有写成完整长文的部分在 §13 末尾列出。
- 依据写法：
  - 仓库文件：[插件架构 §x] = `docs/design/plugin-architecture.md`；[接入协议 §x] = `docs/design/agent-protocol.md`；[实测报告 §x] = `docs/research/claude-code-measurements.md`（票 07 产出）；[接入面调研 §x] = `docs/research/claude-code-attach-surfaces.md`；[连接调研 §x] = `docs/research/remote-agent-clients-and-connectivity.md`；[内核调研 §x] = `docs/research/plugin-kernel-feishu-cc-dreamux.md`；kickoff 文档只作输入。
  - feishu-cc：用户旧作（把飞书接到本机 Claude Code，`~/Developer/personal/simples/feishu-cc`，只读）。
  - [实测]：本会话在本机跑的命令，只在 scratchpad 目录 `/private/tmp/claude-501/s/845861971561/scratchpad/` 下，加 `nice -n 15`，机器有别的负载，数字只看量级；没装任何包。
  - [已核实·一手]：读过官方页面原文，链接见 §15。[二手]：博客转述。[推断]：本文判断。
- 缩写：TS = TypeScript；LTS = 长期支持版；WAL = SQLite 的预写日志；PWA = 主屏幕网页应用；SW = service worker（网页的后台脚本）；ACME = 自动签发证书的协议（RFC 8555）；SNI = TLS 握手里客户端声明的域名；RSS = 进程常驻内存；SEA = Node 的单文件可执行程序；CSR = 证书签名请求；DER = 证书用的二进制编码；ARI = ACME 续期信息；HMR = 改代码不刷新页面就生效的热替换。

## 0. 结论先行

全部用 TS。常驻进程、插件、权限钩子和（若自写的）中转跑在 Node 26 LTS 上，直接运行 `.ts` 源码（类型剥离），不编译、不打包，所以「每个插件一个目录、产物保留目录结构」天然成立。mod 由 Claude Code 自己加载 `.ts`。手机网页用 Preact 11 + @preact/signals，Rolldown 打包，SW 离线外壳。单仓多包，倾向 pnpm 工作区；插件是常驻进程包里的目录，不是独立包。账本用 `node:sqlite` 的 `Database`（同步接口），WAL + `synchronous=FULL` + `fullfsync=ON`，`user_version` 迁移。测试用 `node:test`，一致性测试套件跑内存假适配器、Claude Code 适配插件和 12 个故意写错的适配器；故障只在接缝注入。运行时依赖目标为零。`pnpm dev` 一条命令起假 Agent、常驻进程、网页构建、（可选）本机中转。

| 题目 | 倾向 | 放弃的方案 | 节 |
|---|---|---|---|
| 常驻进程 | Node 26 + TS，类型剥离直接跑 | Bun、Deno、先 tsc 编译、Go/Rust | §1.1 |
| mod | TS，Claude Code 直接加载；只许相对 import 和 `claude-code` | 打包成单文件 | §1.2 |
| 权限钩子 | Node 26 跑 TS 源码，hooks.json 写 node 绝对路径，开编译缓存，与 mod 共用线协议 | sh+curl、Go/Swift 二进制、Python、HTTP 钩子 | §9 |
| 手机网页 | Preact 11 + signals + Rolldown | 不用框架、React、Lit/Solid/Svelte、Vite、esbuild | §8 |
| 中转 | 若自写：Node 26 + TS 零依赖，源码 + 官方 Node 二进制 + systemd；若连接方案选 TLS 直通，优先评估现成软件 | Go、Node SEA | §1.4 |
| 仓库 | pnpm 工作区，7 个包 + tools | 每插件一个 npm 包、npm 工作区 | §2 |
| 存储 | `node:sqlite` `Database`，core.db / plugins.db / lock.db | 存储抽象层、better-sqlite3 | §3 |
| 测试 | `node:test`；五层 | Vitest/Jest；先上 Playwright | §4 |
| 依赖 | 运行时零起步；精确版本、公共源、冷却期、不跑安装脚本 | ws/web-push/acme-client 等现成包（ws 可接受） | §6 |
| Codex | 只给叶子，判据由 Claude 持有 | 让 Codex 写核心、宿主、适配插件、测试 | §10 |

### 0.1 约束从哪来

1. **mod 运行环境** [已核实·一手：Create a mod；Mods reference]：Claude Code 直接加载 `.js`/`.ts`（「You don't need Node.js, a bundler, or a build step」）；必须是 ES 模块；「Import only from files inside the plugin directory, by relative path. The one bare import allowed is `claude-code`」；不许动态 `import()`；静态分析要求 `$` 调用写全、事件名写字面量；插件名不能以 `claude-` 开头；钩子自身执行上限 40 秒（v2.1.339 起），`$.http.fetch` 单次 30 秒、请求/响应体各 4 MiB。feishu-cc 的 lint 禁止 mod 代码用 `node:` 和 `setTimeout`、`process`、`Buffer`、`console` 等全局 [feishu-cc `.oxlintrc.json` 对 `packages/mod/src/**`、`hooks/**` 的 override]。推出：线协议模块必须物理上放在 Claude Code 插件包里，常驻进程那一半反过来 import 它；它必须是纯 TS。
2. **插件架构 §2.5 选项五的五条**：插件不打成单文件；同进程插件与核心同语言；适配插件两半最好共用协议模块；SQLite 要 WAL + FULL + fullfsync；进程级未捕获异常回调带完整栈。另有 §4.5 import 规则、§10.4（核心与插件目录分开、插件工具包是唯一能 import 的宿主包）。
   - 要说明的一处：票 11 否掉复用 feishu-cc 内核的理由之一是「锁定 Node 24 以上」，§2.5 也写选项五「不锁 Node 版本」。本文仍锁 Node 26（理由 §1.1），但票 11 的结论靠的是其余理由（按角色发能力它没有、最重几块用不上、第三份副本），不受影响。
3. **中转要小、好部署**：香港轻量服务器约 40 元/月 [票 12 Notes]；中转不在可信基里 [插件架构 §8]，语言看部署维护，不看安全。
4. 本文另加：手机网页和常驻进程都在可信基里，第三方代码越少越好 [插件架构 §8]；用户在 feishu-cc 定过「必须用 TypeScript 7；不用 ESLint，尽可能用 oxc 生态」[feishu-cc `docs/requirements.md` 2026-12-06 工具链一段]——那是 feishu-cc 的决定，本文照搬是 [推断]：同一人同一机器，换工具无收益。

## 1. 语言与运行时

### 1.1 常驻进程与插件：Node 26 LTS + TS，直接跑源码

- 理由：
  - 同进程插件与核心同语言，mod 只能 JS/TS，两半共用协议模块 → 只剩 JS 运行时。
  - 类型剥离「Stability: 2 - Stable」（v25.2.0 起），v26.0.0 删掉 `--experimental-transform-types`，enum、带运行时代码的 namespace、参数属性会报错；类型换成空白，栈帧行列号与源码一致、不需要 source map [已核实·一手：Node v26 TypeScript]——故障边界按栈帧认插件正需要这个。
  - `node:sqlite`「Stability: 1.2 - Release candidate」（v25.7.0 起）；类名改为 `Database`，`DatabaseSync` 是弃用别名 DEP0210 [已核实·一手：Node v26 SQLite]。
  - Node 26：2026-04 发布，2026-10 进 LTS，2027-10 维护期，2029-04 停止；它是旧模式的最后一条线，Node 27 起每年一版且都 LTS [已核实·一手：Evolving the Node.js Release Schedule]。
  - feishu-cc 在本机同版 Node 上用同一套做法跑通（类型剥离、node:sqlite、node:test、oxlint、TS 7）[feishu-cc `docs/spec.md` §3.2、`package.json`]。
- 放弃：Bun（本机没装，SQLite 持久化与异常栈要重验；Claude Code 是原生 Mach-O 二进制 [实测 `file ~/.local/bin/claude`]，换 Bun 也得不到「与 mod 同运行时」）；Deno（本机没装，npm 兼容差异）；tsc 编译再跑（多构建步骤，栈帧要靠 source map 认插件，插件架构 §11 第 7 项 (b) 未验证）；Go/Rust（过不了同语言两条）。
- 实现时照做：
  - 只用可擦除语法；tsconfig 开 `erasableSyntaxOnly`、`verbatimModuleSyntax`、`allowImportingTsExtensions`（同 feishu-cc `tsconfig.base.json`）；import 写全 `.ts` 扩展名，类型 import 必须带 `type`。
  - 启动时调大 `Error.stackTraceLimit`：默认 10 [实测 `node -p "Error.stackTraceLimit"` → 10]，库调用很深时插件帧可能被截掉 [推断]；feishu-cc 没设 [实测 grep 无结果]。
  - Node 内部对象（没挂 `'error'` 监听的 socket）抛的异常栈里可能没有插件帧 [推断]，归插件架构 §12 第 8 项实测。
  - Node 26 没有内置 WebSocket 服务端：`node:http` 只导出客户端 `WebSocket` 和 `websocketMask`/`websocketUnmask` [实测 `Object.keys(require('node:http'))`]。
  - 类型剥离拒绝处理 `node_modules` 路径下的 `.ts` [已核实·一手]。工作区包经符号链接解析到真实路径不受影响（feishu-cc 桥接程序就这样 import `@feishu-cc/mod/protocol`）；但 Relay 不能装进任何 `node_modules`（如 `npm install -g`），交票 16。
  - 以后移出进程的插件可用 Node 权限模型（`--permission`、`--allow-fs-read` 等 [实测 `node --help` 有这些旗标]）做第一道收束；稳定性没查。

### 1.2 mod：TS，由 Claude Code 加载

- Claude Code 插件包里三块代码、三种运行时：`hooks/register.ts` 与 `src/mod/**` 跑在 Claude Code 里；`src/hook/**` 是权限钩子，跑在 Node；`src/wire/**` 是线协议，纯 TS，三处共用，常驻进程的 `plugins/claude-code/` 也 import 它。照 feishu-cc：`packages/mod/src/protocol.ts` 是唯一权威，桥接程序以 `@feishu-cc/mod/protocol` 导入 [feishu-cc `CLAUDE.md`]。
- 插件名暂定 `relay`，装在 `<配置目录>/skills/relay/`（不能以 `claude-` 开头）。不注册任何 `classic.*` 钩子 [票 09 Resolution]。
- 类型：手写 `types/claude-code.d.ts` 子集，仓库没有 Claude Code 也能检查；实验时用 Claude Code 写出的完整声明再查（feishu-cc `packages/mod/README.md`「Development」的做法）。
- 安装 = 原样复制运行文件 + 按配置目录生成 `hooks/install-config.ts`（feishu-cc `packages/mod/src/install.ts` 的 `MOD_FILES`、`renderInstallConfig`）；`hooks/hooks.json` 也按本机生成（写 node 绝对路径，§9）。

### 1.3 权限钩子：见 §9。手机网页：见 §8。

### 1.4 中转服务

- 倾向（若连接方案要自写中转）：Node 26 + TS，零运行时依赖，直接跑源码；部署为官方 Node 26 Linux 二进制 + 源码目录 + systemd 单元，部署脚本经 SSH 同步（对外动作，执行时要用户授权）。理由：路由信封与手机、常驻进程共用一个 TS 模块；一套工具链；本机 node 二进制 147,346,864 字节 [实测 `ls -la`]、空闲 RSS 约 52 MiB [实测 §9.2]，1–2 GB 轻量服务器放得下 [推断]。
- 放弃：Go（单静态二进制、内存小，但本机无 Go 工具链 [实测 `go version` 不存在]，协议要写两份）；Node SEA（`--build-sea` 自 v25.5.0，整体「Stability: 1.1 - Active development」，入口要先打包成单脚本、TS 入口未提及，跨平台要目标平台同版本 Node 二进制 [已核实·一手：Node v26 SEA]）。
- 若连接方案选 TLS 直通：中转可能不必写代码（frp 的 https/SNI 直通、rathole、nginx stream + SSH 反向隧道等），本项只剩配置 [推断，这些现成软件本次没查文档]。

## 2. 仓库结构、依赖方向与插件目录

### 2.1 目录树（第二层）

```text
Relay/
├── package.json            工作区根：dev、check、test、lint、format、typecheck；engines、packageManager
├── pnpm-workspace.yaml     工作区清单与供应链设置
├── pnpm-lock.yaml
├── .npmrc                  registry 固定为公共源 https://registry.npmjs.org/
├── .node-version           26.13.0（fnm 认）
├── tsconfig.base.json      只检查、不产出
├── .oxlintrc.json          含按目录的 import 规则
├── .oxfmtrc.json
├── packages/
│   ├── protocol/           跨进程的数据形状：手机协议、中转路由信封、原因码、ACP 形状的内容块；纯 TS
│   ├── kit/                插件工具包：definePlugin、六个扩展点契约（接入协议 §9.1 的接口）、封闭结果；纯 TS
│   ├── daemon/             常驻进程：src/core、src/host、src/store、src/cli、src/plugins/<名字>/、main.ts
│   ├── claude-code-plugin/ 装到 skills/relay/ 的包：.claude-plugin/、hooks/、src/mod、src/hook、src/wire、types/
│   ├── web/                手机网页
│   ├── relay-server/       中转服务（若自写）
│   └── testkit/            一致性测试套件、plugins/（第二个插件根：fake-agent、loopback 等）、broken/、fakes/
├── tools/                  开发编排、质量门槛、依赖图测试、实验脚本
├── docs/
├── .relay/                 本地开发状态（已在 .gitignore）
└── .lab/                   本机实测目录（已在 .gitignore）
```

daemon 第三层（已定的）：`core/`（ledger、delivery、pairing、decisions 四个深模块）、`host/`（角色表、加载检查、生命周期队列、能力签发、故障边界、explain、`endpoint/` 本机端点、`phone/` 手机面——插件架构 §0.2 写明「宿主另外提供手机面和本机端点」）、`store/`、`cli/`、`plugins/`。

### 2.2 每个包的删除测试

- protocol：删了，手机协议和原因码要在 web、daemon、relay-server 各写一份 → 留。
- kit：删了，插件要直接 import 宿主内部，§4.5 规则无落脚点 → 留（插件架构 §10.4 指定的唯一宿主包）。
- claude-code-plugin：它就是装进 skills/ 的东西；单独成包因为代码跑在三种运行时、类型环境不同 → 留。
- testkit：套件要能被以后的新适配器独立引用（接入协议 §9.3「当新适配器作者的参照实现」）→ 留。
- relay-server：连接方案选现成软件就删。
- 插件不做成独立包：[内核调研 §0.3「要避开」第 5 条：一个插件一个 npm 包外加安装器]。
- SQLite 上不加存储抽象：只有一个适配器的接缝是假设的（codebase-design），测试用临时目录里的真 SQLite [插件架构 §3.8]。

### 2.3 依赖方向（允许 import 什么）

| 代码所在 | 可以 import | 不许 |
|---|---|---|
| protocol | 无 | `node:*`、DOM、npm、其他工作区包 |
| kit | protocol | `node:*`、npm、其余工作区包 |
| claude-code-plugin/src/wire | 无 | 一切 |
| claude-code-plugin 的 mod、hooks/ | src/wire、`claude-code` | `node:*`、npm、工作区包、`setTimeout` 等全局 |
| claude-code-plugin/src/hook | src/wire、`node:*` | npm、工作区包 |
| daemon 的 core、host、store、cli | protocol、kit、`node:*`、白名单 npm | 静态 import `plugins/**`（宿主按目录动态加载）、testkit |
| daemon/src/plugins/<名字>/ | kit、本目录、`node:*`（`node:sqlite` 除外）、白名单 npm | core/host/store、别的插件目录、testkit |
| 例外：plugins/claude-code/ | 另加 claude-code-plugin/wire | 同上 |
| 例外：连接与中转角色的插件 | 另加 protocol 的中转信封 | 同上 |
| 按角色追加 [插件架构 §4.5] | 观察、委托：禁 `node:net`/`http`/`https`/`child_process` 和全局 `fetch`；预览：禁 `node:net` | |
| web | protocol、preact、@preact/signals | `node:*`、其余工作区包 |
| relay-server | protocol 的中转信封、`node:*` | 其余 |
| testkit | kit、protocol、claude-code-plugin/wire、`node:*` | daemon（反过来由 daemon 的测试 import testkit，避免成环） |
| 生产代码 | — | testkit、tools |

- 两个「例外」是对插件架构 §4.5「允许的依赖」的具体化，不新增能力；主会话确认。
- 三道检查：① pnpm 严格依赖挡住未声明的包级 import [推断，待验证；根包的 devDeps 对子包可见]；② oxlint `no-restricted-imports` / `no-restricted-globals` 按 glob 的 override（feishu-cc 已在 oxlint 上这样用）；③ `tools/` 里的依赖图测试，用 `oxc-parser` 解析 import 按上表核对，并查目录名 = 插件名、有 `index.ts`。

### 2.4 插件目录的约束

1. 插件根目录下的直接子目录；目录名 = 插件名 = 清单 `name`；入口 `index.ts`；没 `index.ts` 的目录不算插件（同 feishu-cc 规格 §3.1）。
2. 插件根目录是列表：正式只有 `daemon/src/plugins/`；开发和测试另加 `testkit/plugins/`。角色表在宿主代码里，测试插件也登记，但正式配置的根目录列表里没有它们 [推断]。
3. 插件间共用代码只能进 kit。
4. 模块顶层不做事，起定时器、开连接都在 `activate` 里 [推断]。
5. 测试不放插件目录（要 import testkit），放 `daemon/test/plugins/<名字>/`。
6. 运行时就从这个目录加载（不构建不打包），故障边界按「栈上最上面一个落在 `<插件根>/<名字>/` 的帧」认人 [feishu-cc `packages/bridge/src/host/fault.ts` 的 `culprit`]。

## 3. 本地存储

- 选 `node:sqlite` 的 `Database`（同步接口）。本机 SQLite 3.54.0 [实测 `process.versions.sqlite`]。Node 26 文档只描述同步接口；构造选项有 `timeout`（忙等）、`enableForeignKeyConstraints`（默认 true）、`defensive`（v25.5.0 起默认 true）、`readOnly` 等；有 `isTransaction`，没有事务帮助函数；有 `sqlite.backup()` [已核实·一手，`backup()` 正文因页面截断没读到]。
- 理由：零依赖；同步事务里没有 `await`，正合「同进程时核心收到就同步执行」[插件架构 §5.1 第 5 条] 和认领闸门「同一事务核对五件事」[插件架构 §4.6]；feishu-cc 已跑通 WAL+FULL+fullfsync、迁移、损坏改名 [feishu-cc `packages/bridge/src/core/store.ts` 的 `openStore`、`openCurrent`、`setAside`]。
- 放弃：better-sqlite3（原生扩展、安装脚本、可信基多一个包）；异步库；存储抽象层。
- 文件：`state/core.db`（核心全部记录）、`state/plugins.db`（插件私有键值，另开文件使它物理上不可能并进核心事务 [插件架构 §11 第 10 项]）、`run/lock.db`（启动 `BEGIN EXCLUSIVE` 持有到退出，feishu-cc 规格 §3.4「只有一个」）。两个库都用 WAL + FULL + fullfsync，先不区别对待。
- 持久化代价 [实测 `sqlitebench.ts`，200 次单行事务，APFS]：WAL+NORMAL 中位 3.68 ms / p95 8.53 ms；WAL+FULL 4.30 / 12.20 ms；WAL+FULL+fullfsync 13.15 / 20.94 ms（最大 32.03 ms）。含义：每次提交阻塞事件循环十几毫秒；「`emit` 落账类事件落盘后才答 ok」[接入协议 §9.1] 每次多付这么多；预览类事件不落盘、落账类按批提交 [接入协议 §5.1]。SQLite 文档：WAL 下 FULL 每次提交多一次 WAL 同步、抗掉电，NORMAL 掉电可能丢最近提交；fullfsync 开时所有同步用 F_FULLFSYNC，checkpoint_fullfsync 无关 [已核实·一手：SQLite PRAGMA]。
- 事务：`transaction(db, fn)`，`BEGIN IMMEDIATE`，`fn` 返回 Promise 就回滚报错，嵌套用 SAVEPOINT（思路照 feishu-cc `packages/bridge/src/core/transaction.ts` 的 `transaction`，代码重写）。事务里不做网络、子进程、等插件。
- 迁移：`PRAGMA user_version`（SQLite 不用它，留给应用 [已核实·一手]）+ 有序迁移列表，每步与版本号同一事务；库比代码新就停工不写；打开先 `quick_check`，损坏连同 `-wal`/`-shm` 改名留下再新建。核心库被重建时，手机上的在途动作应显示「待核对」而不是消失 [推断，交票 15 验收]。
- **交票 16**：新版迁移后旧版拒绝打开 → 自动回退必须连库回退；迁移前用 `VACUUM INTO` 或 `sqlite.backup()` 留快照 [推断]。
- 不进 SQLite：会话历史正文（从 Claude Code 会话记录按需读）、预览类事件、日志（按天轮转 JSON 行，不引日志库 [推断]）。

## 4. 测试

- 框架：`node:test` + `node:assert/strict`，直接跑 `.ts`；时钟、随机数、密钥依赖注入；覆盖率用 `--experimental-test-coverage` 和 `--test-coverage-lines` 等阈值 [实测 `node --help`]；跑测试一律 `nice -n 15`、限 `--test-concurrency`（feishu-cc `CLAUDE.md` 的规矩）。macOS Unix socket 路径上限 103 字节 [feishu-cc 规格 §3.3]，测试先查临时路径长度。
- 五层：
  1. 模块（各包 `test/`，每次提交前）。
  2. 一致性：`testkit/conformance` 的 `runAgentConformance(makeAdapter, makeNative)`，跑内存假适配器、Claude Code 适配插件（配 `testkit/fakes` 里按线协议冒充 mod 和钩子的假 Claude Code）、以及 `testkit/broken/` 的 12 个故意写错的适配器，各对应接入协议 §9.3 一条；元测试核对「每个错误适配器失败的正是它那条」，有一个全过即门槛失败。把 kickoff 首轮任务 04 的「至少 3 种」提到 12 种。假 Claude Code 的行为照实测写并标出处（钩子在框出现后 60–268 ms 才到、终端先答钩子不退出、`$.turn.abort` 后 Bash 转后台、Esc 后插件提交被拒原文 `the session was stopped and nobody has sent input since`）[实测报告 §0.2、§5]。
  3. 故障：只在接缝注入，生产入口与测试入口共用一个组装函数，不在生产代码埋故障点 [推断]。对照接入协议 §7 失败语义表：存储接缝（指定提交后子进程 SIGKILL 自己：认领落盘后答「执行」前崩溃、迁移中途崩溃）；进程（常驻进程作子进程，外部 kill/重启：交付中途崩溃、挂着的钩子重连）；Agent（假适配器/假 Claude Code 编排回执丢失三段、通道更替、运行实例更替、重复动作、迟到的回答/停止/证据、第二个写入者、两端同答、适配器抛错超时）；连接（`testkit/plugins/loopback` 丢、延、重、乱序、断；吊销后旧凭据）；时钟（过期、退避、「计时器不改状态」）；插件（激活/入口/回调抛错：故障边界认人、60 秒重试、1 小时再犯停用、认不出退出）。随机探索照 feishu-cc mod 的 `explore`（带种子、缩到最短序列）[feishu-cc `packages/mod/README.md`]。
  4. Claude Code 实验：照票 07 的 `.lab/` 做法；mod 逻辑在 Node 里用假 `$` 测；`claude plugin validate`（不跑代码、不开会话）进快速门槛，本机无 `claude` 就跳过；`claude plugin test`（「with no session, sign-in, or network」，`.test.ts` 文件会被它当测试，安装时不复制）进完整检查 [已核实·一手：Create a mod]。`--plugin-dir` 会往被加载目录写 `.claude-plugin/types/`，没有 tsconfig 时还加一个 [已核实·一手]，所以加载 `.lab/plugins/relay/` 暂存副本，不指向仓库；装进真实 `skills/` 要用户授权 [票 16 Notes]。
  5. 真机：按票 13 里程碑 1「现场」逐项；记 Claude Code 版本、iOS 版本、网络、提交号；分「真机/回放/模拟」[kickoff·设计 四]；原始材料放 `docs/evidence/m1/raw/`（已在 .gitignore）。
- 插件架构 §12 八项落点：吊销原型、打包下认插件、未接住异常 → 第 1 层；重启时挂着的钩子 → 第 3、4 层；同用户 Agent 能做什么 → 第 4 层；先加新再撤旧 → 第 3、5 层；事件循环占用 → 第 5 层采样（`perf_hooks`）[推断]；launchd → 票 16。
- 放弃：Vitest/Jest（多依赖、与生产不同运行时）；M1 先上 Playwright（iOS 特有行为测不到）。web 的 `.tsx` 不能被 Node 类型剥离运行（「`.tsx` files are unsupported」[已核实·一手]），所以 web 的自动测试只覆盖 `.ts` 写的状态模型 [推断]。

## 5. 构建与打包

- 常驻进程、插件、钩子、中转都不构建：运行的就是源码目录，「产物保留目录结构」自然成立，故障边界认插件第一天就能写测试 [插件架构 §11 第 7 项 (a)]。代价：启动时剥类型（可用编译缓存，§9.2）、只能可擦除语法、不能装进 `node_modules`。
- 安装后（交票 16）：每版本一个目录原样复制 `packages/{protocol,kit,daemon,claude-code-plugin,web/dist}` 加生产依赖；插件根目录随版本目录；testkit、tools 不装 [推断]。
- Claude Code 插件包：复制清单写死在文件里，测试核对清单完整、不含 `*.test.ts`。
- 手机网页：唯一的构建。Rolldown（自带 oxc 驱动的 TS/JSX 转换与压缩 [已核实·一手：Rolldown Notable Features]；JS 接口 `build()`、`watch()` 文档无实验标注 [已核实·一手：Rolldown Getting Started]）→ 带内容哈希的 JS、CSS、图标、manifest、SW，预缓存清单按产物生成 [推断]。产物 `web/dist/` 不入库，安装时从源码构建（网页在可信基里，不下载现成包）[推断]。

## 6. 依赖策略

1. 运行时依赖从零开始；手机网页只有 preact、@preact/signals（+ signals-core）。
2. 每加一个运行时依赖写理由（传递依赖数、能否自写、用在哪），依赖图测试核对（照 feishu-cc 的 `dependencies.test.ts`，feishu-cc 规格 §3.2）。
3. 精确版本，锁文件入库。
4. 只从公共源：本机 npm 默认源是公司内部源 [实测 `npm config get registry`]；仓库放 `.npmrc` 固定公共源，门槛检查锁文件地址（照 feishu-cc `CONTRIBUTING.md` 的 `lockfile` 步骤）。
5. 冷却期：pnpm 默认 `minimumReleaseAge` 1440 分钟；`strictDepBuilds` 默认开（有构建脚本没进 `allowBuilds` 就安装失败）；`blockExoticSubdeps` 默认开；`trustPolicy: no-downgrade` 可选 [已核实·一手：pnpm Mitigating supply chain attacks]。npm 11.10.0 起有 `min-release-age`（单位天）[二手]。例子：写作当天 oxlint 1.99.0 刚发布几小时 [实测 `npm view oxlint time.modified` = 2026-12-21T19:11]。
6. 升级逐个、看改动 [插件架构 §8]。

候选包 [实测 `npm view <包> version dependencies --registry=https://registry.npmjs.org`，2026-12-21]：

| 用途 | 包 | 直接依赖 | 倾向 |
|---|---|---|---|
| WebSocket 服务端 | ws 8.23.4 | 0 | 需要时可引；或自写帧（Node 26 有 `websocketMask`） |
| Web Push 发送（里程碑 2） | web-push 4.0.0 | 4（jws、asn1.js、http_ece、https-proxy-agent） | 自写（RFC 8291/8292 用 `node:crypto`）[推断] |
| ACME | acme-client 5.4.0 | 5（@peculiar/x509、asn1js、axios、debug、node-forge） | 倾向自写，见 §12.1 |
| 框架 | preact 11.3.0 | 0 | 用 |
| 状态 | @preact/signals 2.12.0 | 1（signals-core 1.15.0），peer `preact >=11` 支持 | 用 |
| 二维码 | qrcode-generator 2.0.4 | 0 | 配对设计需要时 |
| 打包 | rolldown 1.5.1 | 2（@oxc-project/types、@rolldown/pluginutils），无 postinstall | 用 |
| 打包（放弃） | vite 8.4.5 | 5（postcss、rolldown、picomatch、tinyglobby、lightningcss） | 不用 |
| 打包（放弃） | esbuild 0.28.2 | 0，但有 postinstall `node install.js` | 不用 |
| 依赖图测试 | oxc-parser 0.164.0 | 1 | 开发依赖 |
| 其他 | lit 3.3.3（3 依赖）、solid-js 2.0.6（3 依赖）、happy-dom 21.0.4（7 依赖）、playwright 1.66.1 | — | 不用 |

开发依赖基线：typescript（feishu-cc 用 7.0.2 跑通，公共源最新 7.1.2）；oxlint（feishu-cc 1.96.0，最新 1.99.0）、oxlint-tsgolint（7.0.2009 / 7.1.2000）；oxfmt（0.81.0 / 0.84.0）；@types/node 26.x [实测 feishu-cc `node_modules` 与 `npm view`]。TS 7.0 于 2026-07-08 稳定，从常规 `typescript` 包装、提供 `tsc`，7.0 没有编程接口（7.1 才有新接口）[二手：搜索摘要引 Microsoft 公告，原文没读]。oxlint 类型规则 2026-07 稳定、跟 TS 7.0.2 [二手：搜索摘要引 oxc 博客]。oxfmt 最近的官方公告是 2026-02 Beta [二手]。Rolldown 1.0 于 2026-05-07 稳定，Vite 8 于 2026-03-12 稳定 [二手：搜索摘要]。

## 7. 开发环境与一条命令跑起全部组件

- 本机 [实测]：Node 26.13.0（fnm 1.39.0 管理，另装有 16、22、24 多版）；npm 11.20.0；pnpm 12.16.1；无 bun、deno、go、rustc、caddy；无全局 tsc/oxlint 等；Claude Code 2.1.354；Codex CLI 0.179.0（shell 函数，带代理）。
- Node：`.node-version` 写 26.13.0，`engines.node` 写 `>=26.13.0`，常驻进程启动自查（照 feishu-cc `meetsNodeRequirement`）。
- 包管理器：倾向 pnpm 12，`packageManager` 写死（§11 第 1 项）。
- 类型检查：逐包 `tsc -p`、`noEmit`。四种 tsconfig 环境：Node（daemon、relay-server、testkit、tools、hook）；纯 TS（protocol、kit、wire：`types: []`）；Claude Code（mod：手写 `claude-code` 类型）；浏览器（web：`dom`、`webworker`，`jsx: react-jsx`、`jsxImportSource: preact`）。
- lint：oxlint 带类型规则（旗标以装上的版本为准）；格式化 oxfmt，行宽 120、单引号、无分号（同 feishu-cc `.oxfmtrc.json`）。不装 git 钩子工具、不设 CI（只本地提交不推送 [地图 Notes]）、不引 Turborepo/Nx [推断]。
- 命令：`pnpm dev`；`pnpm check`（锁文件来源、类型、lint、格式、依赖图、测试，目标一分钟内）；`pnpm test`；`pnpm check:full`（加随机探索种子、`claude plugin test`）；`pnpm lab:cc <场景>`（真 Claude Code 实验，每次确认授权）。
- `pnpm dev` = `node tools/dev.ts [--agent=fake|claude-code] [--transport=loopback|local-relay]`：建 `.relay/dev/`（0700）→ 构建网页并 watch → （可选）起只听 127.0.0.1 的 relay-server → `node --watch` 起常驻进程（插件根加 `testkit/plugins/`，启用 fake-agent；改代码即重启，天天走「重启后从账本恢复」[插件架构 §7.2]）→ 打印网页地址和配对码 → 终端里给假 Agent 场景控制台（流式回复、权限请求、选择题、计划确认、终端先答、电脑按 Esc、第二个写入者、丢回执、换通道；与故障测试共用 testkit 的场景脚本）→ Ctrl+C 逆序停。桌面浏览器开 `http://localhost:<端口>`（localhost 是否满足 Safari 的 SW 与 Web Crypto 待验证）；真 iPhone 要有效证书，只能走连接方案的真链路。

## 8. 手机网页

- iOS PWA 约束：Web Crypto、SW、Web Push 只在 HTTPS 且证书有效时可用 [票 12 Notes、票 13 Resolution]；网站数据与 Safari 隔离，主屏幕应用一方域名免 ITP 7 天清理 [连接调研 §2.7、§3.1]；一个来源一次安装，换域名要重装 [连接调研 §2.7 第 2 条]；传统 Web Push 每次必须显示通知，iOS 18.4 起有声明式 Web Push [连接调研 §3.1]，用户按 18.4 以上设计 [票 12 Notes]；切后台连接会断（[推断]），界面要能从快照 + 游标后事件重建；手机可能跑缓存的旧网页，版本不匹配显示「请刷新网页」[插件架构 §6.2]；网页代码在可信基里。
- 倾向：Preact 11 + @preact/signals + Rolldown。理由：零传递依赖，Preact 自称「Fast 3kB alternative to React」[已核实·一手：preactjs.com]；signals 适合流式文字局部更新 [推断]；React 写法两个 Agent 都熟；Rolldown 属 oxc 生态。不引路由库、状态库、CSS 框架（照原型手写 CSS）。
- 分层：`src/model/`（`.ts`：发件箱、送达分层、待核对、请求卡片状态机、能力到按钮映射、协议客户端，在 Node 里测）；`src/crypto/`（只经 Web Crypto）；`src/ui/`（`.tsx`，只读 model 的 signals，lint 禁它碰 crypto 和网络）；`src/sw.ts`（只缓存应用外壳，不缓存会话数据）[推断]。
- 放弃：不用框架（原型是原生 HTML+JS，只有两个 `<script>` [实测 grep]；但 M1 界面状态多，自写等于造小框架）；React 19（kickoff 建议；大一个数量级 [推断，没测体积]）；Lit/Solid/Svelte；Vite（多依赖，开发时网页最好就由常驻进程提供）；esbuild（postinstall）；tsc 直出不打包（无压缩、无哈希）；原生 App（要开发者计划，不在本票）。

## 9. 权限钩子进程

### 9.1 处境（实测）

- `timeout` 86400 时 900 秒后答复仍生效；终端先答时钩子不被取消、挂到会话退出 [实测报告 §0.2]。
- 框出现（mod 的 `session.state` 变 `waitingFor: permission prompt`）到钩子打出第一行日志：60–268 ms，中位约 114 ms，n=18 [实测：用 scratchpad 的 `gap.py` 比对票 07 `.lab/logs/{T1-abcg,T1-c2,T1-d,T1-f,01-selfcheck,T9-bg,T3-a,T3-b}/` 的 `events.jsonl` 与 `perm/perm.log`；那次钩子是 Python，解释器启动约 32 ms]。Claude Code 自己拉起钩子就要几十到两百多毫秒，解释器快慢在这里看不出。
- 钩子命令经 shell，`${CLAUDE_PLUGIN_ROOT}` 展开；票 07 用 `/usr/bin/python3 -I "${CLAUDE_PLUGIN_ROOT}/hooks/perm_hook.py"`，解释器写绝对路径 [`.lab/bin/build_plugins.py` 的 `PERM_CMD`]。
- 本机 node 只来自 fnm：`which node` 是每个 shell 一个的临时链接 `~/.local/state/fnm_multishells/<编号>/bin/node`，真实位置 `~/.local/share/fnm/node-versions/v26.13.0/installation/bin/node`；`/opt/homebrew/bin/node`、`/usr/local/bin/node` 都不存在；`/usr/bin/env -i /bin/sh -c 'command -v node'` 输出 `no node on minimal PATH` [实测]。票 07 的实验 PATH 里也没有 node [`.lab/bin/cc`]。后台会话的环境来自后台服务首次启动时 [实测报告 §7.1]。

### 9.2 启动与内存（实测，scratchpad `hookbench/bench.py`，25 次中位数）

| 写法 | 启动中位 | p90 | 空闲挂着 RSS |
|---|---|---|---|
| `/bin/sh -c 'exit 0'` | 8.3 ms | 11.0 ms | sleep 进程 1.1 MiB |
| `curl --version` | 9.6 ms | 13.2 ms | — |
| `node -e 0` | 24.1 ms | 25.9 ms | — |
| node 跑两个 `.ts` 模块 | 41.7 ms | 45.1 ms | 77.4 MiB |
| 同上，`NODE_COMPILE_CACHE` 热 | 26.5 ms | 27.8 ms | 52.3 MiB（冷时第一次仍 77.1） |
| node 跑 `.mjs` | — | — | 52.0 MiB |
| `python3 -I -c pass` | 32.1 ms | 34.1 ms | — |

- 没有 `package.json` 的目录里跑 `.ts` / `.mts`，Node 26 没有打印模块类型警告 [实测 `hookbench-nopkg/`，上级目录无 package.json]。
- 类型剥离多占约 25 MiB，[推断] 是剥离用的 WebAssembly 解析器，编译缓存热时不加载。

### 9.3 倾向：Node 26 跑 TS 源码

- 做法：源码 `claude-code-plugin/src/hook/`，共用 `src/wire/`；`hooks.json` 命令写 node 绝对路径（安装时取常驻进程 `process.execPath` 的真实路径）+ `"${CLAUDE_PLUGIN_ROOT}/src/hook/entry.ts"`，`timeout: 86400`；入口先 `module.enableCompileCache(<缓存目录>)` 再动态 import 主模块 [推断]。行为：读 stdin → 生成请求 ID → 经本机端点登记 → 长轮询 → 断线退避重连带同一请求 ID [票 09 Resolution] → 收到「退出」不作答复地退出 → SIGTERM 尽力通知再退 → 连不上就一直等，绝不自动允许 [插件架构 §4.6 第 3 条]。
- 理由：线协议只有一份；重连、对账逻辑可以和适配插件一起进一致性测试；启动差距不构成理由。代价：每个挂着的请求约 52–77 MiB；依赖稳定的 node 绝对路径。
- 放弃：sh + `curl --unix-socket`（快、小，但 JSON、重连、信号难写难测，协议两份）；Go/Swift 二进制（本机无 Go；协议两份；内存真成问题再换这一个文件）；Python（第二语言）；Claude Code 的 HTTP 钩子（`hooks.json` 里 `type: http`）——要常驻进程开 TCP 端口，能否打 Unix socket、能否长时间挂着、重启能否续上都没查，也不在实测过的路线上。

## 10. 交给 Codex 并行写的部分与验收

- 背景：上一轮 Codex 的代码与结论已丢弃 [地图 Notes 第 1 条]，Claude 主导；本机 Codex CLI 0.179.0 [实测]。
- 原则：只给叶子（不在可信基里，或有外部权威判据）；接口和验收测试 Claude 先写（先红）；判据（测试、一致性套件、故意写错的实现、测试向量）不在 Codex 可改路径里；一任务一 git 工作树一目录，两边不改同一文件 [kickoff·交接「两个开发 Agent 如何合作」]。
- 适合：中转服务（若自写；判据是 Claude 写的路由规格和测试，加长时间断线重连）；手机网页展示组件（判据：model 接口由 Claude 定、真机对照原型、lint 禁 ui 碰 crypto/网络）；`tools/dev.ts`；ACME 最小客户端（若需要；判据：Pebble 或 Let's Encrypt 测试环境签出证书）；Web Push 发送端（里程碑 2；判据：RFC 8291 附录算例逐字节对上 [推断：RFC 附录有算例，本次没打开 RFC]）。
- 不给：核心四模块、插件宿主、存储、Claude Code 适配两半和线协议、一致性套件和假适配器、端到端加密与配对、lint 与依赖规则。
- 验收：自动脚本 `tools/accept.ts <任务>`（改动路径在允许清单内、锁文件未变、无新增 lint 关闭注释、`pnpm check` 过、任务测试过、错误实现仍被抓）→ Claude 用 code-review 技能按规范与规格两轴评审，再按 codebase-design 看接口深浅 → 不合格退回，不在 Codex 分支上修补 [推断] → 记录采用/拒绝/返工。

## 11. 需要主会话拍板的事项

1. **包管理器用 pnpm 还是 npm**
   - 你会看到什么：仓库命令是 `pnpm …` 还是 `npm …`；新发布的依赖版本要等一天才装得上；一个包没声明就 import 别的包时，pnpm 下安装后直接报错，npm 下常常碰巧能用。
   - 选项：(a) pnpm 12（本机 12.16.1）；(b) npm 11 工作区（feishu-cc 的做法，本机 11.20.0，也有 `min-release-age` 和 `allowScripts`）。
   - 推荐 (a)：严格依赖给包间依赖方向多一道机械检查；冷却期、拒跑安装脚本、拒非常规来源子依赖默认开。代价：与 feishu-cc 不同。
   - 不决定：实现时照 feishu-cc 用 npm，依赖方向只靠 lint 和依赖图测试。
2. **质量门槛要不要照搬 feishu-cc 的变异测试、复杂度乘未覆盖率评分和重复代码检测**
   - 你会看到什么：照搬则每个里程碑结束前跑数小时完整检查（feishu-cc 里程碑 5 结束时变异测试一项 7 小时 15 分 [feishu-cc `CONTRIBUTING.md`]），期间机器变慢；不照搬则「测试守不守得住」只靠 12 个故意写错的适配器证明，覆盖只到 Agent 接入契约。
   - 选项：(a) 里程碑 1 用快速门槛 + 故意写错的实现，核心四模块在里程碑 2 出门前补一次变异测试；(b) 第一天照搬两级门槛（crapper、dryer、mutator 三个 Python 工具）；(c) 只用快速门槛。
   - 推荐 (a)：先在真机走通核心承诺，出门前再对最怕漏测的核心上变异测试。
   - 不决定：实现时按 (c)，核心有无被守住没有量化证据。
3. **手机网页用 Preact 加 signals、不用框架，还是 React**
   - 你会看到什么：蜂窝网络下第一次打开要下载多少；以后改界面多快。
   - 选项：(a) Preact 11 + @preact/signals；(b) 不用框架；(c) React 19（kickoff 建议）。
   - 推荐 (a)：网页握着设备密钥，第三方代码越少越好；界面状态多，不用框架等于自写一个。
   - 不决定：默认照 kickoff 用 React，可信基多一组依赖、首次加载更大。
4. **权限钩子用 Node 还是 shell 加 curl**
   - 你会看到什么：手机卡片出现快慢差在几十毫秒内（Claude Code 自己拉起钩子就要 60–268 ms [实测]）；每个挂着的请求占一个进程，Node 约 52–77 MiB，shell 加 curl 几 MiB [实测加推断]。
   - 选项：(a) Node 26 跑 TS，共用线协议，开编译缓存；(b) `sh` + `curl --unix-socket`，协议另写；(c) Go/Swift 小二进制。
   - 推荐 (a)：同一请求 ID 重连、退避、重启对账能和适配插件一起进一致性测试。
   - 不决定：多半照票 07 写成脚本，协议两份，常驻进程重启时卡片能否续上没有测试守着。
5. **自写中转用什么写**（连接方案若要自写中转）
   - 你会看到什么：香港服务器上装 Node 运行时（约 150 MB 磁盘、空闲约 50 MiB 内存）还是一个十几 MB 的二进制；改中转协议时改一种还是两种语言。
   - 选项：(a) Node 26 + TS 零依赖；(b) Go；(c) 现成软件只写配置。
   - 推荐：应用层加密的自建中转选 (a)；TLS 直通优先评估 (c) [推断]。
   - 不决定：票 15 不知道中转按哪种语言排。
6. **连接方案若选「TLS 直通、网页由 Mac 提供」，Mac 上的 HTTPS 和证书归谁**
   - 原始发现（一行）：插件架构 §3.4 原文「`transport.ingress`：把入站帧连同路由信息原样交给核心唯一的入口」，入口是 `send(帧)`；TLS 直通时中转交来的是 TLS 字节流，不是帧。
   - 你会看到什么：平时无差别；连接插件出缺陷时，TLS 终止在插件里它就读得到明文、可能下发错的网页脚本；终止在宿主手机面里，它最多让手机连不上。
   - 选项：(a) TLS 终止、私钥、ACME、静态网页、手机协议归宿主手机面，连接插件只搬 TLS 字节流，改插件架构 §3.4 的接口为字节流（或两种都支持）；(b) 维持帧接口，TLS 内再加应用层端到端加密，另想网页脚本完整性办法；(c) 连接插件终止 TLS 并列入可信基。
   - 推荐 (a)：一层加密、可信基不扩大；代价是改一处上游接口、宿主多一个 HTTPS 服务。连接方案选应用层加密中转时本项作废。
   - 不决定：连接插件很可能顺手做进 HTTPS，进了可信基而文档仍写它只搬密文。
7. **Relay 用哪一份 Node**
   - 原始发现（一行）：`/usr/bin/env -i /bin/sh -c 'command -v node'` 输出 `no node on minimal PATH`。
   - 你会看到什么：用 fnm 那份时，哪天 `fnm uninstall 26.13.0` 或换默认版本，常驻进程和权限钩子可能起不来，手机上表现为电脑离线、权限只能在电脑上答；Relay 自带一份时多占约 150 MB 磁盘。
   - 选项：(a) 安装时记下 fnm 那份的真实绝对路径；(b) Relay 安装时下载并校验一份官方 Node 26；(c) 靠 PATH。
   - 推荐：里程碑 1 用 (a)，票 16 落地时改 (b)；(c) 不可行。
   - 不决定：多半在 hooks.json 里写 `node …`，后台会话和 launchd 环境下钩子起不来。
8. **交给 Codex 的范围**
   - 你会看到什么：哪些代码是 Codex 写的、返工多少。
   - 选项：(a) 只给 §10 列的叶子，判据 Claude 先写；(b) 再加核心或适配插件模块，Claude 评审；(c) 不用 Codex。
   - 推荐 (a)：上一轮 Codex 的代码已被丢弃；叶子出错影响面小、有外部判据。
   - 不决定：票 15 没有分工依据。
9. **里程碑 1 里提醒渠道做到哪一步**
   - 原始发现（一行）：本票题目写「第一个里程碑只用到三个：Agent 接入、连接与中转、提醒渠道」，票 13 Resolution 把「Mac 直接发 Web Push 的提醒插件」放在里程碑 2。
   - 你会看到什么：里程碑 1 时手机网页没开着，电脑上来了权限请求，手机会不会响。
   - 选项：(a) 里程碑 1 只做提醒扩展点和测试用假渠道，真 Web Push 留里程碑 2；(b) Web Push 提到里程碑 1。
   - 推荐 (a)：里程碑 1 是桌边跑通，人在电脑旁；假渠道先测通接口、待办和吊销时删订阅。
   - 不决定：两处说法不一，票 15 会随手二选一。

## 12. 对齐点

### 12.1 与连接方案（票 12）

`docs/design/connectivity.md` 在本会话两次检查（`ls docs/design/`）时都不存在，下面是条件式写法，接手者要在它出现后逐条核对。

| 连接方案若选 | Mac 端要什么 | 中转 | 技术栈落点 |
|---|---|---|---|
| 应用层端到端加密的自建 WSS 中转 | 不要公网证书；Mac 是 WebSocket 客户端（Node 26 有全局 `WebSocket`）| 自写（§11 第 5 项），要 WebSocket 服务端（ws 或自写） | 加纯 TS 的 `packages/e2e/`，只用 Web Crypto，手机与核心共用一份；网页脚本不能由中转下发 [连接调研 §2.7 第 1 条] |
| TLS 直通中转，网页由 Mac 提供 | `node:https` 服务、证书热换、静态网页、手机协议；ACME 签发续期；私钥只在 Mac | 可能只是配置（SNI 转发 + 反向隧道）| §11 第 6 项；手机协议可考虑 SSE（自带重连和 `Last-Event-ID` 续传）+ POST，免 WebSocket 服务端 [推断] |
| 局域网直连加有效证书 | 同上，ACME 只能 DNS 验证 | 无 | 同上 |

- ACME（若 Mac 自己签证书）：
  - **`node:crypto` 的证书接口（已查）**：`node:crypto` 导出里与证书相关的只有 `Certificate`（旧的 SPKAC 类）和 `X509Certificate`；后者的方法全是解析和校验（`subject`、`subjectAltName`、`validTo`、`fingerprint256`、`checkHost`、`checkIssued`、`checkPrivateKey`、`verify` 等），**没有生成 CSR 或证书的接口**；能导出公钥的 SPKI DER（P-256 为 91 字节）[实测 `node -e` 打印导出列表和 `X509Certificate.prototype` 方法名]。所以自写 ACME 客户端要手写 PKCS#10 CSR 的 DER 编码，TLS-ALPN-01 还要手写带 acmeIdentifier 扩展的自签证书 [推断]。手写 DER 的具体工作量没估算。
  - 三条路：自写最小客户端（零依赖，倾向）；`acme-client`（5 个直接依赖，进常驻进程可信基）；外部 lego、acme.sh（不进进程但多一个要托管的东西；本次没查这两个的文档）。
  - 挑战方式：HTTP-01 要中转把 80 端口也转给 Mac；TLS-ALPN-01（RFC 8737）走 443 直通；DNS-01 要 Mac 持有 DNS 服务商 API 凭据，局域网直连只能用它 [推断]。
  - 续期必须全自动：Let's Encrypt 计划 2028-02 前把最长有效期降到 45 天，授权复用期从 30 天降到 7 小时，建议用 ARI，否则约在寿命三分之二时续 [二手：搜索摘要引 letsencrypt.org「From 90 to 45」「Certificate Lifetime Rationale and Plans」，原文没读]。
- 端到端加密原语（若有应用层加密）：必须在 Safari Web Crypto 和 Node 里都有原生实现，否则手机要引 JS 密码库进可信基 [推断]。Ed25519 约 Safari 17 起可用；X25519 2024-12 在 WebKit 默认开启，**从哪个 iOS 版本可用待验证** [二手：Igalia 博客]；另有一个 2023 年的 WebKit 缺陷报告说 Ed25519 签名结果不符预期，是否已修没查。
- 网页来源（域名）里程碑 1 就要定死（一个来源一次安装）。
- 代理：launchd 起的进程没有 shell 里的代理变量 [feishu-cc 规格 §3.4]；Node 26 的 `node:http` 导出了 `setGlobalProxyFromEnv` [实测]，WebSocket 客户端走不走它没查。

### 12.2 与票 16

不能装进 `node_modules`；版本目录原样复制；Node 来源（§11 第 7 项）；迁移前快照（§3）；插件包复制清单和两个生成文件、hooks.json 写 node 绝对路径；Claude Code 版本变化后重跑 `claude plugin validate`/`test` 和实验；launchd KeepAlive 实测；本机端点 socket 路径不超过约 100 字节、避免空格 [feishu-cc 规格 §3.3]，路径布局可照 feishu-cc 的 `~/.local/state/<名>/`、`~/Library/Logs/<名>/` [推断]。

### 12.3 与票 15

一致性套件、故意写错的适配器、故障注入件作第一批任务；插件架构 §12 八项按 §4 落层；「核心库重建时在途动作显示待核对」进验收；提醒渠道范围（§11 第 9 项）。

## 13. 待实测与没查完的问题（接手的人从这里继续）

没查完的：
1. `docs/design/connectivity.md` 出现后逐条核对 §12.1，尤其 §11 第 5、6 项是否作废。
2. 手写 CSR / 自签证书 DER 的工作量（`node:crypto` 已确认没有生成接口）；lego、acme.sh 的文档没查。
3. Claude Code 的 HTTP 钩子（`type: http`）能否指向 Unix socket、能否长挂：没查（可查 code.claude.com 的 hooks 文档）。
4. `sqlite.backup()` 的文档正文（Node v26 SQLite 页面在 100000 字符处截断，可用 WebFetch 加 offset 100000 续读）。
5. TS 7.0/7.1、oxlint 类型规则、oxfmt、Rolldown 1.0、Vite 8 的发布日期只来自搜索摘要，原文没打开。
6. X25519 在 iOS 哪个版本可用；Safari 对 `http://localhost` 的 SW 与 Web Crypto。
7. Node 权限模型的稳定性。
8. frp、rathole 能否做 TLS 直通：没查文档。

待实测：
1. pnpm 严格依赖在本仓库布局下是否真能挡住未声明的工作区包 import。
2. 真插件包在 Claude Code 拉起的环境里跑 `.ts` 钩子无模块类型警告（scratchpad 已试过一例，§9.2）。
3. 编译缓存对真钩子的效果（41.7→26.5 ms、77→52 MiB 只是两文件例子）。
4. 不可导出的 `CryptoKey` 存在 iOS 主屏幕应用 IndexedDB 里长期是否保留。
5. 真实账本负载下的提交延迟（§3 是空库单行）。
6. 调大 `Error.stackTraceLimit` 后，故障边界对第三方库深处抛错的识别。
7. `claude plugin test` 在本机公司托管设置的内置守卫下能否跑。
8. 香港服务器上 Node 26 官方 Linux 二进制的下载与运行。

原计划写成长文、本稿只写了要点的：§4 各层的具体用例表、§7 `pnpm dev` 的配置文件形状、§10 每个 Codex 任务的允许路径清单。

## 14. 本会话的临时文件

全部在 `/private/tmp/claude-501/s/845861971561/scratchpad/`：`hookbench/`（`wire.ts`、`hook.ts`、`wait.ts`、`wait.mjs`、`bench.py`、`sqlitebench.ts`、`package.json`、`.cache/` 编译缓存；sqlite 测试库已自删）、`hookbench-nopkg/`、`gap.py`。没有遗留进程。

## 15. 来源

公开文档（[已核实·一手] 为读过原文）：
- Node.js v26 TypeScript：https://nodejs.org/docs/latest-v26.x/api/typescript.html [已核实·一手]
- Node.js v26 SQLite：https://nodejs.org/docs/latest-v26.x/api/sqlite.html [已核实·一手，前 100000 字符]
- Node.js v26 Single executable applications：https://nodejs.org/docs/latest-v26.x/api/single-executable-applications.html [已核实·一手]
- Evolving the Node.js Release Schedule：https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule [已核实·一手]
- Node.js Releases：https://nodejs.org/en/about/releases/ [搜索摘要]
- Claude Code「Create a mod」：https://code.claude.com/docs/en/plugins/mods/create [已核实·一手]
- Claude Code「Mods reference」：https://code.claude.com/docs/en/plugins/mods/reference [已核实·一手]
- SQLite PRAGMA：https://www.sqlite.org/pragma.html [已核实·一手]
- pnpm「Mitigating supply chain attacks」：https://pnpm.io/supply-chain-security [已核实·一手]
- Rolldown Getting Started / Notable Features：https://rolldown.rs/guide/getting-started 、https://rolldown.rs/guide/notable-features [已核实·一手]
- Preact：https://preactjs.com/ [已核实·一手]
- Announcing TypeScript 7.0：https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ [二手：搜索摘要]
- Oxc type-aware linting stable：https://oxc.rs/blog/2026-07-22-type-aware-linting-stable ；Oxfmt Beta：https://oxc.rs/blog/2026-02-24-oxfmt-beta [二手：搜索摘要]
- Announcing Rolldown 1.0：https://voidzero.dev/posts/announcing-rolldown-1-0 ；Vite 8：https://vite.dev/blog/announcing-vite8 [二手：搜索摘要]
- npm min-release-age：https://dev.classmethod.jp/articles/npm-v11-min-release-age/ [二手]
- Let's Encrypt：https://letsencrypt.org/2025/12/02/from-90-to-45 、https://letsencrypt.org/docs/cert-lifetimes/ [二手：搜索摘要]
- Igalia「Can I use Secure Curves in the Web Platform?」：https://blogs.igalia.com/jfernandez/?p=1913 [二手]

本机命令 [实测]（结果已写在正文对应处）：`node --version`、`npm --version`、`pnpm --version`、`bun/deno/go/rustc/caddy --version`（均不存在）、`which -a node`、`fnm list`、`ls -la /opt/homebrew/bin/node /usr/local/bin/node`、`/usr/bin/env -i /bin/sh -c 'command -v node'`、`file -L ~/.local/bin/claude`、`claude --version`、`codex --version`、`node -p "process.versions"`、`node -p "Error.stackTraceLimit"`、`node -e` 查 `node:http` 与 `node:crypto` 导出、`node --help`、`npm config get registry`、`npm view <包> ... --registry=https://registry.npmjs.org`、scratchpad 里的 `bench.py`、`sqlitebench.ts`、`gap.py`。

仓库与旧作文件：票 08、09、11、13、14、15、16 的 Resolution/Notes；`docs/design/plugin-architecture.md`、`agent-protocol.md`；`docs/research/claude-code-measurements.md`、`claude-code-attach-surfaces.md`、`remote-agent-clients-and-connectivity.md`、`plugin-kernel-feishu-cc-dreamux.md`；`docs/kickoff/relay-start.md`、`relay-design.md`；`.lab/bin/cc`、`.lab/bin/build_plugins.py`、`.lab/src/perm_hook.py`、`.lab/logs/*/events.jsonl` 与 `perm/perm.log`；feishu-cc 的 `package.json`、`tsconfig.base.json`、`.oxlintrc.json`、`.oxfmtrc.json`、`CLAUDE.md`、`CONTRIBUTING.md`、`docs/spec.md` §3、`docs/requirements.md`、`packages/mod/{README.md,hooks/register.ts,src/install.ts}`、`packages/bridge/src/core/{store.ts,transaction.ts}`、`packages/bridge/src/host/fault.ts`、`scripts/quality-tools.txt`。
