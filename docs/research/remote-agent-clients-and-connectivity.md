# 同类产品与国内跨网连接

- 日期：2026-12-21
- 对应票：`docs/wayfinder/relay-plan/tickets/06-research-remote-clients-connectivity.md`（同类产品与国内跨网连接）。下游是「连接与中转」决策票（`12-grilling-connectivity.md`），与「Claude Code 的会话接入面」调研票（`02-research-claude-code-attach-surfaces.md`，下称「接入面调研」）有交叉：接入面细节以那份为准，这里只从同类产品角度取证。
- 方法：只读。开源项目浅克隆到临时目录读源码；官方文档逐页抓取；App Store 上架情况用 Apple 公开的 iTunes Lookup 接口（`https://itunes.apple.com/lookup?id=<ID>&country=<cn|us|hk>`）按区查询。没有安装或运行任何产品与组网工具，也没有做任何大陆网络实测。

## 调研对象与版本

| 对象 | 版本或提交号 | 读法 |
|---|---|---|
| Claude Code Remote Control（官方远程控制）、Channels（官方事件注入） | code.claude.com 文档 `remote-control`、`channels`、`channels-reference`，2026-12-21 抓取（文档里的版本要求最高写到 v2.1.340；本机版本见接入面调研） | 文档 |
| Claude 手机 App | App Store 美区 1.261218.19 | 商店查询 |
| Codex 的手机远程（ChatGPT 里的 Remote） | learn.chatgpt.com `docs/remote.md`、`docs/remote-connections.md`，developers.openai.com 博客 “Mastering remote engineering work from your phone”，2026-12-21 抓取 | 文档 |
| Happy | `slopus/happy` 提交 `d2421e45357b1a0d5b9cd56ae6880ae156b0eb3d`（2026-12-21）；npm 包 `happy` 1.2.8；iOS 2026.12.5 | 源码 |
| Happier（Happy 的分支） | `happier-dev/happier` 提交 `505c7385a9dceb1d25f1c5cc4d9a9d7b1e6d7fb7`（2026-12-20）；iOS 0.2.29 | 源码与仓库内文档 |
| Paseo | `getpaseo/paseo` 提交 `78f8f3b8168aff07cda529be1eb7f0fa32d24d7a`（2026-12-21）；CLI 0.22.2；iOS 0.22.1 | 源码与仓库内文档 |
| Omnara | `omnara-ai/omnara` 提交 `469ccf5b8d652d2a1fba59f3b100a5f96391d48a`（2026-12-18）；另下载 PyPI 旧版源码包 `omnara` 1.4.24（2025-08-17 上传）、1.7.0（2025-11-09 上传） | 源码 |
| Vicoa | `vicoa-ai/vicoa` 提交 `8b732ae3e8b4b0e748369cadc442603476ba732f`（2026-12-21）；iOS 1.8.3 | 源码 |
| VibeTunnel、Claude-Code-Remote | 只读 README（`amantus-ai/vibetunnel` main、`JessyTsui/Claude-Code-Remote` master），未克隆；后者仓库最后推送 2025-12-06 | 文档 |
| Bark（iOS 推送 App）、bark-server（它的服务端） | `Finb/Bark` 提交 `6b1ef7d806b00ca517e4561559e58c7b035b5871`（2026-12-17），iOS 1.6.6；`Finb/bark-server` 提交 `1fd10e823df77c776cdd8a848bd08bd7ed8beb01`（2026-12-17） | 源码 |
| frp（开源反向代理） | `fatedier/frp` 提交 `a1eb0ee0b006795f1e616363b43ed15d8748c58c`（2026-12-21），版本 0.72.1 | 源码 |
| Tailscale（组网服务） | 文档（DERP servers 2026-01-21 校验，Custom DERP 2026-10-07，Peer relays 2026-02-04）；默认 DERP（Tailscale 的加密中继）地图 `login.tailscale.com/derpmap/default` 于 2026-12-21 取得；iOS 1.106.6 | 文档 |
| Headscale（Tailscale 控制面的自建实现）、ZeroTier（组网服务）、Cloudflare Tunnel（出站隧道服务） | headscale.net stable 文档；docs.zerotier.com/security（2026-10-14 更新），iOS 1.16.0；developers.cloudflare.com（Tunnel 总览 2026-11-18 修改，Protocols 2026-04-17 修改） | 文档 |
| Web Push 与提醒渠道 | WebKit 博客 2023-02-16、2025-03-27，webkit.org/tracking-prevention，RFC 8291（2017-11），ntfy（开源推送服务）文档，飞书开放平台文档，2026-12-21 抓取 | 文档 |

## 来源标签

- **[一手文档：出处]**：厂商或项目的官方文档、官方仓库里的 README 和 docs、标准文本（RFC）、政府和云厂商的公告、Apple 公开查询接口的返回。官方 issue 区里的用户报告另注「用户报告」，它只说明有人遇到，不代表厂商结论。
- **[读代码：路径 + 符号名]**：本次浅克隆的源码，路径相对于该仓库根目录。
- **[推断]**：我的推理，没有直接出处。
- **待验证**：按规划图约定，凡未经实测的结论都标「待验证」，与上面三种来源标签并用。本文涉及大陆网络可达性、时延、推送到达率的判断全部未实测，一律待验证，对应条目见文末「待实测清单」。
- 本文没有任何实测：[一手文档] 和 [读代码] 只说明文档或代码这样写，产品的实际行为同样待验证。

---

## 0. 结论先行

### 0.1 同类产品怎样接会话、支持什么操作、怎样传输与推送

1. **能把用户已在终端里打开的交互式 Claude Code 会话、不重启就接到手机上的，所读样本里只有官方 Remote Control。** 在那段会话里输入 `/remote-control`，当前对话历史随之带到手机，本地终端照常可以打字 [一手文档：remote-control「Start a Remote Control session」]。它的代价有三点：
   - 流量经 Anthropic 服务器转发，连接期间会话记录（消息、回复、工具活动）存放在 Anthropic 服务器上 [一手文档：remote-control「Connection and security」]。
   - 必须用 claude.ai 订阅登录。API key、Bedrock 等云平台，以及把 `ANTHROPIC_BASE_URL` 指向网关或代理时，都用不了 [一手文档：remote-control「Requirements」]。
   - Claude 手机 App 在中国区、香港区都没有上架（见 0.1 第 7 条）。

   **对 Relay**：目前只能当体验参照。它的内部通道能否被第三方调用，由接入面调研回答；kickoff 技术方案的原话是官方客户端的路径「不能直接推定为第三方可调用的接口」。它还受账号、网络和地区三重限制。
2. **第三方产品都要经自己的入口启动 Agent。** 入口分两类：一是包装命令，如 `happy claude`、`happier claude`、旧版 Omnara 和 Vicoa 的 PTY（伪终端，让被包装的程序以为自己跑在真终端里）包装、VibeTunnel 的 `vt`；二是守护进程自己拉起，如 Paseo、从 Happier App 新建的会话、手机 App 1.5.0 版以后的 Omnara（切换日期未核实）。**所读样本中未见**第三方接入任意已开终端的做法。这只说明样本里没有，不等于做不到，交给接入面调研判断。
3. **把手机输入送进 Claude Code，样本里有五条路线**，按 Relay 的硬约束看各有代价（详见 1.1 的矩阵）：
   - **PTY 包装加读屏**（旧版 Omnara、Vicoa）：同一进程，终端也还能用。权限提示靠在屏幕文本里找 “Do you want” 来识别，手机输入直接写进 PTY 并补一个回车 [读代码：omnara 1.4.24 `integrations/cli_wrappers/claude_code/claude_wrapper_v3.py` 的 `ClaudeWrapperV3.run_claude_with_pty`、`ClaudeWrapperV3._extract_permission_prompt`]。
   - **本地与远程来回切换**（Happy）：手机一发消息，就终止本地的原生终端界面（TUI），改用 Agent SDK（Anthropic 提供的、用程序驱动 Claude Code 的开发包）按同一会话 ID 续跑，终端被换成 Happy 自己的远程视图 [读代码：happy `packages/happy-cli/src/claude/claudeLocalLauncher.ts` 的 `claudeLocalLauncher`]。这违反「不锁终端、不污染草稿」。
   - **终端托管加草稿守卫**（Happier 的 unified terminal，即统一终端运行方式）：把原生 TUI 托管在 tmux（终端复用器，会话可以脱离终端窗口持续运行）里，每次写入前先读屏，判断输入框是空的、是自己上次打的，还是用户的草稿；是用户的草稿就不写，挂起重试 [读代码：happier `apps/cli/src/backends/claude/unifiedTerminal/ownComposerDraftClassification.ts` 的 `classifyClaudeOwnComposerDraft`]。权限请求在 App 和终端两处都能答，一处答了另一处撤下 [一手文档：happier `apps/docs/content/docs/sessions/claude-unified-terminal.mdx`]。注意：这一项和「以会话记录确认送达」「确认已原生排队再发 Esc」，文档都注明是开发版能力，并声明不代表已进入预览版或稳定版。这是**最接近 Relay 约束**的一条，但这个判断依赖上述开发版能力；它还依赖读屏，而且必须由 Happier 在 tmux 里启动。
   - **守护进程用 SDK 自管会话**（Paseo、Happier 的默认方式、Happy 的远程模式）：事件结构化，权限走 SDK 回调，也能显式选择排队、插话或打断。但跑的不是终端里那个进程，回到电脑只能按会话 ID 恢复。
   - **官方事件注入 Channels**（研究预览）：一个 MCP（Model Context Protocol，Agent 调用外部工具的协议）服务器把事件推进用 `--channels` 启动的会话里 [一手文档：channels]。它有三个特点，正好对应 Relay 的送达分层：
     - Claude Code 不回执，`await` 只等到「已写入传输」。
     - Claude 忙时，消息排到下一回合一起处理。
     - 消息以 `<channel>` 事件进入，不是本人消息。

     权限请求的中继则是终端对话框和远端同时有效，先到的答案生效 [一手文档：channels-reference「Notification format」「Relay permission prompts」]。
