# 20: 核心：`Message` 带附件列表

Status: resolved
Blocked by: None

## 做成什么

交给入口 `inbound.claim` 的 `Message` 多一个附件列表，每一项是种类（图片、文件、音频、视频等）、飞书的资源键，以及文件名（有的话）。做完之后：

- `claim` 登记时把列表写进 `inbound` 表现成的 `attachments` 列（M4 的迁移已建好，默认 `'[]'`）。
- `inbound.get` 读出的那一行带着同样的附件列表；读回时逐项校验，列里的内容不是合法的列表时按 `src/core/columns.ts` 的做法报错，不断言类型。
- “重新发送”新开的尝试仍带着这些附件，不用再查原消息；开会话路径登记的行（`claimSpawn`）附件是空列表。
- 只有图片、没有文字的消息，`text` 是空串，附件在列表里，照常登记、路由。

核心不下载附件，也不解读种类；送进会话前下载、把路径写进那句话是 M7 的 `inbound` 插件在 `inbound.rewrite` 里做的。

## 依据

- 先读 `brief.md` 和 `CONTRIBUTING.md`。
- 规格 §4.2 `inbound` 一行里 `attachments` 的那句；§4.3“M5 的改动”的“`Message` 带附件”；§8.5“附件”（为什么收到时不下载）。
- 计划 M5 第 4 条第 3 点。
- 决策票 09 第 3、5 条。
- 现有代码：`packages/bridge/src/core/model.ts` 的 `Message`、`Inbound`；`src/core/inbound.ts` 的 `InboundEntry.claim`、`InboundEntry.get`；`src/core/inbound-rows.ts`（行的读写、`newAttempt`）；`src/core/delivery.ts` 的 `resend`；`src/core/columns.ts` 的 `json`；`src/core/migrations.ts` 的 `createCoreTables`（`attachments` 列，不加新迁移）。

## 在哪里测

brief 的第 4 处接缝：在核心的动作这一层测，`packages/bridge/test/core-world.ts` 的写法（真的 SQLite 放临时目录，假时钟，假的适配插件）。`core-world.ts` 的 `message` 辅助函数给附件一个默认的空列表，现有测试不用逐个改。

要有的测试：带两个附件（一张图片、一个带文件名的文件）的消息登记后，`inbound.get` 读出同样的两项、顺序不变；不带附件的读出空列表；只有图片、文本为空的消息照常路由（比如话题里接管中的会话 → `sent`）；这一行 `failed` 后“重新发送”，新尝试仍带着附件；`claimSpawn` 登记的行附件是空列表；`attachments` 列被库外改成不合法的内容时，`inbound.get` 报错而不是交出错的类型。门槛外跑测试用 `nice -n 15`，`--test-concurrency=2`。

## 验收

- [x] `Message` 有附件列表，每项是种类、资源键和可选的文件名；种类的取值写在类型里。
- [x] 带附件的消息经 `claim` 登记后，`inbound.get` 读出的附件和交进来的逐项相同、顺序不变；不带附件的读出空列表。
- [x] 只有图片、`text` 为空串的消息照常登记、照常路由。
- [x] 一行 `failed` 之后“重新发送”，新尝试的附件和原来的相同。
- [x] `claimSpawn` 登记的行附件为空列表。
- [x] `attachments` 列里的内容不是合法的附件列表时，读这一行报错，写明是哪一列。
- [x] 规格 §4.2 `attachments` 那句和 §4.3“M5 的改动”的“`Message` 带附件”由 [设计] 改为 [已测试]，写上测试名。
- [x] `npm run check` 通过。

## 不在这张票里

- `feishu` 插件从事件里取附件、富文本里的图片和视频进列表：票 30。
- `feishu.download` 和附件缓存：票 26。
- 送进会话前下载附件、把路径写进那句话：M7 的 `inbound` 插件。
- 配对（同样改 `claim`）：票 21，排在本票之后。

## Comments

