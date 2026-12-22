# Relay 的连接与中转（草案）

- 状态：**未完成草案，2026-12-21 因会话重启中断**。§0–§2 已写成正文；§3 起是要点和已查到的事实，没有展开成正文，见文末「§3 之后：要点、已查事实与未完成项」。草案，待主会话审定。
- 日期：2026-12-21
- 对应票：票 12「连接与中转」（`docs/wayfinder/relay-plan/tickets/12-grilling-connectivity.md`，决定手机怎样连回电脑）。本文只起草，不改票、不改地图；定案由主会话审定后写进票 12 的 Resolution。
- 范围：
  - 本文定这些事：手机到电脑的连接、中转、证书、手机网页的来源与防篡改、配对与吊销、断线恢复、Web Push。
  - 核心四个模块的内部和 Agent 接入契约不在范围内，分别见 `docs/design/plugin-architecture.md`、`docs/design/agent-protocol.md`。
  - 技术栈归票 14「技术栈与工程骨架」，本文只写约束，见 §12。
- 验证状态：没有做任何网络实测。凡依赖真机或真实网络的结论都标「待实测」，逐项列在 §10。
- 依据的写法：
  - [票 NN]：`docs/wayfinder/relay-plan/tickets/` 下的票。
  - [调研·连接 §x]：`docs/research/remote-agent-clients-and-connectivity.md`。
  - [插件架构 §x]：`docs/design/plugin-architecture.md`（已审定）。
  - [接入协议 §x]：`docs/design/agent-protocol.md`（已审定）。
  - [kickoff·设计 小节]：`docs/kickoff/relay-design.md`。
  - [实测 小节]：`docs/research/claude-code-measurements.md`。
  - 公开一手文档在句中直接给出处，链接汇总在 §13。社区文章、论坛帖、新闻稿标「二手」。
  - [推断]：本文自己的判断，没有直接证据。
- 用词：
  - 领域词以 `GLOSSARY.md` 为准。GLOSSARY 里的「设备」专指运行会话的电脑。所以本文把手机叫「手机」，把核心里每台已配对手机的记录叫「手机记录」。插件架构文件里的「设备记录」（例如 §11 第 8 项）指的就是它；要不要统一叫法，见 §11 第 9 项。
  - 架构词照 codebase-design 技能，与插件架构文件同义：
    - **模块**：有接口、有实现的任何东西。
    - **接口**：调用方要知道的全部事实，包括不变量和出错方式。
    - **深度**：小接口后面藏了多少行为。
    - **接缝**：不改这一处代码就能换掉行为的位置。
    - **适配器**：在接缝上满足接口的具体实现。
  - 「常驻进程」指 Mac 上的电脑端常驻进程；「核心」指常驻进程里守安全底线的那部分。「中转」指自建在香港服务器上的中转程序。
  - `<域名>` 指用户买的域名。`m1` 是第一台 Mac 的标签，第二台是 `m2`，依此类推。
- 缩写（正文第一次出现时也会再解释）：

| 缩写 | 意思 |
|---|---|
| TLS | 网页 HTTPS 用的加密连接协议，本文默认 TLS 1.3 |
| SNI | TLS 握手开头以明文携带的目标主机名，中转靠它决定转给谁 |
| ALPN | TLS 握手里双方协商「接下来讲什么协议」的扩展 |
| ACME | 自动申请和续期证书的协议，Let's Encrypt 用它 |
| CA | 签发证书的机构，本文指 Let's Encrypt |
| HTTP-01、TLS-ALPN-01、DNS-01、DNS-PERSIST-01 | ACME 证明「这个域名归我」的四种验证方式：分别经 80 端口的网页、经 443 端口的特殊 TLS 握手、经 DNS 里的临时记录、经 DNS 里的一条长期记录 |
| CAA | DNS 里的一种记录，声明哪个 CA、哪个账号、用哪种验证方式可以给这个域名签证书 |
| CT | 证书透明日志：公开信任的证书都要登记在公开日志里，任何人都能查 |
| ARI | ACME 的续期建议扩展，CA 告诉客户端什么时候该续 |
| WSS | 跑在 TLS 上的 WebSocket，网页和服务器之间的双向长连接 |
| VAPID | Web Push 发送方向推送服务证明「我是谁」的签名令牌 |
| APNs | 苹果推送通知服务，iPhone 上的 Web Push 也经它送达 |
| SW | service worker，网页的后台脚本，能离线缓存网页 |

## 0. 结论先行

### 0.1 一段话

第一个里程碑就走「香港中转 + TLS 直通」。

- **连接**：Mac 主动连到香港中转，保持一条隧道。手机用浏览器访问 `https://app.<域名>`。中转只读 TLS 握手里明文的主机名（SNI），把字节原样转给对应的 Mac；手机的 TLS 在 Mac 上终止。
- **TLS 终止的位置**：核心里新设的「手机端点」模块。它负责证书、网页、WebSocket、配对和手机协议。
- **证书**：Mac 自己用 ACME 向 Let's Encrypt 申请，验证走 TLS-ALPN-01。CAA 记录的 `accounturi` 把签发限定在 Mac 自己的 ACME 账号上。中转改不了网页，靠的就是这一条：中转握着这些名字解析到的 IP，没有 CAA 限制，它自己就能签到一张有效证书。
- **加密层数**：TLS 本身就是手机与核心之间的端到端加密，不再叠应用层加密。手机的身份靠不可导出的手机密钥签名证明；凭据代次和逐条授权仍在核心。
- **插件接口**：连接与中转插件从「搬密文帧」改为「搬 TLS 字节流」，仍不在可信基里。
- **推送**：由 Mac 直接发 Web Push，与连接解耦。
- **用户要做的事**：开工前买一台香港轻量服务器和一个域名，设几条 DNS 记录。iPhone 上不用装描述文件。

### 0.2 逐题结论

