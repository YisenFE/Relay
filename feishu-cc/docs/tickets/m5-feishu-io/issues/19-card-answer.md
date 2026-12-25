# 19: 宿主契约：`card.action` 的返回值是 `CardAnswer`

Status: resolved
Blocked by: None

## 做成什么

卡片按钮的处理函数（宿主钩子 `card.action`）现在返回 `unknown`。做完之后，它的返回值是宿主契约模块里定的 `CardAnswer`（规格 §2）：`{ toast?: { kind: 'info' | 'success' | 'warning' | 'error', text }, card?: object }`，要弹的提示和要换上的卡片，两样都可以没有。

- 类型检查挡住返回别的形状的处理函数（比如返回字符串、`toast` 少了 `text`、`kind` 不在那四种里）。
- 处理了而不需要回什么的，返回空的 `CardAnswer`（`{}`）：核心的 `inbound.click` 交回“处理了”，带着这个 `{}`。
- 返回 `undefined` 仍算没有处理（规格 §5.5 第 5 条、§5.4“分派”），`inbound.click` 交回“没有处理”，`feishu` 插件据此回“这个按钮已失效”（票 31）。
- `inbound.click` 把 `CardAnswer` 原样交回调用方，不改、不补。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §5.4“分派”表的 `card.action` 一行（形状、为什么定在宿主契约、`{}` 与 `undefined`）；§4.3“M5 的改动”的“`card.action` 的返回值”；§4.3 `inbound` 的 `click(action)` 一条；§5.4“核心接上扩展点的实现”的“分派”（`dispatchKeyed` 怎么把返回值分成三种结果）；§2“`CardAnswer`”。
- 计划 M5 第 5 条。
- 决策票 10 第 1 条及其“更正”（返回 `undefined` 不是“处理了、不回别的”，那样和 M4 已测的分派规则冲突）。
- 现有代码：`packages/bridge/src/host/contract.ts` 的 `cardAction`；`src/core/model.ts` 的 `Clicked`、`Dispatched`；`src/core/inbound.ts` 的 `InboundEntry.click`；`src/core/calls.ts` 的 `dispatchKeyed`。挂 `card.action` 的现有夹具：`packages/bridge/test/fixtures/wiring-plugins/clicker`，以及 `test/dispatch.test.ts`、`test/core-entry.test.ts`、`test/core-wiring.test.ts` 里的处理函数。

## 在哪里测

brief 的第 4 处接缝（核心的动作这一层，`packages/bridge/test/core-world.ts` 的写法）测 `inbound.click` 交回什么；brief 的第 3 处接缝（“启动桥接程序”入口，`test/wiring.test.ts` 的写法）测一次真的分派。类型的约束用类型检查本身测：测试文件里对几种错的返回值写 `@ts-expect-error`，门槛的 `typecheck` 步骤在它们不再报错时失败。

要有的测试：处理函数返回带提示和卡片的 `CardAnswer` → 原样交回；返回 `{}` → “处理了”、带 `{}`；返回 `undefined` → “没有处理”；抛错 → “出错”（照旧）；几种错的形状过不了类型检查。现有夹具和测试里返回别的值的处理函数改成返回 `CardAnswer`。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] 宿主契约模块导出 `CardAnswer`，`card.action` 的返回类型是它；`Clicked` 里“处理了”带的是 `CardAnswer`。
- [x] 返回字符串、`toast` 缺 `text`、`toast.kind` 不在 `info`、`success`、`warning`、`error` 里的处理函数，类型检查报错（`@ts-expect-error` 钉住）。
- [x] 处理函数返回 `{ toast: { kind: 'success', text }, card }` 时，`inbound.click` 交回“处理了”和同一个对象，内容不变。
- [x] 处理函数返回 `{}` 时，`inbound.click` 交回“处理了”、带 `{}`；返回 `undefined` 时交回“没有处理”。
- [x] 从“启动桥接程序”入口经夹具插件点一次按钮，调用方拿到的是处理函数返回的 `CardAnswer`。
- [x] 现有挂 `card.action` 的夹具和测试改成返回 `CardAnswer`，其余断言不变。
- [x] 规格 §5.4 `card.action` 一行里 M5 的部分、§4.3“M5 的改动”的那一条由 [设计] 改为 [已测试]，写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `feishu` 插件把 `CardAnswer` 写成飞书的应答、五种结果各回什么、2.5 秒时限、流式卡片只回提示：票 31。
- 卡片点击的入口检查（白名单、10 秒去重）：M4 已做，不动。
- `topic.create`：票 18，同样改宿主契约模块，合并时留意。

