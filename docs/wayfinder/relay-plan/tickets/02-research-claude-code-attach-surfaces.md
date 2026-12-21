---
id: "02"
title: Claude Code 的会话接入面
type: research
status: closed
assignee: claude（调研子代理）
blocked_by: []
---

## Question

Claude Code 2.1.353 有哪些可被第三方程序使用的接入面（插件 / Mods、hooks、后台会话与 attach、官方远程控制及 SDK 的 bridge 导出、Agent SDK 的 resume / fork、会话记录文件、IDE 通道等）？各自能否做到：实时读事件、以本人消息的语义注入输入、回答原生请求、停止回合、不锁终端、不污染终端草稿、识别终端退出？哪种组合能接入「用户在终端里打开的交互式会话」，哪种适合 SDK 会话，SDK 会话之后能否在终端里继续？只读调研，末尾给出待实测清单。

## Assets

- 调研产出：`docs/research/claude-code-attach-surfaces.md`

## Resolution

2026-12-21，产出 `docs/research/claude-code-attach-surfaces.md`。只读调研，对象是本机 Claude Code 2.1.353；旧实测转引自 feishu-cc（2.1.337 与 2.1.353）。

- 「接入用户在终端里随手打开的会话」做得到，不换命令、不加参数，前提是下面的闸门实测通过：
  - 做法：一个插件包放进每个配置目录的 `skills/<插件名>/`，新会话自动加载。
  - 包里的 mod 负责读事件、提交手机的话（`asUser: true`：模型读到的是原话，但钩子和来源闸门仍认作插件）、停止回合、回答选择题。
  - 同一个包的 `hooks/hooks.json` 里放 `PermissionRequest` 钩子回答权限请求。本机托管设置加载了守卫，mod 的 `classic.*` 钩子不运行，所以权限只能走普通钩子。
  - mod 与钩子都和电脑端常驻进程经 Unix socket 通信。
- 代价：本机两个配置目录各装一次；装之前已开着的会话要输一次 `/reload-plugins`（能否免掉待测）。
- 闸门风险：「终端框照常弹、手机也能答、先答者生效」只在 2.1.337 上测过，2.1.353 必须重测（待实测 T1、T2）。不过的话按地图 Notes 第 ③ 类回找用户。计划确认只做到一半（待实测 T3），草稿是否受影响无证据（待实测 T4）。
- 已知限制：电脑上按过 Esc 后手机的话被拒（与「Claude Code 忙时输入与停止」一致）；手机发起的停止不杀正在跑的 Bash，它转后台、跑完可能自己开新一轮。
- 官方没有给第三方的「附着已开会话」通道。Remote Control 的 SDK 接口无文档、标 alpha，要用户的 claude.ai 令牌，条款不许第三方中转；Channels 与跨会话收件箱送进去的话不算本人。
- SDK 会话能力最全，但终端不能接着用这个活进程，只能结束后 `claude --resume`；两边同时开就是两个进程写同一份记录。
- 交给「Claude Code 接入方式」定：手机新建的会话用 `claude --bg` 加同一个插件起（电脑上 `claude attach` 就进同一个活会话），还是用 SDK 起。调研推荐前者；风险是目录必须已信任、代理变量可能带不进后台会话、无人附着空闲 1 小时可能被停、无人附着时回答原生请求未测。
- 外部风险（记录在案，测不了）：公司托管设置将来若开 `allowManagedModsOnly` 或屏蔽 skills 目录插件，终端接入路线会失效。
- 待实测 11 条（调研第 4 节），并入「实测 Claude Code 接入与忙时行为」。T1、T2 是闸门。