| # | 题目 | 结论 | 详见 |
|---|---|---|---|
| 1 | 第一个里程碑用哪条带有效证书的连接、以后怎样演进、用户要做什么 | 香港中转加 TLS 直通，开工就买服务器和域名。网页地址 `app.<域名>` 从第一个里程碑起就不再变；每台 Mac 另有连接地址 `mN.<域名>`。局域网直连、IPv6 直连以后作为另外的连接插件，接到同一个 TLS 入口上。描述文件方案不采用 | §2 |
| 2 | 手机网页的代码从哪里来、怎样更新、怎样防篡改 | 随常驻进程发版，由 Mac 经 TLS 下发，SW 缓存；更新靠 SW 换版加手机协议版本协商。防篡改靠四件事：TLS 在 Mac 上终止；CAA 限定签发账号；CT 监控；严格的内容安全策略（CSP） | §4 |
| 3 | 配对、身份与吊销 | 配对必须在主屏幕应用里完成，因为它的存储与 Safari 隔离。Mac 出单次码，手机扫码或手输，两边核对确认码，在 Mac 上确认。手机密钥用 Web Crypto 生成、不可导出。每条连接都做签名挑战；凭据代次逐条核对。吊销是一个事务，推送订阅在同一个事务里删 | §5 |
| 4 | 中转协议与运维 | 自写的小中转：读 SNI 转发；Mac 隧道用签名登记，签名绑定在 TLS 通道上；一条长连接上多路复用；未知主机名直接断开；按来源限流；不落盘。只开 443 端口；不需要中转自己的公开证书；成本约 25–40 元/月加域名费 | §6 |
| 5 | 断线重连、补发、切网 | 手机按游标补发，游标过期就拉快照。手机发件箱用同一动作 ID 重交，核心去重。手机和 Mac 两侧都「先加新、再撤旧」。电脑离线时手机靠缓存的网页显示离线状态 | §7 |
| 6 | Web Push | VAPID 密钥属于网页来源，放在核心。用声明式推送（iOS 18.4 起），标题和正文固定，跳转地址只带不透明标识。载荷本来就按 RFC 8291 加密，但仍不放会话内容。推送不经中转 | §8 |
| 7 | 与插件架构对齐 | `transport` 能力面改为字节流；`notifier` 加一个 VAPID 签名能力；TLS 的一端落在核心的手机端点；插件架构 §3.4、§5.3、§8 有几处要改 | §9 |
| 8 | 风险与待实测 | 共 9 组，开工第一件事是用最小中转做连接冒烟 | §10 |
| 9 | 需要主会话拍板 | 9 项，其中第 1、7 项要用户给事实或同意花钱 | §11 |

### 0.3 对上游决定的影响

1. 票 12 Notes 记着用户的决定：服务器「到出门可用那个里程碑之前再买」。本文建议开工就买，需要用户同意（§11 第 1 项）。
2. 插件架构 §3.4 把连接与中转定为「搬端到端加密的帧」，前提写的是「票 12 采用应用层端到端加密，而且加解密的一端在核心」。本文改为「搬 TLS 字节流，TLS 在核心终止」。结论「连接插件不在可信基里」不变，前提换了（§11 第 2 项）。
3. 核心多一个「手机端点」模块，与本机端点对称：本机端点让 Claude Code 那一半连回来，手机端点让手机连进来。因此 TLS、HTTP、WebSocket 的解析进了核心。插件架构 §5.3 原把「要解析网络输入」列为连接插件移出进程的理由，这一条要改写（§9.3）。
4. 插件架构 §8 威胁表「中转服务被攻破」一行，残余风险原来是「改脚本」，现在变为「冒签证书」，靠 CAA 和 CT 兜住（§4.3、§9.4）。
5. 推送的发送身份（VAPID 密钥）跟网页来源走，放在核心，不放提醒插件的私有存储（§8.1、§9.2）。
6. 术语：手机不是 GLOSSARY 的「设备」（§11 第 9 项）。

## 1. 问题与判据

### 1.1 为什么第一个里程碑就要一条带有效证书的连接

- **安全上下文的定义**：MDN「Secure contexts」原文："Documents are secure contexts when their resources are delivered over an HTTPS connection, or are delivered from a loopback (local) address."
  - 可信来源只有这几种：`https`、`wss`、`file` 协议，`127.0.0.0/8`、`::1`、`localhost`。
  - 所以 `http://192.168.x.x` 不是安全上下文。
- **只在安全上下文里可用的接口**：MDN「Features restricted to secure contexts」列了 Web Crypto API、Service Workers、Push API、Notifications API、Badging API、Storage API 和 `getUserMedia()`。没有有效 HTTPS，手机网页就做不了下面这些：
  - 生成不可导出的手机密钥；
  - 离线缓存网页；
  - 收推送；
  - 用摄像头扫配对码。
- **「有效」的含义**：iPhone 要信任证书链，只有两条路。
  - 公开信任的 CA 签的证书。这要求一个公开域名。Apple 的 CT 政策要求这类证书都登记在 CT 日志里（Apple「Certificate Transparency policy」），Let's Encrypt 会自动登记。
  - 本人在 iPhone 上手动安装、并在「证书信任设置」里打开「完全信任」的根证书。Apple 支持文章 102390 写明：手动安装的描述文件里的证书，默认不被信任用于 SSL。

### 1.2 用户事实与环境

- **iPhone**：iOS 按 18.4 以上设计；Apple ID 是中国区，装不了 Tailscale 一类的组网 App；在外用中国大陆蜂窝网络 [票 12 Notes；调研·连接 §2.1]。
- **Mac**：
  - 是公司电脑，可能在公司网络里，只能主动往外连 [票 12 Notes]。
  - 本机 shell 带 `http_proxy`、`https_proxy`，值为 `http://127.0.0.1:7890` [实测「环境」]。
  - macOS 系统代理也设成 127.0.0.1:7890（HTTP、HTTPS、SOCKS 三项），2026-12-21 用 `scutil --proxy` 查到。监听这个端口的是哪个程序没有查到：`lsof` 没有权限，输出为空，不能据此说代理没开。
