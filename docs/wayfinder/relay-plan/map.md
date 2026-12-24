---
type: wayfinder-map
title: Relay：从产品原型到可开工的里程碑与架构
status: shelved
created: 2026-12-21
---

# Relay：从产品原型到可开工的里程碑与架构

> **2026-12-24 搁置。** 用户定：App 先放着，主线改为 feishu-cc。理由和重开条件见 [`docs/plan.md`](../../plan.md)。没做完的票 12、14、15、16 标成 `shelved`。重开时先按 `docs/plan.md` 第 6、7 节重定范围，再把要做的票改回 `open`。

## Destination

里程碑拆分完成；技术架构定稿，包括 Agent 接入协议、Claude Code 接入方式、插件架构、连接与中转、技术栈；第一个里程碑拆成可以直接开工的开发任务。走到这里规划图关闭，进入开发。

## Notes

- 领域：本人自用的手机端 Agent 工作台。术语以仓库根目录 `GLOSSARY.md` 为准。产品基线是 `docs/kickoff/` 的路线图、技术方案和原型，原样保留作历史；原路线图 M0–M5 只作输入。Codex 第一轮的代码与实验结论已丢弃，不引用。
- 决策授权（2026-12-21，用户原话「范围，你来定呀」）：产品与技术决定由 Claude 做出，在票的 Resolution 里写明理由，用户可随时推翻。grilling 票因此由 Claude 作为决策人解决：照 grilling 与 domain-modeling 技能自我拷问、补齐事实、记下理由。只在三类情况找用户：① 对外或不可逆动作的授权；② 只有用户掌握的事实或资源（手机型号、国内蜂窝网络可达的中转服务器、公司设备与公司项目能否接入）；③ 推翻核心承诺的调研或实测发现，先贴一行原始发现，选项里包含修改上游决定。
- 优先级（用户定）：Agent 上 Claude Code > Codex > 其他；接入方式上 终端里自己打开的交互式会话 ≥ Claude Agent SDK 启动的会话 > 其他。
- 方向（用户定）：Agent 接入协议参考 ACP（Agent Client Protocol，Zed 牵头的开放协议），以后接新 Agent 只需实现协议接口；插件化要充分，参考 feishu-cc（本机 `~/Developer/personal/simples/feishu-cc`）、dreamux-next（用户私有仓库）、DeepSeek Harness 等。
- 每次会话：决策票调用 grilling + domain-modeling，架构票另调用 codebase-design，调研票调用 research。调研只读；需要实测的另开 task 票。未实测的结论一律标「待验证」。
- 写作：中文；引用代码写「文件路径 + 符号名」，不写行号；缩写、代号首次出现时用半句话解释。私有仓库名和内容不进任何网页搜索。
- 提交授权（用户 2026-12-21 同意）：在本地工作分支上随做随提交，提交说明用英文；不推送到 GitHub，不动 main，合并由用户决定。
- Tracker：本地 markdown。地图是本文件，票在 `tickets/`。票的 frontmatter：`id`、`title`、`type`（research / prototype / grilling / task）、`status`（open / closed / shelved，shelved 是搁置，不进前沿，也不算 closed）、`assignee`（认领人，空 = 未认领）、`blocked_by`（票 id 列表）。前沿 = status 为 open、assignee 为空、blocked_by 里的票全部 closed。认领 = 先填 assignee 再开工。解决 = 在票末追加 `## Resolution`，status 改 closed，并在下面「Decisions so far」加一行。

## Decisions so far