4. **操作能力**：
   - **权限请求**：样本基本都能处理。PTY 读屏类靠识别屏幕文本，SDK 类走结构化回调。
   - **停止**：大多数样本都有。
   - **排队与插话**：差别最大。
     - Paseo 每条消息可选排队、插话或打断，按「停止」不丢队列 [一手文档：paseo `docs/agent-lifecycle.md`]。
     - Codex 的 Remote 提供排队（默认）和插话两种模式 [一手文档：OpenAI 博客 “Mastering remote engineering work from your phone”]。
     - Happy 的远程模式要等回合结束，才把下一条消息送进去 [读代码：happy `packages/happy-cli/src/claude/claudeRemote.ts` 的 `claudeRemote`]。
     - Happier 统一终端把消息打进输入框，由 Claude 原生排队，看到 Claude 自己的排队提示条才标「已在 Claude 排队」 [一手文档：happier `claude-unified-terminal.mdx`]。
5. **传输**：经中转时，所有样本都由电脑主动向外连中转，电脑不开入站端口；Paseo 的直连方式、VibeTunnel 则要在本机监听端口。
   - **中转能读正文**：Remote Control（存会话记录）、Vicoa（后端 PostgreSQL 存会话与消息）、旧版 Omnara（明文 HTTPS 接口）。
   - **中转读不到正文**：Happy（AES-256-GCM 每会话数据密钥，旧格式用 NaCl secretbox，NaCl 是常用的加密函数库）、Happier（与 Happy 同一套会话加密；服务端能看到会话 ID、时间戳、回合状态等路由元数据，部署方还可以改成明文存储）、Paseo（Noise NK 握手，即客户端预先拿到服务端公钥的握手模式，带防重放）。
   - **未说明**：Codex 只写了 “A secure relay layer keeps trusted machines reachable”，没说中转能否读内容 [一手文档：remote-connections]。
6. **推送**：样本全是原生 App，经 APNs（苹果推送通知服务）推送，或经 Expo（React Native 工具链，它的推送服务再转给 APNs 和 FCM，FCM 是谷歌的推送服务）转发。推送正文的处理不同：
   - Happy 把会话摘要或目录名明文交给自己的服务器再发给苹果 [读代码：happy `packages/happy-cli/src/api/pushNotifications.ts` 的 `getSessionNotificationCopy`；`packages/happy-server/sources/app/api/routes/pushRoutes.ts` 的 push-event 路由]。这与 happy-server README 写的「推送加密、我们看不到内容」不符。
   - Paseo 可以按设备打开「隐藏预览」，推送只留路由 ID [一手文档：paseo `docs/notifications.md`]。这正是 Relay 要的形态：只说「有件事要你决定」，加一个不透明标识。
7. **在中国大陆能否使用，分三列看**（详表见 1.11）：
   - **商店上架**（一手查询）：中国区有 Paseo、Happier、Vicoa，以及 SSH 类的 Moshi、Termius。没有 Happy、Claude、ChatGPT。Omnara 原 App 已经在三个区都查不到。
   - **中转端点从大陆能否连上**：全部未实测，待验证。
   - **账号与地区政策**：Anthropic 和 OpenAI 都不支持中国大陆与香港 [一手文档：anthropic.com/supported-countries；help.openai.com 支持地区页]。

### 0.2 国内蜂窝网络上的 iPhone 怎样连回 Mac

1. **决定可行性的不是协议，而是三个前提**：
   - **iPhone 上的组网客户端不在中国区 App Store。** Tailscale（基于 WireGuard 这种 VPN 协议的组网服务）、ZeroTier（另一种组网服务）都没有上架，Headscale（Tailscale 控制面的开源自建实现）用的也是 Tailscale 官方 App [一手文档：iTunes Lookup 查询，2026-12-21]。苹果的审核规定写明，VPN 类 App 要在需要许可的地区上架，必须提交许可信息 [一手文档：App Review Guidelines 5.4]。用户的 Apple ID 是哪个区，只有用户知道，列入「未解决」。
   - **大陆服务器用域名对外服务要做 ICP 备案**（在中国内地服务器上用域名提供服务前，须完成的工信部备案），未备案会被云厂商阻断；香港和海外服务器不需要工信部备案 [一手文档：阿里云备案帮助「未备案域名解析至不同地区服务器的访问规则」]。
   - **本次没有任何大陆蜂窝链路的实测**，下面所有可达性、时延判断都是推断，待验证。