- **常驻进程的出网方式**：
  - launchd（macOS 的服务管理器）起的常驻进程不继承 shell 里的环境变量 [推断]。
  - Node 默认不用系统代理。Node 24 的 `fetch` 要显式打开 `NODE_USE_ENV_PROXY=1` 才读代理环境变量（Node 文档「Enterprise network configuration」）。
  - 所以常驻进程默认是直连。要不要走代理，见 §10 第 4 组和 §11 第 7 项。
- **中转**：放香港，阿里云或火山引擎的轻量服务器，约 25–40 元/月，外加一个域名；香港不用备案 [票 12 Notes]。
- **已定的事**：
  - 端到端加解密、防重放和逐条授权在核心；连接插件只搬密文 [票 11 Resolution 拍板第 1 项]。
  - 推送订阅放在核心的手机记录里，吊销时一起删 [票 11 拍板第 8 项]。
  - 手机端界面不插件化 [票 11 拍板第 3 项]。
  - 推送由 Mac 直接发 [调研·连接 §2.7 第 5 条]。

### 1.3 判据

硬约束：

- **H1 中转看不到明文，也改不了网页脚本。**谁下发网页脚本，谁就拿得到密钥 [调研·连接 §2.7 第 1 条；插件架构 §11 第 3 项]。
- **H2 零错投、零重复执行。**由核心的认领闸门保证，与连接无关 [插件架构 §4.6 第 1、2 条]。连接层不能引入新的「重发」：重连后只重交同一个动作 ID，由核心去重。
- **H3 吊销后旧凭据立即无效。**每条入站动作都由核心核对凭据代次 [插件架构 §4.6 第 4 条]。
- **H4 拿不到证据就停在「待核对」，绝不自动重发。**连接层不新建动作；新的动作 ID 只能来自本人的明确选择 [接入协议 §5.4 迁移规则]。

其他判据：

- **C1** 第一个里程碑在公司桌边能用。公司 Wi‑Fi 常隔离设备之间的直连，电脑只能外连 [票 13 Resolution 第 1 条理由]。
- **C2** 第二个里程碑在蜂窝网络上能用，不用重装。
- **C3** 网页来源以后不变。不同来源各要一次主屏幕安装和通知授权，换来源等于重装 [调研·连接 §2.7 第 2 条]。
- **C4** 用户要做的事少，iPhone 上不装高风险的东西。
- **C5** 成本低。
- **C6** 可信基小，即出错就能破坏硬约束的那部分代码要少 [插件架构 §8]。

## 2. 候选比较与推荐

### 2.1 应用层端到端加密，中转同时下发网页

- **做法**：中转用自己的证书终止 TLS，下发网页。手机和 Mac 之间在 WSS 帧上再做一层 Noise 一类的端到端握手（Paseo 的做法，[调研·连接 §1.7]），中转按设备转发帧。
- **好处**：
  - 网页来源只有一个，即中转的域名。多台 Mac 共用一个来源，推送来源也简单。
  - Mac 离线时，中转可以给手机一个「电脑离线」的页面。
  - Mac 只收到中转转来的帧，Mac 上的 HTTP 解析不直接面对互联网。
  - Mac 到中转这一段不是「TLS 里套 TLS」。
- **代价：H1 守不住。**攻破中转的人可以改网页脚本、拿走手机密钥 [调研·连接 §2.7 第 1 条]。几种加固都不够：
  - 子资源完整性（SRI，给外链脚本写哈希的机制）只保护被一个可信文档引用的子资源；而文档本身就来自中转 [推断]。
  - 用 SW 钉住旧版本也不行：浏览器检查 SW 更新时直接从网络取脚本，旧的 SW 拦不住新脚本安装 [推断]。
  - 把网页放到另一个静态托管上，只是把信任换给另一个第三方。境外托管在大陆的可达性也不稳，境内 CDN（内容分发网络）又要备案 [推断；调研·连接 §2.1]。
  - 签名网页包一类的机制，iOS 上没有 [推断]。
- **代价：要自己写两份密码学代码**，浏览器里一份、Node 里一份。
- **结论**：不采用。

### 2.2 TLS 直通中转（推荐）

- **做法**（细节见 §3、§6）：
  - Mac 主动连 `tunnel.<域名>:443`，建一条长连接隧道。
  - 手机访问 `app.<域名>`、`m1.<域名>`，这些名字都解析到中转。中转读 ClientHello（TLS 握手的第一条消息）里的 SNI，把整条连接的字节原样经隧道交给 m1。
  - Mac 核心的手机端点终止 TLS，下发网页，提供 WSS。
- **有现成先例，这是成熟做法**：
  - Tailscale Funnel 文档写明 "Funnel relay servers do not decrypt the traffic between public devices and your device"，TLS 在本人设备上终止（Tailscale「Funnel」）。
  - frp 的 https 虚拟主机只读 ClientHello 取主机名，再把原始字节原样转发 [读代码：frp `pkg/util/vhost/https.go` 的 `GetHTTPSHostname`]。
- **好处**：
  - H1 守得住，前提是别人签不到这些名字的证书（§3.3）。网页来自 Mac，而 Mac 本来就在可信基里，可信基没有变大。
  - 用标准 TLS，不自写传输层密码学。
  - 中转很笨：不认识手机，也不认识动作。
  - 以后加局域网或 IPv6 直连，接的是同一个 TLS 入口，不用再写加密。
  - 推送来源就是 Mac 下发的网页来源。
