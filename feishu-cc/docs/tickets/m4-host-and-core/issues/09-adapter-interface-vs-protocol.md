# 09: agent 适配接口（§6.2）改成什么样，才和协议的先确认后执行、新开会话的对号流程一致

Type: grilling
Blocked by: 07
Status: resolved

## Question

M4 要用一个假的适配插件测开会话路径和转换表。核心和适配插件之间的接口定成什么样：

1. 送达、斜杠命令、中断：核心怎么把一条命令交给适配插件，结果（`accepted`、`dropped`、`ran`、`dialog`、`sessionLeft`、实例没了的 `unknown`、迟到的 `done`……）怎么回到核心，是一次调用的返回值，还是之后的事件或核心动作；
2. 新开和续接：`spawn`、`resume` 返回什么、什么时候算成功（§7.7、§7.8 都以 mod 注册为准，短 ID 先于会话 ID 出现）；
3. 中断用 `promptId` 还是 `turnId`，谁做两者的换算；
4. 能力标记、`details` 等其余成员这次定不定。

## 为什么还没定

- `docs/spec.md` §6.2 的标题是“接口（草图）”：`submit(sessionId, { key, text }): Promise<SubmitResult>`，注释 “accepted | dropped(reason) | error”；`spawn(p): Promise<{ sessionId: string }>`；`resume(sessionId): Promise<void>`；`cancel(sessionId, { key, promptId })`。
- 协议（`packages/mod/src/protocol.ts` 规则 4–8、15）里，命令是在持有者的长轮询里列出去的，mod 在会话空闲后才问 `start`，结果经 `done` 或下次注册的 `unfinished` 回来，可能来不止一次、可能在桥接程序重启之后、可能永远不来（实例没了记 `unknown`）。会话忙时命令停在 `sent`“停多久都安全”（§4.4）。一次 `submit` 调用等到结果再返回，和这个流程对不上。
- `docs/spec.md` §7.8：`claude --bg --name` 的输出里先拿到短 ID，“mod 注册时报的短 ID……对得上就是它”；§4.4 开会话路径：启动后补上短 ID，注册时按短 ID 认出它、建绑定、打开接管，2 分钟内没注册上 → `failed`。`spawn` 返回 `{ sessionId }` 和这个顺序不一致。§7.7：续接的退出码不可信，“成功以 mod 注册为准；看到 `failed` 就立即按失败处理”。
- `docs/spec.md` §7.5：中断“命令里带上对应的 `turnId`”，卡片按 `promptId`；§7.4 第 5 条：桥接程序据 `turn.start` 把 `promptId` 对应到 `turnId`，存进 `sessions.prompt_id`、`turn_id`。
- `docs/spec.md` §6.2 下面：“状态、更新、请求都由适配插件调核心服务写入，再经观察钩子广播”，“适配插件按 `agent.adapter` 的键注册”。核心调适配插件走按键的 `first` 钩子（§5.4 “分派”），钩子调用的返回值只是“我处理了”。
- `docs/plan.md` M4 第 2 条：“开会话用假的适配插件”。

## 已知的选项

- **核心下发、适配插件回写**：核心经 `agent.adapter` 键只做“这条命令可以发了”“撤回这条”这类通知，适配插件把 `start`、`done`、实例没了等事实调核心动作（如 `delivery.confirm`、`delivery.report`、`delivery.unknown`）写回。和协议的异步流程同构，至多一次的状态都在核心；代价是核心动作要按协议的事件细分，§6.2 整个重写。
- **适配插件持有命令队列**：核心只把消息交出去，排队、`start`、`void`、重新排队都在适配插件里，结束时回报最终结果。核心简单；代价是规则 18 的“一个事务”和 §4.4 的状态机分到两处，至多一次的证明要跨两个模块。
- **`spawn` 返回启动凭据**：返回 `{ jobId }` 或 `{ name, jobId? }`，会话 ID 在注册时由适配插件经核心补上；`resume` 只返回“已发起”或立即失败的原因，成败按注册或任务状态另行回报。
- **中断**：接口收 `promptId`，适配插件自己查 `turnId`；或核心查好 `turnId` 再交出去。
- **其余成员**：`answer`（M8）、`details`（M7）、能力标记先只留名字，这次不定签名；或一次定全。

## Answer

定（2026-12-09，主会话）。去处：`docs/spec.md` §6.2、§4.3（`delivery`、`spawn`）、§5.4（`agent.adapter`）、§7.4 第 5 条。

1. **核心下发、适配插件回写**，不是一次调用等到结果。核心这边的状态机就是 §4.4；适配插件把协议里发生的事翻成核心的送达动作：取这个会话可以列出的命令；某个实例确认开始一条命令（核心回 `execute`，或 `void` 并给出新尝试）；回报结果；某个实例没了（它确认过、没回报的记 `unknown`）；某个实例重新注册时对账；撤回。实例在核心眼里是适配插件给的一个不透明标识。核心要适配插件做的事经 `agent.adapter`（按 agent 种类分派的宿主钩子）下发：新开、续接、“这个会话可列的命令变了”（适配插件据此立刻回答挂着的长轮询）、中断。理由：协议里结果可能来不止一次、可能在桥接程序重启之后才来、可能永远不来，一次 `submit(): Promise<结果>` 表达不了；至多一次的全部状态留在核心一处。
2. **新开和续接**：`spawn` 返回的是启动凭据（对 Claude Code 是后台会话的短 ID 和会话名），不是会话 ID；适配插件登记会话时带上凭据，核心据此认出是哪一行在等它。`resume` 只回“已发起”或立即失败的原因。两者的成败都以会话登记上来为准，上限是 §4.4 的 2 分钟。
3. **中断收 `promptId`**（卡片知道的那个），换成 `turnId` 是适配插件的事（§7.4 第 5 条的对应关系在它手里）。
4. **其余成员这次不定签名**：`answer`（M8）、`details`（M7）、能力标记的取值，在用到它们的里程碑定；§6.2 保留“草图”标题，只把上面三条改准。斜杠命令和普通的话走同一个队列，不另设 `runCommand`。