- [产品理解对齐与规划起点](tickets/00-kickoff-alignment.md)：三种关系与硬约束确认；「停止」取代「暂停」；待决事项标来源；叫法统一为会话 / 委托 / 执行会话；规划终点与优先级；核心只留安全底线、其余插件化；协议优先兼容 ACP（这一条后由「Agent 接入协议」修订）
- [ACP 能否作为 Relay 的 Agent 接入协议](tickets/03-research-acp-protocol.md)：标准 ACP 和官方适配器接不上终端里的活会话；建议自定义协议、照搬 ACP 的数据形状，ACP Agent 经通用适配插件接入；Codex 直连 App Server
- [feishu-cc 插件内核与 dreamux-next 插件化](tickets/04-research-plugin-kernel-feishu-cc-dreamux.md)：内核的机制语义值得照搬，代码复不复用取决于要不要「不重启改配置」；核心按插件角色发可吊销的能力；两个旧项目都没做成「回答原生请求」
- [DeepSeek Harness 与其他优秀插件架构](tickets/05-research-plugin-architectures-survey.md)：DSH 与 Cordis 都是同进程全权限、无特权核心；Cordis 仍不稳定，不采用；建议按插件类别给窄接口、同进程起步但接口可跨进程、每个扩展点单独定契约版本、不做代码热替换
- [同类产品与国内跨网连接](tickets/06-research-remote-clients-connectivity.md)：只有官方远程控制能不重启接入已开终端（经 Anthropic、需 claude.ai 订阅）；第三方最接近的是 Happier 统一终端；连接候选为自建中转加端到端加密、组网直连、两者组合、通用隧道；推送与连接解耦
- [Claude Code 忙时输入与停止](tickets/01-research-claude-code-busy-input.md)：没有原生暂停；原生「立即送达」会连带草稿和全部排队项；mod 接入只能「下一步送达」或「打断后发送」，SDK 可近似原生；「停止」定义已修订为不保证停住；电脑按 Esc 后 mod 路线的手机消息被拒，列入接入方式比较项
- [Claude Code 的会话接入面](tickets/02-research-claude-code-attach-surfaces.md)：插件放进配置目录 `skills/` 即可接入随手打开的终端会话（不换命令），闸门是 2.1.353 上「两端都能答、先答者生效」待重测；官方远程控制不对第三方开放；SDK 会话不能在终端接着用同一进程，手机新建会话建议改用 `claude --bg`
- [Agent 接入协议](tickets/08-grilling-agent-protocol.md)：自定义协议、照搬 ACP 的数据形状；核心下发动作，适配插件先认领后执行、以事件回报送达证据，至多一次由核心把关；适配插件五个入口、宿主三个调用；首个里程碑只做 Claude Code 适配插件和内存假适配器；能力值待实测
- [插件架构](tickets/11-grilling-plugin-architecture.md)：核心里自写精简插件宿主，不复用 feishu-cc 内核、不用 Cordis；设置即改即生效，单个插件撤销再重装，不做代码热替换；按角色发可吊销的能力；端到端加密与逐条授权、委托与预览的授权都在核心；手机端界面不插件化
- [实测 Claude Code 接入与忙时行为](tickets/07-task-measure-claude-code.md)：闸门通过，权限请求和选择题两端都能答、先答者生效；草稿不受影响；计划确认可从手机完整批准；终端回车现在会把 Bash 转后台；后台会话在 git 仓库里会被强制进 worktree 并被指示自动提交，可按会话关掉
- [Claude Code 接入方式](tickets/09-grilling-claude-code-integration.md)：终端会话靠配置目录 `skills/` 里的插件包接入，不换命令；手机新建会话用 `claude --bg` 加关掉隔离的设置文件，不用 SDK；话默认扣在常驻进程里、空闲才提交；电脑按 Esc 后手机发不进去只能如实提示，已上报用户
- [「立即送达」能否与终端原生等价](tickets/10-grilling-immediate-delivery.md)：做不到，Claude Code 会话上不提供「立即送达」，只给「等这一轮结束」「下一步送达」「打断后发送」三档
- [里程碑拆分](tickets/13-grilling-milestones.md)：八个里程碑：桌边跑通（真机走通核心承诺）→ 第一次真的出门（个人试用版）→ 多会话多设备工作台 → 助手只观察 → 接入 Codex → 亲自验收 → 委托 → 连续一周（完整日用版）
- [电脑上按过停止后，手机发不进去怎么办](tickets/17-grilling-terminal-stop-lock.md)：用户定：第一个里程碑只如实提示；「转到后台接着做」放进里程碑 2
- [App 搁置，主线改为 feishu-cc](../../plan.md)：2026-12-24 用户定。八个里程碑、自写的插件宿主和网页版手机端都不再做

## Not yet specified

- Super Agent 的观察怎么实现：用什么模型、读哪些数据、摘要与助手发现怎么生成、隐私边界在哪。
- 委托与执行会话的编排：拆分、隔离的执行环境、独立复核、接手 / 交还 / 收回、决策记录。
- 验收闭环：实时预览代理、证据绑定成果版本、返工与复验。
- 配对、吊销与设备身份的安全细节：可能并入「连接与中转」，也可能单独成票。
- Codex 接入：等 Agent 接入协议稳定后；先测 App Server 守护进程能否让终端里的 codex 与第二个客户端平等接入（ACP 调研待实测第 3、4 条）。
- 通用 ACP 适配插件：能力降级矩阵；v2 幂等键在适配器重启后是否仍然有效（ACP 调研待实测第 6 条）。
- Devbox（远程 Linux 开发机）与公司项目能否接入：用户确认合规后再定。
- 测试与验证策略：故障注入、回放、真机出门实测的组织方式。

## Out of scope

- 团队协作、多租户、公开分发、计费、第三方插件市场、任意远程桌面：kickoff 路线图已延期；这里的插件化指架构可扩展，不含对外分发插件。