## Comments

- 2026-12-16，实现（分支 `m5-t19`）。
- **做了什么**：`src/core/model.ts` 加 `ToastKind`（`info`、`success`、`warning`、`error`）、`Toast`（`kind`、`text`）和 `CardAnswer`（`toast?`、`card?: object`），`Clicked` 的“处理了”从 `Dispatched<unknown>` 改成 `Dispatched<CardAnswer>`；`src/host/contract.ts` 的 `cardAction` 返回值从 `unknown` 改成 `CardAnswer`，三个类型经契约模块原有的 `export type * from '../core/model.ts'` 导出；`src/core/inbound.ts` 的 `InboundEntry.click` 里 `call` 的返回类型随之写成 `CardAnswer | undefined`。运行时的代码一行没变：`dispatchKeyed` 本来就把处理函数的返回值原样放进 `result`。
  - 新测试：`packages/bridge/test/core-card-answer.test.ts`，核心接缝 3 个（提示加卡片交回同一个对象、内容不变；`{}` 交回“处理了”和同一个 `{}`；`undefined` 和 `null` 交回“没有处理”，和没人挂的动作一样），文件末尾一段只给类型检查看的 `host.plugin`（接受的三种写法：只有提示、只有卡片、返回 Promise；四行 `@ts-expect-error`）；`test/wiring.test.ts` 加宿主接缝 1 个（从“启动桥接程序”入口点 `clicker` 的 `ok`，调用方拿到的就是夹具导出的 `CLICKED`）。“抛错 → 出错”照旧由 `test/core-wiring.test.ts` 的 “inbound.click past the entry: …” 测，没另写。
  - 改的现有测试：夹具 `clicker` 的 `ok` 改为返回 `CLICKED`（提示加卡片，导出给测试比对）；`core-entry.test.ts` 的 `takeover.on` 改为返回一个提示，文字里写着按钮值（`answer(value)`，仍是“照收到的回答”），断言改成 `answer({ session: 's1' })`；`core-wiring.test.ts` 的 `dispatcher` 在 `card.action` 上的 `answers` 改为返回 `CARD_DONE`，其余三个钩子仍回 `done`，四个钩子共用的那个测试按钩子取期望值。其余断言没动。
  - `packages/bridge/quality/unmeasured-baseline.json`：`cardAction` 那一条的 `line` 随这一行改了（`unknown` → `CardAnswer`），理由里补上 `test/core-card-answer.test.ts`（按键挂、按键点，`keyed` 改成 `false` 时也失败）。排序不变。