- **代价**（逐条写明）：
  1. **陌生人能碰到 Mac。**任何知道名字的人都能经中转连到 Mac 的 TLS 和 HTTP 解析器，而这发生在认证之前。办法：入口只留几个，中转和核心两边都限流，用运行时自带的 TLS 和 HTTP 实现（§6.4）。
  2. **名字会公开。**证书都登记在 CT 日志里，这几个主机名人人查得到。所以标签里不放个人信息。
  3. **中转能替自己证明域名。**中转握着这些名字解析到的 IP，能通过 HTTP-01 或 TLS-ALPN-01 验证。所以：
     - CAA 的 `accounturi` 和 `validationmethods` 是承重的；
     - DNS 账号成了信任根，谁改得了 DNS 就改得了 CAA；
     - CT 监控是发现误签的手段（§3.3、§4.3）。
  4. **Mac 到中转这一段是「TLS 里套 TLS」，而且跨境。**手机的 TLS 握手经隧道的 TLS 过境。公开研究把「封装在加密隧道里的 TLS 握手」当作识别代理流量的信号（Xue 等，USENIX Security 2024）。Relay 的握手次数很少，风险应当不大 [推断]，要实测（§10 第 5 组）。
  5. **公司电脑经个人服务器对外提供 HTTPS 网站。**公司是否允许，由用户确认（§11 第 1 项）。
  6. **Mac 离线时没人能下发任何东西。**手机只能靠 SW 缓存的网页显示离线状态，所以 SW 要在第一个里程碑做（§7.4）。
  7. **证书和 ACME 的逻辑进了核心**（§3.3）。
- **结论**：推荐。

### 2.3 在 iPhone 上安装并完全信任本机签发的根证书，局域网直连

- **做法**：
  - Mac 生成一张根证书。iPhone 装描述文件（设置 → 通用 → VPN 与设备管理），再到「设置 → 通用 → 关于本机 → 证书信任设置」打开完全信任（Apple 支持文章 102390）。
  - Mac 用 `https://<局域网 IP 或 .local 名>:端口` 提供服务。
- **好处**：不花钱，不要服务器和域名，没有第三方。
- **代价**：
  - **风险大。**一张被完全信任的根证书，能让持有私钥的人冒充任何网站给这台 iPhone。而私钥放在公司电脑上。证书的名称约束扩展可以限制它的范围，但 iOS 对手动安装的根证书执不执行名称约束，没找到文档，待实测。
  - **违反 C3。**网页来源是局域网 IP 或 `.local` 名。到第二个里程碑要换来源，主屏幕应用要删掉重装、重新配对、重开提醒。
  - **只在同一局域网可用。**公司 Wi‑Fi 常隔离设备 [票 13]，`.local` 名靠的多播也可能被过滤 [推断]。
  - **证书要守 iOS 的规矩**：证书里要写 DNS 名，扩展用途要含 serverAuth，有效期不超过 825 天（Apple 支持文章 103769）。iOS 18 上有用户报告，手动安装的根证书在信任设置里不出现开关（Apple 开发者论坛，用户报告）。
  - 从这种来源能不能收 Web Push，没有资料，待实测。
- **结论**：不采用。

### 2.4 域名的 DNS 指向 Mac 的局域网地址，用 DNS-01 签证书

- **做法**：`m1.<域名>` 的 A 记录指向 Mac 的局域网 IP，证书用 DNS-01 签。Mac 上放 DNS 服务商的接口密钥。
- **好处**：
  - 证书公开有效，不用描述文件；第一个里程碑不用服务器。
  - 第二个里程碑把同一个名字改指中转，网页来源不变，不用重装。
- **代价**：
  - **有的网络解析不出来。**有的路由器和解析器会丢掉指向内网地址的应答，例如 OpenWrt 的 dnsmasq 默认开着 `rebind_protection`（OpenWrt 文档）；公司的 DNS 也可能这样做 [推断]。
  - **只在同一局域网可用**，公司 Wi‑Fi 可能隔离设备。
  - **局域网 IP 会变。**每次变都要经接口改 DNS。Let's Encrypt 明确提醒，把完整的 DNS 接口密钥放在网页服务器上，被攻破时影响大增（Let's Encrypt「Challenge Types」）。这台服务器还是公司电脑。
  - 对第二个里程碑没有帮助，中转迟早要买。
- **结论**：只作备选，用于用户不愿开工就买服务器的情况（§11 第 1 项第 2 个选项）。

### 2.5 其他

| 候选 | 为什么不用 |
|---|---|
| 不买域名，用中转 IP 的证书 | Let's Encrypt 自 2026-01-15 起签 IP 证书，有效期 160 小时（Let's Encrypt 公告）。但 CAA 是 DNS 记录，约束不了 IP 证书 [推断]，控制中转的人能自己签一张，再冒充 Mac；网页来源还会随 IP 变 |
| Cloudflare Tunnel | TLS 在 Cloudflare 边缘终止，它看得到明文 [调研·连接 §2.5] |
| Tailscale Funnel | 最接近的先例，TLS 在本机终止；但 `*.ts.net` 从大陆的可达性未知，公司电脑上要装 Tailscale，有不可配置的带宽上限，只能用 443、8443、10000 三个端口（Tailscale「Funnel」） |
| 原生 iOS App | 改变「先做主屏幕网页」的方向，要 99 美元/年 [调研·连接 §3.2；票 11 拍板第 3 项] |
| 大陆服务器加备案 | 时延可能最低 [推断]，但域名要备案 [调研·连接 §2.1]。它是香港线路质量不达标时的退路（§10 第 2、5 组） |

### 2.6 对比

