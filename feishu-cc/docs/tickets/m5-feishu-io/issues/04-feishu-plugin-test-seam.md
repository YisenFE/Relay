# 04: `feishu` 插件里开发包、开放接口、钥匙串包在哪一层，测试从哪里换成假的，覆盖率门槛怎么过，跑真入口的测试怎么不连飞书

Type: grilling
Status: resolved
Blocked by: 01, 03

## Question

1. **分层**：飞书官方 Node 开发包（下称“开发包”）的长连接、开放接口的调用、读钥匙串，各包成什么接口；薄壳以外的逻辑（归一化、发送队列、回调应答、长连接收养）都能不连飞书测到。
2. **测试怎么换上假的**：插件工厂只收 `config`、`store`、`log`、`clock`，没有放开发包的位置。(a) 插件模块导出一个收端口的构造函数，`index.ts` 的工厂用真端口调它，测试用假端口调、经夹具装上；(b) 给工厂加一个宿主端口；(c) 在本机起一个假的飞书服务（开放接口加长连接），让真开发包连它。
3. **薄壳怎么过门槛**：每个 `src` 函数都要被测试调用过，只有“只能作为独立进程跑的代码”能在 `quality/coverage-baseline.json` 里带理由豁免。包真开发包、真钥匙串的那层，测试怎么调到；它里面的变异体靠什么杀。
4. **跑真入口的测试**：`packages/bridge/test/feishu-cc.test.ts` 用真入口 `src/cli/feishu-cc.ts` 跑 `feishu-cc run`，插件根目录就是 `src/plugins/`。`src/plugins/feishu/` 一出现，这些测试就会装上真的 `feishu` 插件，去读钥匙串、连飞书。另外它们用的配置（`test/helpers.ts` 的 `VALID_CONFIG`）没有 `feishu` 段，`feishu.app_id` 变成必填后会停工。怎么挡住。

需要用户定：否。

## 为什么还没定

- `packages/bridge/src/host/contract.ts` 的 `FactoryInput`：`{ config, store, log, clock }`。M4 票 04 定的是“核心动作、配置服务、飞书收发不在其中，走内核服务（`ctx.use`）”，说的是别的插件怎么用飞书收发，没说 `feishu` 插件自己怎么拿到开发包、怎么被换成假的。
- `CONTRIBUTING.md` 的 “Coverage”：每个 src 函数要被测试调用过；只能作为独立进程跑的代码在 `quality/coverage-baseline.json` 里带理由豁免，并由端到端测试覆盖。包开发包的薄壳不是独立进程。
- `packages/bridge/src/cli/cli.ts` 的 `runCommand`：`pluginRoot` 固定是 `../plugins/`。`packages/bridge/test/feishu-cc.test.ts` 用真入口跑 `run`，`HOME` 指向临时目录，配置是 `test/helpers.ts` 的 `VALID_CONFIG`（`'takeover:\n  default_new: false\n'`）。
- `docs/spec.md` §16.1：`feishu.app_id` 随 `feishu` 段在 M5 成为必填。
- `docs/spec.md` §19：“插件：配假的核心和假的飞书收发，测插件行为”。
- 开发包能不能把地址指到本机的假服务，见票 01 第 9 项。

## 已知的选项

- **(a) 构造函数收端口**：不改宿主；薄壳只剩几行，门槛里可以对本机一个极简的假服务调一次（如果开发包允许改地址），否则只能靠门槛外在测试应用上实测，要在 CONTRIBUTING 里加一种豁免。
- **(b) 宿主端口**：宿主为一个插件多一种东西，别的插件也拿得到；测试换端口的写法和别的插件一致。
- **(c) 假的飞书服务**：测到真开发包，最贴真；要仿长连接的 protobuf 帧（`docs/research/feishu-open-platform.md` 第 2.2 节），工作量大，开发包升级时可能要跟着改。
- **真入口的测试**：测试配置写上 `feishu.app_id` 并 `plugins.feishu: false`；或默认配置里 `feishu` 默认关（和产品要的相反）；或入口认一个只供测试的环境变量换插件根目录（多一处只为测试的代码）。

## Answer

定（2026-12-16，主会话）。去处：`docs/spec.md` §3.2（依赖）、§8.9（新增的“插件的结构和测试”）、§2（本机的假飞书服务）、§19；`CONTRIBUTING.md` 不用改（没有新豁免）；`docs/plan.md` M5 第 1 条。

1. **分层**：开放接口不经开发包，开发包只用来管长连接。
   - `src/plugins/feishu/` 的插件模块导出一个构造函数，收三个端口：
     - **开放接口**：发一个 HTTP 请求，回状态码、响应头和返回体。真端口用 Node 自带的 `fetch`，设 10 秒超时（票 02 第 7 条）。访问令牌由插件自己取、自己缓存：提前 3 分钟过期，遇到 99991663 重取。
     - **长连接**：新建一个连接，带 `start`、`close` 和连上、掉线、重连、出错、事件、卡片回调这几个回调。真端口包开发包的 `WSClient` 和事件分发器。
     - **读密钥**：票 05。
   - 归一化、发送队列、回调应答、连接管理都在构造函数里，不连飞书就能测全。
   - `index.ts` 的工厂用真端口调构造函数。
   
   理由：开发包的 `Client` 成功时拿不到响应头，默认没有超时，遇到 99991663 不重取令牌，令牌缓存整个进程共用，取令牌失败还会把 App Secret 写进日志（`docs/research/feishu-node-sdk.md` 第 7 节）。这些都要绕开。自己调 `fetch` 加一个取令牌的函数，比给它配 `httpInstance`、`cache` 再过滤日志简单。M5 用到的开放接口不到十个。
2. **测试经构造函数换上假端口**，由夹具插件装上。不为了换假端口改宿主、给工厂加参数（票 07 第 5 条给工厂加的报状态端口是另一回事）。
3. **真端口在门槛里对本机的假飞书服务测**，不加新的覆盖率豁免：
   - 开放接口的薄壳对本机 HTTP 服务测；
   - 长连接的薄壳对本机 WebSocket 服务测，帧格式照 `docs/research/feishu-node-sdk.md` 第 9 节，调研时已在本机跑通；
   - 读密钥的薄壳收命令路径（默认 `/usr/bin/security`），测试换成一个假的可执行脚本。
   
   这些测试杀薄壳里的变异体。假飞书服务也给票 03 第 8 条的契约测试用，放在 `packages/bridge/test/` 的辅助里。编码帧要用的库，作为固定版本的开发依赖加进来，在实现时定。
4. **跑真入口的测试**：`test/helpers.ts` 的 `VALID_CONFIG` 加上 `feishu.app_id`（假值）和 `plugins.feishu: false`。真入口不加任何只为测试的参数。