- **自己定的**（写进规格 §4.3“M5 的改动”的“实现时定的”）：
  - 类型写在 `src/core/model.ts`、由契约模块转出，不在 `contract.ts` 里声明：和 `AdapterAnswer`、`CardAction`、`Thread` 一个做法；`Clicked` 带着它，写进 `contract.ts` 的话 `model.ts` 就要反过来引用契约模块。插件照样从契约模块导入（新测试就是这样导入的）。规格 §5.4 那一行的“定在宿主契约模块里”相应写成“由宿主契约模块导出（类型写在哪见 §4.3）”，理由（形状归宿主、按钮的处理函数不依赖 `feishu` 的契约）原样留着。
  - 提示单独命名 `Toast`、`ToastKind`：票 31 可以把“无权操作”“这个按钮已失效”“出错了，详情记在日志里”“处理中…”也写成 `CardAnswer`，五种结果用同一段代码写成飞书的应答；`kind` 的四个名字就是飞书提示的 `type`，照搬即可。
  - `ToastKind` 只是类型，不像 `ATTACHMENT_KINDS` 那样有运行时的列表：没有代码在运行时检查它，核心原样交回。票 31 的“四种 `kind` 各对上飞书的 `type`”逐个写出四种更直白；真要列表时再加（契约模块的 `export type *` 也不转出值，要列表得另外导出）。
  - `card` 照规格是 `object`，没收窄成 `Json`：用接口类型写的卡片没有索引签名，赋不给 `Json` 的对象形状（本机 tsc 试过，赋给 `object` 可以）。
  - 字段都是 `readonly`，可选字段不带 `| undefined`，和 `model.ts` 别的类型一样。在 `exactOptionalPropertyTypes` 下这意味着不能写 `{ toast: undefined }`：票 31 去掉流式卡片上的换卡片时，要写成 `answer.toast === undefined ? {} : { toast: answer.toast }` 这一类，不能直接 `{ toast: answer.toast }`。
  - 多测了 `null`：处理函数的类型（内核 `first` 钩子的 `R | null | void`）允许返回 `null`，内核的 `first` 把它也当没有回答（`packages/kernel/src/kinds.ts` 的 `runFirst`），所以和 `undefined` 一样是“没有处理”，规格里写明了。
  - 类型约束多钉了一种：卡片给成 JSON 文本（`card: '{"schema":"2.0"}'`）。飞书发消息的接口里卡片内容是 JSON 字符串，容易写混。
- **类型检查的测试**：`@ts-expect-error` 写在模块顶层的一个 `host.plugin({...})` 里（照内核 `test/types/` 的写法），这个插件不装，`host.plugin` 只是给它定类型（内核里就是 `(def) => def`）。每条注释只盖住它下一行那一个错误：去掉四条注释时 tsc 报的正好是这四行，各是预期的那一条（字符串赋不给 `CardAnswer`；`Toast` 缺 `text`；`"alarm"` 赋不给 `ToastKind`；`string` 赋不给 `object`）；把 `cardAction` 的返回值改回 `unknown` 时这四行都报 TS2578（注释没用上），`typecheck` 失败。
- **验证**：
  - `FEISHU_CC_GATE_PROCESSES=4 npm run check` 通过（桥接程序 611 个测试，多了 4 个）。第一次 lint 挂在新测试一处多余的比较上（`deepEqual` 的断言收窄了类型，再比 `outcome` 是多余的），改成和另一个测试同样的写法后通过。
  - 手动变异（门槛外，`nice -n 15`、`--test-concurrency=2`，跑 `core-card-answer`、`core-entry`、`core-wiring`、`wiring` 四个文件）：`dispatchKeyed` 把返回值 `structuredClone` 一份再交回，新测试里三个失败（同一个对象）；把 `{}` 当“没有处理”，`{}` 那个测试失败；往返回值上 `Object.assign` 加一个字段，提示加卡片和 `{}` 两个、宿主接缝那个都失败。三个都被杀。新的运行时测试在改动前的代码上也会通过：运行时行为本来就是原样交回，本票收窄的是类型，钉住它的是 `@ts-expect-error`。
- **没测的**：`feishu` 插件怎么把 `CardAnswer` 写成飞书的应答、五种结果各回什么，是票 31。核心在运行时不检查形状：类型被 `as` 之类绕过时，错的形状照样原样交回，这正是“原样交回、不改、不补”，没有为它写测试。
- **合并时留意**：票 18 同时往 `src/host/contract.ts` 加 `topic.create`（导入列表、钩子声明、`defineHost`），后合并的一方两样都留。
- **变异基线**：改到的行没有一行是 `packages/bridge/quality/mutation-baseline.json` 里的条目原文（`src/core/inbound.ts` 唯一的条目在 `claimSpawn`，没动），0 条。