| | 应用层加密、中转下发网页 | TLS 直通中转 | 本机根证书 | 域名指向局域网 |
|---|---|---|---|---|
| H1 中转改不了网页 | 否 | 是，靠 CAA | 不涉及中转；根证书私钥是新的风险 | 不涉及中转 |
| C1 公司桌边 | 能 | 能 | 多半不能 | 多半不能 |
| C2 蜂窝网络 | 能 | 能 | 不能 | 不能 |
| C3 来源不变 | 是 | 是 | 否 | 是 |
| 用户要做 | 买服务器和域名 | 买服务器和域名，设 CAA | 装描述文件、开完全信任 | 买域名，Mac 上放 DNS 密钥 |
| 现在的花费 | 约 30 元/月加域名 | 同左 | 0 | 只有域名 |
| 可信基 | 加上中转 | 不变 | 加上一张万能根证书 | 加上 DNS 密钥 |

### 2.7 推荐与各里程碑的演进

本文推荐的就是题目里的「组合」：中转为主，直连以后作为另外的连接插件，接到同一个 TLS 入口上。

1. **桌边跑通**（第一个里程碑）
   - 香港中转加 TLS 直通。
   - 网页地址 `app.<域名>`，m1 的连接地址 `m1.<域名>`，两者都由 m1 提供。
   - 证书用 TLS-ALPN-01 签，配 CAA。
   - 配对与吊销；SW 缓存网页外壳，离线时能打开；回到前台就重连。
   - 连接插件：中转客户端，加测试回环。
   - 开工第一件事是连接冒烟（§10 第 1 组）。
2. **第一次真的出门**
   - 声明式 Web Push。
   - 完整的断线重连与按游标补发；手机切网时先加新、再撤旧；发件箱和离线草稿。
   - 自检和链路告警；CT 监控；晚高峰实测。
   - 提醒用户出门时让 Mac 别睡眠。
   - 定要不要做中转状态接口（§7.4）。
3. **多会话、多设备的工作台**
   - 第二台 Mac 用 `m2.<域名>`：自己的证书、自己的 CAA 记录、自己的隧道。手机在同一个主屏幕应用里配对它，跨来源连它的 WSS。
   - 推送：多台 Mac 共用一个 VAPID 密钥（§5.8）。
   - 局域网直连、IPv6 直连两个候选，看实测决定做不做（§10 第 8 组）。
   - Devbox 若获准，同一套做法，只是 launchd 换成 systemd。
4. **之后各里程碑**
   - 连接层预计不变。
   - 第六个里程碑「亲自验收」的预览流量走同一个手机端点。要留意轻量服务器的峰值带宽 [推断]。
5. **任何时候**：Let's Encrypt 正式上线 DNS-PERSIST-01 后，改用它验证，同时更新 CAA。这样续期不再依赖中转这条路，中转也完全碰不到验证（§3.3）。

### 2.8 用户要做的事（第一个里程碑）

1. **买服务器**（约 25–40 元/月）
   - 阿里云或火山引擎的「轻量应用服务器」，地域选中国香港。
   - 套餐选面向中国内地优化的线路，不选「国际型」。二手资料称阿里云香港的国际型走「BGP（非中国优化）」线路（阿里云开发者社区文章，二手）。
   - 1–2 核、0.5–1 GB 内存就够。系统用 Debian 12 或 Ubuntu 24.04。
   - 记下公网 IPv4；有 IPv6 也记下。
   - 防火墙只放行 TCP 443，以及 SSH 用的 22；SSH 只许密钥登录。
2. **买域名**（每年几十到一百元，以注册商页面为准）
   - 选常见后缀；名字里不放个人信息，因为证书会公开登记。
   - 打开账号的两步验证和域名转移锁：DNS 账号是信任根（§4.3）。
3. **设 DNS**：Mac 上的安装向导会打印准确的值。
   - A 记录：`app`、`m1`、`tunnel` 三个名字指向服务器 IP，TTL（解析缓存时间）设 600 秒。
   - CAA 记录 4 条，见 §3.3。
   - 解析服务商要支持 CAA 和它的参数写法。阿里云云解析有 CAA 记录的配置文档（阿里云帮助中心）；参数段的写法以控制台为准。
4. **在服务器上装中转**：SSH 登录，运行一条安装命令。
   - 把服务器打印的中转公钥指纹抄给 Mac。
   - 把 Mac 打印的隧道公钥登记到中转（§6.6）。
5. **在 Mac 上运行 `relay setup`**：
   - 填域名和中转地址；
   - 向导生成 ACME 账号并打印 CAA 记录，用户设好后继续；
   - 签证书；
   - 经公网连回自己，自检通过。
6. **配对 iPhone**：
   - 用 Safari 打开 `https://app.<域名>` → 分享 → 添加到主屏幕；
   - 从主屏幕打开 Relay；
   - 在 Mac 上运行 `relay pair`，手机上扫码或输入配对码；
   - 两边核对确认码，在 Mac 上确认（§5.2）。
7. **第二个里程碑**：在手机上点「开启提醒」，允许通知。

iPhone 上不装任何描述文件。

## §3 之后：要点、已查事实与未完成项

下面是计划中 §3–§13 的要点。标「已核实」的是读过一手出处的；「二手」是社区文章或论坛；「推断」是本文判断。接手的人照这里展开成正文即可。原计划章节：§3 模块与接缝、§4 网页代码、§5 配对与吊销、§6 中转协议与运维、§7 断线与切网、§8 Web Push、§9 对齐、§10 待实测、§11 拍板事项、§12 技术栈对齐、§13 来源。

### A. 已查到的事实

