# 10: 卡片回调：`card.action` 的返回值怎么变成给飞书的应答、入口的各种结果各回什么、来不及应答时怎么办

Type: grilling
Status: resolved
Blocked by: 01, 03

## Question

1. **返回值的形状**：`card.action` 是按动作名分派的 `first` 宿主钩子，返回值类型是 `unknown`。处理函数要返回什么，`feishu` 插件才能把它变成应答：只有提示（toast）、提示加新卡片、什么都不回。这个形状定在哪里（宿主契约，还是 `feishu` 插件的契约）。
2. **入口的各种结果各回什么**：`inbound.click` 交回 `unauthorized`、`duplicate`、`handled`、`unhandled`、`failed`。`unauthorized` 回“无权操作”已定；其余各回提示还是空应答，提示写什么。
3. **来不及应答**：飞书文档要求 3 秒内应答，核心调 `card.action` 不设时限。`feishu` 插件到点先回什么（空应答、“处理中”），处理函数后来返回的新卡片还用不用（用的话走延时更新：回调里的 token 30 分钟内有效、最多用 2 次、要在应答之后调）；还是规定处理函数必须在时限内返回、实际工作放后台（§8.7 的写法），过时的返回值丢掉。
4. **时限取多少**：文档的 3 秒留多少余量（dreamux-next 取 2.5 秒）；票 14 的 V11（规格 §21 第 11 项）实测后再改。
5. **流式卡片**：回合卡片上的按钮只回提示（§8.7 已定）。处理函数对一张正在流式中的卡片返回了新卡片时，谁来挡：`feishu` 插件知道哪些卡片在流式中（是它发的），可以只回提示、丢掉新卡片；还是由处理函数自己不返回新卡片。

需要用户定：是（只第 2 项和第 3 项的“到点先回什么”）。用户会看到：双击按钮、点了没人处理的按钮、处理出错、处理得慢时，按钮上是弹一句提示（写什么）、飞书自己报错，还是什么都没有。

## 为什么还没定

- `docs/spec.md` §8.7：“回调是同步的，不补推 [已测试]。处理函数要在飞书规定的时限内返回（V11），实际工作放到后台做”；“普通卡片：可以在应答里直接返回提示或新卡片”；“流式卡片……所以回合卡片上的按钮只回提示”。没说返回值怎么从 `card.action` 走到应答。
- `packages/bridge/src/host/contract.ts`：`cardAction = hook.first<[action: CardAction], unknown>('card.action', { keyed: true })`。
- `packages/bridge/src/core/model.ts` 的 `Clicked`：`unauthorized` 的注释是 “the Feishu plugin shows "无权操作"”；`duplicate` 和 `Dispatched` 的三种结果都没说回什么。`docs/spec.md` §4.4 入口第 1 步同样只定了“卡片点击回一个‘无权操作’的提示”。
- `docs/spec.md` §5.4“分派”：`card.action` 等“核心经 `dispatchKeyed` 调，结果交回调用方、从不拒绝”；`packages/bridge/src/core/calls.ts` 的 `dispatchKeyed` 不设时限（`bounded` 只用在拦截钩子上）。
- `docs/research/feishu-open-platform.md` 第 2.2 节：需要“在 3 秒内响应回调”；延时更新的 token “有效期为 30 分钟……同一个 token 只能使用 2 次”，且“必须在响应回调之后进行”。
- `docs/research/dreamux-next.md`：卡片回调 2.5 秒内回提示或新卡，超时回 `{}`。
- 开发包怎么把返回值写回响应帧，见票 01 第 5 项。

## 已知的选项

- **形状**：宿主契约里定一个小类型（`{ toast?: { kind, text }, card?: object }`），`card.action` 的返回值从 `unknown` 收窄成它，处理函数返回别的就当“只表示处理了”；或 `feishu` 插件的契约里定，处理函数 import 它。前者改的是 M4 的宿主契约；后者让 `card.action` 的处理函数都依赖 `feishu` 的契约。
- **各结果**：`duplicate` 回空应答（第一次的应答已经给过了）或“已处理”；`unhandled` 回“这个按钮已失效”之类；`failed` 回“出错了”加一句原因或只记日志。
- **来不及**：(a) 到点回空应答、丢掉后来的返回值：简单，处理慢时新卡片就没了，处理函数要自己 `feishu.patch`；(b) 到点回空应答、后来的新卡片走延时更新：多一条路径，token 只能用 2 次；(c) 到点回“处理中”提示，再同 (a) 或 (b)。
- **流式卡片**：`feishu` 插件按卡片 ID 认出流式中的卡片、只回提示：规则一处；或靠处理函数守规矩：规则散在 M7 各插件。

## Answer

定（2026-12-16，主会话）。去处：`docs/spec.md` §8.7、§4.3（`card.action` 的返回值）、§5.4 `card.action` 一行、§2（`CardAnswer`）、§20；`docs/plan.md` §3 第 19 项；宿主契约 `src/host/contract.ts`（实现票）。

第 2 项和第 3 项里“到点先回什么”，用户看得到，没有已记录的决定管着。这里按“提示要说清发生了什么、按钮不能没有反应”的原则定了，写进给用户的汇报，用户可以否决。

1. **返回值的形状定在宿主契约里**：`CardAnswer = { toast?: { kind: 'info' | 'success' | 'warning' | 'error', text }, card?: object }`，`card.action` 的返回值从 `unknown` 收窄成它。处理函数返回 `undefined`，表示“处理了，不回别的”。
   - 理由：`card.action` 是核心调的宿主钩子，它的形状归宿主。如果定在 `feishu` 插件里，所有按钮的处理函数都得依赖 `feishu` 的契约。
   - `feishu` 插件把它照文档的形状写回：`{ toast }`、`{ card: { type: 'raw', data } }`（`docs/research/feishu-node-sdk.md` 第 5 节）。
2. **入口的各种结果各回什么**：
   - `unauthorized` 回错误提示“无权操作”（已定）；
   - `duplicate` 回空应答，因为第一次点的应答已经给过了；
   - `unhandled` 回警告提示“这个按钮已失效”，比如旧版本留下的卡片；
   - `failed` 回错误提示“出错了，详情记在日志里”；
   - `handled` 照处理函数的返回值回。
3. **来不及应答时**：`feishu` 插件最多等 2.5 秒。到点还没返回，就先回一个提示“处理中…”，处理函数后来的返回值丢掉，记日志。
   - 要在处理慢时改卡片，由处理函数自己调 `feishu.patch`。§8.7 已经要求处理函数把实际的工作放到后台做。
   - 没选“延时更新”：回调里的那个凭证 30 分钟内有效、最多用两次，要另写一条路径，只为照顾不守规矩的处理函数，不值得。
4. **时限暂取 2.5 秒**，比文档的 3 秒留出余量。票 14 测出飞书实际的时限后再改。
5. **流式卡片由 `feishu` 插件挡**：它知道哪些卡片正在流式中，因为句柄是它发的（票 03 第 3 条）。点击来自这样的卡片时，应答里只留提示，去掉新卡片。规则只在这一处。

**更正（2026-12-16，起草规格之后，主会话）**：第 1 条写“处理函数返回 `undefined` 表示处理了、不回别的”，和 M4 已测的分派规则冲突。`dispatchKeyed` 把返回 `undefined` 当作没有处理（规格 §5.4、§5.5 第 5 条），没有处理按第 2 条回“这个按钮已失效”。

改为：处理了、不需要回什么的，返回空的 `CardAnswer`（`{}`），得到空应答；返回 `undefined` 仍然算没有处理。写在规格 §5.4 `card.action` 一行。