2. **各方案一句话**（详见第 2 节）：
   - **自建中转**：最可控。
     - 香港：免工信部备案，入门轻量服务器约 40 元/月 [一手文档：腾讯云轻量应用服务器 2024 年香港入门型套餐公告]。
     - 大陆：时延应当最低 [推断，待验证]，但域名要备案。另一条路是用 IP 加 Let's Encrypt 的 IP 证书（有效期 160 小时）[一手文档：Let's Encrypt 2026-01-15 公告]；云厂商对纯 IP 访问怎样处理，没见到文档。
     - 海外：路最远。

     无论放在哪，中转都只是 TLS 的终点。要让它看不到内容，必须在应用层再做一层端到端加密，即 Happy、Paseo 的做法。
   - **Tailscale**：用 WireGuard 端到端加密，DERP（Tailscale 自己的加密中继）看不到明文 [一手文档：Tailscale「DERP servers」]。默认 DERP 有香港节点（区域代码 hkg），没有大陆节点 [一手文档：默认 DERP 地图]。官方控制面在中国移动家宽上出现过 TLS 握手被丢弃，维护者表示不会为此削弱加密 [一手文档·用户报告：tailscale/tailscale #20777]。另外可以在自己的香港服务器上开 peer relay（用户自建的 UDP 中继），免费计划可用 [一手文档：Tailscale Peer Relays 正式发布（GA）博客]。
   - **Headscale 加自建 DERP**：控制面和中继完全自控，但维护量最大，手机仍要装 Tailscale App。
   - **frp**（开源反向代理，把内网端口经公网服务器暴露出去）：加密是逐跳的，服务端 frps 能看到明文 [读代码：frp `server/visitor/visitor.go` 的 `(*Manager).NewConn`]。要让它看不到，只能用 TCP 直通、把 TLS 证书放在 Mac 上，或在应用层做端到端加密。
   - **Cloudflare Tunnel**（Cloudflare 的出站隧道服务）：TLS 在 Cloudflare 边缘终止。Cloudflare 自己说，大陆用户访问其全球网络可能被接到境外数据中心，“high latency and low availability” [一手文档：Cloudflare China Network 视频页]。不适合作出门时的主通道。
   - **ZeroTier**：根服务器只转发密文，但能看到地址、IP、时间等元数据，没有前向保密（密钥泄露后旧流量仍安全的性质）[一手文档：ZeroTier Security]。iOS App 不在中国区。
3. **主屏幕网页给 Relay 带来同类产品没有的约束**：同类产品全是原生 App，这些问题它们碰不到（详见 2.7）。
   - 谁下发网页脚本：如果中转同时下发脚本，「中转看不到内容」就不成立。
   - 网页从哪个来源加载、证书怎么来。
   - 组网客户端不在中国区。
   - 替代提醒渠道点开后，落不进主屏幕应用。
   - Web Push 可以由电脑直接发，不经中转。

### 0.3 iPhone 提醒

1. **Web Push 可用，但前提条件多。** 要求：
   - iOS 16.4 起；网页先添加到主屏幕；通知授权必须由用户手势触发 [一手文档：WebKit 2023-02-16]。
   - 走 APNs，不需要苹果开发者账号 [一手文档：同上]。
   - 负载按 RFC 8291 加密，推送服务无法检视 [一手文档：RFC 8291]。
   - 每次推送都必须显示通知，否则订阅会被撤销 [一手文档：WebKit 2025-03-27]。

   iOS 18.4 起有 Declarative Web Push（声明式 Web Push），不再依赖 service worker（网页的后台脚本）[一手文档：同上]。国内可靠性没有一手数据：国内原生 App 一样靠 APNs，设备只需连上苹果 17.0.0.0/8 网段的 5223 端口（443 作回退）[一手文档：Apple 支持文章 102266]，所以推断能到达，待验证。
2. **替代渠道**：
   - **Bark**：中国区上架；可自建服务端；支持端到端加密推送和「时效性」级别（专注模式下仍会提醒的级别）。点开只会进 Safari [读代码：Bark `Common/Client.swift` 的 `Client.openUrl`]。
   - **ntfy**：中国区上架；自建服务端要实现 iOS 即时推送，得经 ntfy.sh 上游，上游只收到消息 ID [一手文档：ntfy「iOS instant notifications」]。
   - **飞书机器人**：群里的自定义机器人只能发、不能收 [一手文档：飞书开放平台「自定义机器人使用指南」]；应用机器人能给自己发的消息做「应用内加急」（飞书内的强提醒）[一手文档：飞书开放平台 `urgent_app`]，能否单聊本次未核对 [推断：通常可以，待验证]；消息内容对飞书可见 [推断]；走公司租户是否合规未定。
3. **对 Relay**：
   - 推送只放不透明标识。
   - Web Push 做主渠道，可以由 Mac 常驻进程直接发，不经中转 [推断]。
   - Bark 或飞书只能当「去打开 Relay」的铃：它们点开后落在 Safari 或飞书内置浏览器里，而主屏幕应用的网站数据与 Safari 隔离 [一手文档：webkit.org/tracking-prevention]，拿不到配对和登录状态，落不到具体的待决事项 [推断，待验证]。
   - 原生 App 加 APNs 是推送最可靠的选项 [推断]，要 99 美元/年的苹果开发者计划 [一手文档：Apple「Purchase and activation」]。它会改变「先做主屏幕网页」的方向，留给「连接与中转」票决定。

### 0.4 对 Relay 的含义：模式归纳

| 模式 | 代表 | 同一原生会话、同一进程 | 不锁终端、不碰草稿 | 送达证据 | 原生请求先答先得 |
|---|---|---|---|---|---|
| 官方内建桥 | Remote Control | 是 | 是（文档写明终端可同时打字）；草稿行为文档未写，待验证 | 文档未写分层回执 | 文档未写两端同答谁生效，待验证 |
| 官方事件注入 | Channels | 是 | 不经输入框 [推断] | 只到「已写入传输」；忙时延到下一回合 | 是（文档写明先到先用） |
| PTY 包装加读屏 | 旧版 Omnara、Vicoa | 是 | 直接向 PTY 写字，可能与本地输入交错 [推断] | 无 | 靠读屏识别 |
| 本地与远程切换 | Happy | 同一会话 ID，不同进程 | 否，手机介入就终止本地 TUI | 远程模式下回合结束才送下一条 | 远程模式下走 SDK |
| 终端托管加草稿守卫 | Happier 统一终端 | 是（须在 tmux 等里由 Happier 启动） | 读屏守卫，用户草稿不碰 | 以 Claude 排队提示条为据；以会话记录确认是开发版能力 | 是（两处可答，一处答了另一处撤下；开发版能力） |
| 守护进程用 SDK 自管 | Paseo、Happier 默认、手机 App 1.5.0 起的 Omnara | 否 | 不涉及终端 | Paseo 先落盘排队再回执；回合开始由守护进程确认 | 走 SDK |

结论有三条。第一，Relay 想要的「终端优先，且不锁终端、不碰草稿」，样本里只有官方 Remote Control 和 Happier 统一终端接近，后者靠读屏门控。第二，「送达分层」样本里只有 Paseo 和 Happier 写明了送达证据：前者先落盘排队再回执，回合开始后失败不重投；后者以终端排队提示和会话记录为据。第三，以上都要配合接入面调研，以及「实测 Claude Code 接入与忙时行为」任务票（07，下称「实测票」）的结论才能定。

### 0.5 Relay 连接层的候选方案与取舍（不定方案）

下面四个候选按组合方式命名，供「连接与中转」票取舍。

1. **自建中转加应用层端到端加密**（Paseo、Happy 同型）
   - 做法：Mac 常驻进程和手机都主动连一个自建的 WSS（加密的 WebSocket）中转。配对二维码把 Mac 的公钥交给手机，双方用 Noise NK 一类握手建立端到端通道。中转只见设备与会话的路由信息、密文长度和时间。
   - 好处：
     - 手机不需要任何 VPN App，不受中国区上架限制。
     - 与 kickoff 技术方案的「两侧主动建连，经 HTTPS 与 WSS 转发，中转只留路由必需信息」一致。
     - 离线队列、回执、吊销都能在中转和常驻进程里做。
   - 代价：
     - 网页脚本如果由中转下发，端到端就不成立，需要另找脚本来源或做完整性校验 [推断]。
     - 要有服务器：香港免备案，大陆要备案。
     - 跨境质量待验证。
     - 要自己写中转，不过 Relay 本来就要做配对、在线路由和短时转发。
2. **组网直连**（Tailscale 官方或 Headscale）
   - 做法：手机经 tailnet（Tailscale 组成的私网）直接访问 Mac 上的网页和 WSS，网页由 Mac 下发。直连失败时，走香港 DERP 或自建 peer relay。
   - 好处：
     - WireGuard 端到端加密。
     - 网页来源与中转无关。
     - 手机和家里都有 IPv6 时，可能直连，时延最低 [推断，待验证]。2025 年底移动网络 IPv6 流量占比已达 70.85% [一手文档：中央网信办 2026-07-21]。
   - 代价：
     - iOS 客户端不在中国区。
     - 官方控制面在大陆家宽上有连不上的用户报告。
     - 手机要一直开着 VPN；与用户的其他 VPN 能否共存，没找到苹果文档，待验证。
     - Headscale 加自建 DERP 要长期维护。
     - 推送仍要另走一条路。
3. **直连优先、中转兜底**（Paseo 的组合：直接 TCP 或 Tailscale，连不上再走中转）
   - 做法：同一套应用协议和端到端加密，跑在两种链路上。
   - 好处：家里或 tailnet 可达时走直连，出门再走中转。
   - 代价：两条链路都要测，复杂度最高。
4. **通用隧道**（frp 或 Cloudflare Tunnel 直接暴露 Mac 上的服务）
   - 适合开发期临时使用，或作为第一种候选的一种实现手段：frp 用 TCP 直通，Mac 持有证书，再加应用层加密。
   - 不适合作出门主通道：frps 和 Cloudflare 都能看到明文；Cloudflare 的大陆访问还会走境外数据中心。

不论选哪条，都应**把推送与连接解耦**：Web Push 的订阅放在 Mac 常驻进程，由它直接发；中转不必知道推送订阅 [推断]。

**要问用户的事实**（在「连接与中转」票里问）：

1. iPhone 型号与 iOS 版本，决定能否用 18.4 起的声明式 Web Push。
2. Apple ID 区服，决定能否装 Tailscale。
3. 有没有香港或大陆服务器、域名，以及域名是否已备案。
4. 预算。
5. 本机 Claude Code 怎样登录：是 claude.ai 订阅直连，还是 API key 或网关。这决定官方 Remote Control 和 Channels 能否当参照或输入通道。
6. 是否接受飞书，用个人租户还是公司租户。

---

## 1. 证据：同类产品

### 1.1 对照矩阵（按 Relay 硬约束）

**会话接入与操作**

| 产品或路线 | 谁启动 Agent | 与终端是否同一进程 | 手机介入时终端怎样 | 终端草稿 | 送达证据 | 原生请求 | 停止、插话 |
|---|---|---|---|---|---|---|---|
| Remote Control | 用户在终端自己开，再输入 `/remote-control`；或 `claude --remote-control`、`claude remote-control` | 是 | 照常可打字 | 文档未写，待验证 | 文档未写分层回执 | 权限请求和 AskUserQuestion（Agent 向用户提问的工具）转发到手机，答之前一直等 | 可从手机停子代理和工作流；停主回合文档未写 |
| Channels | 用户用 `--channels` 启动 | 是 | 照常 | 事件经 MCP 送入，不经输入框 [推断] | 不回执；忙时排到下一回合 | 终端对话框与远端同时有效，先到先用 | 文档未提停止 |
| Codex Remote | ChatGPT 桌面 App 的线程；不能从 Codex CLI 设置 | 文档未写 | 文档未写 | 文档未写 | 文档未写 | 手机可批准命令等动作 | 排队与插话两种模式；停止文档未写 |
| Happy | `happy claude` 包装 | 本地模式是；手机一发消息就终止本地 TUI，改由 SDK 续同一会话 ID | 清屏换成 Happy 的远程视图，双击空格切回本地 | 本地 TUI 进程被终止，未发出的草稿随之丢失 [推断，待验证] | 远程模式下，回合结束才送下一条 | 远程模式经 SDK 的 `canCallTool` 转到手机 | 有 `abort` 停止；没有回合中插话 |
| Happier（默认 SDK） | 守护进程或包装命令 | 否，后台 SDK 进程 | 可以切到本地模式 | 不涉及 | 文档未写 | 走 SDK | 插话推入 SDK 的流式输入；打断先调 SDK 的 interrupt |
| Happier（统一终端） | 由 Happier 在 tmux、zellij（终端复用器）或 Herdr（文档列出的另一种终端宿主）里启动 | 是 | `happier attach` 进入同一个窗格，照常打字 | 写前读屏分类，用户的草稿不碰，挂起重试 | 以 Claude 自己的排队提示条为据；以会话记录确认是开发版能力 | 装 Claude Code 插件转发；App 与终端两处可答、一处答了另一处撤下（开发版能力） | 「立即发送」前先确认已原生排队，再发 Esc（开发版能力） |
| Paseo | 守护进程用 SDK 拉起；另有内置终端 | 否；内置终端里跑的 TUI 只经 hooks 观察状态 | 不涉及 | 不涉及 | 先保存排队消息再回执；回合开始由守护进程确认，开始后失败不重投 | 走 SDK | 每条消息可选排队、插话、打断；「停止」保留队列 |
| 旧版 Omnara（读的是 PyPI 1.4.24 源码包）、Vicoa | PTY 包装 | 是 | 终端仍可用（同一 PTY） | 手机输入直接写进 PTY 再补回车，可能与本地输入交错 [推断] | 无 | 读屏找 “Do you want” 识别，选项映射成编号 | 文档与代码均未见插话 |

**传输、推送与大陆可用性**

| 产品 | 传输 | 中转能否读正文 | 推送与推送正文 | iOS 中国区 | 默认中转端点（大陆可达性均待验证） | 账号与地区 |
|---|---|---|---|---|---|---|
| Remote Control | 本机只发出站 HTTPS，注册到 Anthropic API 后轮询，再经流式连接收发 | 能，会话记录存在 Anthropic | Claude 手机 App；有「Claude 决定时推送」和「需要操作时推送」两个开关 | 无（香港区也无） | Anthropic API | 要 claude.ai 订阅；不支持中国大陆和香港 |
| Codex Remote | “secure relay layer”，细节未公开 | 未说明 | ChatGPT App；任务完成或需要关注时提醒 | 无（香港区也无） | 未公开 | OpenAI 支持地区不含中国大陆和香港 |
| Happy | socket.io（WebSocket 封装库），只用 WebSocket 传输 | 正文不能；推送标题和正文能 | 自建推送 Worker 转 APNs、FCM；正文是会话摘要或目录名的明文 | 无（美区、港区有） | `https://api.cluster-fluster.com`；可自托管 | 依赖 Claude Code 本身 |
| Happier | 自家中转（托管或自建） | 默认不能；路由元数据可见；部署方可改明文存储 | 本次未读推送代码 | 有 | 托管中转（地址未核对）；可自建 | 同上 |
| Paseo | WebSocket 直连（TCP、Tailscale、VPN）或经中转 | 不能（Noise NK，带防重放） | 守护进程经 Expo 推送；可隐藏预览，只留路由 ID | 有 | `relay.paseo.sh:443`；可自建 | 同上 |
| Vicoa | 守护进程与后端之间用 WebSocket；后端是 FastAPI 加 PostgreSQL | 能 | 有推送（README 截图），未读代码 | 有 | `https://agents.vicoa.ai`；可自托管 | 同上 |
| Omnara | 2026-09 已转型，不再是同类产品 | — | — | 原 App 三个区都查不到 | — | — |

### 1.2 Claude Code Remote Control 与 Claude 手机 App

- **三种开启方式**：`claude remote-control`（服务器模式，等远程连接，按需拉起会话）、`claude --remote-control`（启动时就开）、在已开的交互会话里输入 `/remote-control`。最后一种 “carries over your current conversation history” [一手文档：remote-control「Start a Remote Control session」]。也可以在 `/config` 里设成所有交互会话自动连接 [一手文档：同页「Enable Remote Control for all sessions」]。
- **本地可同时使用**：“You can type messages locally while the session is also available remotely.” [一手文档：同页「Interactive session」]。终端、浏览器、手机可以交替发消息，子代理和动态工作流的进度在各端同步 [一手文档：同页开头]。
- **手机能做的事**：
  - 发消息，附图片和文件。
  - 回答转发过来的权限请求和 AskUserQuestion。文档写的是 “keeps forwarded permission prompts and AskUserQuestion questions open until you answer them” [一手文档：同页「Limitations」]，没写终端和手机同时回答时谁生效，待验证（接入面调研和实测票）。
  - 停止后台子代理和工作流 [一手文档：同页「Connect from another device」]。
  - 用参数形式执行部分斜杠命令，如 `/model sonnet` [一手文档：同页「Limitations」]。
- **传输与存储**：“Your local Claude Code session makes outbound HTTPS requests only and never opens inbound ports on your machine.” 流量走 Anthropic API，用 TLS 加密；连接期间会话记录存在 Anthropic 服务器 [一手文档：同页「Connection and security」]。另有可选的「可信设备」：要求已登记的设备，且 18 小时内登录过 [一手文档：同页「Trusted Devices」]。
- **限制**：
  - 每个交互进程同时只能有一个远程会话。
  - 本地进程必须一直运行。
  - 网络长时间中断时，服务器模式约 10 分钟后退出，交互模式继续重试 [一手文档：同页「Limitations」]。
  - 必须用 claude.ai 订阅登录。API key、`setup-token` 生成的长期令牌、Bedrock 等云平台、`ANTHROPIC_BASE_URL` 指向网关或代理，都不可用 [一手文档：同页「Requirements」「Troubleshooting」]。
- **推送**：走 Claude 手机 App，有「Push when Claude decides」和「Push when actions required」两个开关。用户正在连接的终端里打字时不推；也可以用 `CLAUDE_CLIENT_PRESENCE_FILE` 标记「人在电脑前」[一手文档：同页「Mobile push notifications」]。
- **大陆**：
  - Anthropic 支持地区页写明 “Any country or region not listed is unsupported”，列表里没有中国大陆、香港、澳门 [一手文档：anthropic.com/supported-countries，2026-11-12 生效版]。
  - Claude App 在中国区、香港区都查不到，美区有 [一手文档：iTunes Lookup，ID 6473753684]。
- **对 Relay**：
  - 它证明「已开会话不重启就接到手机」在 Claude Code 内部是做得到的，但入口是 Anthropic 私有的服务端。
  - 它的会话记录存在服务器上，与 Relay「中转默认不存正文」相反。
  - 用户本机的登录方式（是否走网关）决定它是否存在，见「未解决」。

### 1.3 Claude Code Channels（官方插件机制，研究预览）

- **机制**：channel 是一个 MCP 服务器，由 Claude Code 作为子进程拉起，经 stdio（标准输入输出）通信；声明 `claude/channel` 能力后，用 `notifications/claude/channel` 推送事件 [一手文档：channels-reference「Overview」「What you need」]。必须用 `--channels plugin:<名>@<市场>` 启动，而且研究预览期只接受 Anthropic 白名单里的插件；自写的插件要用 `--dangerously-load-development-channels`，启动时还要手动确认 [一手文档：channels「Research preview」；channels-reference「Test during the research preview」]。
- **送达语义**：
  - “Claude Code doesn't acknowledge notifications. The `await` on `mcp.notification()` resolves when the message is written to the transport, not when Claude has processed it.”
  - 会话没有把它注册成 channel 时，事件被静默丢弃。
  - “If several notifications arrive while Claude is busy, they're delivered together on the next turn.” [一手文档：channels-reference「Notification format」]
  - 事件以 `<channel source="...">` 标签进入模型上下文 [一手文档：同上]，不是本人在输入框里发的消息。
- **权限中继**：
  - 声明 `claude/channel/permission` 后，Claude Code 把工具审批请求平行转发给 channel，请求带一个五个字母的 `request_id`。
  - “Both stay live: you can answer in the terminal or on your phone, and Claude Code applies whichever answer arrives first and closes the other.”
  - 项目信任对话框和 MCP 服务器同意对话框不转发 [一手文档：channels-reference「Relay permission prompts」]。
- **要求**：用 claude.ai 或 Console API key 认证，不能用 Bedrock 等云平台；Team 和 Enterprise 组织要管理员打开 [一手文档：channels 页首说明]。用网关时是否可用，文档没写，待验证。
- **对 Relay**：
  - 它是官方给第三方的「把外部输入推进已开会话、并中继权限请求」的接口。
  - 它的三个特性与 Relay 送达分层直接相关：只能证明「已写入传输」；忙时延到下一回合；以 channel 事件而非本人消息进入。权限中继的「先到先用」正合「原生请求只答一次」。
  - 它要求会话用 `--channels` 启动，不能接任意已开终端。
  - 能否作为 Relay 的 Claude Code 适配通道，由接入面调研和「Claude Code 接入方式」决策票（09）定。

### 1.4 Codex：ChatGPT 里的 Remote

- **宿主与设置**：
  - “Remote access supports hosts running the ChatGPT desktop app on macOS and Windows.”
  - 设置入口在桌面 App 的 Settings > Connections > Control this Mac or PC，用二维码把一部手机和一台主机配对。
  - 移动端 “you can't set it up from the Codex CLI or IDE extension”。
  - 还可以经 SSH 在远程主机上启动 Codex 的 app server（Codex 的 JSON-RPC 服务端）[一手文档：learn.chatgpt.com `docs/remote-connections.md`]。
- **手机能做的事**：发提示、回答问题、插话、批准命令和其他动作 [一手文档：同上]；有 Queue（默认）和 Steer 两种发送模式；审批可以只批这一次、整段对话或更大范围 [一手文档：OpenAI 博客 “Mastering remote engineering work from your phone”]。
- **传输**：只写了 “A secure relay layer keeps trusted machines reachable”，同时提醒不要把 app server 的传输口暴露在共享或公网上，“use a VPN or mesh networking tool” [一手文档：remote-connections]。
- **推送**：任务完成或需要关注时提醒 [一手文档：同上]；完成通知可以直接打开对应对话 [一手文档：OpenAI 博客]。
- **大陆**：
  - ChatGPT App 在中国区、香港区都查不到 [一手文档：iTunes Lookup，ID 6448311069]。
  - OpenAI 支持地区页写着 “If a location is not included in the list below, our API is not available there”，列表里没有中国大陆和香港 [一手文档：help.openai.com 支持地区页]。
- **未写明的事项**：手机能否接管在终端里打开的 Codex CLI 会话，文档没写，列入「未解决」。

### 1.5 Happy

- **入口**：用 `happy claude` 或 `happy codex` 代替原命令 [一手文档：仓库 README「Original Happy CLI」]。
- **本地模式**：
  - `claudeLocal` 以继承 stdio 的方式拉起原生 Claude Code TUI，并用 `--settings` 注入带 SessionStart hook 的临时配置来拿到会话 ID [读代码：`packages/happy-cli/src/claude/claudeLocal.ts` 的 `claudeLocal`]。
  - `createSessionScanner` 扫描会话 JSONL（每行一条 JSON 的会话记录文件），把内容镜像到手机 [读代码：`packages/happy-cli/src/claude/claudeLocalLauncher.ts` 的 `claudeLocalLauncher`]。
- **切换**：
  - 本地模式下，一旦收到手机消息就调用 `doSwitch`。注释写着 “Remote messages request control from the app. Stop local Claude so queued app messages can be picked up by remote mode now.” [读代码：同上]
  - 远程模式先 `console.clear()`，再渲染 Ink（终端里的 React 界面库）做的 `RemoteModeDisplay`，双击空格切回本地 [读代码：`packages/happy-cli/src/claude/claudeRemoteLauncher.ts` 的 `claudeRemoteLauncher`]。
  - 两种模式由 `loop` 来回切换 [读代码：`packages/happy-cli/src/claude/loop.ts` 的 `loop`]。
- **远程模式**：
  - 用 Agent SDK 的 `query`，带 `resume: <会话 ID>`，权限走 `canCallTool` 交给 `PermissionHandler` 转到手机。
  - 下一条用户消息只在收到 `result`（回合结束）之后，才由 `opts.nextMessage()` 推入输入流 [读代码：`packages/happy-cli/src/claude/claudeRemote.ts` 的 `claudeRemote`]。
- **停止**：RPC（远程过程调用）`abort` 触发 abort 控制器 [读代码：`claudeRemoteLauncher` 的 `doAbort`]。
- **Codex**：自己拉起 `codex app-server --listen stdio://`，使用 `thread/start`、`thread/resume`、`turn/interrupt` [读代码：`packages/happy-cli/src/codex/codexAppServerClient.ts` 的 `CodexAppServerClient`]。它接的是自己开的 Codex，不是用户已开的 Codex 终端。
- **传输与加密**：
  - `ApiSessionClient` 用 socket.io 连 `configuration.serverUrl`，限定 `transports: ['websocket']`；消息正文、会话元数据、Agent 状态都先加密再发 [读代码：`packages/happy-cli/src/api/apiSession.ts` 的 `ApiSessionClient`]。
  - 默认服务端是 `https://api.cluster-fluster.com`，网页端是 `https://app.happy.engineering` [读代码：`packages/happy-cli/src/configuration.ts` 的 `Configuration`]。
  - 加密有两种格式：新格式 AES-256-GCM 每会话数据密钥（`encryptWithDataKey`），旧格式 NaCl secretbox（`encryptLegacy`）。同一文件里还有用 NaCl box 把数据封给对方公钥的函数 `libsodiumEncryptForPublicKey`，它在哪些地方被调用没有追 [读代码：`packages/happy-cli/src/api/encryption.ts`]。
- **配对**：CLI 生成临时密钥对，二维码内容是 `happy://terminal?<公钥>`；手机把账户密钥用这个公钥加密，经服务器回传，CLI 轮询取回后解密 [读代码：`packages/happy-cli/src/ui/auth.ts` 的 `doMobileAuth`、`waitForAuthentication`、`decryptWithEphemeralKey`]。
- **推送**：
  - CLI 调服务器的 `/v1/sessions/:sessionId/push-event`。标题是 “Permission request”、“Clarification needed”、“It's ready!” 之一，正文取会话摘要，没有摘要就取目录名 [读代码：`packages/happy-cli/src/api/pushNotifications.ts` 的 `PushNotificationClient.sendSessionNotification`、`getSessionNotificationCopy`]。
  - 服务器路由的 schema 收的是明文 `title` 和 `body` [读代码：`packages/happy-server/sources/app/api/routes/pushRoutes.ts` 的 push-event 路由]。
  - 再经 happy-push-server（Cloudflare Worker，`push.cluster-fluster.com`）直接发 APNs 或 FCM，也可转给 Expo [一手文档：`packages/happy-push-server/README.md`]。
  - 对照：`packages/happy-server/README.md` 写的是 “Push Notifications … (encrypted, we can't see the content)”。按代码，推送标题和正文对 Happy 服务器、推送 Worker 和苹果都可见。
- **自托管**：服务器可以单容器运行（内嵌 PGlite，一种嵌入式 PostgreSQL），也可以用 `happy server` 本机启动 [一手文档：`packages/happy-server/README.md`、`packages/happy-server-self-host/README.md`]。
- **大陆**：iOS App 中国区查不到，美区和港区有 [一手文档：iTunes Lookup，ID 6748571505]。默认服务端和网页端能否从大陆访问，待验证。

### 1.6 Happier（Happy 的分支）

- **三种 Claude 运行方式**：Agent SDK（默认）、unified terminal（统一终端，需手动打开，并受服务端功能开关控制）、legacy remote（旧远程方式，作兜底）。方式在会话开始时选定，此后不变 [一手文档：`apps/docs/content/docs/sessions/claude-unified-terminal.mdx`]。
- **统一终端**：
  - “Happier hosts Claude Code's own TUI in tmux, zellij, Herdr, or a Windows console host, and writes prompts into its composer.” `happier attach <session-id>` 进入同一个窗口或窗格 [一手文档：同上]。
  - 写入用 tmux 的 `send-keys` [读代码：`apps/cli/src/integrations/tmux/typeText.ts` 的 `typeTextViaSendKeys`]。
  - 写入前按屏幕状态把输入框分类为 `empty`、`own`、`foreign`、`non_input_state`、`generating` 等，只有空的或自己打的才写 [读代码：`apps/cli/src/backends/claude/unifiedTerminal/ownComposerDraftClassification.ts` 的 `classifyClaudeOwnComposerDraft`；自己打的残留最多清两次，见 `ownComposerDraftGuard.ts` 的 `clearOwnLeftoverComposerDraft`]。
  - 文档原话：“Happier never clears a draft it did not write without you asking.”
- **送达证据**：插话时把消息打进正在生成的输入框，“Once Happier sees Claude's own queued-messages banner on screen, the pending row switches to Queued in Claude — that is terminal evidence that Claude has your text, not a guess.” 在开发版里，要等会话记录确认 Claude 已经消费，才算送达 [一手文档：同上「Steering and interrupting」]。
- **原生请求**：Happier 装一个 Claude Code 插件来转发权限和生命周期事件；hooks 没激活就停止会话，不会继续跑出一个「记录正常、权限卡在终端」的状态 [一手文档：同上「Troubleshooting」]。在开发版里，问题和权限请求可选三种响应位置：「App 和终端」「仅 App」「仅终端」；选「App 和终端」时，任一处回答都会撤下另一处 [一手文档：同上「Questions and approvals」]。
- **适用范围**：会话要由 Happier 启动。从 App 新建，或在终端里跑 `happier claude`；有一个例外：在已有的 Herdr Core 终端里跑 `happier claude` 会复用那个终端 [一手文档：同上「Herdr Core」]。仍然不是接任意已开终端。
- **传输与加密**：
  - 中转存储并转发它读不到的内容，服务端只处理会话 ID、时间戳、回合状态、用量这类路由元数据 [一手文档：仓库 README「Security」]。
  - 会话消息与 Happy 用同一套加密：`ApiSessionClient` 调 `encrypt(this.encryptionKey, this.encryptionVariant, …)`，`encrypt` 按变体走 AES-256-GCM 数据密钥（`encryptWithDataKey`）或旧格式 NaCl secretbox（`encryptLegacy`）[读代码：`apps/cli/src/api/session/sessionClient.ts` 的 `ApiSessionClient`；`apps/cli/src/api/encryption.ts` 的 `encrypt`、`encryptWithDataKey`]。`packages/protocol/src/crypto/accountScopedCipher.ts` 的 `sealAccountScopedBlobCiphertext` 也用 NaCl secretbox，但从命名看是账号级数据的加密，不是会话消息 [读代码]。
  - 部署方可以开「明文存储模式」；客户端有「Require end-to-end encryption」选项，并在本机固定这个要求，防止服务端悄悄降级 [一手文档：`apps/docs/content/docs/security/encryption.mdx`]。
  - 自建中转：`happier relay host install` [一手文档：README「Self-hosting」]。
- **大陆**：iOS App 中国区有（区内名称「Happier - 远程 Claude、Codex」）[一手文档：iTunes Lookup，ID 6758554297]。托管中转的地址与可达性未核对，待验证。

### 1.7 Paseo

- **架构**：守护进程在本机管理 Agent 进程，通过 WebSocket 实时推流；手机、桌面、网页、CLI 都是客户端；中转可选 [一手文档：`docs/architecture.md`]。Claude 通过 Agent SDK 的 `query` 驱动 [读代码：`packages/server/src/server/agent/providers/claude/query.ts`，该文件从 `@anthropic-ai/claude-agent-sdk` 导入 `query`]。
- **内置终端**：终端输入输出用二进制 WebSocket 帧推给客户端 [一手文档：`docs/architecture.md`「WebSocket protocol」]。在这些终端里跑的 Claude Code TUI，通过往 `.claude/settings.json` 装 hooks（UserPromptSubmit、Stop、Notification 等），只观察「运行中、空闲、等输入」三种状态 [读代码：`packages/server/src/terminal/agent-hooks/claude/claude.ts` 的 `claudeAgentHookProvider`]。
- **消息与停止的语义**：
  - 每条消息由 `activeTurnBehavior` 选 `queue`、`steer` 或 `interrupt`。
  - 投递模块 “saves a queued message, then acknowledges it with a receipt, before provider dispatch”。消息留在队列里，直到承载它的回合开始；“a turn that fails after that point is not delivered again”。
  - 按 Stop 什么也不启动，已收下的消息保留，不丢弃 [一手文档：`docs/agent-lifecycle.md`]。
- **传输与加密**：
  - 默认中转是 `relay.paseo.sh:443` [读代码：`packages/server/src/server/config.ts` 的 `DEFAULT_RELAY_ENDPOINT`]。
  - 中转被当作不可信方。新版双方协商 `Noise_NK_25519_ChaChaPoly_SHA256`，守护进程的静态公钥由配对二维码分发，每条记录带计数器防重放。默认拒绝旧版无防重放的 NaCl box 握手 [一手文档：`docs/relay-endpoint-security.md`；读代码：`packages/relay/src/secure-channel.ts` 的 `openClientSecureChannel`、`openDaemonSecureChannel`]。
  - 不开中转时，也可以直接走 TCP、Tailscale 或其他 VPN [一手文档：README「Server」]。
  - 生产中转是另一个仓库里的 Elixir 服务，也支持自建中转并开 TLS [一手文档：`docs/architecture.md`]。
- **推送**：守护进程经 Expo 推送服务（`https://exp.host/--/api/v2/push/send`）发出 [读代码：`packages/server/src/server/push/push-service.ts` 的 `EXPO_PUSH_URL`]。按设备的 `hidePreviews` 偏好会去掉预览和路径，只留路由 ID [一手文档：`docs/notifications.md`]。
- **许可**：除第三方组件外，Paseo 以 Apache-2.0 授权 [一手文档：`LICENSE` 开头]。（网上搜索摘要说是 AGPL-3.0，与原文不符，以 `LICENSE` 为准。）
- **大陆**：iOS App 中国区有 [一手文档：iTunes Lookup，ID 6758887924]。默认中转从大陆能否连上，待验证。

### 1.8 Omnara（已转型）

- **旧版（我读的是 PyPI 源码包 1.4.24，2025-08-17 上传）**：
  - 用 `pty.fork()` 在 PTY 里启动 Claude Code，读 `~/.claude/projects` 下的 JSONL 拿消息。
  - 在去掉 ANSI 控制码的屏幕缓冲里找 “Do you want” 识别权限提示。
  - 长轮询服务端拿到手机输入后，`os.write` 写进 PTY 再写回车 [读代码：PyPI 源码包 1.4.24 `integrations/cli_wrappers/claude_code/claude_wrapper_v3.py` 的 `ClaudeWrapperV3.run_claude_with_pty`、`ClaudeWrapperV3.monitor_claude_jsonl`、`ClaudeWrapperV3._extract_permission_prompt`、`ClaudeWrapperV3.request_user_input_async`]。
  - 服务端默认 `https://agent-dashboard-mcp.onrender.com`，走明文 HTTPS 接口 [读代码：`omnara/sdk/client.py` 的 `OmnaraClient`]。
- **手机 App 1.5.0 起（切换日期未核实）**：改为基于 Claude Agent SDK 的自有平台，“instead of wrapping the Claude Code CLI”；README 说手机 App 自动更新后 “may have already updated to v1.5.0 (the new platform)”，旧网页版 “will continue to work until the end of 2025” [一手文档：PyPI 源码包 1.7.0 的 `README.md`]。注意 1.5.0 是手机 App 的版本号，与 PyPI 包的版本不是一回事：2025-11 上传的 PyPI 1.7.0 包里仍带 `claude_wrapper_v3.py`，PyPI 包本身何时停止包装 CLI 未核实 [读代码：1.7.0 源码包 `src/integrations/cli_wrappers/claude_code/claude_wrapper_v3.py` 文件存在]。
- **2026-09-02**：重新发布为开源的托管 Agent 平台，对标 Claude Managed Agents，主体改用 Go 编写 [一手文档：仓库 `docs/changelog.mdx`「Introducing Omnara」]。原 iOS App（ID 6748426727）在中国区、美区、香港区都查不到 [一手文档：iTunes Lookup]。
- **对 Relay**：它从包装终端走到 SDK、再走到托管平台的路线，说明 PTY 读屏方案的维护成本。这一点只是推断，它自己给出的理由是 “more reliable and maintainable service” [一手文档：1.7.0 README]。

### 1.9 Vicoa

- **架构**：本机 `vicoa` 守护进程拉起各家 Agent CLI；守护进程与 FastAPI 后端之间用 WebSocket 传会话和消息，后端用 PostgreSQL 存储 [一手文档：README「Architecture」]。托管后端是 `https://agents.vicoa.ai` [读代码：`backend/src/vicoa/constants.py` 的 `HOSTED_API_URL`]。
- **Claude Code 接法**：与旧版 Omnara 同型。`pty.fork()` 拉起，监视 JSONL，读屏找 “Do you want” [读代码：`backend/src/integrations/cli_wrappers/claude_code/claude_wrapper_v2_0.py` 的 `ClaudeWrapper.run_claude_with_pty`、`ClaudeWrapper.monitor_claude_jsonl`、`ClaudeWrapper._extract_permission_prompt`]。还能把本机已有的 Claude Code 会话从 JSONL 导入成可读历史 [读代码：`backend/src/vicoa/local_sessions/claude.py` 的 `list_sessions`]。
- **加密**：README 和 SECURITY.md 都没有端到端加密的说法；仓库里检索 “end-to-end”“e2ee”“encrypt”，也没有命中消息加密的实现 [读代码：全仓检索]。
- **许可与大陆**：AGPL-3.0；iOS App 中国区有 [一手文档：iTunes Lookup，ID 6751626168]。

### 1.10 其他

- **VibeTunnel**：
  - 要用 `vt` 或 `vibetunnel fwd` 启动命令，它分配 PTY 转发输入输出，浏览器里看终端；远程访问推荐 Tailscale，也列了 ngrok 和 Cloudflare 快速隧道。
  - README 自称 iOS App “still work in progress” [一手文档：README]。
  - 是纯终端镜像，没有权限、回合等 Agent 语义。抓取到的 README 可能停在 2025 年年中，本次未核对代码。
- **Claude-Code-Remote**：
  - 用 Claude Code 的 Stop 和 SubagentStop hooks 发通知，渠道有邮件、Telegram、LINE、桌面。
  - 回复经 PTY 或 tmux 注入，用 `INJECTION_MODE` 选择；每个 8 位令牌只控制自己那个 tmux 会话，24 小时过期 [一手文档：README（master）]。
  - 仓库最后推送在 2025-12-06。
- **SSH、mosh 客户端加 tmux**：Moshi、Termius 在中国区上架 [一手文档：iTunes Lookup，ID 6757859949、549039908]。这类方案是远程终端，不理解 Agent 语义。
- **只查了仓库元数据的项目**：claudecodeui（网页界面，AGPL-3.0，2026-12-18 仍有推送）；CUI（已归档，最后推送 2026-03-20）；coder/agentapi（把多种 Agent 的终端包成 HTTP 接口，已归档，最后推送 2026-09-13）[一手文档：GitHub 公开仓库接口，2026-12-21 查询]。
- **Codex Relay**：第三方 iOS App，中国区有；未调研。

### 1.11 中国大陆可用性：三列分开看

**App Store 上架**（iTunes Lookup 按区查询，2026-12-21；返回 0 条视为该区未上架 [推断：接口语义]）

| App | ID | 中国区 | 美区 | 香港区 | 当前版本 |
|---|---|---|---|---|---|
| Happy | 6748571505 | 无 | 有 | 有 | 2026.12.5 |
| Happier | 6758554297 | 有 | 有 | 未查 | 0.2.29 |
| Paseo | 6758887924 | 有 | 有 | 未查 | 0.22.1 |
| Vicoa | 6751626168 | 有 | 有 | 未查 | 1.8.3 |
| Omnara（原 App） | 6748426727 | 无 | 无 | 无 | — |
| Claude | 6473753684 | 无 | 有 | 无 | 1.261218.19 |
| ChatGPT | 6448311069 | 无 | 有 | 无 | 1.2026.342 |
| Tailscale | 1470499037 | 无 | 有 | 有 | 1.106.6 |
| ZeroTier One | 1084101492 | 无 | 有 | 有 | 1.16.0 |
| Bark | 1403753865 | 有 | 有 | 有 | 1.6.6 |
| ntfy | 1625396347 | 有 | 有 | 有 | 1.9.0 |
| Moshi | 6757859949 | 有 | 有 | 未查 | 4.8.2 |
| Termius | 549039908 | 有 | 有 | 未查 | 8.3.0 |

**中转端点从大陆能否连上**：Anthropic API、Happy 的 `api.cluster-fluster.com` 与 `app.happy.engineering`、Paseo 的 `relay.paseo.sh`、Vicoa 的 `agents.vicoa.ai`、Expo 的 `exp.host`，本次都没有测，待验证。

**账号与地区政策**：Anthropic、OpenAI 都不支持中国大陆与香港（1.2、1.4）。第三方客户端本身不限地区，但它们驱动的 Agent 依赖的是用户已有的模型访问方式。

---

## 2. 证据：国内蜂窝网络上的 iPhone 连回 Mac

### 2.1 先决事实

- **iOS 上的 VPN 类 App**：Apple 规定 “VPN apps must not violate local laws, and if you choose to make your VPN app available in a territory that requires a VPN license, you must provide your license information in the App Review Notes field.” [一手文档：App Review Guidelines 5.4]。Tailscale、ZeroTier 在中国区查不到（1.11）。Headscale 没有自己的 iOS App，官方说明里用 Tailscale App 的「Use custom coordination server」接入 [一手文档：headscale.net「Connect Apple devices」]。
- **备案**：
  - “域名解析至中国内地服务器的网站等服务，必须完成备案才可对外提供访问服务”；指向阿里云内地服务器的未备案域名 “将被阿里云监测系统识别并阻断网站的访问服务”。
  - 解析到非中国内地服务器 “无需对网站进行工信备案，但是需要进行公安备案” [一手文档：阿里云「未备案域名解析至不同地区服务器的访问规则」]。
  - 换成非标准端口是否还要备案、纯 IP 访问会怎样，没找到官方原文，待验证。
- **IPv6 与 NAT**（NAT 指运营商或路由器把多台设备藏在一个公网地址后面，它会妨碍设备之间直连）：
  - 截至 2025 年底，“移动网络和固定网络 IPv6 流量占比分别达 70.85% 和 32.38%”；“全国家庭网关 IPv6 开启率达 96%” [一手文档：中央网信办 2026-07-21 答记者问]。
  - 工信部办公厅、中央网信办秘书局 2024-07-02 发文推进「网络去 NAT」，要求试点区域 NAT44 设备总容量在 2025 年 7 月底前停止增长 [一手文档：工信厅联通信函〔2024〕263 号]。
  - 家庭光猫和路由器默认是否放行入站 IPv6，没找到文档，待验证。
- **实测**：本次没有任何大陆蜂窝链路的测量，时延一律不写数字。

### 2.2 自建中转（大陆、香港、海外）

- **形态**：Mac 常驻进程和手机各自主动连一台服务器上的 WSS 服务。电脑不开入站端口，手机只需要浏览器。kickoff 技术方案的「连接」一节就是这个形态。
- **能否看不到内容**：TLS 只保护到中转为止，中转作为 TLS 终点能读明文 [推断：TLS 语义；kickoff 技术方案原话「传输加密本身不能防止终止连接的中转读取正文」]。做到看不到，要在应用层再做一层端到端加密。样本里 Paseo 用 Noise NK 加防重放，Happy 用每会话数据密钥（1.5、1.7）。
- **放在哪里**：
  - **大陆**：时延应当最低 [推断，待验证]。用域名要备案（2.1）。也可以用 IP 访问加 IP 证书：Let's Encrypt 自 2026-01-15 起正式签发 IP 地址证书，IPv4、IPv6 都支持，但 “IP address certificates must be short-lived certificates”，有效期 160 小时 [一手文档：Let's Encrypt 2026-01-15 公告]。云厂商对纯 IP 访问的处理没见到文档，待验证。
  - **香港**：免工信部备案（2.1）。价格锚点：腾讯云轻量应用服务器「中国香港入门型」，2 核 2G、40GB SSD、20 Mbps、每月 512GB 流量，40 元/月（2024-08-30 起，页面 2024-09-03 更新，现价以控制台为准）[一手文档：腾讯云公告]。跨境线路在晚高峰的质量，待验证。
  - **海外**：路最长，时延和丢包应当最差 [推断，待验证]。
- **维护**：一台服务器、证书续期（IP 证书至少每几天续一次）、中转程序的升级与监控 [推断]。

### 2.3 Tailscale 与 Headscale 加自建 DERP

- **加密与中继**：
  - “Tailscale encrypts all data sent between devices using a DERP relayed connection using WireGuard”；“it's impossible for a DERP server to decrypt your traffic”。
  - 先尝试直连，失败时先用 tailnet 里的 peer relay，再退到 DERP；客户端按时延选「主 DERP」[一手文档：Tailscale「DERP servers」]。
- **默认 DERP 地图**：27 个区域，有 Hong Kong（hkg，区域 20），没有中国大陆节点 [一手文档：`login.tailscale.com/derpmap/default`，2026-12-21]。
- **控制面可达性**：有用户报告，在中国移动家宽上，1.102.2 的 macOS 版因为 ML-KEM（一种后量子密钥交换）让 TLS ClientHello 变大、被线路丢弃，连不上 `controlplane.tailscale.com`；设置 `GODEBUG=tlsmlkem=0` 就能连上，但 macOS 的网络扩展里没法注入这个变量。维护者回复 “we can't disable ML-KEM or weaken TLS”，issue 已关闭，标签为 `isp-blocking` [一手文档·用户报告：tailscale/tailscale #20777，2026-08-07]。另有一份中文用户报告说本地网络直连控制面被阻断，但没写地区 [一手文档·用户报告：concord-net/FlClash #3253，2026-12-16]。
- **Peer relay**：
  - 指定一台设备当中继，需要 Tailscale 1.86 及以上，并有一个其他设备可达的 UDP 端口；iOS、Android、Apple TV 不能当中继，但都能使用中继 [一手文档：Tailscale「Peer Relays」]。
  - “Peer Relays are available on all Tailscale plans, including our free Personal plan.”，2026-02-18 正式发布 [一手文档：GA 博客]。
  - 可以放在自己的香港服务器上 [推断]。
- **自建 DERP**：需要域名指向服务器，开 80、443 和 STUN 3478（STUN 是让设备探测自己公网地址的协议），不能在 NAT 或负载均衡后面，用 `--verify-clients` 限定只给自己的 tailnet 用；“DERP servers only forward encrypted traffic” [一手文档：Tailscale「Custom DERP servers」]。如果放在大陆，又会碰上域名备案 [推断]。
- **Headscale**：
  - 自建控制面；官方 Tailscale iOS App 可以填自定义协调服务器 [一手文档：headscale.net「Connect Apple devices」]。
  - 内嵌 DERP 默认关闭，开启后要 STUN udp/3478。可以设 `derp.urls: []` 去掉 Tailscale 的公共 DERP，但文档警告这会变成 “a single point of failure”。客户端校验默认开启 [一手文档：headscale.net「DERP」]。
- **费用**：Personal 计划免费，最多 6 名用户，设备不限 [一手文档：tailscale.com/pricing]；Headscale 开源（BSD-3-Clause）[一手文档：GitHub 仓库元数据]。
- **手机侧**：要装 Tailscale App，中国区没有；VPN 要一直开着。与用户其他 VPN 能否同时生效，没找到苹果文档，待验证。
- **对 Relay 的好处**：网页和 WSS 都由 Mac 自己提供，不经第三方下发脚本；IPv6 直连成功时，链路最短 [推断，待验证]。

### 2.4 frp

- **形态**：公网服务器跑 frps，Mac 跑 frpc，把本机端口暴露出去。xtcp 模式是 P2P（点对点直连），frps 只做撮合，但 “it may not work with all types of NAT devices” [一手文档：frp README「P2P Mode」]。iPhone 上没有官方 frpc，只能用 HTTP、HTTPS 或 TCP 暴露出来的服务 [推断]。
- **TLS**：v0.50.0 起 frpc 和 frps 之间默认开 TLS，但没设 `trustedCaFile` 或 `useSystemCa` 时，“`frpc` does not verify the server certificate” [一手文档：frp README「TLS」]。
- **加密是逐跳的**：
  - frpc 侧按 `useEncryption` 用会话密钥包一层 [读代码：`client/proxy/proxy.go` 的 `(*BaseProxy).wrapWorkConn`]。
  - frps 收到用户连接后，用 `pxy.encryptionKey`（由认证配置派生）加密发往 frpc 的那一段 [读代码：`server/proxy/proxy.go` 的 `(*BaseProxy).handleUserTCPConnection`]。
  - stcp 访客那一段，由 frps 用代理登记的 `secretKey` 解开 [读代码：`server/visitor/visitor.go` 的 `(*Manager).NewConn`]。
  - 结论：frps 手里有两段的密钥，中间能看到明文 [读代码]。
- **做到 frps 看不到内容的办法**：用 `tcp` 类型直通，TLS 证书放在 Mac 上，由 Mac 终止 TLS（证书要能被手机信任，例如 DNS 验证签发的域名证书）；或在应用层做端到端加密 [推断]。
- **费用与维护**：frp 开源（Apache-2.0）；要一台公网服务器，备案规则同 2.2 [推断]。

### 2.5 Cloudflare Tunnel

- **形态**：`cloudflared` 从本机向 Cloudflare 建立只出不进的连接，端口 7844，QUIC（基于 UDP 的传输协议）走 UDP，HTTP/2 走 TCP [一手文档：Tunnel 总览；「Tunnel with firewall」]。
- **内容可见性**：发布为 HTTP 类型的应用时，“Proxies incoming HTTPS requests to your local web service over HTTP” [一手文档：「Protocols for published applications」]。也就是说，浏览器的 TLS 在 Cloudflare 终止，Cloudflare 能看到明文 [推断：由该描述推出]。非 HTTP 的 TCP 服务，客户端要装 `cloudflared` [一手文档：同页]，iPhone 上没有这个条件。
- **大陆访问**：“Sometimes when the internet users in mainland China visit your website on Cloudflare global network. They are connected to data centers outside of mainland China … these longer distances will lead to high latency and low availability.” [一手文档：Cloudflare「China network - How to speed up your web traffic inside mainland China」视频页]。China Network 只对企业版另行订阅开放，每个域名都要 ICP 备案或许可，数据中心由京东云运营 [一手文档：developers.cloudflare.com/china-network]。
- **费用**：本次未核实。

### 2.6 ZeroTier

- “Roots cannot decrypt or modify relayed traffic, but they do see routing metadata such as ZeroTier addresses, physical IP addresses, and timing.” 对等方之间用 Salsa20/12-Poly1305 或 AES-GMAC-SIV 加密；“does not currently provide forward secrecy”；直连不通时由根服务器转发 [一手文档：ZeroTier Security，2026-10-14 更新]。
- iOS App 中国区查不到（1.11）。根服务器的数量和位置，以及自建根服务器的现行做法，官方页面这次没抓到内容，未核实。

### 2.7 主屏幕网页带来的额外约束

同类产品全是原生 App，下面五点它们碰不到；每个候选方案都要过一遍。

1. **谁下发网页脚本**：主屏幕网页的 JS 每次都可能从网络加载。如果自建中转同时提供网页，中转运营方（或攻破中转的人）可以改脚本、拿走密钥，「中转看不到内容」就不成立 [推断]。可选的办法：组网方案下由 Mac 自己提供网页；网页放在与中转分开的静态来源上，并校验脚本完整性；或者改做原生 App。
2. **网页的来源与证书**：有三种来源：tailnet 内的地址（组网方案）、公网域名（放大陆要备案）、纯 IP 加 6 天证书（2.2）。不同来源各自要一次主屏幕安装和通知授权，换来源等于重新安装 [推断，待验证]。
3. **组网客户端不在中国区**：Tailscale、ZeroTier 中国区没有，Headscale 也依赖 Tailscale App（2.1）。用户的 Apple ID 区服是关键事实，列入「未解决」。
4. **替代提醒渠道点开后落不到主屏幕应用**：
   - Bark 点开 URL 时，先只试通用链接（`universalLinksOnly`），失败再交给系统打开，http 和 https 链接就会进 Safari [读代码：Bark `Common/Client.swift` 的 `Client.openUrl`]。
   - 飞书里的链接多半在飞书内置浏览器打开 [推断，待验证]。
   - 主屏幕应用的网站数据与 Safari 隔离（“the website data of home screen web applications is kept isolated from Safari”）[一手文档：webkit.org/tracking-prevention]，所以这些渠道点开后拿不到主屏幕应用里的配对与登录状态。它们只能当「去打开 Relay」的铃，不能直接落到某一个待决事项 [推断，待验证]。
   - 外部链接能否直接唤起某个主屏幕网页应用，没找到文档，待验证。
5. **Web Push 可以不经中转**：Web Push 负载按 RFC 8291 对推送服务加密 [一手文档：RFC 8291]。Mac 常驻进程可以自己当「应用服务器」，持有推送订阅，直接向订阅里返回的推送地址发送（WebKit 只说明要放行 `*.push.apple.com`，具体主机以订阅返回的 endpoint 为准），中转不必知道订阅 [推断]。Mac 离线时 Agent 本来也不在跑，不影响「有件事要你决定」的语义 [推断]。

### 2.8 对比表

| 方案 | 手机端要装什么 | iOS 中国区 | 中转或控制面在哪 | 中转能否读内容 | 大陆可达性 | 时延（定性） | 费用 | 维护负担 |
|---|---|---|---|---|---|---|---|---|
| 自建中转加应用层端到端（香港） | 只要浏览器 | 不涉及 | 自己的香港服务器 | 不能（加了应用层加密之后） | [推断] 可达，待验证 | 跨境一跳 [推断，待验证] | 约 40 元/月起 | 中等：服务器、证书、中转程序 |
| 自建中转加应用层端到端（大陆） | 只要浏览器 | 不涉及 | 自己的大陆服务器 | 不能（同上） | 域名需备案；纯 IP 访问待验证 | 应当最低 [推断，待验证] | 本次未核实 | 中等，另加备案 |
| Tailscale 官方 | Tailscale App | 无 | 官方控制面（境外）、DERP（含香港）、可选自建 peer relay | 不能（WireGuard） | 控制面有用户报告连不上 | 直连最好，经 DERP 多一跳 [推断，待验证] | 免费计划可用 | 低 |
| Headscale 加自建 DERP | Tailscale App | 无 | 全部自建 | 不能（WireGuard） | 取决于服务器位置；DERP 放大陆要备案 [推断] | 同上 | 服务器费用 | 高 |
| frp | 浏览器 | 不涉及 | 自己的 frps | 能（逐跳加密）；TCP 直通加 Mac 持证书时不能 | 同自建中转 | 同自建中转 | 服务器费用 | 中等 |
| Cloudflare Tunnel | 浏览器 | 不涉及 | Cloudflare 边缘（大陆访问可能接到境外） | 能 | Cloudflare 自称 “high latency and low availability” | 差 [推断] | 本次未核实 | 低 |
| ZeroTier | ZeroTier App | 无 | 官方根服务器或自建 | 不能（可见元数据） | 待验证 | 待验证 | 本次未核实 | 中等 |

---

## 3. 证据：iPhone 提醒

### 3.1 主屏幕网页的 Web Push

- **条件**：iOS 和 iPadOS 16.4 起；“A web app that has been added to the Home Screen can request permission to receive push notifications”；授权请求要 “in response to direct user interaction”；“uses the same Apple Push Notification service that powers native push”；“You do not need to be a member of the Apple Developer Program”；服务端要放行 `*.push.apple.com`；与专注模式集成 [一手文档：WebKit「Web Push for Web Apps on iOS and iPadOS」，2023-02-16]。
- **必须可见**：传统 Web Push 下，“if an event handler doesn't show the user visible notification for any reason we revoke its push subscription”。声明式 Web Push 在 iOS 和 iPadOS 18.4 上可以试用，不需要安装 service worker，点开打开 `navigate` 指定的地址，“more energy efficient and more private by design”；文中还说 ITP（Safari 的智能防跟踪）可能删除 service worker 注册 [一手文档：WebKit「Meet Declarative Web Push」，2025-03-27]。
- **存储清理**：ITP 在 7 天无交互后删除包括 “Service Worker registrations and cache” 在内的脚本可写存储；但 “The first-party domain of home screen web applications is exempt from ITP's 7-day cap” [一手文档：webkit.org/tracking-prevention]。
- **负载加密**：RFC 8291 让推送消息 “secured against inspection, modification, and forgery by a push service”，用 P-256 曲线的 ECDH 密钥交换和 `aes128gcm` 编码 [一手文档：RFC 8291]。
- **设备侧连接**：设备用 TCP 5223 与 APNs 通信，443 用于激活和回退；建议放行整个 17.0.0.0/8 网段；需要经蜂窝或 Wi-Fi 保持常连 [一手文档：Apple 支持文章 102266]。
- **国内可靠性**：没有一手数据。国内 iPhone 上的原生 App 推送同样依赖 APNs，推断 Web Push 的设备侧链路可达；发送端（Mac 或服务器）能否稳定连上订阅返回的推送地址（在 `*.push.apple.com` 下）、锁屏和专注模式下的到达率、是否支持「时效性」级别，都待验证。

### 3.2 原生 App 加 APNs

- 同类产品全走这条路：Claude、ChatGPT、Happy（自建推送 Worker 直发 APNs、FCM）、Paseo（经 Expo）（1.2、1.4、1.5、1.7）。
- 苹果开发者计划 “annual fee is 99 USD … in local currency where available” [一手文档：Apple「Purchase and activation」]。免费账号装到真机的描述文件 7 天过期，最多 3 台设备 [一手文档：Apple「Compare memberships」]。
- 想让推送内容对苹果和中转都不可见，可以学 Bark：推送里只放密文，由通知服务扩展（NSE，iOS 在显示通知前运行、可以改写内容的小程序）在手机上解密（3.3）。
- 对 Relay：原生 App 改变「先做主屏幕网页」的方向，留给「连接与中转」票决定。

### 3.3 Bark

- **上架与自建**：中国区有 [一手文档：iTunes Lookup，ID 1403753865]。bark-server 可以用 Docker 自建 [一手文档：bark-server README]。服务端代码里写死了 Bark 的 APNs topic、keyID 和 teamID，自建服务端用 Bark 自己的凭据直连 APNs，不经作者的 `api.day.app` [读代码：bark-server `apns/apns.go` 的 `Push` 与常量 `topic`、`keyID`、`teamID`]。
- **端到端加密推送**：
  - 发送方用 AES-128、192 或 256 加密（CBC、ECB、GCM 三种模式），推送里带 `ciphertext` [读代码：Bark `Model/Algorithm.swift` 的 `AESCryptoModel`]。
  - 手机上由通知服务扩展解密，再改写标题和正文 [读代码：`NotificationServiceExtension/Processor/CiphertextProcessor.swift` 的 `CiphertextProcessor.process`]。
  - 服务端在加密推送没有正文时补一个占位正文 “Empty Message” [读代码：bark-server `route_push.go` 的 `push`]。
- **打断级别**：`level` 支持 `active`、`timeSensitive`、`passive`、`critical` [读代码：`NotificationServiceExtension/Processor/LevelProcessor.swift` 的 `LevelProcessor`]。
- **点开**：有 `url` 就调用 `Client.openUrl`，先只试通用链接，失败再交给系统打开 [读代码：`Bark/AppDelegate.swift` 的 `handleNotification`；`Common/Client.swift` 的 `Client.openUrl`]。所以落不进主屏幕网页应用（2.7）。

### 3.4 ntfy

- 中国区有 [一手文档：iTunes Lookup，ID 1625396347]。
- 自建服务端要实现 iOS 即时推送，得配 `upstream-base-url`（默认 ntfy.sh），经它转 APNs。发往上游的请求 “contains only the message ID”，外加 topic 地址的 SHA256；不配上游时，推送 “can take hours, depending on the state of the phone” [一手文档：docs.ntfy.sh「config」]。
- ntfy.sh 从大陆能否连上，待验证。

### 3.5 飞书机器人

- **自定义机器人（群机器人）**：
  - “只能在当前群聊中使用”，“不能响应用户 @ 机器人的消息”。
  - 频率限制 “100 次/分钟，5 次/秒”，请求体不超过 20 KB。
  - 安全设置有关键词、IP 白名单、签名校验三种。
  - 卡片 “只支持通过按钮、文字链方式跳转 URL，不支持点击后回调信息到服务端的请求回调交互” [一手文档：飞书开放平台「自定义机器人使用指南」]。
- **应用机器人加急**：
  - 接口是 `PATCH /open-apis/im/v1/messages/:message_id/urgent_app`，前提是 “应用需要开启机器人能力”、机器人在会话中、“只能加急当前机器人自己发送的消息”。
  - 权限为 `im:message.urgent` 或其历史版本；频率限制 “1000 次/分钟、50 次/秒”；“加急仅在飞书客户端内通知” [一手文档：飞书开放平台「发送应用内加急」]。
- **内容可见性**：消息内容对飞书可见 [推断]，所以只能发不透明提示。
- **点开**：链接多半在飞书内置浏览器打开 [推断，待验证]。
- **合规**：走个人租户还是公司租户、公司租户是否合规，列入「未解决」。

### 3.6 对比表

| 渠道 | iOS 条件 | 中国区 | 推送路径 | 内容对谁可见 | 打断级别 | 点开落到哪 | 成本与维护 |
|---|---|---|---|---|---|---|---|
| Web Push（主屏幕网页） | 16.4 起；声明式要 18.4 起；须添加到主屏幕并授权 | 系统能力 | 发送端 → 订阅返回的推送地址（`*.push.apple.com`）→ APNs | 负载对推送服务加密（RFC 8291） | 是否支持时效性待验证 | 主屏幕应用本身 | 免费；发送端可以是 Mac |
| 原生 App 加 APNs | 自己的 App | 自己上架或用 TestFlight | 发送端 → APNs | 可用通知服务扩展做端到端 | 支持 [推断] | 自己的 App | 99 美元/年加开发维护 |
| Bark | Bark App | 有 | 自建或官方服务端 → APNs | 可端到端（AES） | active、timeSensitive、passive、critical | Safari（通用链接除外） | 免费；可自建 |
| ntfy | ntfy App | 有 | 自建服务端 → ntfy.sh 上游（只传消息 ID）→ APNs | 自建服务端可见，上游不可见 | 未核实 | ntfy App | 免费；上游可达性待验证 |
| 飞书机器人 | 飞书 App | 国内产品（未查询） | 机器人接口 → 飞书 | 飞书可见 [推断] | 应用内加急 | 飞书内置浏览器 [推断，待验证] | 免费；租户合规未定 |

---

## 4. 未解决

1. 用户 iPhone 的型号与 iOS 版本：决定能否用声明式 Web Push（18.4 起）。
2. 用户的 Apple ID 区服：决定能否装 Tailscale、ZeroTier、Happy、Claude App。
3. 本机 Claude Code 的登录方式与 API 端点（claude.ai 订阅直连，还是 API key 或网关）：决定官方 Remote Control 是否可用、Channels 在该配置下是否可用；后者文档没写网关场景。
4. 可用的服务器、域名与备案情况，以及预算。
5. 飞书走个人租户还是公司租户，公司租户是否合规。
6. Codex：手机能否接管在终端里打开的 Codex CLI 会话，官方文档没写。
7. Remote Control 下终端草稿的行为，以及终端和手机同时回答一个权限请求时谁生效：文档没写，交给接入面调研和实测票。
8. iOS 能否同时启用两个 VPN：没找到苹果文档。
9. 外部链接能否直接唤起某个主屏幕网页应用：没找到文档。
10. Happier 统一终端能否附着用户自己已开的 tmux 会话：文档只写了 Herdr Core 终端这个例外。
11. 非标准端口或纯 IP 访问大陆服务器时的备案与阻断规则：没找到官方原文。
12. ZeroTier 根服务器的数量、位置与自建根服务器的现行做法：官方页面这次没抓到内容。

## 5. 待实测清单

总体要求：

- **运营商**：中国移动、中国联通、中国电信各一张卡，5G 和 4G 都测。
- **时段**：工作日白天一次，晚高峰 20:00–23:00 一次。
- **记录**：每次写下 iPhone 型号、iOS 版本、所在城市、Mac 端网络（家宽运营商）。
- **数据**：一律用合成文本。

下面「回声」指服务端把收到的消息原样发回，用来测往返时延。

1. **自建 WSS 回声的可达性与时延**
   - 端点：分别在香港、大陆（纯 IP 加 Let's Encrypt IP 证书；如有备案域名，再测域名）、海外（东京或新加坡）各起一个最小 WSS 回声服务。
   - 手机 Safari 和主屏幕网页各测一遍，指标如下：
     - TCP 加 TLS 建连耗时：中位数与 95 分位，各 30 次。
     - WSS 往返时延：每秒 1 条，持续 10 分钟，取中位数与 95 分位。
     - 空闲存活：无流量多久被断。
     - 锁屏或切后台 30 秒、5 分钟后回到前台，重连并补齐所需时间。
     - Wi-Fi 与蜂窝互切后的重连时间。
2. **大陆服务器的备案与阻断**：在大陆云服务器上，分别用未备案域名的 443 端口、非标准端口、纯 IP 加 IP 证书访问同一服务，记录是否被拦截、拦截的表现。
3. **Tailscale 官方链路**：用非中国区 Apple ID 装 Tailscale（需用户提供），在三家运营商蜂窝上测：
   - 控制面登录是否成功（记下 Tailscale 版本）。
   - `tailscale ping <mac>` 显示直连、DERP（应为 hkg）还是 peer relay，以及往返时延。
   - 手机 VPN 开着时，与另一个 VPN App 能否同时生效。
4. **IPv6 直连**：手机蜂窝和 Mac 家宽是否都拿到全局 IPv6 地址；Mac 上开一个 IPv6 监听端口，看手机能否直连（检验光猫和路由器默认的入站策略）。
5. **Headscale 加香港内嵌 DERP**：同第 3 项指标，另测强制走 DERP 时的往返时延。
6. **Tailscale peer relay（香港）**：同第 3 项指标，对比 DERP。
7. **Web Push**：
   - 在 iPhone 上把测试网页添加到主屏幕，按钮触发授权。
   - 由 Mac 常驻进程直接向订阅返回的推送地址发送声明式（iOS 18.4 起）和传统两种推送，各 50 次；记下该地址的主机名。
   - 分别在亮屏、锁屏、专注模式、低电量模式下记录到达率，以及「发送时间戳到通知显示」的延迟分布。
   - 连续 7 天不打开网页后再发，看是否仍能到达。
   - 点开通知是否打开主屏幕应用，并落到对应的待决事项。
8. **Bark**：自建 bark-server（香港）和官方 `api.day.app` 各发 50 次 AES-GCM 加密推送，记录到达率与延迟、`timeSensitive` 级别在专注模式下是否穿透、点开 `url` 落在哪里。
9. **飞书**：应用机器人单聊消息和应用内加急各 50 次，记录到达率与延迟，以及点开链接落在内置浏览器还是 Safari。
10. **ntfy**：自建服务端配 ntfy.sh 上游，在大陆蜂窝下发 50 次，记录到达率与延迟。
11. **同类产品端点可达性**：只看 TLS 握手能否成功和耗时，不登录。端点为 `app.happy.engineering`、`api.cluster-fluster.com`、`relay.paseo.sh`、`agents.vicoa.ai`、`exp.host`，以及第 7 项记下的 Web Push 推送地址主机。
12. **对照组**：Cloudflare 快速隧道和香港 frps 的 TCP 直通各测一遍，指标同第 1 项，用来量化通用隧道的差距。