| # | 事实 | 状态 | 出处 |
|---|---|---|---|
| 1 | 安全上下文只有 https/wss/file、127.0.0.0/8、::1、localhost；Web Crypto、SW、Push、Notifications、Badging、Storage、getUserMedia 都只在安全上下文可用 | 已核实 | https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts ；https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts/features_restricted_to_secure_contexts |
| 2 | 手动装的描述文件里的根证书默认不受信任，要到「设置 → 通用 → 关于本机 → 证书信任设置」开完全信任 | 已核实 | https://support.apple.com/102390 |
| 3 | iOS 对 TLS 服务器证书的要求：SAN 写 DNS 名、EKU 含 serverAuth、有效期 ≤ 825 天 | 已核实 | https://support.apple.com/103769 |
| 4 | iOS 是否对手动安装的根证书执行名称约束 | 没查到，待实测 | — |
| 5 | Let's Encrypt：HTTP-01 只能用 80 端口；TLS-ALPN-01 只能用 443 端口、不能签通配符、「最适合 TLS 终止的反向代理」；DNS-01 能签通配符，官方提醒别把完整 DNS 接口密钥放在网页服务器上 | 已核实 | https://letsencrypt.org/docs/challenge-types/ |
| 6 | RFC 8737：CA 的 ClientHello 只带单个 ALPN `acme-tls/1`，SNI 只含被验证的域名，必须用 TCP 443；客户端回一张带 critical 的 acmeIdentifier 扩展的自签证书。所以核心要在交给 TLS 之前先读 ClientHello，按 ALPN 选证书（Node 的 SNICallback 看不到 ALPN） | 已核实（RFC）；Node 那半句是推断 | https://www.rfc-editor.org/rfc/rfc8737.html |
| 7 | Let's Encrypt 的 CAA 支持 `accounturi`（形如 `https://acme-v02.api.letsencrypt.org/acme/acct/<id>`）和 `validationmethods`（`http-01`、`dns-01`、`tls-alpn-01`）；CA 采用离域名最近的那条 CAA 记录 | 已核实 | https://letsencrypt.org/docs/caa/ ；https://www.rfc-editor.org/rfc/rfc8657 |
| 8 | Let's Encrypt 生产环境 2022 年起执行这两个参数 | 二手（社区帖） | https://community.letsencrypt.org/t/prod-support-for-rfc8657-caa-constraints-for-accounturi-and-validationmethods/181584 |
| 9 | CA/B 论坛 SC098v2 要求所有 CA 处理 RFC 8657 参数；「2027-03-15 起为 MUST」只见于草案邮件，最终文本未核实 | 投票页已核实；日期未核实 | https://cabforum.org/2026/05/13/ballot-sc098v2-process-rfc-8657-caa-parameters/ ；https://groups.google.com/a/groups.cabforum.org/g/validation/c/9Y5O1b5LDFA |
| 10 | DNS-PERSIST-01：Let's Encrypt 2026-02-18 宣布，原定 2026 Q2 上生产；到 2026-11 的二手资料说仍只在 staging，没有上线日期 | 宣布已核实；现状二手 | https://letsencrypt.org/2026/02/18/dns-persist-01/ ；https://community.letsencrypt.org/t/dns-persist-01-deployment-status-and-timeline/246468 ；https://www.certkit.io/blog/whats-taking-dns-persist-01-so-long |
| 11 | 证书有效期：2027-02-10 降到 64 天，2028-02-16 降到 45 天；建议用 ARI（RFC 9773）或在 2/3 寿命时续，写死 60 天不再够 | 已核实 | https://letsencrypt.org/2025/12/02/from-90-to-45/ ；https://letsencrypt.org/upcoming-features/ ；https://www.rfc-editor.org/rfc/rfc9773 |
| 12 | 频率限制：同一组名字每 7 天 5 张；每个注册域名每 7 天 50 张；每账号每名字每小时 5 次验证失败；ARI 续期不受限。所以密钥和证书要落盘复用，重启不能重签 | 已核实 | https://letsencrypt.org/docs/rate-limits/ |
| 13 | Let's Encrypt 2026-01-15 起正式签 IP 证书（160 小时）。CAA 管不了 IP 证书 | 前半已核实；后半推断 | https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability/ |
| 14 | Pebble 是 Let's Encrypt 的 ACME 测试服务器，不做频率限制；测试用它和 staging，别打生产 | 已核实 | https://github.com/letsencrypt/pebble |
| 15 | Apple 要求公开信任的证书满足它的 CT 政策 | 已核实 | https://support.apple.com/103214 |
| 16 | Tailscale Funnel：中转不解密，TLS 在本机终止；带宽有不可配置的上限；只能用 443、8443、10000 端口 | 已核实 | https://tailscale.com/kb/1223/funnel |
| 17 | frp 的 https 虚拟主机读 ClientHello 取 SNI 后原样转发；未知主机名回 TLS 告警 | 已核实（读代码） | https://github.com/fatedier/frp/blob/dev/pkg/util/vhost/https.go 的 `GetHTTPSHostname`、`vhostFailed` |
| 18 | frpc 常被安全软件标为 HackTool（趋势科技、微软） | 已核实（Windows/Linux 条目）；macOS 上的企业安全软件怎样处理没查 | https://trendmicro.com/vinfo/us/threat-encyclopedia/malware/hacktool.win64.frp.r ；https://github.com/fatedier/frp/issues/2095 |
| 19 | 「封装在加密隧道里的 TLS 握手」可被用来识别代理流量 | 已核实（论文存在与结论摘要） | https://www.usenix.org/conference/usenixsecurity24/presentation/xue-fingerprinting |
| 20 | Apple Web Push：不用加入开发者计划；无可见通知会被收回权限；授权要在用户手势里立即订阅；放行 `*.push.apple.com`；JWT 的 sub 必须是 URL 或 mailto（可用 `https://app.<域名>`，不用邮箱）；JWT 每小时最多刷新一次；载荷 ≤ 4 KB；TTL 最多存 30 天；支持 Urgency（very-low/low/normal/high）和 Topic（≤ 32 字符，用于合并）；订阅的 VAPID 公钥与请求不符返回 `VapidPkHashMismatch`；410 表示订阅过期 | 已核实（Apple 文档 JSON 版） | https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers |
| 21 | 一个推送订阅只认一个 VAPID 公钥（由 20 的 `VapidPkHashMismatch` 推出），所以多台 Mac 推给同一个订阅就要共用一把 VAPID 私钥 → VAPID 密钥属于网页来源，放核心 | 推断 | 同上 |
| 22 | 声明式 Web Push（iOS/iPadOS 18.4 起）：顶层 `"web_push": 8030`，`notification` 里 `title` 和 `navigate` 必填；不需要 SW，用 `window.pushManager.subscribe`；SW 注册被 ITP 删掉不影响订阅 | 已核实 | https://webkit.org/blog/16535/meet-declarative-web-push/ |
| 23 | 主屏幕网页应用要 manifest 的 `display` 为 standalone 或 fullscreen；推送授权要用户直接操作；manifest 的 `id` 是应用身份 | 已核实 | https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ |
| 24 | 主屏幕应用的存储与 Safari 隔离 → 配对必须在主屏幕应用里完成 | 已核实（调研转引） | 调研·连接 §2.7 第 4 条，https://webkit.org/tracking-prevention/ |
| 25 | 主屏幕应用里的 getUserMedia（扫码）历史上多次出问题（iOS 17.4/17.5 有回归报告），iOS 18 没查到 → 配对要有手输码作兜底 | 二手（WebKit bug） | https://bugs.webkit.org/show_bug.cgi?id=185448 ；https://bugs.webkit.org/show_bug.cgi?id=275527 |
| 26 | `navigator.storage.persist()`：WebKit 按启发式决定，主屏幕应用是因素之一；有 bug 报告说总返回 false | 一手 + 二手 | https://webkit.org/?p=14403 ；https://bugs.webkit.org/show_bug.cgi?id=271401 |
| 27 | OWASP：每次握手校验 Origin（白名单）；令牌放第一条消息，不放 URL；消息 ≤ 64 KB；限流；空闲超时；逐条授权 | 已核实 | https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html |
| 28 | OpenWrt dnsmasq 的 `rebind_protection` 默认为 1，会丢掉指向内网地址的应答 | 已核实 | https://openwrt.org/docs/guide-user/base-system/dhcp |
| 29 | Node：`tlsSocket.exportKeyingMaterial` 可做 TLS 通道绑定；Node 24 起 `NODE_USE_ENV_PROXY` 让 fetch 读代理变量 | 已核实（文档目录与说明） | https://nodejs.org/api/tls.html ；https://nodejs.org/en/learn/http/enterprise-network-configuration |
| 30 | acme-client（npm）有 `createAlpnCertificate`，可做 TLS-ALPN-01；从哪个版本起有、`auto()` 默认选不选它，没查 | 部分核实 | https://raw.githubusercontent.com/publishlab/node-acme-client/HEAD/docs/crypto.md |
| 31 | 阿里云香港轻量：约 24–25 元/月起；「国际型」是 BGP（非中国优化）线路，其他类型是 BGP 优化线路 | 二手 | https://developer.aliyun.com/article/1712992 ；https://developer.aliyun.com/ask/702874 |
| 32 | 阿里云香港地域超额流量 1 元/GB | 一手（搜索摘要，没打开页面） | https://help.aliyun.com/document_detail/86281.htm |
| 33 | 火山引擎香港轻量的价格和线路 | 没查到 | — |
| 34 | 阿里云云解析支持 CAA：格式 `[flag] [tag] [value]`，flag 一般为 0，tag 支持 issue、issuewild、iodef，同名可加多条。value 里带 `; accounturi=…; validationmethods=…` 参数时控制台怎么填、要不要引号，**没查完** | 部分核实 | https://help.aliyun.com/zh/dns/pubz-configure-caa-records-to-specify-an-authority-to-issue-https-security-certificates |