- 2026-12-16，实现（分支 `m5-t20`）。脚本在会话临时目录的 `t20/` 下，不入库。
- **做了什么**：`src/core/model.ts` 加 `ATTACHMENT_KINDS`（`image`、`file`、`audio`、`video`）、`AttachmentKind`、`Attachment`（`kind`、`key`、`name`），`Message`、`Inbound` 各加 `attachments`；`src/core/inbound.ts` 的 `register` 把 `JSON.stringify(attachments)` 写进现成的 `attachments` 列；`src/core/inbound-rows.ts` 的 `readInbound` 用 `json(r, 'attachments', listOf(readAttachment))` 读回、逐项校验；`src/core/columns.ts` 加 `listOf`。没有加迁移：这一列是迁移 2（`createCoreTables`）建的，`TEXT NOT NULL DEFAULT '[]'`，M4 没有代码写它，所以旧库的行都是 `'[]'`，读出空列表。“重新发送”、`claimSpawn` 不用改：`newAttempt` 和 `registerSpawn` 本来就不碰这一列。测试在新文件 `packages/bridge/test/core-attachments.test.ts`（5 个）；`core-world.ts` 的 `message` 默认 `attachments: []`，另外四处自己拼 `Message` 的（`status.test.ts`、`wiring.test.ts` 和夹具 `transacting`、`asker`）补了 `attachments: []`。
- **自己定的**（写进规格 §4.3“M5 的改动”的“实现时定的”）：
  - 种类只列四种。表情包 `sticker` 不列：获取消息资源的接口不支持表情包，下载不了。语音要列：§11.3 要对语音回复“暂不支持语音”，M7 得能看出它是语音。以后加种类只往列表里加；删一种会让带它的旧行读不出来。
  - 字段名 `key`、`name`；`name` 写成 `string | null` 而不是可选字段，和 `Spawn.name`、`Registration.name` 一个写法，归一化时也省得在 `exactOptionalPropertyTypes` 下拼对象。
  - 会话选择器转来的原消息被表单接过去时留着它自己的附件（票里“`claimSpawn` 登记的行附件是空列表”只说新登记的 `spawn:<卡片 ID>` 行）：它还是那条消息，键、尝试号、位置都不变，用户在主界面发的图片该跟着进新会话，和 `pick` 一样。测试里两种都有。
  - 写进去时不另校验，只在读回时逐项校验，和别的 JSON 列（`result`、`reason`、`spawn`）一样；`Message` 的类型管住了插件交来的形状。
  - `delivery.listable` 交给 mod 的 `Listed` 不带附件（mod 只收那句话，路径由 M7 写进去）；`inbound.claimed` 那行日志也没加附件。
- **dryer**：`readInbound` 里写成 `json(r, 'attachments', readAttachments)` 时，它和 `src/core/sessions.ts` 的 `readSession` 的相似度从 0.78 升到 0.81，过了 0.8 的线（多出的 `json(r, '列', 读法)` 和 `readSession` 的 `capabilities` 一行同形）。试过把三处 `orNull(r, 列, (_, column) => json(r, column, 读法))` 收成一个 `jsonOrNull`，反而升到 0.82，没留。最后把“是个列表、逐项读”做成 `columns.ts` 的组合子 `listOf(read)`，和 `json` 搭配，相似度降到 0.71。`stringList` 没跟着改。
- **验证**：
  - 新的 5 个测试在改动前的 `src` 上全部失败，改动后全部通过（`nice -n 15 node --conditions=dreamux-source --test --test-concurrency=2 test/core-attachments.test.ts`）。
  - 手动变异（门槛外，同样 `nice -n 15`、`--test-concurrency=2`，只跑这个测试文件）：18 个，全部被杀：写列时换成 `'[]'`、读列时换成 `[]`，`listOf` 的数组检查去掉或取反、错误文字清空、`map` 换成 `[]` 或原值，`readAttachment` 的三个条件各换成 `false`、`&&`/`||` 互换、`name` 的两半各换成常量、`find` 的 `===` 换 `!==`、返回 `{}`、错误文字清空。
  - 没测的：`接管并发送`、重新排队等别的新开尝试的路径带不带附件没有单独的测试，它们和“重新发送”一样只经 `newAttempt`、不碰这一列；`feishu` 插件从事件里取附件是票 30；下载是票 26 和 M7。
- **变异基线**：改到的行没有一行是 `packages/bridge/quality/mutation-baseline.json` 里的条目原文，0 条。