### B. 设计要点（§3–§9，已定倾向，待写成正文）

1. **手机端点**（核心新模块）
   - 负责：TLS 终止、证书与 ACME（TLS-ALPN-01 应答）、静态网页、WSS、手机协议（hello、challenge、auth、resume、event、snapshot、action、receipt、query、bye）、限流。
   - 对连接插件只有一个接口：一个入站 Unix socket。插件每收到一条入站连接就连一次，先写一行 JSON 头（本次激活的令牌、链路种类、实例名、SNI），然后原样搬 TLS 字节。旧令牌回 `stale`。
   - 不放在配对与授权模块里，因为调用方不同；它调配对与授权模块核对签名和每条动作。
2. **证书**
   - 名字：一张证书覆盖 `app.<域名>` 和 `m1.<域名>`。`tunnel.<域名>` 是中转自己的名字，不需要公开证书。
   - CAA 草案（阿里云的具体写法见 A 第 34 条）：
     - 根域名 `0 issue ";"`
     - 根域名 `0 issuewild ";"`
     - `app` 和 `m1` 各一条 `0 issue "letsencrypt.org; accounturi=<Mac 的账号 URL>; validationmethods=tls-alpn-01"`
   - 账号密钥、TLS 私钥（ECDSA P-256）、证书落盘复用。
   - 续期用 ARI，没有 ARI 时在 2/3 寿命续。久睡醒来时先只应答 `acme-tls/1` 握手，续好证书再接手机连接。
   - 第二个里程碑做 CT 监控。DNS-PERSIST-01 上线后改用它。
3. **不叠应用层加密。**剩下的主要威胁是有人冒签证书，冒签者同时能改网页；浏览器又不给脚本 TLS 通道绑定，第二层加密认不出这种中间人。保留的是：手机密钥签名挑战、nonce、每条动作在事务里核对凭据代次。关掉 TLS 0-RTT（RFC 8446 §8：早期数据可被重放）。
4. **网页代码**
   - 随常驻进程发版；不用 CDN 和第三方脚本。
   - 严格的 CSP（`default-src 'self'`，`connect-src` 只许 `wss://*.<域名>`）；Agent 输出当不可信文本渲染。
   - SW 换版时提示「点一下刷新」，靠插件架构 §6.2 的手机协议协商版本。
5. **配对**
   - 流程：`relay pair` 出单次配对码（约 10 个 base32 字符，5 分钟、最多 5 次）和一个二维码 → 手机在主屏幕应用里扫码或手输 → 生成不可导出的 P-256 密钥 → 用 HMAC 证明知道配对码 → 两边显示 6 位确认码，在 Mac 上确认 → 建手机记录（凭据代次 1、范围），回一份 Mac 签名的结果。
   - 每条连接：先查 Origin，再做双向签名挑战。
6. **吊销**
   - 一个事务里做完：代次加一、删推送订阅、作废派生凭据、冻结委托；提交后关掉这台手机的所有连接。
   - 途径：Mac 命令行、另一台手机；紧急时 SSH 到中转停掉这台 Mac 的路由；再加 iOS「查找」抹掉手机。
   - 被吊销的手机连上后，自己清空全部数据。
7. **中转隧道协议 v1**
   - TLS（SNI `tunnel.<域名>`，ALPN `relay-tunnel/1`，自签证书）上跑长度前缀的帧：`u32 长度 | u8 类型 | u32 流号 | 载荷`。
   - 帧类型：HELLO、AUTH、READY、OPEN、OPEN_OK、OPEN_FAIL、DATA、WINDOW、CLOSE、RESET、PING、PONG、GOAWAY。
   - 一条长连接多路复用，初始窗口 256 KiB；PING 每 15 秒一次，45 秒没回应算断。
   - Mac 和中转用 Ed25519 互相签名，签名覆盖 TLS exporter 值，能识别公司网络的 TLS 拦截。
   - 未知主机名直接断开；按来源 IP 限流。
   - 不落盘：只记计数，不记 IP；journald 只放内存；`LimitCORE=0`。
   - 用 systemd 部署，只开 443 端口。
8. **断线与切网**
   - 手机按游标补发，游标过期就拉快照；发件箱用同一动作 ID 重交；切网时先加新连接、再撤旧连接。
   - Mac 侧退避 1 到 30 秒并加抖动。
   - 换中转配置时起第二个连接实例，经手机连上或自检通过后再撤旧的。
   - 电脑离线时，靠 SW 缓存的网页显示「连不上，最后在线时间」。第一个里程碑分不清「中转挂了」和「Mac 没连上」。
9. **对齐**
   - 插件架构 §3.4：`transport` 改为字节流，去掉 `send` 和 `drop`。
   - `notifier` 加 `notifier.vapid(aud)`，由核心签 JWT。
   - §5.3 改写：网络解析已进核心。
   - §8 威胁表：加「陌生人连到 Mac」「DNS 账号被盗」「CA 误签」三行。
   - 术语：「设备记录」改为「手机记录」。

### C. 拍板事项草稿（计划中的 §11，各项还要按「用户会看到什么、选项、推荐和理由、不决定会怎样」写全）

1. **开工就买香港服务器和域名，TLS 在 Mac 上终止。**这推翻「出门前再买」，要用户同意花钱。另要用户确认三件事：公司是否允许这台电脑常驻一条到个人服务器的连接；DNS 托管在哪家；服务器选非国际型线路。
2. **连接插件改为搬 TLS 字节流，TLS 在核心终止。**这改了插件架构 §3.4 的前提。
3. **不叠应用层加密。**
4. **验证方式用 TLS-ALPN-01 加 CAA 的 accounturi 和 validationmethods。**备选是 DNS-01、HTTP-01、不设 CAA。
5. **网页地址用 `app.<域名>`，每台 Mac 另有 `mN.<域名>`，从第一个里程碑起这样排。**
6. **中转程序自写。**备选是 frp、nginx 加 SSH。
7. **本机代理默认直连，失败或检测到拦截时再走代理。**要用户说明：7890 是自己装的工具，还是公司要求的出口。
8. **手机缓存内容，吊销后自清；Face ID 解锁以后再说。**
9. **术语：手机不叫「设备」。**

### D. 还没做的事（接手直接继续）

1. 把 B、C 展开成 §3–§11 的正文，并写 §10 待实测。计划 9 组，每组写怎么测、怎么判读、推翻什么、退路：
   1. 连接冒烟；
   2. 蜂窝网络到香港，含晚高峰；
   3. 公司网络对外连接和 TLS 拦截；
   4. 中转、ACME、苹果推送三个目标各自直连还是走代理；
   5. 中转 IP 被封；
   6. iOS 各项能力；
   7. CAA 反向测试：换一个账号签，必须失败；
   8. 局域网和 IPv6 直连；
   9. 「先加新、再撤旧」的时序。
2. 阿里云云解析的 CAA：带 `accounturi`、`validationmethods` 参数的 value 在控制台怎么填，没查完。可以读 A 第 34 条的文档；或者设好后用 `dig CAA app.<域名>` 核对。
3. 火山引擎香港轻量的价格和线路没查。
4. acme-client 的 TLS-ALPN-01 支持细节没查完（A 第 30 条）。
5. iOS 名称约束、跨来源 WSS、后台断连时长、声明式推送在国内的到达率，都只能实测。
6. §12「技术栈对齐」还没写。中断时 `docs/design/tech-stack.md` 还不存在，也就没比对。要求技术栈提供：
   - 能在任意流上跑的 TLS 服务端，并能先读 ClientHello 再选证书；
   - ALPN 钩子；
   - 支持 TLS-ALPN-01 的 ACME 库；
   - TLS exporter；
   - 自写的 HTTP CONNECT 代理客户端；
   - Web Push 库（VAPID 加 RFC 8291）；
   - 中转用什么语言、怎么部署（建议用 TS，和 Mac 端共用隧道协议模块）；
   - Pebble 测试环境。
7. §13 来源汇总：链接目前都在 A 表里，没单列。
